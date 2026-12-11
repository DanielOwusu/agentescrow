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
DEP=/tmp/agentescrow-local/deployment.json
RPC="http://127.0.0.1:$PORT"
npx tsx scripts/e2e.ts --deployment "$DEP" --rpc "$RPC" --local

echo; echo "== CLI: agentescrow verify 1 (independent check, fresh process) =="
npx tsx packages/cli/src/index.ts verify 1 --deployment "$DEP" --rpc "$RPC"

echo; echo "== Indexer: sync + HTTP receipts =="
rm -f /tmp/agentescrow-local/idx.sqlite
AGENTESCROW_DEPLOYMENT="$DEP" RPC_URL="$RPC" DB_PATH=/tmp/agentescrow-local/idx.sqlite PORT=8799 SYNC_MS=2000 \
  npx tsx packages/indexer/src/server.ts > /tmp/agentescrow-local/indexer.log 2>&1 &
IDX_PID=$!
trap 'kill $ANVIL_PID $IDX_PID 2>/dev/null || true' EXIT
CORE=$(node -e "console.log(require('$DEP').core)")
for _ in $(seq 1 60); do
  N=$(curl -s localhost:8799/health | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).outcomes)}catch{console.log(0)}})" || true)
  [ "${N:-0}" -ge 3 ] && break; sleep 1
done
curl -s localhost:8799/health; echo
curl -sf "localhost:8799/receipts/$CORE/1.json" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);console.log('receipt job',r.jobId,r.terminalStatusName,'scored',r.scored,'hash',r.feedbackHash)})"
curl -s "localhost:8799/agents/$(curl -s localhost:8799/jobs | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s)[0].agentId))")/reputation?mode=open" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);console.log('reputation jobs',r.jobs,'successRate',r.successRate,'confidence',r.confidence)})"
echo; echo "== MCP bridge over Streamable HTTP (stock MCP client) =="
AGENTESCROW_DEPLOYMENT="$DEP" RPC_URL="$RPC" PORT=8798 npx tsx packages/bridge/src/http.ts > /tmp/agentescrow-local/bridge.log 2>&1 &
BR_PID=$!
trap 'kill $ANVIL_PID $IDX_PID $BR_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do curl -sf localhost:8798/health >/dev/null 2>&1 && break; sleep 1; done
curl -s localhost:8798/.well-known/agent-card.json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const c=JSON.parse(s);console.log('A2A card:',c.name,'skills',c.skills.map(x=>x.id).join(','))})"
npx tsx scripts/mcp-smoke.ts http://localhost:8798/mcp 1
echo; echo "== Reference agents: buyer-treasury, provider-rates (honest + faulty), validator-basic =="
npx tsx scripts/agents-demo.ts --deployment "$DEP" --rpc "$RPC" --local
echo "LOCAL STACK OK"
