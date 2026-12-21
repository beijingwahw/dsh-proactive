import json,subprocess
from pathlib import Path
from grade import fresh,expire,check,previous,plan,start,shuffle,sha,HI
from enumerate_design import compute

def main():
    data=json.loads(subprocess.check_output(['node','--import','tsx',str(Path(__file__).with_suffix('.mjs'))]))
    assert data['bins']==8320
    for sample in data['samples']:
        check(sample['design'],compute(sample['states'],sample['first'],True))
    assert len(data['runs'])==96*10
    for m,run in enumerate(data['runs']):
        p=run['plan']
        i=m%96
        if i==0:
            states=start(3)
            context=fresh(3)
            history=[]
            spent=0
        if i==32:initial=states
        mode=p['mode']
        wanted=plan(states,mode,i,[0,0,0],spent,p['coin'],context)
        check(p,wanted)
        assert p['probabilities']==wanted['probabilities']
        samples=[]
        for j,f in enumerate(run['facts']):
            ref=int(f['draw']>=HI)^p['quotes'][j]['first']
            bit=f['hit'] if ref==f['chosen'] else f['inspected']
            other=None if f['inspected'] is None or f['chosen']==p['quotes'][j]['first'] else (
                f['inspected'] if ref==f['chosen'] else f['hit'])
            samples.append(dict(role=ref,hit=bit,disclosed=other))
        extra=expire(wanted,samples,run['facts'],context)
        if 32<=i<48:history.append(samples)
        states=previous.learn(states,mode,i,samples)
        if mode=='expiry-shuffle' and i==47:states=shuffle(initial,history)
        spent+=int(p['selected'] is not None)
        check(run['state'],dict(samples=samples,cursor=i+1,reads=spent,
              weights=sha([x['allocation'] for x in states]),directWeights=sha([x['direct'] for x in states]),**extra))
    print('Verified',len(data['runs']),'synthetic steps and',data['bins'],'integer boundaries')

if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    main()
