# Proxy Workers

Three small Cloudflare Workers in `proxy/`, each deployed on its own. Each one puts a
public endpoint in front of a service the app needs, so a browser or phone never holds a
key and never calls the upstream directly.

| Worker | Production URL | Config | Upstream | Local port |
|---|---|---|---|---|
| CoinGecko proxy | `https://coingecko-proxy.yieldcircle.io/api/v3` | `wrangler.coingecko.toml` | CoinGecko API (key added by the Worker) | 8790 |
| Position-index proxy | `https://positions-proxy.yieldcircle.io` | `wrangler.positions.toml` | 1delta position index, Solana and EVM | 8791 |
| Tax API | `https://tax-api.yieldcircle.io` | `wrangler.tax.toml` | the report Worker in `service/`, through a service binding | 8792 |

The configs are gitignored (they hold this account's domains); the repo has
`wrangler.*.toml.example`, which `scripts/deploy.sh` copies on its first run. Each config declares its domain (`routes = [{ pattern = "…", custom_domain = true }]`), so a
deploy keeps it attached. `workers.dev` and preview URLs are off: there, the edge cache would
not apply. Browsers are let in from `https://yieldcircle.io`, the web app `https://tax.yieldcircle.io` and the Pages test page
`https://yieldcircle-tax-web.pages.dev` (`ALLOWED_ORIGINS`).

## Access

All three use the same rules ([proxy/src/shared.ts](../proxy/src/shared.ts)):

- **Browsers.** A request whose `Origin` is in `ALLOWED_ORIGINS` gets in and receives CORS
  headers. `*` lets anyone in; the `dev:*` scripts use it.
- **Servers.** A request with `authorization: Bearer <PROXY_TOKEN>` gets in from anywhere
  and skips the rate limit. The token is optional and set as a secret.
- **Rate limit.** Everything else is limited per client IP by the `LIMIT` rate-limit
  binding: 120 requests a minute on the two proxies, 60 on the tax API. Any client can send
  an `Origin` header, so this limit is the real protection for the CoinGecko quota.
- `GET /health` always answers, without a check.

## CoinGecko proxy

`GET /api/v3/<path>?…` is forwarded to `COINGECKO_BASE_URL/<path>?…`. The Worker adds
`COINGECKO_API_KEY` as a header and drops any key sent by the caller. Any CoinGecko client
can use the proxy by setting `COINGECKO_BASE_URL=https://coingecko-proxy.yieldcircle.io/api/v3`,
with no key.

Only the read-only paths listed in `ROUTES` in [proxy/src/coingecko.ts](../proxy/src/coingecko.ts)
are forwarded. Anything else, including `/key` (the plan's usage), returns 404. Each path
has its own time in the edge cache:

| Paths | Cached for |
|---|---|
| `simple/price`, `simple/token_price/*`, `coins/markets`, `onchain/simple/…/token_price/*` | 60 s |
| `coins/{id}/market_chart`, `coins/{id}/ohlc`, `onchain/…/pools/{pool}` | 5 min |
| `coins/{id}`, `coins/{platform}/contract/{address}`, `onchain/…/tokens/{address}/pools` | 1 h |
| `coins/list`, `simple/supported_vs_currencies`, `coins/{id}/history`, `onchain/…/tokens/{address}` | 1 day |
| `…/market_chart/range`, `…/ohlc/range` (by `to`) and `onchain/…/ohlcv/*` (by `before_timestamp`) | 30 days once the window ended more than a day ago, otherwise 5 min |

Query parameters are sorted before lookup, so the same request in any order hits the
same entry. Only 200 responses are cached. A 429 from CoinGecko is passed on with its
`Retry-After`.

## Position-index proxy

| Route | |
|---|---|
| `GET /accounts/:wallet/events?…` | lending events. Solana takes `since`, `until`, `kinds`, `protocols`, `limit`; EVM takes `chainId`, `limit` |
| `GET /accounts/:wallet/rewards?…` | |
| `GET /accounts/:wallet/flows?…` | |
| `GET /positions/:wallet` | open positions |

The address picks the index: Solana goes to `SOL_INDEX_URL`, `0x…` to `EVM_INDEX_URL`.
Answers are cached for `CACHE_SECONDS` (default 60). No other index route is forwarded:
ingest, sync and internal routes return 404.

## Tax API

| Route | |
|---|---|
| `POST /tax` `{wallets, year, jurisdiction}` | queues a report in the currency the jurisdiction needs (`de` → EUR, `us` → USD). Returns `202 {id, jurisdiction, currency}` |
| `GET /tax/:id?<profile>` | `202 {status, progress}` with `Retry-After: 5` while the report runs, then the estimate. `502` if the report failed |
| `GET /tax/:id/report.html?<profile>` | the same estimate as the printable report for a tax consultant |
| `POST /tax/estimate?<profile>` | body: a `report.json`. Returns the estimate, computed in the Worker; nothing is stored |
| `POST /tax/estimate.html?<profile>` | the same, as the printable report |

`<profile>` is the query the service's `/report/:id/tax` takes: `jurisdiction=de|us`,
`entity=individual|corporation|fund`, `income`, and per case `joint`, `church`, `other22`
(German individual), `status` (US individual) and `hebesatz` (German company). See
[Tax rules](tax-rules.md).

```sh
curl -X POST https://tax-api.yieldcircle.io/tax -H 'content-type: application/json' \
  -d '{"wallets":["<address>"],"year":2026,"jurisdiction":"de"}'
# → {"id":"…","jurisdiction":"de","currency":"EUR"}
curl 'https://tax-api.yieldcircle.io/tax/<id>?jurisdiction=de&entity=corporation&income=100000&hebesatz=490'
```

The tax API reaches the report Worker through the `API` service binding and passes on the
caller's IP, so the report Worker's limit of 5 reports per IP per hour still applies to
each caller. `SERVICE_URL` (plain HTTP) replaces the binding for local development only.
In production, Cloudflare would give every caller the tax Worker's own IP, so they would
all share one limit.

## Run locally

```sh
pnpm dev                                           # the report service on :8787, for the tax API
pnpm --filter @yieldcircle-tax/proxy dev:coingecko # :8790, keys from .env
pnpm --filter @yieldcircle-tax/proxy dev:positions # :8791
pnpm --filter @yieldcircle-tax/proxy dev:tax       # :8792, against SERVICE_URL=http://localhost:8787
```

Each script sets its own inspector port, so all three can run at once.

## Deploy

`pnpm deploy:all` ([scripts/deploy.sh](../scripts/deploy.sh)) deploys everything in one run:
the report service with its storage, the three Workers here, and `web/` as a Pages site.
`DRY_RUN=1` bundles without deploying. To deploy only these Workers by hand:

```sh
cd proxy
wrangler secret put COINGECKO_API_KEY -c wrangler.coingecko.toml
pnpm deploy:coingecko && pnpm deploy:positions
pnpm deploy:tax                      # after the report Worker in service/ is deployed
```

Before deploying:

- Set `ALLOWED_ORIGINS` in each config.
- The `namespace_id` of each rate limit (1101, 1102, 1103) must not be used by another
  Worker on the account.
- A new domain goes in the config's `routes` (the gitignored file, not the `.example`); its
  zone must be on the same Cloudflare account.
