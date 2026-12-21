"""Score action-before WorldModel marginals and verify every contributing exposure."""
import argparse
import copy
from datetime import datetime
import gzip
import hashlib
import json
from pathlib import Path
import re

parser=argparse.ArgumentParser()
parser.add_argument("--study",type=Path,default=Path(__file__).resolve().parent)
parser.add_argument("--forecasts",type=Path)
parser.add_argument("--out",type=Path)
args=parser.parse_args()
root=args.study
decode=lambda f:json.loads(gzip.decompress(f.read_bytes()))
source=decode(args.forecasts or root/"world-predictions.json.gz")
assert source["kind"]=="world-window-revision-diagnostic.v1"
assert source["esm"]=="c0de355be7775ecb69b8370cb6303bd926524c71356b0c9ab9d73c7855c27bbe"
assert source["restartBoundaries"]==[10,20,30,40,50,60,70]
binding_bytes=(root/"binding.json").read_bytes()
assert hashlib.sha256(binding_bytes).hexdigest()=="45c1ca4393f0db40dd5792d3794b96eb30884193314e31e36d752ca63194b271"
bindings=json.loads(binding_bytes)
def load(name):
    rel="inputs/"+name+".json.gz"
    raw=(root/rel).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==bindings[rel]
    return json.loads(gzip.decompress(raw))
protocol_bytes=(root/"protocol.json").read_bytes()
assert hashlib.sha256(protocol_bytes).hexdigest()==bindings["protocol.json"]
protocol=json.loads(protocol_bytes)
assert set(source["reports"])=={panel["id"] for panel in protocol["panels"]}
clock=lambda t:round(1000*datetime.fromisoformat(t.replace("Z","+00:00")).timestamp())
fields=["demand","replacement"]
def check(receipt,history,at,context):
    rows=history[-32:]
    counts=[sum(b==k for _,b in rows) for k in range(4)]
    assert receipt["at"]==at and receipt["context"]==context and receipt["horizonMs"]==7*86400000
    assert receipt["joint"]==dict(version="joint-pair.v1",scopes=fields,counts=counts,windowIds=[t for t,_ in rows])
    assert receipt["samples"]==dict.fromkeys(fields,len(rows))
    assert receipt["predictions"]==dict(demand=(1+counts[2]+counts[3])/(len(rows)+2),replacement=(1+counts[1]+counts[3])/(len(rows)+2))
def score(panel,messages):
    data=load(panel["id"]);idx=load(panel["provider"]+"-index")
    times=[clock(d[0]) for v,d in idx.items() if re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)",v)]
    stats={variant:{k:0 for k in fields} for variant in ("live","frozen")}
    stream={"live":[],"frozen":[]}
    exposed=True; n=0
    assert len(messages)==len(data["rows"])-1
    for i,forecasts in enumerate(messages):
        row,nxt=data["rows"][i:i+2];at,end=clock(row["cutoff"]),clock(nxt["cutoff"])
        labels=dict(demand=any(at<t<=end for t in times),replacement=row["sources"][0]!=nxt["sources"][0] or row["blobs"][0]!=nxt["blobs"][0])
        if exposed:
            assert isinstance(forecasts,dict) and set(forecasts)==set(stats)
            evaluation=i>=protocol["train"]
            n+=int(evaluation)
            for variant,predictions in forecasts.items():
                check(predictions,stream[variant],at,panel["id"]+"/"+panel["provider"])
                if evaluation:
                    for field in fields:
                        stats[variant][field]+=(predictions["predictions"][field]-labels[field])**2
                if variant=="live" or not evaluation:
                    stream[variant].append((panel["id"]+"/"+row["id"],2*int(labels["demand"])+int(labels["replacement"])))
        else:
            assert forecasts is None
        exposed=labels["replacement"] or (exposed and not labels["demand"])
    return {"heldOutRiskWeeks":n,"brier":{v:{f:x/n if n else None for f,x in m.items()} for v,m in stats.items()}}
results={}
for panel in protocol["panels"]:
    messages=source["reports"][panel["id"]]
    results[panel["id"]]=score(panel,messages)
    if panel==protocol["panels"][0]:
        for k in ("forecast","futureReference","count","timestamp"):
            altered=copy.deepcopy(messages)
            receipt=next(x["live"] for x in altered[protocol["train"]:] if x)
            if k=="forecast":receipt["predictions"]["demand"]=.999
            if k=="futureReference":receipt["joint"]["windowIds"][0]=panel["id"]+"/week-2099-12-06"
            if k=="count":receipt["joint"]["counts"][0]+=1
            if k=="timestamp":receipt["at"]-=1
            try:score(panel,altered)
            except AssertionError:continue
            raise AssertionError("accepted mutation "+k)
result={"scope":"post-hoc predictive diagnostic; archive-based public arrival and revision truth, no strategy promotion",
        "esm":source["esm"],"restartChecksPerPanel":7,"model":"WorldModel.forecastScopeWindow / joint-pair.v1",
        "tamperChecks":["forecast","futureReference","count","timestamp"],"panels":results}
out=args.out or root/"world-scores.json"
if out.exists():assert json.loads(out.read_bytes())==result
else:
    with out.open("x",encoding="utf8",newline="\n") as f:json.dump(result,f,indent=2);f.write("\n")
for name,r in results.items():print(name,r)
