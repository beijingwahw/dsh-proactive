// Run from the repository root. The worker receives one completed week at a time.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';

const fields=['demand','replacement'];
const modulePath=path.resolve('dist/index.mjs');
const scale=7*86400000;
if(process.argv.includes('--worker')){
  const {WorldModel}=await import(pathToFileURL(modulePath).href);
  let live=new WorldModel(),frozen=new WorldModel(),last=null;
  const forecast=(model,context,at)=>model.forecastScopeWindow(context,fields,scale,at,'joint-pair.v1');
  process.on('message',m=>{
    try{
      let value;
      if(m.kind==='predict'){
        value={live:forecast(live,m.context,m.at),frozen:forecast(frozen,m.context,m.at)};
      }else if(m.kind==='observe'){
        live.observeScopeWindow(m.evidence);
        if(m.train)frozen.observeScopeWindow(m.evidence);
        last=m;value=true;
      }else if(m.kind==='checkpoint'){
        value={live:live.serialize(),frozen:frozen.serialize(),last};
      }else if(m.kind==='restore'){
        live.deserialize(m.snapshot.live);frozen.deserialize(m.snapshot.frozen);last=m.snapshot.last;
        if(last){live.observeScopeWindow(last.evidence);if(last.train)frozen.observeScopeWindow(last.evidence);}
        assert.deepEqual(live.serialize(),m.snapshot.live);assert.deepEqual(frozen.serialize(),m.snapshot.frozen);
        value=true;
      }else if(m.kind==='close'){value=true;}
      else throw Error('invalid worker stage');
      process.send({value},()=>{if(m.kind==='close')process.disconnect();});
    }catch(error){process.send({error:error.message},()=>process.exit(1));}
  });
}else{
  const study=path.resolve(process.argv[2]??path.dirname(fileURLToPath(import.meta.url)));
  const output=path.resolve(process.argv[3]??path.join(study,'world-predictions.json.gz'));
  const load=name=>JSON.parse(gunzipSync(fs.readFileSync(path.join(study,'inputs',name+'.json.gz'))));
  const protocol=JSON.parse(fs.readFileSync(path.join(study,'protocol.json'))),reports={};
  function worker(){
    const child=fork(fileURLToPath(import.meta.url),['--worker'],{stdio:['ignore','ignore','inherit','ipc'],execArgv:[]});
    const closed=new Promise(resolve=>child.once('close',resolve));
    function request(message){
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>fail(Error('world worker timeout')),30000);
        function clean(){clearTimeout(timer);child.off('message',receive);child.off('exit',exit);child.off('error',fail);}
        function fail(error){clean();reject(error);}
        function exit(code){fail(Error('world worker exited '+code));}
        function receive(result){clean();if(result.error)reject(Error(result.error));else resolve(result.value);}
        child.once('message',receive);child.once('exit',exit);child.once('error',fail);
        child.send(message,e=>{if(e)fail(e);});
      });
    }
    return {request,closed,child};
  }
  for(const panel of protocol.panels){
    const data=load(panel.id),upstream=load(panel.provider+'-index');
    const times=Object.entries(upstream).filter(([v])=>/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v)).map(([,r])=>Date.parse(r[0]));
    async function stream(restart){
      let w=worker(),risk=true;
      const rows=[];
      try{
        for(let i=0;i<data.rows.length-1;i++){
          const tick=data.rows[i],next=data.rows[i+1],at=Date.parse(tick.cutoff),end=Date.parse(next.cutoff);
          const context=panel.consumer+'/'+panel.provider;
          if(restart&&i>0&&i%10===0){
            const snapshot=await w.request({kind:'checkpoint'});
            await w.request({kind:'close'});await w.closed;w=worker();
            await w.request({kind:'restore',snapshot});
          }
          // Issue the forecast before observing whether this interval had an offer or a replacement.
          const prediction=risk?await w.request({kind:'predict',context,at}):null;
          const demand=times.some(t=>at<t&&t<=end);
          const replacement=tick.sources[0].version!==next.sources[0].version||tick.blobs[0]!==next.blobs[0];
          if(risk){
            const evidence={id:panel.consumer+'/'+tick.id,context,windowStart:at,windowEnd:end,observedAt:end,changes:{demand,replacement}};
            await w.request({kind:'observe',evidence,train:i<protocol.train});
          }
          rows.push(prediction);
          risk=replacement||risk&&!demand;
        }
        await w.request({kind:'close'});await w.closed;
        return rows;
      }finally{if(w.child.connected)w.child.kill();await w.closed;}
    }
    const baseline=await stream(false),resumed=await stream(true);
    assert.deepEqual(resumed,baseline);
    reports[panel.id]=baseline;
  }
  const artifact={kind:'world-window-revision-diagnostic.v1',esm:createHash('sha256').update(fs.readFileSync(modulePath)).digest('hex'),
    restartBoundaries:[10,20,30,40,50,60,70],reports};
  if(fs.existsSync(output))assert.deepEqual(JSON.parse(gunzipSync(fs.readFileSync(output))),artifact);
  else fs.writeFileSync(output,gzipSync(JSON.stringify(artifact)),{flag:'wx'});
  console.log('Forecasts matched across fresh-process restarts with redelivery in all four panels.');
}
