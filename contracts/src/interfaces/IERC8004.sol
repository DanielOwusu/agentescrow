// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Minimal call interface for the ERC-8004 Identity Registry (v2.0.0).
/// @dev Signatures verified against erc-8004/erc-8004-contracts@b9e466c and the Celo deployments (docs/evidence.md E3-E5).
interface IERC8004Identity {
    function ownerOf(uint256 agentId) external view returns (address);
    function getAgentWallet(uint256 agentId) external view returns (address);
    function isAuthorizedOrOwner(address spender, uint256 agentId) external view returns (bool);
}

/// @notice Minimal call interface for the ERC-8004 Reputation Registry (v2.0.0).
interface IERC8004Reputation {
    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external;

    function getSummary(uint256 agentId, address[] calldata clientAddresses, string calldata tag1, string calldata tag2)
        external
        view
        returns (uint64 count, int128 summaryValue, uint8 summaryValueDecimals);

    function getLastIndex(uint256 agentId, address clientAddress) external view returns (uint64);
}
