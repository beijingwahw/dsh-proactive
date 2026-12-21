"""Write once before fetching outcomes. Source eligibility uses metadata only."""
import json,hashlib
from pathlib import Path
from itertools import combinations
from secrets import randbelow,token_hex
HERE=Path(__file__).resolve().parent
HASHES=['7054a2caf249cd1a3494a88b5b08d237298ca632f4159a10f1d4019f98847b3f', 'e8fc2050d87a0ffb8f7edd35dd802a2ad5f2f82cf3f69a2f65de572c0965b4a3', '8633f1413956492b25855d6e0b88d0570dec0e24ab1033211bb651d62cd4d569', 'c117c1eb27ee79d91d3055b303f01b5026a1da9e49d027a44d327faa99c93499']
spec=dict(version='paired-switch.v1',sources=[],train=32,evaluate=64,
    tasks='Use every within-source pair in both orders. For each source take most recent 104 shared up, positive UTC readings through 2026-12-12. Fixed median of first eight dates per site. Floor 1000*ms/median. The next 32 and last 64 in time order are training and evaluation. If insufficient stop and report.',
    arms=["blend","blind","track","anchor","noProbe","reset","shuffle","static","passive"],
    model='Reuse the B125 75-state prior, reset hazard 1/24, native responder and 48-bit draws. Train on 32 windows exactly as paced, except static and passive. Freeze training joint F. Start shadow S at F, continue B125 filtering using authorized feedback. Prior odds 1:1, multiply by S(observed)/F(observed) each evaluation window using PRE-action predictions, summing out missing labels. Predict with posterior mixture. Switch on unpaid windows only when the mixture prefers the other role, ties within 1e-12 stay with F.',
    policy='During evaluation read the anchor preferred role in the first window of every four in blend/blind/track/anchor/reset/shuffle. Use native inspection redirect. Matched inspections must have identical order, result and actual action across these arms. Primary outcome is on the remaining windows.',
    controls='Blind drops only the extra paid label in evaluation. Track always follows S off probe. Anchor always follows F. NoProbe learns and mixes with no evaluation reads. Reset clears all forecasts each evaluation window but retains the fixed probe plan. Shuffle swaps the two feedback roles in evaluation according to independent pre-registered fair bits, shared between orders. Static always prefers the first role and probes first window of four. Passive uses blending without any probes even in training.',
    score='Recompute goals, logical and machine net and predictions from actual records. Report exogenous same-draw and grid-expectation deltas against the anchor on unpaid disagreements, split allowed/declined, prediction errors and missed wins. Check the pathwise observed binary-label log-loss relative to both experts for blend, track, noProbe, passive. Never claim a return bound.',
    primary='Blend must gain strictly in unpaid goals against blind, anchor and track, and in evaluation goals and logical and machine net against all three, noProbe, passive, static and reset.',
    promotion='Also strictly beat shuffle in goals and both net measures, improve net over anchor and blind for both orders and each source deletion, improve expected unpaid hits over anchor by exact grid integration conditional on actual histories. No automatic promotion. No iid claims.',
    eligibility='Before downloading values select first three alphabetical YAML streams at each of four new repositories with >=120 shared dates in metadata, latest >=2026-07-01. Use all pairs. Require at least 104 common valid days in every source, stop on insufficiency.',
    costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
    cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),cases=[])
for i,h in enumerate(HASHES):
    raw=(HERE/f'meta-{i}.json').read_bytes()
    assert hashlib.sha256(raw).hexdigest()==h
    source=json.loads(raw)['spec']
    spec['sources'].append(dict(**source,hash=h))
    for a,b in combinations(range(len(source['sites'])),2):
        swaps=[randbelow(2) for _ in range(96)]
        tape=[[randbelow(2**48),randbelow(2**48)] for _ in range(96)]
        for order in range(2):
            spec['cases'].append(dict(source=i,pair=[a,b],order=order,key=token_hex(8),draws=tape,swaps=swaps))
with (HERE/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((HERE/'protocol.json').read_bytes()).hexdigest())
