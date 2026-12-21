"""Independent baseline coupling. Check prefix certificates against all completions."""
import sys,json,re,hashlib
from collections import defaultdict
from statistics import mean
from itertools import product
from prepare import A,B,HERE,read,build
sys.path.insert(0,str(B))
from audit import rate,variables,labels,sign
from detach import encode

def path_problem(name,p):
    if name=='previous':
        truth={op:(v['revision'],v['qualifies']) for op,v in read(A,'receipts').items()}
    else:
        truth=labels()
        for op,e in read(B,'inventory')['entries'].items():
            doc=(B/'archive'/(op+'.json')).read_bytes()
            assert hashlib.sha256(doc).hexdigest()==e['sha']
            n,=re.findall(r'(?m)^responseTime: (\d+)\s*$',json.loads(doc)['raw'])
            truth[op]=(e['revision'],2000*int(n)//e['normalizer']<=1000)
    lo,hi,keys,ops,w,probs=variables(p,truth)
    ordered=sorted(keys,key=lambda k:(-abs(w[k]),k))
    return lo,hi,ordered,ops,w,probs,truth

def earliest(lo,hi,order,weights,seen):
    # Original signed coordinates. Try every reachable sum for each prefix.
    points={0}
    lower=sum(min(0,weights[k]) for k in order)
    upper=sum(max(0,weights[k]) for k in order)
    for i in range(len(order)+1):
        if any(sign(lo+v+lower,hi+v+lower)==sign(lo+v+upper,hi+v+upper) for v in points):
            return i
        k=order[i]
        lower-=min(0,weights[k])
        upper-=max(0,weights[k])
        points={v+weights[k]*z for v in points for z in ([seen[k]] if k in seen else [0,1])}
    raise AssertionError('baseline did not terminate')

def choose(m,lo,hi,order,w,probs,seen):
    observed=sum(w[k]*v for k,v in seen.items())
    rest=[k for k in order if k not in seen]
    l=lo+observed+sum(min(0,w[k]) for k in rest)
    u=hi+observed+sum(max(0,w[k]) for k in rest)
    gap=hi-lo
    if sign(l,l+gap)==sign(u-gap,u):
        return None,sign(l,l+gap),l,u,None
    proposal=rest[0]
    width=abs(w[proposal])
    if m!='width' and all(abs(w[k])==width for k in rest):
        a=(-l)//width+1
        b=u//width+1
        if a+b<=len(rest)+2:
            ranking=sorted(rest,key=lambda k:(probs[k] if w[k]<0 else 1024-probs[k],k))
            allowed=set(ranking[:a])&set(ranking[max(0,len(rest)-b):])
            proposal=min(allowed)
    action=proposal
    info=None
    if m.startswith('guard'):
        extra=int(m[-1])
        first=earliest(lo,hi,order,w,seen)
        suffix=set(order[first:])
        if len((set(seen)|{proposal})&suffix)>extra:action=rest[0]
        charge=len((set(seen)|{action})&suffix)
        assert charge<=extra
        info=dict(earliest=first,charged=charge,slack=extra,proposed=proposal,overridden=proposal!=action)
    return action,'review',l,u,info

def check_path(log,problem):
    lo,hi,keys,ops,w,probs,truth=problem
    m=log['method']
    seen={}
    assert len(log['transcript'])==len(log['opened'])+1
    for i,s in enumerate(log['transcript']):
        key,reason,l,u,g=choose(m,lo,hi,keys,w,probs,seen)
        assert s['reason']==reason and s['lower']==l/10 and s['upper']==u/10
        assert s['used']==i and s['remaining']==len(keys)-i and s['expected'] is None
        if g:g['proposed']=ops[g['proposed']]
        assert s.get('guard')==g
        if key is None:
            assert i==len(log['opened']) and s['next'] is None
            return reason
        op=ops[key]
        assert s['next']==dict(revision=key,operation=op)
        assert log['opened'][i]==dict(operation=op,bytes=0 if log['job']=='previous' else 1024)
        seen[key]=truth[op][1]
    raise AssertionError('unfinished')

def paths(spec):
    recorded=iter(read(HERE,'paths'))
    methods=['width','guard0','guard1','guard2','threshold']
    inv=read(B,'inventory')
    attempts=set()
    results={}
    for name,p in spec.items():
        model=path_problem(name,p)
        report={}
        fees=defaultdict(list)
        for rep in range(5):
            for m in methods[rep:]+methods[:rep]:
                s=next(recorded)
                r=s['trace']
                assert (r['job'],r['method'],r['rep'])==(name,m,rep)
                reason=check_path(r,model)
                paid=[x['operation'] for x in r['opened'] if x['operation'] in inv['entries']]
                assert s['operations']['version']==1
                for op,row in zip(paid,s['operations']['records'],strict=True):
                    e=inv['entries'][op]
                    assert row['id']==op and row['state']=='tool-completed'
                    assert row['identity']==dict(tenantId='paired',instanceId=inv['protocol'],occurrence='archive-config-v1/'+e['revision'])
                    assert row['binding']==hashlib.sha256(encode(['archive-config-v1',dict(operation=op,entry=e)])).hexdigest()
                    t,=row['attempts']
                    assert t['state']=='tool-completed' and t['evidence']==e['sha']
                    assert t['id'] not in attempts and t['receiptId']==str(model[-1][op][1]).lower()
                    attempts.add(t['id'])
                result=dict(reads=len(r['opened']),archive=len(paid),reason=reason)
                assert report.setdefault(m,result)==result
                if name!='previous':fees[m].append(rate(s))
        assert len({x['reason'] for x in report.values()})==1
        for m,v in report.items():
            if m.startswith('guard'):assert v['reads']<=report['width']['reads']+int(m[-1])
            if m in fees:
                v['meter']={k:round(mean(r[k] for r in fees[m]),8) for k in fees[m][0]}
        results[name]=report
    assert next(recorded,None) is None
    return results

def trees(spec):
    lo,hi,order,ops,w,p,truth=path_problem('joint',spec['joint'])
    prefix=order[:10]
    start=lo+sum(w[k]*truth[ops[k]][1] for k in prefix)
    assert start==525 and lo==hi and set(w[k] for k in order[10:])=={-105}
    tree=read(HERE,'trees')
    keys=order[10:]
    assert keys==tree['keys'] and len(keys)==14
    actual=tuple(int(truth[ops[k]][1]) for k in keys)
    world=list(product((0,1),repeat=14))
    baseline=[]
    for bits in world:
        v=5
        for i,z in enumerate(bits,1):
            v-=z
            if v<0 or v>14-i:break
        baseline.append(i)
    results={}
    for m,rows in tree['policies'].items():
        seen_nodes=set()
        costs=[None]*len(world)
        def visit(node,answers,indices):
            depth=len(answers)
            target={sign(5-sum(world[i]),5-sum(world[i])) for i in indices}
            action,verdict,l,u,control=choose(m,start,start,keys,w,p,answers)
            if len(target)==1:
                assert not action and node==verdict==next(iter(target))
                for j in indices:costs[j]=depth
                return
            assert type(node)==int and node not in seen_nodes
            seen_nodes.add(node)
            k,e,c,a,b=rows[node]
            assert action==keys[k] and action not in answers
            if control:
                # Directly compute the earliest stopping comparator over all
                # still compatible worlds. No independence is assumed.
                assert e==min(baseline[j] for j in indices)==control['earliest']
                assert c==control['charged']
            else:assert e is None and c is None
            for value,child in enumerate((a,b)):
                visit(child,{**answers,action:value},[j for j in indices if world[j][k]==value])
        visit(0,{},list(range(len(world))))
        assert len(seen_nodes)==len(rows)
        gain=[u-v for u,v in zip(baseline,costs)]
        if m.startswith('guard'):assert min(gain)>=-int(m[-1])
        means={}
        for reverse in (False,True):
            mass=0
            total=0
            for bits,g in zip(world,gain):
                prob=1
                for k,z in zip(keys,bits):prob*=p[k] if bool(z)!=reverse else 1024-p[k]
                total+=g*prob
                mass+=prob
            assert mass==1024**14
            means['reversed' if reverse else 'forecast']=round(total/mass,8)
        results[m]=dict(worstExtra=-min(gain),bestSaving=max(gain),expectedSaving=means,
                        reads=costs[world.index(actual)],outcomes=len(world),branches=len(rows))
    return results

def main():
    spec=build()
    results=paths(spec)
    analysis=trees(spec)
    for m,v in analysis.items():
        assert results['joint'][m]['reads']==10+v['reads']
        print(m,results['joint'][m]['reads'],v['worstExtra'],v['expectedSaving'])
    data=dict(diagnostic=True,deploy=False,observed=results,tail=analysis)
    if sys.argv[1:]==['--record']:
        with (HERE/'results.json').open('x',newline='\n') as f:json.dump(data,f,indent=2)
    else:assert not sys.argv[1:] and data==read(HERE,'results')

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
