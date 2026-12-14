#!/usr/bin/env bash
# Publishes the source code of every AgentEscrow contract in a deployment file on Blockscout (no API key needed),
# and optionally on Etherscan/Celoscan (--etherscan, reads ETHERSCAN_API_KEY from .env; the key is never printed).
#
#   ./scripts/verify-sources.sh contracts/deployments/42220.json [--etherscan]
#
# Read-only for the chain: verification sends no transactions and needs no private key.
set -euo pipefail
export PATH="$PATH:$HOME/.foundry/bin"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEP="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
ETHERSCAN=${2:-}

CHAIN=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['chainId'])" "$DEP")
case "$CHAIN" in
  42220) RPC=https://forno.celo.org; BS=https://celo.blockscout.com ;;
  11142220) RPC=https://forno.celo-sepolia.celo-testnet.org; BS=https://celo-sepolia.blockscout.com ;;
  *) echo "unsupported chain $CHAIN"; exit 1 ;;
esac

if [ "$ETHERSCAN" = "--etherscan" ]; then
  KEY=$(python3 -c "
import re
for l in open('$ROOT/.env'):
    m=re.match(r'^\s*ETHERSCAN_API_KEY\s*=\s*(.*?)\s*$', l)
    if m: print(m.group(1).strip().strip('\"').strip(\"'\"))")
  [ -n "$KEY" ] || { echo "ETHERSCAN_API_KEY not set in .env"; exit 1; }
  export ETHERSCAN_API_KEY="$KEY"; unset KEY
fi

# address and contract path for each entry; the mock token only exists on testnets.
LIST=$(python3 - "$DEP" "$CHAIN" <<'EOF'
import json, sys
d = json.load(open(sys.argv[1])); chain = int(sys.argv[2])
V = "vendor/erc-8183-base-contracts"
rows = [
  (d["coreImplementation"], f"{V}/contracts/ERC8183.sol:ERC8183"),
  (d["core"], f"{V}/lib/openzeppelin-contracts/contracts/proxy/ERC1967/ERC1967Proxy.sol:ERC1967Proxy"),
  (d["strictHook"], "src/CeloTrustHook.sol:CeloTrustHook"),
  (d["openHook"], "src/CeloTrustHook.sol:CeloTrustHook"),
  (d["evaluator"], "src/SignedVerdictEvaluator.sol:SignedVerdictEvaluator"),
]
if chain != 42220:
  rows += [(t, f"{V}/contracts/mocks/MockUSDC.sol:MockUSDC") for t in d.get("tokens", [])]
for a, p in rows: print(a, p)
EOF
)

cd "$ROOT/contracts"
# Blockscout's public API rate-limits; go slowly, retry when limited, and poll the result gently.
status() { curl -s --max-time 30 "$BS/api/v2/smart-contracts/$1" | python3 -c "import json,sys; d=json.load(sys.stdin); print('verified' if d.get('is_verified') else 'no')" 2>/dev/null || echo no; }
FAILED=0
while read -r ADDR PATHNAME; do
  echo "== $PATHNAME at $ADDR"
  if [ "$(status "$ADDR")" != verified ]; then
    for TRY in 1 2 3 4 5; do
      OUT=$(forge verify-contract "$ADDR" "$PATHNAME" --chain-id "$CHAIN" --verifier blockscout --verifier-url "$BS/api/" \
        --guess-constructor-args --rpc-url "$RPC" 2>&1 || true)
      if echo "$OUT" | grep -qi "too many requests"; then echo "   rate-limited, waiting $((TRY * 30))s"; sleep $((TRY * 30)); continue; fi
      echo "$OUT" | grep -E "Submitted|already verified|Fail|rror" | head -3 | sed 's/^/   /'
      break
    done
    for _ in $(seq 1 12); do [ "$(status "$ADDR")" = verified ] && break; sleep 10; done
  fi
  CODE=$(status "$ADDR")
  echo "   Blockscout: $([ "$CODE" = verified ] && echo verified || echo NOT verified)  $BS/address/$ADDR?tab=contract"
  [ "$CODE" = verified ] || FAILED=1
  if [ "$ETHERSCAN" = "--etherscan" ]; then
    forge verify-contract "$ADDR" "$PATHNAME" --chain-id "$CHAIN" --guess-constructor-args --rpc-url "$RPC" --watch 2>&1 \
      | grep -E "Pass - Verified|already verified|successfully verified|Fail|rror|limit" | sed -E 's/[A-Za-z0-9]{30,}/[redacted]/g' || true
  fi
  sleep 15
done <<< "$LIST"
[ "$FAILED" = 0 ] && echo "SOURCES VERIFIED" || { echo "SOME SOURCES NOT VERIFIED"; exit 1; }
