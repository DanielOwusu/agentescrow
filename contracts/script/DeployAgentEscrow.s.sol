// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ERC8183} from "erc8183/ERC8183.sol";
import {MockUSDC} from "erc8183/mocks/MockUSDC.sol";
import {CeloTrustHook} from "../src/CeloTrustHook.sol";
import {SignedVerdictEvaluator} from "../src/SignedVerdictEvaluator.sol";

/**
 * @notice Deploys: unmodified ERC-8183 core (UUPS proxy), SignedVerdictEvaluator, CeloTrustHook (STRICT)
 *         and CeloTrustHook (OPEN). Writes deployments/<chainId>.json.
 *
 * Env:
 *   ADMIN              core admin + validator admin. Mainnet: the Safe. Testnet: may equal the deployer.
 *   TREASURY           platform treasury (fees are 0; required non-zero by the core). Defaults to ADMIN.
 *   VALIDATORS         comma-separated initial validator addresses.
 *   MIN_FEEDBACK       minFeedbackBudget in token base units (default 100000 = 0.10 USDC).
 *   RECEIPTS_BASE_URL  e.g. https://agentescrow.example
 *   DEPLOY_MOCK_TOKEN  "true" on testnets with no vetted stablecoin: deploys a test token (testnet only).
 *
 * If the broadcaster is ADMIN (testnet), admin setup runs here. Otherwise (mainnet + Safe) the script does
 * NOT touch admin functions; it prints the Safe calls to make (see script/safe/).
 */
contract DeployAgentEscrow is Script {
    struct Registries {
        address identity;
        address reputation;
        address self_;
        address[] tokens;
    }

    function registries() internal returns (Registries memory r) {
        if (block.chainid == 42220) {
            r.identity = 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432;
            r.reputation = 0x8004BAa17C55a88189AE136b182e5fdA19dE9b63;
            r.self_ = 0xaC3DF9ABf80d0F5c020C06B04Cced27763355944;
            r.tokens = new address[](2);
            r.tokens[0] = 0xcebA9300f2b948710d2653dD7B07f33A8B32118C; // USDC
            r.tokens[1] = 0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e; // USDT
        } else if (block.chainid == 11142220) {
            r.identity = 0x8004A818BFB912233c491871b3d84c89A494BD9e;
            r.reputation = 0x8004B663056A597Dffe9eCcC1965A193B7388713;
            r.self_ = 0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379;
            r.tokens = new address[](0);
        } else {
            revert("unsupported chain");
        }
    }

    struct Deployed {
        address deployer;
        address admin;
        address impl;
        address core;
        address evaluator;
        address strictHook;
        address openHook;
        address[] tokens;
        bool adminSetupDone;
    }

    function run() external {
        Registries memory reg = registries();
        Deployed memory d;
        d.admin = vm.envAddress("ADMIN");
        bool mockToken = vm.envOr("DEPLOY_MOCK_TOKEN", false);
        require(!(mockToken && block.chainid == 42220), "no mock token on mainnet");

        vm.startBroadcast();
        (, d.deployer,) = vm.readCallers();
        _deployCore(d);
        _deployHooks(d, reg);
        d.tokens = reg.tokens;
        if (mockToken) {
            d.tokens = new address[](1);
            d.tokens[0] = address(new MockUSDC());
        }
        d.adminSetupDone = d.deployer == d.admin;
        if (d.adminSetupDone) {
            ERC8183 core = ERC8183(d.core);
            core.setHookWhitelist(d.strictHook, true);
            core.setHookWhitelist(d.openHook, true);
            for (uint256 i; i < d.tokens.length; i++) {
                core.setPaymentTokenAllowed(d.tokens[i], true);
            }
        }
        vm.stopBroadcast();
        _write(d);
        _log(d);
    }

    function _deployCore(Deployed memory d) internal {
        address treasury = vm.envOr("TREASURY", d.admin);
        address[] memory validators = vm.envOr("VALIDATORS", ",", new address[](0));
        ERC8183 impl = new ERC8183();
        d.impl = address(impl);
        d.core = address(new ERC1967Proxy(address(impl), abi.encodeCall(ERC8183.initialize, (treasury, d.admin))));
        d.evaluator = address(new SignedVerdictEvaluator(d.core, d.admin, validators));
    }

    function _deployHooks(Deployed memory d, Registries memory reg) internal {
        uint256 minFeedback = vm.envOr("MIN_FEEDBACK", uint256(100_000));
        string memory baseURI = vm.envOr("RECEIPTS_BASE_URL", string("http://localhost:8787"));
        address[] memory trusted = new address[](1);
        trusted[0] = d.evaluator;
        d.strictHook = address(
            new CeloTrustHook(
                CeloTrustHook.Config(
                    d.core, reg.identity, reg.reputation, reg.self_, CeloTrustHook.Mode.STRICT, minFeedback, trusted, baseURI
                )
            )
        );
        d.openHook = address(
            new CeloTrustHook(
                CeloTrustHook.Config(
                    d.core, reg.identity, reg.reputation, address(0), CeloTrustHook.Mode.OPEN, minFeedback, trusted, baseURI
                )
            )
        );
    }

    function _write(Deployed memory d) internal {
        string memory k = "deploy";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "deployedAtBlock", block.number);
        vm.serializeAddress(k, "deployer", d.deployer);
        vm.serializeAddress(k, "admin", d.admin);
        vm.serializeAddress(k, "coreImplementation", d.impl);
        vm.serializeAddress(k, "core", d.core);
        vm.serializeAddress(k, "evaluator", d.evaluator);
        vm.serializeAddress(k, "strictHook", d.strictHook);
        vm.serializeAddress(k, "openHook", d.openHook);
        vm.serializeAddress(k, "tokens", d.tokens);
        vm.serializeBool(k, "adminSetupDone", d.adminSetupDone);
        string memory json = vm.serializeString(k, "erc8183Pin", "142e669c1fd318486a4628395b629f033654dd06");
        vm.writeJson(json, string.concat("./deployments/", vm.toString(block.chainid), ".json"));
    }

    function _log(Deployed memory d) internal pure {
        console.log("core (proxy)     ", d.core);
        console.log("evaluator        ", d.evaluator);
        console.log("strictHook       ", d.strictHook);
        console.log("openHook         ", d.openHook);
        if (!d.adminSetupDone) {
            console.log("ADMIN is not the deployer: submit via the Safe (script/safe/ batch):");
            console.log("  core.setHookWhitelist(strictHook, true) / (openHook, true)");
            for (uint256 i; i < d.tokens.length; i++) {
                console.log("  core.setPaymentTokenAllowed(token, true)", d.tokens[i]);
            }
        }
    }
}
