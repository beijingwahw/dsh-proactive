"""Prepare immutable review records before execution. Rebuild them during scoring."""
import hashlib,json,sys
from pathlib import Path
import importlib.util
HERE=Path(__file__).resolve().parent
module=importlib.util.spec_from_file_location('audit_data', HERE/'data.py')
data=importlib.util.module_from_spec(module)
module.loader.exec_module(data)
def sha(obj):
    return hashlib.sha256(json.dumps(obj,separators=(',',':')).encode()).hexdigest()
def operation(scope,rev):
    return 'op1.'+sha(['paired',scope,'archive-config-v1/'+rev])
def build(inputs,write=False):
    cfg=data.spec()
    folder=HERE/'archive'
    if write:folder.mkdir()
    entries={}
    for group,i in enumerate(inputs['eligible']):
        src=cfg['sources'][i]
        snapshots=json.loads((HERE/f'source-{i}/snapshots.json').read_bytes())
        valid=[]
        for date,names in data.days(i,src):
            v=[data.parse(snapshots[n]) for n in names]
            if None not in v:valid.append((date,names,v))
            if len(valid)==104:break
        valid.reverse()
        assert len(valid)==104
        for k in range(4):
            case=inputs['cases'][4*group+k]
            for index in range(48,95):
                date,names,values=valid[index+8]
                assert date==inputs['dates'][index-32]
                for role in [0,1]:
                    col=role^(k%2)
                    normalizer=sum(sorted(v[col] for _,_,v in valid[:8])[3:5])
                    assert case['values'][index][role]==2000*values[col]//normalizer
                    rev=sha(['audit-revision.v1' if index<64 else 'renewal-revision.v1',data.PROTOCOL,case['key'],index,role])
                    op=operation(data.PROTOCOL,rev)
                    # Fixed-length projection of the two input fields used by the contract.
                    raw='status: up\nresponseTime: '+str(values[col])+'\n'
                    doc=dict(operation=op,revision=rev,source=src['hash'],path=names[col],
                        snapshot=hashlib.sha256(snapshots[names[col]].encode()).hexdigest(),raw=raw)
                    buf=json.dumps(doc,separators=(',',':')).encode().ljust(1024,b' ')
                    assert len(buf)==1024 and op not in entries
                    target=folder/(op+'.json')
                    if write:
                        with target.open('xb') as f:f.write(buf)
                    assert target.read_bytes()==buf
                    entries[op]=dict(revision=rev,normalizer=normalizer,sha=hashlib.sha256(buf).hexdigest())
    assert {p.name for p in folder.iterdir()}=={o+'.json' for o in entries}
    inventory=dict(protocol=data.PROTOCOL,entries=entries)
    if write:
        with (HERE/'inventory.json').open('x',encoding='utf8',newline='\n') as f:json.dump(inventory,f)
    assert inventory==json.loads((HERE/'inventory.json').read_bytes())
    return inventory
if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise RuntimeError('invalid arguments')
    print('Inventory entries',len(build(data.materialize(),len(sys.argv)==2)['entries']))
