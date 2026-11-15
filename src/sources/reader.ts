import type { Lead } from '../types.js'

/**
 * Opens news articles and pulls out readable text, so the model can read sources directly
 * without a paid search tool. Public pages only; anything that fails or is a login wall is skipped.
 */

const UA = 'Mozilla/5.0 (compatible; Undercurrent/0.1; evidence research agent)'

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
    const r = await fetch(lead.url, {
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: AbortSignal.timeout(12_000),
    })
    if (!r.ok || !/html/i.test(r.headers.get('content-type') ?? '')) return null
    const final = r.url || lead.url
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

/** Read up to `n` leads, a few at a time. GDELT leads come first: they link straight to the article. */
export async function readLeads(leads: Lead[], n = 8): Promise<Page[]> {
  const ordered = [...leads.filter((l) => l.via === 'gdelt'), ...leads.filter((l) => l.via !== 'gdelt')]
  const pages: Page[] = []
  for (let i = 0; i < ordered.length && pages.length < n; i += 4) {
    const batch = await Promise.all(ordered.slice(i, i + 4).map((l) => readPage(l)))
    for (const p of batch) if (p && pages.length < n) pages.push(p)
  }
  return pages
}
