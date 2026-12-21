"""Re-execute the masked arms against the exact archived cohorts, or grade their saved trials."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here=Path(__file__).resolve().parent
repo=here.parents[3]
sha=lambda b:hashlib.sha256(b).hexdigest()
source=repo/'src/runtime/release-triage.ts'


def replace_once(s,old,new):
    assert s.count(old)==1,old
    return s.replace(old,new)


def stage(root,batch,control):
    original=here.parent/f'phase3-batch{batch}'
    staged=root/original.relative_to(repo)
    # Keep research modules needed by indirect imports; these inputs are independently audited by the study.
    for n in ({80,86} if batch==86 else {80,86,88}):
        folder=here.parent/f'phase3-batch{n}'
        shutil.copytree(folder,root/folder.relative_to(repo),ignore=shutil.ignore_patterns('runs','__pycache__'))
    for name,want in json.loads((original/'binding.json').read_bytes()).items():
        f=(original/name).resolve()
        raw=f.read_bytes()
        if f==source:
            old=gzip.decompress((here/'release-triage.before.ts.gz').read_bytes())
            assert sha(old)==want
        else:
            if f==repo/'src/runtime/operation-ledger.ts' and sha(raw)!=want:
                raw=gzip.decompress((here.parent/'phase3-batch87/operation-ledger.before.ts.gz').read_bytes())
            assert sha(raw)==want,f
        dest=root/f.relative_to(repo);dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(raw)
    if control=='frequency':
        frequency=repo/'src/runtime/frozen-review-frequency.ts'
        shutil.copyfile(frequency,root/frequency.relative_to(repo))
        actor=staged/'actor.mjs';a=actor.read_text(encoding='utf8')
        marker="import {selectReview,SKIP_REVIEW} from '../../../../src/runtime/selective-release-review.ts';"
        a=replace_once(a,marker,"import {SKIP_REVIEW} from '../../../../src/runtime/selective-release-review.ts';\nimport {selectFrozenFrequency as selectReview} from '../../../../src/runtime/frozen-review-frequency.ts';")
        actor.write_bytes(replace_once(a,'paid.push({receipt:d.id','paid.push({status:goal.status,receipt:d.id').encode())
    runner=staged/'run.mjs';s=runner.read_text(encoding='utf8')
    s=replace_once(s,'for(const arm of protocol.arms)',f"for(const arm of ['{control}'])")
    s=replace_once(s,'const binding=',"files.add('corrected_mask.py');\nconst binding=")
    runner.write_bytes(s.encode())
    shutil.copyfile(here/('frequency-reference.py' if control=='frequency' else 'reference.py'),staged/'corrected_mask.py')
    ref=staged/'score.py';s=ref.read_text(encoding='utf8')
    if batch==86:
        signature='def policy(w,history,arm):'
        body="\n    if arm=='erased':\n        from corrected_mask import erased_triage\n        return erased_triage(w,history)"
    else:
        signature='def plan(w,history,arm,price,ordinal):'
        body="\n    if arm=='erased':\n        from corrected_mask import erased_weekly\n        return erased_weekly(w,history,price,ordinal)"
    if control=='frequency':
        s=replace_once(s,'declaration=declarations[j],eval=testing','declaration=declarations[j],status=outcome,eval=testing')
        body="\n    if arm=='frequency':\n        from corrected_mask import weekly\n        return weekly(w,history,price,ordinal)"
    ref.write_bytes(replace_once(s,signature,signature+body).encode())
    (staged/'binding.json').unlink()
    subprocess.run(['node',str(runner),'--bind'],cwd=root,check=True)
    return staged


def grade(staged,batch,dest,control):
    # Isolate Python modules with identical score/audit names between the two study versions.
    script="""import json,sys
from pathlib import Path
import score
from score import protocol,unpack
batch=int(sys.argv[1]);folder=Path(sys.argv[2]);arm=sys.argv[3]
result={}
if batch==88: score.verify()
else:
    from audit import verify
    verify()
for provider in protocol['streams']:
    for price in (protocol['prices'] if batch==88 else [None]):
        name=provider+('-'+str(price) if price is not None else '')+'-'+arm+'.json.gz'
        run=unpack(folder/name)
        m=score.score(run,provider,arm,price) if price is not None else score.score(run,provider,arm)
        result[name]=m
assert set(result)=={p.name for p in folder.glob('*.json.gz')}
print(json.dumps(result))
"""
    return json.loads(subprocess.check_output([sys.executable,'-B','-c',script,str(batch),str(dest),control],cwd=staged))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('mode',choices=['register','run','score'])
    parser.add_argument('--directory',type=Path)
    parser.add_argument('--control',choices=['erased','frequency'],default='erased')
    parser.add_argument('--uninterrupted',action='store_true')
    args=parser.parse_args();result={}
    control=args.control
    directory=args.directory or here/('runs' if control=='erased' else 'frequency-runs')
    for batch in ((86,88) if control=='erased' else (88,)):
        with tempfile.TemporaryDirectory(prefix='masked-control-',dir=repo/'.verifier-tmp') as temp:
            staged=stage(Path(temp),batch,control)
            raw=(staged/'binding.json').read_bytes()
            registered=here/(f'binding-{batch}.json' if control=='erased' else f'binding-{batch}-{control}.json')
            if args.mode=='register':
                with registered.open('xb') as f:f.write(raw)
                continue
            assert registered.read_bytes()==raw,'corrected registration mismatch'
            dest=directory.resolve()/str(batch)
            if args.mode=='run':
                cmd=['node',str(staged/'run.mjs'),str(dest)]
                if args.uninterrupted:cmd.append('--uninterrupted')
                subprocess.run(cmd,cwd=temp,check=True)
            result[str(batch)]=grade(staged,batch,dest,control)
    if args.mode!='register':
        dest=directory/'results.json'
        if dest.exists():assert json.loads(dest.read_bytes())==result
        else:
            with dest.open('x',encoding='utf8',newline='\n') as f:f.write(json.dumps(result,indent=2)+'\n')
        for batch,rows in result.items():
            print(batch, {k:(v['evaluation']['reads'],v['evaluation']['alerts']) for k,v in rows.items()})


if __name__=='__main__':main()
