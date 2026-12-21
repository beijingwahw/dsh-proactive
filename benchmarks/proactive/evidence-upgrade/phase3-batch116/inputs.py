"""Derive opaque windows from the frozen protocol and dated measurements."""
from source import HERE, observations, series, protocol, PROTOCOL
import json
import hashlib

spec = protocol()
samples = observations(spec['source'])
arms = [spec['candidate'],*spec['controls']]
trace = dict(protocol=PROTOCOL, arms=arms, train=spec['train'], evaluate=spec['evaluate'], budget=spec['budget'],
    cases=[dict(key=c['key'], draws=c['draws'], values=series(c,samples)) for c in spec['cases']])
with (HERE/'inputs.json').open('x', encoding='utf8', newline='\n') as f:
    json.dump(trace, f, separators=(',',':'))
print(hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest())
