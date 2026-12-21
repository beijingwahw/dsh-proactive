import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runReviewStudy} from '../phase3-batch96/replay.mjs';

const mode=process.argv[2]==='--worker'?process.argv[5]:process.argv[2];
const development=mode?.startsWith('development-');
const dir=development?'../phase3-batch101/':'./';
const designs={};
for (const [arm,allocation,calibration,restart] of [
  ['priced','delivery',false,false],['scope','delivery-major',false,false],
  ['rotation','delivery',true,false],['rotation-scope','delivery-major',true,false],['resumed','delivery-major',true,true],
]) {
  designs[(development?'development-':'')+arm]={reviewBudget:{periodWeeks:8,maxReads:2,allocation},calibration,restart};
}
await runReviewStudy({entry:fileURLToPath(import.meta.url),inputs:fileURLToPath(new URL(dir+'inputs.json.gz',import.meta.url)),
  expectedDigest:fs.readFileSync(new URL(dir+'input.sha256',import.meta.url),'utf8').trim(),designs});
