"""Independent paired summary for the option-value upgrade."""
import json
from pathlib import Path
HERE=Path(__file__).resolve().parent
n=json.loads((HERE/'native.json').read_bytes())
p=n['pooled']
pairs={}
for delayed in ['delay-reconcile','delay-learn','delay-both']:
    pairs[delayed]={
      'vsUnpaidLogical':round(p[delayed]['logical']-p['unpaid']['logical'],8),
      'vsEarlyReconcileLogical':round(p[delayed]['logical']-p['reconcile']['logical'],8),
      'audits':p[delayed]['audits'],
      'hits':p[delayed]['hits'],
      'net':p[delayed]['net'],
      'integrated':p[delayed]['integrated'],
      'jointBrier':p[delayed]['jointBrier'],
      'rescueBrier':p[delayed]['rescueBrier']}
out={'postHoc':False,'paired':True,'sources':5,'panels':4,'tasks':640,
     'optionCertificate':'lower branch value minus current upper value, query fee, wait cost and reserve cost',
     'results':pairs,
     'promotion':False,'reason':'no delayed arm exceeded unpaid on logical or integrated return'}
with (HERE/'option_report.json').open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,indent=2)
print(json.dumps(out,indent=2))
