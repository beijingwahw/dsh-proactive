"""Freeze the intervention, time split and draws before fetching any response values."""
from pathlib import Path
import json
from secrets import randbelow, token_hex

base = Path(__file__).resolve().parent
old = json.loads((base.parent/'phase3-batch106/protocol.json').read_bytes())
plan = dict(version='one-read-stopping-study.v1', train=8, evaluate=16,
    costs=old['costs'], budget={**old['budget'], 'reads':1},
    candidate='stopping', controls=['masked','consume','four-step','no-query','reserve','greedy','static','frozen','reset','shuffled'],
    primary='Total evaluation net by cohort, stopping minus consume. Identical current purchase valuation. Only stopping prices the option of waiting. No pooling or promotion.',
    secondary='Masked repeats the same read and immediate action but only learns the action. Also compare no-query, greedy, forecast-reserve and locked four-step. Frozen, reset, static and shuffled never buy.',
    rule='At most one read. Replan over min(remaining,5) windows including now. Epsilon action responds to verified inspection. Compare expected net of buying now to waiting under a shrinking Bellman recursion. Consume ignores the wait option. Prefer waiting within 1e-12. Break inspection ties by scope order. Charge 0.4 once. CPU and wall metered outside planning.',
    source=dict(repo='upptime/upptime', ref='8296c1fea03c274018e3393478aee99f8a82c442',
        sites=['google','hacker-news','wikipedia'], window=100, page=2, until='2026-09-06T23:59:59Z',
        sample='Latest snapshot in each UTC commit day on page two. Last 72 common days with all three up and positive integer response times. No imputation.',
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
