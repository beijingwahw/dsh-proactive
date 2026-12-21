"""Semantic controls bypassing file pins."""
import json
from score_excursion import evaluate,read,trace,identification,data,HERE


def support():
    exact={k:dict(lower=105,upper=105) for k in ('now','later','total')}
    exact['later']=dict(lower=0,upper=0)
    row=dict(distinct=True,arm=1,reward=83,later=-22,identified=exact,
             oracle={k:v['lower'] for k,v in exact.items()})
    assert identification([row],1)['logging']['estimate'] is None
    for p in (None,0,1,False,.5):
        x=identification([dict(row,p=p)],1)['logging']
        assert x['estimate'] is None
    rows=[dict(row,arm=i%2,p=.5,reward=83 if i%2 else -22) for i in range(40)]
    result=identification(rows,1)['logging']
    assert result['ess']==[20.,20.] and result['maxWeight']==2
    assert abs(result['estimate']-420)<1e-8
    for p in [.01,.99]:
        assert identification([dict(r,p=p) for r in rows],1)['logging']['estimate'] is None
    uncertain={k:dict(lower=-105,upper=105) for k in exact}
    assert identification([dict(r,identified=uncertain) for r in rows],1)['logging']['estimate'] is None
    print('Missing support, low ESS, excess weights, ambiguous direction and positive controls verified.')


def tamper():
    inputs=read('inputs')
    cfg=read('protocol')
    h=data.sha((HERE/'inputs.json').read_bytes())
    t=trace(0,'adaptive')
    def audit():evaluate(t,'adaptive',0,inputs,cfg,h,set())
    audit()
    for label in ['probability','candidate','forecast','coin','interval','future','source','evidence','audit']:
        i=65 if label in ('future','evidence','audit') else 64
        day=t['days'][i]
        saved=json.dumps(day)
        a=json.loads(day['admission'])
        p=a['plan']
        assignment=p['window']['assignment']
        if label=='probability':assignment['probability']=.75
        if label=='candidate':assignment['choices'][0][0]^=1
        if label=='forecast':p['window']['paired']['forecasts'][0][0]+=.01
        if label=='coin':assignment['coin']^=1
        if label=='interval':p['interval']['lower']-=105
        if label=='future':p['block']['remaining']=1
        if label=='source':day['windows'][0]['fact']['operation']='missing'
        if label=='evidence':day['state']['evidence']['total']['upper']+=105
        if label=='audit':day['status']['head']=t['days'][64]['status']['head']
        if label not in ('source','evidence','audit'):day['admission']=json.dumps(a,separators=(',',':'))
        try:audit()
        except AssertionError:pass
        else:raise AssertionError('accepted '+label)
        t['days'][i]=json.loads(saved)
    print('Rejected nine in-memory changes to evidence or admissions.')


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    support()
    tamper()
