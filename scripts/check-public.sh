#!/usr/bin/env bash
# This repo is public. Fail if anything about to be committed holds a key, an env file, a
# local path or a reference into the private repos (the YieldCircle app, the position index).
# Runs in `pnpm check`; also usable as a pre-commit hook:
#   ln -s ../../scripts/check-public.sh .git/hooks/pre-commit
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

# tracked files plus new files that are not ignored
mapfile -t files < <( { git ls-files; git ls-files --others --exclude-standard; } | sort -u \
  | grep -vE '^(pnpm-lock\.yaml|scripts/check-public\.sh)$' | while read -r f; do [ -f "$f" ] && echo "$f"; done)

fail=0
report() { echo "check-public: $1"; fail=1; }

for f in "${files[@]}"; do
  case "$f" in
    .env.example) ;;
    .env|.env.*|*.pem|*.key|.dev.vars|*/.dev.vars) report "secret-bearing file would be committed: $f" ;;
    service/wrangler.toml|proxy/wrangler.*.toml) report "account config would be committed (commit the .example instead): $f" ;;
  esac
done

# .env.example must carry no values for keys
if grep -nE '^(COINGECKO_API_KEY|RPC_URL_[0-9]+)=.+' .env.example; then report ".env.example has a key value"; fi

patterns=(
  'CG-[A-Za-z0-9]{20,}'                         # CoinGecko key
  '[?&](api[-_]?key|apikey|token|access_token)=[A-Za-z0-9_-]{12,}'
  'alchemy\.com/v2/[A-Za-z0-9_-]{12,}'
  'quiknode\.pro/[A-Za-z0-9]{16,}'
  'infura\.io/v3/[0-9a-f]{32}'
  'BEGIN [A-Z ]*PRIVATE KEY'
  '/home/[a-z]'                                 # local paths
  '(^|[^a-z])(packages/(core|app|web|indexer|position-store)/|apps/sol-indexer|mobile/app/)'  # private repo layouts
  'git@github\.com:1delta-DAO/(yieldcircle|pos-indexer)\.git'
)
for p in "${patterns[@]}"; do
  if hits=$(grep -nIE -- "$p" "${files[@]}" 2>/dev/null); then report "pattern /$p/:"; echo "$hits" | head -5; fi
done

[ "$fail" = 0 ] && echo "check-public: ok (${#files[@]} files)"
exit "$fail"
