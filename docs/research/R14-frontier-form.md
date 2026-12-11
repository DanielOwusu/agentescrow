# R14: Frontier application form

**Question:** What fields does the Frontier Pool application form have, and what does each require?

**Source:** https://frontier.prezenti.xyz/ read with a headless browser on 2026-12-11. Nothing was filled in or submitted. The page shows "Page 1 of 2", but all of the fields below render on one page. No character limits are shown.

## Fields (in order)

| # | Field | Type | Required | Notes from the form |
|---|---|---|---|---|
| 1 | Product name | text | yes | |
| 2 | Team name | text | yes | |
| 3 | Website | url | yes | |
| 4 | X Handle | url | yes | URL field |
| 5 | KarmaGAP profile | url | yes | |
| 6 | Github | text | yes | |
| 7 | ERC-8004 registration | text | yes | "Teams must register their agent/project under the ERC-8004 identity standard so it's discoverable and verifiable across the agent ecosystem." The form adds "AI Infrastructure projects are not included in this", which is ambiguous. We register anyway. |
| 8 | Is your project fully open source | select | yes | Yes / No / Partially |
| 9 | Deployed on Celo mainnet | select | yes | On Celo mainnet / Not on Celo mainnet. "We will verify this." |
| 10 | Self Agent ID | select | yes | Already using Self ID / Planning on using Self ID / Will not be using Self ID |
| 11 | Describe your project | long text | yes | |
| 12 | Infrastructure focus | text (single line) | yes | "enabling infrastructure … that other builders or agents would use, rather than a standalone end-user application. Explain this use case." |
| 13 | Verifiable onchain activity | long text | yes | "easily verifiable onchain transactions on Celo mainnet that demonstrate real usage" |
| 14 | Demo | url | no | "Please include a demo, if possible" |
| 15 | Activation path for the first 10 to 100 users | long text | yes | "How do you plan on getting agents to use your product…" |
| 16 | Distribution strategy, with examples where you have done it | long text | yes | "The main bottleneck we see is agents finding your product and propagating to other agents." |
| 17 | Who have you worked with before in the Celo ecosystem | single choice | yes | Celo Foundation, Celo Co Core, Celo Dev Rel Teams, Proof Of Ship, Celo PG, Celo Camp, Any Celo Validator Teams, Previous Prezenti grant, None of the above, A Celo Regional DAO. "Only select here if you have formally engaged with this team." |
| 18 | Clear contribution to the ecosystem | long text | yes | "how your project makes Celo more capable as a platform for AI and agent activity" |
| 19 | Technical credibility | long text | yes | "Open-source projects or those with public technical documentation are preferred." |
| 20 | Additional information | long text | no | Plus an optional file upload |
| 21 | Grant policies | agree | yes | Policies: https://prezenti.notion.site/Legal-Documents-c8d9e7f23a444414bcb6a17e32b16652 |
| 22 | Name of lead applicant (KYC) | text | yes | |
| 23 | Email of lead applicant | text | yes | |
| 24 | Country company is registered | (picker) | — | "we have to comply with our Canadian company legislation" |
| 25 | Tech category | select | yes | AI, Analytics, Application, Defi, Education, Entertainment, Gambling, Gaming, Incubator, Marketing, Payments, Refi, Research, Stablecoin, … |
| 26 | Logo | file | yes | |
| 27 | Grant L2 delivery address | text | yes | "The Celo address that you will receive the grant funds" |

## Findings

- Three hard checks come before the essays: ERC-8004 registration, mainnet deployment ("We will verify this") and Self Agent ID. All three must be real when we submit.
- Two questions are about distribution (15 and 16), and the form names the bottleneck: agents finding the product and propagating. This is where the MCP server, A2A card, `llms.txt`, skill file and ERC-8004 listing matter. Celo's docs list three discovery indexes for x402 endpoints: agent402.tools, 8004scan (reads ERC-8004 registration files with `x402Support`) and the Buy catalog.
- No character limits are shown, so answers should be short enough to read in a minute each.

## Decision

Write `docs/application-draft.md` field by field against this table. It is kept local because it holds KYC details. Anything that depends on mainnet stays a placeholder until gate G3.

## Open items

- Human-only fields: team name, website, X handle, KarmaGAP profile, KYC name, email, country, logo, delivery address, and Q17 (only formal engagements count).
- Decide which ERC-8004 agent ID(s) to list in field 7: the provider agent, or a separate registration for the AgentEscrow bridge itself.
