"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-contrast.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 13. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). Both role orders. At least three complete sources to assess primary.',
 arms=['minimax','prior','legacy','average','guard','adapt','masked','frozen','reset','shuffle','static','noRead','adaptNone'],
 policy='B125 training, B130 adaptive world, B132 matched fair-role inspections on first day every four. Target gap right minus left. On a valid purchase, equal pair zero, discordant pair signed b, lone successful inspection signed a, lone unsuccessful signed -b with right positive. H=native keep probability on success, a=1/(1+sqrt(2-H)), b=(2-H*a)/(2-H). Use scaled strong Brier aggregation for squared contrast loss (radius b) of training and online gaps, initial equal weights. Gap sign with tie to training at 1e-12 decides on free days. Do not impute unavailable labels.',
 controls='Prior chooses symmetric unbiased coefficients minimizing second moment under the one-step world forecast (radius 2). Legacy uses B127 half singleton estimator (radius 1.5). Average fixes arithmetic midpoint of training and online forecasts. Guard repeats B132, adapt follows online, frozen holds trained forecast. Masked uses only fair inspection on read days and centered unit sample (radius 1). Shuffle permutes visible roles and contrast sign with registered bits in evaluation. Reset and static use uniform. NoRead runs minimax without eval inspections, adaptNone follows online without them. Identical paired draws.',
 score='Primary requires all three complete sources and minimax strictly above frozen, adapt, guard, prior, legacy, average, masked, reset, shuffle, static, noRead and adaptNone on total metered and logical net. Also higher free hits, free expected hits integrating only current action, and lower full-label mean squared gap error vs frozen and adapt. Leave-one-source-out free hits strictly above frozen and adapt. Robustness requires higher mean free hits than frozen, guard, legacy and adapt at each of four purchase offsets in 64 paired evaluation draws per case. Test estimator bias and variance on all cells, cumulative realized proxy loss bound on each prefix independently. Mechanism tests separate. No promotion.',
 cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(3):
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
