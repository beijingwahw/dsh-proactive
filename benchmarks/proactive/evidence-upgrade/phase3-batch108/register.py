"""Freeze the intervention, time split and draws before fetching any response values."""
from pathlib import Path
import json
from secrets import randbelow, token_hex

base = Path(__file__).resolve().parent
old = json.loads((base.parent/'phase3-batch106/protocol.json').read_bytes())
plan = dict(version='multi-window-evidence-study.v1', train=8, evaluate=16,
    costs=old['costs'], budget={**old['budget'], 'reads':1},
    candidate='four-step', controls=['masked','one-step','no-query','reserve','greedy','static','frozen','reset','shuffled'],
    primary='Within each cohort, four-step minus masked total evaluation net. No pooling or promotion.',
    secondary='Compare against no-query including the read fee and compute. Report one-step, reserve, greedy and static. Frozen, reset and shuffled are no-read learning controls.',
    rule='One optional read. Lock current law. Max expected cumulative gain over min(4, remaining-1) later actions under the switching model. Compare against no further reads in both branches. Buy only above 0.4 plus 1e-12. Freeze current selection law.',
    source=dict(repo='upptime/upptime', ref='8296c1fea03c274018e3393478aee99f8a82c442',
        sites=['google','hacker-news','wikipedia'], window=100, until='2026-10-25T23:59:59Z',
        sample='Latest snapshot in each UTC commit day. Last 48 common days, all three up with positive integer response times. No imputation.',
        projection='Two non-overlapping 24-day blocks. All unordered pairs. Daily proposed timeout in ms equals response or four times response. Same draws within each pair and block.'),
    cases=[])


def tape():
    return [[randbelow(2**48),randbelow(2**48)] for _ in range(24)]


for block in range(2):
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
