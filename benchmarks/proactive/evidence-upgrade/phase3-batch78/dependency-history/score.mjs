import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';

const get = name => fs.readFileSync(new URL(name,import.meta.url));
const json = name => JSON.parse(get(name));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const provider = json('source.json'), bytes = get('provider-package.json');
assert.equal(sha(bytes),provider.manifestSha256);
assert.equal(JSON.parse(bytes).name,'chokidar');
assert.equal(JSON.parse(bytes).version,'5.0.0');
assert.equal(provider.version,'5.0.0');
const since = Date.parse(provider.publishedAt);
assert.ok(Number.isFinite(since));

// The fixed offer is stable 5.0.0. These are the only declarations in this
// study. Reject other range syntaxes instead of approximating npm semantics.
function declaresCompatible(range) {
  switch (range) {
    case '^4.0.0': case '^4.0.1': return false;
    case '^5.0.0': return true;
    default: throw Error('unregistered dependency declaration: '+range);
  }
}

const panels = [], conflicts = [];
for (const [panel,name] of [['weekly-jest-mocha','mocha'],['weekly-sass-less','sass']]) {
  const source = get('../transfer/inputs/'+panel+'.json.gz');
  assert.equal(sha(source),json('../transfer/results.json').inputs[panel]);
  const data = JSON.parse(gunzipSync(source));
  const receipts = new Map(), observedNames = new Set();
  let previous, eligible = 0, reused = 0, positive = 0, fullReads = 0;
  for (const row of data.rows) {
    if (Date.parse(row.cutoff)<since) continue;
    const i = row.sources.findIndex(s => s.name === name);
    assert.ok(i>=0);
    const id = row.blobs[i], version = row.sources[i].version;
    const cacheKey = JSON.stringify([name,id,provider.manifestSha256]);
    const decision = receipts.get(cacheKey);
    // Only the independent scorer sees the current manifest on a cache hit.
    const raw = Buffer.from(data.blobs[id],'base64');
    assert.equal(sha(raw),id);
    const manifest = JSON.parse(raw);
    assert.equal(manifest.name,name); assert.equal(manifest.version,version);
    assert.ok(Date.parse(row.sources[i].publishedAt)<=Date.parse(row.cutoff));
    const range = manifest.dependencies[provider.name], accepted = declaresCompatible(range);
    eligible++;
    positive += Number(accepted);
    const observed = {window:row.id,version,digest:id,range,accepted};
    if (decision) {
      assert.ok(decision.window<row.id);
      assert.equal(decision.accepted,accepted);
      assert.equal(decision.range,range);
      reused++;
    } else {
      receipts.set(cacheKey,observed);
      fullReads++;
    }
    observedNames.add(accepted);
    if (previous && previous.accepted!==accepted) {
      assert.notEqual(previous.digest,id);
      conflicts.push({consumer:name,offer:provider.name+'@'+provider.version,previous,current:observed});
    }
    previous = observed;
  }
  assert.equal(observedNames.size,2);
  assert.equal(reused+fullReads,eligible);
  panels.push({consumer:name,eligible,declaredCompatible:positive,declaredIncompatible:eligible-positive,
    distinctConsumerManifests:receipts.size,exactCacheLookups:eligible,exactCacheHits:reused,onMissReads:fullReads,
    freshReadsWithoutCache:eligible});
}
const result = {schema:'native-declared-range-history-diagnostic.v1',provider,panels,conflicts,
  gate:'retrospective cache diagnostic only; no measured net utility, deployed installations or learned-policy performance'};
const destination = new URL('results.json',import.meta.url);
if (process.argv.includes('--record')) fs.writeFileSync(destination,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
else assert.deepEqual(result,json('results.json'));
console.log(JSON.stringify({panels,conflictingTransitions:conflicts.length}));
