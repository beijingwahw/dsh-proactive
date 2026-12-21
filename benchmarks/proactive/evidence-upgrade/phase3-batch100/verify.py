"""Verify frozen inputs, live regression cases, the independent scorer and the executed branches."""
import hashlib
import json
from pathlib import Path
import runpy
import subprocess
import sys
from compare import compare
from grade import grade, here

if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    repo=here.parents[3]
    for name,digest in json.loads((here/'binding.json').read_bytes()).items():
        assert hashlib.sha256((repo/name).read_bytes()).hexdigest()==digest,name
    subprocess.run(['node','--import','tsx','scripts/verify-release-review-credits.mjs'],cwd=repo,check=True)
    assert runpy.run_path(str(here/'audit-corpus.py'))['audit']()==479
    assert grade(here)==json.loads((here/'results.json').read_bytes())
    assert runpy.run_path(str(here/'purchased-branches.py'))['evaluate'](here)==json.loads((here/'purchased-branches.json').read_bytes())
    assert runpy.run_path(str(here/'verify-branches.py'))['verify'](here)==33
    assert compare(here,here/'node22')==json.loads((here/'cross-version.json').read_bytes())
    subprocess.run([sys.executable,'-B',str(here/'grade-cases.py')],cwd=repo,check=True)
    print('passed scarce-budget reservations, missing outcomes, declared promotion gate and 33 paired purchase continuations')
