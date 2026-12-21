"""Tamper checks for evidence and query order before manifest validation."""
from oracle178 import HERE,ARCHIVE,read,table,sha,verify
from copy import deepcopy

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    raw=read(ARCHIVE/'inputs.json')
    cfg=read(ARCHIVE/'protocol.json')
    inputs=dict(raw,dates=[s['dates'] for s in cfg['sources']])
    design=dict(sources=[dict(hash=sha(s)) for s in cfg['sources']])
    data=read(HERE/'transfer.json')
    i=1
    base=data['bounds'][i]
    pair=table(i,base,inputs,design)
    local=dict(inputs,cases=inputs['cases'][4*i:4*i+4])
    path=next(x['path'] for x in data['paths'] if x['index']==i and x['path']['policy']=='width')
    assert verify([pair],local,path)['reads']==3
    def rejected(fn):
        try:fn()
        except AssertionError:return
        raise RuntimeError('mutated evidence was accepted')
    for key in ('min','max'):
        b=deepcopy(base)
        b[key]['delta']+=1
        rejected(lambda:table(i,b,inputs,design))
    for variant in ('site','revision','answer','price','bound','priority','menu','verdict','cut'):
        v=deepcopy(path)
        step=v['steps'][0]
        if variant=='site':step['best']['q']['site']^=1
        if variant=='revision':step['best']['q']['revision']='a'*64
        if variant=='answer':step['hit']=not step['hit']
        if variant=='price':v['fee']=0
        if variant=='bound':step['best']['left']['upper']+=1
        if variant=='priority':step['best']['priority']+=1
        if variant=='menu':step['menu']-=1
        if variant=='verdict':v['verdict']='support'
        if variant=='cut':v['steps'].pop()
        rejected(lambda:verify([pair],local,v))
    print('Rejected 11 altered audit inputs.')
