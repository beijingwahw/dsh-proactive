"""Rebuild the weekly choice sets from complete registry responses and verify the archive members."""
import base64
from datetime import datetime,timedelta
import gzip
import hashlib
import json
from pathlib import Path
import re
import tarfile

here=Path(__file__).resolve().parent
unpack=lambda f:json.loads(gzip.decompress(f.read_bytes()))
protocol=json.loads((here/'protocol.json').read_bytes())
data=unpack(here/'inputs.json.gz')
instant=lambda s:datetime.fromisoformat(s.replace('Z','+00:00'))
ms=lambda s:round(instant(s).timestamp()*1000)
week=7*86400000
stable=re.compile(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)')
sha=lambda raw:hashlib.sha256(raw).hexdigest()


def verify(archives=False):
    regs={p.name[:-8]:unpack(p) for p in (here/'registries').glob('*.json.gz')}
    required={name for provider,names in protocol['streams'].items() for name in [provider,*names]}
    assert required==set(regs)
    wanted={}
    start,end=ms(protocol['start']),ms(protocol['end'])
    for provider,names in protocol['streams'].items():
        dates=list(range(start+week,end+1,week))
        assert dates[-1]==end
        def ordered(name):
            reg=regs[name];assert reg['name']==name
            return sorted((instant(reg['time'][v]),v) for v in reg['versions'] if stable.fullmatch(v))
        upstream=ordered(provider)
        per_week={at:[] for at in dates}
        for name in names:
            selections={}
            for t,v in ordered(name):
                at=t.timestamp()*1000
                if start<at<=end:
                    # First closing Sunday at or after publication. Iteration is chronological so later overrides earlier.
                    cutoff=next(d for d in dates if at<=d)
                    selections[cutoff]=v
            for cutoff,v in selections.items():per_week[cutoff].append([name,v])
        rows=data['streams'][provider]
        assert len(rows)==len(dates)
        for row,at in zip(rows,dates):
            up=max((v for t,v in upstream if t.timestamp()*1000<=at),key=lambda v:tuple(map(int,v.split('.'))))
            assert row==dict(at=at,version=up,candidates=per_week[at])
            for name,v in [[provider,up],*row['candidates']]:
                wanted[name+'@'+v]=regs[name]['versions'][v]['dist']
    assert set(data['members'])==set(wanted)
    for key,m in data['members'].items():
        name,v=key.split('@')
        assert wanted[key]['tarball']==f'https://registry.npmjs.org/{name}/-/{name}-{v}.tgz'
        assert wanted[key]['integrity']==m['integrity']
        raw=base64.b64decode(m['bytes'],validate=True);doc=json.loads(raw)
        assert sha(raw)==m['digest'] and 0<len(raw)<=65536
        assert (doc['name'],doc['version'])==(name,v)
        if archives:
            alg,sri=m['integrity'].split('-',1);assert alg=='sha512'
            digest=base64.b64decode(sri,validate=True)
            archive=here.parents[3]/'.verifier-tmp/batch88-archives'/(digest.hex()+'.tgz')
            assert hashlib.sha512(archive.read_bytes()).digest()==digest
            with tarfile.open(archive,'r:gz') as tar:
                matches=[item for item in tar if item.name=='package/package.json']
                assert len(matches)==1 and matches[0].isfile() and tar.extractfile(matches[0]).read()==raw
    return dict(registries=len(regs),members=len(wanted),weeksPerStream=len(dates))


if __name__=='__main__':print(verify(True))
