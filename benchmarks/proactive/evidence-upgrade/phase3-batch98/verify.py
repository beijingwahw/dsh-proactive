"""Audit panel admission, fixed source data, branch receipts and deliveries."""
import gzip
import hashlib
import json
from pathlib import Path
import runpy
import re
from urllib.parse import unquote
from datetime import datetime
from bisect import bisect_left

from grade import here,study
from branches import execute
from opportunity import audit as opportunity
from compare import compare

sha=lambda raw:hashlib.sha256(raw).hexdigest()
week=604800000


def audit_calendar():
    protocol=json.loads((here/'protocol.json').read_bytes())
    admission=json.loads((here/'admission.json').read_bytes())
    index=json.loads((here/'release-times.json').read_bytes())
    start,cutoff,end=[datetime.fromisoformat(protocol[k].replace('Z','+00:00')) for k in ('start','split','end')]
    times=lambda t:round(t.timestamp()*1000)
    dates=list(range(times(start)+week,times(end)+1,week))
    published={}
    for f in (here/'registries').glob('*.json.gz'):
        package=json.loads(gzip.decompress(f.read_bytes()))
        n=unquote(f.name[:-8])
        assert n==package['name']
        entries=[]
        for v,stamp in package['time'].items():
            if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)',v) or v not in package['versions']: continue
            utc=datetime.fromisoformat(stamp.replace('Z','+00:00'))
            if utc<=end: entries.append([v,times(utc)])
        assert sorted(entries)==sorted(index[n])
        published[n]=entries
    assert set(published)==set(index)=={n for p,cs in protocol['candidates'] for n in [p,*cs]}
    admitted=[]
    wanted={}
    for p,cs in protocol['candidates']:
        offerings={d:{} for d in dates}
        for n in cs:
            for v,stamp in sorted(published[n],key=lambda x:(x[1],x[0])):
                if stamp>times(start): offerings[dates[bisect_left(dates,stamp)]][n]=v
        rows=[]
        for at in dates:
            v=max((v for v,t in published[p] if t<=at),key=lambda x:tuple(int(s) for s in x.split('.')))
            rows.append(dict(at=at,version=v,candidates=[[n,offerings[at][n]] for n in cs if n in offerings[at]]))
        # Independent dynamic program: choose zero or one index per increasing major
        # with a prior strictly lower offered major and disjoint complete evaluation windows.
        offered=[r for r in rows if r['candidates']]
        eligible=[r for i,r in enumerate(offered) if r['at']>times(cutoff) and r['at']+12*week<=times(end)
                  and any(int(q['version'].split('.')[0])<int(r['version'].split('.')[0]) for q in offered[:i])]
        dp=[]
        for i,r in enumerate(eligible):
            dp.append(1+max((dp[j] for j,q in enumerate(eligible[:i])
                if q['at']+12*week<r['at'] and int(q['version'].split('.')[0])<int(r['version'].split('.')[0])),default=0))
        bound=max(dp,default=0)
        assert bound==admission['support'][p]['optimisticNonoverlapUpperBound']
        if bound>=3 and len(admitted)<2:
            admitted.append(p)
            assert rows==admission['streams'][p]
            for r in rows:
                for n,v in [[p,r['version']],*r['candidates']]:
                    wanted[n+'@'+v]=(n,v)
    assert admitted==admission['selected'] and len(admitted)==2
    raw=(here/'inputs.json.gz').read_bytes()
    assert sha(raw)==(here/'input.sha256').read_text().strip()
    corpus=json.loads(gzip.decompress(raw))
    assert corpus['streams']==admission['streams'] and set(corpus['members'])==set(wanted)
    # Check the stored SRI against its independent frozen registry source.
    from urllib.parse import quote
    import base64
    for n in {n for n,v in wanted.values()}:
        package=json.loads(gzip.decompress((here/'registries'/(quote(n,safe='')+'.json.gz')).read_bytes()))
        for key,(name,v) in wanted.items():
            if name!=n: continue
            m=corpus['members'][key]
            dist=package['versions'][v]['dist']
            assert m['integrity']==dist['integrity'] and dist['tarball'].endswith('/'+name.split('/')[-1]+'-'+v+'.tgz')
            body=base64.b64decode(m['bytes'],validate=True)
            manifest=json.loads(body)
            assert sha(body)==m['digest'] and (manifest['name'],manifest['version'])==(n,v)
    return len(wanted)


def compare_branches(results,paths):
    assert set(paths)==set(results['interventions'])
    for provider,analysis in results['interventions'].items():
        eligible={e['decision']:e for e in analysis['events'] if 'contentGain' in e}
        assert set(eligible)=={e['origin'] for e in paths[provider]} and len(eligible)==len(paths[provider])
        for path in paths[provider]:
            origin=path['origin']
            event=eligible[origin]
            ex,mask,skip=(path['arms'][a] for a in ('exposed','masked','skipped'))
            assert ex['visibleAtStart']==[*mask['visibleAtStart'],origin]
            assert mask['visibleAtStart']==skip['visibleAtStart'] and origin not in mask['visibleAtStart']
            assert ex['indexCost']==mask['indexCost']==.25 and skip['indexCost']==skip['indexCredit']==0
            assert ex['indexCredit']==mask['indexCredit'] and ex['indexCredit']-.25==event['immediate']
            for arm,key in ((ex,'exposedFuture'),(mask,'maskedFuture'),(skip,'skipIndexFuture')):
                assert arm['sourceDecision']==origin
                assert [d['decision']['chosen'] for d in arm['decisions']]==event[key]
                assert arm['futureNet']==event[key+'Net']
                future_net=0
                previous=path['at']
                for d in arm['decisions']:
                    forecast=d['decision']
                    chosen=forecast['chosen']
                    assert previous<d['at']<=path['at']+12*week
                    previous=d['at']
                    assert forecast['id']=='/'.join((origin,arm['arm'],str(d['at']))) and chosen in forecast['candidates']
                    assert forecast['budget']==.25 and forecast['behaviorProbabilities']=={n:int(n==chosen) for n in forecast['candidates']}
                    assert (chosen=='@skip')==(d['grant'] is None)
                    if d['grant']:
                        g=d['grant']
                        assert g['receipt']==forecast['id'] and g['price']==.25 and type(g['hit']) is int and g['hit'] in (0,1)
                        future_net+=g['hit']-g['price']
                assert future_net==arm['futureNet']
            assert ex['futureNet']-mask['futureNet']==event['contentGain']
            assert ex['indexCredit']-ex['indexCost']+ex['futureNet']-skip['futureNet']==event['totalGain']


if __name__=='__main__':
    import argparse
    if not __debug__: raise RuntimeError('assertions must be enabled')
    parser=argparse.ArgumentParser()
    parser.add_argument('root',nargs='?',type=Path,default=here)
    parser.add_argument('--record',action='store_true',help='write reports into a fresh replay directory')
    args=parser.parse_args()
    root=args.root.resolve()
    audit_calendar()
    if root==here:
        if args.record: parser.error('original delivery is frozen; record a fresh replay directory')
        for name,digest in json.loads((here/'binding.json').read_bytes()).items():
            assert sha((here.parents[3]/name).read_bytes())==digest,name
    if root==here:
        oracle=json.loads((here/'cross-version.json').read_bytes())
        assert compare(root,here/'node22')==oracle['arms']
        # Verify the repeat's original receipt/digest, operation and attempt bindings independently.
        study(here/'node22')
        assert runpy.run_path(str(here/'positive-control.py'))['check']()==json.loads((here/'positive-control.json').read_bytes())
    results,diagnostics=study(root)
    paths=execute(root)
    compare_branches(results,paths)
    outputs={'results.json':results,'diagnostics.json':diagnostics,'opportunity.json':opportunity(root,paths),
             'branch-traces.json.gz':paths}
    if args.record and any((root/f).exists() for f in outputs):
        raise FileExistsError('use a fresh report destination')
    for name,obj in outputs.items():
        file=root/name
        if args.record:
            raw=(json.dumps(obj,indent=None if name.endswith('.gz') else 2)+'\n').encode()
            with file.open('xb') as out: out.write(gzip.compress(raw,mtime=0) if name.endswith('.gz') else raw)
        content=file.read_bytes()
        assert json.loads(gzip.decompress(content) if name.endswith('.gz') else content)==obj,name
    print('passed: public-only admission, independent calendar bounds, original decisions, all counterfactual branches and costs')
