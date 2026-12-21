"""Post-hoc fixed-file control. Charge the same offers, keeping only the
indirect effects of the paid choice through subsequent executed actions."""
from reference import load,read,check,old,move,block,offer,observe,symbol,initialize,choose
from score import verify

def grade():
    data,_,digest=load()
    scores=read('scores')
    assert scores['inputs']==digest
    output=[]
    for c,r in zip(data['cases'],scores['series'],strict=True):
        assert c['key']==r['key']
        state=initialize('free')
        path=[]
        reads=0
        first=True
        rank=0
        for i,values in enumerate(c['values']):
            if i<32:rank=c['swaps'][i]
            k=rank^int(c['draws'][i][1]>=old.HI)
            v=values[k]
            _,state[k]=observe(state[k],symbol(v,False),False)
            row=dict(rank=rank,role=k,hit=int(v<=1000),read=False)
            if first:assert r['scores']['free']['path'][i]==[rank,k,row['hit']]
            if i in range(31,92,4):
                q=offer(state,'full',1-k,16-reads,0)
                row['read']=q['read']
                if q['read']:
                    rank=q['branches'][symbol(values[1-k],False)]['rank']
                    reads+=1
                    first=False
                else:rank=q['rank']
            path.append(row)
            state=list(map(move,state))
        hits=sum(x['hit'] for x in path[32:])
        output.append(dict(key=c['key'],hits=hits,reads=reads,path=path))
    return dict(kind='exploratory only',promotion=False,series=output)

if __name__=='__main__':verify('transient',grade())
