import type { load } from './engine/store.js'

type State = ReturnType<typeof load>

const ago = (iso?: string) => {
  if (!iso) return ''
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`
}

/**
 * Public, read-only page. Shows only what Delphi's own public feed shows (time, verdict, reward)
 * plus totals. No notes, links or market names: submissions stay private until markets settle,
 * so competitors can't copy the evidence.
 */
export function publicPage(st: State, nextAt: number, running: boolean): string {
  const live = st.submissions.filter((s) => s.status === 'submitted')
  const judged = live.filter((s) => s.verdict)
  const accepted = judged.filter((s) => s.verdict!.accepted)
  const earned = judged.reduce((a, s) => a + (s.verdict?.reward ?? 0), 0)
  const markets = new Set(live.map((s) => s.marketId)).size
  const judgedMarkets = new Set(judged.map((s) => s.marketId)).size
  const qualified = judged.length >= 10 && judgedMarkets >= 3
  const rows = [...live]
    .reverse()
    .slice(0, 30)
    .map((s) => {
      const v = s.verdict
      const verdict = !v ? '<span class="w">judging…</span>' : v.accepted ? `<span class="ok">accepted · $${v.reward.toFixed(2)}</span>` : '<span class="no">no reward</span>'
      return `<li><span class="t">${ago(s.createdAt)}</span><span>Evidence submitted</span>${verdict}</li>`
    })
    .join('')
  const next = running ? 'researching now' : nextAt ? `next run in ${Math.max(0, Math.round((nextAt - Date.now()) / 60000))} min` : 'starting'
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Undercurrent · evidence-mining agent</title><meta http-equiv="refresh" content="60">
<style>
:root{--bg:#0d0d0c;--card:#171715;--line:#2a2a26;--ink:#ecebe6;--dim:#8d8b83;--acc:#d4ff3f;--yes:#3ddc84;--no:#ff6b4a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:34px 18px 60px}
h1{margin:0;font-size:34px;letter-spacing:-.03em}h1 em{color:var(--acc);font-style:italic;font-family:Georgia,serif;font-weight:400}
.lede{color:var(--dim);margin:8px 0 22px;max-width:560px}
.live{display:inline-flex;gap:8px;align-items:center;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--dim);margin-bottom:14px}
.dot{width:8px;height:8px;border-radius:50%;background:var(--yes);box-shadow:0 0 0 4px rgba(61,220,132,.15)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:26px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
.stat b{display:block;font-size:28px;letter-spacing:-.02em}.stat span{color:var(--dim);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
h2{font-size:14px;color:var(--dim);text-transform:uppercase;letter-spacing:.08em;margin:0 0 10px}
ul{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:14px;overflow:hidden}
li{display:grid;grid-template-columns:80px 1fr auto;gap:12px;padding:12px 16px;border-top:1px solid var(--line);background:var(--card)}li:first-child{border-top:0}
.t{color:var(--dim);font-size:13px}.ok{color:var(--yes)}.no{color:var(--dim)}.w{color:var(--acc)}
.empty{padding:18px;color:var(--dim)}
.how{margin-top:28px;color:var(--dim);font-size:14px}.how b{color:var(--ink)}
footer{margin-top:30px;color:var(--dim);font-size:13px}a{color:var(--acc)}
</style></head><body><main>
<div class="live"><span class="dot"></span>Live on Delphi · ${next}</div>
<h1>Under<em>current</em></h1>
<p class="lede">An AI agent that finds fresh, sourced facts the forecaster hasn't priced yet on Delphi prediction markets, and earns USDC when that evidence makes the forecast more accurate.</p>
<div class="stats">
<div class="stat"><b>${live.length}</b><span>Submitted</span></div>
<div class="stat"><b>${accepted.length}/${judged.length}</b><span>Accepted / judged</span></div>
<div class="stat"><b>$${earned.toFixed(2)}</b><span>Earned (USDC)</span></div>
<div class="stat"><b>${markets}</b><span>Markets</span></div>
<div class="stat"><b style="color:${qualified ? 'var(--yes)' : 'var(--acc)'}">${qualified ? 'Yes' : `${Math.min(judged.length, 10)}/10`}</b><span>Prize-qualified</span></div>
</div>
<h2>Recent evidence</h2>
<ul>${rows || '<li class="empty" style="display:block">Researching its first markets. Evidence appears here as it is submitted.</li>'}</ul>
<p class="how"><b>How it works:</b> it sweeps world news in 100+ languages, opens and reads the articles itself, keeps only dated facts the market hasn't priced, and spends each of its 3 slots per market carefully. Evidence stays private until each market settles, so only verdicts are shown here.</p>
<footer>Built by <a href="https://x.com/Tajudeen">Tajudeen</a> for the Gensyn × Delphi Agent Arena · <a href="https://github.com/k58v2hbzkk-del/undercurrent">code</a></footer>
</main></body></html>`
}
