"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
count=len(list(here.glob('meta-*.json')))
assert count>=8
spec=dict(version='paired-trial.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='Previously unused repositories screened using metadata only. First two alphabetical history files, latest 104 common healthy dates by 2026-12-13 UTC. Normalize by the first 8 medians as B147. First evaluation after 2026-10-08. Two role orders and two common tapes per source. No replacements.',
 arms=['trial','free','keep','expire','greedy','shuffle','frozen','reset','static'],
 native=['trial','free','keep','expire'],
 policy='B147 prior and four-window locked ranks. Issue a quote only after a verified action at 31,35,...91. If net exceeds 1e-10, observe with 7/8 probability, otherwise 1/8, using a dedicated uniform 48-bit draw. Both the candidate and the no-write posterior see the next four actual action outcomes. At expiry retain only if at least two verified executions observed the purchased role, the cumulative binary log score and Brier gains on those executions both exceed 1e-10, and there are future actions. Validation precedes any new offer. Charge each purchase regardless of use.',
 controls='Keep and expire take identical buy decisions given a history but always retain until terminal or always discard after four actions. Free updates on executions only. Greedy trial removes randomized exploration. Shuffle swaps feedback roles by independent coins. Frozen stops after training. Reset and static use the common prior. All training actions use fair ordering and the independent native epsilon-uniform-48 action draw.',
 primary='At least five eligible repositories. Trial strictly beats free, keep and expire on hits, logical and metered net, and on logical net in a strict majority of sources and every source deletion per control. Require greater logical net than frozen, reset, static and shuffled. Require positive mean logical net against free, keep, expire and frozen in 64 common redraws spanning training and evaluation. No automatic promotion.',
 secondary='Compare forecast gains before writes and compare selection against retaining and forgetting at each expiry with identical histories, no later purchases. Local block IPS only, known behavior, maximum weight 8, ESS at least 30 and full support, not a policy advantage. Randomization for diagnostics is costly. Report all failures and results per source.',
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
