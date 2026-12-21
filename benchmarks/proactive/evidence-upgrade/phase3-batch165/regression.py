from value_oracle import *
import subprocess

def main():
    case=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'regression.mjs')]))
    assert case['modes']==MODES and len(case['dates'])==960
    for k,row in enumerate(case['dates']):
        i=k%96
        mode=case['modes'][k//96]
        if i==0:
            states,spent,history=start(3),0,{'items':[]}
            decision=None
        p=row['plan']
        if i==64:
            spec,proof,states=review(mode,states,history['items'],p['coin'],lambda q:(q['index']+q['stream'])%3!=0)
            check(case['audits'][k//96],dict(spec=spec,proof=proof))
            spent+=len(proof['steps'])
            decision=proof['decision']
        q=plan(states,mode,i,[0]*3,spent,p['coin'],decision)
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
        states=learn(states,mode,i,samples,q,history,row['facts'],case['protocol'],case['streams'])
        spent+=int(q['selected'] is not None)
        check(row['state'],dict(samples=samples,cursor=i+1,reads=spent,weights=sha([s['allocation'] for s in states]),
            directWeights=sha([s['direct'] for s in states])))
    print('Conditional evidence, two-step complementarity and 960 synthetic precommit and outcome steps verified.')


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
