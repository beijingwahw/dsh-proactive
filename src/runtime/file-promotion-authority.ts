import type { DatabaseSync } from 'node:sqlite';
import type { FilePolicyPromotionEnvelopeSnapshot as Snapshot } from './file-policy-promotion-envelope.js';

// One row per tenant and evidence package. The host owns the durable database.
// The revision prevents an older scorer overwriting a more recent decision,
// even when two successive decisions happen to have identical payloads.
export class FilePromotionAuthority {
  private revision = 0;
  private body = '';
  private readonly tenant: string;
  private readonly evidence: string;

  constructor(private readonly db: DatabaseSync, initial: Snapshot, mode: 'initialize' | 'resume',
    private readonly encode: (snapshot: Snapshot) => string) {
    if (mode !== 'initialize' && mode !== 'resume') throw new Error('file promotion authority mode required');
    this.tenant = initial.tenantId;
    this.evidence = initial.evidenceDigest;
    if (mode === 'initialize') {
      this.transaction(true, () => {
        db.exec(`CREATE TABLE IF NOT EXISTS main.file_promotion_authority_v1 (
          tenant TEXT NOT NULL, evidence TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 0),
          terminal INTEGER NOT NULL CHECK(terminal IN (0, 1)), body TEXT NOT NULL,
          PRIMARY KEY(tenant, evidence)
        ) STRICT`);
        const result = db.prepare(`INSERT INTO main.file_promotion_authority_v1
          (tenant, evidence, revision, terminal, body) VALUES (?, ?, 0, 0, ?)`)
          .run(this.tenant, this.evidence, encode(initial));
        if (Number(result.changes) !== 1) throw new Error('file promotion authority initialization failed');
      });
    }
    const row = this.read();
    this.body = row.body;
    this.revision = row.revision;
  }

  // BEGIN itself must fail outside the catch if a host transaction is open.
  // Never commit or roll back a transaction that belongs to the caller.
  private transaction<T>(write: boolean, work: () => T): T {
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const value = work();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* SQLite may already have rolled back. */ }
      throw error;
    }
  }

  private read() {
    const row = this.transaction(false, () => this.db.prepare(
      'SELECT revision, terminal, body FROM main.file_promotion_authority_v1 WHERE tenant=? AND evidence=?'
    ).get(this.tenant, this.evidence));
    if (!row || typeof row.body !== 'string' || typeof row.revision !== 'number'
      || !Number.isSafeInteger(row.revision) || row.revision < 0)
      throw new Error('file promotion authority missing or damaged');
    const snapshot: Snapshot = JSON.parse(row.body);
    if (snapshot.tenantId !== this.tenant || snapshot.evidenceDigest !== this.evidence
      || row.terminal !== Number(snapshot.status === 'rolled-back') || row.body !== this.encode(snapshot))
      throw new Error('file promotion authority identity or state mismatch');
    return { revision: row.revision, body: row.body };
  }

  checkpoint(): Snapshot { return JSON.parse(this.body); }

  requireCurrent(snapshot: Snapshot): void {
    const row = this.read();
    if (row.revision !== this.revision || row.body !== this.body || this.body !== this.encode(snapshot))
      throw new Error('file promotion authority changed, resume from current checkpoint');
  }

  commit(next: Snapshot): void {
    if (this.revision >= Number.MAX_SAFE_INTEGER) throw new Error('file promotion authority revision exhausted');
    const body = this.encode(next);
    this.transaction(true, () => {
      const result = this.db.prepare(`UPDATE main.file_promotion_authority_v1
        SET revision=revision+1, terminal=?, body=?
        WHERE tenant=? AND evidence=? AND revision=? AND body=? AND terminal=0`)
        .run(Number(next.status === 'rolled-back'), body, this.tenant, this.evidence, this.revision, this.body);
      if (Number(result.changes) !== 1) throw new Error('file promotion authority changed or revoked');
    });
    this.revision++;
    this.body = body;
  }
}
