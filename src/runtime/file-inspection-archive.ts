import { createHash } from 'node:crypto';
import { type DatabaseSync } from 'node:sqlite';
import { OperationLedger, operationId, operationBinding } from './operation-ledger.js';
import type { InspectionWitness } from './file-inspection-review.js';
import { acceptsFileConfiguration } from './file-change-contract.js';

export interface ArchiveInventory {
  protocol: string;
  entries: Record<string, { revision: string; normalizer: number; sha: string }>;
}
type Query = Pick<InspectionWitness, 'revision' | 'operation'>;
const valid = (x: string) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const digest = (raw: Uint8Array) => createHash('sha256').update(raw).digest('hex');

function inspect(raw: Buffer, expected: Query, entry: ArchiveInventory['entries'][string]) {
  if (raw.length !== 1024 || digest(raw) !== entry.sha) throw Error('unexpected archive content');
  const doc = JSON.parse(raw.toString('utf8'));
  if (doc.operation !== expected.operation || doc.revision !== expected.revision || typeof doc.raw !== 'string')
    throw Error('archive identity mismatch');
  const statuses = [...doc.raw.matchAll(/^status: (\w+)\s*$/gm)];
  const times = [...doc.raw.matchAll(/^responseTime: (\d+)\s*$/gm)];
  if (statuses.length !== 1 || statuses[0][1] !== 'up' || times.length !== 1)
    throw Error('unavailable archive reading');
  const reading = Number(times[0][1]);
  if (!Number.isSafeInteger(2000 * reading) || reading <= 0) throw Error('invalid reading');
  const value = Math.floor(2000 * reading / entry.normalizer);
  const bytes = Buffer.from(JSON.stringify({schema:'config.v1', revision:1, value, unit:'ms'})).toString('base64');
  return acceptsFileConfiguration(bytes);
}

/** Host-owned immutable file service. Each instance uses a dedicated SQLite
 * database and an independently verified archive inventory. Store bytes and
 * the operation record together. An unresolved attempt consumes its slot. */
export class InspectionArchive {
  private readonly inventory: ArchiveInventory;
  private readonly ledger: OperationLedger;
  private version = 0;
  private closed = false;
  private staged?: { operation: string; raw: Buffer };
  private readonly scope: string;

  constructor(private readonly db: DatabaseSync, inventory: ArchiveInventory, private readonly limit: number,
    private readonly load: (operation: string) => Buffer) {
    if (!valid(inventory.protocol) || !Number.isSafeInteger(limit) || limit < 0 || limit > 192)
      throw Error('invalid archive contract');
    this.inventory = structuredClone(inventory);
    for (const [id, entry] of Object.entries(this.inventory.entries)) {
      if (!valid(entry.revision) || !valid(entry.sha) || !Number.isSafeInteger(entry.normalizer) ||
          entry.normalizer <= 0 || operationId(this.identity(entry.revision)) !== id)
        throw Error('invalid archive metadata');
    }
    this.scope = operationBinding('archive-review.v1', { inventory:this.inventory, limit });
    db.exec('CREATE TABLE IF NOT EXISTS archive_state(id INTEGER PRIMARY KEY, scope TEXT, cursor INTEGER, ledger TEXT);' +
      'CREATE TABLE IF NOT EXISTS archive_bytes(operation TEXT PRIMARY KEY, raw BLOB NOT NULL)');
    this.ledger = new OperationLedger({ persist: snapshot => {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (db.prepare('UPDATE archive_state SET ledger=?,cursor=cursor+1 WHERE id=1 AND scope=? AND cursor=?')
            .run(JSON.stringify(snapshot), this.scope, this.version).changes !== 1) throw Error('stale archive writer');
        if (this.staged) db.prepare('INSERT INTO archive_bytes VALUES(?,?)').run(this.staged.operation, this.staged.raw);
        db.exec('COMMIT');
        this.version++;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    } });
    db.prepare('INSERT OR IGNORE INTO archive_state VALUES(1,?,0,?)')
      .run(this.scope, JSON.stringify(this.ledger.snapshot()));
    const row = db.prepare('SELECT * FROM archive_state WHERE id=1').get()!;
    if (row.scope !== this.scope || !Number.isSafeInteger(row.cursor)) throw Error('archive scope mismatch');
    this.version = Number(row.cursor);
    const stored = JSON.parse(String(row.ledger));
    this.ledger.restore(stored);
    const records = this.ledger.list();
    // Every confirmed start increments the cursor once. The finish adds one
    // more transaction unless a process died with a persisted in-flight row.
    const expectedCursor = stored.records.reduce((n:number, r:{state:string}) =>
      n + (r.state === 'in-flight' ? 1 : 2), 0);
    if (this.version !== expectedCursor) throw Error('archive cursor mismatch');
    let confirmed = 0;
    for (const record of records) {
      const entry = this.inventory.entries[record.id];
      if (!entry || record.binding !== this.binding(record.id) || record.attempts.length !== 1 ||
          !['tool-completed','outcome-unknown'].includes(record.state) || record.cancelRequested ||
          record.reconciled || record.compensation)
        throw Error('unexpected archive operation');
      if (record.state === 'tool-completed') {
        this.cached({operation:record.id, revision:entry.revision});
        confirmed++;
      }
    }
    if (records.length > limit || db.prepare('SELECT COUNT(*) AS n FROM archive_bytes').get()!.n !== confirmed)
      throw Error('inconsistent archive ledger');
  }

  private identity(revision: string) {
    return { tenantId:'paired', instanceId:this.inventory.protocol, occurrence:'archive-config-v1/' + revision };
  }
  private binding(operation: string) {
    return operationBinding('archive-config-v1', { operation, entry:this.inventory.entries[operation] });
  }
  private cached(q: Query): InspectionWitness {
    const row = this.db.prepare('SELECT raw FROM archive_bytes WHERE operation=?').get(q.operation);
    if (!row || !(row.raw instanceof Uint8Array)) throw Error('missing archive receipt');
    const entry = this.inventory.entries[q.operation];
    const qualifies = inspect(Buffer.from(row.raw), q, entry);
    const attempt = this.ledger.get(q.operation)!.attempts[0];
    if (attempt.evidence !== entry.sha || attempt.receiptId !== String(qualifies))
      throw Error('archive verdict conflict');
    return { operation:q.operation, revision:q.revision, qualifies };
  }

  read(query: Query): InspectionWitness {
    const { operation, revision } = query;
    if (this.closed || !valid(revision) || typeof operation !== 'string' ||
        operation !== operationId(this.identity(revision)) || this.inventory.entries[operation]?.revision !== revision)
      throw Error('unbound archive request');
    const prior = this.ledger.get(operation);
    if (prior) {
      if (prior.state !== 'tool-completed') throw Error('unresolved archive attempt');
      return this.cached({operation,revision});
    }
    if (this.ledger.list().length >= this.limit) throw Error('archive budget exhausted');
    const lease = this.ledger.begin(this.identity(revision), this.binding(operation));
    const entry = this.inventory.entries[operation];
    try {
      const raw = Buffer.from(this.load(operation));
      const qualifies = inspect(raw, {operation,revision}, entry);
      this.staged = {operation,raw};
      this.ledger.finish(operation, lease.attemptId, 'tool-completed', entry.sha, String(qualifies));
      return { operation,revision,qualifies };
    } catch (e) {
      this.closed = true;
      if (!this.staged) this.ledger.finish(operation, lease.attemptId, 'outcome-unknown', 'archive result unavailable');
      throw e;
    } finally {
      this.staged = undefined;
    }
  }
  snapshot() { return this.ledger.snapshot(); }
}
