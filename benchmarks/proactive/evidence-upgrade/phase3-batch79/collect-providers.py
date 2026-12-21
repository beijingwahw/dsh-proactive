"""Freeze release times and verify actual provider manifests, without installing code."""
import base64
import concurrent.futures
import gzip
import importlib.util
import json
from pathlib import Path
import subprocess

here = Path(__file__).resolve().parent
repo = here.parents[3]
spec = importlib.util.spec_from_file_location("release_reader", repo / "scripts/collect-native-release-weeks.py")
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)
protocol = json.loads((here / "protocol.json").read_bytes())
cache = repo / ".verifier-tmp/batch79-provider-cache"
cache.mkdir(parents=True, exist_ok=True)
dest = here / "providers"
dest.mkdir(exist_ok=True)

def save(name, value):
    blob = gzip.compress(json.dumps(value, separators=(",", ":")).encode(), mtime=0)
    path = dest / (name + ".json.gz")
    if path.exists():
        assert gzip.decompress(path.read_bytes()) == gzip.decompress(blob)
    else:
        with path.open("xb") as output:
            output.write(blob)

def freeze(name):
    catalog = reader.stable_releases(name,cache)
    windows = []
    for panel in protocol["panels"]:
        if panel["provider"] != name:
            continue
        data = json.loads(gzip.decompress((here.parent / panel["file"]).read_bytes()))
        windows.append((reader.timestamp(data["rows"][0]["cutoff"]), reader.timestamp(data["rows"][-1]["cutoff"])))
    selected = [r for r in catalog["releases"] if any(lo < reader.timestamp(r["publishedAt"]) <= hi for lo, hi in windows)]
    members = {}
    for release in selected:
        _, version, raw = reader.verify_member((name,release),cache)
        archive = cache / (base64.b64decode(release["integrity"][7:],validate=True).hex() + ".tgz")
        assert subprocess.check_output(["tar","-xOf",str(archive),"package/package.json"]) == raw
        members[version] = base64.b64encode(raw).decode()
    # Preserve the original complete version/timestamp membership, including
    # prereleases, so an independent reader can check the filtered event set.
    raw = (cache / (name+"-packument.json")).read_bytes()
    registry = here / "registry"
    registry.mkdir(exist_ok=True)
    registry_file = registry / (name+"-packument.json.gz")
    if registry_file.exists():
        assert gzip.decompress(registry_file.read_bytes()) == raw
    else:
        with registry_file.open("xb") as out:
            out.write(gzip.compress(raw,mtime=0))
    packument = json.loads(raw)
    index = {v: {"time":packument["time"][v]} for v in packument["versions"]}
    for r in catalog["releases"]:
        index[r["version"]].update(tarball=r["tarball"],integrity=r["integrity"])
    save(name,dict(name=name,registrySha256=catalog["registrySha256"],index=index,members=members))
    return name,len(selected)

with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
    for name,count in pool.map(freeze,sorted({p["provider"] for p in protocol["panels"]})):
        print(name,count,flush=True)
