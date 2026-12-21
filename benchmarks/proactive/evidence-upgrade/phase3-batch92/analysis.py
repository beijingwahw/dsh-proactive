"""Independently score the frozen forecasts and the training-only admission rule."""
import argparse
import json
from pathlib import Path

from score import data, decode, here, label, ms, plan, protocol, score, sha, unpack, verify

price = protocol['prices'][0]
def receipt(item):
    return json.loads(decode(item['raw']))


def admission(provider, run):
    assert run['arm']=='range' and run['binding']==sha((here/'binding.json').read_bytes())
    past, latest, anchor = [], {}, None
    hits = nonalerts = flips = changes = 0
    records = iter(run['records'])
    for i,w in enumerate(data['streams'][provider]):
        if w['at'] > ms(protocol['split']):
            break
        if not w['candidates']:
            continue
        item = next(records)
        row = receipt(item)
        d = row['decision']
        assert row['previous']==anchor and d==json.loads(decode(item['original']))
        assert (d['at'],d['context']['window']['index'])==(w['at'],i)
        window = dict(version=w['version'], evaluation=True, candidates=[dict(name=n,version=v) for n,v in w['candidates']])
        rng=plan(window,past,'range',price,0)
        bit=plan(window,past,'bit',price,0)
        changes += rng[0]!=bit[0]
        expected = plan({**window,'evaluation':False},past,'range',price,0)
        assert (d['chosenModel'],d['predictions'],d['context']['globalOrigins'],d['context']['localOrigins'])==(expected[0],expected[2],expected[3],expected[4])
        n=d['chosenModel']
        ref=next((n1,v) for n1,v in w['candidates'] if n1==n)
        member=data['members']['@'.join(ref)]
        raw=decode(row['manifest'])
        assert row['manifest']==member['bytes'] and sha(raw)==member['digest']
        decl=json.loads(raw).get('dependencies',{}).get(provider)
        status=label(decl,w['version'])
        hit=int(status=='excluded')
        goal=json.loads(decode(item['goal']))
        assert (goal['sourceDecision'],goal['range'],goal['status'],goal['upstream'])==(d['id'],decl,status,w['version'])
        a=row['operation']['attempts'][0]
        assert (row['operation']['id'],a['id'],a['evidence'],a['receiptId'])==(goal['operation'],goal['attempt'],member['digest'],d['id'])
        assert row['settled']['outcome']==hit and row['settled']['decision']==d
        if n in latest and int(label(latest[n]['declaration'],w['version'])=='excluded')!=latest[n]['hit']:
            flips+=1
        latest[n]=dict(id=d['id'],name=n,upstream=w['version'],declaration=decl,hit=hit,eval=False)
        past.append(latest[n])
        hits+=hit
        nonalerts+=1-hit
        anchor=sha(decode(item['raw']))
    assert next(records,None) is None and run['anchor']==anchor
    return dict(purchases=len(past),hits=hits,nonalerts=nonalerts,repeatedPaidSignalFlips=flips,
                shadowActionsDiffer=changes,admitted=min(hits,nonalerts,flips,changes)>0,
                lastTrainingAnchor=anchor)


def logical_rows(run):
    trace, train, ids, attempts = [], [], {}, set()
    for item in run['records']:
        row=receipt(item)
        d=row['decision']
        original=d.pop('id')
        assert original not in ids
        ctx=d['context']
        def normalized(pairs):
            return [[ids[a],ids[b]] for a,b in pairs]
        ctx['globalOrigins']=normalized(ctx['globalOrigins'])
        ctx['localOrigins']={n:normalized(pairs) for n,pairs in ctx['localOrigins'].items()}
        ids[original]=ctx['window']['index']
        goal=json.loads(decode(item['goal'])) if item['goal'] else None
        op=row['operation']
        if goal:
            attempt=goal.pop('attempt')
            assert goal.pop('sourceDecision')==original and attempt not in attempts
            attempts.add(attempt)
            a=op['attempts'][0]
            assert a.pop('id')==attempt and a.pop('receiptId')==original
        trace.append([d,op,goal,row['manifest'],row['settled']['evidenceKind'],row['settled']['outcome']])
        if not ctx['window']['evaluation']:
            train.append((d['nodeId'],d['chosenModel'],goal['status'],row['manifest']))
    return trace,train,set(ids)|attempts


def evaluate(directory,training,repeat=None):
    verify()
    for path,want in json.loads((here/'binding.json').read_bytes()).items():
        assert sha((here/path).read_bytes())==want,path
    files=set()
    cells={}
    matches=0
    ids=set()
    other_ids=set()
    for provider in protocol['streams']:
        train=unpack(training/f'{provider}-{price}-range.json.gz')
        admitted=admission(provider,train)
        _,common,_=logical_rows(train)
        arms={}
        for arm in protocol['arms']:
            file=f'{provider}-{price}-{arm}.json.gz'
            files.add(file)
            run=unpack(directory/file)
            arms[arm]=score(run,provider,arm,price)
            trace,observed,physical=logical_rows(run)
            assert observed==common and ids.isdisjoint(physical)
            ids.update(physical)
            if repeat:
                other=unpack(repeat/file)
                verified=score(other,provider,arm,price)
                second,_,fresh=logical_rows(other)
                assert trace==second and other_ids.isdisjoint(fresh) and run['resumed'] and not other['resumed']
                assert verified['budgetPass'] and arms[arm]['budgetPass']
                other_ids.update(fresh)
                matches+=len(trace)
        base=arms['range']
        comparison={}
        for arm,metrics in arms.items():
            if arm=='range':
                continue
            diffs=[dict(index=x['index'],action=x['choice'],control=y['choice'],status=x['outcome'],controlStatus=y['outcome'],delta=x['net']-y['net'])
                   for x,y in zip(base['trace'],metrics['trace'],strict=True) if x['choice']!=y['choice']]
            delta=sum(r['delta'] for r in diffs)
            assert delta==base['evaluation']['net']-metrics['evaluation']['net']
            comparison[arm]=dict(delta=delta,different=diffs)
        budgets=all(v['budgetPass'] for v in arms.values())
        gain=admitted['admitted'] and budgets and comparison['bit']['delta']>0
        cells[provider]=dict(admission=admitted,arms=arms,comparison=comparison,structuredGain=bool(gain),
                             promotion=bool(gain and all(v['delta']>0 for v in comparison.values())))
    assert {p.name for p in directory.glob('*.json.gz')}==files
    if repeat:
        assert ids.isdisjoint(other_ids) and {p.name for p in repeat.glob('*.json.gz')}==files
        return dict(matchedDecisions=matches,independentArms=len(files),verifiedDistinctPhysicalIds=[len(ids),len(other_ids)])
    return dict(binding=sha((here/'binding.json').read_bytes()),cells=cells,
                promote=all(c['promotion'] for c in cells.values()))


if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('mode',choices=['admission','score','compare']);ap.add_argument('directory',type=Path)
    ap.add_argument('out',type=Path);ap.add_argument('--training',type=Path);ap.add_argument('--repeat',type=Path)
    ap.add_argument('--check',action='store_true')
    args=ap.parse_args()
    if args.mode=='admission':
        result={p:admission(p,unpack(args.directory/f'{p}-{price}-range.json.gz')) for p in protocol['streams']}
    else:
        result=evaluate(args.directory,args.training,args.repeat)
    if args.check or args.out.exists():
        assert json.loads(args.out.read_bytes())==result
    else:
        with args.out.open('x',encoding='utf-8',newline='\n') as f:
            f.write(json.dumps(result,indent=2)+'\n')
    if args.mode=='score':
        for p,c in result['cells'].items():
            print(p,{a:r['evaluation']['net'] for a,r in c['arms'].items()},c['structuredGain'],c['promotion'])
    elif not args.check:
        print(result)
