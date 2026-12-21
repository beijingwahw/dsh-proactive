import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { strict as assert } from 'node:assert';
import { allocateHistory } from '../../../../src/runtime/file-inspection-history-value.ts';
import { inspectionSample } from '../../../../src/runtime/file-inspection-design.ts';

const read=name=>readFileSync(new URL('../phase3-batch172/'+name,import.meta.url));
const prior=JSON.parse(read('prior.json'));
for(let k=0;k<4;k++){
  const t=JSON.parse(gunzipSync(read('traces/'+k+'-random.json.gz')));
  const streams=t.cfg.streams.map(()=>[]);
  for(const [i,day] of t.days.entries()){
    const p=JSON.parse(day.admission).plan;
    if(i>=64 && i%2===0){
      const r=allocateHistory(prior,streams);
      console.log(JSON.stringify({k,i,...r}));
    }
    for(const [j,w] of day.windows.entries()){
      const x=inspectionSample(w.fact,p.quotes[j].first,p.selected===j);
      assert.deepEqual(x,day.state.samples[j]);
      streams[j].push(x);
    }
  }
}
