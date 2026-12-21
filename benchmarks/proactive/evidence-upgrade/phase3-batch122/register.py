"""One frozen transfer check. Only the source metadata were examined before registration."""
from fit import HERE, learn
import json
from secrets import randbelow, token_hex

s={"repo":"abpframework/abpio-status","ref":"8ae6875101bfec1d4f969e1c07db285adf029932","sites":["abp-io","demo-abp-io","nuget-abp-io"],"pages":[1,2,3],"window":100,"until":"2026-12-12"}
spec=dict(version='margin-probe.v1',train=8,evaluate=16,model=learn(),source=s,
    tasks='Latest 160 shared UTC dates in 2026 with up status and positive ms. Five nonoverlapping blocks x 3 site pairs x 2 orders. Scale each site by preceding 8-date median. One common prior and one final action draw per window.',
    costs=dict(success=10,plan=.2,logicalWait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
    budget=dict(reads=1,actions=24,tokens=0,cpuMs=30000,wallMs=60000,credits=64),
    arms=['active','masked','passive','first','binary','frozen','reset','shuffled','static','responsive'],
    policy='Lock the current action law. Compare two successor greedy forecasts with vs without the additional inspected bin. Independent balanced, static binary latent classes with four outcome bins. Buy the largest positive advantage after 0.4 price. No option value for waiting. Never buy on the last task.',
    evidence='Only projections of verified chosen and additional matching inspection bytes. Exact configured schema and valid nonnegative measurement required. Unknowns skipped. One unobserved sample contributes no likelihood.',
    controls='Masked pays without using extra information. Passive learns without reading. First inspects the nonpreferred file at window 8. Binary merges the bins at the acceptance threshold. Frozen stops the domain and margin learner at training, reset reverts both each task, shuffled sends evaluation outcomes to opposite scope. Static uses original fixed training predictor. Responsive is the B120 learned immediate audit with four-window guard.',
    primary='Positive verified goal and metered net deltas vs passive and masked, zero immediate redirects and no prefix mismatches through purchase. Count misses, unchanged decisions, and losses. Report both orders and block deletions.',
    promotion='In addition require better metered net and goal count vs all controls, positive net gain vs passive in each block deletion and better prior Brier vs passive. No automatic promotion or claims of IID tasks.',
    cases=[])
for i in range(5):
    for pair in ([0,1],[0,2],[1,2]):
        d=[[randbelow(2**48),randbelow(2**48)] for _ in range(24)]
        for order in range(2):
            spec['cases'].append(dict(key=token_hex(8),pair=pair,order=order,block=i,draws=d,scale='median',cohort='timeout-median'))
with (HERE/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
