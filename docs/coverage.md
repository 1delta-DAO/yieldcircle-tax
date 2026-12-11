# How complete is the Solana record?

Checked 2026-12-11 against `sol-positions.1delta.io`. Rerun with
[`scripts/coverage_check.py`](../scripts/coverage_check.py).

## Method

For each wallet:

1. **Chain side.** Find every position account the wallet owns now:
   - Kamino obligations: `getProgramAccounts` on the `Obligation` discriminator, owner at
     offset 64;
   - Project 0 (marginfi) accounts: `MarginfiAccount`, authority at offset 40;
   - Jupiter Lend positions: the wallet's NFTs (decimals 0, amount 1), each matched to a
     `Position` account by its mint at offset 14.

   Then list every successful 2026 transaction on each account with
   `getSignaturesForAddress`.
2. **Index side.** `/accounts/:wallet/events?limit=500`. When the result hits 500, ask again
   per `kinds=` and merge.
3. Count the chain transactions whose hash appears among the index's events.

## Results

Wallets are labelled A–G; the addresses are kept out of this public repo.

| Wallet | Venue (accounts) | 2026 txs on chain | In the index | Oldest index event |
|---|---|---|---|---|
| A | Kamino (4) | 155 | 155 | 2026-02-05 |
| | Project 0 (1) | 7 | 6 | |
| | Jupiter Lend (5) | 31 | 30 | |
| B | Jupiter Lend (3) | 16 | 16 | |
| C | Kamino (1) | 77 | 77 | 2026-06-01 |
| D | Kamino (2) | 41 | 40 | 2026-06-17 |
| E | Kamino (1) | 29 | 29 | 2026-02-18 |
| **F** | **Kamino (2)** | **7** | **1** | **2026-10-28** |
| | Jupiter Lend (7) | 4 | 4 | |
| G | Kamino (1) | 0 | 0 | 2025-12-12 |

Every 2026 event the index has carries a dollar value (`amountUsd`, all `usdStatus:
exact` in the sample).

## The misses

| Kind | Count | What it is | Matters for tax? |
|---|---|---|---|
| `MarginfiAccountInitializePda` | 1 | opening an empty Project 0 account | no (rent only, see fees) |
| Jupiter Lend `InitPosition` | 1 | minting the position NFT | no (rent only) |
| Kamino `RolloverFixedTermBorrow` | 1 | refinancing a fixed-term loan | yes: should be booked |
| Wallet F, Kamino, Feb–Apr 2026 | 6 | deposits, a repay, two withdrawals of a position emptied in April | **yes** |

## Why wallet F is missing

The live ledger starts on **2026-10-02**. Before that, the index walked back the history
of positions that were open at the time, so open positions are complete back to January.
A position that was closed or idle before October was never walked, so its history is
missing.

## Why the check is too kind

- It only sees position accounts that still exist. A Jupiter Lend position whose NFT was
  burned at close appears on neither side.
- Six of the seven wallets mostly hold large positions that are still open, which is
  exactly the case the index covers well.

## What this means for the product

The report must never show a silent hole. Until the backfill below exists:

- **Covered:** EVM; Solana positions open on 2026-10-02 or opened after.
- **Best effort, flagged:** Solana positions closed before 2026-10-02. The report runs the
  chain side of this check for the wallet and lists every position account it finds
  without index history as **not covered**.

Fixes, in [design.md § Index work](design.md#index-work).
