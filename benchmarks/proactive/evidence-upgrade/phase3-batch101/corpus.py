"""Select both panels on release metadata, then collect only the admitted immutable members."""
import base64
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import json
from pathlib import Path
import re
import runpy
import tarfile
from pathlib import PurePosixPath
from urllib.parse import quote

here=Path(__file__).resolve().parent
old=here.parent/'phase3-batch98'
base=runpy.run_path(str(old/'collect.py'))
cal=base['cal']
raw=(here/'protocol.json').read_bytes()
assert cal['sha'](raw)=='47a162deef6684098e38f5dee285ad00584e65224e2848969c9e70ffd07cf269'
protocol=json.loads(raw)
week=604800000
split=cal['ms'](protocol['split'])


def metadata(directory=here, study=protocol):
    target=directory/'registry-index.json.gz'
    if target.exists(): return json.loads(gzip.decompress(target.read_bytes()))
    names=sorted({n for p,names in study['primary'].items() for n in [p,*names]})
    end=cal['ms'](study['lastWeek'])
    def fetch(name):
        doc=json.loads(base['index']['fetch']('https://registry.npmjs.org/'+quote(name,safe='')))
        assert doc['name']==name
        rows=[]
        for v,package in doc['versions'].items():
            if not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)',v): continue
            t=cal['ms'](doc['time'][v])
            if t<=end:
                dist=package['dist']
                rows.append([t,v,dist.get('integrity'),dist['tarball']])
        return name,sorted(rows)
    with ThreadPoolExecutor(4) as pool: index=dict(pool.map(fetch,names))
    cal['freeze'](target,gzip.compress(cal['encode'](index),mtime=0))
    return index


def streams_from(times, study=protocol):
    streams={}
    for provider,names in study['primary'].items():
        windows=[]
        for at in range(cal['ms'](study['firstWeek']),cal['ms'](study['lastWeek'])+1,week):
            upstream=max((v for t,v in times[provider] if t<=at),key=lambda v:tuple(map(int,v.split('.'))))
            refs=[]
            for n in names:
                recent=[(t,v) for t,v in times[n] if at-week<t<=at]
                if recent: refs.append([n,max(recent)[1]])
            windows.append(dict(at=at,version=upstream,candidates=refs))
        streams[provider]=windows
    return streams


def collect(directory=here, study=protocol):
    index=metadata(directory, study)
    streams=streams_from({n:[(t,v) for t,v,_,_ in rows] for n,rows in index.items()}, study)
    cal['freeze'](directory/'calendar.json.gz',gzip.compress(cal['encode'](streams),mtime=0))
    refs=sorted({(n,v) for windows in streams.values() for w in windows for n,v in w['candidates']})
    print('Locked providers and offered members',list(streams),len(refs),flush=True)
    lookup={(n,v):dict(integrity=sri,tarball=url) for n,rows in index.items() for _,v,sri,url in rows}
    base['cache'].mkdir(parents=True,exist_ok=True)
    def member(ref): return base['read_manifest'](*ref,lookup[ref])
    with ThreadPoolExecutor(8) as pool: members=dict(pool.map(member,refs))
    packed=gzip.compress(cal['encode'](dict(streams=streams,members=members)),mtime=0)
    cal['freeze'](directory/'inputs.json.gz',packed)
    cal['freeze'](directory/'input.sha256',(hashlib.sha256(packed).hexdigest()+'\n').encode())
    print('Verified original members',len(members))


def audit(archives=False, directory=here, study=protocol):
    index=json.loads(gzip.decompress((directory/'registry-index.json.gz').read_bytes()))
    streams=streams_from({n:[(t,v) for t,v,_,_ in rows] for n,rows in index.items()}, study)
    assert streams==json.loads(gzip.decompress((directory/'calendar.json.gz').read_bytes()))
    packed=(directory/'inputs.json.gz').read_bytes()
    assert cal['sha'](packed)==(directory/'input.sha256').read_text().strip()
    data=json.loads(gzip.decompress(packed))
    assert data['streams']==streams
    refs={(n,v) for windows in streams.values() for w in windows for n,v in w['candidates']}
    assert {n+'@'+v for n,v in refs}==set(data['members'])
    dist={(n,v):(sri,url) for n,rows in index.items() for t,v,sri,url in rows}
    for n,v in refs:
        member=data['members'][n+'@'+v];sri,url=dist[n,v]
        raw=base64.b64decode(member['bytes'],validate=True)
        assert cal['sha'](raw)==member['digest'] and sri==member['integrity'] and sri.startswith('sha512-')
        assert url=='https://registry.npmjs.org/'+n+'/-/'+n.split('/')[-1]+'-'+v+'.tgz'
        obj=json.loads(raw);assert (obj['name'],obj['version'])==(n,v)
        if archives:
            digest=base64.b64decode(sri[7:],validate=True)
            with (base['cache']/(digest.hex()+'.tgz')).open('rb') as f:
                assert hashlib.file_digest(f,'sha512').digest()==digest
                f.seek(0)
                with tarfile.open(fileobj=f,mode='r:gz') as tar:
                    entries=[e for e in tar if len(PurePosixPath(e.name).parts)==2 and PurePosixPath(e.name).name=='package.json']
                    assert len(entries)==1 and entries[0].isfile() and tar.extractfile(entries[0]).read()==raw
    return len(refs)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    import sys
    if '--audit' in sys.argv: print('Verified archives',audit(archives=True))
    else: collect()
