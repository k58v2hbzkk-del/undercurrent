import { modelLabel } from './llm.js'
import http from 'node:http'
import { ENV } from './config.js'
import { board } from './board.js'
import { publicPage } from './public.js'
import { current, cycle, isRunning, type CycleLog } from './engine/run.js'
import { load } from './engine/store.js'

let lastLog: CycleLog | null = null
let nextAt = 0

async function runOnce() {
  if (isRunning()) return
  try {
    lastLog = await cycle()
  } catch (e) {
    console.error('cycle error:', e)
    lastLog = { at: new Date().toISOString(), lines: [`error: ${(e as Error).message}`], submitted: 0 }
  }
}

function authed(req: http.IncomingMessage, url: URL): boolean {
  if (!ENV.BOARD_PASSWORD) return true
  return url.searchParams.get('key') === ENV.BOARD_PASSWORD || req.headers['x-board-key'] === ENV.BOARD_PASSWORD
}

async function main() {
  console.log(`${ENV.AGENT_NAME} · mode=${ENV.MODE} · dry-run=${ENV.DRY_RUN} · model=${modelLabel()}`)
  if (ENV.MODE === 'delphi') {
    const { termsStatus } = await import('./markets/delphi.js')
    console.log(await termsStatus().catch((e) => `terms check failed: ${(e as Error).message}`))
  }
  if (process.argv.includes('--once')) {
    await runOnce()
    return
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/health') return void res.end('ok')
    if (!authed(req, url)) {
      // no password: the public read-only page
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return void res.end(publicPage(load(), nextAt, isRunning()))
    }
    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return void res.end(JSON.stringify({ state: load(), lastLog, nextAt }, null, 2))
    }
    if (url.pathname === '/run' && req.method === 'POST') {
      void runOnce()
      res.writeHead(303, { location: `/${url.search}` })
      return void res.end()
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(board(load(), isRunning() ? current : lastLog, nextAt, url.search, isRunning()))
  })
  server.listen(ENV.PORT, () => console.log(`board on :${ENV.PORT}`))

  const loop = async () => {
    await runOnce()
    nextAt = Date.now() + ENV.CYCLE_MIN * 60_000
    setTimeout(loop, ENV.CYCLE_MIN * 60_000)
  }
  setTimeout(loop, 5_000)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
