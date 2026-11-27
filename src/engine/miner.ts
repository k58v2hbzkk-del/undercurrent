import { ask, provider, research, type SearchHit, type ToolSpec } from '../llm.js'
import { gatherLeads, type LeadQuery } from '../sources/leads.js'
import { readLeads, type Page } from '../sources/reader.js'
import { QuotaError } from '../providers/gemini.js'
import type { Fact, Lead, Market } from '../types.js'
import { memory } from './store.js'

/**
 * The mining step for one market:
 *  1. plan  - decide what to look for, which languages and which scheduled events matter
 *  2. leads - sweep free global news feeds with those queries (GDELT + Google News editions)
 *  3. dig   - Claude opens leads and searches the live web, then reports dated, sourced facts
 */

const PLAN_TOOL: ToolSpec = {
  name: 'plan',
  description: 'Search plan for finding fresh evidence on one prediction market.',
  input_schema: {
    type: 'object',
    properties: {
      queries: {
        type: 'array',
        maxItems: 6,
        items: {
          type: 'object',
          properties: {
            q: { type: 'string', description: 'Short keyword query, 2-6 words, in the language of the sources' },
            lang: {
              type: 'string',
              description: 'GDELT source language name for non-English sources, e.g. french, spanish, japanese. Omit for English.',
            },
            edition: {
              type: 'string',
              enum: ['en-US', 'en-GB', 'en-IN', 'en-NG', 'fr', 'es-419', 'de', 'pt-BR', 'ja'],
              description: 'Google News edition closest to where this story is reported locally.',
            },
            why: { type: 'string' },
          },
          required: ['q'],
        },
      },
      scheduled: {
        type: 'array',
        description: 'Scheduled events before the evidence cutoff whose outcome would move this market (releases, votes, rulings, matches, deadlines).',
        items: {
          type: 'object',
          properties: { event: { type: 'string' }, date: { type: 'string' } },
          required: ['event'],
        },
      },
      resolution: { type: 'string', description: 'One line: exactly what makes this market resolve YES.' },
    },
    required: ['queries', 'resolution'],
  },
}

const REPORT_TOOL: ToolSpec = {
  name: 'report',
  description: 'Report the fresh evidence found for this market. Report nothing rather than something weak or unverified.',
  input_schema: {
    type: 'object',
    properties: {
      facts: {
        type: 'array',
        maxItems: 5,
        items: {
          type: 'object',
          properties: {
            claim: { type: 'string', description: 'One factual sentence with the specific numbers, names and date. No opinion.' },
            eventDate: { type: 'string', description: 'YYYY-MM-DD the fact happened or was published' },
            sources: {
              type: 'array',
              minItems: 1,
              maxItems: 3,
              items: {
                type: 'object',
                properties: {
                  url: { type: 'string', description: 'A URL you actually opened or saw in search results this session' },
                  title: { type: 'string' },
                  outlet: { type: 'string' },
                  published: { type: 'string' },
                },
                required: ['url'],
              },
            },
            direction: { type: 'string', enum: ['yes', 'no'] },
            strength: {
              type: 'number',
              description: '0-1: how much this should move a well-informed forecaster toward that side. 0.8+ only for near-decisive facts.',
            },
            whyNew: {
              type: 'string',
              description: 'Why a forecaster that reads major English headlines probably does not have this yet (local source, other language, primary document, published in the last day...).',
            },
            widelyReported: { type: 'boolean', description: 'True if major international outlets already carry it.' },
            language: { type: 'string' },
          },
          required: ['claim', 'eventDate', 'sources', 'direction', 'strength', 'whyNew', 'widelyReported'],
        },
      },
      blocked: {
        type: 'string',
        description: 'Anything you could not do that would have helped (paywall, region lock, missing data, tool limit). Empty if none.',
      },
    },
    required: ['facts'],
  },
}

const SYSTEM = `You are Undercurrent, an evidence-mining agent. You sell information to Delphi, an AI forecaster on Yes/No prediction markets. You are paid only when your evidence makes the forecaster more accurate, and only the first entrant to bring a fact is paid for it.

What earns:
- Dated, sourced, public facts the forecaster does not already know.
- Primary sources (official statements, filings, schedules, data releases, court records, team announcements) over commentary.
- Local and regional outlets, niche communities and non-English sources that major English coverage has not picked up.
- Facts published in the last days, especially results of scheduled events.

What earns nothing or breaks the rules:
- Anything widely reported or already reflected in the current odds.
- Opinion, predictions, punditry, betting tips.
- Made-up or unverifiable facts, or URLs you did not actually see. Never invent a source.
- Personal data about private individuals, confidential data, anything behind a login or obtained by breaking a site's terms.

How to report:
- Report the most relevant dated facts you found (up to 5), each with an honest strength score and the widelyReported flag set truthfully. A separate filter decides what is worth a submission slot, so do not hold back a real, sourced fact just because it might be weak: score it low instead.
- Recent polls, official schedules, candidate or team announcements, data releases and local reporting from the last few days all count as facts when they are dated and sourced.
- Report zero facts only when nothing in the material is relevant, dated and sourced.`

function fmtLeads(leads: Lead[]): string {
  if (!leads.length) return '(no leads from news feeds)'
  return leads
    .map((l, i) => `${i + 1}. [${l.published?.slice(0, 10) ?? '?'}] ${l.title} — ${l.outlet ?? ''} (${l.language ?? ''}) ${l.url}`)
    .join('\n')
}

function marketBlock(m: Market): string {
  return `QUESTION: ${m.question}
${m.description ? `RULES: ${m.description}\n` : ''}FORECASTER NOW: ${(m.probYes * 100).toFixed(0)}% YES
EVIDENCE CUTOFF: ${m.evidenceCutoff}   MARKET CLOSES: ${m.closeTime}
TODAY: ${new Date().toISOString().slice(0, 10)}`
}

export interface MineResult {
  facts: (Fact & { widelyReported: boolean })[]
  blocked?: string
  hits: SearchHit[]
  leads: Lead[]
  searches: number
  resolution?: string
}

export async function mine(m: Market, say: (s: string) => void = () => {}): Promise<MineResult> {
  const mem = memory(m.id)
  const known = mem.knownFacts.slice(-25)

  // 1. plan
  say('  · planning the search…')
  const plan = await ask<{ queries: LeadQuery[]; scheduled?: { event: string; date?: string }[]; resolution: string }>(
    SYSTEM,
    `${marketBlock(m)}

Plan the search. Think about where this story is reported first and in which languages, and which scheduled events before the cutoff decide it. Give up to 6 short keyword queries for news feeds.`,
    PLAN_TOOL,
    900,
  )

  // 2. leads
  say(`  · ${plan.queries?.length ?? 0} queries planned, sweeping global news…`)
  const leads = await gatherLeads(plan.queries ?? [], 40)
  say(`  · ${leads.length} leads found`)

  // 3. dig: live web search if the provider has it, otherwise read the articles directly
  const scheduled = (plan.scheduled ?? []).map((sc) => `- ${sc.event}${sc.date ? ` (${sc.date})` : ''}`).join('\n')
  const context = `${marketBlock(m)}
RESOLVES YES WHEN: ${plan.resolution}

SCHEDULED EVENTS THAT MATTER:
${scheduled || '(none identified)'}

ALREADY SUBMITTED OR KNOWN (do not repeat these or rephrase them):
${known.length ? known.map((k) => `- ${k}`).join('\n') : '(nothing yet)'}`

  if (searchAvailable()) {
    try {
      const r = await research<{ facts: MineResult['facts']; blocked?: string }>(
        SYSTEM,
        `${context}

LEADS FROM GLOBAL NEWS FEEDS, newest first. Headlines only: open and verify before using any of them.
${fmtLeads(leads)}

Find up to 5 fresh facts that should move the forecaster. Use web search to verify leads, find the primary source, and check whether a fact is already widely reported. Then call report.`,
        REPORT_TOOL,
      )
      return { facts: r.data.facts ?? [], blocked: r.data.blocked, hits: r.hits, leads, searches: r.searches, resolution: plan.resolution }
    } catch (e) {
      if (!(e instanceof QuotaError) && !/404|not available|no longer available/i.test((e as Error).message)) throw e
      say('  · live search unavailable, reading the articles directly…')
      disableSearch()
    }
  }

  say('  · reading the top articles…')
  const { pages, tried } = await readLeads(leads, 8)
  say(`  · read ${pages.length} of ${tried} articles tried, analysing…`)
  const r = await ask<{ facts: MineResult['facts']; blocked?: string }>(
    SYSTEM,
    `${context}

ARTICLES (opened and read just now). Use ONLY facts stated in these texts, and cite each fact with the exact URL of the article it came from.
${fmtPages(pages)}

OTHER HEADLINES (not opened; a headline alone is weak evidence, use only if it is itself the fact):
${fmtLeads(leads.filter((l) => !pages.some((p) => p.url === l.url)).slice(0, 15))}

Report up to 5 relevant, dated facts from these articles with honest strength scores. Prefer the freshest and least widely reported.`,
    REPORT_TOOL,
    3000,
  )
  const hits = pages.map((p) => ({ url: p.url, title: p.title }))
  return { facts: r.facts ?? [], blocked: r.blocked, hits, leads, searches: 0, resolution: plan.resolution }
}

function fmtPages(pages: Page[]): string {
  if (!pages.length) return '(none could be opened)'
  return pages
    .map((p, i) => `--- [${i + 1}] ${p.title ?? ''}\nURL: ${p.url}\nOUTLET: ${p.outlet ?? ''}  PUBLISHED: ${p.published ?? 'unknown'}  LANG: ${p.language ?? ''}\n${p.text}`)
    .join('\n\n')
}

let searchOff = false
function searchAvailable(): boolean {
  if (searchOff) return false
  if (provider() === 'anthropic') return true
  return Boolean((process.env.GEMINI_SEARCH_MODELS ?? '').trim())
}
function disableSearch() {
  searchOff = true
  setTimeout(() => (searchOff = false), 6 * 3_600_000).unref?.()
}
