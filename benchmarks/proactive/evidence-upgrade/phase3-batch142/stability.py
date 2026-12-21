"""Post-hoc stability audit. Fit leave-one-source-out models on training data only.
The test episodes never influence any fit. The deployed policy is unchanged.
"""
from pathlib import Path
from math import fsum
import json,sys
import verify as v

here=Path(__file__).resolve().parent
def mean(xs):
    a=list(xs)
    return fsum(a)/len(a)


def predict(model,x):
    p,q=[fsum(c*j for c,j in zip(row,x,strict=True)) for row in model]
    return (p,q,p+q)


def sign(x):
    return int(x>1e-10)-int(x< -1e-10)


def score(rows):
    def metrics(j):
        pairs=[(p[j],y[j]) for p,y in rows]
        return dict(mse=mean((p-y)**2 for p,y in pairs),
            zero=mean(y*y for _,y in pairs),
            different=sum(sign(y)!=0 for _,y in pairs),
            right=sum(sign(p)*sign(y)>0 for p,y in pairs),
            wrong=sum(sign(p)*sign(y)<0 for p,y in pairs),
            slope=fsum(p*y for p,y in pairs)/fsum(p*p for p,_ in pairs))
    return dict(n=len(rows),near=metrics(0),tail=metrics(1),total=metrics(2),
        shortMse=mean((p[0]-y[2])**2 for p,y in rows))


def evaluate():
    fitted=json.loads((here/'fit.json').read_bytes())
    data=fitted['events']
    assert len(data)==408 and len({tuple(row[:3]) for row in data})==408
    training=json.loads((here.parent/'phase3-batch139'/'corpus.json').read_bytes())
    assert len(set(x['repo'].casefold() for x in training))==len(training)==51
    models=[]
    same=[]
    held=[]
    folds=[]
    for source in range(51):
        train=[(x,y) for i,_,_,x,y in data if i!=source]
        assert len(train)==400
        model=v.fit.ridge(train)
        models.append(model)
        test=[]
        for i,_,_,x,y in data:
            if i==source:
                outcomes=(*y,fsum(y))
                same.append((predict(fitted['coef'],x),outcomes))
                test.append((predict(model,x),outcomes))
        assert len(test)==8
        held+=test
        folds.append(dict(source=source,coef=model,score=score(test)))
    entries=json.loads((here/'support.json').read_bytes())['events']
    observed=json.loads((here/'contrast.json').read_bytes())['rows']
    original={r['decision']:r for r in observed}
    assert len(original)==len(entries)
    audit=[]
    for e in entries:
        a=e['context']
        r=original.pop(a['id'])
        x=a['acquisition']['contrast']['features']
        p=predict(fitted['coef'],x)
        names=['near','tail','total']
        v.check([r['forecast'][k] for k in names],list(p))
        preds=[predict(model,x) for model in models]
        def stats(j):
            values=[z[j] for z in preds]
            return dict(lo=min(values),hi=max(values),
                flips=sum(sign(z)!=sign(p[j]) for z in values))
        audit.append(dict(key=r['key'],t=r['t'],decision=a['id'],near=stats(0),tail=stats(1),total=stats(2)))
    assert not original
    summary={k:sum(r[k]['flips']>0 for r in audit) for k in ['near','tail','total']}
    return dict(scope='Exploratory. Signed unpaid contrasts. Hold out all tapes and mirrors of a source together.',
        fit=score(same),held=score(held),changedOnAnyDeletion=summary,folds=folds,stability=audit)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=evaluate()
    print(out['fit'],out['held'],out['changedOnAnyDeletion'])
    path=here/'stability.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        v.check(json.loads(path.read_bytes()),out)
