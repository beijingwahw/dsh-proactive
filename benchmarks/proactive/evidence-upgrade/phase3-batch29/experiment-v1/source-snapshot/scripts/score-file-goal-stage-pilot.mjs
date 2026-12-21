// Same fixed-task semantic scorer, with a separate strict target contract.
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';import {scoreFileQueryStagePilot} from './score-file-query-stage-pilot.mjs';
export const scoreFileGoalStagePilot=root=>scoreFileQueryStagePilot(root,'query-goal-joint.v1');
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const r=scoreFileGoalStagePilot(path.resolve(process.argv[2]));if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify(r,null,2));console.log(JSON.stringify({...r,runs:r.runs.map(({audit,details,...x})=>x)},null,2));}
