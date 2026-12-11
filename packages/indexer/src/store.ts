import { DatabaseSync } from "node:sqlite";
import type { Address, Hex } from "viem";
import type { OutcomeRecord } from "@agentescrow/sdk";

export class Store {
  readonly db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS outcomes (
        hook TEXT NOT NULL, job_id TEXT NOT NULL, agent_id TEXT NOT NULL, status INTEGER NOT NULL,
        scored INTEGER NOT NULL, value TEXT NOT NULL, feedback_hash TEXT NOT NULL, settled_at TEXT NOT NULL,
        client TEXT NOT NULL, provider TEXT NOT NULL, evaluator TEXT NOT NULL, validator TEXT,
        token TEXT NOT NULL, budget TEXT NOT NULL, client_human TEXT, feedback_failed INTEGER NOT NULL,
        outcome_tx TEXT NOT NULL, PRIMARY KEY (hook, job_id)
      );
      CREATE TABLE IF NOT EXISTS receipts (core TEXT NOT NULL, job_id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (core, job_id));
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
  }

  upsertOutcomes(rows: OutcomeRecord[]): void {
    const st = this.db.prepare(`INSERT OR REPLACE INTO outcomes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const o of rows) {
      st.run(
        o.hook.toLowerCase(), o.jobId.toString(), o.agentId.toString(), o.terminalStatus, o.scored ? 1 : 0,
        o.value.toString(), o.feedbackHash, o.settledAt.toString(), o.client, o.provider, o.evaluator,
        o.validator ?? null, o.token, o.budget.toString(), o.clientHuman?.toString() ?? null, o.feedbackFailed ? 1 : 0,
        o.outcomeTx,
      );
    }
  }

  outcomes(): OutcomeRecord[] {
    const rows = this.db.prepare(`SELECT * FROM outcomes ORDER BY CAST(settled_at AS INTEGER) DESC`).all() as Record<string, string | number | null>[];
    return rows.map((r) => ({
      hook: r.hook as Address,
      jobId: BigInt(r.job_id as string),
      agentId: BigInt(r.agent_id as string),
      terminalStatus: Number(r.status),
      scored: r.scored === 1,
      value: BigInt(r.value as string),
      feedbackHash: r.feedback_hash as Hex,
      settledAt: BigInt(r.settled_at as string),
      client: r.client as Address,
      provider: r.provider as Address,
      evaluator: r.evaluator as Address,
      ...(r.validator ? { validator: r.validator as Address } : {}),
      token: r.token as Address,
      budget: BigInt(r.budget as string),
      ...(r.client_human ? { clientHuman: BigInt(r.client_human as string) } : {}),
      feedbackFailed: r.feedback_failed === 1,
      outcomeTx: r.outcome_tx as Hex,
    }));
  }

  getReceipt(core: string, jobId: string): string | null {
    const r = this.db.prepare(`SELECT json FROM receipts WHERE core = ? AND job_id = ?`).get(core.toLowerCase(), jobId) as { json: string } | undefined;
    return r?.json ?? null;
  }

  putReceipt(core: string, jobId: string, json: string): void {
    this.db.prepare(`INSERT OR REPLACE INTO receipts VALUES (?,?,?)`).run(core.toLowerCase(), jobId, json);
  }

  getMeta(k: string): string | null {
    const r = this.db.prepare(`SELECT v FROM meta WHERE k = ?`).get(k) as { v: string } | undefined;
    return r?.v ?? null;
  }

  setMeta(k: string, v: string): void {
    this.db.prepare(`INSERT OR REPLACE INTO meta VALUES (?,?)`).run(k, v);
  }
}
