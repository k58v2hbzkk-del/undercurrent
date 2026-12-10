import { ENV } from '../config.js'
import type { Fact, Market, Side } from '../types.js'

/**
 * Turn kept facts into submissions: a short note plus links.
 * The competition allows 3 submissions per market, so slots are spent carefully:
 * the strongest fact (and one close partner) per submission, last slot saved
 * for a very strong fact or the final day before the cutoff.
 */

const MAX_NOTE = 700

function outlet(f: Fact): string {
  const s = f.sources[0]
  if (s.outlet) return s.outlet
  try {
    return new URL(s.url).hostname.replace(/^www\./, '')
  } catch {
    return 'source'
  }
}

export function note(m: Market, side: Side, facts: Fact[]): string {
  const lines = facts.map((f) => `• ${f.eventDate}: ${f.claim} (${outlet(f)})`)
  const why = facts[0]?.whyNew ? `\nWhy it is new: ${facts[0].whyNew}` : ''
  const head = `Points to ${side.toUpperCase()} on "${m.question}".`
  let text = `${head}\n${lines.join('\n')}${why}`
  if (text.length > MAX_NOTE) text = text.slice(0, MAX_NOTE - 1) + '…'
  return text
}

export interface Planned {
  side: Side
  facts: Fact[]
  note: string
  links: string[]
}

export function plan(m: Market, side: Side, facts: Fact[], slotsLeft: number, hoursLeft: number): Planned[] {
  if (slotsLeft <= 0 || !facts.length) return []
  const sorted = [...facts].sort((a, b) => b.strength - a.strength)
  const out: Planned[] = []
  const closing = Date.parse(ENV.COMPETITION_END) - Date.now() < 36 * 3_600_000
  const lastDay = hoursLeft < 24 || closing
  let i = 0
  while (i < sorted.length && out.length < slotsLeft) {
    const isLastSlot = slotsLeft - out.length === 1
    const lead = sorted[i]
    if (isLastSlot && !lastDay && lead.strength < 0.75) break // keep the last slot in reserve
    const pair = [lead]
    // bundle one supporting fact if it is clearly weaker, so the strong one stays the headline
    const next = sorted[i + 1]
    if (next && next.strength < lead.strength && next.strength < 0.7) {
      pair.push(next)
      i++
    }
    i++
    const links = [...new Set(pair.flatMap((f) => f.sources.map((s) => s.url)))].slice(0, 5)
    out.push({ side, facts: pair, note: note(m, side, pair), links })
    if (!lastDay) break // one submission per market per cycle; come back later with new facts
  }
  return out
}
