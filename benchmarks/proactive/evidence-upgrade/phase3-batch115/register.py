"""Freeze the intervention, time split and draws before fetching any response values."""
from pathlib import Path
import json
from secrets import randbelow, token_hex

base = Path(__file__).resolve().parent
old = json.loads((base.parent/'phase3-batch106/protocol.json').read_bytes())
plan = dict(version='joint-horizon.v1', train=8, evaluate=16,
    costs=old['costs'], budget={**old['budget'], 'reads':1},
    candidate='joint', controls=['masked','locked','passive','short','independent','responsive','static','frozen','reset','shuffled'],
    primary='Report per cohort, without combining groups. Joint evaluation net after all charges vs B114 responsive, joint passive, static, matched masked. No automatic promotion.',
    secondary='Matched locked fixes current action law. Compare five-step stopping and the independent-only model. Check signed net effect outside the first five tasks after buying. Do not pool projection scales.',
    rule='Train identically using tracking. For evaluation use a fixed equal mixture of a common Bernoulli goal and two independent Bernoulli goals with uniform Beta priors. Update only on selected verified goals and stable reads. A common pair counts once under equality. Exact stopping under the model, one read over all remaining tasks. Keep epsilon grid. Investigate disagreement with static and late losses. No alternate inspection OPE without support.',
    source=dict(repo='upptime/upptime', ref='8296c1fea03c274018e3393478aee99f8a82c442',
        sites=['google','hacker-news','wikipedia'], window=100, pages=[8,9], until='2025-02-12T23:59:59Z',
        sample='Latest snapshot in each UTC commit day on pages seven and eight. Last 72 common days with all three up and positive integer response times. No imputation.',
        projection='Three non-overlapping 24-day blocks. All unordered pairs. Daily proposed timeout in ms equals response or four times response. Same draws within each pair and block.'),
    cases=[])


def tape():
    return [[randbelow(2**48),randbelow(2**48)] for _ in range(24)]


for block in range(3):
    for pair in ([0,1],[0,2],[1,2]):
        draws = tape()
        for scale in [1,4]:
            plan['cases'].append(dict(key=token_hex(8), cohort='timeout-x'+str(scale), draws=draws,
                                      block=block, pair=pair, scale=scale))
# Independent persistent and alternating chains. A separate negative
# control breaks the convention halfway through the evaluation.
for i in range(8):
    bits = [randbelow(2),randbelow(2)]
    vals = []
    for j in range(24):
        if j:
            for s in range(2):
                alternate = (s == i%2) ^ (i >= 4 and j >= 16)
                bits[s] ^= int(randbelow(100) < (92 if alternate else 8))
        vals.append([73 if x else -1 for x in bits])
    plan['cases'].append(dict(key=token_hex(8), cohort='synthetic-cycle-break' if i>=4 else 'synthetic-cycle',
                              draws=tape(), values=vals))
# Distinct history tests: one arm has a 7/8 success probability, the
# other 1/8. Swap their roles in half the evaluation blocks at task 16.
for i in range(8):
    vals=[]
    for j in range(24):
        favored=(i%2) ^ int(i>=4 and j>=16)
        vals.append([73 if randbelow(8)<(7 if k==favored else 1) else -1 for k in range(2)])
    plan['cases'].append(dict(key=token_hex(8),cohort='synthetic-reversal' if i>=4 else 'synthetic-stable',
                              draws=tape(),values=vals))
# Fresh opportunity or decoy. The training incumbent remains noisy,
# the challenger can recover at the phase boundary or stay invalid.
for i in range(8):
    vals=[]
    for j in range(24):
        vals.append([73 if (randbelow(8)<5 if k==i%2 else j>=8 and i<4) else -1 for k in range(2)])
    plan['cases'].append(dict(key=token_hex(8),cohort='synthetic-decoy' if i>=4 else 'synthetic-recovery',
                              draws=tape(),values=vals))
# Strategic stress: four-window switches after training.
for i in range(8):
    vals=[]
    for j in range(24):
        favored=i%2 if j<8 else i%2 ^ ((j//4 + i//2)%2)
        vals.append([73 if randbelow(8)<(6 if k==favored else 2) else -1 for k in range(2)])
    plan['cases'].append(dict(key=token_hex(8),cohort='synthetic-switchback',draws=tape(),values=vals))
# Common observations under a latent shared process versus independent draws.
# Draw noisy pairs and exact duplicates; both yield a fair marginal.
for i in range(8):
    vals=[]
    for j in range(24):
        x=randbelow(2)
        y=x if i<4 else randbelow(2)
        vals.append([73 if t else -1 for t in (x,y)])
    plan['cases'].append(dict(key=token_hex(8),cohort='synthetic-common' if i<4 else 'synthetic-independent',draws=tape(),values=vals))
with (base/'protocol.json').open('x',encoding='utf8',newline='\n') as f:
    json.dump(plan, f, indent=2)
