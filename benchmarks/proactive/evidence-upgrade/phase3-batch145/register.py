"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-robust.v1',sources=[],train=32,evaluate=64,repeats=2,
 eligibility='Eight previously unused repositories, first two alphabetical history files, >=120 common days through 2026-12-13 UTC. Take latest 104 common up positive-ms dates. Normalize each site by median of first 8, integer floor of ms*1000/median. Require first evaluation date after 2026-10-08. No outcome selection. Both role orders and two common tapes per source. No replacements.',
 arms=['full','pooled','risk','impact','noRead','masked','shuffle','frozen','reset','static'],
 policy='For each four-window block build three contingent plans under the shared mixture. Evaluate the same trees under every retained kernel separately. Pay only for positive minimum net advantage over skipping in work credits (>1e-10). Take larger minimum, split ties within 1e-10 among eligible. No exploration otherwise. Frozen, reset and static use a locked rank. Decision uses past visible labels only.',
 controls='Pooled uses mixture means on identical trees. Risk and impact are legacy paired-horizon.v1, noRead learns with no evaluation inspections. Masked retains only inspected labels at paid opportunities, shuffle permutes role labels with common tape. Frozen stops learning after training, reset clears history at evaluation and each step, static never learns. Same budgets, permissions and world family. No fitted source features.',
 primary='>=4 eligible sources. Full strictly beats each control on common unpaid hits, conditional unpaid hits, logical net and metered net in evaluation. Also strictly better on unpaid hits and logical net vs pooled, risk, frozen, masked and noRead on a majority of sources and every source deletion. Require better mean logical net and unpaid hits vs those five across 16 paired evaluation redraws conditional on native training. No automatic promotion.',
 secondary='Per-source paired differences, cost and worst source loss. Score original four-window net differences vs forced left/right/skip with identical future draws and visible feedback, and compare direction vs pooled. Distinguish model stress floor from actual coverage. No IPS inference for unsupported decisions. No causal claim from timing alone.',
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
