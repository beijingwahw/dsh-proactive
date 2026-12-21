"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
count=len(list(here.glob('meta-*.json')))
assert count==11
spec=dict(version='paired-direction.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='Previously unused repositories screened using metadata only. First two alphabetical history files, latest 104 common healthy dates by 2026-12-13 UTC. Normalize by the first 8 medians as B147. First evaluation after 2026-10-08. Two role orders and two common tapes per source. No replacements.',
 arms=['active','free','fair','frozen','masked','shuffle','static','reset','reverse'],
 policy='B139 October empirical symmetric joint prior. LOO hazard. At 32,36,...92 price the 3 possible actions conditional on only what native inspection and action reveal. After the first action freeze priority for three more actions. All filters still receive verified outcomes. Exploration probability by action = (2,12,2)/16 for positive net and preferred left, reversed for preferred right. Tie uses (2,7,7)/16. Non-positive uses (12,2,2)/16. 48 bit coins shared by order. Multiplicity by action and source reported, no replacing failed sources.',
 controls='Free uses execution-only feedback. Fair splits direction equally on positive gain. Reverse swaps direction. Masked ignores paid evidence during updates. Shuffle swaps roles of feedback. Frozen stops after training. Static and reset share initial prior. All paths get identical random training order and native action draws. No extra training acquisitions.',
 primary='At least 5 eligible repositories. Active must beat free, fair, frozen and masked in follow-up hits (3 non-probe windows per block), logical and metered net. Active beats free in follow-up hits in a strict majority of sources and after deleting any one source. Beats shuffle, reset, static and reverse on follow-up hits. 64 common redraw means must be positive on follow-up hits and logical net against free, fair, frozen and masked. No automatic promotion.',
 secondary='Report primary signs on subset without ambiguous or shared monitored host names relative to B139 and B149. Identify local current rescue, 3 follow-up hits and later tasks by paired forks. Local target IPS needs known p, ESS>=30, weights<=8 and full support. Fixed history only. No overall advantage via local IPS. Include all zero and negative results.',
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
