"""Rebuild the exact B122 byte tree in scratch after Git newline conversion.
This checks integrity relative to the local binding. It cannot authenticate
the provenance of that manifest. No source file is rewritten in place.
"""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]
TEXT={'.ts','.mts','.mjs','.md','.json','.py'}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def restore(name,data,digest):
    if sha(data)==digest:return data
    if name.suffix in TEXT or name.name=='LICENSE':
        lf=data.replace(b'\r\n',b'\n')
        for candidate in (lf,lf.replace(b'\n',b'\r\n')):
            if sha(candidate)==digest:return candidate
    raise ValueError(f'content differs from bound bytes: {name}')


def verify(simulate=False):
    manifest=HERE/'binding.json'
    binding=json.loads(manifest.read_bytes())
    files={p.relative_to(ROOT).as_posix() for p in HERE.rglob('*')
           if p.is_file() and p!=manifest and '__pycache__' not in p.parts}
    assert files.issubset(binding)
    for name,payload in [('x.json',b'nonmatching\n'),('x.gz',b'ok\r\n')]:
        try:restore(Path(name),payload,sha(b'ok\n'))
        except ValueError:pass
        else:raise AssertionError(name)
    changed=0
    with tempfile.TemporaryDirectory(prefix='b122-') as folder:
        stage=Path(folder).resolve()
        for name,digest in binding.items():
            path=(ROOT/name).resolve()
            path.relative_to(ROOT)
            assert path.relative_to(ROOT).as_posix()==name
            target=(stage/name).resolve()
            target.relative_to(stage)
            data=path.read_bytes()
            if simulate and (path.suffix in TEXT or path.name=='LICENSE'):
                lf=data.replace(b'\r\n',b'\n')
                data=lf.replace(b'\n',b'\r\n') if sha(lf)==digest else lf
            restored=restore(path,data,digest)
            changed+=data!=restored
            target.parent.mkdir(exist_ok=True,parents=True)
            with target.open('xb') as f:f.write(restored)
        (stage/manifest.relative_to(ROOT)).write_bytes(manifest.read_bytes())
        if simulate:assert changed>0
        print('reconstructed files',changed,'of',len(binding),flush=True)
        subprocess.run([sys.executable,'-B',str(stage/HERE.relative_to(ROOT)/'verify.py')],cwd=stage,check=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    assert sys.argv[1:] in ([],['--simulate'])
    verify(bool(sys.argv[1:]))
