import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {acceptsFileConfiguration} from '../src/runtime/file-change-contract.ts';

// Describes the two project manifests in the immutable first-parent history.
// A commit contains no historical policy receipt or metered monitor action.
const [tip,output]=process.argv.slice(2);
assert.match(tip,/^[0-9a-f]{40}$/);
const git=(...args)=>execFileSync('git',args,{windowsHide:true,maxBuffer:8*1024*1024});
const names=['package.json','tsconfig.json'];
const commits=git('rev-list','--first-parent','--reverse',tip).toString().trim().split(/\r?\n/);
const blobs=new Map(),rows=[];
for(const commit of commits){
  const files=Object.fromEntries(names.map(n=>[n,null]));
  const entries=git('ls-tree','-z',commit,'--',...names).toString().split('\0').filter(Boolean);
  for(const e of entries){
    const [,type,oid,name]=e.match(/^\d+ (\w+) ([0-9a-f]+)\t([^\t]+)$/);
    assert.equal(type,'blob');assert.ok(names.includes(name));
    if(!blobs.has(oid)){
      const bytes=git('cat-file','blob',oid);
      blobs.set(oid,{sha256:createHash('sha256').update(bytes).digest('hex'),length:bytes.length,
        acceptsCurrentFileDomainSchema:acceptsFileConfiguration(bytes.toString('base64'))});
    }
    files[name]=oid;
  }
  rows.push({commit,files});
}
const counts={neither:0,packageOnly:0,tsconfigOnly:0,both:0};
let completePairs=0,qualifyingChanges=0;
for(let i=1;i<rows.length;i++){
  const old=rows[i-1].files,after=rows[i].files;
  if(names.some(n=>!old[n]||!after[n]))continue;
  const changed=names.map(n=>blobs.get(old[n]).sha256!==blobs.get(after[n]).sha256);
  counts[['neither','packageOnly','tsconfigOnly','both'][Number(changed[0])+2*Number(changed[1])]]++;
  qualifyingChanges+=names.filter((n,j)=>changed[j]&&blobs.get(after[n]).acceptsCurrentFileDomainSchema).length;
  completePairs++;
}
const report={tip,selection:'two named root project manifests at each first-parent commit, in commit graph order',
  names,commits:commits.length,comparableTransitions:completePairs,unavailableTransitions:commits.length-1-completePairs,
  changedFileCounts:counts,qualifyingChanges,unit:'file revisions satisfying the existing valid-config contract',
  originalBehaviorPropensities:null,observedAcquisitionCosts:null,policyNetBenefit:null,
  blobs:Object.fromEntries(blobs),rows};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({commits:commits.length,completePairs,counts,qualifyingChanges}));
