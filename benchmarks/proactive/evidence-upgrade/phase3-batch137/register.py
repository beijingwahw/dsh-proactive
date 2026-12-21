"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-reserve.v1',sources=[],train=32,evaluate=64,repeats=4,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 13. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). Both role orders. At least four complete sources to assess primary.',
 arms=['reserve','fifo','fixed','adapt','masked','frozen','reset','shuffle','static','noRead'],
 policy='Use original training, B130 seven-kernel posterior and one fair paid read per four eval tasks. Four randomized phases per source crossed with both role orders, same independent tapes across phase and order within source. Compare unpaid proposals to frozen training rank. A departure risks one of four loss units. Charge only departures that are not verified hits. No replenishment. Abstain once exhausted. This certificate assumes the same exogenous files, same paid choices and same native action draws for the frozen comparator. No cost or remote guarantee.',
 allocation='Use training reference as posterior tie-break at 1e-12. Model gap in expected native hits and probability of a miss are fixed before choice. Under iid sampling from the last 16 unpaid opportunities, including declines and zero offers for agreements, use backward recursion to estimate marginal future value of the last unit, horizon all remaining unpaid evaluation windows. Empty sample yields zero. Allow departure only if predicted gain minus probability of miss times marginal value exceeds 1e-12. No future tasks or realized draws as inputs.',
 controls='FIFO takes all proposals while funded. Fixed uses gain > 0.1 times miss plus 1e-12. Adapt takes every proposal without reserve. Masked withholds extra paid labels. Shuffle permutes feedback. NoRead skips eval reads. Those three use reserve. Frozen holds training, reset and static use uniform. Paid windows excluded identically across arms for subsequent hits.',
 score='Minimum four eligible sources. Deterministic certificate for reserve, fifo, fixed, masked, shuffle, noRead vs same-schedule frozen unpaid prefix on the original tape, all phases and 64 new paired draw tapes. Utility requires reserve strictly above frozen, adapt, fifo, fixed, masked, shuffle, reset, static, noRead on pooled common unpaid hits and conditional unpaid hits and above frozen, adapt, fifo, fixed in both net measures. Require positive unpaid advantage over frozen for every phase and every leave-one-source-out pool and above frozen, adapt, fifo, fixed in the mean of 64 paired draws overall and above frozen at every phase on average. Report cap failures, opportunity and prediction errors separately. No promotion.',
 cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(8):
    raw=(here/f'meta-{i}.json').read_bytes()
    spec['sources'].append(dict(**json.loads(raw)['spec'],hash=hashlib.sha256(raw).hexdigest()))
    phases=secrets.SystemRandom().sample(range(4),4)
    draws=[[secrets.randbelow(2**48),secrets.randbelow(2**48)] for _ in range(96)]
    coins=[secrets.randbelow(2**48) for _ in range(16)]
    swaps=[secrets.randbelow(2) for _ in range(96)]
    for repeat,phase in enumerate(phases):
        for order in range(2):
            spec['cases'].append(dict(key=secrets.token_hex(8),source=i,repeat=repeat,order=order,phase=phase,
                draws=draws,coins=coins,swaps=swaps))
with (here/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((here/'protocol.json').read_bytes()).hexdigest())
