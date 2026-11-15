import { addSpend } from '../engine/store.js'
import type { LlmResult, SearchHit, ToolSpec } from '../llm.js'

/**
 * Google Gemini provider, with Grounding with Google Search.
 *
 * Search-grounded answers come back as text plus groundingMetadata. Their source links are
 * Google redirect URLs, so each one is resolved to the real page before it is used. Each fact
 * is matched to the search results that support it (groundingSupports), so every source we
 * submit is a page Google actually returned in this session.
 */

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models'
const key = () => process.env.GEMINI_API_KEY ?? ''
const models = () =>
  (process.env.GEMINI_MODELS ?? 'gemini-3.8-flash,gemini-3.5-flash,gemini-3.5-flash-lite')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

// Rough paid-tier prices, USD per million tokens; on the free tier the real cost is 0.
const PRICE: [number, number] = [0.75, 3.75]
const PER_SEARCH = 0.014

// A model that hit its free-tier quota is rested for a while instead of retried on every call.
const restUntil = new Map<string, number>()

type Opts = { timeoutMs?: number; thinking?: 'minimal' | 'low' | 'medium' | 'high' }
let thinkingSupported = true

async function generate(body: Record<string, unknown>, opts: Opts = {}): Promise<{ j: any; model: string }> {
  if (!key()) throw new Error('GEMINI_API_KEY is not set')
  let lastErr = ''
  const all = models()
  const ready = all.filter((m) => (restUntil.get(m) ?? 0) < Date.now())
  for (const model of ready.length ? ready : all) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const gc: any = { ...(body.generationConfig as object) }
      if (opts.thinking && thinkingSupported) gc.thinkingConfig = { thinkingLevel: opts.thinking }
      let r: Response
      try {
        r = await fetch(`${BASE}/${model}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key() },
          body: JSON.stringify({ ...body, generationConfig: gc }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 150_000),
        })
      } catch (e) {
        // Too slow or network error: rest this model briefly and try the next one.
        lastErr = `Gemini ${model}: ${(e as Error).message}`
        restUntil.set(model, Date.now() + 5 * 60_000)
        break
      }
      const j: any = await r.json().catch(() => ({}))
      if (r.ok) return { j, model }
      lastErr = `Gemini ${model} ${r.status}: ${JSON.stringify(j?.error?.message ?? j).slice(0, 240)}`
      // Older models reject thinkingLevel: drop it once and retry the same model.
      if (r.status === 400 && /thinking/i.test(lastErr) && thinkingSupported) {
        thinkingSupported = false
        continue
      }
      if (r.status === 429) restUntil.set(model, Date.now() + 15 * 60_000)
      if (r.status === 404) restUntil.set(model, Date.now() + 24 * 3_600_000)
      if (r.status === 404 || r.status === 429 || r.status === 403) break
      if (r.status >= 500 && attempt === 0) {
        await new Promise((res) => setTimeout(res, 4000))
        continue
      }
      throw new Error(lastErr)
    }
  }
  throw new Error(lastErr || 'no Gemini model available')
}

function account(j: any) {
  const u = j?.usageMetadata ?? {}
  const queries = j?.candidates?.[0]?.groundingMetadata?.webSearchQueries?.length ?? 0
  addSpend(((u.promptTokenCount ?? 0) * PRICE[0] + ((u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0)) * PRICE[1]) / 1e6 + queries * PER_SEARCH)
  return queries
}

function text(j: any): string {
  return (j?.candidates?.[0]?.content?.parts ?? [])
    .filter((p: any) => typeof p.text === 'string' && !p.thought)
    .map((p: any) => p.text)
    .join('')
}

/** Pull the first JSON object out of a reply, tolerating code fences and stray prose. */
export function parseJson<T>(s: string): T {
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : s
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('no JSON in reply')
  return JSON.parse(body.slice(start, end + 1)) as T
}

function schemaNote(tool: ToolSpec): string {
  return `Reply with ONLY a JSON object (no prose, no code fence) matching this JSON Schema. ${tool.description}\n${JSON.stringify(tool.input_schema)}`
}

const resolved = new Map<string, string>()
/** Grounding links are vertexaisearch redirect URLs. Follow one hop to get the real page. */
export async function resolveUrl(u: string): Promise<string> {
  if (!/grounding-api-redirect|vertexaisearch\.cloud\.google\.com/.test(u)) return u
  if (resolved.has(u)) return resolved.get(u)!
  let out = u
  try {
    const r = await fetch(u, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(10_000) })
    const loc = r.headers.get('location')
    if (loc) out = new URL(loc, u).toString()
    else {
      const g = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(12_000) })
      if (g.url) out = g.url
    }
  } catch {
    /* keep the redirect URL; the filter will drop facts that only cite it */
  }
  resolved.set(u, out)
  return out
}

export async function ask<T>(system: string, user: string, tool: ToolSpec, maxTokens = 1500): Promise<T> {
  const { j } = await generate({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: `${user}\n\n${schemaNote(tool)}` }] }],
    generationConfig: { responseMimeType: 'application/json', maxOutputTokens: maxTokens },
  }, { thinking: 'low', timeoutMs: 90_000 })
  account(j)
  return parseJson<T>(text(j))
}

/** Similarity used only to tie each reported fact to the grounded text that supports it. */
function overlap(a: string, b: string): number {
  const t = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))
  const A = t(a)
  const B = t(b)
  if (!A.size || !B.size) return 0
  let i = 0
  for (const w of A) if (B.has(w)) i++
  return i / Math.min(A.size, B.size)
}

export async function research<T>(system: string, user: string, tool: ToolSpec, _maxSearches = 6, maxTokens = 6000): Promise<LlmResult<T>> {
  // Step 1: grounded research, written up as notes with the facts in plain sentences.
  const { j } = await generate({
    systemInstruction: { parts: [{ text: system }] },
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `${user}\n\nResearch with Google Search now. Write your findings as short numbered notes, one fact per note, each with its date and the outlet that published it.`,
          },
        ],
      },
    ],
    tools: [{ google_search: {} }],
    generationConfig: { maxOutputTokens: maxTokens },
  }, { thinking: 'low', timeoutMs: 180_000 })
  const searches = account(j)
  const notes = text(j)
  const gm = j?.candidates?.[0]?.groundingMetadata ?? {}
  const chunks: { uri: string; title?: string }[] = (gm.groundingChunks ?? []).map((c: any) => ({ uri: c?.web?.uri, title: c?.web?.title })).filter((c: any) => c.uri)
  const realUrls = await Promise.all(chunks.map((c) => resolveUrl(c.uri)))
  const hits: SearchHit[] = chunks.map((c, i) => ({ url: realUrls[i], title: c.title }))
  const supports: { text: string; idx: number[] }[] = (gm.groundingSupports ?? []).map((s: any) => ({
    text: s?.segment?.text ?? '',
    idx: s?.groundingChunkIndices ?? [],
  }))

  // Step 2: structure the notes into the report shape (no tools, JSON out).
  const sourceList = hits.map((h, i) => `[${i}] ${h.title ?? ''} ${h.url}`).join('\n')
  const structured = await ask<any>(
    system,
    `Turn these research notes into the report. Use ONLY facts stated in the notes. For each fact, list in "sourceIds" the numbers of the sources below that support it; do not invent URLs.\n\nNOTES:\n${notes}\n\nSOURCES FOUND BY GOOGLE SEARCH:\n${sourceList || '(none)'}\n\nAdd a "sourceIds" array of numbers to every fact.`,
    tool,
    3000,
  )

  // Attach real, resolved sources to every fact: the ids the model chose, plus any search
  // results Google says support a sentence that matches the fact.
  for (const f of structured.facts ?? []) {
    const ids = new Set<number>((f.sourceIds ?? []).filter((n: unknown) => Number.isInteger(n)))
    for (const s of supports) if (overlap(f.claim ?? '', s.text) >= 0.5) s.idx.forEach((n) => ids.add(n))
    const fromGrounding = [...ids].filter((n) => hits[n]).map((n) => ({ url: hits[n].url, title: hits[n].title, outlet: hits[n].title }))
    const own = (f.sources ?? []).filter((s: any) => s?.url && !/grounding-api-redirect/.test(s.url))
    f.sources = [...fromGrounding, ...own].slice(0, 3)
    delete f.sourceIds
  }
  return { data: structured as T, searches, hits }
}
