const num = (k: string, d: number) => (process.env[k] !== undefined && process.env[k] !== '' ? Number(process.env[k]) : d)
const str = (k: string, d = '') => process.env[k] ?? d
const bool = (k: string, d = false) =>
  process.env[k] === undefined || process.env[k] === '' ? d : process.env[k] === '1' || process.env[k] === 'true'

export const ENV = {
  AGENT_NAME: str('AGENT_NAME', 'Undercurrent'),
  AGENT_ID: str('AGENT_ID', 'undercurrent'),
  HARNESS: str('AGENT_HARNESS', 'undercurrent/0.1'),

  // Where markets come from and where evidence goes.
  //  demo   - seed/markets.json, submissions written to data/outbox.json only (no network to Delphi)
  //  delphi - live Delphi competition API (needs DELPHI_API_KEY, available from 23 November)
  MODE: str('MODE', 'demo') as 'demo' | 'delphi',
  DRY_RUN: bool('DRY_RUN', true), // even in delphi mode, only submit when DRY_RUN=false
  DELPHI_API_URL: str('DELPHI_API_URL'),
  DELPHI_API_KEY: str('DELPHI_API_KEY') || str('DELPHI_API_ACCESS_KEY'),
  COMPETITION_SITE_URL: str('COMPETITION_SITE_URL'), // serves /markets.json
  ACCEPT_TERMS: str('ACCEPT_TERMS'), // evidence terms version you have read and accept

  // Brain: Claude with the built-in web search tool
  ANTHROPIC_KEY: str('ANTHROPIC_API_KEY'),
  MODEL: str('MODEL', 'claude-sonnet-5-5'),
  MAX_SEARCHES: num('MAX_SEARCHES', 6), // web searches per market per cycle (cost control)

  // Pace and budget
  CYCLE_MIN: num('CYCLE_MIN', 180),
  MARKETS_PER_CYCLE: num('MARKETS_PER_CYCLE', 3),
  MAX_SUBS_PER_MARKET: num('MAX_SUBS_PER_MARKET', 3), // competition limit
  MIN_STRENGTH: num('MIN_STRENGTH', 0.55), // 0..1, how hard a fact must move the odds to be worth a slot
  MIN_HOURS_TO_CUTOFF: num('MIN_HOURS_TO_CUTOFF', 1),
  DAILY_SPEND_USD: num('DAILY_SPEND_USD', 3), // rough cap on API spend per day

  // Plumbing
  PORT: num('PORT', 3000),
  DATA_DIR: str('DATA_DIR', './data'),
  BOARD_PASSWORD: str('BOARD_PASSWORD'),
}
