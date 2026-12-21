import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const semver=v=>v.split('.').map(Number);
function later(a,b){
  const x=semver(a),y=semver(b);
  for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i];
  return false;
}
/** Check dates and the maximally eligible stable releases without relying on
 * collector order. The original archive's SHA-512 and member are separately replayable. */
export function auditReleaseWeeks(panel,data,catalog){
  assert.equal(data.kind,'npm-release-weeks.v1');assert.ok(catalog);
  const names=panel.paths.map(p=>{
    assert.match(p,/^[a-z0-9][a-z0-9_-]*\/package\.json$/);
    return p.split('/')[0];
  });
  assert.equal(names.length,2);assert.equal(new Set(names).size,2);
  const start=Date.parse(panel.first+'T00:00:00Z'),week=7*86400000;
  assert.equal(new Date(start).getUTCDay(),0);
  for(const [i,row] of data.rows.entries()){
    const boundary=start+i*week,day=new Date(boundary).toISOString().slice(0,10);
    assert.equal(row.id,'week-'+day);assert.equal(Date.parse(row.cutoff),boundary);
    assert.equal(row.previousId,i?data.rows[i-1].id:null);assert.equal(row.sources.length,2);
    for(const [k,name] of names.entries()){
      assert.match(catalog[name].registrySha256,/^[0-9a-f]{64}$/);
      let selected=null;
      for(const release of catalog[name].releases){
        assert.match(release.version,/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
        const at=Date.parse(release.publishedAt);assert.ok(Number.isFinite(at));
        if(at<=boundary && (!selected || later(release.version,selected.version)))selected=release;
      }
      assert.ok(selected);assert.deepEqual(row.sources[k],{name,...selected});
      assert.equal(selected.tarball,'https://registry.npmjs.org/'+name+'/-/'+name+'-'+selected.version+'.tgz');
      assert.match(selected.integrity,/^sha512-[A-Za-z0-9+/]{86}==$/);
      const b=Buffer.from(data.blobs[row.blobs[k]],'base64');
      assert.equal(createHash('sha256').update(b).digest('hex'),row.blobs[k]);
      const raw=JSON.parse(b);assert.equal(raw.name,name);assert.equal(raw.version,selected.version);
    }
  }
  assert.equal(data.rows.at(-1).id,'week-'+panel.last);
}
