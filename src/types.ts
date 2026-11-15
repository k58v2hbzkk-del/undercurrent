export type Side = 'yes' | 'no'

/** One Yes/No question on Delphi. */
export interface Market {
  id: string
  question: string
  description?: string
  /** Delphi forecaster's current probability of YES, 0..1 */
  probYes: number
  closeTime: string // ISO
  evidenceCutoff: string // ISO
  rewardPot: number // USDC
  category?: string
  url?: string
}

export interface Source {
  url: string
  title?: string
  published?: string // ISO date if known
  outlet?: string
}

/** A single dated, sourced fact the agent believes the forecaster does not have yet. */
export interface Fact {
  claim: string
  eventDate: string // when it happened or was announced (YYYY-MM-DD)
  sources: Source[]
  direction: Side // which outcome it points to
  strength: number // 0..1, how much it should move the odds
  whyNew: string // why the forecaster probably does not know this
  language?: string
}

export interface Submission {
  marketId: string
  question: string
  side: Side
  note: string
  links: string[]
  facts: Fact[]
  createdAt: string
  status: 'dry-run' | 'submitted' | 'failed'
  remoteId?: string
  verdict?: { accepted: boolean; reward: number; rationale: string; at: string }
  error?: string
}

export interface Lead {
  title: string
  url: string
  published?: string
  outlet?: string
  language?: string
  via: 'gdelt' | 'gnews' | 'bing'
}
