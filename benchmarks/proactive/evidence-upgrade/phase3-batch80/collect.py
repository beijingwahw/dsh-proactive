"""Collect verified manifest members. Downloaded project code is never executed."""
import base64
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path

def collect(here, expected_digest):
    repo = here.parents[3]
    spec = importlib.util.spec_from_file_location("npm_weeks", repo / "scripts/collect-native-release-weeks.py")
    reader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reader)
    cache = repo / (".verifier-tmp/"+here.name.removeprefix("phase3-")+"-archives")
    work = repo / (".verifier-tmp/"+here.name.removeprefix("phase3-")+"-weeks")
    inputs = here / "inputs"
    inputs.mkdir(exist_ok=True)
    raw = (here / "protocol.json").read_bytes()
    assert hashlib.sha256(raw).hexdigest() == expected_digest
    protocol = json.loads(raw)
    reader.collect(protocol, work, cache)

    def save(name, raw):
        dest = inputs / (name + ".json.gz")
        if dest.exists():
            assert gzip.decompress(dest.read_bytes()) == raw
        else:
            with dest.open("xb") as stream:
                stream.write(gzip.compress(raw, mtime=0))

    for p in work.glob("*.json"):
        save(p.stem, p.read_bytes())
    catalog = json.loads((work / "release-catalog.json").read_bytes())
    for name in sorted(catalog):
        # Preserve the complete registry version/time/dist projection, including
        # prereleases. The full unmodified responses remain available by digest.
        raw = (cache / (name + "-packument.json")).read_bytes()
        doc = json.loads(raw)
        assert hashlib.sha256(raw).hexdigest() == catalog[name]["registrySha256"]
        projection = {v:[doc["time"][v], b["dist"]["tarball"], b["dist"].get("integrity")]
                      for v,b in doc["versions"].items()}
        save(name+"-index", json.dumps(projection,separators=(",",":")).encode())
    for panel in protocol["panels"]:
        upstream = panel["provider"]
        lo,hi = (reader.timestamp(panel[k]+"T00:00:00Z") for k in ("first","last"))
        selected = [r for r in catalog[upstream]["releases"] if lo < reader.timestamp(r["publishedAt"]) <= hi]
        with ThreadPoolExecutor(max_workers=4) as pool:
            members = {v:base64.b64encode(b).decode() for _,v,b in
                       pool.map(lambda r:reader.verify_member((upstream,r),cache),selected)}
        save(upstream+"-offers", json.dumps(members,separators=(",",":")).encode())
        print(upstream,len(members),flush=True)


if __name__=="__main__":
    collect(Path(__file__).resolve().parent,"0fd8352c1f85b3590a148279408008e279d6cd8a3484b018d710efc2e23537bd")
