"""Score directions, not just the count of changed decisions. No tuning."""
from grade import trace,read,emit,HI,LO
from math import fsum,log
import json

def calculate():
    rows=read('logs')
    inputs=read('inputs')
    totals=[]
    joint=[]
    switched=[]
    for panel in range(4):
        streams=inputs['cases'][panel::4]
        modes=['expiry','expiry-mask','expiry-single','expiry-clock','expiry-ttl','expiry-early',
               'expiry-limit','expiry-always','expiry-shuffle']
        plans={}
        for mode in modes:
            days=trace(panel,mode)['days'][48:]
            plans[mode]=[json.loads(day['admission'])['plan'] for day in days]
        # The two test arms are the all-left and all-right extremes of the
        # disagreement tape. All future learned forecasts must still coincide.
        for t,p in enumerate(plans['expiry']):
            i=t+48
            row=rows[48*panel+t]
            opposite=plans['expiry-mask'][t]
            for name in ('alpha','survival','raw','mask','quotes','paired','reference','retain'):
                assert row['plan'][name]==opposite[name]==p[name]
            x=p['selected']
            first=[q['first'] for q in p['reference']]
            def reward(j):
                if j is None:return 0
                k=first[j]
                draw=streams[j]['draws'][i][1]
                y=streams[j]['values'][i]
                return 105*int(y[k]>1000 and y[1-k]<=1000 and LO<=draw<HI)-4
            for mode in modes[1:]:
                y=plans[mode][t]['selected']
                if y!=x:
                    switched.append(dict(panel=panel,index=i,against=mode,actual=x,other=y,delta=(reward(x)-reward(y))/10))
            for k,f in enumerate(row['facts']):
                disclosure=k==p['retain']==p['mask'] and f['chosen']!=first[k]
                if disclosure:
                    assert f['inspected'] is not None
                    z=(2-first[k])*int(f['inspected'])+(1+first[k])*int(f['hit'])
                    a,b=[p[name][k]['joint'][z] for name in ('paired','reference')]
                    joint.append(dict(panel=panel,index=i,stream=k,logRatio=log(a/b),weight=p['alpha'][k]))
                if t<47:
                    assert 0<plans['expiry'][t+1]['survival'][k]<1
                # Full joint labels are only available to this offline scorer.
                v=streams[k]['values'][i]
                z=2*int(v[0]<=1000)+int(v[1]<=1000)
                for mode in ('expiry','expiry-single','expiry-clock','expiry-always','expiry-mask'):
                    q=plans[mode][t]
                    law=q['reference' if mode=='expiry-mask' else 'quotes'][k]['joint']
                    totals.append((mode,t,-log(law[z]),(law[1+first[k]]-int(z==1+first[k]))**2))
    scores=read('scores')['pooled']
    summary={}
    for m in modes[1:]:
        xs=[x for x in switched if x['against']==m]
        values=[x['delta'] for x in xs]
        effect=fsum(values)
        assert abs(effect-(scores['expiry']['logical']-scores[m]['logical']))<1e-8
        late=fsum(x['delta'] for x in xs if x['index']>=72)
        assert abs(late-(scores['expiry']['late']-scores[m]['late']))<1e-8
        summary[m]=dict(disagreements=len(xs),gain=effect,late=late,wins=sum(x>0 for x in values),losses=sum(x<0 for x in values))
    losses={}
    for mode in sorted(set(x[0] for x in totals)):
        losses[mode]=[]
        for half in range(2):
            xs=[x for x in totals if x[0]==mode and x[1]//24==half]
            losses[mode].append(dict(n=len(xs),logLoss=fsum(x[2] for x in xs)/len(xs),
                                     jointEventBrier=fsum(x[3] for x in xs)/len(xs)))
    out=dict(summary=summary,commonPairs=len(joint),informative=sum(abs(x['logRatio'])>1e-9 for x in joint),
             losses=losses,pairs=joint,changes=switched)
    print('Common pairs',len(joint),'different predictions',out['informative'],summary)
    return out

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    emit('evidence',calculate())
