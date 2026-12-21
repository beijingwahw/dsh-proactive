import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {LongTermMemory} from '../memory/long-term-memory.js';
import {DistributedSync} from '../sync/distributed-sync.js';
import type {CryptoEngine} from '../security/crypto-engine.js';
import type {BenchmarkScenario} from './benchmark-engine.js';

/** Owned by one invocation, even when the same scenario runs concurrently. */
export class BenchmarkMemory {
  private directory?:string;
  private stores=new Map<string,LongTermMemory>();
  private nodes=new Map<string,DistributedSync>();
  private closed=false;
  constructor(private readonly primaryCodec?:CryptoEngine){}

  private root(){
    if(this.closed)throw Error('benchmark run already ended');
    return this.directory??=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-bench-memory-'));
  }
  memory(name='a'){
    const root=this.root();
    let memory=this.stores.get(name);
    if(!memory){
      memory=new LongTermMemory(path.join(root,name+'.json'),name==='a'?this.primaryCodec:undefined);
      this.stores.set(name,memory);
    }
    return memory;
  }
  node(name:'a'|'b'){
    const root=this.root();
    let node=this.nodes.get(name);
    if(!node){
      node=new DistributedSync('bench-node-'+name,this.memory(name),path.join(root,'sync-'+name+'.json'),null);
      this.nodes.set(name,node);
    }
    return node;
  }
  close(){
    this.closed=true;
    const failures:unknown[]=[];
    for(const node of this.nodes.values())try{node.stop();}catch(error){failures.push(error);}
    for(const memory of this.stores.values())try{memory.dispose();}catch(error){failures.push(error);}
    this.nodes.clear();this.stores.clear();
    if(failures.length)throw new AggregateError(failures,'benchmark memory cleanup failed');
    if(this.directory)fs.rmSync(this.directory,{recursive:true,force:true});
  }
}

type Execute=BenchmarkScenario['execute'];
type MemoryIteration=(iteration:number,scope:BenchmarkMemory)=>ReturnType<Execute>;
const iterations=new WeakMap<Execute,{run:MemoryIteration;primaryCodec?:CryptoEngine}>();

export function isolatedMemoryIteration(primaryCodec:CryptoEngine|undefined,run:MemoryIteration):Execute{
  // A direct call outside runScenario owns a single-iteration fixture.
  const execute:Execute=async i=>{
    const scope=new BenchmarkMemory(primaryCodec);
    try{return await run(i,scope);}finally{scope.close();}
  };
  iterations.set(execute,{run,primaryCodec});
  return execute;
}
export function memoryIteration(execute:Execute){return iterations.get(execute);}
