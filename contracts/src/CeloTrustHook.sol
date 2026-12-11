// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {ERC8183} from "erc8183/ERC8183.sol";
import {IERC8183Hook} from "erc8183/IERC8183Hook.sol";
import {IERC8004Identity, IERC8004Reputation} from "./interfaces/IERC8004.sol";
import {ISelfAgentRegistry} from "./interfaces/ISelfAgentRegistry.sol";

/**
 * @title CeloTrustHook
 * @notice ERC-8183 hook that (1) enforces that client, provider and evaluator are independent parties and,
 *         in STRICT mode, distinct Self-verified humans, and (2) writes ERC-8004 reputation only after a
 *         real escrowed job settles. The hook is the feedback `clientAddress`, so consumers filter
 *         `getSummary(agentId, [hook], "successRate", "erc8183-escrow")` to read escrow-backed reputation only.
 *
 * @dev Design rules (see docs/decisions.md):
 *      - No owner, no upgradeability, holds no funds. All config is set once in the constructor.
 *      - beforeAction gates (may revert). afterAction never reverts because of the registry: every registry
 *        call is try/catch with a gas cap. A caller that supplies too little gas for the capped call gets a
 *        revert of the whole tx (nothing settles), so gas cannot be used to silently skip feedback.
 *      - The hook emits its own JobOutcome event for every terminal job before touching the registry, so
 *        reputation can be recomputed even if a registry write fails (D-006).
 *      - Milestone claim functions are disabled for jobs using this hook (D-005).
 */
contract CeloTrustHook is IERC8183Hook {
    using Strings for uint256;
    using Strings for address;

    // ──────────────────── Types ────────────────────

    enum Mode {
        OPEN,
        STRICT
    }

    enum Phase {
        None,
        Funded,
        Submitted
    }

    struct Config {
        address core;
        address identityRegistry;
        address reputationRegistry;
        address selfRegistry; // address(0) disables human checks (OPEN mode only)
        Mode mode;
        uint256 minFeedbackBudget; // in payment-token base units (USDC/USDT: 6 decimals)
        address[] trustedEvaluators; // required for STRICT jobs; immutable after deployment
        string receiptsBaseURI; // e.g. https://host (no trailing slash)
    }

    struct JobRecord {
        uint256 agentId; // ERC-8004 agent bound at fund; 0 = unbound (no feedback)
        bytes32 deliverable; // set on submit
        Phase phase;
        bool recorded; // terminal outcome processed
    }

    // ──────────────────── Constants ────────────────────

    string public constant TAG1 = "successRate";
    string public constant TAG2 = "erc8183-escrow";
    int128 public constant VALUE_SUCCESS = 100;
    int128 public constant VALUE_FAILURE = 0;
    /// @notice Gas forwarded to the reputation registry for one feedback write.
    uint256 public constant FEEDBACK_GAS = 400_000;
    /// @notice Gas kept back for bookkeeping after the capped call.
    uint256 public constant GAS_RESERVE = 40_000;

    // ──────────────────── Immutable config ────────────────────

    ERC8183 public immutable core;
    IERC8004Identity public immutable identityRegistry;
    IERC8004Reputation public immutable reputationRegistry;
    ISelfAgentRegistry public immutable selfRegistry;
    Mode public immutable mode;
    uint256 public immutable minFeedbackBudget;
    string public receiptsBaseURI; // set once in constructor, no setter

    mapping(address => bool) public isTrustedEvaluator;
    address[] internal _trustedEvaluators;

    // ──────────────────── State ────────────────────

    mapping(uint256 => JobRecord) public records;

    // ──────────────────── Events ────────────────────

    event JobBound(
        uint256 indexed jobId, uint256 indexed agentId, address client, address provider, address evaluator
    );
    /// @notice Emitted once per terminal job. `scored` = the outcome counts toward reputation.
    event JobOutcome(
        uint256 indexed jobId,
        uint256 indexed agentId,
        uint8 terminalStatus,
        bool scored,
        int128 value,
        bytes32 feedbackHash,
        uint256 settledAt
    );
    event FeedbackWritten(uint256 indexed jobId, uint256 indexed agentId, int128 value, bytes32 feedbackHash);
    event FeedbackSkipped(uint256 indexed jobId, string reason);
    event FeedbackFailed(uint256 indexed jobId, uint256 indexed agentId);

    // ──────────────────── Errors ────────────────────

    error NotCore();
    error RolesNotDistinct();
    error AgentNotProvider(uint256 agentId, address provider);
    error HookIsAgentOperator(uint256 agentId);
    error EvaluatorNotTrusted(address evaluator);
    error NotHumanVerified(address account);
    error SameHuman(address a, address b);
    error ClaimsDisabled();
    error InsufficientGasForFeedback();
    error NotThisHook();
    error NotExpired();
    error AlreadyRecorded();
    error SelfRegistryRequired();
    error ZeroAddress();

    // ──────────────────── Constructor ────────────────────

    constructor(Config memory cfg) {
        if (cfg.core == address(0) || cfg.identityRegistry == address(0) || cfg.reputationRegistry == address(0)) {
            revert ZeroAddress();
        }
        if (cfg.mode == Mode.STRICT && cfg.selfRegistry == address(0)) revert SelfRegistryRequired();
        core = ERC8183(cfg.core);
        identityRegistry = IERC8004Identity(cfg.identityRegistry);
        reputationRegistry = IERC8004Reputation(cfg.reputationRegistry);
        selfRegistry = ISelfAgentRegistry(cfg.selfRegistry);
        mode = cfg.mode;
        minFeedbackBudget = cfg.minFeedbackBudget;
        receiptsBaseURI = cfg.receiptsBaseURI;
        for (uint256 i; i < cfg.trustedEvaluators.length; i++) {
            address e = cfg.trustedEvaluators[i];
            if (e == address(0)) revert ZeroAddress();
            if (!isTrustedEvaluator[e]) {
                isTrustedEvaluator[e] = true;
                _trustedEvaluators.push(e);
            }
        }
    }

    // ──────────────────── ERC-165 ────────────────────

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC8183Hook).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    // ──────────────────── Hook entrypoints ────────────────────

    modifier onlyCore() {
        if (msg.sender != address(core)) revert NotCore();
        _;
    }

    /// @inheritdoc IERC8183Hook
    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external onlyCore {
        if (selector == ERC8183.fund.selector) {
            _beforeFund(jobId);
        } else if (selector == ERC8183.setBudget.selector) {
            _checkDistinct(core.getJob(jobId));
        } else if (selector == ERC8183.complete.selector || selector == ERC8183.reject.selector) {
            _beforeVerdict(jobId, data);
        } else if (
            selector == ERC8183.submitClaim.selector || selector == ERC8183.settleClaim.selector
                || selector == ERC8183.approveClaim.selector || selector == ERC8183.rejectClaim.selector
        ) {
            revert ClaimsDisabled();
        }
    }

    /// @inheritdoc IERC8183Hook
    function afterAction(uint256 jobId, bytes4 selector, bytes calldata data) external onlyCore {
        JobRecord storage r = records[jobId];
        if (selector == ERC8183.submit.selector) {
            (, bytes32 deliverable,) = abi.decode(data, (address, bytes32, bytes));
            r.deliverable = deliverable;
            if (r.phase == Phase.Funded) r.phase = Phase.Submitted;
        } else if (selector == ERC8183.complete.selector) {
            _settle(jobId, r, true);
        } else if (selector == ERC8183.reject.selector) {
            _settle(jobId, r, false);
        }
    }

    // ──────────────────── Permissionless expiry recording ────────────────────

    /// @notice Records the outcome of an expired job. `claimRefund` is not hookable in ERC-8183, so anyone
    ///         calls this after the refund. Expiry while Funded = provider failed to deliver (value 0).
    ///         Expiry while Submitted = evaluator failed to rule; the provider is not penalised (D-008).
    function recordExpiry(uint256 jobId) external {
        ERC8183.Job memory job = core.getJob(jobId);
        if (job.hook != address(this)) revert NotThisHook();
        if (job.status != ERC8183.JobStatus.Expired) revert NotExpired();
        JobRecord storage r = records[jobId];
        if (r.recorded) revert AlreadyRecorded();
        r.recorded = true;

        if (r.phase == Phase.None) {
            _outcome(jobId, r, job, false, VALUE_FAILURE, bytes32(0));
            emit FeedbackSkipped(jobId, "not-funded");
            return;
        }
        if (r.phase == Phase.Submitted) {
            _outcome(jobId, r, job, false, VALUE_FAILURE, _feedbackHash(jobId, job, r.deliverable));
            emit FeedbackSkipped(jobId, "evaluator-timeout");
            return;
        }
        _score(jobId, r, job, VALUE_FAILURE);
    }

    // ──────────────────── Views ────────────────────

    function trustedEvaluators() external view returns (address[] memory) {
        return _trustedEvaluators;
    }

    /// @notice Agent bound to a job at fund time (0 if unbound).
    function jobAgent(uint256 jobId) external view returns (uint256) {
        return records[jobId].agentId;
    }

    function recorded(uint256 jobId) external view returns (bool) {
        return records[jobId].recorded;
    }

    /// @notice Recomputable receipt hash: keccak256(abi.encode(core, jobId, client, provider, evaluator,
    ///         token, budget, deliverable, terminalStatus, settledAt)).
    function computeFeedbackHash(
        uint256 jobId,
        address client,
        address provider,
        address evaluator,
        address token,
        uint256 budget,
        bytes32 deliverable,
        uint8 terminalStatus,
        uint256 settledAt
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                address(core), jobId, client, provider, evaluator, token, budget, deliverable, terminalStatus, settledAt
            )
        );
    }

    function feedbackURI(uint256 jobId) public view returns (string memory) {
        return string.concat(
            receiptsBaseURI, "/receipts/", address(core).toHexString(), "/", jobId.toString(), ".json"
        );
    }

    // ──────────────────── Internal: gates ────────────────────

    function _checkDistinct(ERC8183.Job memory job) internal pure {
        // Core already enforces client != provider and evaluator != provider; it does not enforce
        // client != evaluator (docs/evidence.md E10).
        if (
            job.client == job.provider || job.client == job.evaluator || job.provider == job.evaluator
                || job.provider == address(0)
        ) revert RolesNotDistinct();
    }

    function _beforeFund(uint256 jobId) internal {
        ERC8183.Job memory job = core.getJob(jobId);
        _checkDistinct(job);

        bool strict = mode == Mode.STRICT;
        uint256 agentId = job.providerAgentId;
        bool bound = _agentMatchesProvider(agentId, job.provider);

        if (strict) {
            if (!bound) revert AgentNotProvider(agentId, job.provider);
            if (!isTrustedEvaluator[job.evaluator]) revert EvaluatorNotTrusted(job.evaluator);
            uint256 c = _humanId(job.client);
            uint256 p = _humanId(job.provider);
            if (selfRegistry.sameHuman(c, p)) revert SameHuman(job.client, job.provider);
        }

        if (bound) {
            // Operator dodge (D-006): if the hook is an operator of the agent NFT, giveFeedback would revert
            // with "Self-feedback not allowed" and negative feedback could never land.
            if (identityRegistry.isAuthorizedOrOwner(address(this), agentId)) revert HookIsAgentOperator(agentId);
        } else {
            agentId = 0;
        }

        JobRecord storage r = records[jobId];
        r.agentId = agentId;
        r.phase = Phase.Funded;
        emit JobBound(jobId, agentId, job.client, job.provider, job.evaluator);
    }

    /// @dev For trusted evaluators, `optParams` may carry abi.encode(validator): the human who actually
    ///      decided (D-007). Otherwise the caller is the decider. STRICT checks the decider is a fresh,
    ///      Self-verified human distinct from client and provider.
    function _beforeVerdict(uint256 jobId, bytes calldata data) internal view {
        if (mode != Mode.STRICT) return;
        if (records[jobId].phase == Phase.None) return; // Open-state cancel or unfunded zero-budget job
        (address caller,, bytes memory optParams) = abi.decode(data, (address, bytes32, bytes));
        address decider = caller;
        if (isTrustedEvaluator[caller] && optParams.length == 32) {
            decider = abi.decode(optParams, (address));
        }
        ERC8183.Job memory job = core.getJob(jobId);
        if (decider == job.client || decider == job.provider) revert RolesNotDistinct();
        uint256 d = _humanId(decider);
        uint256 c = _humanId(job.client);
        uint256 p = _humanId(job.provider);
        if (selfRegistry.sameHuman(d, c)) revert SameHuman(decider, job.client);
        if (selfRegistry.sameHuman(d, p)) revert SameHuman(decider, job.provider);
    }

    function _humanId(address account) internal view returns (uint256 id) {
        id = selfRegistry.getAgentId(bytes32(uint256(uint160(account))));
        if (id == 0 || !selfRegistry.isProofFresh(id)) revert NotHumanVerified(account);
    }

    function _agentMatchesProvider(uint256 agentId, address provider) internal view returns (bool) {
        if (agentId == 0) return false;
        try identityRegistry.ownerOf(agentId) returns (address owner) {
            if (owner == provider) return true;
        } catch {
            return false;
        }
        try identityRegistry.getAgentWallet(agentId) returns (address w) {
            return w == provider;
        } catch {
            return false;
        }
    }

    // ──────────────────── Internal: settlement ────────────────────

    function _settle(uint256 jobId, JobRecord storage r, bool completed) internal {
        if (r.recorded) return;
        r.recorded = true;
        ERC8183.Job memory job = core.getJob(jobId);

        if (r.phase == Phase.None) {
            // Open-state cancel (reject) or zero-budget job completed without funding: nothing was paid.
            _outcome(jobId, r, job, false, VALUE_FAILURE, bytes32(0));
            emit FeedbackSkipped(jobId, "not-funded");
            return;
        }

        if (completed) {
            _score(jobId, r, job, VALUE_SUCCESS);
            return;
        }

        // Rejected after funding.
        bytes32 h = _feedbackHash(jobId, job, r.deliverable);
        if (mode != Mode.STRICT) {
            // OPEN: the evaluator may be the client's friend; never write negative feedback (CLAUDE.md §6.2).
            _outcome(jobId, r, job, false, VALUE_FAILURE, h);
            emit FeedbackSkipped(jobId, "untrusted-evaluator");
            return;
        }
        if (r.phase != Phase.Submitted) {
            _outcome(jobId, r, job, false, VALUE_FAILURE, h);
            emit FeedbackSkipped(jobId, "rejected-before-submit");
            return;
        }
        _score(jobId, r, job, VALUE_FAILURE);
    }

    function _score(uint256 jobId, JobRecord storage r, ERC8183.Job memory job, int128 value) internal {
        bytes32 h = _feedbackHash(jobId, job, r.deliverable);
        if (r.agentId == 0) {
            _outcome(jobId, r, job, false, value, h);
            emit FeedbackSkipped(jobId, "agent-not-provider");
            return;
        }
        if (job.budget < minFeedbackBudget) {
            _outcome(jobId, r, job, false, value, h);
            emit FeedbackSkipped(jobId, "budget-too-small");
            return;
        }
        _outcome(jobId, r, job, true, value, h);

        // EIP-150: a call receives at most 63/64 of remaining gas. Require enough that the full cap is
        // forwarded, so a caller cannot starve the registry call and silently skip feedback.
        if (gasleft() < (FEEDBACK_GAS * 64) / 63 + GAS_RESERVE) revert InsufficientGasForFeedback();
        string memory uri = feedbackURI(jobId);
        try reputationRegistry.giveFeedback{gas: FEEDBACK_GAS}(r.agentId, value, 0, TAG1, TAG2, "", uri, h) {
            emit FeedbackWritten(jobId, r.agentId, value, h);
        } catch {
            emit FeedbackFailed(jobId, r.agentId);
        }
    }

    function _outcome(
        uint256 jobId,
        JobRecord storage r,
        ERC8183.Job memory job,
        bool scored,
        int128 value,
        bytes32 h
    ) internal {
        emit JobOutcome(jobId, r.agentId, uint8(job.status), scored, value, h, block.timestamp);
    }

    function _feedbackHash(uint256 jobId, ERC8183.Job memory job, bytes32 deliverable)
        internal
        view
        returns (bytes32)
    {
        return computeFeedbackHash(
            jobId,
            job.client,
            job.provider,
            job.evaluator,
            job.paymentToken,
            job.budget,
            deliverable,
            uint8(job.status),
            block.timestamp
        );
    }
}
