"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
count=len(list(here.glob('meta-*.json')))
assert 8<=count<=18
spec=dict(version='paired-schedule.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='Previously unused repositories screened using metadata only. First two alphabetical history files, latest 104 common healthy dates by 2026-12-13 UTC. Normalize by the first 8 medians as B147. First evaluation after 2026-10-08. Two role orders and two common tapes per source. No replacements.',
 arms=['adaptive','early','late','independent','free','actual','frozen','static','reset','shuffle'],
 planner='B149 stationary empirical-Bayes joint prior, exact expected four-step net. First two slots each have direct-left/right and inspect-left/right when available. One purchase at most shared per block. Replan after first outcome, then commit to one order in both final slots. Ties within 1e-10 prefer first action in that order. Plan ignores later blocks. Independent removes within-cell association preserving each marginal. Early and late only allow the respective slot. Free blocks both.',
 controls='Actual suppresses the extra bit, frozen stops updates at 32, static never updates, reset reinstates the prior each step, shuffle swaps roles according to the frozen tape. These controls consult the intact planner on their own states and intervene at settlement. Quote values refer to intact updates. Coins unused.',
 primary='At least five distinct eligible repository owners. Require strictly positive adaptive differences for common follow-up hits (last two per four), logical and metered total net against every arm. Strict majority of owners and every leave-one-owner-out positive follow-up contrast vs early and free. Require positive follow-up and logical differences against every arm on the 16 redraw means. No automatic deployment.',
 secondary='Audit calibration of pre-action joint forecasts including discordance, first-slot vs delayed purchases, per-owner contrasts, predicted and realized four-step value, direct use of the extra label. Fixed previous archives separate. OPE not identified for unsupported choices. No filling probabilities.',
 redraw='16 common SHAKE256 tapes [version,source,repeat,rep] 704 bytes order first32 mod2, flips next96 mod2, next576 big-endian 48-bit action draws. Redraw from training. Mirrors share draws. Native operation costs on fixed tape only.',
 cap=dict(actions=96,reads=16,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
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
