"""Offline verification. Pass --reopen to repeat all native filesystem restores."""
from pathlib import Path
from hashlib import sha256
import json,sys,subprocess
ROOT=Path(__file__).resolve().parents[1]
HERE=ROOT/'benchmarks'/'proactive'/'evidence-upgrade'/'phase3-batch152'

def required():
    files={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and p.name!='binding.json'}
    files.update((ROOT/'src'/'runtime').glob('file-paired-schedule*.ts'))
    files.update([Path(__file__).resolve(),ROOT/'docs'/'paired-schedule-batch152.md'])
    for i in range(145,152):
        d=HERE.parent/f'phase3-batch{i}'
        files.update(d/name for name in ['inputs.json','data.py','protocol.json','protocol.sha256'] if (d/name).exists())
        files.update(d.glob('source-*/snapshots.json'))
        files.update(d.glob('meta-*.json'))
    return {p.relative_to(ROOT).as_posix() for p in files}

def verify():
    manifest=json.loads((HERE/'binding.json').read_bytes())
    assert set(manifest)==required()
    for name,digest in manifest.items():
        payload=(ROOT/name).read_bytes()
        assert digest in (sha256(payload).hexdigest(),sha256(payload.replace(b'\r\n',b'\n')).hexdigest()),name
    print('Verified',len(manifest),'artifact bindings. Checking semantics.',flush=True)
    steps=['../phase3-batch139/corpus.py','counter.mjs','edge-test.mjs','score.py','faults.py',
           'replay.mjs','results.py','archive.mjs','offsets.mjs','diagnostics.py',
           'intervention.py','journal.mjs','dispatch.mjs']
    if '--reopen' in sys.argv:steps.extend(['recover.mjs','edge-recover.mjs'])
    for name in steps:
        path=HERE/name
        command=['node','--import','tsx'] if path.suffix=='.mjs' else [sys.executable,'-B']
        subprocess.run([*command,str(path)],cwd=ROOT,check=True)
    print('Verified paired scheduling and separate consensus experiment. No deployment authorized.')

if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--reopen']):
        raise SystemExit('Run without -O. Optional flag --reopen')
    verify()
