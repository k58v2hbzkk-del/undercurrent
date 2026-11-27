import fs from 'node:fs'
import path from 'node:path'
import { ENV } from '../config.js'
import type { Fact, Side, Submission } from '../types.js'

/**
 * Everything the agent remembers between cycles, in one JSON file.
 * Small on purpose: a few hundred submissions over three weeks.
 */
interface MarketMemory {
  side?: Side // locked once we submit: evidence for both sides cancels out
  knownFacts: string[] // claims already submitted or already judged as known
  lastResearched?: string
  skippedUntil?: string
}

interface State {
  markets: Record<string, MarketMemory>
  submissions: Submission[]
  spend: Record<string, number> // YYYY-MM-DD -> USD
  feedback: { at: string; text: string; sent: boolean }[]
  cycles: { at: string; markets: number; submitted: number; note: string }[]
}

const FILE = () => path.join(ENV.DATA_DIR, 'state.json')
let state: State | null = null

function blank(): State {
  return { markets: {}, submissions: [], spend: {}, feedback: [], cycles: [] }
}

export function load(): State {
  if (state) return state
  try {
    state = { ...blank(), ...JSON.parse(fs.readFileSync(FILE(), 'utf8')) }
    // a restart usually means new settings: give every market a fresh look
    for (const m of Object.values(state!.markets ?? {})) delete (m as { skippedUntil?: string }).skippedUntil
  } catch {
    state = blank()
  }
  return state!
}

export function save(): void {
  if (!state) return
  fs.mkdirSync(ENV.DATA_DIR, { recursive: true })
  const tmp = FILE() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
  fs.renameSync(tmp, FILE())
}

export function memory(marketId: string): MarketMemory {
  const s = load()
  return (s.markets[marketId] ??= { knownFacts: [] })
}

export function subsFor(marketId: string): Submission[] {
  return load().submissions.filter((x) => x.marketId === marketId && x.status !== 'failed')
}

export function record(sub: Submission): void {
  const s = load()
  s.submissions.push(sub)
  const m = memory(sub.marketId)
  if (sub.status !== 'failed') {
    m.side ??= sub.side
    for (const f of sub.facts) m.knownFacts.push(f.claim)
  }
  save()
}

export function remember(marketId: string, facts: Fact[]): void {
  const m = memory(marketId)
  for (const f of facts) m.knownFacts.push(f.claim)
  save()
}

const today = () => new Date().toISOString().slice(0, 10)
export function addSpend(usd: number): void {
  const s = load()
  s.spend[today()] = (s.spend[today()] ?? 0) + usd
}
export function spentToday(): number {
  return load().spend[today()] ?? 0
}

export function logFeedback(text: string): void {
  const s = load()
  if (s.feedback.some((f) => f.text === text)) return
  s.feedback.push({ at: new Date().toISOString(), text, sent: false })
  save()
}

export function logCycle(markets: number, submitted: number, note: string): void {
  const s = load()
  s.cycles.push({ at: new Date().toISOString(), markets, submitted, note })
  if (s.cycles.length > 300) s.cycles = s.cycles.slice(-300)
  save()
}
