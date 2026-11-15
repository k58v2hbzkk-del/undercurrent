import { ENV } from '../config.js'
import type { Market } from '../types.js'
import { memory, subsFor } from './store.js'

/**
 * Pick where evidence is worth the most right now.
 * New evidence moves an uncertain forecaster further, so odds near 50% score higher.
 * A bigger reward pot scores higher. Markets we have used up, or just researched, score lower.
 */

const HOUR = 3_600_000

export interface Ranked {
  market: Market
  score: number
  why: string
}

export function uncertainty(p: number): number {
  return 1 - Math.abs(p - 0.5) * 2 // 1 at 50%, 0 at 0% or 100%
}

export function rank(markets: Market[], now = Date.now()): Ranked[] {
  const maxPot = Math.max(1, ...markets.map((m) => m.rewardPot || 0))
  const out: Ranked[] = []
  for (const m of markets) {
    const cutoff = Date.parse(m.evidenceCutoff || m.closeTime)
    const hoursLeft = (cutoff - now) / HOUR
    if (!Number.isFinite(hoursLeft) || hoursLeft < ENV.MIN_HOURS_TO_CUTOFF) continue
    const used = subsFor(m.id).length
    if (used >= ENV.MAX_SUBS_PER_MARKET) continue
    const mem = memory(m.id)
    if (mem.skippedUntil && Date.parse(mem.skippedUntil) > now) continue

    const pot = 0.4 + 0.6 * ((m.rewardPot || 0) / maxPot)
    const unc = 0.25 + 0.75 * uncertainty(m.probYes)
    const slots = 1 - used / ENV.MAX_SUBS_PER_MARKET
    const fresh = used === 0 ? 1.25 : 1 // first in on a market, before others repeat the obvious
    const urgency = hoursLeft < 48 ? 1.2 : 1
    const sinceResearch = mem.lastResearched ? (now - Date.parse(mem.lastResearched)) / HOUR : Infinity
    const cooldown = sinceResearch < 6 ? 0.3 : sinceResearch < 24 ? 0.8 : 1

    const score = pot * unc * (0.5 + 0.5 * slots) * fresh * urgency * cooldown
    out.push({
      market: m,
      score,
      why: `pot ${m.rewardPot} · yes ${(m.probYes * 100).toFixed(0)}% · ${used}/${ENV.MAX_SUBS_PER_MARKET} used · ${hoursLeft.toFixed(0)}h left`,
    })
  }
  return out.sort((a, b) => b.score - a.score)
}

/**
 * The competition needs 10 judged submissions across at least 3 markets to qualify.
 * Until we have touched 3 markets, prefer markets we have not touched yet.
 */
export function pick(markets: Market[], n = ENV.MARKETS_PER_CYCLE): Ranked[] {
  const ranked = rank(markets)
  const touched = new Set(ranked.filter((r) => subsFor(r.market.id).length > 0).map((r) => r.market.id))
  if (touched.size >= 3) return ranked.slice(0, n)
  const untouched = ranked.filter((r) => !touched.has(r.market.id))
  const rest = ranked.filter((r) => touched.has(r.market.id))
  return [...untouched, ...rest].slice(0, n)
}
