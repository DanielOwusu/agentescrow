// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC8183} from "erc8183/ERC8183.sol";
import {MockUSDC} from "erc8183/mocks/MockUSDC.sol";
import {Base} from "../Base.t.sol";
import {CeloTrustHook} from "../../src/CeloTrustHook.sol";
import {MockReputation, MockSelf} from "../mocks/MockRegistries.sol";

/// @dev Drives random job lifecycles through the real core + STRICT hook.
contract Handler is Test {
    ERC8183 public core;
    CeloTrustHook public hook;
    MockUSDC public usdc;
    MockReputation public rep;
    address public client;
    address public provider;
    address public evaluator;
    uint256 public agentId;

    uint256[] public jobIds;
    mapping(uint256 => bool) public everRecorded;
    uint256 public recordedRegressions;
    uint256 public successfulSettlements;

    constructor(ERC8183 c, CeloTrustHook h, MockUSDC u, MockReputation r) {
        core = c;
        hook = h;
        usdc = u;
        rep = r;
    }

    function init(address cl, address pr, address ev, uint256 a) external {
        client = cl;
        provider = pr;
        evaluator = ev;
        agentId = a;
    }

    function create(uint256 budgetSeed, uint256 expirySeed) external {
        uint256 budget = bound(budgetSeed, 0, 50_000_000);
        uint48 exp = uint48(block.timestamp + bound(expirySeed, 6 minutes, 7 days));
        vm.prank(client);
        uint256 id = core.createJob(provider, evaluator, exp, "inv", address(hook), agentId);
        vm.prank(provider);
        core.setBudget(id, address(usdc), budget, "");
        jobIds.push(id);
    }

    function fund(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        ERC8183.Job memory j = core.getJob(id);
        vm.prank(client);
        try core.fund(id, j.paymentToken, j.budget, "") {} catch {}
    }

    function submit(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        vm.prank(provider);
        try core.submit(id, keccak256(abi.encode(id)), "") {} catch {}
    }

    function complete(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        vm.prank(evaluator);
        try core.complete(id, bytes32("ok"), "") {
            successfulSettlements++;
        } catch {}
    }

    function reject(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        vm.prank(evaluator);
        try core.reject(id, bytes32("no"), "") {
            successfulSettlements++;
        } catch {}
    }

    function expire(uint256 seed, uint256 warpSeed) external {
        vm.warp(block.timestamp + bound(warpSeed, 0, 3 hours));
        uint256 id = _pick(seed);
        if (id == 0) return;
        try core.claimRefund(id) {} catch {}
        try hook.recordExpiry(id) {} catch {}
    }

    function checkRecorded() external {
        for (uint256 i; i < jobIds.length; i++) {
            bool now_ = hook.recorded(jobIds[i]);
            if (everRecorded[jobIds[i]] && !now_) recordedRegressions++;
            if (now_) everRecorded[jobIds[i]] = true;
        }
    }

    function jobCount() external view returns (uint256) {
        return jobIds.length;
    }

    function _pick(uint256 seed) internal view returns (uint256) {
        if (jobIds.length == 0) return 0;
        return jobIds[seed % jobIds.length];
    }
}

contract HookInvariantsTest is Base {
    Handler handler;

    function setUp() public override {
        super.setUp();
        handler = new Handler(core, strictHook, usdc, reputation);
        handler.init(client, provider, evaluator, providerAgentId);
        bytes4[] memory sel = new bytes4[](6);
        sel[0] = Handler.create.selector;
        sel[1] = Handler.fund.selector;
        sel[2] = Handler.submit.selector;
        sel[3] = Handler.complete.selector;
        sel[4] = Handler.reject.selector;
        sel[5] = Handler.expire.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: sel}));
        vm.prank(client);
        usdc.approve(address(core), type(uint256).max);
        targetContract(address(handler));
    }

    /// Non-vacuity check: the handler can drive a job all the way to settlement (the campaign swallows
    /// reverts, so this proves the invariants observe real settlements). Sample run: 4 settled / 21 jobs.
    function test_handlerCanSettle() public {
        handler.create(5_000_000, 1 days);
        handler.fund(0);
        handler.submit(0);
        handler.complete(0);
        assertEq(handler.successfulSettlements(), 1);
        assertTrue(strictHook.recorded(handler.jobIds(0)));
    }

    /// The hook never holds funds.
    function invariant_hookHoldsNoFunds() public view {
        assertEq(usdc.balanceOf(address(strictHook)), 0);
    }

    /// At most one feedback record per job.
    function invariant_atMostOneFeedbackPerJob() public view {
        assertLe(reputation.count(providerAgentId), handler.jobCount());
    }

    /// recorded[jobId] is monotonic (never goes back to false).
    function invariant_recordedMonotonic() public {
        handler.checkRecorded();
        assertEq(handler.recordedRegressions(), 0);
    }

    /// Core escrow balance equals the sum of budgets of jobs still holding funds.
    function invariant_coreBalanceMatchesOpenEscrow() public view {
        uint256 sum;
        for (uint256 i; i < handler.jobCount(); i++) {
            ERC8183.Job memory j = core.getJob(handler.jobIds(i));
            if (j.status == ERC8183.JobStatus.Funded || j.status == ERC8183.JobStatus.Submitted) {
                sum += j.budget - j.settledAmount;
            }
        }
        assertEq(usdc.balanceOf(address(core)), sum);
    }

    /// Every terminal job that the hook processed via complete/reject is recorded (afterAction ran, never
    /// reverted settlement). Completed/Rejected jobs must all be recorded.
    function invariant_terminalJobsRecorded() public view {
        for (uint256 i; i < handler.jobCount(); i++) {
            uint256 id = handler.jobIds(i);
            ERC8183.JobStatus s = core.getJob(id).status;
            if (s == ERC8183.JobStatus.Completed || s == ERC8183.JobStatus.Rejected) {
                assertTrue(strictHook.recorded(id));
            }
        }
    }
}
