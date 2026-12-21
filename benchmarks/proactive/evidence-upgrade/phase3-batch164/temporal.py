"""Exploratory with earlier archives. Scores do not change the prospective gate."""
import subprocess
from grade_transfer import HERE,read,emit,check,sha,base,plan,learn,start,HI,LO,GRID,MODES
from audit_oracle import review
from math import fsum
import hashlib,json

BATCHES=[155,156,158,159,160,162,163,164]

def simulate(row,inputs,cfg):
    k=row['k']
    cases=inputs['cases'][k::4]
    keys=[x['key'] for x in cases]
    tape=cfg['tapes'][k]
    states=start(len(cases))
    history={'items':[]}
    spent=0
    decision=None
    active=[0,0]
    valid=[0,0]
    future=[0,0]
    late=[0,0]
    integrated=[0.,0.]
    predicted=[0.,0.]
    for i,step in enumerate(row['path']):
        if i==64:
            def lookup(q):
                f=row['path'][q['index']]['first'][q['stream']]
                return cases[q['stream']]['values'][q['index']][1-f]<=1000
            reviews={m:review(m,history['items'],tape[i],lookup)[1] for m in MODES[:6]}
            check(row['audit']['proof'],reviews['adaptive'])
            check(row['audit']['spec']['items'],history['items'])
            assert valid[1]-valid[0]==sum(q['sign']*lookup(q) for q in history['items'])
            decision=reviews['adaptive']['decision']
            spent+=len(reviews['adaptive']['steps'])
        p=plan(states,'adaptive',i,[x['swaps'][i] if i<32 else 0 for x in cases],spent,tape[i],decision)
        first=[q['first'] for q in p['quotes']]
        assert step['first']==first and step['selected']==p['selected'] and step['alternatives']==p['alternatives']
        samples=[]
        facts=[]
        for j,c in enumerate(cases):
            v=[x<=1000 for x in c['values'][i]]
            a=first[j]
            draw=c['draws'][i][1]
            paid=p['selected']==j
            reference=a^int(draw>=HI)
            chosen=a^int(draw>=(LO if paid and not v[a] else HI))
            facts.append(dict(hit=v[chosen],chosen=chosen,draw=draw))
            samples.append(dict(role=reference,hit=v[reference],
                disclosed=v[1-reference] if paid and chosen!=a else None))
            if i>=48:
                for m,jj in enumerate(p['alternatives']):
                    if j!=jj:continue
                    opportunity=not v[a] and v[1-a]
                    rescue=int(LO<=draw<HI and opportunity)
                    if i<64:
                        valid[m]+=rescue
                        active[m]+=int(LO<=draw<HI and not v[a])
                    else:
                        future[m]+=rescue
                        if i>=80:late[m]+=rescue
                        integrated[m]+=opportunity*(HI-LO)/GRID
                        predicted[m]+=p['quotes'][j]['net']
        states=learn(states,'adaptive',i,samples,p,history,facts,inputs['protocol'],keys)
        spent+=int(p['selected'] is not None)
        check(step['state'],dict(cursor=i+1,reads=spent,samples=samples,weights=sha([x['allocation'] for x in states]),
                       directWeights=sha([x['direct'] for x in states])))
    assert len(row['path'])==96
    historical=10.5*(valid[1]-valid[0])
    futureDelta=10.5*(future[1]-future[0])
    stable=10.5*(integrated[1]-integrated[0])
    outcomes={}
    for m,proof in reviews.items():
        low,high=proof['stop']['lower'],proof['stop']['upper']
        assert 10.5*low<=historical<=10.5*high
        p=proof['decision']['probabilities'][1]
        cost=.4*len(proof['steps'])
        outcomes[m]=dict(reads=len(proof['steps']),choice=proof['decision']['choice'],p=p,
            historicalLoss=max(0,historical)-p*historical+cost,expected=p*futureDelta-cost,
            realized=proof['decision']['choice']*futureDelta-cost,integrated=p*stable-cost)
    if row['batch']==164:
        native=read('native')['panels'][k]
        for m,stats in outcomes.items():
            assert native[m]['probability']==stats['p']
            for key,field in [('realized','logical'),('expected','expectedLogical')]:
                assert abs(stats[key]-native[m][field]+native['first'][field])<1e-8
            assert abs(native[m]['reviewCost']-stats['historicalLoss'])<1e-8
    return dict(history=historical,future=futureDelta,late=10.5*(late[1]-late[0]),integrated=stable,
        predicted=predicted[1]-predicted[0],terms=len(history['items']),opportunities=active,outcomes=outcomes)


def pool(panels):
    methods={m:{field:round(fsum(v['outcomes'][m][field] for v in panels),8)
                  for field in ('historicalLoss','reads','expected','realized','integrated')} for m in MODES[:6]}
    return dict(methods=methods,agreement=sum(x['history']*x['future']>0 for x in panels),
        reversal=sum(x['history']*x['future']<0 for x in panels),
        tie=sum(x['history']*x['future']==0 for x in panels),
        questions=sum(x['terms'] for x in panels),
        forecast=round(fsum(x['predicted'] for x in panels),8),
        different=sum(x['outcomes']['one']['reads']!=x['outcomes']['adaptive']['reads'] for x in panels))


def main():
    rows=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'temporal.mjs')]))
    assert [(x['batch'],x['k']) for x in rows]==[(b,k) for b in BATCHES for k in range(4)]
    reports={}
    allpanels=[]
    for b in BATCHES:
        folder=HERE.parent/f'phase3-batch{b}'
        data=json.loads((folder/'inputs.json').read_bytes())
        cfg=json.loads((folder/'protocol.json').read_bytes())
        assert hashlib.sha256((folder/'protocol.json').read_bytes()).hexdigest()==data['protocol']
        assert json.loads((folder/'prior.json').read_bytes())==base.prior
        panels=[simulate(row,data,cfg) for row in rows if row['batch']==b]
        pooled=pool(panels)
        reports[str(b)]=dict(panels=panels,pooled=pooled)
        allpanels.extend(panels)
        m=pooled['methods']
        print(b,[(x['history'],x['future']) for x in panels],round(m['adaptive']['expected']-m['none']['expected'],2))
    print(pool(allpanels))
    emit('temporal',dict(exploratory=True,groups=reports,previous=pool(allpanels[:-4]),all=pool(allpanels)))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
