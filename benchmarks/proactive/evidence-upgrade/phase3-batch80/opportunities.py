"""Post-study lower bound on the cost of satisfying every task on an exogenous release path."""
import argparse
import base64
from datetime import datetime
import gzip
import json
from pathlib import Path
import re

parser=argparse.ArgumentParser()
parser.add_argument("--study",type=Path,default=Path(__file__).resolve().parent)
parser.add_argument("--out",type=Path)
args=parser.parse_args()
root=args.study
load=lambda p:json.loads(gzip.decompress(p.read_bytes()))
protocol=json.loads((root/"protocol.json").read_bytes())
primary=json.loads((root/"results.json").read_bytes())
result={}
for panel in protocol["panels"]:
    name=panel["consumer"]
    weekly=load(root/"inputs"/(name+".json.gz"))
    index=load(root/"inputs"/(panel["provider"]+"-index.json.gz"))
    offers=[datetime.fromisoformat(entry[0].replace("Z","+00:00")) for v,entry in index.items()
            if re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)",v)]
    dates=[datetime.fromisoformat(row["cutoff"]) for row in weekly["rows"]]
    frames=[]
    for i,row in enumerate(weekly["rows"][:-1]):
        s=row["sources"][0]
        key=(name,s["version"],s["integrity"],row["blobs"][0],panel["provider"])
        raw=json.loads(base64.b64decode(weekly["blobs"][row["blobs"][0]],validate=True))
        frames.append((key,sum(dates[i]<t<=dates[i+1] for t in offers),raw.get("dependencies",{}).get(panel["provider"])))
    at=protocol["train"]
    # All arms share the reactive training schedule. Check the actually
    # available training facts in every independent recorded arm below.
    previous={key for key,n,_ in frames[:at] if n}
    needed={key for key,n,_ in frames[at:] if n}-previous
    complete=all(r["missing"]==0 for r in primary["panels"][name]["arms"].values())
    observed={}
    for arm in protocol["arms"]:
        trace=load(root/"runs"/(name+"-"+arm+".json.gz"))["records"]
        trained=set()
        for i,row in enumerate(trace[:at]):
            assert not row["advance"].get("lease")
            if any(step.get("lease") for step in row["offers"]):
                trained.add(frames[i][0])
        assert trained==previous
        if not complete or arm=="per-offer":
            continue
        wrong_early=wrong_wait=indifferent=0
        for i,row in enumerate(trace[at:],at):
            decision=row["advance"]["decision"]
            if decision["candidates"]!=["read","wait"]:
                continue
            key,n,_=frames[i]
            future=False
            for k,count,_ in frames[i+1:]:
                if k!=key:
                    break
                if count:
                    future=True
                    break
            if not n and future:
                indifferent+=1
            elif n and decision["chosenModel"]=="wait":
                wrong_wait+=1
            elif not n and not future and decision["chosenModel"]=="read":
                wrong_early+=1
        stats=primary["panels"][name]["arms"][arm]
        actual=stats["cost"]["1"]
        assert stats["reads"]==len(needed)+wrong_early
        assert stats["cold"]==wrong_wait
        assert actual==len(needed)+wrong_early+wrong_wait
        observed[arm]=dict(excessCost=actual-len(needed),boughtNeverUsed=wrong_early,avoidableColdReads=wrong_wait,
                           equalCostBoundaries=indifferent)
    result[name]=dict(fullyVerifiable=complete,hindsightLowerBound=len(needed) if complete else None,arms=observed)
out=args.out or root/"opportunities.json"
if out.exists():assert json.loads(out.read_bytes())==result
else:
    with out.open("x",encoding="utf8",newline="\n") as f:json.dump(result,f,indent=2);f.write("\n")
for name,r in result.items():print(name,r["hindsightLowerBound"],r["arms"].get("lifetime"))
