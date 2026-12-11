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

> Not tax advice. The tool records what happened, with reliable prices. It does not
> decide how your country taxes it.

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
cli/       pnpm report, pnpm record.
fixtures/  reports recorded from mainnet, replayed offline by the golden test.
```

### Fixtures

`pnpm record <case> <wallet> --year 2026 --currency EUR` runs a live report and keeps
every answer it got in `fixtures/<case>/calls.json`, with the CSVs as golden files.
`pnpm check` replays them offline and requires byte-identical CSVs. Record only our own
wallets, or wallets whose owners agreed: a fixture holds the addresses.

### The Worker

```sh
cd service
wrangler kv namespace create JOBS && wrangler kv namespace create PRICES   # ids → wrangler.toml
wrangler r2 bucket create yieldcircle-tax
wrangler queues create yieldcircle-tax-reports
wrangler secret put COINGECKO_API_KEY      # and SOLANA_RPC_URL, RPC_URL_<chainId>
wrangler deploy
```

`POST /report {wallets, year, currency}` → `{id}`; `GET /report/:id` → status and
summary; `GET /report/:id/<name>.csv` → the file (`yieldcircle-ledger`, `koinly`,
`positions`). Add an R2 lifecycle rule deleting `reports/` after 7 days.

## Screenshots _(to come)_

## Demo _(to come)_

## Docs

- [Design](docs/design.md): the pipeline, the row format, the architecture, the schedule.
- [Implementation plan](docs/implementation-plan.md): milestones, tests, timeline, what gets cut first.
- [Coverage](docs/coverage.md): how complete the Solana record is, measured.

## Attribution

Price data by [CoinGecko](https://www.coingecko.com/en/api).
