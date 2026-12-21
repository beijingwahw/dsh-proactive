import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import type { DirectionPrior } from './file-paired-direction.js';
import type { FileChangeDomain } from './file-change-domain.js';
import { RecoveryHost } from './file-paired-recovery-host.js';

type Admission=ReturnType<RecoveryHost['plan']>;
type Series=ConstructorParameters<typeof RecoveryHost>[0];
type Settlement=ReturnType<RecoveryHost['settle']>;
type Load=(taskId:string)=>FileChangeDomain;
const stages=['plan','bind','settle'] as const;
type Stage=typeof stages[number];
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

/**
 * One durable SQLite database per bounded series, opened on a dedicated
 * connection. Bind the original native action before dispatch. Reopening
 * only replays evidence, never dispatches a command or performs a probe.
 * The native ledger remains authoritative for action/attempt recovery.
 * An absent journal is never interpreted as permission for a fresh action.
 */
export class RecoveryJournal {
  private readonly host:RecoveryHost;
  private readonly header:string;
  private count=0;
  private head:string;
  private admitted?:Admission;
  private domain?:FileChangeDomain;
  private binding?:string;
  private last?:{a:Admission; domain:FileChangeDomain; settlement:Settlement};
  private failed=false;

  private constructor(private readonly db:DatabaseSync,cfg:Series,prior:DirectionPrior) {
    if(cfg.mode==='shuffle')throw Error('feedback scrambling is a simulator control');
    this.host=new RecoveryHost(cfg,prior);
    this.header=digest(['recovery-journal.v1',cfg,prior]);
    this.head=this.header;
  }

  static create(db:DatabaseSync,cfg:Series,prior:DirectionPrior) {
    const j=new RecoveryJournal(db,cfg,prior);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE recovery_series(id INTEGER PRIMARY KEY CHECK(id=1),
        header TEXT NOT NULL, n INTEGER NOT NULL CHECK(n BETWEEN 0 AND 288), head TEXT NOT NULL) STRICT;
        CREATE TABLE recovery_events(seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND 288),
        payload TEXT NOT NULL) STRICT;`);
      db.prepare('INSERT INTO recovery_series VALUES(1,?,0,?)').run(j.header,j.header);
      db.exec('COMMIT');
      return j;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  static open(db:DatabaseSync,cfg:Series,prior:DirectionPrior,load:Load) {
    const j=new RecoveryJournal(db,cfg,prior);
    const meta=db.prepare('SELECT header,n,head FROM recovery_series WHERE id=1').get();
    if(!meta||meta.header!==j.header)throw Error('wrong write series or prior');
    const rows=db.prepare('SELECT seq,payload FROM recovery_events ORDER BY seq LIMIT 289').all();
    if(rows.length!==meta.n||rows.length>288)throw Error('incomplete write journal');
    for(const row of rows) {
      if(row.seq!==j.count+1||typeof row.payload!=='string')throw Error('write event gap');
      const x=JSON.parse(row.payload);
      const stage=stages[j.count%3];
      if(stage==='plan'){
        const a=j.host.plan(x.order??0);
        if(!same(x,a))throw Error('changed write admission');
        j.admitted=a;
      }else if(stage==='bind'){
        const a=j.admitted!;
        j.domain=load(a.id);
        j.binding=j.host.bind(a,j.domain);
        if(x!==j.binding)throw Error('changed native action');
      }else{
        const result=j.host.settle(j.admitted!,j.domain!);
        if(!same(x,result))throw Error('changed write result');
        j.finish(result);
      }
      j.head=digest([j.head,row.seq,stage,row.payload]);
      j.count++;
    }
    if(meta.head!==j.head)throw Error('changed write chain');
    j.check();
    return j;
  }

  private check(){
    if(this.failed)throw Error('reopen the write journal after a failed write');
    const row=this.db.prepare('SELECT n,head FROM recovery_series WHERE id=1').get();
    if(row?.n!==this.count||row.head!==this.head)throw Error('stale write journal');
  }

  private save<T>(stage:Stage,value:T):T {
    // RecoveryHost may already have advanced in memory. On any storage error,
    // refuse further access until reopening from the committed prefix.
    this.failed=true;
    if(stage!==stages[this.count%3])throw Error('invalid write stage');
    const seq=this.count+1,payload=JSON.stringify(value);
    const next=digest([this.head,seq,stage,payload]);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const cas=this.db.prepare('UPDATE recovery_series SET n=?,head=? WHERE id=1 AND n=? AND head=?')
        .run(seq,next,this.count,this.head);
      if(cas.changes!==1)throw Error('stale write journal');
      this.db.prepare('INSERT INTO recovery_events VALUES(?,?)').run(seq,payload);
      this.db.exec('COMMIT');
    } catch(error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.count=seq;
    this.head=next;
    this.failed=false;
    return structuredClone(value);
  }

  status(){
    this.check();
    return {cursor:Math.floor(this.count/3),stage:this.count===288?'done':stages[this.count%3],
      anchor:this.last?.settlement.anchor??null,spent:this.last?.settlement.state.spent??0};
  }

  plan(order:number) {
    this.check();
    if(this.admitted){
      if(order!==(this.admitted.order??0))throw Error('pending write window');
      return structuredClone(this.admitted);
    }
    this.admitted=this.host.plan(order);
    return this.save('plan',this.admitted);
  }

  bind(a:Admission,d:FileChangeDomain){
    this.check();
    const value=this.host.bind(a,d);
    if(this.binding!==undefined)return value;
    this.domain=d;
    this.binding=value;
    return this.save('bind',value);
  }

  settle(a:Admission,d:FileChangeDomain){
    this.check();
    if(this.last&&same(a,this.last.a)){
      if(d!==this.last.domain)throw Error('different committed domain');
      return structuredClone(this.last.settlement);
    }
    const result=this.host.settle(a,d);
    const saved=this.save('settle',result);
    this.finish(result);
    return saved;
  }

  private finish(settlement:Settlement){
    this.last={a:this.admitted!,domain:this.domain!,settlement};
    this.admitted=this.binding=this.domain=undefined;
  }
}
