"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-value.v1',sources=[],train=32,evaluate=64,repeats=3,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 12. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). Both role orders. At least three complete sources to assess primary.',
 arms=['value','fair','reverse','masked','frozen','reset','shuffle','static','noRead'],
 policy='Common B126 full training except static. Evaluation: one optional read allocated at each group start and none for the next three. All arms except noRead use each evaluation allocation. Rank by B126 blend. Integrate current and one subsequent uninspected window for each probe order over four joint cells and both final actions. Posterior conditioned on exactly visible labels, including actual action success. Next order from that posterior. Prefer the larger predicted two-window logical net with probability 5/8, else 3/8. Tie within 1e-10 work credits uses fair. 48-bit draws.',
 controls='Fair and reverse change only order probabilities. Masked uses full planner but drops extra evaluation labels on update. Frozen keeps training joint, reset uses uniform each evaluation window, static first role throughout. All three use fair probes. Shuffle permutes evaluation label roles with registered bits and full planner. NoRead follows blend and stops reading at evaluation.',
 score='Unpaid windows are the 3 positions after each common probe for every strategy. Primary: value higher unpaid hits and total evaluation logical and measured net than each other arm pooled, >=3 sources. Separately require positive conditional unpaid hit differences against fair, masked and frozen integrating only current native grid. Also report paired by source, repetition, order, exposure, Brier, log loss, choice, conditional contrast, expected and actual next hits and costs. No promotion. No iid inference.',
 estimator='On every paid evaluation window of value/fair/reverse, estimate D = current blend-preferred role goal minus other, uninspected. Let p be actual probability of inspecting preferred. If only inspected item is observed, on failure use -1 for preferred and 1 for other. On success use (1-p)*k for preferred and -p*k for other with k=1 at fair else 4/3. When both observed, remove conditional contribution of the two possible singletons from D then divide by actual unconditional probability of seeing both given both labels. Require unbiasedness and max conditional variance <0.41 in every cell for supported p. Only diagnostic. Missing observations invalidate symbol.',
 cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(5):
    raw=(here/f'meta-{i}.json').read_bytes()
    spec['sources'].append(dict(**json.loads(raw)['spec'],hash=hashlib.sha256(raw).hexdigest()))
    for repeat in range(3):
        draws=[[secrets.randbelow(2**48),secrets.randbelow(2**48)] for _ in range(96)]
        coins=[secrets.randbelow(2**48) for _ in range(16)]
        swaps=[secrets.randbelow(2) for _ in range(96)]
        for order in range(2):
            spec['cases'].append(dict(key=secrets.token_hex(8),source=i,repeat=repeat,order=order,
                draws=draws,coins=coins,swaps=swaps))
with (here/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((here/'protocol.json').read_bytes()).hexdigest())
