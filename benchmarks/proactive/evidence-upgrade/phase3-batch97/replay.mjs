import {fileURLToPath} from 'node:url';
import {runReviewStudy} from '../phase3-batch96/replay.mjs';

await runReviewStudy({
  entry:fileURLToPath(import.meta.url),
  inputs:fileURLToPath(new URL('./inputs.json.gz',import.meta.url)),
  expectedDigest:'0b9342621f243500cd88149ecc0f866eca04e448f7ba07072507ee9e7b00c082',
  designs:{priced:{},probe:{probe:true},resumed:{probe:true,restart:true}},
});
