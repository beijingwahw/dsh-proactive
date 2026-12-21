from agreement_oracle import HERE,HI,plan,learn,start,check,sha
import subprocess,json

def main():
    case=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'regression.mjs')]))
    assert len(case['modes'])==12 and len(case['dates'])==12*96
    for k,row in enumerate(case['dates']):
        i=k%96
        mode=case['modes'][k//96]
        if i==0:
            states,spent,history=start(3),0,{}
        p=row['plan']
        q=plan(states,mode,i,[0]*3,spent,p['coin'])
        check(p,q)
        samples=[]
        for offer,f in zip(q['quotes'],row['facts'],strict=True):
            first=offer['first']
            direct=first^int(f['draw']>=HI)
            truth=f['hit'] if f['chosen']==direct else f['inspected']
            other=None
            if f['inspected'] is not None and f['chosen']!=first:
                other=f['inspected'] if f['chosen']==direct else f['hit']
            samples.append(dict(role=direct,hit=truth,disclosed=other))
        states=learn(states,mode,i,samples,q,history)
        spent+=int(q['selected'] is not None)
        check(row['state'],dict(samples=samples,cursor=i+1,reads=spent,weights=sha([s['allocation'] for s in states]),
            directWeights=sha([s['direct'] for s in states])))
    print('All 1152 synthetic precommit and outcome steps verified.')


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
