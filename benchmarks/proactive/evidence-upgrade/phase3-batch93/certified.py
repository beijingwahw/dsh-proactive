"""Run the certified acquisition policy against the same evidence and check all actions against exact planning."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from replay import here, repo, recover, sha


def replace(s,old,new):
    assert s.count(old)==1,old
    return s.replace(old,new)


def stage(root, *, bind):
    dest=recover(root,with_binding=False)
    policy=Path('src/runtime/paid-review-lookahead.ts')
    snapshot=here/'certified-policy.ts'
    if bind:
        with snapshot.open('xb') as f:f.write((repo/policy).read_bytes())
    shutil.copyfile(snapshot,root/policy)
    shutil.copyfile(here/'proof-cases.mjs',dest/'proof-cases.mjs')
    f=dest/'actor.mjs';s=f.read_text(encoding='utf8').replace('selectPaidLookahead','selectCertifiedPaidReview');f.write_bytes(s.encode())
    f=dest/'run.mjs';s=f.read_text(encoding='utf8')
    s=replace(s,"'mechanism.mjs',","'mechanism.mjs','proof-cases.mjs',")
    s=replace(s,"protocol.version+'/'+arm","protocol.version+'/certified/'+arm")
    f.write_bytes(s.encode())
    f=dest/'score.py';s=f.read_text(encoding='utf8')
    s=replace(s,"protocol['version']+'/'+arm","protocol['version']+'/certified/'+arm");f.write_bytes(s.encode())
    f=dest/'forecast.py';s=f.read_text(encoding='utf8')
    s=replace(s,"        if arm=='active' and read-skip>1e-12:model=named",
        """        lower=p-price
        # Imitating either conditional optimum loses at most the span in the other world.
        upper=lower+min(p,1-p)*sum(q*max(1,price) for _ in range(h))
        assert lower-1e-12<=read-skip<=upper+1e-12
        bounded=upper < -1e-12
        terms.update(method='bounded' if bounded else 'exact', lower=lower, upper=upper)
        if bounded:
            for key in ('readQ','skipQ','advantage'):del terms[key]
        elif arm=='active' and read-skip>1e-12:model=named""")
    f.write_bytes(s.encode())
    f=dest/'grade.py';s=f.read_text(encoding='utf8').replace("endorsed=terms['advantage']>1e-12",
        "endorsed=terms['method']=='exact' and terms['advantage']>1e-12");f.write_bytes(s.encode())
    return dest


def compare(dest):
    sys.path.insert(0,str(dest))
    from compare import canonical, idmap, paths
    from grade import study
    from score import unpack
    orig=json.loads((here/'results.json').read_bytes())
    fresh=study(here/'certified-runs')
    metrics={}
    for provider,v in fresh.items():
        assert v['net']==orig[provider]['net'] and v['strata']==orig[provider]['strata'] and v['budgetPass']
        base=unpack(here/'runs'/(provider+'.json.gz'))
        test=unpack(here/'certified-runs'/(provider+'.json.gz'))
        one,two=idmap(base),idmap(test)
        assert one.keys().isdisjoint(two.keys())
        counts=dict(decisions=0,boundedPrices=0,exactPrices=0)
        for (arm,x),(other,y) in zip(paths(base),paths(test),strict=True):
            assert arm==other and bool(x['restored'])==bool(y['restored'])
            for old,new in zip(x['rows'],y['rows'],strict=True):
                a,b=canonical(old,one),canonical(new,two)
                da,db=a['decision'],b['decision']
                assert db['policyVersion']==da['policyVersion'].replace('.v1/','.v1/certified/',1)
                db['policyVersion']=da['policyVersion']
                full=da['context']['statistics']['lookahead'];tested=db['context']['statistics']['lookahead']
                if full:
                    method=tested.pop('method');lower=tested.pop('lower');upper=tested.pop('upper')
                    assert lower-1e-12<=full['advantage']<=upper+1e-12
                    if method=='bounded':
                        counts['boundedPrices']+=1
                        assert upper < -1e-12
                        for key in ('advantage','readQ','skipQ'):
                            assert key not in tested
                            del full[key]
                    else:
                        assert method=='exact';counts['exactPrices']+=1
                assert a==b,(provider,arm)
                counts['decisions']+=1
        metrics[provider]=dict(**counts,uniqueTrunkEligible=len(v['eligible']),
            uniqueTrunkBounded=sum(x['forecast']['method']=='bounded' for x in v['eligible']),
            policyGate=v['promotion'],budgetPass=v['budgetPass'])
    out=here/'certification.json'
    if out.exists():assert json.loads(out.read_bytes())==metrics
    else:
        with out.open('x',encoding='utf8',newline='\n') as f:f.write(json.dumps(metrics,indent=2)+'\n')
    print(metrics)


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('mode',choices=['bind','run','compare','proof']);args=ap.parse_args()
    with tempfile.TemporaryDirectory(dir=repo/'.verifier-tmp',prefix='certified-price-') as work:
        dest=stage(Path(work),bind=args.mode=='bind')
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=dest,check=True)
        raw=(dest/'binding.json').read_bytes()
        if args.mode=='bind':
            with (here/'certified-binding.json').open('xb') as f:f.write(raw)
        else:
            assert (here/'certified-binding.json').read_bytes()==raw
            if args.mode=='run':
                subprocess.run(['node','--import','tsx','run.mjs',here/'certified-runs'],cwd=dest,check=True)
            elif args.mode=='proof':
                subprocess.run(['node','--import','tsx','proof-cases.mjs'],cwd=dest,check=True)
            else:compare(dest)
