"""Exploratory price-equality follow-up. Original B93 code, protocol and run receipts stay sealed."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here=Path(__file__).resolve().parent
previous=here.parent/'phase3-batch93'
sys.path.insert(0,str(previous))
from certified import stage as certified_stage, replace
from replay import repo, sha


def stage(root):
    dest=certified_stage(root,bind=False)
    digest='4a2216e7bc004b71972a0539b25847991ba9801ab875e565b2a63ac4cddbb898'
    assert sha((here/'protocol.json').read_bytes())==digest
    shutil.copyfile(here/'protocol.json',dest/'protocol.json')
    shutil.copyfile(here/'policy.ts',root/'src/runtime/paid-review-lookahead.ts')
    shutil.copyfile(here/'study.py',dest/'marginal-study.py')
    f=dest/'run.mjs';s=f.read_text(encoding='utf8')
    old='8eb9bcdb45a8ed4bf77c35de5ea5bfe926b82e82793d39a4cd76b077ae2fa6d2'
    s=replace(s,old,digest)
    s=replace(s,"'proof-cases.mjs',","'proof-cases.mjs','marginal-study.py',")
    s=replace(s,'if(!offer || w.remaining<=protocol.horizon)continue;',
                'if(!offer || offer.p!==protocol.price || w.remaining<=protocol.horizon)continue;')
    f.write_bytes(s.encode())
    f=dest/'cohort.py';s=replace(f.read_text(),old,digest);f.write_bytes(s.encode())
    f=dest/'actor.mjs';s=f.read_text(encoding='utf8')
    s=replace(s,'m.history,m.arm,m.price)',"m.history,m.arm==='all-ties'?'active':m.arm,m.price,m.arm==='all-ties'?'buy':'value')")
    f.write_bytes(s.encode())
    f=dest/'forecast.py';s=f.read_text(encoding='utf8')
    s=replace(s,"arm=='active' else arm","arm in ('active','all-ties') else arm")
    s=replace(s,"arm in ('active','range')","arm in ('active','range','all-ties')")
    s=replace(s,'and 0<p<price:', 'and 0<p<=price:')
    s=replace(s,"elif arm=='active' and read-skip>1e-12:model=named","elif (arm=='active' and read-skip>1e-12) or (arm=='all-ties' and p==price):model=named")
    f.write_bytes(s.encode())
    f=dest/'grade.py';s=f.read_text(encoding='utf8')
    s=replace(s,"if not terms:continue","if not terms or terms['p']!=price:continue")
    s=replace(s,"and terms['p']<price","and terms['p']==price")
    f.write_bytes(s.encode())
    f=dest/'compare.py';s=f.read_text(encoding='utf8')
    s=replace(s,"v['readQ']+=protocol['price'];v['advantage']+=protocol['price']", "v['upper']+=protocol['price']")
    f.write_bytes(s.encode())
    return dest


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('mode',choices=['bind','run','score','compare'])
    ap.add_argument('--runs',type=Path,default=here/'runs');ap.add_argument('--repeat',type=Path);ap.add_argument('--uninterrupted',action='store_true')
    args=ap.parse_args()
    with tempfile.TemporaryDirectory(dir=repo/'.verifier-tmp',prefix='marginal-review-') as work:
        dest=stage(Path(work));runs=args.runs.resolve()
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=dest,check=True)
        raw=(dest/'binding.json').read_bytes()
        if args.mode=='bind':
            with (here/'binding.json').open('xb') as f:f.write(raw)
            sys.exit(0)
        assert raw==(here/'binding.json').read_bytes()
        if args.mode=='run':
            cmd=['node','--import','tsx','run.mjs',runs]
            if args.uninterrupted:cmd+=['--uninterrupted']
        elif args.mode=='score':
            output=here/'results.json' if runs==here/'runs' else runs/'metrics.json'
            cmd=[sys.executable,'-B','grade.py',runs,output]
        else:
            if not args.repeat:ap.error('compare requires --repeat')
            cmd=[sys.executable,'-B','compare.py',runs,args.repeat.resolve()]
        subprocess.run(cmd,cwd=dest,check=True)
