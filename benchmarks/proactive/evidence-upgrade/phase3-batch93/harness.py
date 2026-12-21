"""Stage the recorded paired transaction harness with the new state projection and estimator."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

here=Path(__file__).resolve().parent
repo=here.parents[3]
base=here.parent/'phase3-batch91'
sha=lambda b:hashlib.sha256(b).hexdigest()
protocol_hash='8eb9bcdb45a8ed4bf77c35de5ea5bfe926b82e82793d39a4cd76b077ae2fa6d2'


def once(s,old,new):
    assert s.count(old)==1,old
    return s.replace(old,new)


def stage(root):
    if (here/'recording.zip').exists():
        from replay import recover
        return recover(root, with_binding=False)
    dest=root/here.relative_to(repo)
    dest.mkdir(parents=True)
    def copy(source):
        orig=source.resolve()
        target=root/orig.relative_to(repo)
        target.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(orig,target)
    registered=json.loads((base/'binding.json').read_bytes())
    def old(name):
        blob=(base/name).read_bytes()
        assert sha(blob)==registered[name]
        return blob.decode().replace('\r\n','\n')
    for name in registered:
        if name.startswith('../'):copy(base/name)
    extras=['harness.py','forecast.py','grade.py','cohort.py','compare.py','../phase3-batch92/reference.py',
            '../phase3-batch92/protocol.json','../phase3-batch92/collect.py','../phase3-batch92/audit.py','../phase3-batch92/inputs.json.gz',
            '../phase3-batch88/inputs.json.gz','../phase3-batch80/protocol.json']
    for name in ['protocol.json','inputs.json.gz','mechanism.mjs',*extras]:copy(here/name)
    for name in ['transported-release-review.ts','paid-review-lookahead.ts']:copy(repo/'src/runtime'/name)
    shutil.copytree(here/'registries',dest/'registries')
    shutil.copyfile(here.parent/'phase3-batch92/reference.py',dest/'reference.py')
    assert sha((dest/'protocol.json').read_bytes())==protocol_hash
    actor=old('actor.mjs').replace('review-information-value.ts','paid-review-lookahead.ts').replace('planInformationReview','selectPaidLookahead')
    runner=once(old('run.mjs'),registered['protocol.json'],protocol_hash)
    runner=once(runner,"import {appendReviewWeek,withholdPaidLabel} from '../../../../src/runtime/review-information-value.ts';","")
    runner=once(runner,"'score.py','audit.py','collect.py','mechanism.mjs',",
                "'score.py','reference.py','mechanism.mjs',"+','.join(repr(x) for x in extras)+',')
    runner=once(runner,"  if(!raw){","  assert.equal(w.index,state.history.weeks.length);\n  state.history.weeks.push(w.candidates.map(c=>c.name));\n  if(!raw){")
    runner=once(runner,"state.history=appendReviewWeek(state.history,w,{receipt:null,chosen:null,label:null});return;",'return;')
    runner=once(runner,"  let label=null;",'')
    runner=once(runner,"label=Number(goal.status==='excluded');",
        """state.history.paid.push({index:w.index,receipt:d.id,consumer:ref.name,upstream:w.version,range:goal.range,
      evaluation:w.evaluation,hit:Number(goal.status==='excluded')});""")
    runner=once(runner,"state.history=appendReviewWeek(state.history,w,{receipt:d.id,chosen:d.chosenModel,label});",'')
    runner=once(runner,"const {plan,reasoningMs}=await actor.send({stage:'plan',window:w,history:state.history,arm,price:protocol.price});",
        """const history=arm==='bit'?{weeks:state.history.weeks,paid:state.history.paid.map(({range,...fact})=>fact)}:state.history;
      const {plan,reasoningMs}=await actor.send({stage:'plan',window:w,history,arm,price:protocol.price});""")
    start,stop=runner.index('function enrollment('),runner.index('async function pathRun(')
    runner=runner[:start]+runner[stop:]
    runner=once(runner,'policies.myopic.rows','policies.range.rows')
    runner=once(runner,'    let next=0;','    const next={audit:0,endorsed:0};')
    start,stop=runner.index('      if(!w.evaluation || i<next'),runner.index('      const seed=materialize')
    runner=runner[:start]+"""      const offer=d.context.statistics.lookahead;
      if(!offer || w.remaining<=protocol.horizon)continue;
      const target=offer.name, strata=[];
      if(i>=next.audit)strata.push('audit');
      if(i>=next.endorsed && offer.advantage>1e-12)strata.push('endorsed');
      if(!strata.length)continue;
      for(const key of strata)next[key]=i+1+protocol.horizon;
      const end=i+1+protocol.horizon;
"""+runner[stop:]
    runner=runner.replace("run('myopic'", "run('range'").replace("i+1,next,", "i+1,end,")
    runner=once(runner,"blind.history=withholdPaidLabel(after.history,id);",
        """const latest=blind.history.paid.at(-1);assert.equal(latest.receipt,id);
      const {range,hit,...identity}=latest;
      blind.history.paid[blind.history.paid.length-1]={...identity,visible:false};""")
    runner=once(runner,"{index:i,target,rootDecision:","{index:i,target,strata,rootDecision:")
    scorer=old('score.py')
    scorer=once(scorer,"from audit import data,here,ms,protocol,sha,unpack,verify",
        """from cohort import auditor,here,protocol
from forecast import forecast
domain=auditor()
data,ms,sha,unpack,verify=domain.data,domain.ms,domain.sha,domain.unpack,domain.verify""")
    start,stop=scorer.index('def group('),scorer.index('def new_metrics():')
    scorer=scorer[:start]+"""def fit(calendar,i,paid,arm):
    return forecast(calendar,i,paid,arm,price)


"""+scorer[stop:scorer.index('def grade(provider,run):')]
    start,stop=scorer.index('            visits=sum('),scorer.index("        costs=r['costs']")
    scorer=scorer[:start]+"""        terms=d['context']['statistics']['lookahead']
        if terms:
            count=sum([c['name'] for c in v['candidates']]==[terms['name']] for v in calendar[i+1:i+1+horizon])
            m['visitForecasts']+=1
            m['visitSquaredError']+=(terms['q']*terms['horizon']-count)**2
"""+scorer[stop:]
    scorer=once(scorer,"ctx=group(w,ref),evaluation=w['evaluation'],bit=int(status=='excluded')",
                "index=i,upstream=w['version'],eval=w['evaluation'],declaration=decl,hit=int(status=='excluded')")
    for name,content in [('actor.mjs',actor),('run.mjs',runner),('score.py',scorer)]:
        (dest/name).write_bytes(content.encode())
    return dest


if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('mode',choices=['bind','run','score','compare','mechanism'])
    ap.add_argument('--runs',type=Path,default=here/'runs')
    ap.add_argument('--repeat',type=Path)
    ap.add_argument('--uninterrupted',action='store_true')
    args=ap.parse_args()
    tmp=repo/'.verifier-tmp';tmp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='pay-lookahead-',dir=tmp) as name:
        dest=stage(Path(name))
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=dest,check=True)
        raw=(dest/'binding.json').read_bytes()
        if args.mode=='bind':
            with (here/'binding.json').open('xb') as f:f.write(raw)
            with zipfile.ZipFile(here/'recording.zip','x') as archive:
                for path,digest in sorted(json.loads(raw).items()):
                    if path.startswith('registries/') or path=='inputs.json.gz':continue
                    file=(dest/path).resolve();blob=file.read_bytes();assert sha(blob)==digest
                    info=zipfile.ZipInfo(file.relative_to(Path(name)).as_posix());info.compress_type=zipfile.ZIP_DEFLATED
                    archive.writestr(info,blob)
            sys.exit(0)
        assert raw==(here/'binding.json').read_bytes()
        if args.mode=='mechanism':cmd=['node','--import','tsx','mechanism.mjs']
        elif args.mode=='run':
            cmd=['node','--import','tsx','run.mjs',args.runs.resolve()]
            if args.uninterrupted:cmd+=['--uninterrupted']
        elif args.mode=='score':
            output=here/'results.json' if args.runs.resolve()==here/'runs' else args.runs.resolve()/'metrics.json'
            cmd=[sys.executable,'-B','grade.py',args.runs.resolve(),output]
        else:
            if not args.repeat:ap.error('compare requires --repeat')
            cmd=[sys.executable,'-B','compare.py',args.runs.resolve(),args.repeat.resolve()]
        subprocess.run(cmd,cwd=dest,check=True)
