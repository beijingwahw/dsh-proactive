"""Post-hoc matched archive replay. No IPS on changed observation paths."""
import hashlib
import json
import subprocess
from collections import Counter
from math import fsum
from joint_oracle import HERE, base, plan, learn, start, check, HI, LO, GRID, sha
from score_native import read, emit


def inputs(batch):
    folder = HERE.parent / f'phase3-batch{batch}'
    binding = json.loads((folder/'binding.json').read_bytes())
    def load(name):
        path = folder/(name+'.json')
        raw = path.read_bytes()
        assert hashlib.sha256(raw).hexdigest()==binding[path.relative_to(base.ROOT).as_posix()]
        return json.loads(raw)
    tasks,cfg = load('inputs'),load('protocol')
    assert tasks['protocol']==hashlib.sha256((folder/'protocol.json').read_bytes()).hexdigest()
    assert load('prior')==base.prior
    assert len(tasks['cases'])==4*len(tasks['eligible'])
    return tasks,cfg,load('scores')['pooled']


def outcomes(first, selected, cases, i):
    # Reconstruct from original values only after committing all choices.
    hit, ref, samples = [],[],[]
    for j,(role,case) in enumerate(zip(first,cases,strict=True)):
        draw = case['draws'][i][1]
        values = case['values'][i]
        direct = role ^ int(draw >= HI)
        actual = (1-role if j==selected and LO<=draw<HI and values[role]>1000 else direct)
        hit.append(values[actual]<=1000)
        ref.append(values[direct]<=1000)
        extra = j==selected and actual!=role
        other = values[1-direct]<=1000 if extra else None
        samples.append(dict(role=direct,hit=ref[-1],disclosed=other))
    return hit,ref,samples


def score(row,cases,tape):
    mode = row['mode']
    assert len(row['days'])==96
    states,spent = start(len(cases)),0
    stats=Counter(hits=0,base=0,rescues=0,reads=0,last=0,pairs=0)
    brier,choices,audit=[],[],[]
    for i,day in enumerate(row['days']):
        p=plan(states,mode,i,[c['swaps'][i] if i<32 else 0 for c in cases],spent,tape[i])
        first=[q['first'] for q in p['quotes']]
        sel=p['selected']
        j=p['joint']
        best=j['candidates'][j['chosen']] if j else None
        assert day['probabilities']==p['readProbabilities']
        assert day['selected']==sel and day['first']==first
        check(day['quotes'],[q['joint'] for q in p['quotes']])
        hit,ref,samples=outcomes(first,sel,cases,i)
        spent+=int(sel is not None)
        states=learn(states,mode,i,samples)
        expected=dict(cursor=i+1,reads=spent,samples=samples,weights=sha([s['allocation'] for s in states]),
                      directWeights=sha([s['direct'] for s in states]))
        check(day['state'],expected)
        if i<48:
            assert day['value'] is None and day['choice'] is None
            continue
        assert day['choice']==j['chosen']
        check(day['value'],best['value'])
        choices.append(dict(actions=best['actions'],hits=hit,base=ref))
        stats.update(hits=sum(hit),base=sum(ref),rescues=sum(hit)-sum(ref),reads=int(sel is not None),
                     last=int(i>=72)*sum(hit),pairs=sum(s['disclosed'] is not None for s in samples))
        for q,case in zip(day['quotes'],cases,strict=True):
            x,y=case['values'][i]
            z=2*int(x<=1000)+int(y<=1000)
            brier.append(fsum((p-int(k==z))**2 for k,p in enumerate(q)))
        if mode=='joint':
            # Compare the best *immediate* action on exactly this history.
            # Future choices are not held fixed in the actual myopic arm.
            top=max(a['now'] for a in j['candidates'])
            greedy=next(a for a in j['candidates'] if a['now']>=top-1e-10)
            if best['actions']!=greedy['actions']:
                counter=[x%2 for x in greedy['actions']]
                gh,gr,gs=outcomes(counter,greedy['selected'],cases,i)
                changes=[k for k,(a,b) in enumerate(zip(first,counter)) if a!=b]
                kind=('read' if greedy['selected']!=sel else 'order' if changes==[sel] else 'other')
                audit.append(dict(index=i,kind=kind,chosen=best['actions'],greedy=greedy['actions'],
                    immediate=best['now']-greedy['now'],predicted=best['value']-greedy['value'],
                    delta=sum(hit)-sum(gh),extra=sum(s['disclosed'] is not None for s in samples)-
                        sum(s['disclosed'] is not None for s in gs)))
    assert spent<=64 and stats['hits']==stats['base']+stats['rescues']
    return dict(stats,logical=(105*stats['hits']-22*len(brier)-4*stats['reads'])/10,
                jointBrier=fsum(brier)/len(brier)),choices,audit


def main():
    cfg=read('protocol')
    native=read('native')
    run=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'replay.mjs')],cwd=base.ROOT))
    assert run['version']=='paired-replay.v1'
    archives,modes=cfg['archives'],cfg['arms']
    assert archives==[155,156,158,159,160] and len(run['rows'])==4*len(modes)*len(archives)
    rows=iter(run['rows'])
    results={}
    for batch in archives:
        data,settings,controls=inputs(batch)
        n=len(data['eligible'])
        reviews=[]
        audit=[]
        for k in range(4):
            panels={}
            for m in modes:
                row=next(rows)
                assert (row['batch'],row['k'],row['mode'])==(batch,k,m)
                stats,choices,changes=score(row,data['cases'][k::4],settings['tapes'][k])
                if batch==160:
                    assert choices==native['decisions'][k][m]
                    for key in ('hits','last','base','rescues','logical','jointBrier'):
                        check(stats[key],native['panels'][k][m][key])
                panels[m]=stats
                audit.extend(dict(panel=k,**c) for c in changes)
            reviews.append(panels)
        pooled={m:{field:round(fsum(x[m][field] for x in reviews)/(4 if field=='jointBrier' else 1),8)
                   for field in reviews[0][m]} for m in modes}
        for m in ['frozen','static','reset','free']:
            pooled[m]={k:controls[m][k] for k in ('hits','base','rescues','logical','last','jointBrier')}
        changes={}
        for name in ['order','read','other']:
            xs=[x for x in audit if x['kind']==name]
            changes[name]=dict(count=len(xs),**{field:fsum(x[field] for x in xs)
                for field in ['immediate','predicted','delta','extra']})
        results[str(batch)]=dict(tasks=4*48*n,panels=reviews,pooled=pooled,changes=changes,events=audit)
        print('Batch',batch,[int(v['hits']) for v in pooled.values()],[(k,x['count'],x['delta'],x['extra']) for k,x in changes.items()],flush=True)
    emit('replay',dict(exploratory=True,deploy=False,archives=results))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    main()
