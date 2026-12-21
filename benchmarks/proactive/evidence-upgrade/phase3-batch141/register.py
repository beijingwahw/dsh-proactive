"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-acquisition.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 13. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). First evaluation day strictly after 2026-10-08. Both role orders. At least four complete sources to assess primary.',
 arms=['acquire','myopic','impact','tree','entropy','fair','uniform','noRead','masked','shuffle','frozen','reset','static'],
 policy='One acquisition opportunity per four-window block, then three unpaid greedy decisions. Price 0.4. Evaluate none and inspecting either role using the seven-kernel forecast and the exact native action law. Maximize expected four-window hit improvement times 10.5 less price, skip if neither net exceeds 1e-10. Role tie within 1e-10 splits exploitation equally. At each opportunity reserve 1/16 probability for each of three options and allocate remaining 13/16 to winners. Record probability of at least one later action change under shared exogenous outcomes and shared native draws. Do not count the current action in this probability.',
 controls='Myopic chooses on immediate net, impact prefers higher change probability among positive-net inspections, tree uses B136 four-step direction with 7/8 and always buys, entropy always buys nearer marginal to 0.5 with 7/8, fair always buys uniformly, uniform skips with 1/4 otherwise fair. NoRead disables evaluation purchases. Masked omits extra label, shuffle swaps feedback, both use full-model acquisition score before the ablation. Frozen, reset, static score direct net only because they will not change order from feedback. Shared host uniforms, mirrored orders and two independent tapes per source. Same four-window quota for every arm.',
 audit='Action-change event on last three windows compared with no purchase under common draws; compare saved probabilities against zero and constant 0.5 Brier. Score four-window paired gains on fixed external revisions, direct and future separately. Observed-feedback IPS compares only single-block acquisition laws conditional on actual acquire histories with shared continuation; no full policy inference. No automatic promotion.',
 score='At least four eligible sources. Acquire must strictly beat each other arm on pooled common unpaid hits, integrated one-step conditional unpaid hits, logical net, measured net and average unpaid hits and logical net over 16 held-training paired SHAKE redraws. Also beat frozen and myopic on unpaid hits at strict majority of sources and every leave-one-out, and forecast change Brier better than zero and 0.5. Simulated evaluation tapes only, not new sources. Freeze before fetching latency values.',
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
