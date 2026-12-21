"""Post-hoc resource accounting, cross-version replay and mutation tests."""
from copy import deepcopy
from math import isfinite
from verify import HERE,grade,verify,CUT,GRID,F,defaultdict,product,json,gzip,sys


def machine(t):
    table={(w['arm'],w['equal'],w['i'],w['state'],w['j'],w['cell']):w for w in t['rows']}
    def costs(arm):
        windows=[]
        for equal in [True,False]:
            dist={'unknown':F(1)}
            for i in range(3):
                after=defaultdict(F)
                for state,mass in dist.items():
                    for j,k in product(range(2),range(3)):
                        w=table[arm,equal,i,state,j,k]
                        weight=mass*F(CUT[k+1]-CUT[k],2*GRID)
                        clock=w['receipts'][-1]['clock']
                        assert all(isfinite(x) and x>=0 for x in clock.values())
                        if i>0:windows.append((clock,float(weight)/2))
                        after[w['post']['relation'] if w['post'] else 'unknown']+=weight
                assert sum(after.values())==1
                dist=after
        assert abs(sum(w for _,w in windows)-2)<1e-12
        cpu,wall=[sum(row[key]*weight for row,weight in windows) for key in ['cpuMs','wallMs']]
        return dict(cpuMs=cpu,wallMs=wall,meteredNet=primary['suffix'][arm]['net']-.001*cpu-.0001*wall)
    return {a:costs(a) for a in primary['suffix']}


def reject(t):
    w=next(w for w in t['rows'] if w['arm']=='memory' and w['state']=='equal' and w['i']==1)
    verify(w,set())
    checks=[]
    def fails(label,corrupt):
        v=deepcopy(w)
        corrupt(v['receipts'][0],v['receipts'][1],v)
        try:verify(v,set())
        except AssertionError:checks.append(label)
        else:raise AssertionError(label)
    fails('unpaid',lambda a,b,w:a['row']['information'].update(attempts=0))
    fails('invented source',lambda a,b,w:w['post']['sourceIds'].append('future'))
    fails('erased evidence',lambda a,b,w:b.update(frozen=a['frozen']))
    fails('changed file',lambda a,b,w:a['row']['observation']['files'].update(s1='changed'))
    fails('wrong tenant',lambda a,b,w:a['config'].update(tenantId='other'))
    fails('wrong cost',lambda a,b,w:b['row']['verdict'].update(netValue=100))
    fails('unverified',lambda a,b,w:a['row']['verdict'].update(conditionalEligible=False))
    fails('unsupported draw',lambda a,b,w:b['row']['decision']['context']['actionRandomization'].update(numerator=1))
    fails('wrong law',lambda a,b,w:b['row']['decision']['behaviorProbabilities'].update(s0=.5))
    fails('duplicate attempt',lambda a,b,w:a['ops'][0]['attempts'].append(a['ops'][0]['attempts'][0]))
    fails('expired',lambda a,b,w:a['row']['information']['observation'].update(at=15001))
    fails('wrong operation',lambda a,b,w:a['row']['information']['observation'].update(operationId='other'))
    fails('hidden relation',lambda a,b,w:w.update(equal=False))
    fails('missing offer',lambda a,b,w:a['row']['information']['decision']['context']['predictedGain'].update({'inspect:s0':0}))
    return checks


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    primary=json.loads((HERE/'scores.json').read_bytes())
    result=dict(postHoc=True,timing='one execution per transition, weighted by exact state and draw mass',logs={})
    for name in ['traces','replica22','metered']:
        with gzip.open(HERE/(name+'.json.gz')) as f:t=json.load(f)
        assert grade(t)==primary
        result['logs'][name]=dict(node=t['node'],resources=t['meters'],rejected=reject(t))
        if name=='metered':result['suffix']=machine(t)
    print(result['suffix'])
    path=HERE/'audit.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:json.dump(result,f,indent=2)
    else:assert not sys.argv[1:] and json.loads(path.read_bytes())==result
