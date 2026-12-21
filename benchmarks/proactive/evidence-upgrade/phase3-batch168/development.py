"""Previous sources are known, secondary and never used for a gate."""
import subprocess
from grade_factorial import emit
from factorial_oracle import *
BATCHES=[155,156,158,159,160,162,163,164,165,166]

def simulate(row,data,cfg):
    mode=row['mode']
    k=row['k']
    cases=data['cases'][k::4]
    streams=[x['key'] for x in cases]
    tape=cfg['tapes'][k]
    protocol=data['protocol']
    states=start(len(cases))
    history={'items':[]}
    daily=decision=None
    spent=hits=changed=offers=blocked=0
    integrated=0.
    for i,step in enumerate(row['path']):
        if i==64:
            def forbidden(q):raise AssertionError(q)
            spec,proof,states=review(mode,states,history['items'],tape[i],forbidden)
            check(row['audit'],dict(spec=spec,proof=proof))
            decision=proof['decision']
            daily=controller(mode,decision,states,protocol,streams)
        req=daily.offer() if daily else None
        check(step['request'],req)
        if req:
            offers+=int(bool(req['choices']))
            if req['next']:
                q=req['next']
                bit=cases[q['stream']]['values'][q['index']][1-q['role']]<=1000
                assert step['witness']['qualifies']==bit
                daily.accept(q,step['witness'])
                spent+=1
            else:assert step['witness'] is None
        p=plan(states,mode,i,[c['swaps'][i] if i<32 else 0 for c in cases],spent,tape[i],decision,daily)
        first=[q['first'] for q in p['quotes']]
        assert step['first']==first and step['selected']==p['selected']
        check(step['authorization'],p['authorization'])
        samples=[]
        facts=[]
        if daily:
            changed+=int(p['selected']!=daily.b)
            blocked+=int(not p['authorization']['allowed'])
        for j,c in enumerate(cases):
            z=[v<=1000 for v in c['values'][i]]
            draw=c['draws'][i][1]
            paid=j==p['selected']
            chosen,hit,probe=observation(z,draw,first[j],paid)
            f,ref,_=observation(z,draw,first[j],False)
            samples.append(dict(role=f,hit=ref,disclosed=z[1-f] if paid and chosen!=first[j] else None))
            facts.append(dict(chosen=chosen,hit=hit,inspected=probe,draw=draw))
            if daily:
                hits+=hit-observation(z,draw,first[j],j==daily.b)[1]
                state=2*int(z[0])+int(z[1])
                integrated+=UTILITY[first[j]+2*paid][state]-UTILITY[first[j]+2*(j==daily.b)][state]
        states,bound=update(states,mode,i,samples,p,history,facts,protocol,streams,daily)
        spent+=int(p['selected'] is not None)
        check(step['state'],dict(cursor=i+1,reads=spent,samples=samples,weights=sha([s['allocation'] for s in states]),
            directWeights=sha([s['direct'] for s in states]),bound=bound))
        if daily:assert daily.floor<=hits*105-4*daily.used
    assert len(row['path'])==96
    return dict(offers=offers,audits=daily.used,changes=changed,blocked=blocked,hits=hits,
        logical=round(hits*10.5-.4*daily.used,8),integrated=round(integrated-.4*daily.used,8))

def main():
    result={}
    with subprocess.Popen(['node','--import','tsx',str(HERE/'development.mjs')],stdout=subprocess.PIPE) as process:
        for batch in BATCHES:
            folder=HERE.parent/f'phase3-batch{batch}'
            data=json.loads((folder/'inputs.json').read_bytes())
            cfg=json.loads((folder/'protocol.json').read_bytes())
            assert json.loads((folder/'prior.json').read_bytes())==base.prior
            result[str(batch)]=[]
            for k in range(4):
                panel={}
                for mode in MATCH:
                    row=json.loads(process.stdout.readline())
                    assert (row['batch'],row['k'],row['mode'])==(batch,k,mode)
                    panel[mode]=simulate(row,data,cfg)
                result[str(batch)].append(panel)
        assert process.stdout.read()==b'' and process.wait()==0
    total={mode:{key:round(fsum(x[mode][key] for block in result.values() for x in block),8)
            for key in panel[mode]} for mode in MATCH}
    for panels in result.values():
        for row in panels:
            assert all(row[m]['audits']==row['masked']['audits'] for m in PAID)
            assert row['masked']['hits']==row['unpaid']['hits']
    print(total)
    emit('development',dict(exploratory=True,panels=result,pooled=total))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
