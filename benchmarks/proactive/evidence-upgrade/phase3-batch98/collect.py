"""Verify original npm tarballs for the already admitted weeks. No package code runs."""
import base64
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import os
import runpy
import tarfile
import tempfile
from urllib.parse import quote

here=Path(__file__).resolve().parent
index=runpy.run_path(str(here/'fetch-index.py'))
cal=index['calendar']
cache=here.parents[3]/'.verifier-tmp/batch98-archives'
admission=(here/'admission.json').read_bytes()
assert cal['sha'](admission)=='95866ead656492b5e0aa4362627fc7187e706fe9b477bec8f3f9198e85b766e7'
doc=json.loads(admission)
assert doc['enough'] and doc==cal['build'](json.loads((here/'release-times.json').read_bytes()))


def read_manifest(name,version,dist):
    url='https://registry.npmjs.org/'+name+'/-/'+name.split('/')[-1]+'-'+version+'.tgz'
    if dist['tarball']!=url: raise ValueError('unexpected archive URL for '+name+'@'+version)
    algo,sri=dist['integrity'].split('-',1)
    key=base64.b64decode(sri,validate=True)
    if algo!='sha512' or len(key)!=64: raise ValueError('invalid integrity')
    archive=cache/(key.hex()+'.tgz')
    if not archive.exists():
        blob=index['fetch'](url)
        if hashlib.sha512(blob).digest()!=key: raise ValueError('download integrity mismatch')
        with tempfile.NamedTemporaryFile(dir=cache,delete=False) as f: f.write(blob)
        os.replace(f.name,archive)
    blob=archive.read_bytes()
    if hashlib.sha512(blob).digest()!=key: raise ValueError('cached archive integrity mismatch')
    members=[]
    roots=set()
    with tarfile.open(fileobj=io.BytesIO(blob),mode='r|gz') as tar:
        for e in tar:
            p=PurePosixPath(e.name)
            if not p.parts or p.is_absolute() or '..' in p.parts: raise ValueError('invalid archive path')
            roots.add(p.parts[0])
            if len(p.parts)==2 and p.name=='package.json':
                if not e.isfile() or not 0<e.size<=65536: raise ValueError('invalid manifest')
                members.append(tar.extractfile(e).read())
    if len(roots)!=1 or len(members)!=1: raise ValueError('ambiguous archive '+url)
    raw=members[0]
    manifest=json.loads(raw)
    if (manifest['name'],manifest['version'])!=(name,version): raise ValueError('manifest identity mismatch')
    return name+'@'+version,dict(integrity=dist['integrity'],digest=cal['sha'](raw),bytes=base64.b64encode(raw).decode())


def collect():
    cache.mkdir(exist_ok=True,parents=True)
    refs=set()
    for provider,rows in doc['streams'].items():
        for w in rows:
            refs.add((provider,w['version']))
            refs.update(map(tuple,w['candidates']))
    dists={}
    for name in sorted({n for n,v in refs}):
        file=here/'registries'/(quote(name,safe='')+'.json.gz')
        package=json.loads(gzip.decompress(file.read_bytes()))
        assert package['name']==name
        for n,v in refs:
            if n==name: dists[n,v]=package['versions'][v]['dist']
    print('scheduled',len(refs),'unique original manifests',flush=True)
    def verify(item):
        (n,v),d=item
        return read_manifest(n,v,d)
    with ThreadPoolExecutor(8) as pool: members=dict(pool.map(verify,sorted(dists.items())))
    raw=cal['encode'](dict(streams=doc['streams'],members=members))
    target=here/'inputs.json.gz'
    if target.exists(): assert gzip.decompress(target.read_bytes())==raw
    else: cal['freeze'](target,gzip.compress(raw,mtime=0))
    print('verified',len(members),'input digest',cal['sha'](target.read_bytes()))


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    collect()
