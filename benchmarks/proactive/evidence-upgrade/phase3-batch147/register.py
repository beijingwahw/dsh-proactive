"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-drift.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='10 new repositories. Same selection, cutoff and normalization as B146. First two history sites, 104 common healthy dates through 2026-12-13. Evaluation after 2026-10-08. Both role orders and two common tapes per source. No replacements.',
 arms=['full','free','fixed','stationary','binary','frozen','reset','shuffle','static'],
 policy='Fair training ordering. Native epsilon actions. Only after verified action and every fourth window at 31,35,...91, choose whether to acquire the opposite current revision. Update using permitted values only. Lock next four ranks. Commit to the best single role by sum of four predicted pass probabilities, tie left within 1e-12. Compare expected four-action value under stop and conditional observation. Buy iff predicted incremental work credits exceed 0.4 by more than 1e-10. Uniform time within block, no action before original receipt. Fit emissions and hazard prior on B139 historical training dates only.',
 controls='Free identical updating but no purchase. Fixed purchases all. Stationary restricts hazard to zero. Binary hides distance from threshold. Frozen locks the training cut forecast and rank, never reads. Reset clears every window, static skips learning, both no reads. Shuffle randomly exchanges feedback roles using independent bits after each execution, including training. All use the same 96 action draws, costs, permissions, and 16 read allowance. Only full and free run native tools. Other arms and same-prefix interventions reconstructed on fixed exogenous files.',
 primary='At least five independent repositories. Full strictly beats free on total deployment hits, logical and metered net after all purchases, and on logical net in a majority of sources and every source deletion. Full also strictly beats frozen, static, reset, shuffle, stationary and fixed on logical net. Require positive mean logical net over free and frozen on 64 common redraws including training. No automatic promotion.',
 secondary='Compare exact conditional four-window treatment vs skip at full prefixes, predictions vs zero, forced choice vs fixed, joint time-forward log loss and source contrasts. Compare free vs frozen, report role reversal at training cut vs evaluation. No claim about policies with unsupported logged actions. No independent sample claim for redraws or orders.',
 cap=dict(actions=96,reads=16,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(10):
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
