"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-retention.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 12. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). Both role orders. At least five complete sources to assess primary.',
 arms=['adapt','rates','track','masked','frozen','reset','shuffle','static','noRead'],
 policy='B125 common training except static. Start evaluation from the same 75-cell posterior. Adapt uses a uniform mixture of seven fixed dynamics. Stay, B125 full refresh with probability 1/24, fast full refresh with probability 1/4, common level refresh conditional on signed gap with probability 1/4, role 0 or 1 refresh conditional on other marginal and dependence index each with probability 1/4, transpose marginals with probability 1/8. After each result reweight by the prequential probability of all visible bits marginalizing unknowns then propagate each posterior once. Missing or stale feedback -> no likelihood update, advance time. On no-inspection windows choose higher mixed marginal with 1e-12 tie to training winner. At the first of every four evaluation windows buy an inspection of a fair random role, use native redirect rule. Roles remain stable within a series. No test threshold.',
 controls='Rates restricts mixture to first three dynamics. Track uses only B125 dynamics, direct online rank with tie to role 0 as B129 track. Masked learns only fair inspection on read windows. Frozen uses training forecasts. Static and reset keep uniform during evaluation and first role. Shuffle permutes observed label role assignment with registered fair bits. NoRead stops inspections at evaluation. All controls use matched native draws and budget caps.',
 score='Precommit primary: >=5 complete sources, adapt strictly above each other strategy on last three positions per group hits and all evaluation logical and metered net, and conditional later hits integrating only current native sampling above rates, track, frozen, masked. Robustness additionally requires strictly positive later hits over track and frozen leaving out any one source. Include by-source, order, repeat, per-mode log losses on full and observed symbols, Brier, exact visible-label mixture log loss regret identity, cost and failures. No promotion. Sensitivity fixes training and repeats 256 paired evaluation draws per case, reuses registered role shuffles. Report separately. Mechanism tests on controlled changes separate from registered sources.',
 cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(8):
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
