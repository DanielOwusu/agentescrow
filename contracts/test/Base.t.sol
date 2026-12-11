// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ERC8183} from "erc8183/ERC8183.sol";
import {MockUSDC} from "erc8183/mocks/MockUSDC.sol";
import {CeloTrustHook} from "../src/CeloTrustHook.sol";
import {SignedVerdictEvaluator} from "../src/SignedVerdictEvaluator.sol";
import {MockIdentity, MockReputation, MockSelf} from "./mocks/MockRegistries.sol";

/// @dev Shared fixture: unmodified ERC-8183 core behind a UUPS proxy, mock registries, both hook modes.
abstract contract Base is Test {
    ERC8183 core;
    MockUSDC usdc;
    MockIdentity identity;
    MockReputation reputation;
    MockSelf selfReg;
    CeloTrustHook strictHook;
    CeloTrustHook openHook;
    SignedVerdictEvaluator verdicts;

    address admin = makeAddr("admin");
    address treasury = makeAddr("treasury");
    address client = makeAddr("client");
    address provider = makeAddr("provider");
    address evaluator = makeAddr("evaluator"); // trusted EOA evaluator for STRICT unit tests
    address outsider = makeAddr("outsider");
    address validator;
    uint256 validatorPk;

    uint256 providerAgentId;
    uint256 constant BUDGET = 5_000_000; // 5 USDC
    uint256 constant MIN_FEEDBACK = 100_000; // 0.10 USDC
    string constant BASE_URI = "https://receipts.example";

    function setUp() public virtual {
        (validator, validatorPk) = makeAddrAndKey("validator");

        ERC8183 impl = new ERC8183();
        core = ERC8183(address(new ERC1967Proxy(address(impl), abi.encodeCall(ERC8183.initialize, (treasury, admin)))));
        usdc = new MockUSDC();
        identity = new MockIdentity();
        reputation = new MockReputation(identity);
        selfReg = new MockSelf();

        verdicts = new SignedVerdictEvaluator(address(core), admin, _arr(validator));

        strictHook = _deployHook(CeloTrustHook.Mode.STRICT, address(reputation), address(selfReg));
        openHook = _deployHook(CeloTrustHook.Mode.OPEN, address(reputation), address(0));

        vm.startPrank(admin);
        core.setPaymentTokenAllowed(address(usdc), true);
        core.setHookWhitelist(address(strictHook), true);
        core.setHookWhitelist(address(openHook), true);
        vm.stopPrank();

        providerAgentId = identity.register(provider);

        // Distinct humans 1..4
        selfReg.verify(client, 1);
        selfReg.verify(provider, 2);
        selfReg.verify(evaluator, 3);
        selfReg.verify(validator, 4);

        usdc.mint(client, 1_000_000_000);
        vm.prank(client);
        usdc.approve(address(core), type(uint256).max);
    }

    function _deployHook(CeloTrustHook.Mode m, address rep, address self_) internal returns (CeloTrustHook) {
        address[] memory trusted = new address[](2);
        trusted[0] = evaluator;
        trusted[1] = address(verdicts);
        return new CeloTrustHook(
            CeloTrustHook.Config({
                core: address(core),
                identityRegistry: address(identity),
                reputationRegistry: rep,
                selfRegistry: self_,
                mode: m,
                minFeedbackBudget: MIN_FEEDBACK,
                trustedEvaluators: trusted,
                receiptsBaseURI: BASE_URI
            })
        );
    }

    function _arr(address a) internal pure returns (address[] memory r) {
        r = new address[](1);
        r[0] = a;
    }

    // ─── lifecycle helpers ───

    function _create(CeloTrustHook hook, address eval_, uint256 agentId) internal returns (uint256 jobId) {
        vm.prank(client);
        jobId = core.createJob(provider, eval_, uint48(block.timestamp + 1 days), "fx-rates snapshot", address(hook), agentId);
    }

    function _budget(uint256 jobId, uint256 amount) internal {
        vm.prank(provider);
        core.setBudget(jobId, address(usdc), amount, "");
    }

    function _fund(uint256 jobId, uint256 amount) internal {
        vm.prank(client);
        core.fund(jobId, address(usdc), amount, "");
    }

    function _submit(uint256 jobId, bytes32 deliverable) internal {
        vm.prank(provider);
        core.submit(jobId, deliverable, "");
    }

    function _funded(CeloTrustHook hook, address eval_, uint256 amount) internal returns (uint256 jobId) {
        jobId = _create(hook, eval_, providerAgentId);
        _budget(jobId, amount);
        _fund(jobId, amount);
    }

    function _submitted(CeloTrustHook hook, address eval_, uint256 amount) internal returns (uint256 jobId) {
        jobId = _funded(hook, eval_, amount);
        _submit(jobId, keccak256("deliverable"));
    }

    function _signVerdict(uint256 pk, uint256 jobId, bool approve, bytes32 reason, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        bytes32 digest = verdicts.verdictDigest(jobId, approve, reason, verdicts.nonces(jobId), deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _expectedHash(CeloTrustHook hook, uint256 jobId, bytes32 deliverable) internal view returns (bytes32) {
        ERC8183.Job memory j = core.getJob(jobId);
        return hook.computeFeedbackHash(
            jobId, j.client, j.provider, j.evaluator, j.paymentToken, j.budget, deliverable, uint8(j.status), block.timestamp
        );
    }
}
