// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {ERC8183} from "erc8183/ERC8183.sol";
import {IERC8183Hook} from "erc8183/IERC8183Hook.sol";
import {Base} from "../Base.t.sol";
import {CeloTrustHook} from "../../src/CeloTrustHook.sol";
import {MockReputation, RevertingReputation, GasGriefingReputation} from "../mocks/MockRegistries.sol";

contract CeloTrustHookTest is Base {
    // ───────────────────────── basics ─────────────────────────

    function test_supportsInterface() public view {
        assertTrue(strictHook.supportsInterface(type(IERC8183Hook).interfaceId));
        assertTrue(strictHook.supportsInterface(type(IERC165).interfaceId));
        assertFalse(strictHook.supportsInterface(0xdeadbeef));
    }

    function test_constructor_strictRequiresSelfRegistry() public {
        address[] memory t = new address[](0);
        vm.expectRevert(CeloTrustHook.SelfRegistryRequired.selector);
        new CeloTrustHook(
            CeloTrustHook.Config(address(core), address(identity), address(reputation), address(0), CeloTrustHook.Mode.STRICT, 0, t, "")
        );
    }

    function test_constructor_rejectsZeroAddresses() public {
        address[] memory t = new address[](0);
        vm.expectRevert(CeloTrustHook.ZeroAddress.selector);
        new CeloTrustHook(
            CeloTrustHook.Config(address(0), address(identity), address(reputation), address(0), CeloTrustHook.Mode.OPEN, 0, t, "")
        );
    }

    function test_trustedEvaluatorsList() public view {
        address[] memory t = strictHook.trustedEvaluators();
        assertEq(t.length, 2);
        assertTrue(strictHook.isTrustedEvaluator(evaluator));
        assertTrue(strictHook.isTrustedEvaluator(address(verdicts)));
    }

    function test_onlyCoreCanCallHooks() public {
        vm.expectRevert(CeloTrustHook.NotCore.selector);
        strictHook.beforeAction(1, ERC8183.fund.selector, "");
        vm.expectRevert(CeloTrustHook.NotCore.selector);
        strictHook.afterAction(1, ERC8183.complete.selector, "");
    }

    function test_feedbackURI() public view {
        assertEq(
            strictHook.feedbackURI(7),
            string.concat(BASE_URI, "/receipts/", vm.toLowercase(vm.toString(address(core))), "/7.json")
        );
    }

    // ───────────────────────── happy paths ─────────────────────────

    function test_strict_complete_writesSuccessFeedback() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        bytes32 expected = _expectedHashAfter(strictHook, id, keccak256("deliverable"), ERC8183.JobStatus.Completed);

        vm.expectEmit(true, true, false, true, address(strictHook));
        emit CeloTrustHook.FeedbackWritten(id, providerAgentId, 100, expected);
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");

        assertEq(usdc.balanceOf(provider), BUDGET, "provider paid");
        assertEq(reputation.count(providerAgentId), 1);
        MockReputation.Fb memory fb = reputation.get(providerAgentId, 0);
        assertEq(fb.client, address(strictHook), "msg.sender is hook");
        assertEq(fb.value, 100);
        assertEq(fb.tag1, "successRate");
        assertEq(fb.tag2, "erc8183-escrow");
        assertEq(fb.feedbackHash, expected);
        assertEq(fb.feedbackURI, strictHook.feedbackURI(id));
        assertTrue(strictHook.recorded(id));
        assertEq(strictHook.jobAgent(id), providerAgentId);
    }

    function test_strict_rejectAfterSubmit_writesFailureFeedback() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        vm.prank(evaluator);
        core.reject(id, bytes32("bad"), "");
        assertEq(usdc.balanceOf(client), 1_000_000_000, "client refunded");
        assertEq(reputation.count(providerAgentId), 1);
        assertEq(reputation.get(providerAgentId, 0).value, 0);
    }

    function test_strict_rejectBeforeSubmit_skipped() public {
        uint256 id = _funded(strictHook, evaluator, BUDGET);
        vm.expectEmit(true, false, false, true, address(strictHook));
        emit CeloTrustHook.FeedbackSkipped(id, "rejected-before-submit");
        vm.prank(evaluator);
        core.reject(id, bytes32("cancel"), "");
        assertEq(reputation.count(providerAgentId), 0);
    }

    function test_open_complete_writesSuccessFeedback() public {
        address anyEval = makeAddr("anyEval"); // not trusted, allowed in OPEN
        uint256 id = _submitted(openHook, anyEval, BUDGET);
        vm.prank(anyEval);
        core.complete(id, bytes32("ok"), "");
        assertEq(reputation.count(providerAgentId), 1);
        assertEq(reputation.get(providerAgentId, 0).client, address(openHook));
    }

    function test_open_reject_neverWritesNegative() public {
        address anyEval = makeAddr("anyEval");
        uint256 id = _submitted(openHook, anyEval, BUDGET);
        vm.expectEmit(true, false, false, true, address(openHook));
        emit CeloTrustHook.FeedbackSkipped(id, "untrusted-evaluator");
        vm.prank(anyEval);
        core.reject(id, bytes32("bad"), "");
        assertEq(reputation.count(providerAgentId), 0);
    }

    function test_openStateCancel_notScored() public {
        uint256 id = _create(strictHook, evaluator, providerAgentId);
        vm.expectEmit(true, false, false, true, address(strictHook));
        emit CeloTrustHook.FeedbackSkipped(id, "not-funded");
        vm.prank(client);
        core.reject(id, bytes32("changed mind"), "");
        assertEq(reputation.count(providerAgentId), 0);
    }

    function test_jobOutcome_emittedForScoredJob() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        vm.recordLogs();
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(strictHook) && logs[i].topics[0] == CeloTrustHook.JobOutcome.selector) {
                found = true;
                (uint8 status, bool scored, int128 value,,) = abi.decode(logs[i].data, (uint8, bool, int128, bytes32, uint256));
                assertEq(status, uint8(ERC8183.JobStatus.Completed));
                assertTrue(scored);
                assertEq(value, 100);
            }
        }
        assertTrue(found, "JobOutcome emitted");
    }

    // ───────────────────────── role independence ─────────────────────────

    function test_clientAsEvaluator_reverts() public {
        // Core does not stop client == evaluator (evidence E10). The hook must.
        vm.prank(client);
        uint256 id = core.createJob(provider, client, uint48(block.timestamp + 1 days), "x", address(strictHook), providerAgentId);
        vm.expectRevert(CeloTrustHook.RolesNotDistinct.selector);
        _budget(id, BUDGET);
    }

    function test_clientAsEvaluator_revertsInOpenModeToo() public {
        vm.prank(client);
        uint256 id = core.createJob(provider, client, uint48(block.timestamp + 1 days), "x", address(openHook), providerAgentId);
        vm.expectRevert(CeloTrustHook.RolesNotDistinct.selector);
        _budget(id, BUDGET);
    }

    function test_sameHuman_clientProvider_reverts() public {
        address client2 = makeAddr("client2");
        selfReg.verify(client2, 2); // same human as provider
        usdc.mint(client2, BUDGET);
        vm.prank(client2);
        usdc.approve(address(core), BUDGET);
        vm.prank(client2);
        uint256 id = core.createJob(provider, evaluator, uint48(block.timestamp + 1 days), "x", address(strictHook), providerAgentId);
        _budget(id, BUDGET);
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.SameHuman.selector, client2, provider));
        vm.prank(client2);
        core.fund(id, address(usdc), BUDGET, "");
    }

    function test_unverifiedClient_reverts() public {
        address anon = makeAddr("anon");
        usdc.mint(anon, BUDGET);
        vm.prank(anon);
        usdc.approve(address(core), BUDGET);
        vm.prank(anon);
        uint256 id = core.createJob(provider, evaluator, uint48(block.timestamp + 1 days), "x", address(strictHook), providerAgentId);
        _budget(id, BUDGET);
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.NotHumanVerified.selector, anon));
        vm.prank(anon);
        core.fund(id, address(usdc), BUDGET, "");
    }

    function test_staleProof_reverts() public {
        selfReg.setFresh(provider, false);
        uint256 id = _create(strictHook, evaluator, providerAgentId);
        _budget(id, BUDGET);
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.NotHumanVerified.selector, provider));
        _fund(id, BUDGET);
    }

    function test_sameHuman_evaluatorProvider_revertsAtVerdict() public {
        // Trusted EOA evaluator who turns out to be the provider's human.
        selfReg.verify(makeAddr("unused"), 9);
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        // Re-verify evaluator as human 2 (the provider's) to simulate a shared human.
        selfReg.verify(evaluator, 2);
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.SameHuman.selector, evaluator, provider));
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");
    }

    // ─────────── AgentFi-style exploits (exploit, then the fix) ───────────

    /// Exploit: client names an untrusted friend as evaluator, attaches a victim's agentId and forges
    /// hook-signed feedback. Fix: STRICT requires an allowlisted evaluator.
    function test_exploit_untrustedEvaluator_blockedInStrict() public {
        address friend = makeAddr("friend");
        selfReg.verify(friend, 77);
        uint256 id = _create(strictHook, friend, providerAgentId);
        _budget(id, BUDGET);
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.EvaluatorNotTrusted.selector, friend));
        _fund(id, BUDGET);
    }

    /// Exploit: provider attaches a burner (or someone else's) agentId to dodge negative feedback, or to
    /// pin feedback on a victim. Fix: agentId must be owned by, or have agentWallet ==, the provider.
    function test_exploit_foreignAgentId_blockedInStrict() public {
        uint256 victimAgent = identity.register(makeAddr("victim"));
        uint256 id = _create(strictHook, evaluator, victimAgent);
        _budget(id, BUDGET);
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.AgentNotProvider.selector, victimAgent, provider));
        _fund(id, BUDGET);
    }

    function test_exploit_foreignAgentId_openMode_settlesWithoutFeedback() public {
        uint256 victimAgent = identity.register(makeAddr("victim"));
        address anyEval = makeAddr("anyEval");
        uint256 id = _create(openHook, anyEval, victimAgent);
        _budget(id, BUDGET);
        _fund(id, BUDGET);
        _submit(id, keccak256("d"));
        vm.expectEmit(true, false, false, true, address(openHook));
        emit CeloTrustHook.FeedbackSkipped(id, "agent-not-provider");
        vm.prank(anyEval);
        core.complete(id, bytes32("ok"), "");
        assertEq(usdc.balanceOf(provider), BUDGET, "still settles");
        assertEq(reputation.count(victimAgent), 0, "victim untouched");
    }

    function test_agentWalletBinding_accepted() public {
        uint256 agent = identity.register(makeAddr("agentOwner"));
        identity.setWallet(agent, provider);
        uint256 id = _create(strictHook, evaluator, agent);
        _budget(id, BUDGET);
        _fund(id, BUDGET);
        assertEq(strictHook.jobAgent(id), agent);
    }

    function test_zeroAgentId_blockedInStrict() public {
        uint256 id = _create(strictHook, evaluator, 0);
        _budget(id, BUDGET);
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.AgentNotProvider.selector, 0, provider));
        _fund(id, BUDGET);
    }

    /// Exploit: provider makes the hook an operator of its agent NFT, so giveFeedback from the hook reverts
    /// ("Self-feedback not allowed") and negative feedback never lands. Fix part 1: fund reverts.
    function test_exploit_operatorDodge_blockedAtFund() public {
        vm.prank(provider);
        identity.setApprovalForAll(address(strictHook), true);
        uint256 id = _create(strictHook, evaluator, providerAgentId);
        _budget(id, BUDGET);
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.HookIsAgentOperator.selector, providerAgentId));
        _fund(id, BUDGET);
    }

    /// Fix part 2: if the provider approves the hook after funding, settlement still works and the
    /// JobOutcome event still records the scored failure, so off-chain reputation counts it.
    function test_exploit_operatorDodge_afterFund_outcomeStillRecorded() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        vm.prank(provider);
        identity.setApprovalForAll(address(strictHook), true);

        vm.expectEmit(true, true, false, false, address(strictHook));
        emit CeloTrustHook.FeedbackFailed(id, providerAgentId);
        vm.prank(evaluator);
        core.reject(id, bytes32("bad"), "");
        assertEq(usdc.balanceOf(client), 1_000_000_000, "refund still happened");
        assertEq(reputation.count(providerAgentId), 0);
    }

    function test_budgetTooSmall_settlesWithoutFeedback() public {
        uint256 id = _submitted(strictHook, evaluator, MIN_FEEDBACK - 1);
        vm.expectEmit(true, false, false, true, address(strictHook));
        emit CeloTrustHook.FeedbackSkipped(id, "budget-too-small");
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");
        assertEq(usdc.balanceOf(provider), MIN_FEEDBACK - 1);
        assertEq(reputation.count(providerAgentId), 0);
    }

    function test_claimsDisabled() public {
        uint256 id = _funded(strictHook, evaluator, BUDGET);
        vm.prank(provider);
        vm.expectRevert(CeloTrustHook.ClaimsDisabled.selector);
        core.submitClaim(id, BUDGET / 2, keccak256("half"), "");
    }

    // ───────────────────────── failure injection ─────────────────────────

    function test_revertingRegistry_settlementSucceeds() public {
        CeloTrustHook h = _hookWithRegistry(address(new RevertingReputation(identity)));
        uint256 id = _submitted(h, evaluator, BUDGET);
        vm.expectEmit(true, true, false, false, address(h));
        emit CeloTrustHook.FeedbackFailed(id, providerAgentId);
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");
        assertEq(usdc.balanceOf(provider), BUDGET);
        assertTrue(h.recorded(id));
    }

    function test_gasGriefingRegistry_settlementSucceeds() public {
        CeloTrustHook h = _hookWithRegistry(address(new GasGriefingReputation(identity)));
        uint256 id = _submitted(h, evaluator, BUDGET);
        vm.prank(evaluator);
        core.complete{gas: 2_000_000}(id, bytes32("ok"), "");
        assertEq(usdc.balanceOf(provider), BUDGET);
    }

    /// A caller cannot starve the capped registry call to silently skip feedback: the tx reverts instead.
    function test_insufficientGas_revertsWholeTx() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        vm.prank(evaluator);
        (bool ok,) = address(core).call{gas: 250_000}(abi.encodeCall(ERC8183.complete, (id, bytes32("ok"), bytes(""))));
        assertFalse(ok);
        assertEq(uint8(core.getJob(id).status), uint8(ERC8183.JobStatus.Submitted), "nothing settled");
        assertEq(usdc.balanceOf(provider), 0);
    }

    /// Sweep gas limits: every failing limit must fail as a whole-tx revert (nothing settled), and at least
    /// one limit must hit the hook's own InsufficientGasForFeedback guard (not just a core out-of-gas).
    function test_insufficientGas_guardFires() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        bool guardSeen;
        for (uint256 g = 300_000; g <= 800_000; g += 10_000) {
            uint256 snap = vm.snapshotState();
            vm.prank(evaluator);
            (bool ok, bytes memory ret) =
                address(core).call{gas: g}(abi.encodeCall(ERC8183.complete, (id, bytes32("ok"), bytes(""))));
            if (!ok && ret.length >= 4 && bytes4(ret) == CeloTrustHook.InsufficientGasForFeedback.selector) {
                guardSeen = true;
            }
            if (ok) {
                assertEq(reputation.count(providerAgentId), 1, "success always writes feedback");
            }
            vm.revertToState(snap);
        }
        assertTrue(guardSeen, "guard reached");
    }

    // ───────────────────────── expiry ─────────────────────────

    function test_recordExpiry_fromFunded_writesFailure() public {
        uint256 id = _funded(strictHook, evaluator, BUDGET);
        vm.warp(block.timestamp + 2 days);
        core.claimRefund(id);
        vm.prank(outsider);
        strictHook.recordExpiry(id);
        assertEq(reputation.count(providerAgentId), 1);
        assertEq(reputation.get(providerAgentId, 0).value, 0);
    }

    function test_recordExpiry_fromSubmitted_evaluatorTimeout_noPenalty() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        vm.warp(block.timestamp + 2 days);
        core.claimRefund(id);
        vm.expectEmit(true, false, false, true, address(strictHook));
        emit CeloTrustHook.FeedbackSkipped(id, "evaluator-timeout");
        strictHook.recordExpiry(id);
        assertEq(reputation.count(providerAgentId), 0);
    }

    // Expiry race on Submitted jobs (cf. AgentFi review F7). The unmodified core lets the evaluator settle a
    // Submitted job until someone calls claimRefund, which itself waits for expiredAt + 1h grace.
    // Whichever lands first decides; the hook must record exactly one consistent outcome.

    function test_expiryRace_withinGrace_refundBlocked_evaluatorCompletes() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        vm.warp(block.timestamp + 1 days + 30 minutes); // past expiredAt, inside the grace period
        vm.expectRevert(ERC8183.GracePeriodActive.selector);
        core.claimRefund(id);
        vm.prank(evaluator);
        core.complete(id, bytes32("late but valid"), "");
        assertEq(reputation.count(providerAgentId), 1);
        assertEq(reputation.get(providerAgentId, 0).value, 100);
        vm.expectRevert(CeloTrustHook.NotExpired.selector);
        strictHook.recordExpiry(id);
    }

    function test_expiryRace_afterGrace_completeFirst_refundReverts() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        vm.warp(block.timestamp + 2 days);
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");
        vm.expectRevert(ERC8183.WrongStatus.selector);
        core.claimRefund(id);
        assertEq(reputation.count(providerAgentId), 1);
    }

    function test_expiryRace_afterGrace_refundFirst_completeReverts_noPenalty() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        vm.warp(block.timestamp + 2 days);
        core.claimRefund(id);
        vm.prank(evaluator);
        vm.expectRevert(ERC8183.WrongStatus.selector);
        core.complete(id, bytes32("too late"), "");
        vm.expectEmit(true, false, false, true, address(strictHook));
        emit CeloTrustHook.FeedbackSkipped(id, "evaluator-timeout");
        strictHook.recordExpiry(id);
        assertEq(reputation.count(providerAgentId), 0);
    }

    function test_recordExpiry_unfunded_skipped() public {
        uint256 id = _create(strictHook, evaluator, providerAgentId);
        vm.warp(block.timestamp + 2 days);
        core.claimRefund(id);
        vm.expectEmit(true, false, false, true, address(strictHook));
        emit CeloTrustHook.FeedbackSkipped(id, "not-funded");
        strictHook.recordExpiry(id);
    }

    function test_recordExpiry_twice_reverts() public {
        uint256 id = _funded(strictHook, evaluator, BUDGET);
        vm.warp(block.timestamp + 2 days);
        core.claimRefund(id);
        strictHook.recordExpiry(id);
        vm.expectRevert(CeloTrustHook.AlreadyRecorded.selector);
        strictHook.recordExpiry(id);
    }

    function test_recordExpiry_notExpired_reverts() public {
        uint256 id = _funded(strictHook, evaluator, BUDGET);
        vm.expectRevert(CeloTrustHook.NotExpired.selector);
        strictHook.recordExpiry(id);
    }

    function test_recordExpiry_otherHooksJob_reverts() public {
        uint256 id = _funded(openHook, makeAddr("e"), BUDGET);
        vm.expectRevert(CeloTrustHook.NotThisHook.selector);
        strictHook.recordExpiry(id);
    }

    function test_hookNeverHoldsFunds() public {
        uint256 id = _submitted(strictHook, evaluator, BUDGET);
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");
        assertEq(usdc.balanceOf(address(strictHook)), 0);
    }

    // ───────────────────────── helpers ─────────────────────────

    function _hookWithRegistry(address rep) internal returns (CeloTrustHook h) {
        h = _deployHook(CeloTrustHook.Mode.STRICT, rep, address(selfReg));
        vm.prank(admin);
        core.setHookWhitelist(address(h), true);
    }

    function _expectedHashAfter(CeloTrustHook hook, uint256 id, bytes32 d, ERC8183.JobStatus s)
        internal
        view
        returns (bytes32)
    {
        ERC8183.Job memory j = core.getJob(id);
        return hook.computeFeedbackHash(id, j.client, j.provider, j.evaluator, j.paymentToken, j.budget, d, uint8(s), block.timestamp);
    }
}
