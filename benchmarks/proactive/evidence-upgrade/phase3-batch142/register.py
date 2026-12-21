"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-horizon.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 13. Latest 104 shared healthy (status up, positive ms) days on last UTC publication. First eight normalize floor 1000 times ms over site median. Exclude insufficient days and first evaluation day on or before Oct 8. All seven metadata candidates before the API cutoff. Both role orders. At least four complete sources for primary.',
 arms=['horizon','short','impact','acquire','myopic','tree','fair','noRead','masked','shuffle','frozen','reset','static'],
 policy='At t=0,16,32,48 of evaluation, buy and choose eligible roles exactly as impact (four-window net>1e-10), except when both eligible choose by signed predicted unpaid hit difference, left minus right, near plus tail. Ties within 1e-10 split. Reserve 1/16 for each option and 13/16 for winners. At t+4,+8,+12 always use impact on each branch own observations. Other windows have no inspection and use the native randomized greedy law. Score original forecasts for the 3 unpaid actions on lags 1..3 and 9 on 5..15 excluding multiples of 4, separately. No extrapolation beyond 16.',
 training='Use B139 corpus 51 sources through 2026-10-08, 8 normalization, 12 warmup with standard filter and read every fourth, then both first reads followed by impact on each history over 16 windows, 4 SHAKE tapes and two orders per source. Targets sum of differences in conditional unpaid success probabilities separately at near and tail, integrate action only for current payoff, same draws for feedback. Fit each by zero-intercept ridge on antisymmetric features divided by RMS floored at .0001. Mean squared loss plus squared standardized coefficients. Features in order: differences in pass, absolute deviation from .5, change probability, future, lag-1 expected success, pass gap times average pass minus .5, change gap times average pass minus .5. Round coefficients to 12 decimal places. Freeze fit before retrieval.',
 controls='Short uses the near model alone with the same eligibility and continuation. Impact chooses greater change probability among positive net reads throughout. Acquire maximizes four-window net, myopic immediate net, tree and fair always buy. Masked and shuffle alter horizon feedback, frozen, reset and static disable updating at evaluation and use myopic. All B141 controls unchanged. NoRead disables evaluation reads. Same model, actions, caps, tapes and permission. No new tools.',
 audit='Independently force both inspections from each horizon decision prefix and continue impact conditional on each new history. Score saved near, tail and total contrast against actual conditional contrasts. Check chosen path. IPS at horizon starts only, conditional on logged contexts with common impact continuation. No full-policy inference. No automatic promotion.',
 score='At least four complete sources. Horizon strictly better than every control on pooled common unpaid hits, integrated one-step conditional unpaid hits, logical net, measured net and average unpaid hits and logical net over 16 held-training paired SHAKE redraws. Also beat frozen, impact and short on unpaid hits at strict majority of sources and every leave-one-out. Require tail MSE below zero-prediction MSE and total MSE below near-only on observed horizon prefixes. Redraws are simulated sensitivity only.',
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
