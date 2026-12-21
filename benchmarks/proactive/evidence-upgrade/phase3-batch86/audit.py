"""Independent census of every release window; archive verification never imports package code."""
import base64
from datetime import datetime
import gzip
import hashlib
import json
from pathlib import Path
import re
import tarfile

here=Path(__file__).resolve().parent
protocol=json.loads((here/'protocol.json').read_bytes())
data=json.loads(gzip.decompress((here/'inputs.json.gz').read_bytes()))
canonical=re.compile(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)')
sha=lambda raw:hashlib.sha256(raw).hexdigest()
instant=lambda t: datetime.fromisoformat(t.replace('Z','+00:00'))
ms=lambda t: round(t.timestamp()*1000)
unpack=lambda f:json.loads(gzip.decompress(f.read_bytes()))


def verify(archives=False):
    tables={}
    wanted={}
    for provider,names in protocol['streams'].items():
        for name in [provider,*names]:
            doc=unpack(here/'registries'/(name+'.json.gz'))
            assert doc['name']==name
            tables[name]=sorted((instant(doc['time'][v]),v,meta['dist']) for v,meta in doc['versions'].items() if canonical.fullmatch(v))
        left=instant(protocol['start'])
        end=instant(protocol['end'])
        expected=[]
        for t,v,dist in tables[provider]:
            if not instant(protocol['start'])<t<=end: continue
            wanted[provider+'@'+v]=dist
            choices=[]
            for name in names:
                within=[item for item in tables[name] if left<item[0]<=t]
                if within:
                    _,candidate,source=within[-1]
                    choices.append([name,candidate])
                    wanted[name+'@'+candidate]=source
            expected.append(dict(version=v,at=ms(t),candidates=choices))
            left=t
        assert data['streams'][provider]==expected
    assert set(wanted)==set(data['members'])
    for key,dist in wanted.items():
        name,version=key.split('@')
        assert dist['tarball']==f'https://registry.npmjs.org/{name}/-/{name}-{version}.tgz'
        m=data['members'][key]
        assert m['integrity']==dist['integrity']
        raw=base64.b64decode(m['bytes'],validate=True)
        assert 0<len(raw)<=65536 and sha(raw)==m['digest']
        parsed=json.loads(raw)
        assert (parsed['name'],parsed['version'])==(name,version)
        if archives:
            alg,sri=m['integrity'].split('-',1)
            assert alg=='sha512'
            digest=base64.b64decode(sri,validate=True)
            path=here.parents[3]/'.verifier-tmp/batch86-archives'/(digest.hex()+'.tgz')
            assert hashlib.sha512(path.read_bytes()).digest()==digest
            with tarfile.open(path,'r:gz') as archive:
                matches=[member for member in archive if member.name=='package/package.json']
                assert len(matches)==1 and matches[0].isfile() and matches[0].size==len(raw)
                assert archive.extractfile(matches[0]).read()==raw
    return dict(registries=len(tables),archives=len(wanted),windows=sum(map(len,data['streams'].values())))


if __name__=='__main__':print(verify(True))
