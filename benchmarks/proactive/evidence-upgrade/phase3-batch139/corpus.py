"""Extract only the early segment of the historical corpus for price fitting.
The actor never receives raw training labels, source identity or dates.
"""
from pathlib import Path
import hashlib, json, sys, re

HERE=Path(__file__).resolve().parent
BATCHES=(128,129,130,131,132,133,134,136,137,138)
def digest(raw):return hashlib.sha256(raw).hexdigest()


def extract():
    test=json.loads((HERE/'protocol.json').read_bytes())
    exclude={x['repo'].lower() for x in test['sources']}
    result=[]
    for batch in BATCHES:
        folder=HERE.parent/f'phase3-batch{batch}'
        manifest=json.loads((folder/'binding.json').read_bytes())
        def fetch(name):
            f=folder/name
            data=f.read_bytes()
            expected=manifest[f.relative_to(HERE.parents[3]).as_posix()]
            assert digest(data)==expected or digest(data.replace(b'\r\n',b'\n'))==expected
            return json.loads(data)
        sources=fetch('protocol.json')['sources']
        for index in fetch('inputs.json')['eligible']:
            s=sources[index]
            assert s['repo'].lower() not in exclude
            exclude.add(s['repo'].lower())
            files=fetch(f'source-{index}/snapshots.json')
            meta=fetch(f'meta-{index}.json')
            sites=s['sites']
            rows=[]
            for site in sites:
                mapping={}
                for time,rev in meta['index'][site]:
                    date=time[:10]
                    if date>'2026-10-08':continue
                    mapping[date]=max(mapping.get(date,('','')),(time,rev))
                rows.append(mapping)
            archive=[]
            for date in sorted(set(rows[0])&set(rows[1])):
                pair=[]
                for name,byday in zip(sites,rows,strict=True):
                    raw=files.get(byday[date][1]+'/history/'+name+'.yml','')
                    ms=re.findall(r'(?m)^responseTime: (\d+)\s*$',raw)
                    if re.findall(r'(?m)^status: (\w+)\s*$',raw)==['up'] and len(ms)==1 and int(ms[0])>0:pair.append(int(ms[0]))
                if len(pair)==2:archive.append([date,*pair])
                if len(archive)==36:break
            assert len(archive)==36,(batch,index)
            result.append(dict(batch=batch,index=index,repo=s['repo'],archive=archive))
    assert len(result)==51
    return result


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    data=extract()
    file=HERE/'corpus.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(data,f,indent=2)
    else:assert not sys.argv[1:] and data==json.loads(file.read_bytes())
    print(len(data),max(d['archive'][-1][0] for d in data),digest(file.read_bytes()))
