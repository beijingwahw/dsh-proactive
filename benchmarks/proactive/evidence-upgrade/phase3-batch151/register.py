"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
count=len(list(here.glob('meta-*.json')))
assert 8<=count<=18
spec=dict(version='paired-write.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='Previously unused repositories screened using metadata only. First two alphabetical history files, latest 104 common healthy dates by 2026-12-13 UTC. Normalize by the first 8 medians as B147. First evaluation after 2026-10-08. Two role orders and two common tapes per source. No replacements.',
 arms=['adaptive','actual','selection','binary','full','equal','free','frozen','static','reset','shuffle'],
 policy='Same B147 trained HMM and B150 fixed schedule. Fit chosen numeric category for every permitted learning update. Price inspection at expected immediate rescue (10.5 x grid lift x model probability only nonpreferred qualifies) > 0.4, except free. On an extra observation of the nonexecuted file, four local update candidates ingest nothing, the bit identified by action+draw alone if any, verified bit, or verified four-way category. Precommit one priority for three followups. Score candidates with stored predictions for that file only on selected verified followup labels. Equal initial weights, normalize predictive likelihoods. Retain mixture once, even with no support (prior weights). No retrospective reward.',
 controls='Four pure routes, uniform mixture with no validation, free no purchase, freeze at 32, static, reset and feedback swap. Inputs: order, verified chosen and inspected numeric values, original action draw and a private role-swap draw for shuffle only. Fixed admitted order, coins unused. 64 paired redraws starting at training from SHAKE256([paired-write.v1,source,repeat,rep]) 704 bytes order first32 mod2, flips next96 mod2, next576 big-endian 48-bit action draws. Source and repeat numeric. Both order mirrors share tape.',
 primary='Minimum 5 eligible repositories, analyze at repository level. Adaptive must beat actual, selection, binary, full, equal, free, frozen, static, reset, shuffle in followup hits on fixed native tasks and 64-redraw mean. Require positive logical and metered net differences on fixed against those same controls and positive redraw mean logical difference. Strict majority and every leave-one-source-out positive for fixed followup hits vs actual, selection, full and free. No automatic promotion.',
 secondary='Report cumulative forecast losses on pre-action predictions, actual after-cost and per source, complete ablation table, adaptive vs selection, full vs binary, binary vs selection and selection vs actual, supported and unsupported updates. Exact hostname overlaps with B139/B149/B150. Replay fixed suffix from local writes at equal observed inputs. Count trials changing decisions. No observational OPE claim.',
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
