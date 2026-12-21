"""Apply the registered weekly calendar using the original batch88 reader unchanged."""
import base64
import tarfile
import hashlib
import importlib.util
import json
from pathlib import Path, PurePosixPath

here=Path(__file__).resolve().parent
protocol=(here/'protocol.json').read_bytes()
assert hashlib.sha256(protocol).hexdigest()=='469a0d422b55d71052a439e0d0e8ac61b8b573af8c8b7789c03b54bba51b68d7'
spec=importlib.util.spec_from_file_location('weekly_reader',here.parent/'phase3-batch88/collect.py')
weekly=importlib.util.module_from_spec(spec)
spec.loader.exec_module(weekly)
weekly.here=weekly.reader.here=here
weekly.protocol=json.loads(protocol)
weekly.reader.cache=here.parents[3]/'.verifier-tmp/batch92-archives'

def verified_member(item, cache):
    name, release = item
    version = release['version']
    assert release['tarball'] == f'https://registry.npmjs.org/{name}/-/{name}-{version}.tgz'
    algo, encoded = release['integrity'].split('-', 1)
    digest = base64.b64decode(encoded, validate=True)
    assert algo == 'sha512' and len(digest) == 64
    archive = cache/(digest.hex()+'.tgz')
    with archive.open('rb') as stream:
        assert hashlib.file_digest(stream, 'sha512').digest() == digest
    roots, manifests = set(), []
    with tarfile.open(archive, 'r|gz') as tar:
        for entry in tar:
            path = PurePosixPath(entry.name)
            assert path.parts and not path.is_absolute() and '..' not in path.parts
            roots.add(path.parts[0])
            if len(path.parts) == 2 and path.name == 'package.json':
                assert entry.isfile() and 0 < entry.size <= 65536
                manifests.append(tar.extractfile(entry).read())
    assert len(roots) == len(manifests) == 1
    raw = manifests[0]
    doc = json.loads(raw)
    assert (doc['name'], doc['version']) == (name, version)
    return name, version, raw


if __name__=='__main__':
    weekly.reader.reader['verify_member'] = verified_member
    weekly.collect()
