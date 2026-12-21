"""Cross-check the published corpus against frozen registry metadata and optionally all original tarballs."""
import base64
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import sys
import tarfile
from urllib.parse import quote
from corpus import here, prior, public_streams, sha


def audit(archives=False):
    packed=(here/'inputs.json.gz').read_bytes()
    assert sha(packed)==(here/'input.sha256').read_text().strip()
    data=json.loads(gzip.decompress(packed))
    streams=public_streams()
    assert data['streams']==streams
    refs={(n,v) for windows in streams.values() for w in windows for n,v in w['candidates']}
    assert set(data['members'])=={n+'@'+v for n,v in refs}
    index={}
    for n in sorted({n for n,v in refs}):
        registry=json.loads(gzip.decompress((prior/'registries'/(quote(n,safe='')+'.json.gz')).read_bytes()))
        assert n==registry['name']
        index[n]={v:registry['versions'][v]['dist'] for name,v in refs if name==n}
    for n,v in sorted(refs):
        m=data['members'][n+'@'+v]; dist=index[n][v]; raw=base64.b64decode(m['bytes'],validate=True)
        assert m['digest']==sha(raw) and dist['integrity']==m['integrity'] and m['integrity'].startswith('sha512-')
        assert dist['tarball']=='https://registry.npmjs.org/'+n+'/-/'+n.split('/')[-1]+'-'+v+'.tgz'
        manifest=json.loads(raw); assert manifest['name']==n and manifest['version']==v
        if archives:
            key=base64.b64decode(m['integrity'][7:],validate=True)
            archive=here.parents[3]/'.verifier-tmp/batch98-archives'/(key.hex()+'.tgz')
            with archive.open('rb') as source:
                assert hashlib.file_digest(source,'sha512').digest()==key
                source.seek(0)
                with tarfile.open(fileobj=source,mode='r:gz') as package:
                    members=[e for e in package if len(PurePosixPath(e.name).parts)==2 and PurePosixPath(e.name).name=='package.json']
                    assert len(members)==1 and members[0].isfile() and members[0].size==len(raw)
                    assert package.extractfile(members[0]).read()==raw
    return len(refs)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print('verified manifests:',audit('--archives' in sys.argv))
