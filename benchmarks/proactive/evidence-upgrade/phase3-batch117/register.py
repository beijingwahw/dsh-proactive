"""Register before reading any new measurements. Preserve these draws and keys."""
from pathlib import Path
from secrets import randbelow,token_hex
import json
import hashlib

HERE=Path(__file__).resolve().parent
old=json.loads((HERE.parent/'phase3-batch116/protocol.json').read_bytes())
plan=dict(version='archived-value.v1',train=8,evaluate=16,costs=old['costs'],budget=old['budget'],
    candidate='learned', controls=['masked','passive','shifted','first','safe','responsive','static','frozen','reset','shuffled'],
    model=hashlib.sha256((HERE/'model.json').read_bytes().strip()).hexdigest(),
    primary='Calibrated median alone. Require strictly more verified later hits than masked, positive metered net vs passive and static, report leave-one-calendar-block-out. No automatic deployment.',
    secondary='Separate fixed fourfold and lower-quartile scale. Report false positives, actual paired effect, fixed first and cyclically shifted return controls. Synthetic exercises separate. Do not average over scales.',
    rule='B116 gated locked actions. Estimate the full remaining logical return of one purchase relative to never buying. Time half, no prior hit vs posterior gap <= 0.1 vs larger, preferred vs other. Equal weight per observed calendar block and per path within block. Add a pseudo-block with consumed price and no benefit. Buy only when >=2 blocks represented, all means and shrunk estimate positive. Shift label by 7 of 15 positions for control. Abstain outside supported clock, complete histories or inactive temporal detector. First control reads nonpreferred at first eval. Current action never responds to read.',
    source=dict(repo=old['source']['repo'],ref=old['source']['ref'],sites=old['source']['sites'],
        starts=['2025-01-16','2025-04-26','2025-08-02','2025-11-10','2026-02-18'],
        sample='Use daily latest commit recorded by joined B107-116 indices. Previous 8 calendar days for scale only. First 24 common valid UTC days in gap using additional days only up to recorded end. No reused training or eval measurement.',
        ends=['2025-02-12','2025-05-21','2025-08-29','2025-12-07','2026-03-16'],
        projection='Day response x4, floor(1000 * ms / median), floor(1000 * ms / lower-half median). Medians fixed per file from the preceding eight days.'),
    cases=[])

def tape():return [[randbelow(2**48),randbelow(2**48)] for _ in range(24)]

for b in range(5):
    for pair in [[0,1],[0,2],[1,2]]:
        draws=tape()
        for scale in ['median','quartile','x4']:
            plan['cases'].append(dict(key=token_hex(8),cohort='timeout-'+scale,scale=scale,block=b,pair=pair,draws=draws))
# Hold the first eight labels equal on both arms, then separate a sustained
# new opportunity from a one-task decoy. The future is never supplied to the agent.
for i in range(8):
    draws=tape()
    for mode in ('lasting','decoy','no-opportunity'):
        vals=[]
        for t in range(24):
            good=t==8 or (mode=='lasting' and t>8)
            vals.append([32 if good and k==i%2 and mode!='no-opportunity' else -1 for k in range(2)])
        plan['cases'].append(dict(key=token_hex(8),cohort='synthetic-'+mode,draws=draws,values=vals))

with (HERE/'protocol.json').open('x',encoding='utf8',newline='\n') as f:
    json.dump(plan,f,indent=2)
print(hashlib.sha256((HERE/'protocol.json').read_bytes()).hexdigest())