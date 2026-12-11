// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC8183} from "erc8183/ERC8183.sol";
import {CeloTrustHook} from "../../src/CeloTrustHook.sol";
import {IERC8004Reputation} from "../../src/interfaces/IERC8004.sol";
import {ISelfAgentRegistry} from "../../src/interfaces/ISelfAgentRegistry.sol";

interface IIdentityRegister {
    function register(string calldata agentURI) external returns (uint256);
    function ownerOf(uint256) external view returns (address);
    function setApprovalForAll(address, bool) external;
}

/// @notice Runs against a Celo mainnet fork with the REAL ERC-8004 registries and REAL USDC.
///         Self checks use OPEN mode here (we cannot mint passports on a fork); real Self reads are
///         exercised separately. Run: forge test --match-path "test/fork/*" --fork-url $CELO_RPC_URL
contract CeloMainnetForkTest is Test {
    address constant IDENTITY = 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432;
    address constant REPUTATION = 0x8004BAa17C55a88189AE136b182e5fdA19dE9b63;
    address constant SELF = 0xaC3DF9ABf80d0F5c020C06B04Cced27763355944;
    address constant USDC = 0xcebA9300f2b948710d2653dD7B07f33A8B32118C;

    ERC8183 core;
    CeloTrustHook hook;
    address admin = makeAddr("admin");
    address client = makeAddr("client");
    address provider = makeAddr("provider");
    address evaluator = makeAddr("evaluator");
    uint256 agentId;

    function setUp() public {
        if (block.chainid != 42220) {
            vm.skip(true);
            return;
        }
        ERC8183 impl = new ERC8183();
        core = ERC8183(address(new ERC1967Proxy(address(impl), abi.encodeCall(ERC8183.initialize, (admin, admin)))));
        address[] memory trusted = new address[](1);
        trusted[0] = evaluator;
        hook = new CeloTrustHook(
            CeloTrustHook.Config(
                address(core), IDENTITY, REPUTATION, address(0), CeloTrustHook.Mode.OPEN, 10_000, trusted, "https://r.example"
            )
        );
        vm.startPrank(admin);
        core.setPaymentTokenAllowed(USDC, true);
        core.setHookWhitelist(address(hook), true);
        vm.stopPrank();

        vm.prank(provider);
        agentId = IIdentityRegister(IDENTITY).register("ipfs://agentescrow-fork-test");
        deal(USDC, client, 10_000_000);
        vm.prank(client);
        IERC20(USDC).approve(address(core), type(uint256).max);
    }

    function _job(uint256 budget) internal returns (uint256 id) {
        vm.prank(client);
        id = core.createJob(provider, evaluator, uint48(block.timestamp + 1 days), "fork", address(hook), agentId);
        vm.prank(provider);
        core.setBudget(id, USDC, budget, "");
        vm.prank(client);
        core.fund(id, USDC, budget, "");
        vm.prank(provider);
        core.submit(id, keccak256("fork-deliverable"), "");
    }

    function test_fork_realRegistry_acceptsHookFeedback() public {
        assertEq(IIdentityRegister(IDENTITY).ownerOf(agentId), provider);
        uint256 id = _job(1_000_000);
        uint256 g0 = gasleft();
        vm.prank(evaluator);
        core.complete(id, bytes32("ok"), "");
        console.log("complete() gas incl. hook + real giveFeedback:", g0 - gasleft());

        address[] memory clients = new address[](1);
        clients[0] = address(hook);
        (uint64 count, int128 value, uint8 dec) =
            IERC8004Reputation(REPUTATION).getSummary(agentId, clients, "successRate", "erc8183-escrow");
        assertEq(count, 1, "one escrow-backed feedback");
        assertEq(value, 100);
        assertEq(dec, 0);
        assertEq(IERC8004Reputation(REPUTATION).getLastIndex(agentId, address(hook)), 1);
        assertEq(IERC20(USDC).balanceOf(provider), 1_000_000, "real USDC settled");
    }

    function test_fork_realRegistry_emptyClientListReverts() public {
        vm.expectRevert(bytes("clientAddresses required"));
        IERC8004Reputation(REPUTATION).getSummary(agentId, new address[](0), "", "");
    }

    function test_fork_operatorDodge_realRegistry_guarded() public {
        vm.prank(provider);
        IIdentityRegister(IDENTITY).setApprovalForAll(address(hook), true);
        vm.prank(client);
        uint256 id = core.createJob(provider, evaluator, uint48(block.timestamp + 1 days), "x", address(hook), agentId);
        vm.prank(provider);
        core.setBudget(id, USDC, 1_000_000, "");
        vm.expectRevert(abi.encodeWithSelector(CeloTrustHook.HookIsAgentOperator.selector, agentId));
        vm.prank(client);
        core.fund(id, USDC, 1_000_000, "");
    }

    function test_fork_selfRegistry_readsAsDocumented() public view {
        ISelfAgentRegistry s = ISelfAgentRegistry(SELF);
        assertEq(s.getAgentId(bytes32(uint256(uint160(address(0xBEEF))))), 0, "unknown address -> 0");
        // Agent 1 exists with a human proof on mainnet (read 2026-12-11): sameHuman with itself is true.
        assertTrue(s.sameHuman(1, 1));
        assertFalse(s.sameHuman(1, 0));
    }
}
