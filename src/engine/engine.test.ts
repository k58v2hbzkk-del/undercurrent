import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'uc-'))
process.env.COMPETITION_END = '2099-01-01T00:00:00Z'

const { filterFacts, similarity } = await import('./filter.js')
const { plan } = await import('./composer.js')
const { rank, uncertainty } = await import('./picker.js')
const { record } = await import('./store.js')

const now = Date.parse('2026-11-20T12:00:00Z')
const market = {
  id: 'm1',
  question: 'Will X happen?',
  probYes: 0.4,
  closeTime: '2026-12-01T00:00:00Z',
  evidenceCutoff: '2026-11-30T00:00:00Z',
  rewardPot: 100,
}
const seen = { hits: [{ url: 'https://local-news.example/story-1' }], leads: [] }
const fact = (o: Partial<any> = {}) => ({
  claim: 'The ministry confirmed on 19 November that the vote is set for 28 November',
  eventDate: '2026-11-19',
  sources: [{ url: 'https://local-news.example/story-1' }],
  direction: 'yes' as const,
  strength: 0.7,
  whyNew: 'local outlet',
  widelyReported: false,
  ...o,
})

test('rejects facts whose source was never seen (no made-up URLs)', () => {
  const r = filterFacts(market, [fact({ sources: [{ url: 'https://invented.example/x' }] })], seen, [], undefined, now)
  assert.equal(r.keep.length, 0)
  assert.match(r.rejected[0].reason, /no source seen/)
})

test('rejects repeats, weak, widely reported, future-dated', () => {
  const known = ['Ministry confirmed on 19 November the vote is set for 28 November']
  assert.equal(filterFacts(market, [fact()], seen, known, undefined, now).keep.length, 0)
  assert.equal(filterFacts(market, [fact({ strength: 0.3 })], seen, [], undefined, now).keep.length, 0)
  assert.equal(filterFacts(market, [fact({ widelyReported: true })], seen, [], undefined, now).keep.length, 0)
  assert.equal(filterFacts(market, [fact({ eventDate: '2026-12-25' })], seen, [], undefined, now).keep.length, 0)
})

test('keeps a good fact and never mixes sides once locked', () => {
  const ok = filterFacts(market, [fact()], seen, [], undefined, now)
  assert.equal(ok.keep.length, 1)
  assert.equal(ok.side, 'yes')
  const locked = filterFacts(market, [fact()], seen, [], 'no', now)
  assert.equal(locked.keep.length, 0)
})

test('picks the side with more room to move the odds', () => {
  const m = { ...market, probYes: 0.9 }
  const r = filterFacts(
    m,
    [fact({ direction: 'yes', strength: 0.7 }), fact({ claim: 'Court blocked the vote on 19 November', direction: 'no', strength: 0.6 })],
    seen,
    [],
    undefined,
    now,
  )
  assert.equal(r.side, 'no')
})

test('saves the last slot unless the fact is very strong or time is short', () => {
  assert.equal(plan(market, 'yes', [fact()], 1, 100).length, 0)
  assert.equal(plan(market, 'yes', [fact({ strength: 0.8 })], 1, 100).length, 1)
  assert.equal(plan(market, 'yes', [fact()], 1, 10).length, 1)
  assert.equal(plan(market, 'yes', [fact()], 3, 100).length, 1)
})

test('similarity and uncertainty helpers', () => {
  assert.ok(similarity('Fed cuts rates by 25bp', 'the Fed cuts rates by 25bp in December') > 0.8)
  assert.equal(uncertainty(0.5), 1)
  assert.equal(uncertainty(1), 0)
})

test('picker skips used-up markets and prefers uncertain, big-pot ones', () => {
  const a = { ...market, id: 'a', probYes: 0.5, rewardPot: 300 }
  const b = { ...market, id: 'b', probYes: 0.95, rewardPot: 300 }
  const c = { ...market, id: 'c', probYes: 0.5, rewardPot: 300 }
  for (let i = 0; i < 3; i++)
    record({ marketId: 'c', question: '', side: 'yes', note: '', links: [], facts: [], createdAt: '', status: 'dry-run' })
  const r = rank([a, b, c], now)
  assert.deepEqual(r.map((x) => x.market.id), ['a', 'b'])
})
