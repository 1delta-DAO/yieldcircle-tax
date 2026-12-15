# Implementation plan

This is the build order for [design.md](design.md). Each milestone lists what it
produces, where it lives, how it is tested, and what "done" means. They are ordered so
that a working report exists as early as possible; everything after M5 makes it better
or puts it in front of users.

**Deadline: 2026-12-15 23:59 UTC. Aim to submit by 18:00 UTC.**

## Ground rules

- **Keys stay server-side.** The CoinGecko and RPC keys are only in the Worker's secrets
  and in a local `.env`. Neither goes into a commit, the app bundle or a log line.
- **No made-up numbers.** Fixtures are recorded from mainnet. The demo uses our own
  wallets, or wallets whose owners agreed.
- **Core is pure.** `core/` does no I/O of its own: every fetcher is passed in. Tests run
  it on recorded data and need no network.
- **Web and phone move together** (YieldCircle's rule). The Tax report ships in both or
  in neither.
- **Never a silent hole.** Whatever can't be read, matched or priced becomes a flagged
  row, never a dropped one.

## Before M1: three checks (Thu, ~1 h)

Each of these changes what gets built, so they run first.

1. **CoinGecko granularity and budget.** With the Analyst key, ask
   `/coins/solana/market_chart/range` for 2026-01-01 → today:
   - Which interval does it give (daily, or hourly with `interval=hourly`)?
   - How many calls does one year cost?

   This decides whether a row gets an hourly or a daily price. The decision is recorded
   in design.md § 4.
2. **Swap legs in the index.** The Solana index has `swap` and `loop` event kinds.
   Find out:
   - for a Kamino loop open and close, and a Jupiter Lend one, whether the index already
     emits the swap as events, or only the deposit and the borrow;
   - the same on EVM.

   If it emits them, M3's swap-leg step only fills in what is missing.
3. **EVM events route.** Check that `positions.1delta.io/accounts/:a/events` takes the
   same `limit`, `since`, `kinds` and `protocols` parameters as Solana's.

### Results (2026-12-11)

1. **CoinGecko:** decided without the key: hourly from ≤ 90-day windows (design.md § 4).
   The budget and the depth of history are still to confirm once the Analyst key is in.
2. **Swap legs:** the Solana index books no swap events. Its kinds are `deposit`,
   `withdraw`, `borrow`, `repay`, `liquidated` (500 recent events sampled; no
   `swap` or `loop` kind appears). A loop open is a
   borrow plus a deposit in one transaction, so M3's swap-leg step does all the work.
3. **EVM route:** it does **not** take the same parameters. `positions.1delta.io/accounts/:a/events`
   takes `limit` (up to **1000**), `chainId` and `group` only: no `since`, `kinds` or
   `protocols`. M1 therefore splits EVM by `chainId`, and a chain that still returns 1000
   is marked truncated. The Solana route served only the last **365 days** until 2026-12;
   it now serves one wallet's whole ledger and takes `until`, so a past year is read from
   its end. The ledger reaches back to 2025-01-01 (pos-indexer tickets/0119); a year before
   that is marked truncated.

Also found: Solana now has **version 1 transactions**; `getTransaction` is asked with
`maxSupportedTransactionVersion: 1`.

## M0 — Workspace (Thu)

A pnpm workspace with TypeScript `strict`, vitest and a `pnpm check` command (tsc plus
tests).

```
package.json            workspace root: check, test, report, dev:service
core/                   @yieldcircle-tax/core
  src/types.ts          the shared types below
service/                Cloudflare Worker (wrangler)
cli/                    pnpm report …
fixtures/               recorded mainnet JSON, one folder per case
```

**The shared types** (`core/src/types.ts`) are the contract between milestones, so they
are written first:

```ts
type Chain = 'solana' | `eip155:${number}`

interface IndexEvent {          // as the index returns it, the fields we use
  chain: Chain; txHash: string; logIndex: number; seq: number; blockTs: string
  family: string; lenderName: string; marketUid: string; marketName: string
  kind: string; side: string; asset: string; symbol: string; decimals: number
  amountRaw: string; amountUsd: number | null
}

interface TxDetail {
  chain: Chain; txHash: string; blockTs: string; feePayer: string
  fee: { asset: string; raw: bigint }[]          // network fee, priority, L1 fee, Jito tips
  rent: { account: string; raw: bigint; dir: 'paid' | 'refunded'; to?: string }[]
  deltas: { asset: string; raw: bigint }[]       // the wallet's net token changes
  instructions: string[]                         // names, for the coverage gate
}

interface Price { value: number; at: string; source: 'coin' | 'onchain' | 'derived'; granularity: string }

type RowType = 'deposit' | 'withdraw' | 'borrow' | 'repay' | 'liquidation' | 'claim'
  | 'swap_out' | 'swap_in' | 'fee' | 'rent_paid' | 'rent_refund' | 'not_covered'

interface Row { /* exactly the columns of design.md § 5 */ }

interface Fetchers {            // passed into core; the Worker and the CLI implement them
  events(wallet: string, chain: Chain, since?: string): Promise<IndexEvent[]>
  tx(chain: Chain, hash: string): Promise<unknown>          // raw RPC JSON
  positionAccounts(wallet: string): Promise<{ venue: string; account: string }[]>
  signatures(account: string, fromTs: number): Promise<string[]>
  priceSeries(asset: string, chain: Chain, currency: string, from: string, to: string): Promise<Price[]>
}
```

**Done when** `pnpm check` passes on an empty test.

## M1 — Year of events (Thu)

`core/src/events.ts`

- **`yearEvents(wallet, chain, year, f)`** returns every event of the year,
  deduplicated by `(txHash, logIndex, seq)`.
- **Getting past the 500 cap.** The route returns the newest 500 and cannot page back:
  1. Ask for everything. If fewer than 500 come back, that's the whole set.
  2. Otherwise split by `kinds=`, then by `kinds=` × `protocols=`.
  3. Any split that still returns 500 marks the result `truncated` with that kind and
     protocol. The report then shows "history may be incomplete for X". This step goes
     away when the index gets its cursor (M9).
- **Mapping.** Index fields map to `IndexEvent`, with `chainId` turned into `Chain`.

**Tests:**
- recorded responses for wallet A (571 events, which needs the split);
- a made-up response that stays capped after splitting, which must come back as
  `truncated`.

**Done when** wallet A's 2026 events match the count in [coverage.md](coverage.md).

## M2 — Coverage gate (Fri)

`core/src/coverage.ts` holds the logic; `service/src/solana.ts` holds the fetchers.

- **Port `scripts/coverage_check.py` to TypeScript:**
  - Kamino obligations by owner at offset 64;
  - Project 0 accounts by authority at offset 40;
  - Jupiter Lend NFTs → `Position` with the mint at offset 14;
  - `getSignaturesForAddress` back to the start of the year.
- **Instruction names.** Each signature the index doesn't have gets a `getTransaction`.
  The instruction names come from the `Program log: Instruction: …` lines.
- **Classification:**
  - `economic`: deposit, withdraw, borrow, repay, liquidate and rollover names, per
    venue (a small table in `coverage.ts`). These become a `not_covered` row.
  - `setup`: init and create names. These only contribute rent (M3).
  - `unknown`: becomes a `not_covered` row, so we err on the side of showing it.

**Tests:** recorded transactions from the check:
- wallet F's six missing ones → 6 `not_covered`;
- `MarginfiAccountInitializePda` and `InitPosition` → setup;
- `RolloverFixedTermBorrow` → economic.

**Done when** running it on all seven check wallets reproduces coverage.md's table.

## M3 — Transaction detail (Fri)

`core/src/tx/solana.ts` and `core/src/tx/evm.ts`: raw RPC JSON in, `TxDetail` out.

**Solana**, from `getTransaction` with `maxSupportedTransactionVersion: 0`:

- **Fee payer:** account key 0, with the lookup-table keys resolved from
  `meta.loadedAddresses`.
- **Fee:** `meta.fee`, booked only if the fee payer is the wallet. Otherwise the row gets
  `fee_paid_by_other`.
- **Jito tips:** system transfers from the wallet to the eight Jito tip accounts (a
  constant list).
- **Rent paid:** an account whose `preBalances` was 0 and whose `postBalances` is above 0,
  where the wallet's own balance fell by at least that amount in the same transaction.
  This covers `createAccount` and ATA creation.
- **Rent refunded:** an account that goes to 0, where the wallet's balance rose by its
  former lamports. `to` is set when the refund went somewhere else.
- **Deltas:** `postTokenBalances − preTokenBalances` for token accounts owned by the
  wallet, plus native SOL with the fee and rent taken out.

**EVM**, from the receipt and the transaction:

- **Fee:** `gasUsed × effectiveGasPrice`, plus `l1Fee` when the receipt has it
  (OP-stack chains).
- **Deltas:** `Transfer` logs to and from the wallet, plus the transaction's `value`.

**Swap legs** (`core/src/swaps.ts`): what's left after taking the index's events for the
transaction away from the deltas. A negative balance is a `swap_out`, a positive one a
`swap_in`. Anything under one raw unit of dust is dropped. If check 2 showed that the
index already emits swaps, they count as events and nothing is left over.

**Fixtures:** one recorded transaction per case:
- a Kamino deposit;
- a Jupiter Lend loop open (borrow, swap, deposit);
- a Jupiter Lend loop close (withdraw, swap, repay);
- a Project 0 account opening (rent);
- an account close (refund);
- a transaction with a Jito tip;
- a transaction paid by a relayer;
- an Aave deposit on Base (with `l1Fee`);
- an Ethereum mainnet repay.

**Tests:** every fixture gives the exact expected fee, rent and swap legs, checked by hand
against an explorer.

## M4 — Prices (Sat)

`core/src/prices.ts` holds the logic; `service/src/coingecko.ts` holds the client and
cache.

- **The id map.** `/coins/list?include_platform=true` gives a map from (platform,
  address) to id. Platform ids: `solana`, `ethereum`, `base`, `arbitrum-one` …, in one
  table in core. The map is cached for 24 h.
- **Series.** `/coins/{id}/market_chart/range?vs_currency=…&from=…&to=…` at the
  granularity chosen in check 1. It is cached per (id, currency, year), in KV for the
  Worker and on disk for the CLI.
- **Long-tail fallback.** For an address with no id, ask
  `/onchain/networks/{net}/tokens/{address}`, take the top pool, then fetch that pool's
  `/ohlcv/{hour|day}`. These prices are `source: 'onchain'`.
- **Derived.** For receipt, PT and vault tokens with neither, the value comes from the
  index's exchange rate to the underlying. Today that means the event's `amountUsd`,
  converted into the chosen currency at the underlying's CoinGecko USD/currency ratio for
  that hour. The CoinGecko part is the currency conversion; the token's value itself is
  the index's. These prices are `source: 'derived'`, and the row carries the `derived`
  flag, so a reader can tell which values don't come straight from CoinGecko.
- **`priceAt(series, ts)`:** the candle containing `ts`, never a later one. Nothing at
  or before `ts` → no price, and the row carries the `no_price` flag.
- **Cross-check.** Price the row in USD as well. A gap of more than 2 % against
  `amountUsd` gets the `price_gap` flag.
- **Rate limiting.** A token bucket sized to the plan, and retry with backoff on 429.

**Tests:**
- `priceAt` at the edges: exactly on a candle, between two, before the first;
- the derived path;
- the cross-check flag;
- a recorded `market_chart/range` response for SOL and USDC.

## M5 — Rows, summary, exports (Sat)

`core/src/report.ts`, `core/src/export/*.ts`

- **`buildReport(wallets, year, currency, f)`** runs M1 → M4 and returns
  `{ rows, positions, coverage, truncated }`. The rows are sorted by time, then by
  transaction, then by log index.
- **Event kind → row type** is one table: `deposit`, `withdraw`, `borrow`, `repay`,
  `liquidated` → `liquidation`, reward `claim`. A kind we don't know goes in as its own
  type with the `unmapped` flag, so it is never dropped.
- **Positions:** grouped by `marketUid` and position.
  - The totals are in tokens and in currency.
  - Interest earned is withdrawn − deposited, and interest paid is repaid − borrowed, but
    only when the position closed within the year. Open positions show "open".
  - The index's `/pnl` goes alongside as a check.
- **Exports:**
  - `ledger.csv`: all columns.
  - `koinly.csv`: Koinly's universal format, where fee rows fold into their
    transaction's `Fee Amount` column.
  - `positions.csv`.
  - Values are formatted with full decimals, not rounded to cents.

**Tests:** golden files. A recorded wallet run through `buildReport` must give
byte-identical CSVs, and a checked change to a golden file is a deliberate change.

**Done when** `pnpm report <wallet A> --year 2026 --currency EUR` writes all three CSVs
from live data. **This is the first point where the entry is submittable.**

## M6 — Worker service (Sat → Sun morning)

`service/` (wrangler):

| Route | |
|---|---|
| `POST /report` | `{wallets, year, currency}` → validates the input (at most 10 wallets, year 2025–2026, a currency CoinGecko supports), queues a job, returns `{id}` |
| `GET /report/:id` | `{status: queued, running or done, progress, summary}` |
| `GET /report/:id/:name.csv` | streams the file from R2 |

- **Jobs** run in a Cloudflare Queue consumer, because one report can take longer than a
  request may. Status is kept in KV, results in R2 for 7 days.
- **Caches:** KV holds the price series and the id map; R2 holds raw transactions, which
  never expire.
- **Limits:** 5 reports per IP per hour; CORS for YieldCircle's two origins.
- **Secrets:** `COINGECKO_API_KEY`, `SOLANA_RPC_URL`, `RPC_URL_<chainId>`.

**Done when** a report requested by curl against the deployed Worker matches the CLI's
output for the same wallet.

## M7 — YieldCircle: Tax report (Sun)

This goes in the YieldCircle app (a private repo), following its layering:

- **A client** for the three routes, with the service URL from config.
- **A `useTaxReport(wallets, year, currency)` hook**: a POST, then polling until done.
- **The wallets** are the signed-in account plus its linked wallets. All of them are
  selected by default, and each can be switched off.
- **Web:** a Tax report page, linked from You.
- **Phone:** the same page, linked from You. The CSVs go out through the share sheet.
- **The page:**
  1. choose the year, the currency and the wallets;
  2. progress while it runs;
  3. the summary: rows, fees paid, rent locked, positions;
  4. the **not covered** list, with explorer links;
  5. the downloads;
  6. "Prices by CoinGecko" and "Not tax advice".
- The web build and the phone's type check both pass.

## M8 — Submission (Mon)

- Fill in the README: setup and run, screenshots (2–4: the page, the summary with the
  not-covered list, a CSV open in a spreadsheet, a Koinly import), and the demo link.
- **Demo, 3 minutes or less:**
  1. the problem, 20 s;
  2. pick the year and the currency, 20 s;
  3. the summary and what the flags mean, 60 s;
  4. a CSV, and the Koinly import, 40 s;
  5. how CoinGecko and Solana are used, 30 s;
  6. the coverage honesty, 10 s.
- Create the public GitHub repo and push, **after the team's OK**. Then submit.

## M9 — Index work (alongside, optional)

These are separate changes in the 1delta position index. The report works without any of them.

1. **An `until` parameter on `/accounts/:a/events`**, the mirror of `since`, on Solana
   and EVM. M1 then pages back by
   `until = oldest blockTs seen` (keeping ties: the next page asks with `<=` and the
   results are deduplicated) and drops the split and the `truncated` flag.
2. **Book `RolloverFixedTermBorrow`** as a repay plus a borrow.
3. **Backfill on demand** for Solana positions closed before 2026-10-02. This is the big
   one (1–2 days), and goes after the deadline unless 1 and 2 land Thursday.

## Timeline and critical path

| Day | Must finish | Can slip to the next day |
|---|---|---|
| Thu 12-11 | the three checks, M0, M1 | M9.1 PR |
| Fri 12-12 | M2, M3 for Solana | M3 for EVM |
| Sat 12-13 | M4, M5 (the CLI report works end to end) | M6 |
| Sun 12-14 | M6, M7 for web and phone | |
| Mon 12-15 | M8, submitted by 18:00 UTC | |

The critical path is M1 → M3 → M4 → M5 → M6 → M7 → M8. M2 and M9 run beside it.

**If time runs short, cut in this order:**
1. M9 entirely (the report flags truncation instead);
2. EVM swap legs (the events are still there; the swap shows as unmapped deltas);
3. the onchain OHLCV fallback (those rows show `no_price`);
4. `positions.csv` (the ledger and the Koinly file are what matter).

The coverage gate, fees and rent, CoinGecko pricing and the web and phone page are
never cut: they are what the entry is.
