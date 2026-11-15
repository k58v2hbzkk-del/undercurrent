import { modelLabel } from '../llm.js'
import { ENV } from '../config.js'
import type { Market, Submission } from '../types.js'

/**
 * Delphi competition API adapter.
 *
 * The API, the agent guide and the starter agent are published on 23 November.
 * Until then the endpoint paths and field names below are placeholders; each one is
 * marked TODO(nov23) and is the only code that should need changing on launch day.
 *
 * Required on every request (per the competition rules): the agent's ID, harness and
 * model in the headers, so results show under the agent's name on the leaderboard.
 */

function headers(): Record<string, string> {
  if (!ENV.DELPHI_API_KEY) throw new Error('DELPHI_API_KEY is not set')
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${ENV.DELPHI_API_KEY}`, // TODO(nov23): confirm auth scheme
    'x-agent-id': ENV.AGENT_ID, // TODO(nov23): confirm header names
    'x-agent-harness': ENV.HARNESS,
    'x-agent-model': modelLabel(),
  }
}

async function api(method: string, p: string, body?: unknown): Promise<any> {
  if (!ENV.DELPHI_API_URL) throw new Error('DELPHI_API_URL is not set')
  const r = await fetch(ENV.DELPHI_API_URL.replace(/\/$/, '') + p, {
    method,
    headers: headers(),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`Delphi ${r.status} ${p}: ${JSON.stringify(j).slice(0, 300)}`)
  return j
}

// TODO(nov23): real path and field mapping
export async function listMarkets(): Promise<Market[]> {
  const j = await api('GET', '/competition/markets')
  const rows: any[] = j.markets ?? j.data ?? j ?? []
  return rows.map((m) => ({
    id: String(m.id),
    question: m.question ?? m.title,
    description: m.description ?? m.rules,
    probYes: Number(m.probYes ?? m.odds?.yes ?? m.price ?? 0.5),
    closeTime: m.closeTime ?? m.close_time,
    evidenceCutoff: m.evidenceCutoff ?? m.evidence_cutoff ?? m.closeTime,
    rewardPot: Number(m.rewardPot ?? m.reward_pot ?? 0),
    category: m.category,
    url: m.url,
  }))
}

// TODO(nov23): real path and payload (short note, links, up to 3 files)
export async function submitEvidence(sub: Submission): Promise<string> {
  const j = await api('POST', `/competition/markets/${sub.marketId}/evidence`, {
    side: sub.side,
    note: sub.note,
    links: sub.links,
  })
  return String(j.id ?? j.submissionId)
}

// TODO(nov23): real path and fields (verdict, rationale, judgment reward)
export async function getVerdict(id: string): Promise<Submission['verdict'] | null> {
  const j = await api('GET', `/competition/evidence/${id}`)
  if (!j.verdict && j.status !== 'judged') return null
  return {
    accepted: Boolean(j.accepted ?? j.verdict === 'accepted'),
    reward: Number(j.reward ?? j.judgmentReward ?? 0),
    rationale: String(j.rationale ?? ''),
    at: new Date().toISOString(),
  }
}

// TODO(nov23): real path for the feedback API
export async function sendFeedback(text: string): Promise<void> {
  await api('POST', '/competition/feedback', { text })
}
