"""Apply the registered weekly calendar using the original batch88 reader unchanged."""
import hashlib
import importlib.util
import json
from pathlib import Path

here=Path(__file__).resolve().parent
protocol=(here/'protocol.json').read_bytes()
assert hashlib.sha256(protocol).hexdigest()=='da4151dd0714407beaf0c081a9dd6eecc33fd01d84c78387b80a55a219838c9a'
spec=importlib.util.spec_from_file_location('weekly_reader',here.parent/'phase3-batch88/collect.py')
weekly=importlib.util.module_from_spec(spec)
spec.loader.exec_module(weekly)
weekly.here=weekly.reader.here=here
weekly.protocol=json.loads(protocol)
weekly.reader.cache=here.parents[3]/'.verifier-tmp/batch91-archives'

if __name__=='__main__':weekly.collect()
