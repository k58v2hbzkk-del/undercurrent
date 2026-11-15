import { ENV } from './config.js'
import { addSpend } from './engine/store.js'
import * as gemini from './providers/gemini.js'

/**
 * The agent's brain. Two providers: Google Gemini (with Google Search grounding) and
 * Claude (with the built-in web search tool). For Claude, `ask` forces a structured answer through a single tool; `research` also lets Claude use
 * the built-in web search tool before it answers.
 */

export interface ToolSpec {
  name: string
  description: string
  input_schema: Record<string, unknown>
}

export interface SearchHit {
  url: string
  title?: string
  pageAge?: string
}

export interface LlmResult<T> {
  data: T
  searches: number
  hits: SearchHit[]
}

// Rough list prices per million tokens, used only for the daily spend cap.
const PRICE: Record<string, [number, number]> = {
  haiku: [1, 5],
  sonnet: [3, 15],
  opus: [15, 75],
}
function priceFor(model: string): [number, number] {
  const k = Object.keys(PRICE).find((p) => model.includes(p))
  return PRICE[k ?? 'sonnet']
}

async function call(body: Record<string, unknown>): Promise<any> {
  if (!ENV.ANTHROPIC_KEY) throw new Error('ANTHROPIC_API_KEY is not set')
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': ENV.ANTHROPIC_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    })
    const j: any = await res.json().catch(() => ({}))
    if (res.ok) return j
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)))
      continue
    }
    throw new Error(`Claude ${res.status}: ${JSON.stringify(j?.error ?? j).slice(0, 300)}`)
  }
}

function account(j: any, model: string): number {
  const u = j?.usage ?? {}
  const [pin, pout] = priceFor(model)
  const searches = Number(u?.server_tool_use?.web_search_requests ?? 0)
  const usd =
    ((u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)) * (pin / 1e6) +
    (u.cache_read_input_tokens ?? 0) * (pin / 10 / 1e6) +
    (u.output_tokens ?? 0) * (pout / 1e6) +
    searches * 0.01
  addSpend(usd)
  return searches
}

function collectHits(content: any[]): SearchHit[] {
  const hits: SearchHit[] = []
  for (const b of content ?? []) {
    if (b?.type === 'web_search_tool_result' && Array.isArray(b.content)) {
      for (const r of b.content) if (r?.url) hits.push({ url: r.url, title: r.title, pageAge: r.page_age })
    }
  }
  return hits
}

/** One structured answer, no web access. */
async function claudeAsk<T>(system: string, user: string, tool: ToolSpec, maxTokens = 1500): Promise<T> {
  const j = await call({
    model: ENV.MODEL,
    max_tokens: maxTokens,
    system,
    tools: [tool],
    tool_choice: { type: 'tool', name: tool.name },
    messages: [{ role: 'user', content: user }],
  })
  account(j, ENV.MODEL)
  const use = (j.content ?? []).find((b: any) => b.type === 'tool_use' && b.name === tool.name)
  if (!use) throw new Error(`no ${tool.name} answer`)
  return use.input as T
}

/**
 * Research with live web search, then a structured report.
 * Claude searches as needed (up to maxSearches) and must finish by calling the report tool.
 */
async function claudeResearch<T>(
  system: string,
  user: string,
  tool: ToolSpec,
  maxSearches = ENV.MAX_SEARCHES,
  maxTokens = 4000,
): Promise<LlmResult<T>> {
  const tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: maxSearches }, tool]
  const messages: any[] = [{ role: 'user', content: user }]
  let searches = 0
  const hits: SearchHit[] = []
  // A long research turn can pause mid-way (stop_reason "pause_turn"); continue it a few times.
  for (let turn = 0; turn < 4; turn++) {
    const j = await call({ model: ENV.MODEL, max_tokens: maxTokens, system, tools, messages })
    searches += account(j, ENV.MODEL)
    hits.push(...collectHits(j.content))
    const use = (j.content ?? []).find((b: any) => b.type === 'tool_use' && b.name === tool.name)
    if (use) return { data: use.input as T, searches, hits }
    if (j.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: j.content })
      continue
    }
    // Finished without the report: ask for it explicitly, no more searching.
    messages.push({ role: 'assistant', content: j.content })
    messages.push({ role: 'user', content: `Now call ${tool.name} with your findings. Do not search again.` })
    const k = await call({
      model: ENV.MODEL,
      max_tokens: maxTokens,
      system,
      tools: [tool],
      tool_choice: { type: 'tool', name: tool.name },
      messages,
    })
    account(k, ENV.MODEL)
    const use2 = (k.content ?? []).find((b: any) => b.type === 'tool_use' && b.name === tool.name)
    if (use2) return { data: use2.input as T, searches, hits }
    break
  }
  throw new Error(`research ended without a ${tool.name} report`)
}

/** Which brain to use: explicit PROVIDER, else whichever key is set (Gemini wins if both). */
export function provider(): 'gemini' | 'anthropic' {
  const p = (process.env.PROVIDER ?? '').toLowerCase()
  if (p === 'gemini' || p === 'anthropic') return p
  return process.env.GEMINI_API_KEY ? 'gemini' : 'anthropic'
}

export function modelLabel(): string {
  return provider() === 'gemini' ? (process.env.GEMINI_MODELS ?? 'gemini-3.8-flash').split(',')[0] : ENV.MODEL
}

export function ask<T>(system: string, user: string, tool: ToolSpec, maxTokens = 1500): Promise<T> {
  return provider() === 'gemini' ? gemini.ask<T>(system, user, tool, maxTokens) : claudeAsk<T>(system, user, tool, maxTokens)
}

export function research<T>(system: string, user: string, tool: ToolSpec, maxSearches = ENV.MAX_SEARCHES): Promise<LlmResult<T>> {
  return provider() === 'gemini' ? gemini.research<T>(system, user, tool, maxSearches) : claudeResearch<T>(system, user, tool, maxSearches)
}
