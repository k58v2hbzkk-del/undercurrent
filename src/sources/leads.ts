import { XMLParser } from 'fast-xml-parser'
import type { Lead } from '../types.js'

/**
 * Free, keyless news feeds used to find leads the big English search results miss.
 *  - GDELT: global news in 100+ languages, updated every 15 minutes
 *  - Google News RSS: the same query run through several country editions
 * Leads are headlines only. Claude opens and checks them before anything is submitted.
 */

const UA = 'Mozilla/5.0 (compatible; Undercurrent/0.1; evidence research agent)'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** GDELT seendate looks like 20261115T081500Z */
function gdeltDate(s?: string): string | undefined {
  const m = s?.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/)
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : undefined
}

let lastGdelt = 0
export async function gdelt(query: string, opts: { days?: number; lang?: string; max?: number } = {}): Promise<Lead[]> {
  // GDELT asks for at most one request every 5 seconds
  const wait = 5200 - (Date.now() - lastGdelt)
  if (wait > 0) await sleep(wait)
  lastGdelt = Date.now()
  const q = opts.lang ? `${query} sourcelang:${opts.lang}` : query
  const url =
    'https://api.gdeltproject.org/api/v2/doc/doc?' +
    new URLSearchParams({
      query: q,
      mode: 'ArtList',
      format: 'json',
      sort: 'DateDesc',
      maxrecords: String(opts.max ?? 25),
      timespan: `${opts.days ?? 4}d`,
    })
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20_000) })
    const text = await r.text()
    if (!r.ok || !text.trim().startsWith('{')) return [] // GDELT answers query errors in plain text
    const j = JSON.parse(text)
    return (j.articles ?? []).map((a: any) => ({
      title: a.title,
      url: a.url,
      published: gdeltDate(a.seendate),
      outlet: a.domain,
      language: a.language,
      via: 'gdelt' as const,
    }))
  } catch {
    return []
  }
}

/** Google News editions to sweep: [hl, gl, ceid] */
export const EDITIONS: [string, string, string][] = [
  ['en-US', 'US', 'US:en'],
  ['en-GB', 'GB', 'GB:en'],
  ['en-IN', 'IN', 'IN:en'],
  ['en-NG', 'NG', 'NG:en'],
  ['fr', 'FR', 'FR:fr'],
  ['es-419', 'MX', 'MX:es-419'],
  ['de', 'DE', 'DE:de'],
  ['pt-BR', 'BR', 'BR:pt-419'],
  ['ja', 'JP', 'JP:ja'],
]

const xml = new XMLParser({ ignoreAttributes: false })
export async function gnews(query: string, edition: [string, string, string], days = 4): Promise<Lead[]> {
  const [hl, gl, ceid] = edition
  const url =
    'https://news.google.com/rss/search?' + new URLSearchParams({ q: `${query} when:${days}d`, hl, gl, ceid })
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) })
    if (!r.ok) return []
    const doc = xml.parse(await r.text())
    let items = doc?.rss?.channel?.item ?? []
    if (!Array.isArray(items)) items = [items]
    return items.slice(0, 15).map((it: any) => ({
      title: String(it.title ?? ''),
      url: String(it.link ?? ''),
      published: it.pubDate ? new Date(it.pubDate).toISOString() : undefined,
      outlet: typeof it.source === 'object' ? it.source['#text'] : it.source,
      language: hl,
      via: 'gnews' as const,
    }))
  } catch {
    return []
  }
}

/** Bing News RSS. Its links carry the real article address in the url= parameter. */
export function bingTarget(link: string): string {
  try {
    const u = new URL(link)
    const t = u.searchParams.get('url')
    return t ? decodeURIComponent(t) : link
  } catch {
    return link
  }
}

export async function bing(query: string, market = 'en-US'): Promise<Lead[]> {
  const url = 'https://www.bing.com/news/search?' + new URLSearchParams({ q: query, format: 'rss', mkt: market, qft: 'sortbydate="1"' })
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) })
    if (!r.ok) return []
    const doc = xml.parse(await r.text())
    let items = doc?.rss?.channel?.item ?? []
    if (!Array.isArray(items)) items = [items]
    return items.slice(0, 15).map((it: any) => {
      const target = bingTarget(String(it.link ?? ''))
      let outlet = it['News:Source'] ?? it['news:source']
      if (!outlet) try { outlet = new URL(target).hostname.replace(/^www\./, '') } catch { /* ignore */ }
      return {
        title: String(it.title ?? ''),
        url: target,
        published: it.pubDate ? new Date(it.pubDate).toISOString() : undefined,
        outlet: typeof outlet === 'string' ? outlet : undefined,
        language: market,
        via: 'bing' as const,
      }
    })
  } catch {
    return []
  }
}

const BING_MARKET: Record<string, string> = {
  'en-US': 'en-US', 'en-GB': 'en-GB', 'en-IN': 'en-IN', 'en-NG': 'en-NG', fr: 'fr-FR', 'es-419': 'es-MX', de: 'de-DE', 'pt-BR': 'pt-BR', ja: 'ja-JP',
}

export interface LeadQuery {
  q: string
  lang?: string // GDELT sourcelang name, e.g. "french", "spanish"
  edition?: string // Google News hl code, e.g. "fr", "en-NG"
}

/** Run every planned query through both feeds, then de-duplicate and keep the newest. */
export async function gatherLeads(queries: LeadQuery[], max = 40): Promise<Lead[]> {
  const out: Lead[] = []
  for (const lq of queries) {
    out.push(...(await gdelt(lq.q, { lang: lq.lang })))
    out.push(...(await bing(lq.q, BING_MARKET[lq.edition ?? 'en-US'] ?? 'en-US')))
    const eds = lq.edition ? EDITIONS.filter((e) => e[0] === lq.edition) : [EDITIONS[0]]
    for (const ed of eds) out.push(...(await gnews(lq.q, ed)))
  }
  const seen = new Set<string>()
  const uniq = out.filter((l) => {
    const k = (l.title || l.url).toLowerCase().replace(/\W+/g, ' ').trim().slice(0, 90)
    if (!l.url || seen.has(k)) return false
    seen.add(k)
    return true
  })
  uniq.sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''))
  return uniq.slice(0, max)
}
