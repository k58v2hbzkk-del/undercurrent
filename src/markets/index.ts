import fs from 'node:fs'
import { ENV } from '../config.js'
import type { Market, Submission } from '../types.js'
import * as delphi from './delphi.js'

/**
 * The only place the agent talks to the competition.
 * demo:   questions from seed/markets.json, evidence stays on disk.
 * delphi: the live competition API (opens 23 November).
 */

export async function listMarkets(): Promise<Market[]> {
  if (ENV.MODE === 'delphi') return delphi.listMarkets()
  const raw = JSON.parse(fs.readFileSync('seed/markets.json', 'utf8')) as Market[]
  return raw
}

export async function submit(sub: Submission): Promise<Submission> {
  if (ENV.MODE !== 'delphi' || ENV.DRY_RUN) return { ...sub, status: 'dry-run' }
  try {
    const remoteId = await delphi.submitEvidence(sub)
    return { ...sub, status: 'submitted', remoteId }
  } catch (e) {
    return { ...sub, status: 'failed', error: (e as Error).message }
  }
}

/** Pull this account's submissions from Delphi into local state (local state is lost on every restart). */
export async function syncFromDelphi(subs: Submission[]): Promise<number> {
  if (ENV.MODE !== 'delphi' || ENV.DRY_RUN) return 0
  const have = new Set(subs.map((s) => s.remoteId).filter(Boolean))
  let n = 0
  for (const r of await delphi.listMine()) {
    if (!r?.id || have.has(r.id)) continue
    const note: string = r.note ?? ''
    const side = /Points to NO\b/.test(note) ? 'no' : /Points to YES\b/.test(note) ? 'yes' : undefined
    subs.push({
      marketId: String(r.markets?.[0]?.marketAddress ?? '').toLowerCase(),
      question: note.match(/on "([^"]+)"/)?.[1] ?? '',
      side: side as Submission['side'],
      note,
      links: r.links ?? [],
      facts: [],
      createdAt: r.createdAt ?? new Date().toISOString(),
      status: r.status === 'failed' || r.status === 'rejected' ? 'failed' : 'submitted',
      remoteId: r.id,
      verdict: delphi.verdictOf(r) ?? undefined,
    })
    n++
  }
  return n
}

export async function refreshVerdicts(subs: Submission[]): Promise<number> {
  if (ENV.MODE !== 'delphi') return 0
  let n = 0
  for (const s of subs) {
    if (s.status !== 'submitted' || s.verdict || !s.remoteId) continue
    const v = await delphi.getVerdict(s.remoteId).catch(() => null)
    if (v) {
      s.verdict = v
      n++
    }
  }
  return n
}

export async function sendFeedback(text: string): Promise<boolean> {
  if (ENV.MODE !== 'delphi' || ENV.DRY_RUN) return false
  return delphi.sendFeedback(text).then(
    () => true,
    () => false,
  )
}
