"""Use the verified B92 single-root archive collector and independent calendar auditor."""
import hashlib
import importlib.util
import json
from pathlib import Path

here = Path(__file__).resolve().parent
raw = (here/'protocol.json').read_bytes()
assert hashlib.sha256(raw).hexdigest() == '8eb9bcdb45a8ed4bf77c35de5ea5bfe926b82e82793d39a4cd76b077ae2fa6d2'
protocol = json.loads(raw)


def prior(batch, file):
    spec = importlib.util.spec_from_file_location(file+str(batch), here.parent/f'phase3-batch{batch}'/(file+'.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def collect():
    source = prior(92,'collect')
    weekly = source.weekly
    weekly.here = weekly.reader.here = here
    weekly.protocol = protocol
    weekly.reader.reader['verify_member'] = source.verified_member
    weekly.collect()


def auditor():
    source = prior(92,'audit')
    data = source.unpack(here/'inputs.json.gz')
    for mod in (source, source.weekly):
        mod.here, mod.protocol, mod.data = here, protocol, data
    return source


if __name__=='__main__':
    import sys
    if sys.argv[1:] == ['collect']:collect()
    elif sys.argv[1:] == ['audit']:print(auditor().verify(True))
    else:raise SystemExit('choose collect or audit')
