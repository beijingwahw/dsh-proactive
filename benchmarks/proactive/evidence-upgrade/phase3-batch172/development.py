"""Check all policy modes on a deterministic mechanism test before archive access."""
import subprocess,json
from excursion_oracle import HERE,MODES,Reference,check,HI


def main():
    data=iter(json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'development.mjs')])))
    for mode in MODES:
        n=3
        ref=Reference(n,mode)
        reads=0
        used=False
        for i in range(96):
            row=next(data)
            assert row['mode']==mode
            p=row['plan']
            wanted=ref.plan(i,p['orders'],reads,p['coin'],used)
            check(p,wanted)
            samples=[]
            for j,f in enumerate(row['facts']):
                first=p['quotes'][j]['first']
                role=first^int(f['draw']>=HI)
                hit=f['hit'] if role==f['chosen'] else f['inspected']
                other=f['hit'] if role!=f['chosen'] else f['inspected'] if role!=first else None
                samples.append(dict(role=role,hit=hit,disclosed=other))
            ref.learn(i,samples,p,row['facts'])
            reads+=int(p['selected'] is not None)
            used=i>=64 and not i%2 and p['selected'] is not None
            check(row['result'],dict(cursor=i+1,reads=reads,spent=used,samples=samples,
                weights=ref.signature,directWeights=ref.direct,evidence=ref.evidence,interval=ref.bounds))
    assert next(data,None) is None
    print('Verified 864 synthetic admissions, decisions, receipts and posteriors.')


if __name__=='__main__':main()
