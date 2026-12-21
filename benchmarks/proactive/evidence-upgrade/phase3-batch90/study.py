"""Materialize the frozen weekly harness in a temporary checkout. Only the cohort and declared comparators vary."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here=Path(__file__).resolve().parent
repo=here.parents[3]
template=here.parent/'phase3-batch88'
correction=here.parent/'phase3-batch89'
sha=lambda b:hashlib.sha256(b).hexdigest()
spec=json.loads((here/'protocol.json').read_bytes())
assert sha((here/'protocol.json').read_bytes())=='6a5be391dcf34df4265d2b6a960ac55806262c796c14e21f622fb84de2cfa7fb'


def replace(s,old,new):
    assert s.count(old)==1,old
    return s.replace(old,new)


def prepare(root):
    target=root/here.relative_to(repo)
    target.mkdir(parents=True)
    prior=json.loads((template/'binding.json').read_bytes())
    revised=json.loads((correction/'binding-88-frequency.json').read_bytes())
    for file,want in prior.items():
        if not file.startswith('../'):continue
        src=(template/file).resolve()
        raw=src.read_bytes()
        if src==repo/'src/runtime/release-triage.ts':want=revised[file]
        assert sha(raw)==want,file
        dest=root/src.relative_to(repo);dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(raw)
    ff=repo/'src/runtime/frozen-review-frequency.ts'
    assert sha(ff.read_bytes())==revised['../../../../src/runtime/frozen-review-frequency.ts']
    shutil.copyfile(ff,root/ff.relative_to(repo))
    for file in ['protocol.json','inputs.json.gz','policy.ts','reference.py','collect.py','study.py','analyze.py']:
        shutil.copyfile(here/file,target/file)
    shutil.copytree(here/'registries',target/'registries')
    original_calendar=here.parent/'phase3-batch80/protocol.json'
    shutil.copyfile(original_calendar,root/original_calendar.relative_to(repo))
    for file in ['collect.py','protocol.json']:
        d=root/template.relative_to(repo)/file;d.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(template/file,d)
    for old,new in [('reference.py','mask_reference.py'),('frequency-reference.py','frequency_reference.py')]:
        shutil.copyfile(correction/old,target/new)
    def bound(file):
        raw=(template/file).read_bytes()
        assert sha(raw)==prior[file],file
        return raw.decode('utf8').replace('\r\n','\n')
    audit=bound('audit.py')
    audit=replace(audit,"archive=here.parents[3]/'.verifier-tmp/batch88-archives'/(digest.hex()+'.tgz')",
        "from os import environ\n            archive=Path(environ['DSH_TRIAGE_ARCHIVES'])/(digest.hex()+'.tgz')")
    (target/'audit.py').write_bytes(audit.encode())
    actor=replace(bound('actor.mjs'),"from '../../../../src/runtime/selective-release-review.ts'","from './policy.ts'")
    actor=replace(actor,'paid.push({receipt:d.id','paid.push({status:goal.status,receipt:d.id')
    actor=replace(actor,'selective-release-review.v1/','selective-release-review.v2/')
    (target/'actor.mjs').write_bytes(actor.encode())
    runner=replace(bound('run.mjs'),sha((template/'protocol.json').read_bytes()),sha((here/'protocol.json').read_bytes()))
    runner=replace(runner,"'mechanism.mjs',","'reference.py','mask_reference.py','frequency_reference.py','study.py','analyze.py','../phase3-batch80/protocol.json','../phase3-batch88/collect.py','../phase3-batch88/protocol.json',")
    (target/'run.mjs').write_bytes(runner.encode())
    scorer=replace(bound('score.py'),'declaration=declarations[j],eval=testing','declaration=declarations[j],status=outcome,eval=testing')
    signature='def plan(w,history,arm,price,ordinal):'
    scorer=replace(scorer,signature,signature+"\n    if arm in ('frequency','pooled-frequency','erased'):\n        from reference import control\n        return control(w,history,arm,price,ordinal)")
    (target/'score.py').write_bytes(scorer.encode())
    subprocess.run(['node',str(target/'run.mjs'),'--bind'],cwd=root,check=True)
    return target


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('mode',choices=['bind','audit','run','score','compare'])
    parser.add_argument('--runs',type=Path,default=here/'runs')
    parser.add_argument('--uninterrupted',action='store_true')
    parser.add_argument('--repeat',type=Path)
    args=parser.parse_args()
    tmp=repo/'.verifier-tmp';tmp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='new-review-cohort-',dir=tmp) as dir:
        target=prepare(Path(dir))
        raw=(target/'binding.json').read_bytes()
        if args.mode=='bind':
            with (here/'binding.json').open('xb') as out:out.write(raw)
            return
        assert raw==(here/'binding.json').read_bytes()
        if args.mode=='audit':
            env={**os.environ,'DSH_TRIAGE_ARCHIVES':str(tmp/'batch90-archives')}
            subprocess.run([sys.executable,'-B','audit.py'],cwd=target,env=env,check=True)
            return
        if args.mode=='run':
            cmd=['node',str(target/'run.mjs'),str(args.runs.resolve())]
            if args.uninterrupted:cmd.append('--uninterrupted')
            subprocess.run(cmd,cwd=target,check=True)
        if args.mode=='compare' and not args.repeat:parser.error('--repeat required for comparison')
        cmd=[sys.executable,'-B','analyze.py',str(args.runs.resolve())]
        if args.mode=='compare':cmd.append(str(args.repeat.resolve()))
        output=subprocess.check_output(cmd,cwd=target)
        report=json.loads(output)
        destination=(args.runs.resolve()/'metrics.json') if args.runs.resolve()!=(here/'runs').resolve() else here/('verification.json' if args.mode=='compare' else 'results.json')
        if destination.exists():assert json.loads(destination.read_bytes())==report
        else:
            with destination.open('x',encoding='utf8',newline='\n') as out:out.write(json.dumps(report,indent=2)+'\n')
        print(report.get('summary',report.get('matchedDecisions')))


if __name__=='__main__':main()
