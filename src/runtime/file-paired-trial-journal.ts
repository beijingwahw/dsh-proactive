import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import type { DriftPrior } from './file-paired-drift.js';
import type { FileChangeDomain } from './file-change-domain.js';
import { TrialHost, type TrialSeries } from './file-paired-trial-host.js';

type Admission=ReturnType<TrialHost['plan']>;
type Intent=ReturnType<TrialHost['prepare']>;
type Settlement=ReturnType<TrialHost['commit']>;
type Load=(taskId:string)=>FileChangeDomain;
const stages=['plan','bind','prepare','commit'] as const;
type Stage=typeof stages[number];
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

/**
 * One durable SQLite database per bounded series, opened on a dedicated
 * connection. Only local disclosure of an archived file is replayable.
 * The native ledger remains authoritative for action/attempt recovery.
 * An absent journal is never interpreted as permission for a fresh action.
 */
export class TrialJournal {
  private readonly host:TrialHost;
  private readonly header:string;
  private count=0;
  private head:string;
  private admitted?:Admission;
  private domain?:FileChangeDomain;
  private binding?:string;
  private intent?:Intent;
  private last?:{intent:Intent; settlement:Settlement};
  private failed=false;

  private constructor(private readonly db:DatabaseSync,cfg:TrialSeries,prior:DriftPrior) {
    this.host=new TrialHost(cfg,prior);
    this.header=digest(['trial-journal.v1',cfg,prior]);
    this.head=this.header;
  }

  static create(db:DatabaseSync,cfg:TrialSeries,prior:DriftPrior) {
    const j=new TrialJournal(db,cfg,prior);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE trial_series(id INTEGER PRIMARY KEY CHECK(id=1),
        header TEXT NOT NULL, n INTEGER NOT NULL CHECK(n BETWEEN 0 AND 384), head TEXT NOT NULL) STRICT;
        CREATE TABLE trial_events(seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND 384),
        payload TEXT NOT NULL) STRICT;`);
      db.prepare('INSERT INTO trial_series VALUES(1,?,0,?)').run(j.header,j.header);
      db.exec('COMMIT');
      return j;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  static open(db:DatabaseSync,cfg:TrialSeries,prior:DriftPrior,load:Load) {
    const j=new TrialJournal(db,cfg,prior);
    const meta=db.prepare('SELECT header,n,head FROM trial_series WHERE id=1').get();
    if(!meta||meta.header!==j.header)throw Error('wrong trial series or prior');
    const rows=db.prepare('SELECT seq,payload FROM trial_events ORDER BY seq LIMIT 385').all();
    if(rows.length!==meta.n||rows.length>384)throw Error('incomplete trial journal');
    for(const row of rows) {
      if(row.seq!==j.count+1||typeof row.payload!=='string')throw Error('trial event gap');
      const x=JSON.parse(row.payload);
      const stage=stages[j.count%4];
      if(stage==='plan'){
        const a=j.host.plan(x.at,x.draw??0,x.observationDraw);
        if(!same(x,a))throw Error('changed trial admission');
        j.admitted=a;
      }else if(stage==='bind'){
        const a=j.admitted!;
        j.domain=load(a.id);
        j.binding=j.host.bind(a,j.domain);
        if(x!==j.binding)throw Error('changed native action');
      }else if(stage==='prepare'){
        j.intent=j.host.prepare(j.admitted!,j.domain!);
        if(!same(x,j.intent))throw Error('changed trial intent');
      }else{
        const result=j.host.commit(j.intent!);
        if(!same(x,result))throw Error('changed trial result');
        j.finish(result);
      }
      j.head=digest([j.head,row.seq,stage,row.payload]);
      j.count++;
    }
    if(meta.head!==j.head)throw Error('changed trial chain');
    j.check();
    return j;
  }

  private check(){
    if(this.failed)throw Error('reopen the trial journal after a failed write');
    const row=this.db.prepare('SELECT n,head FROM trial_series WHERE id=1').get();
    if(row?.n!==this.count||row.head!==this.head)throw Error('stale trial journal');
  }

  private save<T>(stage:Stage,value:T):T {
    // TrialHost may already have advanced in memory. On any storage error,
    // refuse further access until reopening from the committed prefix.
    this.failed=true;
    if(stage!==stages[this.count%4])throw Error('invalid trial stage');
    const seq=this.count+1,payload=JSON.stringify(value);
    const next=digest([this.head,seq,stage,payload]);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const cas=this.db.prepare('UPDATE trial_series SET n=?,head=? WHERE id=1 AND n=? AND head=?')
        .run(seq,next,this.count,this.head);
      if(cas.changes!==1)throw Error('stale trial journal');
      this.db.prepare('INSERT INTO trial_events VALUES(?,?)').run(seq,payload);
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
    return {cursor:Math.floor(this.count/4),stage:this.count===384?'done':stages[this.count%4],
      anchor:this.last?.settlement.anchor??null,spent:this.last?.settlement.state.spent??0};
  }

  plan(at:number,order:number,draw:number) {
    this.check();
    if(this.admitted){
      if(at!==this.admitted.at)throw Error('pending trial window');
      return structuredClone(this.admitted);
    }
    this.admitted=this.host.plan(at,order,draw);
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

  prepare(a:Admission,d:FileChangeDomain){
    this.check();
    const x=this.host.prepare(a,d);
    if(this.intent)return x;
    this.intent=x;
    return this.save('prepare',x);
  }

  commit(intent:Intent){
    this.check();
    if(this.last&&same(intent,this.last.intent))return structuredClone(this.last.settlement);
    const result=this.host.commit(intent);
    const saved=this.save('commit',result);
    this.finish(result);
    return saved;
  }

  private finish(settlement:Settlement){
    this.last={intent:this.intent!,settlement};
    this.admitted=this.binding=this.domain=this.intent=undefined;
  }
}
