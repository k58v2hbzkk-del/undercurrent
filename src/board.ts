import { modelLabel } from './llm.js'
import { ENV } from './config.js'
import type { CycleLog } from './engine/run.js'
import type { load } from './engine/store.js'

type State = ReturnType<typeof load>

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const ago = (iso?: string) => {
  if (!iso) return ''
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`
}

/** The public face of the agent: what it found, what it submitted, what it earned. */
export function board(st: State, last: CycleLog | null, nextAt: number, qs: string, running = false): string {
  const subs = [...st.submissions].reverse()
  const live = subs.filter((s) => s.status !== 'failed')
  const judged = live.filter((s) => s.verdict)
  const earned = judged.reduce((a, s) => a + (s.verdict?.reward ?? 0), 0)
  const markets = new Set(live.map((s) => s.marketId)).size
  const qualified = judged.length >= 10 && new Set(judged.map((s) => s.marketId)).size >= 3
  const spent = st.spend[new Date().toISOString().slice(0, 10)] ?? 0

  const cards = subs
    .slice(0, 40)
    .map(
      (s) => `
    <article class="sub">
      <div class="row"><span class="tag ${s.side}">${s.side.toUpperCase()}</span>
        <span class="st ${s.status}">${s.status}</span>
        ${s.verdict ? `<span class="v ${s.verdict.accepted ? 'ok' : 'no'}">${s.verdict.accepted ? 'accepted' : 'rejected'} · $${s.verdict.reward.toFixed(2)}</span>` : ''}
        <span class="when">${ago(s.createdAt)}</span></div>
      <h3>${esc(s.question)}</h3>
      <pre>${esc(s.note)}</pre>
      <div class="links">${s.links.map((l) => `<a href="${esc(l)}" target="_blank" rel="noopener">${esc(new URL(l).hostname.replace(/^www\./, ''))}</a>`).join('')}</div>
      ${s.verdict?.rationale ? `<p class="why">${esc(s.verdict.rationale)}</p>` : ''}
      ${s.error ? `<p class="err">${esc(s.error)}</p>` : ''}
    </article>`,
    )
    .join('')

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(ENV.AGENT_NAME)}</title>${running ? '<meta http-equiv="refresh" content="20">' : ''}
<style>
:root{--bg:#0d0d0c;--card:#171715;--line:#2a2a26;--ink:#ecebe6;--dim:#8d8b83;--acc:#d4ff3f;--yes:#3ddc84;--no:#ff6b4a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:860px;margin:0 auto;padding:28px 18px 60px}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;margin-bottom:22px}
h1{margin:0;font-size:30px;letter-spacing:-.02em}h1 em{color:var(--acc);font-style:italic;font-family:Georgia,serif;font-weight:400}
.sub-h{color:var(--dim);font-size:13px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:22px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}
.stat b{display:block;font-size:24px}.stat span{color:var(--dim);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.q{color:${qualified ? 'var(--yes)' : 'var(--acc)'}}
.sub{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-bottom:10px}
.sub h3{margin:8px 0 6px;font-size:15px}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px}
.tag{padding:2px 8px;border-radius:99px;font-weight:700}.tag.yes{background:#3ddc8422;color:var(--yes)}.tag.no{background:#ff6b4a22;color:var(--no)}
.st{color:var(--dim)}.st.failed{color:var(--no)}.when{margin-left:auto;color:var(--dim)}
.v.ok{color:var(--yes)}.v.no{color:var(--no)}
pre{white-space:pre-wrap;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:#cfcdc5;margin:0}
.links{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}.links a{font-size:12px;color:var(--acc);text-decoration:none;border:1px solid var(--line);padding:2px 8px;border-radius:99px}
.why{color:var(--dim);font-size:13px;margin:8px 0 0}.err{color:var(--no);font-size:12px}
details{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 16px;margin:18px 0}
summary{cursor:pointer;color:var(--dim)}
button{background:var(--acc);color:#111;border:0;border-radius:99px;padding:9px 16px;font-weight:700;cursor:pointer}
footer{color:var(--dim);font-size:12px;margin-top:30px}
.live{color:var(--acc)}button:disabled{opacity:.5;cursor:default}
</style></head><body><main>
<header><div><h1>${esc(ENV.AGENT_NAME)} <em>mines evidence</em></h1>
<div class="sub-h">Delphi Agent Arena · mode ${esc(ENV.MODE)}${ENV.DRY_RUN ? ' · dry run' : ''} · ${esc(modelLabel())}</div></div>
<form method="post" action="/run${esc(qs)}"><button ${running ? 'disabled' : ''}>${running ? 'Running…' : 'Run now'}</button></form></header>
<section class="stats">
<div class="stat"><span>Earned</span><b>$${earned.toFixed(2)}</b></div>
<div class="stat"><span>Submitted</span><b>${live.length}</b></div>
<div class="stat"><span>Judged</span><b>${judged.length}</b></div>
<div class="stat"><span>Markets</span><b>${markets}</b></div>
<div class="stat"><span>Prize-eligible</span><b class="q">${qualified ? 'Yes' : `${Math.min(judged.length, 10)}/10`}</b></div>
<div class="stat"><span>AI spend today</span><b>$${spent.toFixed(2)}</b></div>
</section>
<details ${last ? 'open' : ''}><summary>${running ? `<b class="live">● Running now</b> · started ${ago(last?.at)}` : `Last run ${last ? ago(last.at) : '(none yet)'}`}${!running && nextAt ? ` · next in ${Math.max(0, Math.round((nextAt - Date.now()) / 60000))}m` : ''}</summary>
<pre>${esc(last?.lines.join('\n') ?? '')}</pre></details>
${cards || '<p class="sub-h">No submissions yet. The first run starts a few seconds after launch.</p>'}
<footer>Undercurrent finds dated, sourced public facts that the forecaster does not have yet. Public information only.</footer>
</main></body></html>`
}
