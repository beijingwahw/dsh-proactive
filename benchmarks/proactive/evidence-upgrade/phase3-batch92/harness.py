"""Assemble the existing immutable B88 execution/scoring harness with this study's injected policy.
Temporary staging keeps both the historical harness and its prior evidence executable.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
repo = here.parents[3]
template = here.parent/'phase3-batch88'
protocol_digest = '469a0d422b55d71052a439e0d0e8ac61b8b573af8c8b7789c03b54bba51b68d7'
sha = lambda raw: hashlib.sha256(raw).hexdigest()


def once(text, old, new):
    assert text.count(old) == 1, old
    return text.replace(old, new)


def stage(root):
    assert sha((here/'protocol.json').read_bytes()) == protocol_digest
    dest = root/here.relative_to(repo)
    dest.mkdir(parents=True)
    def copy(source):
        target = root/source.relative_to(repo)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    templates = json.loads((template/'binding.json').read_bytes())
    def original(name):
        raw = (template/name).read_bytes()
        assert sha(raw) == templates[name]
        return raw.decode().replace('\r\n', '\n')
    extras = ['harness.py', 'reference.py','analysis.py','../phase3-batch80/protocol.json',
              '../phase3-batch88/protocol.json', '../phase3-batch88/audit.py','../phase3-batch88/collect.py',
              '../phase3-batch88/inputs.json.gz']
    for path in ['collect.py','audit.py','mechanism.mjs','inputs.json.gz','protocol.json', *extras]:
        copy((here/path).resolve())
    for path in templates:
        if path.startswith('../'):
            copy((template/path).resolve())
    copy(repo/'src/runtime/transported-release-review.ts')
    shutil.copytree(here/'registries',dest/'registries')
    actor = once(original('actor.mjs'), "import {selectReview,SKIP_REVIEW} from '../../../../src/runtime/selective-release-review.ts';",
                 "import {SKIP_REVIEW} from '../../../../src/runtime/selective-release-review.ts';\n"
                 "import {selectTransportReview as selectReview} from '../../../../src/runtime/transported-release-review.ts';")
    start = actor.index('  if(goal)paid.push(')
    stop = actor.index('  if(d.context.window.evaluation)',start)
    actor = actor[:start] + """  if(goal)paid.push({receipt:d.id,consumer:goal.ref.name,upstream:goal.upstream,
    ...(settings.arm==='bit' ? {} : {range:goal.range}),hit:Number(goal.status==='excluded'),evaluation:d.context.window.evaluation});
""" + actor[stop:]
    actor = once(actor, 'selective-release-review.v1/', 'transported-release-review.v1/')
    runner = once(original('run.mjs'),templates['protocol.json'],protocol_digest)
    runner = once(runner,"'mechanism.mjs',","'mechanism.mjs',"+','.join(repr(x) for x in extras)+',')
    runner = once(runner,"if(!w.candidates.length)continue;",
                  "if(process.argv.includes('--training-only') && w.at>Date.parse(protocol.split))break;\n      if(!w.candidates.length)continue;")
    runner = once(runner,"for(const arm of protocol.arms){","for(const arm of process.argv.includes('--training-only') ? ['range'] : protocol.arms){")
    scorer = original('score.py')
    start, stop = scorer.index('def plan('), scorer.index('def metrics():')
    scorer = scorer[:start]+'''from reference import reference_plan


def plan(w,history,arm,price,ordinal):
    return reference_plan(w,history,arm,price,ordinal,label)


'''+scorer[stop:scorer.index('def study(directory):')]
    scorer = once(scorer, "declaration=declarations[j],eval=testing",
                  "declaration=declarations[j],eval=testing,upstream=w['version'],hit=int(outcome=='excluded')")
    for name, text in [('actor.mjs',actor),('run.mjs',runner),('score.py',scorer)]:
        (dest/name).write_bytes(text.encode())
    return dest


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['bind','train','run','score','compare'])
    parser.add_argument('--runs',type=Path)
    parser.add_argument('--repeat',type=Path)
    parser.add_argument('--uninterrupted',action='store_true')
    args=parser.parse_args()
    tmp=repo/'.verifier-tmp'
    tmp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='transport-review-',dir=tmp) as directory:
        dest=stage(Path(directory))
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=dest,check=True)
        frozen=(dest/'binding.json').read_bytes()
        if args.mode=='bind':
            with (here/'binding.json').open('xb') as f:f.write(frozen)
            sys.exit(0)
        assert (here/'binding.json').read_bytes()==frozen
        if args.mode=='train':
            training=here/'training'
            subprocess.run(['node','--import','tsx','run.mjs',training,'--training-only'],cwd=dest,check=True)
            cmd=[sys.executable,'-B','analysis.py','admission',training,here/'admission.json']
        else:
            training=here/'training'
            subprocess.run([sys.executable,'-B','analysis.py','admission',training,here/'admission.json','--check'],cwd=dest,check=True)
            runs=(args.runs or here/'runs').resolve()
            if args.mode=='run':
                cmd=['node','--import','tsx','run.mjs',runs]
                if args.uninterrupted:cmd+=['--uninterrupted']
            else:
                out=(here/('verification.json' if args.mode=='compare' else 'results.json')) if runs==here/'runs' else runs/'metrics.json'
                cmd=[sys.executable,'-B','analysis.py',args.mode,runs,out,'--training',training]
                if args.mode=='compare':
                    if not args.repeat:parser.error('--repeat is required for compare')
                    cmd+=['--repeat',args.repeat.resolve()]
        subprocess.run(cmd,cwd=dest,check=True)
