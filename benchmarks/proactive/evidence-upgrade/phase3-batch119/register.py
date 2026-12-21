"""Freeze all date, policy and draw choices before reading external outcomes."""
import json
from pathlib import Path
from secrets import randbelow,token_hex

HERE=Path(__file__).resolve().parent
old=json.loads((HERE.parent/'phase3-batch118/protocol.json').read_bytes())
spec=dict(version='reference-viable.v1',train=8,evaluate=16,costs=old['costs'],budget=old['budget'],
    candidate='guard',controls=['free','legacy','reference','responsive','passive','static','frozen','reset','shuffled'],
    primary='Median projection, summed across both column permutations for every arm. Require a positive post-purchase hit difference against both reference-only and the B118 guard, positive metered net vs passive, static and responsive, and zero goal shortfalls against passive per path. Do not auto-promote.',
    secondary='Lower-half median, upper-half median, synthetic witnesses separately. Exclude one calendar block at a time. Same draws; scales and pairs are dependent.',
    rule='B110 ungated reference quote (5 windows max). Use an additional verified label on the last four decisions only after a verified redirect rescued a failure. Require prefix nonnegative verified-hit margin against reference-only under all compatible hidden outcomes and future shared draws. If necessary protect by choosing the other preference. Free omits that guard. Reference discards the additional label for control. Same 48-bit action draws.',
    source=dict(repo='mission-apprentissage/upptime',ref='2f2f674a26d6533afe89a819534947c470134f3c',
        sites=['api-apprentissage-api','api-apprentissage-ui','api-referentiel'],pages=[1,2,3],window=100,until='2026-12-12',
        sample='Most recent 160 common UTC dates with all three sites up and positive ms at the latest daily snapshot. Five disjoint blocks each with eight scale dates and 24 task dates. No calibration reuse.',
        projection='floor(1000 * response / baseline) for per-site baseline from the preceding 8 dates or their lower or upper half. No site identity presented to policies.'),
    cases=[])
def tape():return [[randbelow(2**48),randbelow(2**48)] for _ in range(24)]
def add(name,draws,**kw):spec['cases'].append(dict(key=token_hex(8),cohort=name,draws=draws,**kw))
for block in range(5):
    for pair in [[0,1],[0,2],[1,2]]:
        draws=tape()
        for scale in ['median','lower','upper']:
            add('timeout-'+scale,draws,scale=scale,pair=pair,block=block)
# Matched productive and adverse suffixes. Exact eligibility and actions
# are determined by the runtime, not by the name of the scenario.
for i in range(4):
    draws=tape()
    for tag in ['persist','reverse','absent']:
        values=[[-1,-1] for t in range(8)]
        for t in range(16):
            j=(i%2)^int(tag=='reverse' and t>=14)
            values.append([42 if k==j and tag!='absent' else -1 for k in range(2)])
        add('synthetic-'+tag,draws,values=values)
with (HERE/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
