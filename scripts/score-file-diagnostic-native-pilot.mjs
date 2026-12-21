import fs from 'node:fs';import path from 'node:path';import {scoreDiagnosticNativeRuns} from './lib/file-diagnostic-native-audit.mjs';
const root=path.resolve(process.argv[2]),output=process.argv[3];if(!output||fs.existsSync(output))throw Error('new report path required');
const score=scoreDiagnosticNativeRuns(root);fs.writeFileSync(output,JSON.stringify(score,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({complete:score.complete,budgetMatched:score.budgetMatched,runs:score.runs.length,missing:score.missing,aggregate:score.aggregate,automaticPromotion:false},null,2));if(!score.complete||!score.budgetMatched)process.exitCode=1;
