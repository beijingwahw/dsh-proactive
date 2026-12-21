"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-evidence.v1',sources=[],train=32,evaluate=64,repeats=3,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 12. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). Both role orders. At least three complete sources to assess primary.',
 arms=['gate','track','blend','masked','frozen','reset','shuffle','static','noRead'],
 policy='Common B126 training except static. Use equal prior B126 blend for forecasts in all updating arms. Evaluation: first of each four windows inspects a fair random role independently of the ensuing native action, except noRead. Retain training winner A on uninspected windows unless current shadow strictly favors B by >1e-12 and pre-action mean capital >=10. Revert when either condition fails. No reset. Quarantine evidence path after missing or stale feedback.',
 evidence='H0: conditional on each history before randomization, A has at least as high success probability as B. Mean of three products, each starting at one. Predictable alternatives are B125 shadow and independent Bernoulli (A,B)=(.3,.7),(.1,.9). When B is not better under alternative, factor 1. Else use observed likelihood ratio to equal margins: fair paid -> split discordance equally; unpaid -> both marginals equal actual action-probability weighted average. Masked uses only the inspected marginal on paid windows. No future or withheld outcomes. Assumes exogenous labels and independent draws, no return guarantees.',
 controls='Track follows shadow without gate. Blend follows B128 fair. Masked uses gate and on paid windows learns and tests on inspected label alone. Frozen keeps training joint. Reset uses uniform each eval window. Static uses first role throughout. Shuffle uses gate with randomized evaluation feedback (joint success bits XOR a registered fair bit per window, no validity claim). NoRead stops reading at evaluation and still uses gate. All share native action draws, independent role draw and training per matched case.',
 score='Primary requires gate strictly better on unpaid hits (last three in each evaluation group) and total evaluation logical and measured net than each other arm pooled, >=3 sources. Require strictly higher conditional unpaid hits than track, masked, frozen and blend integrating the current action only. Report activation, excess hits, loss, Brier, forecasts, costs, by-source, role, run, failure cases. No promotion. Repetitions share tasks. Supplementary fixed-data sensitivity: 256 new paired evaluation tapes per case conditional on same training, logical scores only. Include separate synthetic mechanism test of stationary and reversed regimes.',
 cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(6):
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
