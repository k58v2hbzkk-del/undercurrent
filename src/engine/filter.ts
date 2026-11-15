import { ENV } from '../config.js'
import type { SearchHit } from '../llm.js'
import type { Fact, Lead, Market, Side } from '../types.js'

/**
 * Quality gate between "Claude found something" and "we spend a submission slot on it".
 * Every rule here exists because breaking it earns nothing or risks the entry.
 */

const STOP = new Set(
  'the a an of to in on for and or is are was were be by with at from that this it as its will has have had not but than over into after before'.split(' '),
)

export function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  )
}

export function similarity(a: string, b: string): number {
  const A = tokens(a)
  const B = tokens(b)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const w of A) if (B.has(w)) inter++
  return (2 * inter) / (A.size + B.size) // Dice: short claims sharing a few topic words are not duplicates
}

function host(u: string): string {
  try {
    return new URL(u).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function norm(u: string): string {
  try {
    const x = new URL(u)
    return (x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/$/, '')).toLowerCase()
  } catch {
    return u.toLowerCase()
  }
}

export interface Rejected {
  claim: string
  reason: string
}

export interface FilterResult {
  keep: Fact[]
  side?: Side
  rejected: Rejected[]
}

/**
 * - sources must be URLs that actually appeared in this session's search results or leads
 * - must be dated and not stale
 * - must not repeat anything already submitted or known
 * - must not be widely reported unless it is very strong and very recent
 * - must clear the strength bar
 * - only one side per market, ever
 */
export function filterFacts(
  m: Market,
  facts: (Fact & { widelyReported?: boolean })[],
  seen: { hits: SearchHit[]; leads: Lead[] },
  known: string[],
  lockedSide?: Side,
  now = Date.now(),
): FilterResult {
  const seenUrls = new Set([...seen.hits.map((h) => norm(h.url)), ...seen.leads.map((l) => norm(l.url))])
  const seenHosts = new Set([...seen.hits.map((h) => host(h.url)), ...seen.leads.map((l) => host(l.url))])
  const rejected: Rejected[] = []
  const ok: Fact[] = []

  for (const f of facts) {
    const no = (reason: string) => rejected.push({ claim: f.claim, reason })
    const sources = (f.sources ?? []).filter((s) => seenUrls.has(norm(s.url)) || seenHosts.has(host(s.url)))
    if (!sources.length) {
      no('no source seen this session (possible made-up URL)')
      continue
    }
    const d = Date.parse(f.eventDate)
    if (!Number.isFinite(d)) {
      no('no usable date')
      continue
    }
    if (d > now + 36 * 3_600_000) {
      no('dated in the future')
      continue
    }
    const ageDays = (now - d) / 86_400_000
    if (ageDays > 21 && f.strength < 0.8) {
      no(`old (${ageDays.toFixed(0)} days), probably known`)
      continue
    }
    if (f.widelyReported && !(f.strength >= 0.8 && ageDays <= 1)) {
      no('widely reported, forecaster likely has it')
      continue
    }
    if (known.some((k) => similarity(k, f.claim) >= 0.6)) {
      no('repeats an earlier fact')
      continue
    }
    if (f.strength < ENV.MIN_STRENGTH) {
      no(`too weak (${f.strength})`)
      continue
    }
    ok.push({ ...f, sources, strength: Math.max(0, Math.min(1, f.strength)) })
  }

  // De-duplicate within this batch
  const uniq: Fact[] = []
  for (const f of ok.sort((a, b) => b.strength - a.strength)) {
    if (uniq.some((u) => similarity(u.claim, f.claim) >= 0.6)) rejected.push({ claim: f.claim, reason: 'duplicate in batch' })
    else uniq.push(f)
  }

  // One side per market. Evidence for both sides of one market cancels out in the ranking.
  // Without a lock, take the side where the evidence has the most room to move the odds.
  let side = lockedSide
  if (!side && uniq.length) {
    const room = (s: Side) => (s === 'yes' ? 1 - m.probYes : m.probYes)
    const weight = (s: Side) => uniq.filter((f) => f.direction === s).reduce((a, f) => a + f.strength * room(s), 0)
    side = weight('yes') >= weight('no') ? 'yes' : 'no'
  }
  const keep = uniq.filter((f) => f.direction === side)
  for (const f of uniq) if (f.direction !== side) rejected.push({ claim: f.claim, reason: `other side (${f.direction}); locked to ${side}` })
  return { keep, side: keep.length ? side : lockedSide, rejected }
}
