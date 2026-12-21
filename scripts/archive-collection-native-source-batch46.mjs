import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
const base='benchmarks/proactive/evidence-upgrade/phase3-batch46',setup=JSON.parse(fs.readFileSync(`${base}/native-admission-v1/setup.json`)),destination=`${base}/native-source-snapshot`;
assert.ok(!fs.existsSync(destination));const hash=x=>createHash('sha256').update(x).digest('hex'),files=[];
for(const [file,expected]of Object.entries(setup.code)){
 let bytes=fs.readFileSync(file);const relative=path.relative(process.cwd(),file);assert.ok(!relative.startsWith('..')&&!path.isAbsolute(relative));
 if(hash(bytes)!==expected){
  assert.equal(relative.replaceAll('\\','/'),'src/runtime/file-collection-budget.ts');
  // Reconstruct only the four later write-validation edits. Recorded digest is
  // mandatory; a guessed reconstruction can never enter the measured archive.
  let text=bytes.toString('utf8');
  text=text.replace('private load(candidate?:FileCollectionBudgetState):FileCollectionBudgetState {','private load():FileCollectionBudgetState {');
  text=text.replace('const s=candidate??read(this.file) as FileCollectionBudgetState','const s=read(this.file) as FileCollectionBudgetState');
  text=text.replace('private commit(s:FileCollectionBudgetState){this.load(s);atomic(this.file,s);','private commit(s:FileCollectionBudgetState){atomic(this.file,s);');
  text=text.replace("reserve(input:FileCollectionReservation){insist(input&&equal(Object.keys(input).sort(),['id','operationId','occurrence','outputRoot','request','toolBudget'].sort()),'reservation field inventory');const r=structuredClone(input);","reserve(input:FileCollectionReservation){const r=structuredClone(input);");
  text=text.replace("business&&equal(Object.keys(business).sort(),['tariff','queries','actions','evidenceDigest'].sort())&&Number.isFinite(business.tariff)",'business&&Number.isFinite(business.tariff)');bytes=Buffer.from(text);
 }
 assert.equal(hash(bytes),expected,`measured code differs: ${relative}`);files.push({relative,bytes,sha256:expected});
}
fs.mkdirSync(destination);for(const f of files){const target=path.join(destination,f.relative);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,f.bytes,{flag:'wx'});assert.equal(hash(fs.readFileSync(target)),f.sha256);}
fs.writeFileSync(`${base}/native-source-archive.json`,JSON.stringify({scope:'exact code digests captured before native execution; one file reconstructed by reversing later write-validation edits and verified byte-for-byte',files:files.map(({relative,sha256})=>({file:relative.replaceAll('\\','/'),sha256})),currentFinalRuntimeSeparatelyVerified:true},null,2),{flag:'wx'});console.log(JSON.stringify({archivedFiles:files.length,allRecordedDigestsMatch:true}));
