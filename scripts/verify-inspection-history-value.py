"""Offline B173 verification. Never rewrite a runtime artifact."""
from hashlib import sha256
from pathlib import Path
import json,subprocess,sys
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
HERE=BASE/'phase3-batch173'
SOURCE=BASE/'phase3-batch172'
PARENT='9830cc4f59f3d262fa4ae62d29e753a6ee4bd51b25b31dc2ca9c3b3ef3e886ef'
PIN='58259ab90681679dcc8729c3c76239cb9691e6d3cebcae618042fb47552cf7cc'


def digest(p):
    raw=p.read_bytes()
    return sha256(raw if BASE in p.parents else raw.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    assert digest(SOURCE/'binding.json')==PARENT
    for name,h in json.loads((SOURCE/'binding.json').read_bytes()).items():assert digest(ROOT/name)==h,name
    for f,h in [('before-native','547e2ae6eaec6f2ae6f2208179ea0f880ef3bf5d622501039ad0c8b9b589773c'),
                ('before-fixed','2680a9dee0126b19b37d4462ed690b1e9d8cf6b418d6ca996125bf87f4c4b3d8')]:
        p=HERE/(f+'.json')
        assert digest(p)==h
        for name,value in json.loads(p.read_bytes()).items():
            src=ROOT/name
            if f=='before-native' and src==HERE/'run.mjs':src=HERE/'run.mjs.frozen'
            assert digest(src)==value,name
    modes=[m for f in ['design','fixed'] for m in json.loads((HERE/(f+'.json')).read_bytes())['modes']]
    assert {x.name for x in (HERE/'native').iterdir()}=={f'{j}-{m}.json.gz' for j in range(4) for m in modes}
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and p!=HERE/'binding.json'}
    paths.update([SOURCE/'binding.json',ROOT/'docs/inspection-history-value-batch173.md'])
    return {p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}


def verify():
    binding=HERE/'binding.json'
    assert digest(binding)==PIN and json.loads(binding.read_bytes())==manifest()
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    run('node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false')
    for script in ('regression','timing-regression'):run('node','--import','tsx',HERE/(script+'.mjs'))
    for script in ['record','audit_oracle173','faults','timing_oracle','timing_oracle --fixed','attribution']:
        name,*args=script.split()
        run(sys.executable,'-B',HERE/(name+'.py'),*args)
    print('B173 verified. Post hoc only. No deployment.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('enable assertions, no arguments')
    verify()
