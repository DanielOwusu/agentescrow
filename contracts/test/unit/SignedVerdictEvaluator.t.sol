// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ERC8183} from "erc8183/ERC8183.sol";
import {Base} from "../Base.t.sol";
import {CeloTrustHook} from "../../src/CeloTrustHook.sol";
import {SignedVerdictEvaluator} from "../../src/SignedVerdictEvaluator.sol";

/// @dev Minimal ERC-1271 smart account controlled by one EOA key.
contract Mock1271Wallet is IERC1271 {
    address public immutable signer;

    constructor(address s) {
        signer = s;
    }

    function isValidSignature(bytes32 h, bytes memory sig) external view returns (bytes4) {
        return ECDSA.recover(h, sig) == signer ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }
}

contract SignedVerdictEvaluatorTest is Base {
    uint256 deadline;

    function setUp() public override {
        super.setUp();
        deadline = block.timestamp + 1 hours;
    }

    function _job() internal returns (uint256) {
        return _submitted(strictHook, address(verdicts), BUDGET);
    }

    function test_approve_completesJob_andWritesFeedback() public {
        uint256 id = _job();
        bytes memory sig = _signVerdict(validatorPk, id, true, bytes32("in tolerance"), deadline);
        vm.prank(outsider); // any relayer
        verdicts.submitVerdict(id, true, bytes32("in tolerance"), deadline, validator, sig);
        assertEq(uint8(core.getJob(id).status), uint8(ERC8183.JobStatus.Completed));
        assertEq(usdc.balanceOf(provider), BUDGET);
        assertEq(reputation.count(providerAgentId), 1);
        assertEq(verdicts.nonces(id), 1);
    }

    function test_reject_refundsClient_andWritesFailure() public {
        uint256 id = _job();
        bytes memory sig = _signVerdict(validatorPk, id, false, bytes32("off by 5%"), deadline);
        verdicts.submitVerdict(id, false, bytes32("off by 5%"), deadline, validator, sig);
        assertEq(uint8(core.getJob(id).status), uint8(ERC8183.JobStatus.Rejected));
        assertEq(reputation.get(providerAgentId, 0).value, 0);
    }

    function test_nonValidator_reverts() public {
        uint256 id = _job();
        (address rogue, uint256 pk) = makeAddrAndKey("rogue");
        bytes memory sig = _signVerdict(pk, id, true, bytes32(0), deadline);
        vm.expectRevert(abi.encodeWithSelector(SignedVerdictEvaluator.NotValidator.selector, rogue));
        verdicts.submitVerdict(id, true, bytes32(0), deadline, rogue, sig);
    }

    function test_signatureFromWrongKey_reverts() public {
        uint256 id = _job();
        (, uint256 pk) = makeAddrAndKey("rogue");
        bytes memory sig = _signVerdict(pk, id, true, bytes32(0), deadline);
        vm.expectRevert(SignedVerdictEvaluator.InvalidSignature.selector);
        verdicts.submitVerdict(id, true, bytes32(0), deadline, validator, sig);
    }

    function test_flippedVerdict_reverts() public {
        uint256 id = _job();
        bytes memory sig = _signVerdict(validatorPk, id, false, bytes32(0), deadline);
        vm.expectRevert(SignedVerdictEvaluator.InvalidSignature.selector);
        verdicts.submitVerdict(id, true, bytes32(0), deadline, validator, sig);
    }

    function test_signatureForOtherJob_reverts() public {
        uint256 id1 = _job();
        uint256 id2 = _job();
        bytes memory sig = _signVerdict(validatorPk, id1, true, bytes32(0), deadline);
        vm.expectRevert(SignedVerdictEvaluator.InvalidSignature.selector);
        verdicts.submitVerdict(id2, true, bytes32(0), deadline, validator, sig);
    }

    function test_replay_reverts() public {
        uint256 id = _job();
        bytes memory sig = _signVerdict(validatorPk, id, true, bytes32(0), deadline);
        verdicts.submitVerdict(id, true, bytes32(0), deadline, validator, sig);
        vm.expectRevert(SignedVerdictEvaluator.InvalidSignature.selector); // nonce advanced
        verdicts.submitVerdict(id, true, bytes32(0), deadline, validator, sig);
    }

    function test_expiredDeadline_reverts() public {
        uint256 id = _job();
        bytes memory sig = _signVerdict(validatorPk, id, true, bytes32(0), deadline);
        vm.warp(deadline + 1);
        vm.expectRevert(SignedVerdictEvaluator.VerdictExpired.selector);
        verdicts.submitVerdict(id, true, bytes32(0), deadline, validator, sig);
    }

    function test_erc1271Validator() public {
        (address owner, uint256 pk) = makeAddrAndKey("safeOwner");
        Mock1271Wallet wallet = new Mock1271Wallet(owner);
        selfReg.verify(address(wallet), 50);
        vm.prank(admin);
        verdicts.setValidator(address(wallet), true);

        uint256 id = _job();
        bytes memory sig = _signVerdict(pk, id, true, bytes32(0), deadline);
        verdicts.submitVerdict(id, true, bytes32(0), deadline, address(wallet), sig);
        assertEq(uint8(core.getJob(id).status), uint8(ERC8183.JobStatus.Completed));
    }

    function test_setValidator_onlyAdmin() public {
        vm.expectRevert(SignedVerdictEvaluator.NotAdmin.selector);
        verdicts.setValidator(outsider, true);
        vm.prank(admin);
        verdicts.setValidator(outsider, true);
        assertTrue(verdicts.isValidator(outsider));
        vm.prank(admin);
        verdicts.setValidator(outsider, false);
        assertFalse(verdicts.isValidator(outsider));
    }

    /// STRICT: the validator who signed must be a different human from the provider (D-007).
    function test_validatorSameHumanAsProvider_revertsViaHook() public {
        (address v2, uint256 pk2) = makeAddrAndKey("v2");
        selfReg.verify(v2, 2); // provider's human
        vm.prank(admin);
        verdicts.setValidator(v2, true);
        uint256 id = _job();
        bytes memory sig = _signVerdict(pk2, id, true, bytes32(0), deadline);
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.SameHuman.selector, v2, provider));
        verdicts.submitVerdict(id, true, bytes32(0), deadline, v2, sig);
    }

    function test_validatorIsClient_reverts() public {
        vm.prank(admin);
        verdicts.setValidator(client, true);
        // client has no key in this fixture; craft via a fresh client-key fixture instead
        (address c2, uint256 pkc) = makeAddrAndKey("client-with-key");
        selfReg.verify(c2, 60);
        vm.prank(admin);
        verdicts.setValidator(c2, true);
        usdc.mint(c2, BUDGET);
        vm.startPrank(c2);
        usdc.approve(address(core), BUDGET);
        uint256 id = core.createJob(provider, address(verdicts), uint48(block.timestamp + 1 days), "x", address(strictHook), providerAgentId);
        vm.stopPrank();
        _budget(id, BUDGET);
        vm.prank(c2);
        core.fund(id, address(usdc), BUDGET, "");
        _submit(id, keccak256("d"));
        bytes memory sig = _signVerdict(pkc, id, false, bytes32("grief"), deadline);
        vm.expectRevert(CeloTrustHook.RolesNotDistinct.selector);
        verdicts.submitVerdict(id, false, bytes32("grief"), deadline, c2, sig);
    }

    function testFuzz_garbageSignature_reverts(bytes calldata sig) public {
        uint256 id = _job();
        vm.expectRevert();
        verdicts.submitVerdict(id, true, bytes32(0), deadline, validator, sig);
    }
}
