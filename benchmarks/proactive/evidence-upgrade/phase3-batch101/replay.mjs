import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runReviewStudy} from '../phase3-batch96/replay.mjs';

const mode=process.argv[2]==='--worker'?process.argv[5]:process.argv[2];
const development=mode?.startsWith('development-');
const panel=development?'../phase3-batch100/':'./';
const designs={};
for(const [arm,allocation] of Object.entries({baseline:'opportunity',prior:'delivery-prior',learned:'delivery',resumed:'delivery'})) {
  const key=development?'development-'+arm:arm;
  designs[key]={reviewBudget:{periodWeeks:8,maxReads:2,allocation},restart:arm==='resumed'};
}
await runReviewStudy({entry:fileURLToPath(import.meta.url),inputs:fileURLToPath(new URL(panel+'inputs.json.gz',import.meta.url)),
  expectedDigest:fs.readFileSync(new URL(panel+'input.sha256',import.meta.url),'utf8').trim(),designs});
