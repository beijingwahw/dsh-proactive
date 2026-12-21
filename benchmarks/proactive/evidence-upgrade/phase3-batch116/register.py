"""Freeze the intervention, time split and draws before fetching any response values."""
from pathlib import Path
import json
from secrets import randbelow, token_hex

base = Path(__file__).resolve().parent
old = json.loads((base.parent/'phase3-batch106/protocol.json').read_bytes())
plan = dict(version='temporal-safe.v1', train=8, evaluate=16, costs=old['costs'],budget={**old['budget'],'reads':1},
    candidate='safe',controls=['masked','passive','product','pooled','dynamic','joint','responsive','static','frozen','reset','shuffled'],
    primary='No promotion. Each public group separately. Realized eval net including CPU/wall vs same-model passive, static and B115 joint. Require strictly more subsequent verified goals than masked with identical purchase, draw and current action. Report omit-one-block sign changes.',
    secondary='Prior two-file Brier, activation timing, false alarms on independent stationary Bernoulli, matched product coupling, always pooled and always dynamic under the same locked acquisition. Report independent synthetic mechanisms separately. No alternate acquisition OPE.',
    rule='No reads in common tracking training. During evaluation lock current epsilon law before reading. Count one verified goal per arm per window. Compare Beta(1,1) to an equal mixture of persistent and alternating symmetric Markov chains (repeat 15/16 and 1/16, unobserved gaps marginalized). Per-arm running maximum of Markov likelihood divided by fitted stationary Bernoulli likelihood authorizes Markov at 20. Freeze authorization. Retain observations on both sides. Price only incremental expected successes of the next action, conditional on both current outcomes, versus no label, at both extremal couplings. Buy the best worst case only if positive after 0.4 cost. No acquisition at terminal. Controls use identical tariffs and training.',
    source=dict(repo='upptime/upptime', ref='8296c1fea03c274018e3393478aee99f8a82c442',
        sites=['google','hacker-news','wikipedia'], window=100, pages=[8,9], until='2024-11-04T23:59:59Z',
        sample='Frozen B115 index only. Last 80 common UTC days with all three up, positive integer response. First eight are separate scale calibration. No overlapping snapshot with B107-115.',
        projection='Daily response in ms, four times response, and floor(1000 times response / site median of eight calibration days). Each group 3 disjoint 24-day blocks by 3 pairs, common draws. No pooled estimates.'),
    cases=[])


def tape():
    return [[randbelow(2**48),randbelow(2**48)] for _ in range(24)]


for block in range(3):
    for pair in [[0,1],[0,2],[1,2]]:
        draws = tape()
        for scale in [1,4,'calibrated']:
            plan['cases'].append(dict(key=token_hex(8),cohort='timeout-'+('x'+str(scale) if type(scale)==int else scale),
                                      draws=draws, block=block, pair=pair, scale=scale))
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
# Periodic vs stable choices with the same marginal mean. Separate IID null with unequal rates.
for name in ['periodic','iid']:
    for i in range(8):
        vals=[]
        for j in range(24):
            bits=[(i+j)%2,randbelow(2)] if name=='periodic' else [int(randbelow(4)<3),int(randbelow(4)<1)]
            if i//2%2: bits.reverse()
            vals.append([73 if bit else -1 for bit in bits])
        plan['cases'].append(dict(key=token_hex(8),cohort='synthetic-'+name,draws=tape(),values=vals))
with (base/'protocol.json').open('x',encoding='utf8',newline='\n') as f:
    json.dump(plan, f, indent=2)
