import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runReviewStudy} from '../phase3-batch96/replay.mjs';

const mode = process.argv[2] === '--worker' ? process.argv[5] : process.argv[2];
const prefix = mode?.startsWith('development-') ? 'development-' : '';
const dir = prefix ? '../phase3-batch102/' : './';
const designs = {};
for (const [arm, allocation] of Object.entries({scope:'delivery-major', posterior:'delivery-lag',
  active:'delivery-lag-info', resumed:'delivery-lag-info'})) {
  designs[prefix+arm] = {reviewBudget:{periodWeeks:8,maxReads:2,allocation},restart:arm === 'resumed'};
}
await runReviewStudy({entry:fileURLToPath(import.meta.url), inputs:fileURLToPath(new URL(dir+'inputs.json.gz',import.meta.url)),
  expectedDigest:fs.readFileSync(new URL(dir+'input.sha256',import.meta.url),'utf8').trim(), designs});
