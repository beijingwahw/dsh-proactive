"""Build two diagnostic inputs from independently frozen histories.
No new outcomes or candidate probabilities are fitted here."""
from pathlib import Path
import sys,json,hashlib,runpy
HERE=Path(__file__).resolve().parent
A=HERE.parent/'phase3-batch155'
B=HERE.parent/'phase3-batch156'
def read(folder,name):return json.loads((folder/(name+'.json')).read_bytes())
def prior():
    module=runpy.run_path(str(A/'links.py'))
    spec=read(A,'request')
    links=module['metadata']()
    keys={t['event']:t['revision'] for t in spec['terms']}
    priors={}
    for row in read(A,'logs'):
        for i,q in enumerate(row['plan']['reference']):
            event=module['digest']([row['key'],i])
            if event not in keys:continue
            ref=links[row['panel'],row['index'],i,1-q['first']]
            k=module['digest']([ref,None])
            assert k==keys.pop(event)
            priors.setdefault(k,max(1,min(1023,int(1024*q['conditional']+.5))))
    assert not keys
    spec['forecasts']=[dict(revision=k,numerator=v) for k,v in priors.items()]
    return spec
def build():
    for d,expected in [(A,'26bc05c8c737294770ec21b7378a64cfedf7e72a2ecb0bf15aafceeb7801e487'),
                       (B,'55a45652c9170bac64c052e9d94c946a767f0a2567f25bbc03dddc3ffe0f42a3')]:
        assert hashlib.sha256((d/'binding.json').read_bytes()).hexdigest()==expected
    original=read(B,'jobs')[0]['input']
    joint={**original,'available':original['available']+read(B,'query')['input']['available']}
    return {'previous':prior(),'behavior':original,'joint':joint}

if __name__=='__main__':
    if not __debug__:raise SystemExit('assertions required')
    v=build()
    if sys.argv[1:]==['--record']:
        with (HERE/'cases.json').open('x',newline='\n') as f:json.dump(v,f)
    else:assert sys.argv[1:]==[] and v==read(HERE,'cases')
    print('Rebuilt',list(v))
