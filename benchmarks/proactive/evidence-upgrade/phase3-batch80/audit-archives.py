"""Check original registries and the independently extracted bytes of every selected revision."""
from base64 import b64decode
from hashlib import sha256,sha512
import gzip
import json
from pathlib import Path
import subprocess
import sys

here=Path(sys.argv[2]).resolve() if len(sys.argv)>2 else Path(__file__).resolve().parent
cache=Path(sys.argv[1]) if len(sys.argv)>1 else here.parents[3]/".verifier-tmp/batch80-archives"
load=lambda name: json.loads(gzip.decompress((here/"inputs"/(name+".json.gz")).read_bytes()))
catalog=load("release-catalog")
wanted={}
registry_count=0
for name,entry in catalog.items():
    raw=(cache/(name+"-packument.json")).read_bytes()
    assert sha256(raw).hexdigest()==entry["registrySha256"]
    doc=json.loads(raw)
    projected=load(name+"-index")
    assert projected=={v:[doc["time"][v],b["dist"]["tarball"],b["dist"].get("integrity")] for v,b in doc["versions"].items()}
    registry_count+=len(projected)
for p in json.loads((here/"protocol.json").read_bytes())["panels"]:
    data=load(p["id"])
    for row in data["rows"]:
        for item,digest in zip(row["sources"],row["blobs"]):
            key=(item["name"],item["version"])
            payload=b64decode(data["blobs"][digest],validate=True)
            assert sha256(payload).hexdigest()==digest
            assert wanted.setdefault(key,(item["integrity"],payload))==(item["integrity"],payload)
    index=load(p["provider"]+"-index")
    for v,raw in load(p["provider"]+"-offers").items():
        key=(p["provider"],v)
        pair=(index[v][2],b64decode(raw,validate=True))
        assert wanted.setdefault(key,pair)==pair
for (name,v),(sri,manifest) in wanted.items():
    assert sri.startswith("sha512-")
    digest=b64decode(sri[7:],validate=True)
    archive=cache/(digest.hex()+".tgz")
    assert sha512(archive.read_bytes()).digest()==digest
    actual=subprocess.check_output(["tar","-xOf",str(archive),"package/package.json"])
    assert actual==manifest
    doc=json.loads(actual)
    assert (doc["name"],doc["version"])==(name,v)
print(json.dumps(dict(packages=len(catalog),registryEntries=registry_count,uniqueArchives=len(wanted))))
