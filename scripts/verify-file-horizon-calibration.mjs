import assert from 'node:assert/strict';
import {horizonChoice} from '../src/runtime/file-paired-horizon.ts';
import {horizonCalibration,calibratedLowerBound} from '../src/runtime/file-paired-horizon-calibration.ts';

const zero={pass:.5,change:0,future:0,later:[0,0,0],net:1};
const left={...zero,pass:.9,change:.2,later:[.5,0,0],net:.8};
const forecast=options=>({options});

assert.equal(horizonCalibration.version,'conformal-sum-q95.v1');
assert.equal(horizonCalibration.calibrationRows,408);
assert.ok(horizonCalibration.radius>1.6 && horizonCalibration.radius<1.8);
assert.equal(calibratedLowerBound(0),-horizonCalibration.radius);

// A positive point estimate is insufficient when its frozen uncertainty set
// still crosses the deployment margin. This is the independent counterexample
// that the old fixed-margin gate could not express.
const uncertain=horizonChoice('calibrated-risk',0,forecast([left,zero]));
assert.deepEqual(uncertain.parts,[14,1,1]);
assert.equal(uncertain.gate,'uncertainty-explore');
assert.equal(uncertain.contrast.certified,false);
assert.ok(uncertain.contrast.total>0);
assert.ok(uncertain.contrast.lower<horizonCalibration.threshold);

// Synthetic out-of-support input only. Reproduce the historical flag,
// without treating it as a calibrated purchase certificate.
const certain=horizonChoice('calibrated-risk',0,forecast([{...left,pass:1,change:1,later:[1,0,0],net:1},{...zero,net:1}]));
assert.deepEqual(certain.parts,[1,14,1]);
assert.equal(certain.gate,'calibrated-positive');
assert.equal(certain.contrast.certified,true);
assert.ok(certain.contrast.lower>horizonCalibration.threshold);
assert.equal(certain.contrast.radius,horizonCalibration.radius);

// The gate must remain inactive between acquisition checkpoints.
assert.equal(horizonChoice('calibrated-risk',4,forecast([left,zero])).gate,'calibrated-risk');
console.log(JSON.stringify({suite:'file-horizon-calibration',passed:true,version:horizonCalibration.version,radius:horizonCalibration.radius}));
