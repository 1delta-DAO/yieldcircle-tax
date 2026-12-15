#!/usr/bin/env bash
# Deploys everything to Cloudflare in one run, and can be run again (it skips what exists):
#   1. the report service's storage: KV JOBS and PRICES, R2 bucket, lifecycle rule, queue
#   2. the report service (service/), with its secrets from .env
#   3. the proxy Workers (proxy/): CoinGecko, position index, tax API
#   4. the web page (web/) as a Pages project, pointed at the report service
#
#   bash scripts/deploy.sh               # needs `wrangler login` (or CLOUDFLARE_API_TOKEN) first
#   DRY_RUN=1 bash scripts/deploy.sh     # bundles every Worker, deploys nothing
#
# Settings (environment, all optional):
#   ORIGINS        browser origins let into the APIs, overriding ALLOWED_ORIGINS in the configs
#   PAGES_PROJECT  Pages project name; default yieldcircle-tax-web
#   SITE_URL       the page's public URL, for link previews; default https://<PAGES_PROJECT>.pages.dev
#   API_URL        the report service's URL for the page; default its custom domain, else workers.dev
#
# The Worker configs (service/wrangler.toml, proxy/wrangler.*.toml) are gitignored: they hold this
# account's KV ids and domains. A missing one is copied from its committed .example. A Worker whose
# config has `routes = [{ pattern = "<host>", custom_domain = true }]` is served on that host.
#   SKIP_CHECK=1   skip `pnpm check`
#   CLOUDFLARE_ACCOUNT_ID  when your login has several accounts
#
# Secrets come from .env and are uploaded with each deploy, never printed: COINGECKO_API_KEY,
# SOLANA_RPC_URL, RPC_URL_<chainId> (service); COINGECKO_API_KEY (CoinGecko proxy); PROXY_TOKEN
# (all three proxies, if set).
set -euo pipefail
shopt -s inherit_errexit
cd "$(git rev-parse --show-toplevel)"
ROOT=$PWD

DRY=${DRY_RUN:-}
PAGES_PROJECT=${PAGES_PROJECT:-yieldcircle-tax-web}
ORIGINS=${ORIGINS:-}
SITE_URL=${SITE_URL:-https://$PAGES_PROJECT.pages.dev}
export WRANGLER_HIDE_BANNER=true WRANGLER_SEND_METRICS=false

step() { printf '\n\033[1m== %s\033[0m\n' "$*" >&2; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"
WRANGLER="$ROOT/service/node_modules/.bin/wrangler"
# account-level commands run from an empty directory, so wrangler never offers to edit a config
wr() { (cd "$TMP" && "$WRANGLER" "$@"); }

# .env → a JSON secrets file holding only the keys matching $2; prints the key names, not the values
secrets() {
  node -e '
    const fs = require("fs"), [file, out, keys] = process.argv.slice(1)
    const re = new RegExp(`^(${keys})$`), o = {}
    if (fs.existsSync(file))
      for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
        if (!m || !re.test(m[1])) continue
        const v = m[2].replace(/^(["'"'"'])(.*)\1$/, "$2")
        if (v) o[m[1]] = v
      }
    fs.writeFileSync(out, JSON.stringify(o), { mode: 0o600 })
    console.log("   secrets: " + (Object.keys(o).join(", ") || "none"))
  ' "$ROOT/.env" "$1" "$2"
}

# the custom domain a config declares, if any
domainOf() { { grep -oE 'pattern = "[^"/*]+", custom_domain = true' "$1" || true; } | head -1 | cut -d'"' -f2; }

deploy() { # <dir> <config> <secrets file>; prints the Worker's URL: its custom domain, else workers.dev
  local dir=$1 cfg=$2 sec=$3 dom
  local vars=()
  [ -z "$ORIGINS" ] || vars=(--var "ALLOWED_ORIGINS:$ORIGINS")
  dom=$(domainOf "$ROOT/$dir/$cfg")
  if [ -n "$DRY" ]; then
    (cd "$ROOT/$dir" && "$WRANGLER" deploy -c "$cfg" --dry-run --outdir "$TMP/dry-$cfg" "${vars[@]}" | grep -E "Total Upload|env\.") >&2
    echo "https://${dom:-$cfg.dry-run.workers.dev}"
    return
  fi
  local log="$TMP/deploy-$cfg.log"
  (cd "$ROOT/$dir" && "$WRANGLER" deploy -c "$cfg" --secrets-file "$sec" "${vars[@]}" 2>&1 | tee "$log" >&2)
  if [ -n "$dom" ]; then echo "https://$dom"; else grep -oE 'https://[a-zA-Z0-9.-]+\.workers\.dev' "$log" | head -1 || true; fi
}

step "Worker configs"
for ex in "$ROOT"/service/wrangler.toml.example "$ROOT"/proxy/wrangler.*.toml.example; do
  cfg=${ex%.example}
  if [ -f "$cfg" ]; then echo "   ${cfg#"$ROOT"/}"
  else cp "$ex" "$cfg" && echo "   ${cfg#"$ROOT"/} (new, from the .example: add domains there)"; fi
done

step "install and check"
pnpm install --frozen-lockfile >/dev/null
[ -n "${SKIP_CHECK:-}" ] || pnpm check

if [ -z "$DRY" ]; then
  step "Cloudflare login"
  who=$(wr whoami 2>&1) || true
  grep -qiE "logged in" <<<"$who" || { echo "Not logged in. Run: service/node_modules/.bin/wrangler login"; exit 1; }
  if [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
    mapfile -t ids < <(grep -oE '\b[0-9a-f]{32}\b' <<<"$who" | sort -u)
    if [ "${#ids[@]}" = 1 ]; then CLOUDFLARE_ACCOUNT_ID=${ids[0]}
    else
      grep -E '│' <<<"$who" >&2
      read -rp "Account ID to deploy to: " CLOUDFLARE_ACCOUNT_ID
    fi
  fi
  export CLOUDFLARE_ACCOUNT_ID
  echo "   account $CLOUDFLARE_ACCOUNT_ID"

  step "storage for the report service"
  for b in JOBS PRICES; do
    title="yieldcircle-tax-$b"
    id=$(wr kv namespace list | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const n=JSON.parse(s).find(x=>x.title===process.argv[1]);console.log(n?n.id:"")})' "$title")
    if [ -z "$id" ]; then
      wr kv namespace create "$title" >/dev/null
      id=$(wr kv namespace list | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const n=JSON.parse(s).find(x=>x.title===process.argv[1]);console.log(n?n.id:"")})' "$title")
      echo "   created KV $title"
    else
      echo "   KV $title exists"
    fi
    [ -n "$id" ] || { echo "could not find KV $title"; exit 1; }
    # write the id into service/wrangler.toml, in the block of this binding
    node -e '
      const fs = require("fs"), [file, b, id] = process.argv.slice(1)
      const s = fs.readFileSync(file, "utf8")
      const t = s.replace(new RegExp(`(binding = "${b}"\\nid = )"[^"]*"`), `$1"${id}"`)
      if (t !== s) { fs.writeFileSync(file, t); console.log(`   service/wrangler.toml: ${b} → ${id}`) }
    ' "$ROOT/service/wrangler.toml" "$b" "$id"
  done

  if wr r2 bucket info yieldcircle-tax >/dev/null 2>&1; then echo "   R2 yieldcircle-tax exists"
  else wr r2 bucket create yieldcircle-tax >/dev/null && echo "   created R2 yieldcircle-tax"; fi
  if wr r2 bucket lifecycle list yieldcircle-tax 2>/dev/null | grep -q expire-reports; then echo "   lifecycle rule exists"
  else wr r2 bucket lifecycle add yieldcircle-tax expire-reports reports/ --expire-days 7 --force >/dev/null && echo "   lifecycle: reports/ deleted after 7 days"; fi

  if wr queues info yieldcircle-tax-reports >/dev/null 2>&1; then echo "   queue exists"
  else wr queues create yieldcircle-tax-reports >/dev/null && echo "   created queue yieldcircle-tax-reports"; fi
fi

step "report service"
secrets "$TMP/service.json" 'COINGECKO_API_KEY|SOLANA_RPC_URL|RPC_URL_[0-9]+'
SERVICE_URL=$(deploy service wrangler.toml "$TMP/service.json")
API_URL=${API_URL:-$SERVICE_URL}

step "CoinGecko proxy"
secrets "$TMP/cg.json" 'COINGECKO_API_KEY|PROXY_TOKEN'
CG_URL=$(deploy proxy wrangler.coingecko.toml "$TMP/cg.json")

step "position-index proxy"
secrets "$TMP/proxy.json" 'PROXY_TOKEN'
POS_URL=$(deploy proxy wrangler.positions.toml "$TMP/proxy.json")

step "tax API"
TAX_URL=$(deploy proxy wrangler.tax.toml "$TMP/proxy.json")

step "web page (Pages: $PAGES_PROJECT)"
mkdir -p "$TMP/web" && cp -R "$ROOT/web/." "$TMP/web/"
node -e '
  const fs = require("fs"), path = require("path"), crypto = require("crypto"), [file, api, site] = process.argv.slice(1)
  // the zone may override Pages'"'"' max-age=0 on CSS/JS (Browser Cache TTL): a content hash in the URL
  // makes a browser holding an old copy fetch the new one with the new page
  const v = (name) => crypto.createHash("sha256").update(fs.readFileSync(path.join(path.dirname(file), name))).digest("hex").slice(0, 10)
  fs.writeFileSync(file, fs.readFileSync(file, "utf8")
    .replace(`href="/style.css"`, `href="/style.css?v=${v("style.css")}"`)
    .replace(`src="/app.js"`, `src="/app.js?v=${v("app.js")}"`)
    .replace(/<meta name="api" content="[^"]*"/, `<meta name="api" content="${api}"`)
    // link previews: X wants an absolute image URL
    .replaceAll(`content="/og.png"`, `content="${site}/og.png"`)
    .replace(`<meta property="og:type"`, `<meta property="og:url" content="${site}/" />\n  <meta property="og:type"`))
' "$TMP/web/index.html" "$API_URL" "$SITE_URL"
grep -oE '<meta (name="api"|property="og:(url|image)")[^>]*>' "$TMP/web/index.html"
if [ -z "$DRY" ]; then
  wr pages project list 2>/dev/null | grep -q " $PAGES_PROJECT " || wr pages project create "$PAGES_PROJECT" --production-branch main
  wr pages deploy "$TMP/web" --project-name "$PAGES_PROJECT" --branch main --commit-dirty=true
fi

step "done"
cat <<EOF
report service   $SERVICE_URL   (also serves the page itself)
CoinGecko proxy  $CG_URL/api/v3
positions proxy  $POS_URL
tax API          $TAX_URL
web page         https://$PAGES_PROJECT.pages.dev   (API: $API_URL)
allowed origins  ${ORIGINS:-as in the configs (ALLOWED_ORIGINS)}
EOF
