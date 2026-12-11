import { parseAbi } from "viem";

/**
 * Extra registry ABI fragments used by the SDK (reads, events, registration).
 * Sources: erc-8004/erc-8004-contracts@b9e466c (ERC8004SPEC.md, IdentityRegistryUpgradeable.sol,
 * ReputationRegistryUpgradeable.sol) and selfxyz/self-agent-id@602d2da (IERC8004ProofOfHuman.sol).
 * See docs/evidence.md.
 */
export const erc8004IdentityExtraAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

export const erc8004ReputationExtraAbi = parseAbi([
  "event NewFeedback(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, int128 value, uint8 valueDecimals, string indexed indexedTag1, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)",
  "function getClients(uint256 agentId) view returns (address[])",
]);

export const selfExtraAbi = parseAbi([
  "function getHumanNullifier(uint256 agentId) view returns (uint256)",
  "function hasHumanProof(uint256 agentId) view returns (bool)",
]);

export const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);
