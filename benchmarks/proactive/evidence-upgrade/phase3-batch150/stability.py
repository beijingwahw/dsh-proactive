"""Retrospective matched-access controls on B149 with its original 64 tapes.
Reports contributions separately. Do not treat mirrors or tapes as sources."""
import hashlib,sys,json
from math import fsum
from confirm import HERE,read,simulate,js,check

def grade():
    prefix='../phase3-batch149/'
    data=read(prefix+'inputs')
    meta={c['key']:c for c in read(prefix+'protocol')['cases']}
    original=read(prefix+'sensitivity')
    validation=read(prefix+'path-redraw')
    groups={str(i):[] for i in data['eligible']}
    rows=[]
    for rep,expected in enumerate(validation['rows']):
        sums={}
        for c in data['cases']:
            x=meta[c['key']]
            group=str(x['source'])
            key=group+'-'+str(x['repeat'])
            raw=hashlib.shake_256(js([original['seed'],key,rep]).encode()).digest(800)
            tape=([n%2 for n in raw[:32]],[int.from_bytes(raw[i:i+6],'big') for i in range(128,704,6)],[])
            for mode in ('guard','actual','full'):
                result=simulate(c,mode,tape)
                s=sums.setdefault(group,{}).setdefault(mode,dict(hits=0,later=0,reads=0))
                for k in s:s[k]+=result[k]
        def summarize(parts):
            out={}
            for mode in ('guard','actual','full'):
                row={k:sum(x[mode][k] for x in parts) for k in ('hits','later','reads')}
                row['units']=105*row['hits']-4*row['reads']
                out[mode]=row
            return out
        for group,s in sums.items():groups[group].append(summarize([s]))
        row=summarize(list(sums.values()))
        assert row['guard']['later']==expected['later'] and row['guard']['reads']==expected['reads']
        assert row['guard']['hits']==expected['rescues']+original['rows'][rep]['free']['hits']
        rows.append(row)
    def diffs(series):
        out={}
        for left,right in [('actual','guard'),('full','actual'),('full','guard')]:
            r={}
            for metric in ('later','units','reads'):
                v=[(x[left][metric]-x[right][metric])/(10 if metric=='units' else 1) for x in series]
                r['logical' if metric=='units' else metric]=dict(mean=fsum(v)/64,wins=sum(d>0 for d in v),
                    losses=sum(d<0 for d in v),minimum=min(v),maximum=max(v))
            out[left+'-'+right]=r
        return out
    sources={i:diffs(r) for i,r in groups.items()}
    return dict(postHoc=True,pooled=diffs(rows),sources=sources,rows=rows)

if __name__=='__main__':
    if not __debug__:raise SystemExit('assertions required')
    out=grade()
    print(out['pooled'])
    if sys.argv[1:]==['--record']:
        with (HERE/'stability.json').open('x',newline='\n') as f:json.dump(out,f,allow_nan=False,indent=2)
    else:
        assert not sys.argv[1:]
        check(read('stability'),out)
