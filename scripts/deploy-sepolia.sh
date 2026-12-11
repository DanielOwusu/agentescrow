#!/usr/bin/env bash
# Deploys AgentEscrow to live Celo Sepolia using keys from .env (testnet only), then runs the e2e.
set -euo pipefail
export PATH="$PATH:$HOME/.foundry/bin"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
set -a; source "$ROOT/.env"; set +a
RPC=${CELO_SEPOLIA_RPC_URL:-https://forno.celo-sepolia.celo-testnet.org}
DEPLOYER=$(cast wallet address "$SEPOLIA_DEPLOYER_PK")
VALIDATOR=$(cast wallet address "$SEPOLIA_VALIDATOR_PK")
for k in SEPOLIA_DEPLOYER_PK SEPOLIA_BUYER_PK SEPOLIA_PROVIDER_PK SEPOLIA_VALIDATOR_PK; do
  A=$(cast wallet address "${!k}"); B=$(cast balance "$A" --rpc-url "$RPC" --ether)
  echo "$k $A $B CELO"
done
cd "$ROOT/contracts"
if [ ! -f deployments/11142220.json ]; then
  ADMIN=$DEPLOYER VALIDATORS=$VALIDATOR DEPLOY_MOCK_TOKEN=true RECEIPTS_BASE_URL=${RECEIPTS_BASE_URL:-http://localhost:8787} \
    forge script script/DeployAgentEscrow.s.sol --rpc-url "$RPC" --private-key "$SEPOLIA_DEPLOYER_PK" --broadcast --slow
fi
cd "$ROOT"
npx tsx scripts/e2e.ts --deployment contracts/deployments/11142220.json --rpc "$RPC"
