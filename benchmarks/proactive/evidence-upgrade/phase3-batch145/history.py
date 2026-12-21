"""Post-hoc mechanism study on fixed files. Train three policies, then lock
the preferred role. Evaluate with identical inspections or with no inspections.
No dependence on evaluation outcomes during training. No IPS claim.
"""
import json,sys,gzip
from math import fsum
from load import load
from policy import HERE,four,native,check

W=four.old.states(False)
MODES=['paid','inspectionOnly','free','static']
def training(c,mode):
    w=[1/75]*75
    rows=[]
    for i in range(32):
        read=mode!='free' and i%4==0
        j=four.first(four.old.predictor(W,w))
        y=[0<=x<=1000 for x in c['values'][i]]
        labels,row=native.fit.observe(y,j,read,c['draws'][i][1])
        if mode=='inspectionOnly' and read:labels[j^1]=None
        if mode!='static':w=four.old.posterior(W,w,labels)
        rows.append(row)
    return w,rows

def evaluate(c,rank,start,read):
    pay=[]
    path=[]
    for i in range(32,96):
        y=[0<=x<=1000 for x in c['values'][i]]
        paid=read and i%4==0
        # Every native frozen inspection in this corpus was a half-half
        # lottery. Other histories are forced to that same external schedule.
        j=int(c['coins'][(i-32)//4]>=2**47) if paid else rank
        _,row=native.fit.observe(y,j,paid,c['draws'][i][1])
        pay.append(four.expected(y,j,paid))
        path.append(row)
    hits=sum(x[3] for x in path)
    reads=sum(x[1] for x in path)
    trainingCost=4*sum(x[1] for x in start)
    return dict(hits=hits,unpaid=sum(x[3] for i,x in enumerate(path) if i%4),
        conditional=fsum(pay),reads=reads,
        netIncludingTrainingReads=(105*hits-22*64-4*reads-trainingCost)/10),path

def grade():
    data,spec,digest=load()
    scores=json.loads((HERE/'scores.json').read_bytes())
    assert scores['inputs']==digest
    rows=[]
    for c,r in zip(data['cases'],scores['paths'],strict=True):
        assert r['key']==c['key']
        with gzip.open(HERE/'traces'/(c['key']+'-frozen.json.gz')) as f:t=json.load(f)
        assert all(json.loads(w['receipt'])['acquisition']['parts']==[0,8,8] for w in t['windows'][32::4])
        assert r['scores']['reset']['path'][32:]==r['scores']['static']['path'][32:]
        out={}
        for mode in MODES:
            w,start=training(c,mode)
            rank=four.first(four.old.predictor(W,w))
            matched,path=evaluate(c,rank,start,True)
            free,_=evaluate(c,rank,start,False)
            if mode in ('paid','static'):
                which='frozen' if mode=='paid' else 'static'
                assert start+path==[x[:4] for x in r['scores'][which]['path']]
                if mode=='paid':check(w,t['checkpoints'][0]['weights'])
            out[mode]=dict(rank=rank,trainingHits=sum(x[3] for x in start),trainingReads=sum(x[1] for x in start),
                matched=matched,noRead=free)
        rows.append(dict(key=c['key'],source=r['source'],scores=out))
    def totals(group):
        def summary(k):
            values=[row['scores'][k] for row in group]
            out={m:sum(x[m] for x in values) for m in ['trainingHits','trainingReads']}
            for arm in ('matched','noRead'):
                out[arm]={m:fsum(x[arm][m] for x in values) for m in values[0][arm]}
            out['differentRankVsPaid']=sum(r['scores'][k]['rank']!=r['scores']['paid']['rank'] for r in group)
            return out
        return {k:summary(k) for k in MODES}
    return dict(kind='post-hoc fixed-revision replay',promotion=False,pooled=totals(rows),
        sources={str(k):totals([r for r in rows if r['source']==k]) for k in data['eligible']},rows=rows)

if __name__=='__main__':
    result=grade()
    print(result['pooled'])
    file=HERE/'history.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(file.read_bytes()),result)
