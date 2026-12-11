#!/usr/bin/env bash
# Local end-to-end on an anvil fork of Celo Sepolia (real ERC-8004 + Self registries, mock test token).
set -euo pipefail
export PATH="$PATH:$HOME/.foundry/bin"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT=${PORT:-8546}
anvil --fork-url "${CELO_SEPOLIA_RPC_URL:-https://forno.celo-sepolia.celo-testnet.org}" --port "$PORT" --silent &
ANVIL_PID=$!
trap 'kill $ANVIL_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do cast block-number --rpc-url "http://127.0.0.1:$PORT" >/dev/null 2>&1 && break; sleep 1; done
cd "$ROOT/contracts"
mkdir -p /tmp/agentescrow-local
# anvil account 0 = deployer/admin (public test key). e2e.ts authorises a fresh validator key.
ADMIN=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 \
DEPLOY_MOCK_TOKEN=true \
forge script script/DeployAgentEscrow.s.sol --rpc-url "http://127.0.0.1:$PORT" \
  --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 --broadcast --silent
mv deployments/11142220.json /tmp/agentescrow-local/deployment.json
rm -rf broadcast/DeployAgentEscrow.s.sol/11142220
cd "$ROOT"
npx tsx scripts/e2e.ts --deployment /tmp/agentescrow-local/deployment.json --rpc "http://127.0.0.1:$PORT" --local
