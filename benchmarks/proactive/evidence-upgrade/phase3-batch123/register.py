"""One frozen transfer check. Only the source metadata were examined before registration."""
from fit import HERE, learn
import json
from secrets import randbelow, token_hex

s={"repo":"openfoodfacts/openfoodfacts-upptime","ref":"a610e03e92217e369bcac666984058bf83755c12","sites":["analytics-platform","api-v2","api-v3"],"pages":[1,2,3],"window":100,"until":"2026-12-12"}
spec=dict(version='margin-response.v1',train=8,evaluate=16,model=learn(),source=s,
    tasks='Latest 160 shared UTC dates in 2026 with up status and positive ms. Five nonoverlapping blocks x 3 site pairs x 2 orders. Scale each site by preceding 8-date median. One common prior and one final action draw per window.',
    costs=dict(success=10,plan=.2,logicalWait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
    budget=dict(reads=1,actions=24,tokens=0,cpuMs=30000,wallMs=60000,credits=64),
    arms=['active','masked','passive','immediate','omit','first','binary','frozen','reset','shuffled','static','responsive'],
    policy='Two-file response. Compare inspect s0 or s1 and then greedy action vs waiting with the original action. Value all remaining tasks with post-read posterior, bilinear 65x65 independent two-class grid, action exploration 0.10. Optimal stopping within this approximation. Include never buying. Break target ties by inspecting preferred arm. 1e-12 tolerance. No claim of return guarantee.',
    controls='Same fee, same action but no added measurement after purchase for masked and omit. Immediate and omit buy on immediate gross rescue only. First is B122 locked nonpreferred read. Binary is B122 binary. Passive is the matching full four-bin forecast with no query. Frozen, reset, shuffled and static are B122 controls. Responsive is B120 immediate audit with guard.',
    primary='Require more goals and positive total metered net vs passive and masked, strictly positive post-purchase goals vs both. Match acquisitions and current actions with masked. Report exact measurement, downstream loss, orders and block deletions. Do not substitute any exploratory test.',
    promotion='Also require positive goals and net vs all controls and net vs passive and masked for every block deletion and order. No automatic promotion. No IID claims.',
    cases=[])
for i in range(5):
    for pair in ([0,1],[0,2],[1,2]):
        d=[[randbelow(2**48),randbelow(2**48)] for _ in range(24)]
        for order in range(2):
            spec['cases'].append(dict(key=token_hex(8),pair=pair,order=order,block=i,draws=d,scale='median',cohort='timeout-median'))
with (HERE/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
