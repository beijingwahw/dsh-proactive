"""Check the weekly census and the original tarball member independently of collection."""
import base64
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path
import tarfile

here=Path(__file__).resolve().parent
protocol=json.loads((here/'protocol.json').read_bytes())
data=json.loads(gzip.decompress((here/'inputs.json.gz').read_bytes()))
spec=importlib.util.spec_from_file_location('weekly_audit',here.parent/'phase3-batch88/audit.py')
weekly=importlib.util.module_from_spec(spec);spec.loader.exec_module(weekly)
weekly.here,weekly.protocol,weekly.data=here,protocol,data
sha=weekly.sha
ms=weekly.ms
unpack=weekly.unpack


def verify(archives=False):
    report=weekly.verify(False)
    if archives:
        for m in data['members'].values():
            alg,sri=m['integrity'].split('-',1);assert alg=='sha512'
            digest=base64.b64decode(sri,validate=True)
            path=here.parents[3]/'.verifier-tmp/batch92-archives'/(digest.hex()+'.tgz')
            assert hashlib.sha512(path.read_bytes()).digest()==digest
            with tarfile.open(path,'r:gz') as tar:
                entries=tar.getmembers()
                names=[x.name.removeprefix('./').rstrip('/') for x in entries]
                roots={name.split('/')[0] for name in names}
                assert len(roots)==1 and next(iter(roots)) not in ('','.','..')
                assert all('..' not in name.split('/') for name in names)
                target=next(iter(roots))+'/package.json'
                items=[x for x,n in zip(entries,names,strict=True) if n==target]
                assert len(items)==1 and items[0].isfile() and tar.extractfile(items[0]).read()==base64.b64decode(m['bytes'],validate=True)
    return report


if __name__=='__main__':print(verify(True))
