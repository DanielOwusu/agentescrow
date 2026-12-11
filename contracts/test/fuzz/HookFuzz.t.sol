// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC8183} from "erc8183/ERC8183.sol";
import {Base} from "../Base.t.sol";
import {CeloTrustHook} from "../../src/CeloTrustHook.sol";

contract HookFuzzTest is Base {
    /// Any budget settles; feedback is written iff budget >= minFeedbackBudget.
    function testFuzz_budget_feedbackThreshold(uint256 budget) public {
        budget = bound(budget, 0, 500_000_000);
        uint256 id = _submitted(strictHook, evaluator, budget);
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");
        assertEq(usdc.balanceOf(provider), budget);
        assertEq(reputation.count(providerAgentId), budget >= MIN_FEEDBACK ? 1 : 0);
    }

    /// Any expiry: fund-then-expire always refunds and records a failure exactly once.
    function testFuzz_expiry_recordOnce(uint256 expirySeed, uint256 warpSeed) public {
        uint48 exp = uint48(block.timestamp + bound(expirySeed, 6 minutes, 30 days));
        vm.prank(client);
        uint256 id = core.createJob(provider, evaluator, exp, "x", address(strictHook), providerAgentId);
        _budget(id, BUDGET);
        _fund(id, BUDGET);
        vm.warp(uint256(exp) + bound(warpSeed, 0, 30 days));
        core.claimRefund(id);
        strictHook.recordExpiry(id);
        assertEq(reputation.count(providerAgentId), 1);
        vm.expectRevert(CeloTrustHook.AlreadyRecorded.selector);
        strictHook.recordExpiry(id);
    }

    /// Role combinations drawn from a small pool: fund succeeds only for pairwise-distinct, distinct-human,
    /// trusted-evaluator configurations.
    function testFuzz_roleCombinations(uint8 c, uint8 p, uint8 e) public {
        address[4] memory pool = [client, provider, evaluator, validator];
        address cl = pool[c % 4];
        address pr = pool[p % 4];
        address ev = pool[e % 4];
        uint256 agent = identity.register(pr);
        usdc.mint(cl, BUDGET);
        vm.prank(cl);
        usdc.approve(address(core), type(uint256).max);

        vm.prank(cl);
        try core.createJob(pr, ev, uint48(block.timestamp + 1 days), "x", address(strictHook), agent) returns (uint256 id) {
            bool distinct = cl != pr && cl != ev && pr != ev;
            bool trusted = strictHook.isTrustedEvaluator(ev);
            vm.prank(pr);
            try core.setBudget(id, address(usdc), BUDGET, "") {
                vm.prank(cl);
                try core.fund(id, address(usdc), BUDGET, "") {
                    assertTrue(distinct && trusted, "fund passed only for valid roles");
                } catch {
                    assertFalse(distinct && trusted, "valid roles must fund");
                }
            } catch {
                assertFalse(distinct, "setBudget only blocks non-distinct roles");
            }
        } catch {
            assertTrue(cl == pr || pr == ev, "core blocks client==provider / provider==evaluator");
        }
    }
}
