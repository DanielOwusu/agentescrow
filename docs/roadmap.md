# Roadmap (out of v1 scope)

- Timelock on core admin, then renounce upgrades after independent review.
- Claim-aware reputation (milestone/streaming jobs), see D-005.
- Assurance-aware hook: require ERC-8210 JobAssurance collateral above a budget threshold.
- ERC-8210 `IRiskHook` adapter that exposes AgentEscrow's independence signal (Self `sameHuman` result, `JobBound`) and escrow-backed score to AAP deployments (see docs/related-work.md).
- Optional revoke path for wrong verdicts (needs a governance decision: it is an admin power).
- Randomized evaluator assignment, multi-evaluator quorum.
- Collateral and slashing for validators.
- Statistical anomaly detection beyond the published collusion indicators.
- ZK/TEE evaluators, cross-chain, dispute courts.
