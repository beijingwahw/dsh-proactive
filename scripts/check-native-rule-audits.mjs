import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {scoreNatural} from './score-native-file-history.mjs';

const [protocolFile,inputs,directory,report]=process.argv.slice(2);
const read=f=>JSON.parse(fs.readFileSync(f));
const protocol=read(protocolFile),catalog=read(path.join(inputs,'release-catalog.json'));
const results=[];
for(const panel of protocol.panels){
  const model='joint-pair.v1',data=read(path.join(inputs,panel.id+'.json'));
  const tape=read(path.join(directory,panel.id+'-tape.json'));
  const runs=protocol.arms.map(([m,i])=>JSON.parse(gunzipSync(fs.readFileSync(
    path.join(directory,[panel.id,m,i,model].join('-')+'.json.gz')))));
  const score=()=>scoreNatural(protocol,data,tape,runs,model,catalog);
  const original=score(),saved=read(path.join(directory,panel.id+'-audit.json'));
  assert.deepEqual(original,saved);
  const track=runs.find(r=>r.config.mode==='full'&&r.config.acquisitionRule==='verified-excess-return.v1');
  const target=track.records[panel.train];
  const selection=target.query.context.verifiedAcquisition;
  const rejected=[];
  function falsify(label,object,key,changed){
    const previous=object[key];object[key]=changed;
    try {assert.throws(score,assert.AssertionError);rejected.push(label);}
    finally {object[key]=previous;}
  }
  falsify('future source receipt',selection.sources[0],'decisionId',target.action.id);
  falsify('optimistic historical value',selection.net,'never',1);
  falsify('different rule with same current choice',selection,'winner','forged');
  falsify('missing original action probability',target.prior,'behaviorProbabilities',null);
  falsify('invented observed gain',target,'reportedNet',target.reportedNet+10);
  falsify('query sees unpurchased current files',target,'queryReads',['root','secondary']);
  if(protocol.skill){
    const receipt=runs.find(r=>r.config.acquisitionRule===protocol.skill.version).records[panel.train].query;
    falsify('transferred rule misidentifies predecessor',receipt.context.verifiedAcquisition,'source',receipt.id);
  }
  results.push({panel:panel.id,rejected,earnedGate:original.gatePassed,transferGate:original.transfer?.passed??null});
}
fs.writeFileSync(report,JSON.stringify(results,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(results));
