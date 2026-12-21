"""Check archived input/build provenance, the public-only calendar, and all three independent outputs."""
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile

here=Path(__file__).resolve().parent
repo=here.parents[3]
sha=lambda raw:hashlib.sha256(raw).hexdigest()


def verify():
    bindings=json.loads((here/'binding.json').read_bytes())
    for key,value in bindings.items():
        assert sha((repo/key).read_bytes())==value,key
    previous=json.loads((here.parent/'phase3-batch96/binding.json').read_bytes())
    with tarfile.open(here/'previous-sources.tar.gz','r:gz') as archive:
        for key,digest in previous.items():
            if sha((repo/key).read_bytes())!=digest:
                assert sha(archive.extractfile(key).read())==digest,key
    inputs=json.loads(gzip.decompress((here/'inputs.json.gz').read_bytes()))
    public=json.loads((here/'public-calendar.json').read_bytes())
    assert public['streams']=={provider:[dict(at=w['at'],upstreamMajor=int(w['version'].split('.')[0]),
        offered=len(w['candidates'])) for w in windows] for provider,windows in inputs['streams'].items()}
    assert public['cutoff']==1704585600000 and all(ws[-1]['at']==public['end'] for ws in inputs['streams'].values())
    for script,report,extra in [('grade.py','results.json',[]),('diagnose.py','diagnostics.json',[]),
                                ('support.py','support.json',[here/'public-calendar.json'])]:
        actual=json.loads(subprocess.check_output([sys.executable,'-B',str(here/script),*map(str,extra)]))
        assert actual==json.loads((here/report).read_bytes()),report
    print('passed: B96 and B97 bindings, cohort calendar, independent returns, interventions and support')


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    verify()
