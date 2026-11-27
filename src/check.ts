// npm run check: confirms the Delphi connection without submitting anything.
// Prints the evidence terms (URL + version), your limits, and the open competition markets.
import { EvidenceClient } from '@gensyn-ai/gensyn-delphi-sdk'
import { ENV } from './config.js'
import { listMarkets } from './markets/delphi.js'

const c = new EvidenceClient({ baseUrl: ENV.DELPHI_API_URL, apiKey: ENV.DELPHI_API_KEY, agentId: ENV.AGENT_ID, agentHarness: ENV.HARNESS })
const { data: t } = await c.getTerms()
console.log(`terms ${t.version}: ${t.url} — ${t.acceptedAt ? `accepted ${t.acceptedAt}` : `NOT accepted (set ACCEPT_TERMS=${t.version} after reading)`}`)
const { data: l } = await c.getLimits()
console.log(`limits: ${l.submitsLeftThisHour} this hour, ${l.dailyCapLeft} today`)
const ms = await listMarkets()
console.log(`${ms.length} open markets`)
for (const m of ms.slice(0, 20)) console.log(` ${Math.round(m.probYes * 100)}%  ${m.question}  (cutoff ${m.evidenceCutoff})`)
