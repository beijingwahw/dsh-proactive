"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-ranking.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 13. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). Both role orders. At least four complete sources to assess primary.',
 arms=['guard','direction','fresh','adapt','masked','frozen','reset','shuffle','static','noRead','adaptNone'],
 policy='B125 training. B130 seven-kernel world model. Evaluation uses identical fair-role inspections at the first slot of each four apart from no-read controls. Track the orientation of discordance separately. Begin with Beta(1+3p,1+3(1-p)), p=training right-only mass / total discordance. At each observed verified discordant pair use a run-length mixture with probability 1/8 of restarting from Beta(1,1) before the bit, integrate Bernoulli likelihoods and update. Ignore every other event for orientation. Before each step report both predictions. For guard, leave the training order only if world-model marginal preference and predictive orientation both favor the other role by >1e-12. Revert on loss of agreement. Always use native paid redirect rule.',
 controls='Direction decides solely by predictive orientation. Fresh uses guard without training pseudo-counts. Adapt follows world preference. Masked sees only the inspected bit on read days, hence guard keeps training preference. Frozen fixes trained forecast. Reset clears training at evaluation; static always uniform. Shuffle permutes visible feedback roles with registered bits and uses guard. NoRead uses guard, adaptNone uses adapt, both skip evaluation reads. Role orders share a tape per repeat. No tuning on outcomes.',
 score='Primary requires >=4 complete sources. Guard strictly above frozen, adapt, direction, fresh, shuffle, reset, static, noRead and adaptNone in aggregate metered and logical net, above frozen and adapt in both observed and current-action-integrated uninspected hits and in leave-one-source-out uninspected hits. Masked must match frozen actions. Robustness also requires strictly higher mean uninspected hits versus frozen and adapt at EACH fixed inspection offset 0..3 in 64 paired replay draws per case, training held fixed. Report calibration on discordant outcomes, conditional hit differences, switch wins/losses, source breakdown and failures. Separate synthetic tests. No automatic promotion.',
 cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(7):
    raw=(here/f'meta-{i}.json').read_bytes()
    spec['sources'].append(dict(**json.loads(raw)['spec'],hash=hashlib.sha256(raw).hexdigest()))
    for repeat in range(2):
        draws=[[secrets.randbelow(2**48),secrets.randbelow(2**48)] for _ in range(96)]
        coins=[secrets.randbelow(2**48) for _ in range(16)]
        swaps=[secrets.randbelow(2) for _ in range(96)]
        for order in range(2):
            spec['cases'].append(dict(key=secrets.token_hex(8),source=i,repeat=repeat,order=order,
                draws=draws,coins=coins,swaps=swaps))
with (here/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((here/'protocol.json').read_bytes()).hexdigest())
