"""Freeze the intervention, time split and draws before fetching any response values."""
from pathlib import Path
import json
from secrets import randbelow, token_hex

base = Path(__file__).resolve().parent
old = json.loads((base.parent/'phase3-batch106/protocol.json').read_bytes())
plan = dict(version='audited-read-study.v1', train=8, evaluate=16,
    costs=old['costs'], budget={**old['budget'], 'reads':1},
    candidate='audited', controls=['validate','expire','retained','masked','passive','static','frozen','reset','shuffled'],
    primary='Within each cohort compare audited evaluation net against retained (B112), and check whether the evidence has net value over passive. Require identical purchases, current actions and fees for reviewed and retained. No pooling, promotion or superiority claim.',
    secondary='Expire caps direct influence at four successors. Validate also retires early if the later action labels favor omission. Audited also prevents a label without favorable independent follow-up from lowering the probability of sampling its own scope. Masked suppresses the additional label. Include static, frozen, reset and shuffled, and integrate all subsequent action draws conditional on purchase for reviewed and retained.',
    rule='Same acquisition quote and clock as B112 in all paid arms. Only vary consumption. Track the actual conditional posterior and a paired posterior excluding only the distinct verified read, applying all later actually observed actions to both. At most four successor decisions can use the extra evidence. Score likelihoods frozen before new labels only on verified subsequent target actions in the first four windows. Retire permanently if the full likelihood is strictly smaller. No imputation for skipped windows. A neutral or unsupported comparison cannot suppress future exposure. All facts stay in the ledger.',
    source=dict(repo='upptime/upptime', ref='8296c1fea03c274018e3393478aee99f8a82c442',
        sites=['google','hacker-news','wikipedia'], window=100, pages=[6,7], until='2025-08-29T23:59:59Z',
        sample='Latest snapshot in each UTC commit day on pages six and seven. Last 72 common days with all three up and positive integer response times. No imputation.',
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
with (base/'protocol.json').open('x',encoding='utf8',newline='\n') as f:
    json.dump(plan, f, indent=2)
