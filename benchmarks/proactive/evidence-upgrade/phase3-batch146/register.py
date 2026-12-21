"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-review.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='Twelve unused repos. B145 dates and first two history files, same normalization and cutoff, no replacements. Both role orders and two independent tapes, same draws within a pair.',
 arms=['review','free','once','fixed','shuffle','online','reset','static'],
 policy='Training role fair from independent prior draw, action epsilon-uniform-48. See only the selected outcome. After 32 commits, optionally reveal opposite labels from pinned host revisions. Exchangeable 75-cell stay posterior. Select earliest unreviewed examples by observed (role,label) stratum. Bellman compare stopping, depth one or depth two terminal improvement, 64 future decisions with epsilon law, 0.4 work credits per read. Replan after each reveal, cap 8, tolerance 1e-10 and earliest tie. Then lock the preferred role (left if within 1e-12), no evaluation reads. No free future labels during planning.',
 controls='Free stops at 0. Once uses repeated depth 1. Fixed buys 0,4,...,28. Shuffle permutes only the acquired bits among actual review positions. Online starts with the same reviews then updates on each visible execution. Static never learns. Reset discards training and resets to uniform each step. All access to outcomes is replay on fixed exogenous file revisions. Training outcomes, actions, draws and all training costs except supplementary reads matched exactly.',
 primary='At least 5 eligible sources. Mean review minus free in deployment net (10.5*hits - 2.2*64 - .4*reads) and exactly integrated deployment net both positive. Integrated advantage positive on strict majority of sources and every source omission. Additionally strictly positive integrated gains vs fixed, once and static. Fail closed. No promotion even on pass.',
 secondary='Score single native review against independent offline controls on frozen tasks. Compare exact expectation for locked decisions only. Report paired ranks, time-forward joint log loss, all source means and counterexamples. Compare predictions vs realized forced-stop marginal gains. No inference of statistical significance, production or counterfactual CPU advantage.',
 cap=dict(actions=96,reads=8,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(12):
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
