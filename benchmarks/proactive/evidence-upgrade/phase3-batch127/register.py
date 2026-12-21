"""Mechanism experiment on already seen B126 inputs. Do not regenerate."""
from pathlib import Path
import json,hashlib,secrets
here=Path(__file__).resolve().parent
prev=here.parent/'phase3-batch126'
data=(prev/'inputs.json').read_bytes()
cfg=json.loads((prev/'protocol.json').read_bytes())
protocol=dict(version='paired-probe.v1',source=hashlib.sha256(data).hexdigest(),status='seen tasks, new query draws, no promotion',
    arms=['target','uniform','masked'],cap=cfg['cap'],costs=cfg['costs'],
    model='B126 blend and training. Replace evaluation timing and probe identity only. Target and uniform update on all eligible labels. Masked has target timing and drops only extra labels after training.',
    timing='One probe per four evaluation windows. While still available: target 3/4 if mixed preference differs from frozen, 1/8 otherwise, force at fourth. Uniform uses reciprocal remaining. Floor on 48-bit grid. Only on disagreements choose file for purchase by fresh independent fair bit, on agreements inspect mixed preference. Otherwise native order is mixed preference.',
    estimand='Actual paid disagreements only, two file labels fixed before independent probe and action draws, no hidden labels for policy. One-step expected change in net of switching preferred role without a probe, at the current history. Never infer timing with no remaining budget.',
    score='Report number of paid disagreements, complete pairs, audited switch contrast and exact conditional variance of full feedback symbol vs centered first-label estimator, on paid-stratum only. Check all four potential label cells. Also evaluate direct goals, logical and metered net; instruction-level efficiency cannot imply higher return. Compare training, replay counts, native receipts and all probabilities. Require more paid disagreements than uniform, lower worst-conditional variance than centered and higher goals and net vs both controls for joint success. No iid claims.',
    tapes={})
for c in json.loads(data)['cases']:
    protocol['tapes'][c['key']]=[[secrets.randbelow(2**48),secrets.randbelow(2**48)] for _ in range(64)]
with (here/'protocol.json').open('x',encoding='utf8',newline='\n') as f:json.dump(protocol,f,indent=2)
print(hashlib.sha256((here/'protocol.json').read_bytes()).hexdigest())
