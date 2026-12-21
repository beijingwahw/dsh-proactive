"""Post-study intervention audit. Paired trajectories can overlap; never sum their effects as policy reward."""
import argparse
from collections import Counter
import json
from pathlib import Path
import score as study

core, protocol, here = study.core, study.protocol, study.here
def receipt_names(run):
    return {s["decision"]["id"]:s["decision"]["nodeId"] for row in run["records"] for s in [row["advance"],*row["offers"]]}

def semantic(value,names):
    if isinstance(value,dict):
        return {k:semantic(v,names) for k,v in value.items()}
    if isinstance(value,list):
        return [semantic(v,names) for v in value]
    return names.get(value,value) if isinstance(value,str) else value

def verify_leg(base,panel,frames,i,choice,leg):
    original=base["records"][i]["advance"]["decision"]
    assert leg["root"]==original["id"]
    updates=0
    def reference(f,j,arm,h):
        nonlocal updates
        p=study.reconstruct(f,leg["records"],j,"world",h)
        updates+=2*len(p["evidence"]["sources"])
        if j==i:
            p["intervention"]=dict(choice=choice,modelWantedRead=p["wantRead"])
            p["wantRead"]=choice=="read"
        return p
    result=core.evaluate(leg,panel,"probe-"+str(i)+"-"+choice,frames,reference,"world-read-probe.v1")
    assert leg["modelUpdates"]==updates<=6000 and result["cpuMs"]<=5000
    assert result["wallMs"]<=leg["hostWallMs"]<=60000
    left,right=receipt_names(base),receipt_names(leg)
    # UUIDs are fresh per execution. Every original decision, prior evidence
    # reference and remaining budget must agree up to the intervention point.
    for j in range(i+1):
        lrow,rrow=base["records"][j],leg["records"][j]
        for lstep,rstep in zip([lrow["advance"]]+(lrow["offers"] if j<i else []),
                               [rrow["advance"]]+(rrow["offers"] if j<i else [])):
            a=semantic(lstep["decision"],left)
            b=semantic(rstep["decision"],right)
            del a["policyVersion"],b["policyVersion"]
            if j==i:
                force=b["context"]["forecast"].pop("intervention")
                assert force==dict(choice=choice,modelWantedRead=a["context"]["forecast"]["wantRead"])
                b["context"]["forecast"]["wantRead"]=force["modelWantedRead"]
                for field in ("chosenModel","behaviorProbabilities"):
                    del a[field],b[field]
            assert a==b
    return dict(cost=result["cost"]["1"],early=result["early"],cold=result["cold"],
                yes=result["yes"],no=result["no"],missing=result["missing"])

def audit(directory):
    document={}
    expected=set()
    bindings={name:core.sha((here/name).read_bytes()) for name in ("binding.json","probe-binding.json")}
    for reg in bindings:
        for path,checksum in json.loads((here/reg).read_bytes()).items():
            assert core.sha((here/path).read_bytes())==checksum
    for panel in protocol["panels"]:
        base=core.unpack(here/"runs"/(panel["id"]+"-world.json.gz"))
        frames=core.frames_for(panel)
        core.binding=bindings["binding.json"]
        baseline=study.score_run(base,panel,"world",frames)
        core.binding=bindings["probe-binding.json"]
        rows=[]
        for i in range(protocol["train"],len(frames)):
            original=base["records"][i]["advance"]["decision"]
            if original["candidates"]==["wait"]:
                continue
            assert original["candidates"]==["read","wait"]
            legs={}
            for choice in original["candidates"]:
                name=panel["id"]+"-probe-"+str(i)+"-"+choice+".json.gz"
                expected.add(name)
                run=core.unpack(directory/name)
                legs[choice]=verify_leg(base,panel,frames,i,choice,run)
                assert [legs[choice][k] for k in ("yes","no","missing")]==[baseline[k] for k in ("yes","no","missing")]
            chosen=original["chosenModel"]
            assert legs[chosen]["cost"]==baseline["cost"]["1"]
            gain=legs["wait"]["cost"]-legs["read"]["cost"]
            preferred="read" if gain>0 else "wait" if gain<0 else "tie"
            rows.append(dict(week=frames[i]["week"],consumerVersion=frames[i]["ref"]["version"],
                             root=original["id"],originalChoice=chosen,lowerCostChoice=preferred,
                             realizedSavingFromRead=gain,legs=legs))
        counts=Counter(r["lowerCostChoice"] for r in rows)
        worse=sum(r["lowerCostChoice"] not in ("tie",r["originalChoice"]) for r in rows)
        document[panel["id"]]=dict(available=len(rows),preferRead=counts["read"],preferWait=counts["wait"],
                                   ties=counts["tie"],choseHigherCost=worse,rows=rows)
        print(panel["id"],len(rows),dict(counts),"chose higher cost",worse)
    assert expected=={f.name for f in directory.glob("*.json.gz")}
    return dict(study=bindings["binding.json"],intervention=bindings["probe-binding.json"],panels=document,
                interpretation="Post hoc paired execution on these exogenous releases, followed by the same world policy. Overlapping prefixes are not independent; do not sum their effects as policy value.")

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--runs",type=Path,default=here/"probes")
    parser.add_argument("--out",type=Path,default=here/"probe-results.json")
    args=parser.parse_args()
    result=audit(args.runs)
    if args.out.exists():
        assert json.loads(args.out.read_bytes())==result
    else:
        with args.out.open("x",encoding="utf8",newline="\n") as stream:
            json.dump(result,stream,indent=2)
            stream.write("\n")
