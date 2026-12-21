"""Freeze the intervention, time split and draws before fetching any response values."""
from pathlib import Path
import json
from secrets import randbelow, token_hex

base = Path(__file__).resolve().parent
old = json.loads((base.parent/'phase3-batch106/protocol.json').read_bytes())
plan = dict(version='reference-feedback-study.v1', train=8, evaluate=16,
    costs=old['costs'], budget={**old['budget'], 'reads':1},
    candidate='reference', controls=['all-labels','ungated','stopping','no-query','greedy','static','frozen','reset','shuffled'],
    primary='Evaluation net versus full learning without query within each cohort. Compare verified goals and actual cost. No pooling or promotion.',
    secondary='Compare same purchase with all labels used in task memory, remove the prior miss requirement, compare B109, greedy and memory controls. Check later decisions against no-query for every reference pair.',
    rule='One optional inspection of the preferred file after a previously verified eligible miss. Preserve the label associated with the pre-inspection distribution and the actual action-stage draw. Keep all verified facts in plasticity and business receipts. Compare expected immediate redirection gain minus 0.4 to the value of waiting over min(remaining,5) tasks. Wait within 1e-12. Meter CPU and wall outside planning.',
    source=dict(repo='upptime/upptime', ref='8296c1fea03c274018e3393478aee99f8a82c442',
        sites=['google','hacker-news','wikipedia'], window=100, page=3, until='2026-05-31T23:59:59Z',
        sample='Latest snapshot in each UTC commit day on page three. Last 72 common days with all three up and positive integer response times. No imputation.',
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
    plan['cases'].append(dict(key=token_hex(8), cohort='synthetic-break' if i>=4 else 'synthetic-stable',
                              draws=tape(), values=vals))
with (base/'protocol.json').open('x',encoding='utf8',newline='\n') as f:
    json.dump(plan, f, indent=2)
