"""Apply the registered weekly calendar using the original batch88 reader unchanged."""
import hashlib
import importlib.util
import json
from pathlib import Path

here=Path(__file__).resolve().parent
protocol=(here/'protocol.json').read_bytes()
assert hashlib.sha256(protocol).hexdigest()=='6a5be391dcf34df4265d2b6a960ac55806262c796c14e21f622fb84de2cfa7fb'
spec=importlib.util.spec_from_file_location('weekly_reader',here.parent/'phase3-batch88/collect.py')
weekly=importlib.util.module_from_spec(spec)
spec.loader.exec_module(weekly)
weekly.here=weekly.reader.here=here
weekly.protocol=json.loads(protocol)
weekly.reader.cache=here.parents[3]/'.verifier-tmp/batch90-archives'

if __name__=='__main__':weekly.collect()
