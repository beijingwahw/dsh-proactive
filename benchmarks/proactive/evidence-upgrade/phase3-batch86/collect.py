"""Freeze registry responses and only extract manifest members of integrity-checked archives."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import tempfile
import urllib.request

here = Path(__file__).resolve().parent
repo = here.parents[3]
proto = (here/'protocol.json').read_bytes()
assert hashlib.sha256(proto).hexdigest() == 'a77d3c20356da9df7b0f18e97f1119d0c67899346e60f546f0b603a1d6830a05'
protocol = json.loads(proto)
cache = repo/'.verifier-tmp/batch86-archives'
reader = runpy.run_path(str(repo/'scripts/collect-native-release-weeks.py'))
stable = reader['STABLE']
instant = reader['timestamp']


def freeze(path,raw):
    if path.exists():
        assert gzip.decompress(path.read_bytes()) == raw
    else:
        with path.open('xb') as stream: stream.write(gzip.compress(raw,mtime=0))


def registry(name):
    dest = here/'registries'/(name+'.json.gz')
    if dest.exists():
        raw = gzip.decompress(dest.read_bytes())
    else:
        with urllib.request.urlopen('https://registry.npmjs.org/'+name,timeout=30) as response: raw=response.read()
        assert json.loads(raw)['name']==name
        freeze(dest,raw)
    doc=json.loads(raw)
    return name,{v:(instant(doc['time'][v]),body['dist']) for v,body in doc['versions'].items() if stable.fullmatch(v)}


def calendar(tables):
    streams,wanted={},{}
    for provider,consumers in protocol['streams'].items():
        lo,end=map(instant,(protocol['start'],protocol['end']))
        dates=sorted((t,v) for v,(t,dist) in tables[provider].items() if lo<t<=end)
        windows=[]
        for t,v in dates:
            choices=[]
            for name in consumers:
                eligible=[(stamp,version) for version,(stamp,dist) in tables[name].items() if lo<stamp<=t]
                if eligible:
                    _,version=max(eligible)
                    choices.append([name,version])
                    wanted[name,version]=tables[name][version][1]
            wanted[provider,v]=tables[provider][v][1]
            windows.append(dict(version=v,at=round(t.timestamp()*1000),candidates=choices))
            lo=t
        streams[provider]=windows
    return streams,wanted


def member(item):
    (name,version),dist=item
    url='https://registry.npmjs.org/'+name+'/-/'+name+'-'+version+'.tgz'
    assert dist['tarball']==url
    algorithm,sri=dist['integrity'].split('-',1)
    assert algorithm=='sha512'
    key=base64.b64decode(sri,validate=True).hex()
    archive=cache/(key+'.tgz')
    if not archive.exists():
        npm=Path(os.environ.get('LOCALAPPDATA',''))/'npm-cache/_cacache/content-v2/sha512'
        local=[npm/key[:2]/key[2:4]/key[4:],*cache.parent.glob('batch*-archives/'+archive.name)]
        blob=None
        for f in local:
            if f.is_file():
                candidate=f.read_bytes()
                if hashlib.sha512(candidate).hexdigest()==key:
                    blob=candidate
                    break
        if blob is None:
            for host in ('registry.npmmirror.com','registry.npmjs.org','registry.yarnpkg.com','registry.npmjs.org'):
                try:
                    with urllib.request.urlopen(url.replace('registry.npmjs.org',host),timeout=25) as res: candidate=res.read()
                    if hashlib.sha512(candidate).hexdigest()!=key: raise ValueError('archive digest mismatch')
                    blob=candidate
                    break
                except (OSError,ValueError) as exc: last=exc
            if blob is None: raise RuntimeError(url) from last
        with tempfile.NamedTemporaryFile(dir=cache,delete=False) as f:
            f.write(blob)
        os.replace(f.name,archive)
    _,_,raw=reader['verify_member'](((name),dict(version=version,tarball=url,integrity=dist['integrity'])),cache)
    return name+'@'+version,dict(integrity=dist['integrity'],digest=hashlib.sha256(raw).hexdigest(),
                                 bytes=base64.b64encode(raw).decode())


if __name__=='__main__':
    cache.mkdir(parents=True,exist_ok=True)
    (here/'registries').mkdir(exist_ok=True)
    names=sorted({s for k,v in protocol['streams'].items() for s in [k,*v]})
    with ThreadPoolExecutor(4) as pool: tables=dict(pool.map(registry,names))
    streams,wanted=calendar(tables)
    print('archives',len(wanted),'windows', {k:len(v) for k,v in streams.items()},flush=True)
    with ThreadPoolExecutor(8) as pool: members=dict(pool.map(member,sorted(wanted.items())))
    freeze(here/'inputs.json.gz',json.dumps(dict(streams=streams,members=members),separators=(',',':')).encode())
    print('verified',len(members),'original manifest members')
