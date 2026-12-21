import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runReviewStudy} from '../phase3-batch96/replay.mjs';

const mode = process.argv[2] === '--worker' ? process.argv[5] : process.argv[2];
const prefix = ['development-','replication-'].find(value=>mode?.startsWith(value)) ?? '';
const dir = {'development-':'../phase3-batch103/','replication-':'./replication/','':'./'}[prefix];
const designs = {};
for (const [arm, allocation] of Object.entries({range:'delivery-major',lag:'delivery-lag', 'lag-probe':'delivery-lag-probe', pin:'delivery-pin',
  'pin-probe':'delivery-pin-probe', resumed:'delivery-pin-probe'})) {
  designs[prefix+arm] = {reviewBudget:{periodWeeks:8,maxReads:2,allocation},restart:arm === 'resumed'};
}
await runReviewStudy({entry:fileURLToPath(import.meta.url), inputs:fileURLToPath(new URL(dir+'inputs.json.gz',import.meta.url)),
  expectedDigest:fs.readFileSync(new URL(dir+'input.sha256',import.meta.url),'utf8').trim(), designs});
