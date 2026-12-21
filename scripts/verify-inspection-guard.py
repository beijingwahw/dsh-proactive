"""Offline guard replay on both previous file-domain histories."""
from pathlib import Path
from hashlib import sha256
import subprocess,sys,json
ROOT=Path(__file__).resolve().parents[1]
HERE=ROOT/'benchmarks/proactive/evidence-upgrade/phase3-batch157'

def inputs():
    files={p for p in HERE.iterdir() if p.is_file() and p.name!='binding.json'}
    files.update([ROOT/'src/runtime/file-inspection-guard.ts',Path(__file__).resolve(),
                  ROOT/'docs/inspection-guard-batch157.md'])
    for batch in [155,156]:
        folder=HERE.parent/f'phase3-batch{batch}'
        files.update(p for p in folder.rglob('*') if p.is_file() and '__pycache__' not in p.parts)
    for path in ['file-inspection-stopping.ts','file-inspection-archive.ts','file-inspection-review.ts',
                 'operation-ledger.ts','file-change-contract.ts']:
        files.add(ROOT/'src/runtime'/path)
    for name in files:
        yield name.resolve().relative_to(ROOT).as_posix()

def digest(name):
    p=ROOT/name
    raw=p.read_bytes()
    if '/phase3-batch15' not in name:raw=raw.replace(b'\r\n',b'\n')
    return sha256(raw).hexdigest()

def verify():
    saved=json.loads((HERE/'binding.json').read_bytes())
    assert set(saved)==set(inputs())
    for name,value in saved.items():assert digest(name)==value,name
    print('Validated',len(saved),'bound files. Replaying actual decisions.',flush=True)
    subprocess.run(['node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false'],cwd=ROOT,check=True)
    for step in ['counter.py','prepare.py','regression.mjs','run.mjs','enumerate.mjs','score.py']:
        cmd=[sys.executable,'-B'] if step.endswith('.py') else ['node','--import','tsx']
        subprocess.run([*cmd,str(HERE/step)],cwd=ROOT,check=True)

if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('run without options')
    verify()
