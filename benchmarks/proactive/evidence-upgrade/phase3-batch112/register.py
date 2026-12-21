"""Freeze the intervention, time split and draws before fetching any response values."""
from pathlib import Path
import json
from secrets import randbelow, token_hex

base = Path(__file__).resolve().parent
old = json.loads((base.parent/'phase3-batch106/protocol.json').read_bytes())
plan = dict(version='neglected-evidence-study.v1', train=8, evaluate=16,
    costs=old['costs'], budget={**old['budget'], 'reads':1},
    candidate='diagnostic', controls=['masked','first','passive','reference','static','frozen','reset','shuffled','pooled'],
    primary='Within-cohort evaluation net vs passive tracking. Separate effect of information vs masked with identical purchase and cost. Never pool cohorts, promote by default, or infer superiority from synthetic probes.',
    secondary='Compare first eligible inspection and B111 redirect, plus history controls. Conditional on the original purchase and observed action, integrate remaining draws on fixed paths for the paired diagnostic and mask. Report next four and full remainder separately.',
    rule='B111 tracking, half-life 8. After four consecutive verified conditional action labels on the current preferred scope, consider only the other. Lock current action. Price expected goal gains over at most four successors, minus one fee. Require strict improvement over zero and the option to buy next task only, with the same endpoint and eligibility, after action feedback. Replan while unspent. First buys at first eligible with a successor. Mask suppresses extra labels only. No buys in training.',
    source=dict(repo='upptime/upptime', ref='8296c1fea03c274018e3393478aee99f8a82c442',
        sites=['google','hacker-news','wikipedia'], window=100, pages=[5,6], until='2025-12-07T23:59:59Z',
        sample='Latest snapshot in each UTC commit day on pages five and six. Last 72 common days with all three up and positive integer response times. No imputation.',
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
with (base/'protocol.json').open('x',encoding='utf8',newline='\n') as f:
    json.dump(plan, f, indent=2)
