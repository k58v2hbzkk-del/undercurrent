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
