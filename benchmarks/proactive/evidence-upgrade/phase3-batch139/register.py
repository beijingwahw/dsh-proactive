"""Write once on metadata only, before retrieval of response values."""
import json,hashlib,secrets
from pathlib import Path
here=Path(__file__).resolve().parent
spec=dict(version='paired-advantage.v1',sources=[],train=32,evaluate=64,repeats=4,
 eligibility='First two alphabetic history YAML files. >=120 common dates in 2026 index through Dec 13. Latest 104 shared healthy (status up, positive ms) days on last UTC publication; publish failures and exclude insufficient sources. First eight normalize (floor 1000 times ms over site median). First evaluation day strictly after 2026-10-08. Both role orders. At least four complete sources to assess primary.',
 arms=['calibrated','now','ignoreCost','pooled','fixed','transfer','reserve','adapt','masked','frozen','reset','shuffle','static','noRead'],
 policy='Freeze a 6-cell table for the value of departing from training rank. B137 phase, four loss units and native draws. Only on rival proposals with credit. Bin by forecast unpaid advantage (<.05, <.15, larger with 1e-12 tolerance) and whether the stay kernel agrees strictly with rival. Support >=6 distinct sources. Use worst source-mean total after deleting any one supporting source. Accept only if >1e-12.',
 fit='51 eligible archive pairs B128..134 and B136..138, first 36 healthy dates ending by Oct 8 2026. 8 for scale, 12 track, 16 adaptive, 2 paired SHAKE tapes per source, mirrored orders, all phases. Log rival proposals on fixed .10 guarded paths with credit and 3 future windows. For each, integrate immediate hit contrast over native law, and replay the next 3 steps of fixed .10 with the same draws from three states: reference feedback unchanged quota, rival feedback unchanged quota, rival feedback actual debit. Record differences of integrated unpaid hits (feedback and credit) separately. Uniform average within each source then across supporting sources. Freeze before fetching test values.',
 controls='Now only immediate, ignoreCost immediate + feedback, pooled ordinary source mean total. All use same support floor. Other variants use B138 baselines. Masked, shuffle, noRead on calibrated. Common paid schedule except noRead. Fixed and transfer prices as B138.',
 score='At least 4 eligible sources. Require calibrated strictly higher pooled common unpaid hits, integrated common unpaid hits and mean of 64 paired redraws than each other arm. Require both full net measures better than fixed, reserve, transfer, adapt and frozen. Original and mean redraw must beat frozen at each phase, each leave-one-source-out and strict majority of sources. Four-unit prefix cap for guarded arms, same-schedule comparator for noRead. Record failures. No promotion.',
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
