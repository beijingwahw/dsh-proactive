"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
count=len(list(here.glob('meta-*.json')))
assert count==9
spec=dict(version='paired-reference-confirmation.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='Previously unused repositories screened using metadata only. First two alphabetical history files, latest 104 common healthy dates by 2026-12-13 UTC. Normalize by the first 8 medians as B147. First evaluation after 2026-10-08. Two role orders and two common tapes per source. No replacements.',
 arms=['guard','free'],
 policy='Fixed B149 ReferencePath guard vs execution-only learner using B149 prior. Same score and native inputs. Inspect the current execution-only priority iff the gross expected rescue exceeds cost. At admission use only prior verified reference outcomes, never truth aliases. Full series must reconstruct exactly, including posterior, actions away from offers and each reference label.',
 controls='Separately simulate matched access under full observed update, frozen at 32, static prior, reset before each step, per-window feedback role shuffle, and execution-only actual feedback. Same draw, prices, forecast-based admission rule and maximum reads. No meter claims in simulations. Replay fixed draws and 64 SHAKE redraws (paired-direction.v1/all-draws with source-repeat key prefixed fresh-).',
 primary='At least 5 eligible sources, exact reference, higher pooled logical and metered net than free, strict majority positive logical by source, pooled logical positive omitting any one, positive mean logical delta from 64 redraws, no automatic promotion.',
 secondary='Report each source and exact host overlap with training and B149. Historical learning contribution requires more follow-up hits and logical net vs frozen, static, reset and shuffle on both fixed draws and redraw means. Incremental paid-memory value separately requires full vs guard gains in both metrics on both draw regimes. Publish all failures. No transfer beyond fixed archives.',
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
