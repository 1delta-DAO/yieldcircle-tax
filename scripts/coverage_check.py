"""Compare the Solana index's 2026 events for a wallet with the chain.

Ground truth: every Kamino obligation, Project 0 (marginfi) account and Jupiter Lend
position the wallet owns now, and every 2026 signature touching each of them.
Index: /accounts/:a/events (+ /positions/:a). Prints, per wallet and venue, how many
2026 transactions the chain has and how many the index knows.

Usage: python3 scripts/coverage_check.py WALLET [WALLET ...] > coverage.jsonl
Env: SOLANA_RPC_URL (default: the public mainnet RPC, rate-limited), SOL_INDEX_URL.
Only positions the wallet still owns are found: a closed Jupiter Lend position whose NFT
was burned is invisible to both sides, so this check overstates coverage.
"""
import hashlib, json, os, sys, time, urllib.error, urllib.request

RPC = os.environ.get('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com')
IDX = os.environ.get('SOL_INDEX_URL', 'https://sol-positions.1delta.io')
Y0 = 1767225600  # 2026-01-01T00:00:00Z
B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
VENUES = {
    'kamino': ('KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD', 'Obligation', 64),
    'project0': ('MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA', 'MarginfiAccount', 40),
}
JL_VAULTS = 'jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi'


def b58(b):
    n = int.from_bytes(b, 'big'); s = ''
    while n: n, r = divmod(n, 58); s = B58[r] + s
    return '1' * (len(b) - len(b.lstrip(b'\0'))) + s


def disc(name):
    return b58(hashlib.sha256(f'account:{name}'.encode()).digest()[:8])


def rpc(method, params, tries=6):
    body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}).encode()
    for i in range(tries):
        try:
            req = urllib.request.Request(RPC, data=body, headers={'content-type': 'application/json', 'user-agent': 'yieldcircle-tax-coverage/0.1'})
            r = json.load(urllib.request.urlopen(req, timeout=90))
            if 'error' in r:
                if r['error'].get('code') in (429, -32429) or 'rate' in str(r['error']).lower():
                    time.sleep(2 + 3 * i); continue
                raise RuntimeError(r['error'])
            return r['result']
        except urllib.error.HTTPError as e:
            if e.code == 429: time.sleep(2 + 3 * i); continue
            raise
    raise RuntimeError(f'{method}: gave up')


def get(url):
    return json.load(urllib.request.urlopen(urllib.request.Request(url, headers={'user-agent': 'yieldcircle-tax-coverage/0.1'}), timeout=120))


def sigs_2026(addr):
    out, before = [], None
    while True:
        p = {'limit': 1000, **({'before': before} if before else {})}
        page = rpc('getSignaturesForAddress', [addr, p])
        for s in page:
            if (s.get('blockTime') or 0) < Y0: return out
            if s.get('err') is None: out.append(s['signature'])
        if len(page) < 1000: return out
        before = page[-1]['signature']
        time.sleep(0.3)


def positions_of(wallet):
    found = []
    for venue, (prog, name, off) in VENUES.items():
        res = rpc('getProgramAccounts', [prog, {'encoding': 'base64', 'dataSlice': {'offset': 0, 'length': 0},
                  'filters': [{'memcmp': {'offset': 0, 'bytes': disc(name)}}, {'memcmp': {'offset': off, 'bytes': wallet}}]}])
        found += [(venue, a['pubkey']) for a in res]
        time.sleep(0.5)
    # Jupiter Lend: NFTs the wallet holds (decimals 0, amount 1) whose mint is a Position's position_mint
    toks = rpc('getTokenAccountsByOwner', [wallet, {'programId': 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'}, {'encoding': 'jsonParsed'}])
    nfts = [t['account']['data']['parsed']['info']['mint'] for t in toks['value']
            if t['account']['data']['parsed']['info']['tokenAmount']['decimals'] == 0 and t['account']['data']['parsed']['info']['tokenAmount']['amount'] == '1']
    for m in nfts:
        res = rpc('getProgramAccounts', [JL_VAULTS, {'encoding': 'base64', 'dataSlice': {'offset': 0, 'length': 0},
                  'filters': [{'memcmp': {'offset': 0, 'bytes': disc('Position')}}, {'memcmp': {'offset': 14, 'bytes': m}}]}])
        found += [('jupiter-lend', a['pubkey']) for a in res]
        time.sleep(0.4)
    return found


def main(wallets):
    report = []
    for w in wallets:
        ev = get(f'{IDX}/accounts/{w}/events?limit=500')['events']
        capped = []
        if len(ev) >= 500:
            seen = {(e['txHash'], e['logIndex'], e['seq']) for e in ev}
            kinds = {e['kind'] for e in ev} | {'deposit', 'withdraw', 'borrow', 'repay', 'liquidation', 'redeem', 'claim', 'transfer'}
            for k in sorted(kinds):
                page = get(f'{IDX}/accounts/{w}/events?limit=500&kinds={k}')['events']
                if len(page) >= 500: capped.append(k)
                for e in page:
                    if (e['txHash'], e['logIndex'], e['seq']) not in seen:
                        seen.add((e['txHash'], e['logIndex'], e['seq'])); ev.append(e)
        idx_tx = {}
        for e in ev:
            if e['blockTs'] >= '2026-01-01': idx_tx.setdefault(e['txHash'], set()).add(e.get('family'))
        priced = sum(1 for e in ev if e['blockTs'] >= '2026-01-01' and e.get('amountUsd') is not None)
        oldest = min((e['blockTs'] for e in ev), default=None)
        row = {'wallet': w, 'indexEvents2026': sum(1 for e in ev if e['blockTs'] >= '2026-01-01'), 'indexPriced2026': priced,
               'indexOldest': oldest, 'indexFamilies': sorted({e.get('family') for e in ev}), 'cappedKinds': capped, 'venues': {}}
        for venue, acct in positions_of(w):
            chain = set(sigs_2026(acct))
            known = {t for t in chain if t in idx_tx}
            v = row['venues'].setdefault(venue, {'accounts': 0, 'chainTx': 0, 'indexHas': 0, 'missing': []})
            v['accounts'] += 1; v['chainTx'] += len(chain); v['indexHas'] += len(known)
            v['missing'] += sorted(chain - known)[:5]
        report.append(row)
        print(json.dumps(row), flush=True)
    return report


if __name__ == '__main__':
    main(sys.argv[1:])
