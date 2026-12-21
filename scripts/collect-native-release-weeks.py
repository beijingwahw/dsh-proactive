"""Construct a calendar panel from verified npm release archives, without installing packages."""
import argparse
import base64
import concurrent.futures
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
from urllib.parse import urlparse

STABLE = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")


def download(url, target):
    if target.exists():
        return
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as f:
        part = Path(f.name)
    try:
        subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location", "--compressed",
                        "--retry", "2", "--connect-timeout", "10", "--max-time", "120",
                        "-o", str(part), url], check=True)
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)


def stable_releases(name, cache):
    file = cache / (name + "-packument.json")
    download("https://registry.npmjs.org/" + name, file)
    raw = file.read_bytes()
    data = json.loads(raw)
    assert data["name"] == name
    releases = []
    for version, body in data["versions"].items():
        match = STABLE.fullmatch(version)
        if not match:
            continue
        dist = body["dist"]
        releases.append({"version": version, "publishedAt": data["time"][version],
                         "tarball": dist["tarball"], "integrity": dist.get("integrity")})
    releases.sort(key=lambda r: tuple(map(int, r["version"].split("."))))
    return {"registrySha256": hashlib.sha256(raw).hexdigest(), "releases": releases}


def timestamp(text):
    value = datetime.fromisoformat(text.replace("Z", "+00:00"))
    assert value.utcoffset() is not None
    return value


def verify_member(item, cache):
    name, release = item
    url = urlparse(release["tarball"])
    assert url.scheme == "https" and url.netloc == "registry.npmjs.org"
    assert url.path == "/" + name + "/-/" + name + "-" + release["version"] + ".tgz"
    digest_name, expected = release["integrity"].split("-", 1)
    assert digest_name == "sha512"
    digest = base64.b64decode(expected, validate=True)
    assert len(digest) == 64
    archive = cache / (digest.hex() + ".tgz")
    download(release["tarball"], archive)
    with archive.open("rb") as stream:
        assert hashlib.file_digest(stream, "sha512").digest() == digest
    member = None
    with tarfile.open(archive, "r|gz") as pack:
        for entry in pack:
            if entry.name != "package/package.json":
                continue
            assert member is None and entry.isfile() and entry.size <= 65536
            member = pack.extractfile(entry).read()
            assert len(member) == entry.size
    assert member is not None
    manifest = json.loads(member)
    assert manifest["name"] == name and manifest["version"] == release["version"]
    return name, release["version"], member


def collect(protocol, output, cache):
    assert protocol["sourceKind"] == "npm-release-weeks.v1"
    cache.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    panels_names = {}
    for panel in protocol["panels"]:
        names = []
        for path in panel["paths"]:
            match = re.fullmatch(r"([a-z0-9][a-z0-9_-]*)/package\.json", path)
            assert match, "expected an unscoped package manifest"
            names.append(match[1])
        assert len(names) == len(set(names)) == 2
        panels_names[panel["id"]] = names
    packages = sorted({n for names in panels_names.values() for n in names})
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        catalog = dict(zip(packages, pool.map(lambda name: stable_releases(name, cache), packages)))
    wanted, panels = {}, []
    for panel in protocol["panels"]:
        start, end = (date.fromisoformat(panel[x]) for x in ("first", "last"))
        assert start.weekday() == end.weekday() == 6 and (end-start).days == 7*panel["parents"]
        rows = []
        for i in range(panel["parents"]+1):
            day = start + timedelta(weeks=i)
            at = datetime.combine(day, datetime.min.time(), tzinfo=timezone.utc)
            row = {"id":"week-"+day.isoformat(), "previousId":rows[-1]["id"] if rows else None,
                   "cutoff":at.isoformat(), "sources":[], "blobs":[]}
            for name in panels_names[panel["id"]]:
                # Versions are sorted by semantic version. Future releases never qualify.
                chosen = next(r for r in reversed(catalog[name]["releases"]) if timestamp(r["publishedAt"]) <= at)
                row["sources"].append({"name": name, **chosen})
                wanted[name, chosen["version"]] = (name, chosen)
            rows.append(row)
        assert rows[-1]["id"] == panel["tip"]
        panels.append((panel, rows))
    print(json.dumps({"scheduledPanels":len(panels), "uniqueArchives":len(wanted)}),flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        verified = {(name,v):b for name,v,b in pool.map(lambda item: verify_member(item,cache), wanted.values())}
    def write(name, data):
        dest=output/name
        content=json.dumps(data,separators=(",",":")).encode()
        if dest.exists():
            assert dest.read_bytes()==content, "existing study input differs"
        else:
            with dest.open("xb") as f:
                f.write(content)
    write("release-catalog.json",catalog)
    for panel,rows in panels:
        blobs={}
        for row in rows:
            for source in row["sources"]:
                b=verified[source["name"],source["version"]]
                oid=hashlib.sha256(b).hexdigest()
                row["blobs"].append(oid)
                blobs[oid]=base64.b64encode(b).decode()
        write(panel["id"]+".json",{"kind":protocol["sourceKind"],"panel":panel["id"],"tip":panel["tip"],
              "paths":panel["paths"],"rows":rows,"blobs":blobs})
        print(json.dumps({"panel":panel["id"],"snapshots":len(rows),"blobs":len(blobs)}),flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("protocol",type=Path)
    p.add_argument("output",type=Path)
    p.add_argument("cache",type=Path,help="dedicated directory holding the original registry responses and tarballs")
    args=p.parse_args()
    collect(json.loads(args.protocol.read_bytes()),args.output,args.cache)
