import type { Lead } from '../types.js'

/**
 * Opens news articles and pulls out readable text, so the model can read sources directly
 * without a paid search tool. Public pages only; anything that fails or is a login wall is skipped.
 */

// A normal browser identity: many news sites refuse unknown bots on public article pages.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

/**
 * Google News RSS links point to a wrapper page. Resolve one to the publisher's URL with the same
 * public endpoint the Google News site uses. Best effort: returns null if Google changes it.
 */
export async function decodeGoogleNews(link: string): Promise<string | null> {
  const id = link.match(/\/articles\/([^?]+)/)?.[1]
  if (!id) return null
  try {
    const page = await (await fetch(`https://news.google.com/rss/articles/${id}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10_000) })).text()
    const sig = page.match(/data-n-a-sg="([^"]+)"/)?.[1]
    const ts = page.match(/data-n-a-ts="([^"]+)"/)?.[1]
    if (!sig || !ts) return null
    const inner = JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sig])
    const body = 'f.req=' + encodeURIComponent(JSON.stringify([[['Fbv4je', inner, null, 'generic']]]))
    const r = await fetch('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'user-agent': UA },
      body,
      signal: AbortSignal.timeout(10_000),
    })
    const text = await r.text()
    const m = text.match(/\[\\"garturlres\\",\\"(https?:[^\\"]+)\\"/) ?? text.match(/"garturlres","(https?:[^"]+)"/)
    return m ? m[1] : null
  } catch {
    return null
  }
}

export interface Page {
  url: string // final URL after redirects
  title?: string
  outlet?: string
  published?: string
  text: string
  language?: string
}

function decode(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
}

function meta(html: string, names: string[]): string | undefined {
  for (const n of names) {
    const m =
      html.match(new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${n}["'][^>]*content=["']([^"']+)["']`, 'i')) ??
      html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["']${n}["']`, 'i'))
    if (m) return decode(m[1])
  }
  return undefined
}

export function extract(html: string): { title?: string; published?: string; text: string } {
  const title = meta(html, ['og:title', 'twitter:title']) ?? html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]
  const published = meta(html, ['article:published_time', 'datePublished', 'pubdate', 'date', 'dc.date', 'parsely-pub-date'])
  let body = html
  const article = html.match(/<article[\s\S]*?<\/article>/i)
  if (article && article[0].length > 1500) body = article[0]
  const text = decode(
    body
      .replace(/<(script|style|noscript|svg|nav|footer|header|form|aside)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>|<\/p>|<\/h\d>|<\/li>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
  return { title: title ? decode(title).trim() : undefined, published, text }
}

export async function readPage(lead: Lead, maxChars = 2500): Promise<Page | null> {
  try {
    let target = lead.url
    if (/news\.google\.com/.test(target)) {
      const real = await decodeGoogleNews(target)
      if (!real) return null
      target = real
    }
    const r = await fetch(target, {
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.9' },
      redirect: 'follow',
      signal: AbortSignal.timeout(12_000),
    })
    if (!r.ok || !/html/i.test(r.headers.get('content-type') ?? '')) return null
    const final = r.url || target
    if (/news\.google\.com/.test(final)) return null // Google News wrapper page, not the article
    const html = (await r.text()).slice(0, 1_500_000)
    const x = extract(html)
    if (x.text.length < 300) return null
    return {
      url: final,
      title: x.title ?? lead.title,
      outlet: lead.outlet,
      published: x.published ?? lead.published,
      text: x.text.slice(0, maxChars),
      language: lead.language,
    }
  } catch {
    return null
  }
}

/**
 * Read up to `n` leads, a few at a time, trying at most `maxTries`. Direct links (GDELT, Bing) come
 * first, newest first, one article per outlet so a single site cannot crowd out the rest.
 */
export async function readLeads(leads: Lead[], n = 8, maxTries = 24): Promise<{ pages: Page[]; tried: number }> {
  const direct = leads.filter((l) => l.via !== 'gnews')
  const wrapped = leads.filter((l) => l.via === 'gnews')
  const seenOutlet = new Set<string>()
  const ordered = [...direct, ...wrapped].filter((l) => {
    const k = (l.outlet ?? '').toLowerCase()
    if (k && seenOutlet.has(k)) return false
    if (k) seenOutlet.add(k)
    return true
  })
  const pages: Page[] = []
  let tried = 0
  for (let i = 0; i < ordered.length && pages.length < n && tried < maxTries; i += 6) {
    const batch = ordered.slice(i, i + 6)
    tried += batch.length
    const got = await Promise.all(batch.map((l) => readPage(l)))
    for (const p of got) if (p && pages.length < n && !pages.some((x) => x.url === p.url)) pages.push(p)
  }
  return { pages, tried }
}
