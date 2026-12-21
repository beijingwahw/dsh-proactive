"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-transfer-price.v1',sources=[],train=32,evaluate=64,repeats=4,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 13. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). First evaluation day strictly after 2026-09-30. Both role orders. At least four complete sources to assess primary.',
 arms=['transfer','pooled','global','swappedPrice','fixed','reserve','adapt','masked','frozen','reset','shuffle','static','noRead'],
 policy='B137 schedule, caps, training, 4-unit pathwise loss budget. Price a proposed departure depending on whether its sign has at least 2/3 posterior weight (with tolerance 1e-12) across the seven B130 kernel forecasts. Each component votes for the rival if its predicted hit probability beats the frozen role by more than 1e-12. Conditional price pair ordered weak, strong. Accept only if expected extra hits minus price times miss probability exceeds 1e-12 and balance positive. No new model calls or permissions.',
 fit='Use all 45 eligible archived pairs from batches 128 through 134, 136, 137. Only earliest 28 of their archived 104 valid dates, ending no later than 2026-09-30. First 8 for scale, next 8 cheap training with standard kernel, last 12 simulate seven-kernel learning. Mirror roles, all phases, four SHAKE256 tapes per source, 4 units, same fair audit and same draw law. Candidate price grid [0,0.05,0.1,0.2,0.4,1] squared. Maximize mean across sources of clipped per-source average integrated unpaid gain relative to frozen, clipped at +/-1 per 9 unpaid tasks. Tie at 1e-10 rounded objective then closest L1 distance to price 0.1, then lexicographically increasing. Pooled uses unclipped, global uses clipped but constant price. Freeze winners before obtaining evaluation response values.',
 controls='Swap learned price branches for swappedPrice, fixed and reserve as B137. Adapt unconstrained. Masked, shuffle and noRead use transfer with the B137 alterations. Frozen holds after training. Static never updates, reset uniform. NoRead skips eval reads. Common unpaid subset identical. No training identifier or hidden feature permitted. Record support in each price branch.',
 score='Minimum four fresh eligible sources. Transfer must beat fixed, reserve, pooled, global, swappedPrice, adapt, masked, frozen, reset, shuffle, noRead, static on pooled unpaid and same-history conditional unpaid hits. Must beat fixed, reserve, adapt and frozen on both net measures, and on mean unpaid hits over 64 paired redraws. Require positive transfer minus frozen by phase, every leave-one-source-out and in a strict majority of sources on original and mean redraw. Record ties and losses and max deficit. Same cap on every unpaid prefix as B137 for guarded arms, same schedule comparator for noRead. No promotion.',
 cap=dict(actions=96,reads=24,tokens=0,cpuMs=90000,wallMs=180000,credits=320),
 costs=dict(benefit=10,plan=.2,wait=.1,action=1,verify=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001),
 cases=[])
for i in range(7):
    raw=(here/f'meta-{i}.json').read_bytes()
    spec['sources'].append(dict(**json.loads(raw)['spec'],hash=hashlib.sha256(raw).hexdigest()))
    phases=secrets.SystemRandom().sample(range(4),4)
    draws=[[secrets.randbelow(2**48),secrets.randbelow(2**48)] for _ in range(96)]
    coins=[secrets.randbelow(2**48) for _ in range(16)]
    swaps=[secrets.randbelow(2) for _ in range(96)]
    for repeat,phase in enumerate(phases):
        for order in range(2):
            spec['cases'].append(dict(key=secrets.token_hex(8),source=i,repeat=repeat,order=order,phase=phase,
                draws=draws,coins=coins,swaps=swaps))
with (here/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(spec,f,indent=2)
print(hashlib.sha256((here/'protocol.json').read_bytes()).hexdigest())
