"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-timing.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 12. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). Both role orders. At least three complete sources to assess primary.',
 arms=['timed','raw','early','late','uniform','masked','frozen','reset','shuffle','static','noRead'],
 policy='B130 adaptive retention, B125 training. In each four evaluation days use one fair-role read in first two slots. Compute expected two-day hits for read now then no read versus no read then read using exact transition model and action probabilities. Calibrate only immediate fair-read lift over preferred uninspected order using prior paid results in same gap bin (<.2 vs >=.2, tolerance 1e-12). Multiply lift by (1.5+observed)/(1.5+predicted), clipped to [.25,1.5]. Use frozen factor per future branch. Observed is zero on valid singleton or concordance; on paired discordance use exact gain divided by probability both labels observed on that pair. Missing or stale abstain. Set early probability 7/8 if adjusted advantage >1e-10, 1/8 if <-1e-10, otherwise half. Late forced if unspent. Same cost either way.',
 controls='Raw uses unadjusted two-day score. Early repeats B130 adapt. Late always second. Uniform and remaining ablations use half except noRead never buys. Masked learns only inspected role on read. Frozen at trained posterior; reset to uniform and static always uniform. Shuffle permutes observed role assignment as B130. All paired tapes. No adaptive timing in ablations except raw.',
 score='Precommit >=3 complete sources. Calibration gate lower mean squared error and smaller absolute pooled bias of adjusted vs raw immediate lift on timed evaluation first slots (exact fixed-pair gains). Timing gate strictly higher total evaluation logical and metered net than raw, early, late, uniform and noRead, also positive logical difference vs uniform leaving any one source out. Learning gate strictly higher hits on common free slots 3 and 4 than frozen, masked, reset, shuffle, static, noRead. Primary requires all. Report individual failures, per-source variation, action-integrated hits. Sensitivity 64 additional paired evaluation tapes per case, fixed training and shuffle. No promotion.',
 cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(5):
    raw=(here/f'meta-{i}.json').read_bytes()
    spec['sources'].append(dict(**json.loads(raw)['spec'],hash=hashlib.sha256(raw).hexdigest()))
    for repeat in range(2):
        draws=[[secrets.randbelow(2**48),secrets.randbelow(2**48)] for _ in range(96)]
        coins=[secrets.randbelow(2**48) for _ in range(16)]
        when=[secrets.randbelow(2**48) for _ in range(16)]
        swaps=[secrets.randbelow(2) for _ in range(96)]
        for order in range(2):
            spec['cases'].append(dict(key=secrets.token_hex(8),source=i,repeat=repeat,order=order,
                draws=draws,coins=coins,when=when,swaps=swaps))
with (here/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((here/'protocol.json').read_bytes()).hexdigest())
