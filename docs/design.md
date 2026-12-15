# yieldcircle-tax — design

Status: draft, 2026-12-11. Nothing is built yet. It is written for the Long Tail
hackathon (CoinGecko API × Superteam), which closes **2026-12-15 23:59 UTC**. The entry
is a new, separate feature of YieldCircle; the YieldCircle app itself is a private repo.

## What it does

A YieldCircle user picks a tax year and a currency, and gets a
**priced record of every lending and borrowing transaction** they made that year, across
Solana and the EVM chains:

- every deposit, withdrawal, borrow, repayment, liquidation and reward claim;
- the swaps inside a loop open or close;
- the network fees, Jito tips and rent deposits each transaction cost;
- each row priced in the chosen currency from CoinGecko, with the time and source of the
  price.

The record downloads as CSV, in our own format and in formats tax software imports. It
also gives a per-position summary: what went in, what came out, the interest earned and
the interest paid.

It also says what it **could not** cover. A position the tool found on chain but has no
history for is listed as not covered. It never shows up as a gap nobody mentions.

### What it is not

- **Not tax advice, and not a tax return.** It does not compute capital gains by lot
  (FIFO, HIFO and so on). It records the facts with reliable prices; the user's tax software
  or accountant applies the rules. The one calculation it makes is an *estimate* of the
  income tax the year's lending income adds, for Germany and the United States, on top of
  other income the user states, with every assumption shown
  ([tax-rules.md](tax-rules.md)). Lot-based gains are a stretch goal (see § Later).
- Not a wallet-wide tax tool. It covers positions in the markets YieldCircle indexes, not
  NFT trades or transfers between people.

## Pipeline

```
events ─► coverage gate ─► transaction detail ─► prices ─► rows ─► exports
(index)   (chain)          (fees, rent, swaps)   (CoinGecko)
```

### 1. Events

The 1delta position index already has every event, priced in USD at the time:

- Solana: `sol-positions.1delta.io/accounts/:wallet/events`
- EVM: `positions.1delta.io/accounts/:wallet/events`

Each event has the transaction hash, block time, market, asset, raw amount and decimals,
`kind`, `side` and `amountUsd`. The tool reads the whole year (see § Index work for the
missing cursor).

### 2. Coverage gate (Solana)

This runs the chain side of [the coverage check](coverage.md) for the wallet. It finds
every Kamino obligation, Project 0 account and Jupiter Lend position the wallet owns,
then lists each one's 2026 transactions. Any transaction that is missing from the
index's events lands in the report:

- **economic** (the instruction is a deposit, withdraw, borrow, repay or liquidation) →
  a **not covered** row with the hash and date, so the user can check it;
- **setup only** (opening an account, minting the position NFT) → its rent goes into the
  fee rows (step 3), nothing more.

If the backfill described in § Index work ships in time, the not-covered rows become
real rows.

### 3. Transaction detail

There is one `getTransaction` call per hash, cached for good because transactions never
change. The busiest wallet in the coverage check had about 570 events in 2026, a few
hundred transactions.

**Solana**

| What | Where it comes from |
|---|---|
| Network fee | `meta.fee` (base + priority), counted only when the user's wallet is the fee payer (the first account key) |
| Jito tip | SOL transfers in the transaction's instructions to Jito's tip accounts |
| Rent paid | an account the transaction created whose rent came from the user's wallet: its lamports in `postBalances` |
| Rent refunded | an account the transaction closed whose lamports went to the user's wallet |
| Swap legs | the user's token balance changes: `preTokenBalances` / `postTokenBalances`, net of the events from step 1 |

**EVM**

| What | Where it comes from |
|---|---|
| Network fee | `gasUsed × effectiveGasPrice` from the receipt, when `from` is the user |
| L1 fee (OP-stack L2s) | the receipt's `l1Fee`; leaving it out understates the fee |
| Swap legs | ERC-20 `Transfer` logs to and from the user, net of the events from step 1 |

There is no rent on EVM.

**How the rows treat these:**

- A **fee** is a cost. It gets its own column so the user's software can add it to cost
  basis or take it off proceeds, whichever their rules say.
- **Rent** is a deposit, not a cost. The report keeps a running balance of SOL locked in
  rent, per account. It only becomes a loss if the account is never closed, or if the
  refund goes to another wallet. Both are flagged: many users have SOL sitting in old
  empty accounts.

### 4. Prices: CoinGecko is the source of record

Every row is priced from CoinGecko, not from the index. The index's `amountUsd` is kept
as a cross-check.

- **Mint to coin.** `/coins/list?include_platform=true` maps Solana mints and EVM
  addresses to CoinGecko ids. The map is cached daily.
- **Listed tokens.** `/coins/{id}/market_chart/range` in the user's currency
  (`vs_currency` covers USD, EUR, GBP, CHF and others, so we do no FX conversion of our
  own). Each token is fetched once per year at the finest granularity the plan allows.
  A row gets the price of the candle that contains its block time.
- **Long-tail tokens with a pool but no coin page.** The onchain endpoints:
  `/onchain/networks/{network}/tokens/{address}` to find the top pool, then
  `/onchain/networks/{network}/pools/{pool}/ohlcv/{timeframe}`.
- **Receipt and yield tokens with neither** (PT tokens, vault shares, kTokens): the price
  is the underlying's CoinGecko price times the exchange rate the index recorded for the
  event. Such a row is marked `derived`.
- **SOL and ETH for fees**: priced in the same way as any other token.
- **Every row stores its price, the price's timestamp, the source** (`coin`, `onchain`,
  `derived`) **and the granularity.**
- **Cross-check:** where the CoinGecko USD value and the index's `amountUsd` differ by
  more than 2 %, the row is flagged. A price we can't trust is shown, not hidden.

The `"How CoinGecko API is used"` section of the README states this list.

**Granularity (decided 2026-12-11).** `market_chart/range` picks its own interval from the
length of the range: 5-minute under a day, hourly from 1 to 90 days, daily beyond. The
report asks in windows of at most 90 days, so every row gets an **hourly** price on any
plan, without the paid-only `interval=` parameter. The cost is 4–5 calls per token and
year (plus 8 for the USD → currency reference, `bitcoin` in both), so one report with
20–60 tokens costs about 90–310 calls. Past windows never change and are cached for good.
Still to confirm with the Analyst key: that the plan's history reaches back to 2025-01-01
at hourly granularity (check 1 in the plan).

### 5. Rows

One row per economic effect. One transaction can give several: a loop open is a borrow,
a swap and a deposit.

| field | |
|---|---|
| `time`, `chain`, `tx` | block time (UTC), chain, hash |
| `venue`, `market`, `position` | Kamino / Jupiter Lend / Aave …, market name, position account |
| `type` | `deposit`, `withdraw`, `borrow`, `repay`, `liquidation` (collateral seized), `liquidation_repay` (the debt it cleared), `claim`, `swap_out`, `swap_in`, `fee`, `rent_paid`, `rent_refund`, `not_covered` |
| `asset`, `symbol`, `amount` | mint or address, ticker, decimal amount |
| `price`, `value`, `currency` | CoinGecko price, amount × price, the chosen currency |
| `price_time`, `price_source`, `granularity` | see § 4 |
| `fee_amount`, `fee_asset`, `fee_value` | the transaction's fee, on its first row only |
| `index_value_usd`, `flags` | cross-check value; `price_gap`, `derived`, `not_covered`, `rent_unrefunded`, `fee_paid_by_other` |

**Per-position summary**, for each position:

- deposited and withdrawn, borrowed and repaid, each in tokens and in currency at the
  time;
- interest earned and interest paid, in tokens: withdrawn − deposited and repaid −
  borrowed, for positions closed within the year;
- the index's `/accounts/:a/pnl`, shown next to it as a check.

### 6. Exports

- `yieldcircle-ledger.csv`: every field above.
- `koinly.csv`: Koinly's universal format (date, sent and received amount and currency,
  fee, net worth, label, tx hash).
- `positions.csv`: the per-position summary.
- One more importer format if there is time (CoinTracking or Accointing).

## Architecture

The repo is a pnpm workspace in TypeScript:

```
core/      the pipeline as pure functions: events, tx detail, prices → rows, exports.
           No network code of its own: every fetcher is passed in.
service/   Cloudflare Worker: holds the CoinGecko and RPC keys, caches prices (KV) and
           transactions (R2), runs reports.
cli/       runs a report locally: `pnpm report <wallet> --year 2026 --currency EUR`.
scripts/   the coverage check.
docs/
```

### Service API

- `POST /report {wallets: string[], year: number, currency: string}` → `{id}`
- `GET /report/:id` → status, then the rows and a summary
- `GET /report/:id/:file.csv` → an export

The data is all public chain data, so a report needs no sign-in. It is rate-limited per
IP. The keys never leave the Worker.

### In YieldCircle (private repo, web and phone)

- **"Tax report"** under You (behind the balance chip), on web and phone alike:
  - choose the year, the currency and which linked wallets to include;
  - see progress, then the summary, the not-covered list and the download.
- The phone shares the CSV through the share sheet. The web downloads it.
- It uses the app's existing wallet list and the app's query layer: one new
  `useTaxReport` hook, drawn by each app.

## Index work

This happens in the 1delta position index, not here. It is listed in order of value.

1. **A `before` cursor on `/accounts/:a/events`** (Solana and EVM). The route returns at
   most 500 events, newest first, with no way to page back. For now the tool splits the
   request by `kinds=` and by `protocols=`. That works for every wallet in the check, but
   it breaks for a busy one.
2. **Backfill on demand for positions closed before 2026-10-02.** The chain side of the
   coverage gate already finds the accounts and their transactions. Running them through
   the index's existing decoders turns not-covered rows into real ones. About 1–2 days.
3. **Jupiter Lend positions closed and burned.** These can only be found from the
   wallet's own transaction history, filtered to the Jupiter Lend vaults program. That is
   slow on the public RPC, so it needs a paid one.
4. **Book Kamino `RolloverFixedTermBorrow`** as a repay plus a borrow.

1 and 4 are small. 2 is the risky one for this deadline: the report ships without it,
and flags the gap instead.

## Risks, said plainly

- **Coverage before 2026-10-02 on Solana**: see [coverage.md](coverage.md). This is
  handled by flagging the gap, not by claiming completeness.
- **Prices for long-tail tokens**: derived prices are only as good as the underlying
  price and the recorded exchange rate. Each such row is marked as derived.
- **Swap legs from balance changes**: a transaction that routes through several pools
  shows up as its net effect only. That is correct for tax purposes, but it is not a
  route-by-route record.
- **Tax rules vary**: the tool keeps facts and treatments apart, and every page says it
  is not tax advice.

## Hackathon checklist

- [ ] public GitHub repo (this one; it is pushed only once the team says so)
- [ ] README with `.env.example`, "How CoinGecko API is used", "How Solana is used"
- [ ] 2–4 screenshots, a demo video of 3 minutes or less
- [ ] CoinGecko attribution wherever a price is shown
- [ ] CoinGecko Analyst API key (form closes 2026-12-12)
- [ ] no keys committed; no made-up numbers in the demo (real wallets, with their
      consent or our own)

## Schedule

The detail, with tests and the order of cuts, is in
[implementation-plan.md](implementation-plan.md).

| Day | |
|---|---|
| Thu 12-11 | repo, docs, CoinGecko key; events reader with the `kinds=` workaround |
| Fri 12-12 | tx detail (fees, tips, rent, swap legs) for Solana and EVM; coverage gate |
| Sat 12-13 | CoinGecko pricing and cache; rows; ledger and Koinly CSV; the Worker |
| Sun 12-14 | Tax report in YieldCircle, web and phone; the index cursor if it is ready |
| Mon 12-15 | README, screenshots, demo video, submission (well before 23:59 UTC) |

## Later

- Lot-based capital gains (FIFO, HIFO, average cost) with presets per country.
- Interest income by accrual date rather than at close, for countries that tax it that
  way.
- The backfill (index item 2) for complete Solana years.
- Fees inside the app's net PnL, which needs the fee rows in the index.
