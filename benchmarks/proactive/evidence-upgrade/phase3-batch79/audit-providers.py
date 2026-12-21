"""Check the complete publication index and optionally the original archive members."""
import argparse
import base64
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile
import urllib.request

here = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
group = parser.add_mutually_exclusive_group()
group.add_argument("--archives", type=Path, help="read the original SHA-512-named tarballs")
group.add_argument("--fetch", action="store_true", help="recheck originals from the registry")
args = parser.parse_args()
stable = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")
for source in sorted((here / "providers").glob("*.json.gz")):
    projected = json.loads(gzip.decompress(source.read_bytes()))
    name = projected["name"]
    raw = gzip.decompress((here / "registry" / (name + "-packument.json.gz")).read_bytes())
    assert hashlib.sha256(raw).hexdigest() == projected["registrySha256"]
    document = json.loads(raw)
    assert document["name"] == name
    versions = document["versions"]
    assert set(versions) == set(projected["index"])
    for version, entry in projected["index"].items():
        expected = {"time": document["time"][version]}
        if stable.fullmatch(version):
            expected.update({k: versions[version]["dist"][k] for k in ("tarball", "integrity")})
        assert entry == expected, (name, version)
    checked = 0
    if args.archives or args.fetch:
        for version, encoded in projected["members"].items():
            item = versions[version]["dist"]
            url = f"https://registry.npmjs.org/{name}/-/{name}-{version}.tgz"
            assert item["tarball"] == url and item["integrity"].startswith("sha512-")
            digest = base64.b64decode(item["integrity"][7:], validate=True)
            if args.archives:
                archive = (args.archives / (digest.hex() + ".tgz")).read_bytes()
            else:
                with urllib.request.urlopen(url, timeout=45) as response:
                    archive = response.read()
            assert hashlib.sha512(archive).digest() == digest
            with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as bundle:
                matches = [m for m in bundle.getmembers() if m.name == "package/package.json"]
                assert len(matches) == 1 and matches[0].isfile()
                payload = bundle.extractfile(matches[0]).read()
            assert base64.b64decode(encoded, validate=True) == payload
            info = json.loads(payload)
            assert (info["name"], info["version"]) == (name, version)
            checked += 1
    print(name, len(versions), "registry entries;", checked, "archive members verified")
