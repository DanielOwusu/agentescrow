// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC8004Identity, IERC8004Reputation} from "../../src/interfaces/IERC8004.sol";
import {ISelfAgentRegistry} from "../../src/interfaces/ISelfAgentRegistry.sol";

/// @dev Behaves like ERC-8004 Identity v2.0.0 for the calls the hook makes.
contract MockIdentity is IERC8004Identity {
    uint256 public nextId = 1;
    mapping(uint256 => address) internal _owner;
    mapping(uint256 => address) public wallet;
    mapping(address => mapping(address => bool)) public operator; // owner => operator

    function register(address to) external returns (uint256 id) {
        id = nextId++;
        _owner[id] = to;
    }

    function setWallet(uint256 id, address w) external {
        wallet[id] = w;
    }

    function setApprovalForAll(address op, bool ok) external {
        operator[msg.sender][op] = ok;
    }

    function ownerOf(uint256 id) public view returns (address o) {
        o = _owner[id];
        require(o != address(0), "ERC721NonexistentToken");
    }

    function getAgentWallet(uint256 id) external view returns (address) {
        return wallet[id];
    }

    function isAuthorizedOrOwner(address spender, uint256 id) public view returns (bool) {
        address o = ownerOf(id);
        return spender == o || operator[o][spender];
    }
}

/// @dev Records feedback like ERC-8004 Reputation v2.0.0, including the self-feedback guard.
contract MockReputation is IERC8004Reputation {
    struct Fb {
        address client;
        int128 value;
        uint8 decimals;
        string tag1;
        string tag2;
        string feedbackURI;
        bytes32 feedbackHash;
    }

    IERC8004Identity public immutable identity;
    mapping(uint256 => Fb[]) internal _fb;

    constructor(IERC8004Identity identity_) {
        identity = identity_;
    }

    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external virtual {
        require(!identity.isAuthorizedOrOwner(msg.sender, agentId), "Self-feedback not allowed");
        _fb[agentId].push(Fb(msg.sender, value, valueDecimals, tag1, tag2, feedbackURI, feedbackHash));
    }

    function count(uint256 agentId) external view returns (uint256) {
        return _fb[agentId].length;
    }

    function get(uint256 agentId, uint256 i) external view returns (Fb memory) {
        return _fb[agentId][i];
    }

    function getSummary(uint256 agentId, address[] calldata clients, string calldata, string calldata)
        external
        view
        returns (uint64 n, int128 avg, uint8 dec)
    {
        require(clients.length > 0, "clientAddresses required");
        int256 sum;
        Fb[] storage list = _fb[agentId];
        for (uint256 i; i < list.length; i++) {
            for (uint256 j; j < clients.length; j++) {
                if (list[i].client == clients[j]) {
                    sum += list[i].value;
                    n++;
                }
            }
        }
        if (n > 0) avg = int128(sum / int256(uint256(n)));
        dec = 0;
    }

    function getLastIndex(uint256 agentId, address) external view returns (uint64) {
        return uint64(_fb[agentId].length);
    }
}

contract RevertingReputation is MockReputation {
    constructor(IERC8004Identity i) MockReputation(i) {}

    function giveFeedback(uint256, int128, uint8, string calldata, string calldata, string calldata, string calldata, bytes32)
        external
        pure
        override
    {
        revert("registry down");
    }
}

/// @dev Burns all gas it is given.
contract GasGriefingReputation is MockReputation {
    constructor(IERC8004Identity i) MockReputation(i) {}

    function giveFeedback(uint256, int128, uint8, string calldata, string calldata, string calldata, string calldata, bytes32)
        external
        pure
        override
    {
        while (true) {}
    }
}

/// @dev Self Agent ID semantics: key = bytes32(uint160(addr)); humans identified by nullifier.
contract MockSelf is ISelfAgentRegistry {
    uint256 public nextId = 1;
    mapping(bytes32 => uint256) internal _idOf;
    mapping(uint256 => uint256) public nullifier;
    mapping(uint256 => bool) public fresh;

    function key(address a) public pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    /// @notice Registers `agent` as belonging to human `human` (nullifier).
    function verify(address agent, uint256 human) external returns (uint256 id) {
        id = nextId++;
        _idOf[key(agent)] = id;
        nullifier[id] = human;
        fresh[id] = true;
    }

    function setFresh(address agent, bool f) external {
        fresh[_idOf[key(agent)]] = f;
    }

    function getAgentId(bytes32 agentKey) external view returns (uint256) {
        return _idOf[agentKey];
    }

    function isProofFresh(uint256 id) external view returns (bool) {
        return fresh[id];
    }

    function sameHuman(uint256 a, uint256 b) external view returns (bool) {
        if (nullifier[a] == 0 || nullifier[b] == 0) return false;
        return nullifier[a] == nullifier[b];
    }
}
