"""Independent counterfactual disclosure and learning verifier."""
from pathlib import Path
import sys,inventory
ROOT_HERE=Path(__file__).resolve().parent
sys.path.append(str(ROOT_HERE.parent/'phase3-batch167'))
from renewal_oracle import *
HERE=ROOT_HERE
DELAYED=['delay-reconcile','delay-learn','delay-both']
MATCH=['reconcile','learn','both','masked','unpaid','passive']
PAID=MATCH[:4]
ONLINE=MATCH+DELAYED
MODES=MATCH+DELAYED+['none','myopic','frozen','static','reset','shuffle']


class Matched(Renewal):
    def use(self):
        return dict(release=self.mode in ('reconcile','both'),update=self.mode in ('learn','both'))

    def assignment(self):
        bids=self.bids(self.w)
        trial=self.mode!='passive' and self.day<=67 and len(self.w)>1 and not (self.used or self.open)
        options=[i for i in range(len(self.w)) if not trial or i!=self.b]
        proposed=options[select([bids[i] for i in options])]
        selected=proposed if self.floor-105>=-LIMIT else self.b
        return trial,proposed,selected

    def offer(self):
        menu=[]
        _,_,stop=self.assignment()
        if not self.used and self.open and self.floor-4>=-LIMIT:
            q=self.open[0]
            idx=1+q['role']
            w=self.w[q['stream']]
            p=fsum(x*row[idx]/(row[0]+row[idx]) for x,row in zip(w,base.cells,strict=True))
            def branch(hit):
                bids=self.bids(replace(self.w,q,hit) if self.use()['update'] else self.w)
                lower=self.floor-4+105*int(not hit and self.use()['release'])
                return dict(floor=lower,choice=self.choose(bids,lower),bids=bids)
            menu.append(dict(question=q,p=p,fail=branch(False),**{'pass':branch(True)}))
        take=bool(menu and self.mode in PAID)
        return dict(version='matched-receipt.v1',mode=self.mode,index=self.day,start=self.floor,
            limit=LIMIT,used=self.used,remaining=1-self.used,posterior=sha(list(map(list,self.w))),
            baseline=self.b,first=self.first,bids=self.bids(self.w),stop=stop,choices=menu,use=self.use(),
            next=menu[0]['question'] if take else None,probabilities=[int(not take),int(take)] if menu else [1])

    def accept(self,q,answer):
        assert self.used==0 and self.mode in PAID and self.open[0]==q
        before,mass=self.floor,self.w
        super().accept(q,answer)
        if not self.use()['release']:self.floor=before-4
        if not self.use()['update']:self.w=mass

    def plan(self,orders,spent,coin):
        out=super().plan(orders,spent,coin)
        trial,proposed,j=self.assignment()
        out['authorization'].update(trial=trial,use=self.use(),proposed=proposed,
            reserve=105*int(proposed!=self.b),allowed=proposed==j)
        out['version']='matched-trial.v1'
        out['selected']=j
        probabilities=[int(k==j) for k in range(len(self.w))]
        out['decision'].update(choice=j,probabilities=probabilities)
        out['readProbabilities']=[0,*probabilities]
        return out

    def settle(self,states,samples,selected,facts):
        # Direct role and hit are reconstructed from the factual route only.
        common=[]
        for j,f in enumerate(facts):
            role=self.first[j]^int(f['draw']>=HI)
            hit=f['hit'] if role==f['chosen'] else f['inspected']
            assert type(hit)==bool and (role,hit)==(samples[j]['role'],samples[j]['hit'])
            common.append(dict(role=role,hit=hit,disclosed=None))
        return super().settle(states,common,selected,facts)



class Delayed(Matched):
    def use(self):
        u=self.mode.removeprefix('delay-')
        return dict(release=u in ('reconcile','both'),update=u in ('learn','both'))
    def offer(self):
        r=super().offer()
        item=r['choices'][0] if r['choices'] else None
        take=bool(item and (item['p']*item['pass']['bids'][item['pass']['choice']] + (1-item['p'])*item['fail']['bids'][item['fail']['choice']] - r['bids'][r['stop']] - 4 > 1e-10))
        if item:
            lower=item['p']*item['pass']['bids'][item['pass']['choice']] + (1-item['p'])*item['fail']['bids'][item['fail']['choice']] - r['bids'][r['stop']] - 4
            cert=dict(decision='query-now' if lower>1e-10 else 'wait',lowerValue=lower,upperValue=lower,
                      actionStable=item['pass']['choice']==item['fail']['choice']==r['stop'])
            alternatives=dict(question=item['question'],p=item['p'],**{'pass':item['pass'],'fail':item['fail'],'certificate':cert})
        else: alternatives=None
        return dict(version='deferred-inspection.v1',use=self.mode.removeprefix('delay-'),index=self.day,
                    baseline=self.b,bids=r['bids'],posterior=r['posterior'],first=self.first,
                    start=self.floor,limit=LIMIT,used=self.used,stop=r['stop'],
                    alternatives=alternatives,next=item['question'] if take else None,
                    probabilities=[int(not take),int(take)] if item else [1])
    def accept(self,q,answer):
        assert self.mode in DELAYED and self.used==0 and self.open[0]==q
        before,mass=self.floor,self.w
        Renewal.accept(self,q,answer)
        if not self.use()['release']:self.floor=before-4
        if not self.use()['update']:self.w=mass
    def plan(self,*args):
        p=super().plan(*args)
        p['version']='deferred-trial.v1'
        if not self.used:p['authorization']['use']=dict(release=False,update=False)
        return p

def controller(mode,*args):
    cls=Delayed if mode in DELAYED else Matched if mode in MATCH else Renewal
    return cls(mode,*args)
