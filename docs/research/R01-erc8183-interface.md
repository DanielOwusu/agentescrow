# R1: ERC-8183 interface, hooks, data passing

**Question:** exact interface, events, hook interface, how hook data is passed, admin roles, claim functions.

**Sources read:** `erc-8183/base-contracts` @ `142e669c1fd318486a4628395b629f033654dd06`: `README.md`, `GOVERNANCE.md`, `docs/02-hook-system.md`, `contracts/ERC8183.sol`, `contracts/IERC8183Hook.sol`. Upstream tests: 76/76 pass (forge 1.10.1).

## Findings

### Lifecycle functions (exact signatures)
```solidity
createJob(address provider, address evaluator, uint48 expiredAt, string description, address hook, uint256 providerAgentId) returns (uint256)
setProvider(uint256 jobId, address provider_, uint256 agentId)         // client, only while provider == 0
setPayoutReceiver(uint256 jobId, address payoutReceiver)               // provider, Open only
setBudget(uint256 jobId, address token, uint256 amount, bytes optParams) // PROVIDER sets budget, Open only
fund(uint256 jobId, address expectedToken, uint256 expectedBudget, bytes optParams) // client
submit(uint256 jobId, bytes32 deliverable, bytes optParams)            // provider
complete(uint256 jobId, bytes32 reason, bytes optParams)               // evaluator
reject(uint256 jobId, bytes32 reason, bytes optParams)                 // Open: client|provider; Funded/Submitted: evaluator
claimRefund(uint256 jobId)                                             // anyone, after expiry (+1h grace if Submitted); NOT hooked
submitClaim / settleClaim / approveClaim / rejectClaim                 // milestone claims, all hooked
getJob(uint256 jobId) returns (Job)
```

### Job struct
`client, status, provider, expiredAt(uint48), evaluator, submittedAt(uint48), budget, hook, paymentToken, providerAgentId, description, settledAmount, payoutReceiver`.
`JobStatus { Open, Funded, Submitted, Completed, Rejected, Expired }`.

### Hooks
- `IERC8183Hook is IERC165 { beforeAction(uint256 jobId, bytes4 selector, bytes data); afterAction(uint256 jobId, bytes4 selector, bytes data); }`
- `createJob` and `setProvider` are **NOT hooked**. The first hook call a job gets is `setBudget` (provider) or `fund` (client).
- Data encodings: `fund` = `abi.encode(caller, optParams)`; `complete`/`reject` = `abi.encode(caller, reason, optParams)`; `submit` = `abi.encode(caller, deliverable, optParams)`; `setBudget` = `abi.encode(caller, token, amount, optParams)`.
- The hook must be whitelisted (`setHookWhitelist`) and pass the ERC-165 check at `createJob`.
- An admin can `batchDetachHook(jobIds)`: a trust assumption to document.
- `afterAction` runs after funds have moved, inside the core's `nonReentrant`. A revert there rolls back settlement, so our hook must never revert in `afterAction`.

### Built-in checks
- The core enforces `client != provider` and `evaluator != provider`, and `evaluator != 0`.
- The core does **not** enforce `client != evaluator`. Our hook must.

### Admin
- `DEFAULT_ADMIN_ROLE`: upgrades (UUPS).
- `ADMIN_ROLE`: pause, `emergencyWithdraw` (while paused!), fees, hook whitelist, token allowlist, detach hooks.
- `initialize(treasury, admin)`.
- `emergencyWithdraw` lets the admin move escrowed funds while paused. This is a major trust assumption, so the Safe holds it.

### Audit status
No audit is mentioned in the README or GOVERNANCE. The project is governed under LF Projects, MIT.

## Decisions
- D-003: no `registerJob` on the hook. `providerAgentId` comes from `core.getJob(jobId)`, and the hook snapshots it at `fund`.
- D-004: all independence checks run in `beforeAction(fund)`, the last point before money moves. `setBudget` is also gated so bad jobs fail early.
- D-005: v1 hook **blocks milestone claims** (reverts in `beforeAction` for the claim selectors). Partial settlement makes "success" ambiguous for reputation.

## Open items
- R2: is there an existing ERC-8183 deployment on Celo?
- The `ERC8183WithAuthorization` relayed path passes the same canonical selectors, so the hook needs no special handling. Confirm in tests (stretch X4).
