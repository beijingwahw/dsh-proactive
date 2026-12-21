"""Admit one calendar before fetching any manifest members."""
from collections import defaultdict
import gzip
import json
from pathlib import Path
import runpy
import sys
from preflight import evaluate,week

here = Path(__file__).resolve().parent
common = runpy.run_path(str(here/'archive.py'))['common']
directory = here/'replication'
raw = (here/'replication-design.json').read_bytes()
assert common['cal']['sha'](raw) == '8abae68fa4c9248c3d841f461be4b1c0bda5a625a5d11579dd0d86070452d516'
design = json.loads(raw)


def admit(index):
    # Only (time, version) leaves the registry projector.
    times = {n:[(t,v) for t,v,_,_ in rows] for n,rows in index.items()}
    streams = common['streams_from'](times,design)
    split = common['split']
    feasibility = evaluate(streams,split)
    candidates,accepted = {},[]
    for p,windows in sorted(streams.items()):
        lines = defaultdict(lambda:[[],[]])
        for w in windows:
            for n,v in w['candidates']:
                major = v.split('.')[0]
                if major == w['version'].split('.')[0] and v != w['version']:
                    lines[n,major][int(w['at']>split)].append(w['at'])
        qualified = [(n,m) for (n,m),phases in sorted(lines.items()) if all(ws and max(ws)-min(ws)>=8*week for ws in phases)]
        enough = len({n for n,_ in qualified})>=2 and feasibility[p]['maxDiscoveries']>=2
        if enough:
            accepted.append(p)
        candidates[p] = dict(qualifies=enough,qualifiedLines=[list(k) for k in qualified],preflight=feasibility[p])
    return dict(selected=accepted[:1],candidates=candidates)


def audit():
    index = json.loads(gzip.decompress((directory/'registry-index.json.gz').read_bytes()))
    result = admit(index)
    assert result == json.loads((directory/'admission.json').read_bytes())
    study = {**design,'primary':{p:design['primary'][p] for p in result['selected']}}
    return common['audit'](False,directory,study) if study['primary'] else 0


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    directory.mkdir(exist_ok=True)
    index = common['metadata'](directory,design)
    result = admit(index)
    common['cal']['freeze'](directory/'admission.json',(json.dumps(result,indent=2)+'\n').encode())
    print('Admitted from release metadata:',result['selected'],flush=True)
    study = {**design,'primary':{p:design['primary'][p] for p in result['selected']}}
    if study['primary']:
        if sys.argv[1:] == ['--audit']:
            print('Verified archives',common['audit'](True,directory,study))
        elif not sys.argv[1:]:
            common['collect'](directory,study)
        else: raise ValueError('usage: replicate.py [--audit]')
