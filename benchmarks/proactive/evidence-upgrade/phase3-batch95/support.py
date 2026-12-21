"""Audit single-decision support on the active policy's own logged histories. Do not extrapolate to another trajectory."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from study import here, legacy, stage


def summarize(rows, price):
    if not rows:
        return dict(status='no-samples',count=0,covered=0,effectiveSampleSize=0,opeMean=None,bounds=None)
    weights=[]
    covered=0
    lower=upper=0.0
    missing=0
    for r in rows:
        prop=r['targetProbabilityUnderBehavior']
        if prop is None:
            missing+=1
            if r['target']==r['chosen']:
                lower+=r['net'];upper+=r['net']
            elif r['target']!='@skip':
                lower-=price;upper+=1-price
            continue
        elif prop==1 and r['target']==r['chosen']:
            weights.append(1)
            covered+=1
            lower+=r['net'];upper+=r['net']
            continue
        elif prop!=0 or r['target']==r['chosen']:
            raise ValueError('audit expects a logged deterministic assignment')
        weights.append(0)
        if r['target']!='@skip':
            lower-=price;upper+=1-price
    total=sum(weights)
    ess=total**2/sum(w*w for w in weights) if total else 0
    n=len(rows)
    status='missing-propensity' if missing else 'full-observed-support' if covered==n else 'insufficient-action-support'
    return dict(status=status,count=n,covered=covered,missingPropensities=missing,
                effectiveSampleSize=None if missing else ess,maximumWeight=None if missing else max(weights),totalWeight=None if missing else total,
                opeMean=lower/n if covered==n else None,bounds=[lower/n,upper/n])


def report(dest):
    sys.path.insert(0,str(dest))
    from grade import study as independent
    from score import fit, parse, unpack, windows, price
    scores=independent(here/'runs')
    assert scores==json.loads((here/'results.json').read_bytes())
    result={}
    for p,scored in scores.items():
        trajectory=unpack(here/'runs'/(p+'.json.gz'))['policies']['active']
        calendar=windows(p)
        history=[]
        comparisons={a:[] for a in ('active','range','all-ties','bit')}
        for raw in trajectory['rows']:
            row=parse(raw);d=row['decision'];w=d['context']['window'];i=w['index'];chosen=d['chosenModel']
            goal=parse(row['grant']['goal']) if row['grant'] else None
            if w['evaluation']:
                for arm, records in comparisons.items():
                    target=fit(calendar,i,history,arm)[0]
                    if arm=='active':assert target==chosen
                    behavior=d['behaviorProbabilities']
                    records.append(dict(index=i,receipt=d['id'],window=d['nodeId'],chosen=chosen,target=target,
                                        targetProbabilityUnderBehavior=behavior.get(target),net=int(bool(goal and goal['status']=='excluded'))-price*int(goal is not None)))
            if goal:
                assert goal['sourceDecision']==d['id']
                history.append(dict(index=i,id=d['id'],name=chosen,upstream=w['version'],eval=w['evaluation'],
                    declaration=goal['range'],hit=int(goal['status']=='excluded')))
        summarized={a:dict(**summarize(rows,price),rows=rows) for a,rows in comparisons.items()}
        assert abs(summarized['active']['opeMean']*len(comparisons['active'])-scored['net']['active'])<1e-10
        paired={}
        for key,s in scored['strata'].items():
            n=s['count']
            paired[key]=dict(count=n,status='observed-sample' if n else 'no-eligible-decisions',
                sampleMeanFuture=s['future']/n if n else None,sampleMeanNet=s['net']/n if n else None,
                meetsRegisteredSupport=s['eligibleSupport'])
        result[p]=dict(singleDecision=summarized,pairedEquality=paired)
    return result


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('--write',action='store_true');args=ap.parse_args()
    assert summarize([], .25)['opeMean'] is None
    unknown=[dict(target='x',chosen='x',targetProbabilityUnderBehavior=None,net=.75)]
    missing=summarize(unknown,.25)
    assert missing['status']=='missing-propensity' and missing['opeMean'] is None and missing['effectiveSampleSize'] is None
    with tempfile.TemporaryDirectory(dir=legacy.repo/'.verifier-tmp',prefix='review-support-') as d:
        dest=stage(Path(d))
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=dest,check=True)
        assert (dest/'binding.json').read_bytes()==(here/'binding.json').read_bytes()
        output=report(dest)
    file=here/'support.json'
    if args.write:
        with file.open('x',encoding='utf8',newline='\n') as f:f.write(json.dumps(output,indent=2)+'\n')
    else:assert json.loads(file.read_bytes())==output
    for p,v in output.items():print(p,{arm:(r['status'],r['covered'],r['effectiveSampleSize']) for arm,r in v['singleDecision'].items()})
