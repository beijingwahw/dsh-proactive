if not __debug__:raise RuntimeError('enable assertions')
import gzip,json
import importlib.util
from pathlib import Path
spec=importlib.util.spec_from_file_location('riskverify',Path(__file__).with_name('verify.py'))
v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
HERE=v.HERE
data,_=v.load();rows=[];ids=set()
for c in data['cases']:
 f=HERE/'traces-risk'/(c['key']+'-risk.json.gz')
 with gzip.open(f) as z:t=json.load(z)
 cfg=v.config(c,'risk',t['cfg']['series'])
 row=v.score('risk',c,cfg,t,ids);row['_source']=next(x['source'] for x in json.loads((HERE/'protocol.json').read_bytes())['cases'] if x['key']==c['key']);rows.append(row)
assert len(rows)==16
out={}
for phase in ['train','eval']:
 out[phase]={}
 for k in rows[0][phase]:
  if isinstance(rows[0][phase][k],(int,float)):out[phase][k]=sum(r[phase][k] for r in rows)
print(out)
result=dict(cases=len(rows),totals=out,sources=[{'source':r['_source'],'eval':dict(r['eval'])} for r in rows])
v.check(json.loads((HERE/'risk-score.json').read_bytes()),result)
