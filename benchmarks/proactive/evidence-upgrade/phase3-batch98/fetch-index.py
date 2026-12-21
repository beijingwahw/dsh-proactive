"""Trusted publication index projector. Only the time index reaches panel selection."""
from concurrent.futures import ThreadPoolExecutor
import gzip
import json
from pathlib import Path
import re
import runpy
import time
from urllib.parse import quote
from urllib.request import urlopen

here=Path(__file__).resolve().parent
calendar=runpy.run_path(str(here/'admit.py'))
protocol=calendar['protocol']
registry=here/'registries'


def fetch(url):
    for attempt in range(3):
        try:
            with urlopen(url,timeout=40) as response: return response.read()
        except OSError:
            if attempt==2: raise
            time.sleep(1+attempt)


def project(name):
    key=quote(name,safe='')
    f=registry/(key+'.json.gz')
    if not f.exists():
        raw=fetch('https://registry.npmjs.org/'+key)
        if json.loads(raw)['name']!=name: raise ValueError('registry package mismatch')
        calendar['freeze'](f,gzip.compress(raw,mtime=0))
    doc=json.loads(gzip.decompress(f.read_bytes()))
    assert doc['name']==name
    stable=re.compile(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)')
    end=calendar['ms'](protocol['end'])
    times=[]
    for v in sorted(doc['versions']):
        if stable.fullmatch(v):
            t=calendar['ms'](doc['time'][v])
            if t<=end: times.append([v,t])
    return name,times


if __name__=='__main__':
    registry.mkdir(exist_ok=True)
    names=sorted({n for provider,consumers in protocol['candidates'] for n in [provider,*consumers]})
    with ThreadPoolExecutor(4) as pool: table=dict(pool.map(project,names))
    calendar['freeze'](here/'release-times.json',calendar['encode'](table))
    print('public package time indices',len(table))
