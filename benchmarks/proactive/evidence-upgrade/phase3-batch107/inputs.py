"""Derive opaque windows from the frozen protocol and dated measurements."""
from source import HERE, observations, series, protocol, PROTOCOL
import json
import hashlib

spec = protocol()
samples = observations(spec['source'])
raw = (HERE/'diagnostics.json').read_bytes()
assert hashlib.sha256(raw).hexdigest() == 'b510f430b0976ef14a63a05aca9bfb517c361b23da713dfac5633e93f71814ef'
arms = [spec['candidate'],*spec['controls'],*json.loads(raw)['additionalControls']]
trace = dict(protocol=PROTOCOL, arms=arms, train=spec['train'], evaluate=spec['evaluate'], budget=spec['budget'],
    cases=[dict(key=c['key'], draws=c['draws'], values=series(c,samples)) for c in spec['cases']])
with (HERE/'inputs.json').open('x', encoding='utf8', newline='\n') as f:
    json.dump(trace, f, separators=(',',':'))
print(hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest())
