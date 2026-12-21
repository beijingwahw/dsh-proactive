"""Audit the registry projection and re-extract shipped manifests using system tar."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import subprocess


def check(directory, cache):
    catalog = json.loads((directory / "release-catalog.json").read_bytes())
    for name, frozen in catalog.items():
        source = (cache / (name + "-packument.json")).read_bytes()
        assert hashlib.sha256(source).hexdigest() == frozen["registrySha256"]
        registry = json.loads(source)
        releases = {x["version"]:x for x in frozen["releases"]}
        stable = {k for k in registry["versions"] if len(k.split("."))==3 and
                  all(p.isascii() and p.isdigit() and str(int(p))==p for p in k.split("."))}
        assert set(releases)==stable
        for v,item in releases.items():
            meta = registry["versions"][v]["dist"]
            assert [item["publishedAt"],item["tarball"],item["integrity"]]==[registry["time"][v],meta["tarball"],meta.get("integrity")]
    seen = {}
    snaps = 0
    for path in sorted(directory.glob("weekly-*.json")):
        data = json.loads(path.read_bytes())
        for row in data["rows"]:
            snaps += 1
            for s,blob in zip(row["sources"],row["blobs"],strict=True):
                digest = base64.b64decode(s["integrity"].removeprefix("sha512-"),validate=True).hex()
                key=(s["name"],s["version"],digest)
                if key not in seen:
                    archive=cache/(digest+".tgz")
                    with archive.open("rb") as f:
                        assert hashlib.file_digest(f,"sha512").hexdigest()==digest
                    raw=subprocess.check_output(["tar","-xOf",str(archive),"package/package.json"])
                    assert len(raw)<=65536
                    seen[key]=raw
                assert seen[key]==base64.b64decode(data["blobs"][blob],validate=True)
    assert snaps and seen
    return {"snapshots":snaps,"uniqueVerifiedArchives":len(seen),"verifiedInputs":2*snaps,
            "catalogEntries":{n:len(r["releases"]) for n,r in catalog.items()}}


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    for arg in ["inputs","cache","report"]:
        p.add_argument(arg,type=Path)
    a=p.parse_args()
    result=check(a.inputs,a.cache)
    with a.report.open("x") as f:
        json.dump(result,f,indent=2)
    print(json.dumps(result))
