"""Freeze complete registry responses as well as the independently audited manifest inputs."""
import gzip
import hashlib
import json
from pathlib import Path
import runpy

here = Path(__file__).resolve().parent
reader = runpy.run_path(str(here.parent / "phase3-batch80/collect.py"))
reader["collect"](here, "163273dcba15638a06677b636a2af01b469edbb06b294d1dc2b76db66446eabc")
registry = here / 'registries'
registry.mkdir(exist_ok=True)
cache = here.parents[3] / '.verifier-tmp/batch85-archives'
catalog = json.loads(gzip.decompress((here/'inputs/release-catalog.json.gz').read_bytes()))
for name, entry in catalog.items():
    raw = (cache/(name+'-packument.json')).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == entry['registrySha256']
    dest = registry/(name+'.json.gz')
    if dest.exists():
        assert gzip.decompress(dest.read_bytes()) == raw
    else:
        with dest.open('xb') as out:
            out.write(gzip.compress(raw,mtime=0))
