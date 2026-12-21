"""Register both datasets, policies and draws before collecting any evaluation outcome."""
from pathlib import Path
import json
from secrets import randbelow, token_hex

HERE=Path(__file__).resolve().parent
old=json.loads((HERE.parent/'phase3-batch119/protocol.json').read_bytes())
spec=dict(version='audit-timing.v1',train=8,evaluate=16,costs=old['costs'],budget=old['budget'],
    candidate='learned',controls=['permuted','timing','guard','lottery','passive','static','frozen','reset','shuffled','responsive'],
    primary='Median projection, both orders. Require positive metered net vs guard, lottery, permuted, passive, static and responsive, more hits vs guard and permuted, and no prefix hit shortfall against passive. No automatic promotion.',
    secondary='Separate the gain at purchase from later hits vs timing with identical acquisition. Compare every block deletion. Report all ablations. No IID claims across pairs or permutations.',
    development=dict(repo='upptime/upptime',ref='8296c1fea03c274018e3393478aee99f8a82c442',
        sites=['google','hacker-news','wikipedia'],until='2025-12-31',snapshots='B107-117',blocks=15,
        rule='Latest 480 common valid dates in the archived snapshots, 15 blocks x 3 pairs x both orders x 2 independent tapes. Only the randomized logger. One audit at most per path.'),
    source=dict(repo='unosquare/upptime',ref='fbf155f559b2663d891803c98eefdbe7648f2e70',
        sites=['api-action-items','api-ats','api-audit-trail'],pages=[1,2,3],window=100,until='2026-12-12',
        sample='Last 160 common valid UTC dates in 2026. Five disjoint 32-date blocks, 3 pairs, both orders, median only.'),
    projection='floor(1000 * ms / median of 8 preceding scale dates). Latest snapshot per UTC day. Three up sites with positive ms.',
    collection='Before each eligible window, buy iff independent 48-bit draw < floor(2^48 / (remaining+1)). Keep support for no purchase. Same conditional lottery on new data. No re-drawing on recovery.',
    model='Four cells: previous selected arm retained or switched, previous selected hit or miss. Fit the directly verified redirect hit on randomized paid opportunities. Shrink cell frequency by four observations at pooled Beta(1,1) posterior mean. Price=10.5*p-0.4. Estimate future offers by empirical frequencies of pre-purchase cells using exact inverse marginal sampling weights. Bellman recursion under iid future offers, wait at ties. Permuted rotates paid results by one in frozen protocol order. Timed control omits suffix.',
    deployment='Only two scopes, complete outcomes, tracking half-life 8, task-window cadence 3000 ms, 8 training and 16 evaluation tasks. Unsupported histories abstain. No source sites or future labels provided.',
    cases=[],archive=[])
def add(target,block,pair,order=None,repeat=None):
    target.append(dict(key=token_hex(8),block=block,pair=pair,scale='median',cohort='timeout-median',
        **({} if order is None else dict(order=order,repeat=repeat)),
        draws=[[randbelow(2**48) for k in range(3)] for i in range(24)]))
for i in range(15):
    for pair in [[0,1],[0,2],[1,2]]:
        for order in range(2):
            for repeat in range(2):add(spec['archive'],i,pair,order,repeat)
for i in range(5):
    for pair in [[0,1],[0,2],[1,2]]:add(spec['cases'],i,pair)
with (HERE/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
