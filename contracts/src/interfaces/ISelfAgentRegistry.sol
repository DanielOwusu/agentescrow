// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Minimal call interface (public ABI only) for the deployed Self Agent ID registry.
/// @dev Signatures read from selfxyz/self-agent-id@602d2da and checked onchain (docs/research/R06-self-agent-id.md).
///      Address -> agent key mapping: agentKey = bytes32(uint256(uint160(agentAddress))).
interface ISelfAgentRegistry {
    function getAgentId(bytes32 agentKey) external view returns (uint256);
    function isProofFresh(uint256 agentId) external view returns (bool);
    function sameHuman(uint256 agentIdA, uint256 agentIdB) external view returns (bool);
}
