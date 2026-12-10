import { ENV } from '../config.js'
import { listMarkets, refreshVerdicts, sendFeedback, submit, syncFromDelphi } from '../markets/index.js'
import type { Submission } from '../types.js'
import { plan } from './composer.js'
import { filterFacts } from './filter.js'
import { mine } from './miner.js'
import { QuotaError } from '../providers/gemini.js'
import { pick } from './picker.js'
import { load, logCycle, logFeedback, memory, record, save, spentToday, subsFor } from './store.js'

export interface CycleLog {
  at: string
  lines: string[]
  submitted: number
}

let running = false
/** The run in progress, if any, so the dashboard can show it live. */
export let current: CycleLog | null = null
export const isRunning = () => running

/** One full pass: refresh verdicts, pick markets, mine, filter, submit. */
export async function cycle(): Promise<CycleLog> {
  const log: CycleLog = { at: new Date().toISOString(), lines: [], submitted: 0 }
  const say = (s: string) => {
    log.lines.push(s)
    console.log(s)
  }
  if (running) return current ?? log // a run is already going: report that one, don't start another
  running = true
  current = log
  try {
    const st = load()
    const synced = await syncFromDelphi(st.submissions).catch((e) => (say(`sync failed: ${(e as Error).message}`), 0))
    if (synced) {
      for (const s of st.submissions) if (s.side) memory(s.marketId).side ??= s.side
      save()
      say(`restored ${synced} submissions from Delphi`)
    }
    const judged = await refreshVerdicts(st.submissions)
    if (judged) {
      save()
      say(`verdicts: ${judged} new`)
    }

    // Send queued feedback (competition has a separate bounty for useful feedback)
    for (const f of st.feedback.filter((x) => !x.sent)) {
      if (await sendFeedback(f.text)) f.sent = true
    }

    if (spentToday() >= ENV.DAILY_SPEND_USD) {
      say(`daily budget reached ($${spentToday().toFixed(2)}), resting`)
      logCycle(0, 0, 'budget')
      return log
    }

    const markets = await listMarkets()
    for (const s of st.submissions) if (!s.question) s.question = markets.find((m) => m.id === s.marketId)?.question ?? ''
    const chosen = pick(markets)
    say(`${markets.length} markets, mining ${chosen.length}`)

    for (const { market: m, why } of chosen) {
      if (spentToday() >= ENV.DAILY_SPEND_USD) break
      say(`\n▸ ${m.question}\n  ${why}`)
      const mem = memory(m.id)
      mem.lastResearched = new Date().toISOString()
      save()
      let res
      try {
        res = await mine(m, say)
      } catch (e) {
        if (e instanceof QuotaError) {
          say(`  AI quota used up for now, resting until the next run. ${e.message}`)
          break
        }
        say(`  mining failed: ${(e as Error).message}`)
        continue
      }
      say(`  leads ${res.leads.length} · searches ${res.searches} · facts ${res.facts.length}`)
      if (res.blocked?.trim()) logFeedback(`[${m.question}] ${res.blocked.trim()}`)

      const f = filterFacts(m, res.facts, res, mem.knownFacts, mem.side)
      for (const r of f.rejected) say(`  ✗ ${r.reason}: ${r.claim.slice(0, 110)}`)
      if (!f.keep.length || !f.side) {
        // nothing new: back off this market for a while so budget goes elsewhere
        mem.skippedUntil = new Date(Date.now() + 2 * 3_600_000).toISOString()
        save()
        say('  nothing new worth a slot')
        continue
      }

      const slotsLeft = ENV.MAX_SUBS_PER_MARKET - subsFor(m.id).length
      const hoursLeft = (Date.parse(m.evidenceCutoff || m.closeTime) - Date.now()) / 3_600_000
      const planned = plan(m, f.side, f.keep, slotsLeft, hoursLeft)
      if (!planned.length) say('  holding the last slot for something stronger')
      for (const p of planned) {
        const draft: Submission = {
          marketId: m.id,
          question: m.question,
          side: p.side,
          note: p.note,
          links: p.links,
          facts: p.facts,
          createdAt: new Date().toISOString(),
          status: 'dry-run',
        }
        const done = await submit(draft)
        record(done)
        if (done.status !== 'failed') log.submitted++
        say(`  ✓ ${done.status} ${p.side.toUpperCase()}: ${p.facts[0].claim.slice(0, 120)}`)
        if (done.error) say(`    error: ${done.error}`)
      }
      // Facts found but not spent on a slot stay unremembered, so a later cycle can still use them.
    }
    logCycle(chosen.length, log.submitted, `spent today $${spentToday().toFixed(2)}`)
    say(`\ndone · submitted ${log.submitted} · spent today $${spentToday().toFixed(2)}`)
    return log
  } finally {
    save()
    running = false
    current = null
  }
}
