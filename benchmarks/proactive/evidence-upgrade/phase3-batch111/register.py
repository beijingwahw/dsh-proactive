"""Freeze the intervention, time split and draws before fetching any response values."""
from pathlib import Path
import json
from secrets import randbelow, token_hex

base = Path(__file__).resolve().parent
old = json.loads((base.parent/'phase3-batch106/protocol.json').read_bytes())
plan = dict(version='tracking-forecast-study.v1', train=8, evaluate=16,
    costs=old['costs'], budget={**old['budget'], 'reads':1},
    candidate='tracking', controls=['passive','pooled','switching','reference','static','frozen','reset','shuffled','static-switch'],
    primary='Within-cohort evaluation net versus reference (same one-read rule, switching model). Check passive versus switching without inspection separately. No pooling, automatic promotion or overall superiority claim.',
    secondary='Compare with static versions of both controllers, pooled, frozen, reset, shuffled. Record original all-candidate Brier scores and realized control-label prequential log loss. Verify a pathwise prediction bound only on the control evidence stream.',
    rule='Equal prior on stationary Beta(1,1) and B110 switching forecasts per scope. At each tick retain 2^(-1/8) of source identity else resample uniformly. Update by predictive likelihood only for a verified reference label. Same 5-window reference gate, cost and 48-bit draws. State evolves during skipped labels without new evidence. Full evaluators never expose held-out labels to planning.',
    source=dict(repo='upptime/upptime', ref='8296c1fea03c274018e3393478aee99f8a82c442',
        sites=['google','hacker-news','wikipedia'], window=100, page=4, until='2026-03-01T23:59:59Z',
        sample='Latest snapshot in each UTC commit day on page four. Last 72 common days with all three up and positive integer response times. No imputation.',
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
with (base/'protocol.json').open('x',encoding='utf8',newline='\n') as f:
    json.dump(plan, f, indent=2)
