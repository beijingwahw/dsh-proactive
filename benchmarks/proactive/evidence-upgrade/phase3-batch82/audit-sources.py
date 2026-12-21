"""Verify the frozen original registry bytes and re-extract each immutable tar member."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import json
from pathlib import Path
import runpy
import subprocess
import sys

here=Path(__file__).resolve().parent
repo=here.parents[3]
parser=argparse.ArgumentParser()
parser.add_argument("--study",type=Path,default=here)
parser.add_argument("--cache",type=Path)
parser.add_argument("--fetch-missing",action="store_true",help="fetch missing archives from their original immutable registry URLs")
args=parser.parse_args()
here=args.study.resolve()
cache=(args.cache or repo/(".verifier-tmp/"+here.name.removeprefix("phase3-")+"-archives")).resolve()
cache.mkdir(parents=True,exist_ok=True)
load=lambda name:json.loads(gzip.decompress((here/"inputs"/(name+".json.gz")).read_bytes()))
catalog=load("release-catalog")
for name,entry in catalog.items():
    original=gzip.decompress((here/"registries"/(name+".json.gz")).read_bytes())
    assert hashlib.sha256(original).hexdigest()==entry["registrySha256"]
    cached=cache/(name+"-packument.json")
    if cached.exists():
        assert cached.read_bytes()==original
    else:
        with cached.open("xb") as f:
            f.write(original)
wanted={}
for panel in json.loads((here/"protocol.json").read_bytes())["panels"]:
    for row in load(panel["id"])["rows"]:
        for release in row["sources"]:
            wanted[release["name"],release["version"]]=release
    provider=panel["provider"]
    offers=load(provider+"-offers")
    for release in catalog[provider]["releases"]:
        if release["version"] in offers:
            wanted[provider,release["version"]]=release
if args.fetch_missing:
    verify=runpy.run_path(str(repo/"scripts/collect-native-release-weeks.py"))["verify_member"]
    def fetch(item):
        (name,version),release=item
        algorithm,sri=release["integrity"].split("-",1)
        assert algorithm=="sha512"
        archive=cache/(base64.b64decode(sri,validate=True).hex()+".tgz")
        if not archive.exists():
            verify((name,release),cache)
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(fetch,wanted.items()))
subprocess.run([sys.executable,str(here.parent/"phase3-batch80/audit-archives.py"),str(cache),str(here)],check=True)
