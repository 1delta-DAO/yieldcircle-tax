# YieldCircle Tax Records

**Status: in development for the Long Tail hackathon (CoinGecko API × Superteam),
December 2026.** This README describes what is being built. Sections marked _(to come)_
are filled in as the parts ship.

YieldCircle Tax Records turns a year of DeFi lending and borrowing into a tax record.
You pick a year and a currency. You get every deposit, withdrawal, borrow, repayment,
liquidation and loop swap you made, plus every fee and rent deposit each one cost, across
Solana and the EVM chains. Each one is priced from CoinGecko at the moment it happened,
with the price's time and source.

The record downloads as CSV for your tax software or accountant. Anything the tool
found on chain but could not price or reconstruct is **listed as not covered**, never
left out without a word.

It is a new, separate feature of [YieldCircle](https://yieldcircle.io), built from
1 December 2026.

> Not tax advice. The tool records what happened, with reliable prices. On top of that it
> estimates the tax the lending income adds in Germany or the US
> ([how](docs/tax-rules.md)); it is not a tax return.

## How CoinGecko API is used

CoinGecko is the **source of record for every price in the report**:

- **Matching tokens.** `/coins/list?include_platform=true` maps every Solana mint and
  EVM address we see to a CoinGecko coin.
- **Historical prices for listed tokens.** `/coins/{id}/market_chart/range` gives the
  year's prices in the user's own currency (`vs_currency`: USD, EUR, GBP, CHF …). Each
  transaction gets the price of the candle that contains its block time.
- **Long-tail tokens that have a pool but no coin page.** We use the onchain DEX
  endpoints (`/onchain/networks/{network}/tokens/{address}`, then that pool's
  `/ohlcv/{timeframe}`).
- **Fees.** Every network fee and Jito tip is priced in SOL (or ETH) at its own moment,
  from the same data.
- **Showing the source.** Each row records the price, the price's timestamp, whether it
  came from a coin page, an onchain pool or was derived from an underlying asset, and the
  granularity. Rows where CoinGecko and our index disagree by more than 2 % are flagged.

The API key stays in our server (a Cloudflare Worker); nothing in the app holds it.

## How Solana is used

- **Positions on Kamino, Project 0 (marginfi) and Jupiter Lend** come from the 1delta
  position index, which decodes these programs' transactions.
- **A coverage check reads the chain directly.** It finds every obligation, margin
  account and position NFT the wallet owns (`getProgramAccounts`,
  `getTokenAccountsByOwner`). It then lists each account's transactions for the year
  (`getSignaturesForAddress`) and checks that the index has them all. What it doesn't
  have is reported as not covered. See [docs/coverage.md](docs/coverage.md).
- **Costs come from each transaction** (`getTransaction`):
  - the network fee and priority fee (`meta.fee`) and Jito tips;
  - the **rent** paid when an account is opened and refunded when it is closed. Rent is
    tracked as a deposit, and SOL still locked in empty accounts is flagged;
  - the swaps inside a loop, from the wallet's token balance changes.

## Setup

Node 22 and pnpm 10.

```sh
cp .env.example .env    # add your keys; never commit .env
pnpm install
pnpm check              # type check and tests (offline)
pnpm report <wallet> [<wallet> …] --year 2026 --currency EUR
```

### Quick start: paste an address

```sh
pnpm start              # API + website on http://127.0.0.1:8787, and a prompt here
> <address> [<address> …] [2026] [EUR]
```

Each address you paste is run through the local API: the summary, positions and ledger print
in the terminal, the CSVs are saved to `out/<address>-<year>-<currency>/`, and the same
report opens in the browser at the link it prints. `--year` and `--currency` set the
defaults; `pnpm dev` is the same server without the prompt.

### The web page

Connect a wallet or enter one or more addresses, a year and a currency, and get the report: summary, positions,
the ledger with its flags, the not-covered list with explorer links, the CSV downloads, and
a tax estimate for Germany (report in EUR) or the US (report in USD): enter your other
taxable income and it shows the extra tax, line by line, with its assumptions. Pick
**Company** or **Fund** as the taxpayer for the corporate or fund view: accrual basis,
interest paid deducted, corporate tax (or none at fund level and what passes to investors).
`pnpm dev` runs the same API as the Worker on this machine, with the keys from `.env`. The
page is in `web/` (plain HTML, CSS and JS) and the Worker serves it too; `?api=<url>` points
it at another deployment.

### The Worker on this machine

```sh
pnpm dev:worker         # http://localhost:8788
```

This runs the real Worker in Cloudflare's local runtime (`wrangler dev --local`): the
page, the API, and report jobs on a local Queue, with KV and R2 simulated in
`service/.wrangler/`. Keys come from `.env`; restart after changing it. It reads positions
from the same 1delta position index the YieldCircle app uses.

- **Chain reads are deferred by default.** Without a provider `SOLANA_RPC_URL`, reports are
  index-only: every lending event, priced from CoinGecko, but no network fees, tips, rent,
  loop swaps or coverage check (the report says so). `CHAIN_READS=on|off` forces it either
  way; the CLI takes `--chain` / `--no-chain`. The public Solana endpoint cannot be used from
  a Worker: it blocks requests carrying a `CF-Worker` header.
- The script polls for file changes (`CHOKIDAR_USEPOLLING=1`), because a desktop with
  many editors open can run out of inotify instances (`EMFILE`).

### The command line

`pnpm report` writes `yieldcircle-ledger.csv`, `koinly.csv`, `positions.csv` and
`report.json` (summary, coverage, truncation) to `out/<year>-<currency>/` (or `--out`).
`--no-coverage` skips the Solana coverage gate. Without `COINGECKO_API_KEY` it falls back
to the public API, which works but is slow. The public Solana RPC works for a small
wallet; set `SOLANA_RPC_URL` to a paid one for a busy wallet.

Responses are cached in `.cache/` (transactions for good, prices by window).

### Layout

```
core/      the pipeline as pure functions: events, coverage gate, tx detail, prices, rows,
           CSV exports. No I/O: every fetcher is passed in (core/src/types.ts, Fetchers).
service/   fetchers (1delta index, Solana and EVM RPC, CoinGecko) and the Cloudflare Worker.
cli/       pnpm report, pnpm record, pnpm dev (local API + test page).
proxy/     the CoinGecko, position-index and tax-API Workers (docs/proxies.md).
web/       the test page.
fixtures/  reports recorded from mainnet, replayed offline by the golden test.
```

### Fixtures

`pnpm record <case> <wallet> --year 2026 --currency EUR` runs a live report and keeps
every answer it got in `fixtures/<case>/calls.json`, with the CSVs as golden files.
`pnpm check` replays them offline and requires byte-identical CSVs. Record only our own
wallets, or wallets whose owners agreed: a fixture holds the addresses.

### The Worker

`pnpm deploy:all` ([scripts/deploy.sh](scripts/deploy.sh)) does all of the below, plus the proxy
Workers and the Pages site. The Worker configs are gitignored (account ids, domains): copy
`service/wrangler.toml.example` to `service/wrangler.toml` (and `proxy/wrangler.*.toml.example`
likewise), or let the script do it. By hand:

```sh
cd service
cp wrangler.toml.example wrangler.toml
wrangler kv namespace create JOBS && wrangler kv namespace create PRICES   # ids → wrangler.toml
wrangler r2 bucket create yieldcircle-tax
wrangler queues create yieldcircle-tax-reports
wrangler secret put COINGECKO_API_KEY      # and SOLANA_RPC_URL, RPC_URL_<chainId>
wrangler deploy
```

`POST /report {wallets, year, currency}` → `{id}`; `GET /report/:id` → status and
summary; `GET /report/:id/report.json` → rows, positions and coverage;
`GET /report/:id/<name>.csv` → the file (`yieldcircle-ledger`, `koinly`,
`positions`). Add an R2 lifecycle rule deleting `reports/` after 7 days.

### The proxy Workers

`proxy/` holds three more Workers, each deployed on its own: a CoinGecko proxy (adds the key
and caches at the edge), a position-index proxy (one host for Solana and EVM wallets), and a
tax API (`POST /tax`, then `GET /tax/:id?jurisdiction=…` for the estimate, or
`POST /tax/estimate` with a `report.json`). See [Proxy Workers](docs/proxies.md).

## Screenshots _(to come)_

## Demo _(to come)_

## Docs

- [Design](docs/design.md): the pipeline, the row format, the architecture, the schedule.
- [Implementation plan](docs/implementation-plan.md): milestones, tests, timeline, what gets cut first.
- [Tax rules](docs/tax-rules.md): what the Germany and US estimates assume, the rates, the sources.
- [Proxy Workers](docs/proxies.md): the CoinGecko, position-index and tax-API Workers: routes, caching, access, deploy.
- [Coverage](docs/coverage.md): how complete the Solana record is, measured.

## Attribution

Price data by [CoinGecko](https://www.coingecko.com/en/api).
