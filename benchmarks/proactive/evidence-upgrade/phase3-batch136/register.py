"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-continuation.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 13. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). Both role orders. At least four complete sources to assess primary.',
 arms=['tree','one','open','fair','weak','strong','reverse','masked','frozen','reset','shuffle','static','noRead'],
 policy='B125 training. B130 seven-kernel filter. One paid inspection at first of four, then three unpaid windows. Use stable left and right roles. Compare expected hits inspecting left or right with full conditioning on visible native outcomes after each action. At unpaid nodes follow posterior higher hit probability, tie to training at 1e-12. Tree uses the sum over all four days. Probability of left 7/8 if left score exceeds right by >1e-10, 1/8 if converse, half otherwise. No model changes. Tenant, permissions and caps fixed.',
 controls='One uses paid and next day only. Open uses all four but freezes information after paid day, propagating without later observations only in the search. Fair chooses side at 1/2. Strong and weak prefer the current higher or lower role respectively with probability 7/8. Reverse swaps tree preference. Masked repeats tree search but on a paid day stores only the inspected bit. Frozen trains then holds, reset returns to uniform, static uniform, shuffle permutes visible roles. Frozen, reset, static use fair purchase. Shuffle uses tree. NoRead follows the same online world without evaluation inspections. Paired precommitted draws throughout.',
 score='At least four eligible fresh sources. Primary requires tree strictly above one, open, fair, weak, strong, reverse and noRead in both logical and metered net, also above one, open, fair, weak, strong, reverse, masked, frozen, reset, shuffle on common unpaid hits and conditional unpaid hits integrating each current draw, and above fair in every leave-one-source-out unpaid total. Robustness requires higher mean unpaid hits than fair, strong, weak, one and open in 64 fresh paired evaluation draws with training fixed. At paid nodes replay each alternative role through the next three uninspected actions from that same pre-action history with identical original draws. Report forecast errors, gaps, ties, reversals, exact integrated effects on fixed labels separately. Report failures. No promotion.',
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
