#!/usr/bin/env bash
# Publishes the source code of every AgentEscrow contract in a deployment file on Blockscout (no API key needed),
# and optionally on Etherscan/Celoscan (--etherscan, reads ETHERSCAN_API_KEY from .env; the key is never printed).
#
#   ./scripts/verify-sources.sh contracts/deployments/42220.json [--etherscan]
#
# Read-only for the chain: verification sends no transactions and needs no private key.
# Uses Blockscout's v2 API with the exact standard-JSON compiler input forge generates, and constructor arguments
# taken from the deploy transactions in contracts/broadcast/ (autodetected by Blockscout if no broadcast file exists).
# forge's own Blockscout route was rate-limited on hooks during testing (E37); the v2 API was not.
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
SOLC=$(python3 -c "import json; print('v' + json.load(open('$ROOT/contracts/out/CeloTrustHook.sol/CeloTrustHook.json'))['metadata']['compiler']['version'])")
BROADCAST="$ROOT/contracts/broadcast/DeployAgentEscrow.s.sol/$CHAIN/run-latest.json"

if [ "$ETHERSCAN" = "--etherscan" ]; then
  KEY=$(python3 -c "
import re
for l in open('$ROOT/.env'):
    m=re.match(r'^\s*ETHERSCAN_API_KEY\s*=\s*(.*?)\s*$', l)
    if m: print(m.group(1).strip().strip('\"').strip(\"'\"))")
  [ -n "$KEY" ] || { echo "ETHERSCAN_API_KEY not set in .env"; exit 1; }
  export ETHERSCAN_API_KEY="$KEY"; unset KEY
fi

# address, source path:contract, artifact; the mock token only exists on testnets.
LIST=$(python3 - "$DEP" "$CHAIN" <<'EOF'
import json, sys
d = json.load(open(sys.argv[1])); chain = int(sys.argv[2])
V = "vendor/erc-8183-base-contracts"
rows = [
  (d["coreImplementation"], f"{V}/contracts/ERC8183.sol:ERC8183", "ERC8183.sol/ERC8183.json"),
  (d["core"], f"{V}/lib/openzeppelin-contracts/contracts/proxy/ERC1967/ERC1967Proxy.sol:ERC1967Proxy", "ERC1967Proxy.sol/ERC1967Proxy.json"),
  (d["strictHook"], "src/CeloTrustHook.sol:CeloTrustHook", "CeloTrustHook.sol/CeloTrustHook.json"),
  (d["openHook"], "src/CeloTrustHook.sol:CeloTrustHook", "CeloTrustHook.sol/CeloTrustHook.json"),
  (d["evaluator"], "src/SignedVerdictEvaluator.sol:SignedVerdictEvaluator", "SignedVerdictEvaluator.sol/SignedVerdictEvaluator.json"),
]
if chain != 42220:
  rows += [(t, f"{V}/contracts/mocks/MockUSDC.sol:MockUSDC", "MockUSDC.sol/MockUSDC.json") for t in d.get("tokens", [])]
for r in rows: print(*r)
EOF
)

# Constructor args = deploy tx input minus the artifact's creation bytecode. Empty string = let Blockscout detect them.
ctor_args() {
  python3 - "$1" "$2" "$BROADCAST" <<'EOF'
import json, os, sys
addr, artifact, bc_path = sys.argv[1].lower(), sys.argv[2], sys.argv[3]
if not os.path.exists(bc_path): sys.exit()
txs = [t for t in json.load(open(bc_path))["transactions"] if (t.get("contractAddress") or "").lower() == addr]
if not txs: sys.exit()
inp = txs[0]["transaction"]["input"].removeprefix("0x")
bc = json.load(open(artifact))["bytecode"]["object"].removeprefix("0x")
if inp.startswith(bc): print(inp[len(bc):])
EOF
}
status() { curl -s --max-time 30 "$BS/api/v2/smart-contracts/$1" | python3 -c "import json,sys; d=json.load(sys.stdin); print('verified' if d.get('is_verified') else 'no')" 2>/dev/null || echo no; }

cd "$ROOT/contracts"
FAILED=0
while read -r ADDR PATHNAME ARTIFACT; do
  echo "== $PATHNAME at $ADDR"
  if [ "$(status "$ADDR")" != verified ]; then
    INPUT=$(mktemp /tmp/ae-stdinput.XXXXXX)
    forge verify-contract "$ADDR" "$PATHNAME" --show-standard-json-input > "$INPUT" 2>/dev/null
    ARGS=$(ctor_args "$ADDR" "out/$ARTIFACT")
    if [ -n "$ARGS" ]; then AUTO=false; else AUTO=true; fi
    for TRY in 1 2 3 4; do
      RESP=$(curl -s --max-time 120 -X POST "$BS/api/v2/smart-contracts/$ADDR/verification/via/standard-input" \
        -F compiler_version="$SOLC" -F contract_name="$PATHNAME" -F license_type=mit \
        -F autodetect_constructor_args="$AUTO" -F constructor_args="$ARGS" -F "files[0]=@$INPUT;type=application/json" || true)
      echo "   $RESP" | head -c 200; echo
      echo "$RESP" | grep -qi "too many" && { sleep $((TRY * 30)); continue; }
      break
    done
    rm -f "$INPUT"
    n=0; until [ "$(status "$ADDR")" = verified ] || [ $n -ge 18 ]; do n=$((n + 1)); sleep 10; done
  fi
  CODE=$(status "$ADDR")
  echo "   Blockscout: $([ "$CODE" = verified ] && echo verified || echo NOT verified)  $BS/address/$ADDR?tab=contract"
  [ "$CODE" = verified ] || FAILED=1
  if [ "$ETHERSCAN" = "--etherscan" ]; then
    forge verify-contract "$ADDR" "$PATHNAME" --chain-id "$CHAIN" --guess-constructor-args --rpc-url "$RPC" --watch 2>&1 \
      | grep -E "Pass - Verified|already verified|successfully verified|Fail|rror|limit" | sed -E 's/[A-Za-z0-9]{30,}/[redacted]/g' || true
  fi
  sleep 10
done <<< "$LIST"
[ "$FAILED" = 0 ] && echo "SOURCES VERIFIED" || { echo "SOME SOURCES NOT VERIFIED"; exit 1; }
