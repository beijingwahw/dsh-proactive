"""In-memory negative controls on the semantic scorer, without file pins."""
import json,hashlib
from score_window import read,trace,evaluate,HERE


def main():
    inputs=read('inputs')
    cfg=read('protocol')
    h=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    def verify(t):
        return evaluate(t,'window',0,inputs,cfg,h,set())
    verify(trace(0,'window'))
    for label in ['probability','forecast','quota','price','attempt','hit','posterior','anchor','meter']:
        t=trace(0,'window')
        day=t['days'][64]
        batch=json.loads(day['admission'])
        p=batch['plan']
        fact=day['windows'][0]['fact']
        if label=='probability':
            v=p['window']['probabilities']
            p['window']['probabilities']=v[1:]+v[:1]
        if label=='forecast':
            q=p['quotes'][0]['joint']
            q[0],q[1]=q[0]+.001,q[1]-.001
        if label=='quota':p['block']['remaining']=0
        if label=='price':p['window']['price']=4
        if label=='attempt':fact['attempt']=fact['operation']
        if label=='hit':fact['hit']=not fact['hit']
        if label=='posterior':day['state']['weights']=t['days'][63]['state']['weights']
        if label=='anchor':day['status']['head']=t['days'][63]['status']['head']
        if label=='meter':day['meter']['wall']=-1
        if label in ('probability','forecast','quota','price'):
            day['admission']=json.dumps(batch,separators=(',',':'))
        try:verify(t)
        except AssertionError:continue
        raise AssertionError('accepted '+label)
    print('Rejected nine semantic corruptions of a valid native trace.')


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
