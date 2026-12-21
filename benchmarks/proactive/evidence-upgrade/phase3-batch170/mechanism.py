"""Generated mechanism test. Recompute cost and success from locked generator rules."""
import subprocess,sys,json,hashlib
from corpus import HERE,MODES,read
from transition_oracle import HI,LO,check


def draw(s):
    return int.from_bytes(hashlib.sha256(s.encode()).digest()[:6],'big')


def main():
    output=subprocess.check_output(['node','--import','tsx',HERE/'mechanism.mjs'])
    data=iter(map(json.loads,output.splitlines()))
    totals={}
    for pattern in ('persistent','alternating','independent'):
        result={m:dict(hits=0,reads=0,late=0,direct=0) for m in MODES}
        for flip in [0,1]:
            for i in range(64,96):
                if not i%2:used=set()
                for mode in MODES:
                    row=next(data)
                    assert [row[k] for k in ('mode','i','flip','pattern')]==[mode,i,flip,pattern]
                    read_id=row['read']
                    if read_id is not None:
                        assert type(read_id)==int and 0<=read_id<6 and mode not in used and mode!='never'
                        used.add(mode)
                        result[mode]['reads']+=1
                    for j,f,fact in zip(range(6),row['first'],row['facts'],strict=True):
                        key=f'{i}/{j}'
                        good=(j%2)^flip^dict(persistent=0,alternating=i%2,independent=draw('bit/'+key)%2)[pattern]
                        u=draw('action/'+key)
                        assert f in (0,1)
                        seen=f==good if j==read_id else None
                        chosen=f^int(u>=(LO if seen is False else HI))
                        check(fact,dict(draw=u,chosen=chosen,hit=chosen==good,inspected=seen))
                        result[mode]['hits']+=int(chosen==good)
                        result[mode]['late']+=int(chosen==good and i>=80)
                        result[mode]['direct']+=int((f^int(u>=HI))==good)
        for s in result.values():
            s['logical']=(105*s['hits']-22*384-4*s['reads'])/10
        totals[pattern]=result
        print(pattern,{m:s['hits'] for m,s in result.items()})
    assert next(data,None) is None
    report=dict(synthetic=True,postHoc=True,native=False,promotion=False,tasksPerPattern=384,results=totals)
    if sys.argv[1:]==['--record']:
        with (HERE/'mechanism.json').open('x',newline='\n') as f:json.dump(report,f,indent=2)
    else:
        assert not sys.argv[1:]
        check(read(HERE/'mechanism.json'),report)


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
