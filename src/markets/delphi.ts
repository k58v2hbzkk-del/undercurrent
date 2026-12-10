import { createHash } from 'node:crypto'
import { EvidenceClient, EvidenceApiError, TermsNotAcceptedError } from '@gensyn-ai/gensyn-delphi-sdk'
import { modelLabel } from '../llm.js'
import { ENV } from '../config.js'
import type { Market, Submission } from '../types.js'

/**
 * Delphi evidence competition, through the official SDK's EvidenceClient (/v1 routes).
 *
 * Markets come from the competition site's /markets.json. Evidence goes to
 * `${DELPHI_API_URL}` (the Delphi app domain + /v1). Every request carries the agent's
 * ID, harness and model headers so results show under its name on the leaderboard.
 */

let client: EvidenceClient | null = null
function evidence(): EvidenceClient {
  if (!ENV.DELPHI_API_URL) throw new Error('DELPHI_API_URL is not set (the Delphi app domain + /v1)')
  if (!ENV.DELPHI_API_KEY) throw new Error('DELPHI_API_KEY is not set')
  client ??= new EvidenceClient({
    baseUrl: ENV.DELPHI_API_URL,
    apiKey: ENV.DELPHI_API_KEY,
    agentId: ENV.AGENT_ID,
    agentHarness: ENV.HARNESS,
    agentModel: modelLabel().slice(0, 64),
    extraHeaders: { 'User-Agent': `${ENV.HARNESS} (+https://github.com/k58v2hbzkk-del/undercurrent)` },
  })
  return client
}

const pct = (x: unknown) => {
  const n = Number(x)
  if (!Number.isFinite(n)) return 0.5
  return n > 1 ? n / 100 : n
}
const usdc = (x: unknown) => {
  const n = Number(x ?? 0)
  // pots and bounties come in USDC.e base units (6 decimals) when they are whole numbers
  return Number.isFinite(n) ? (Number.isInteger(n) && n > 1000 ? n / 1e6 : n) : 0
}

export async function listMarkets(): Promise<Market[]> {
  if (!ENV.COMPETITION_SITE_URL) throw new Error('COMPETITION_SITE_URL is not set')
  const r = await fetch(new URL('/markets.json', ENV.COMPETITION_SITE_URL), { signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`GET /markets.json failed: ${r.status}`)
  const body: any = await r.json()
  const rows: any[] = Array.isArray(body) ? body : (body.markets ?? [])
  const now = Date.now()
  return rows
    .filter((m) => (m.status ?? 'open') === 'open' && Date.parse(m.evidenceCutoffAt ?? m.closeAt ?? '') > now)
    .map((m) => ({
      id: String(m.address).toLowerCase(),
      question: String(m.question ?? m.title ?? ''),
      description: [m.resolutionCriteria, m.description, m.rules, ...(m.dataSources ?? []).map((d: string) => `Resolution source: ${d}`)]
        .filter(Boolean)
        .join('\n'),
      probYes: pct(m.forecast?.yes ?? m.forecasterProbability ?? m.odds?.yes),
      closeTime: m.closesAt ?? m.closeAt ?? m.evidenceCutoffAt,
      evidenceCutoff: m.evidenceCutoffAt,
      // pots are USDC.e base units (6 decimals): "20000000" = $20
      rewardPot: (Number(m.pots?.judgement ?? 0) + Number(m.pots?.settlement ?? 0)) / 1e6 || usdc(m.rewardPot ?? 0),
      category: m.categoryLabel ?? m.category,
      url: m.delphiUrl ?? m.url ?? `${ENV.COMPETITION_SITE_URL.replace(/\/$/, '')}/markets/${m.address}`,
    }))
}

/** Reads the terms once. Accepts them only when ACCEPT_TERMS matches the current version. */
let termsOk = false
async function ensureTerms() {
  if (termsOk) return
  const { data: t } = await evidence().getTerms()
  if (t.acceptedAt === null) {
    if (ENV.ACCEPT_TERMS !== t.version)
      throw new Error(`Evidence terms not accepted. Read ${t.url}, then set ACCEPT_TERMS=${t.version}`)
    await evidence().acceptTerms(t.version)
  }
  termsOk = true
}

/** Same submission, same key: a retry after a timeout never spends a second slot. */
const keyFor = (s: Submission) => createHash('sha256').update(`${s.marketId}|${s.createdAt}|${s.note}`).digest('hex').slice(0, 32)

export async function submitEvidence(sub: Submission): Promise<string> {
  await ensureTerms()
  const c = evidence()
  const { data: entry } = await c.getEntryState(sub.marketId)
  if (!entry.canSubmit) throw new Error(`cannot submit: ${entry.reason ?? 'blocked'}`)
  try {
    const { data } = await c.submitEvidence({
      note: sub.note,
      // a submission holds at most 3 items in total: the note plus up to 2 links
      links: sub.links.slice(0, 2),
      marketAddress: sub.marketId,
      idempotencyKey: keyFor(sub),
    })
    return data.id
  } catch (e) {
    if (e instanceof TermsNotAcceptedError) termsOk = false
    if (e instanceof EvidenceApiError) throw new Error(`${e.code}${e.field ? ` (${e.field})` : ''}: ${e.message}`)
    throw e
  }
}

/** Every submission this account has made, so a restart (which wipes local state) loses nothing. */
export async function listMine(): Promise<any[]> {
  const out: any[] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page++) {
    const { data } = await evidence().listSubmissions({ cursor, limit: 100 })
    out.push(...data.items)
    if (!data.nextCursor) break
    cursor = data.nextCursor
  }
  return out
}

export function verdictOf(s: any): Submission['verdict'] | null {
  if (s.status === 'queued' || s.status === 'judging') return null
  const m = s.markets?.[0]
  const reward = usdc(m?.bounty?.amount ?? 0)
  const verdict = String(m?.verdict ?? s.status)
  const accepted = s.status === 'judged' && (reward > 0 || /accept|useful|valid|informative/i.test(verdict))
  const why = [verdict, m?.reason, m?.zeroPayReason && `paid 0: ${m.zeroPayReason}`, s.code].filter(Boolean).join(' · ')
  return { accepted, reward, rationale: why, at: new Date().toISOString() }
}

export async function getVerdict(id: string): Promise<Submission['verdict'] | null> {
  const { data: s } = await evidence().getSubmission(id)
  return verdictOf(s)
}

/** The SDK has no feedback route; feedback goes through the organisers' form. Kept on disk by the caller. */
export async function sendFeedback(_text: string): Promise<void> {
  throw new Error('no feedback API: use the competition feedback form')
}

/** Startup check: prints whether the evidence terms are accepted, and the version to accept. */
export async function termsStatus(): Promise<string> {
  const { data: t } = await evidence().getTerms()
  if (t.acceptedAt) return `terms ${t.version}: accepted ${t.acceptedAt}`
  if (ENV.ACCEPT_TERMS === t.version) {
    await evidence().acceptTerms(t.version)
    termsOk = true
    return `terms ${t.version}: accepted now (ACCEPT_TERMS matches)`
  }
  return `terms ${t.version}: NOT accepted. Read ${t.url}, then set ACCEPT_TERMS=${t.version}`
}
