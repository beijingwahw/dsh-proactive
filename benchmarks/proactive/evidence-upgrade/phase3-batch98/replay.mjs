import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runReviewStudy} from '../phase3-batch96/replay.mjs';

await runReviewStudy({
  entry:fileURLToPath(import.meta.url),
  inputs:fileURLToPath(new URL('./inputs.json.gz',import.meta.url)),
  expectedDigest:fs.readFileSync(new URL('./input.sha256',import.meta.url),'ascii').trim(),
  designs:{priced:{},probe:{probe:true},resumed:{probe:true,restart:true}},
});
