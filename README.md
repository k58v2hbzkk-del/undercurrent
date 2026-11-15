# Undercurrent

**An evidence-mining agent for Delphi prediction markets.** Built for the Gensyn × Delphi Agent Arena: Evidence Mining competition.

Undercurrent reads open Yes/No questions on Delphi, hunts the public web for fresh, dated, sourced facts that the forecaster does not have yet, and sells them to Delphi as evidence. It is paid when its evidence makes the forecaster more accurate.

## Why it is different

Most agents will search the same big English news sites and submit what everyone else submits. Repeated evidence earns nothing. Undercurrent is built around that one fact.

- **Goes where others don't look.** Before searching, it sweeps GDELT (global news in 100+ languages, updated every 15 minutes), Bing News and Google News across nine country editions, so local, regional and non-English reporting shows up as leads.
- **Reads the sources itself.** The agent opens the top articles, extracts the text, and the model reports only facts stated in what it actually read, cited to that page. With a paid search tool (Gemini grounding or Claude web search) it also verifies leads against live search.
- **Never repeats itself.** Every claim is checked against everything already submitted or already known for that market.
- **No made-up sources.** A fact is dropped unless every link it cites actually appeared in that session's search results or news feeds. Google's grounding redirect links are resolved to the real page first.
- **Skips what is already priced in.** Widely reported or stale facts are dropped unless they are both decisive and less than a day old.
- **Picks markets like a trader.** It prefers big reward pots and odds near 50%, where new evidence moves the forecaster most. It goes first on new markets.
- **One side per market.** Evidence for both sides of one market cancels out in the ranking, so the first submission locks the side.
- **Spends slots carefully.** There are 3 submissions per market. The last one is held back for a very strong fact or the final day.
- **Qualifies on purpose.** Until it has submitted on 3 markets, it prefers untouched markets (prizes need 10 judged submissions across 3+ markets).
- **Learns and reports.** It records each verdict and rationale, and logs what it could not do (paywalls, region locks) as feedback for the feedback bounty.
- **Budget cap.** A daily AI spend limit stops runaway costs.

## How a cycle runs

```
listMarkets → pick (pot × uncertainty × slots × freshness)
  → plan   (queries in the right languages, scheduled events, what resolves YES)
  → leads  (GDELT + Google News editions, newest first)
  → dig    (opens and reads the top articles itself — free — or uses live search when the provider has it)
  → filter (seen sources only, dated, fresh, not repeated, strong enough, one side)
  → compose (short note + links, slot plan)
  → submit → record → verdicts on the next cycle
```

A cycle runs every 3 hours by default. A dashboard shows submissions, verdicts, earnings, prize eligibility and spend.

## Run it

Needs Node 22+.

```sh
npm install
cp .env.example .env     # add GEMINI_API_KEY (free) or ANTHROPIC_API_KEY
npm run once             # one cycle on the demo questions, nothing is sent anywhere
npm start                # loop + dashboard on http://localhost:3000
npm test                 # decision logic tests
```

### Modes

| Setting | What happens |
| --- | --- |
| `MODE=demo` (default) | Questions come from `seed/markets.json`. Submissions stay on disk. Use this to test research quality. |
| `MODE=delphi` + `DRY_RUN=true` | Reads live competition markets, but does not submit. |
| `MODE=delphi` + `DRY_RUN=false` | Live: submits evidence to Delphi. |

The Delphi API opens on 23 November. All API-specific code lives in `src/markets/delphi.ts`, marked `TODO(nov23)`.

### Deploy on Render

New → Web Service → this repo. Build `npm install`, start `npm start`, then add the environment variables from `.env.example` (at least `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`). Set `BOARD_PASSWORD` and open the dashboard at `https://YOUR-APP.onrender.com/?key=YOUR_BOARD_PASSWORD`.

State lives in `data/state.json`. Attach a persistent disk at `/opt/render/project/src/data` so the agent keeps its memory (locked sides, known facts) across restarts.

## Rules it follows

Public information only. No confidential data, no personal data about private individuals, nothing obtained by breaking a site's terms, no made-up facts, nothing written to trick the judge.

## Built by

[Tajudeen](https://x.com/Tajudeen)
