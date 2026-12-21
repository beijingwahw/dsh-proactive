"""Admit a replication panel using only stable release times and public package names."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import runpy

here=Path(__file__).resolve().parent
week=604800000
sha=lambda b:hashlib.sha256(b).hexdigest()
raw=(here/'protocol.json').read_bytes()
assert sha(raw)=='93aad5126d0f9aa0ff7740381d8d0479e1e027ebbac483af5fcdbe68e2d17618'
protocol=json.loads(raw)
prior=here.parent/'phase3-batch97'
assert sha((prior/'protocol.json').read_bytes())==protocol['previousProtocolSha256']
support=runpy.run_path(str(prior/'support.py'))['support']


def ms(instant):
    since=datetime.fromisoformat(instant.replace('Z','+00:00'))-datetime(1970,1,1,tzinfo=timezone.utc)
    return since//timedelta(milliseconds=1)


def encode(obj):
    return (json.dumps(obj,separators=(',',':'),ensure_ascii=False)+'\n').encode()


def freeze(file, raw):
    if file.exists():
        if file.read_bytes()!=raw: raise ValueError('conflicting frozen file: '+str(file))
    else:
        with file.open('xb') as out: out.write(raw)


def build(index):
    providers=protocol['candidates']
    names={name for provider,consumers in providers for name in [provider,*consumers]}
    if set(index)!=names: raise ValueError('incomplete public release index')
    tables={}
    import re
    for name,rows in index.items():
        table=[]
        for row in rows:
            if type(row) is not list or len(row)!=2: raise ValueError('nonpublic release fields')
            v,t=row
            if not isinstance(v,str) or not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)',v) or type(t) is not int:
                raise ValueError('invalid release point')
            table.append((t,v))
        if len({v for _,v in table})!=len(table): raise ValueError('duplicate release')
        tables[name]=sorted(table)
    start,split,end=(ms(protocol[k]) for k in ('start','split','end'))
    dates=list(range(start+week,end+1,week))
    assert dates[-1]==end
    supports,streams={},{}
    for provider,consumers in providers:
        windows=[]
        for at in dates:
            version=max((v for t,v in tables[provider] if t<=at),key=lambda v:tuple(map(int,v.split('.'))))
            candidates=[]
            for name in consumers:
                latest=max(((t,v) for t,v in tables[name] if at-week<t<=at),default=None)
                if latest is not None: candidates.append([name,latest[1]])
            windows.append(dict(at=at,version=version,candidates=candidates))
        bounds=support([dict(at=w['at'],upstreamMajor=int(w['version'].split('.')[0]),offered=len(w['candidates'])) for w in windows],split,end)
        supports[provider]=bounds
        if bounds['meetsNecessarySupport'] and len(streams)<2:
            streams[provider]=windows
    return dict(protocol=sha(raw),index=sha(encode(index)),support=supports,selected=list(streams),
                enough=len(streams)==2,streams=streams)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    index=json.loads((here/'release-times.json').read_bytes())
    output=build(index)
    freeze(here/'admission.json',encode(output))
    print(json.dumps(dict(selected=output['selected'],upperBounds={k:v['optimisticNonoverlapUpperBound'] for k,v in output['support'].items()})))
