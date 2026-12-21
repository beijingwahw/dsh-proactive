"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
count=len(list(here.glob('meta-*.json')))
assert count==14
spec=dict(version='inspection-allocation.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='14 unused metadata-only candidates, alphabetic first two history files, 104 common healthy dates through 2026-12-13. First 8 median calibration. Require complete 64-day evaluation 2026-10-11..2026-12-13. No replacements. Pool all eligible sources by day under one tenant, four panels from two common tape repeats and two role orders. No owner/hostname as a feature.',
 arms=['full','myopic','blind','marginal','frozen','round','static','reset','shuffle','free','retain','erase'],
 planner='B149 empirical prior on four cells per stream. Train on actual random direct action each day. Evaluate all streams daily with one shared pre-action inspection at most, all choices frozen together. Direct order maximizes the free posterior marginal, left on ties. Preserve that posterior by updating on the same-draw reference label. Allocate with separate posterior replacing the reference failure by the joint outcome only for observed redirects. Immediate net = 10.5*(H-L)*P(first fails,other passes)-0.4. Add value of redirect disclosure against best alternative or zero, conditioning on first failure and comparing next net with vs without the joint label, times redirect probability and min(4,remaining future days). Freeze all other forecasts and current orders in this local estimate. Choose strictly positive best within 1e-10, cyclic tie order (day-32) mod N.',
 controls='Myopic omits future term. Blind omits redirect disclosure for learning. Marginal does both. Frozen fixes both posteriors after training, no premium. Round pays cyclically with learned direct ordering. Static and reset use the initial prior and zero premium, with fixed vs reset updates. Shuffle rotates feedback to next stream after training and during training, full equations. Free never buys. Retain/erase run full through first 32 evaluation days then freeze allocation posterior from full vs same-prefix free-only history and use myopic prices. Direct ranking continues to use free observations.',
 primary='Require >=5 owners. Positive full minus each of blind, marginal, myopic, frozen, round, static, reset, shuffle and free on total logical, metered and last 32 days logical; positive retain minus erase last 32 days logical and metered. Positive full vs blind, myopic, marginal, frozen, free and retain vs erase on mean 16 redraw total and last 32 logical deltas. Strict majority redraw total wins for these contrasts. All required. No promotion.',
 secondary='New sources and separately historical B145..153 replay. Audit first vs second half, prices, immediate rescue and disclosure influence, unsupported OPE, role-mirror pairing, unknown hosts and sensitivity. No treating panels as independent sources. No imputation of propensities.',
 redraw='16 common SHAKE256 tapes [version,source,repeat,rep] 608 bytes, first 32 mod2 training order then 576 big-endian 48-bit action draws. Mirrors share draws. Redraw from training.',
 cap=dict(actionsPerSource=96,totalReadsPerPanel=64,readsPerDay=1,tokens=0,cpuMsPerSource=90000,wallMsPerSource=180000,creditsPerSource=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(count):
    raw=(here/f'meta-{i}.json').read_bytes()
    spec['sources'].append(dict(**json.loads(raw)['spec'],hash=hashlib.sha256(raw).hexdigest()))
    for repeat in range(2):
        draws=[[secrets.randbelow(2**48),secrets.randbelow(2**48)] for _ in range(96)]
        coins=[secrets.randbelow(2**48) for _ in range(16)]
        swaps=[secrets.randbelow(2) for _ in range(96)]
        flips=[secrets.randbelow(2) for _ in range(96)]
        for order in range(2):
            spec['cases'].append(dict(key=secrets.token_hex(8),source=i,repeat=repeat,order=order,
                draws=draws,coins=coins,swaps=swaps,flips=flips))
with (here/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((here/'protocol.json').read_bytes()).hexdigest())
