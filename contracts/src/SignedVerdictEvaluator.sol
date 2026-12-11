// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ERC8183} from "erc8183/ERC8183.sol";

/**
 * @title SignedVerdictEvaluator
 * @notice ERC-8183 evaluator contract. Authorized validators sign EIP-712 verdicts off-chain; anyone can
 *         relay them. The contract then calls `complete` or `reject` on the core as the job's evaluator and
 *         forwards `abi.encode(validator)` as optParams, so a hook can check the validator's independence.
 *
 * @dev Trust assumption (documented): `validatorAdmin` (a Safe) manages the validator set. Threshold is 1 in
 *      v1. ERC-1271 smart-account validators are supported via OpenZeppelin SignatureChecker.
 *      A job has exactly one submission (ERC-8183 has no resubmit), so binding to jobId binds to the
 *      deliverable. Each job has a nonce; a verdict is valid only for the current nonce and before deadline.
 *      Evaluator fees are expected to be 0 on our core deployment; this contract has no withdraw function.
 */
contract SignedVerdictEvaluator is EIP712 {
    bytes32 public constant VERDICT_TYPEHASH =
        keccak256("Verdict(address core,uint256 jobId,bool approve,bytes32 reasonHash,uint256 nonce,uint256 deadline)");

    ERC8183 public immutable core;
    address public immutable validatorAdmin;
    uint256 public constant THRESHOLD = 1;

    mapping(address => bool) public isValidator;
    mapping(uint256 => uint256) public nonces;

    event ValidatorSet(address indexed validator, bool authorized);
    event VerdictRelayed(
        uint256 indexed jobId, address indexed validator, bool approve, bytes32 reasonHash, address relayer
    );

    error NotAdmin();
    error NotValidator(address validator);
    error InvalidSignature();
    error VerdictExpired();
    error ZeroAddress();

    constructor(address core_, address validatorAdmin_, address[] memory initialValidators)
        EIP712("AgentEscrow SignedVerdictEvaluator", "1")
    {
        if (core_ == address(0) || validatorAdmin_ == address(0)) revert ZeroAddress();
        core = ERC8183(core_);
        validatorAdmin = validatorAdmin_;
        for (uint256 i; i < initialValidators.length; i++) {
            _setValidator(initialValidators[i], true);
        }
    }

    function setValidator(address validator, bool authorized) external {
        if (msg.sender != validatorAdmin) revert NotAdmin();
        _setValidator(validator, authorized);
    }

    /// @notice EIP-712 digest a validator signs for a verdict on `jobId` at the job's current nonce.
    function verdictDigest(uint256 jobId, bool approve, bytes32 reasonHash, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(
            keccak256(abi.encode(VERDICT_TYPEHASH, address(core), jobId, approve, reasonHash, nonce, deadline))
        );
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice Relay a signed verdict. Callable by anyone (gas payer need not be the validator).
    function submitVerdict(
        uint256 jobId,
        bool approve,
        bytes32 reasonHash,
        uint256 deadline,
        address validator,
        bytes calldata signature
    ) external {
        if (block.timestamp > deadline) revert VerdictExpired();
        if (!isValidator[validator]) revert NotValidator(validator);
        uint256 nonce = nonces[jobId];
        bytes32 digest = verdictDigest(jobId, approve, reasonHash, nonce, deadline);
        if (!SignatureChecker.isValidSignatureNow(validator, digest, signature)) revert InvalidSignature();
        nonces[jobId] = nonce + 1;

        bytes memory opt = abi.encode(validator);
        // Emitted before the core call; if the call reverts the whole tx (and the event) reverts.
        emit VerdictRelayed(jobId, validator, approve, reasonHash, msg.sender);
        if (approve) {
            core.complete(jobId, reasonHash, opt);
        } else {
            core.reject(jobId, reasonHash, opt);
        }
    }

    function _setValidator(address validator, bool authorized) internal {
        if (validator == address(0)) revert ZeroAddress();
        isValidator[validator] = authorized;
        emit ValidatorSet(validator, authorized);
    }
}
