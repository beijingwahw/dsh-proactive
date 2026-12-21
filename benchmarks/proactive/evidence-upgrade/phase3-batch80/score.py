"""Independent scorer from calendar indices, manifest bytes and pre-action receipts."""
import argparse
import base64
import copy
from datetime import datetime, timedelta
import gzip
import hashlib
import json
import math
from pathlib import Path
import re

here = Path(__file__).resolve().parent
stable = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")
binding = "45c1ca4393f0db40dd5792d3794b96eb30884193314e31e36d752ca63194b271"
sha = lambda raw: hashlib.sha256(raw).hexdigest()
encode = lambda value: json.dumps(value,separators=(",",":"),ensure_ascii=False)
unpack = lambda f: json.loads(gzip.decompress(f.read_bytes()))
load = lambda name: unpack(here / "inputs" / (name+".json.gz"))
instant = lambda s: round(1000*datetime.fromisoformat(s.replace("Z","+00:00")).timestamp())
iso = lambda v: tuple(map(int,v.split(".")))
protocol = json.loads((here / "protocol.json").read_bytes())
if __name__ == "__main__":
    assert sha((here / "binding.json").read_bytes()) == binding
    for name,digest in json.loads((here / "binding.json").read_bytes()).items():
        if name == "protocol.json" or name.startswith("inputs/"):
            assert sha((here / name).read_bytes()) == digest
    parser = argparse.ArgumentParser()
    parser.add_argument("--runs",type=Path,default=here/"runs")
    parser.add_argument("--out",type=Path,default=here/"results.json")
    parser.add_argument("--repaired",action="store_true",help="check the separately frozen feedback-delivery repair")
    args = parser.parse_args()
    if args.repaired:
        revised=here/"repaired-binding.json"
        binding="e47ab8f71fac1e9e8956de588fccbbec483ed86a8825d64f82d500eb8b4763b9"
        assert sha(revised.read_bytes())==binding
        old=json.loads((here/"binding.json").read_bytes())
        new=json.loads(revised.read_bytes())
        assert set(old)==set(new) and [k for k in old if old[k]!=new[k]]==["../../../../src/runtime/counterfactual-decision-ledger.ts"]

def truth(declaration, version):
    if not isinstance(declaration,str):
        return None
    prefix = declaration[:1] if declaration[:1] in ("^","~") else ""
    bare = declaration[len(prefix):]
    if not stable.fullmatch(bare):
        return None
    low = iso(bare)
    if not prefix:
        return low == iso(version)
    if prefix == "~":
        upper = (low[0],low[1]+1,0)
    elif low[0]:
        upper = (low[0]+1,0,0)
    elif low[1]:
        upper = (0,low[1]+1,0)
    else:
        upper = (0,0,low[2]+1)
    return low <= iso(version) < upper

def frames_for(panel):
    data = load(panel["id"])
    indices = [load(name+"-index") for name in [panel["consumer"],panel["provider"]]]
    catalog = load("release-catalog")
    members = load(panel["provider"]+"-offers")
    releases = []
    for name,index in zip([panel["consumer"],panel["provider"]],indices):
        series = [(v,instant(t)) for v,(t,url,sri) in index.items() if stable.fullmatch(v)]
        expected = {v:{"version":v,"publishedAt":index[v][0],"tarball":index[v][1],"integrity":index[v][2]} for v,_ in series}
        assert expected == {r["version"]:r for r in catalog[name]["releases"]}
        releases.append(series)
    frames = []
    assert len(data["rows"]) == panel["parents"]+1
    start = datetime.fromisoformat(panel["first"]+"T00:00:00+00:00")
    for i,row in enumerate(data["rows"]):
        day = start+timedelta(weeks=i)
        at = instant(day.isoformat())
        assert instant(row["cutoff"]) == at and row["id"] == "week-"+day.date().isoformat()
        assert row["previousId"] == (data["rows"][i-1]["id"] if i else None)
        assert len(row["sources"]) == len(row["blobs"]) == 2
        for j,name in enumerate((panel["consumer"],panel["provider"])):
            latest = max((v for v,t in releases[j] if t <= at),key=iso)
            stamp,url,sri = indices[j][latest]
            assert row["sources"][j] == dict(name=name,version=latest,publishedAt=stamp,tarball=url,integrity=sri)
            raw = base64.b64decode(data["blobs"][row["blobs"][j]],validate=True)
            assert sha(raw) == row["blobs"][j]
            parsed = json.loads(raw)
            assert (parsed["name"],parsed["version"]) == (name,latest)
            if j == 0:
                ref = dict(name=name,version=latest,integrity=sri,digest=sha(raw))
                declaration = parsed.get("dependencies",{}).get(panel["provider"])
                byte_count = len(raw)
        if i == panel["parents"]:
            break
        events = sorted([(t,v) for v,t in releases[1] if at < t <= at+7*86400000])
        same = bool(frames and frames[-1]["ref"] == ref)
        age = frames[-1]["age"]+1 if same else 0
        risk = frames[-1]["risk"] and not frames[-1]["events"] if same else True
        frames.append(dict(ref=ref,week=row["id"],at=at,decl=declaration,size=byte_count,events=events,age=age,risk=risk))
    observed = {v for f in frames for _,v in f["events"]}
    assert observed == set(members)
    for v in observed:
        m = json.loads(base64.b64decode(members[v],validate=True))
        assert m["name"] == panel["provider"] and m["version"] == v
    for i,f in enumerate(frames):
        next_ref = frames[i+1]["ref"] if i+1<len(frames) else ref
        f["outcome"] = "demand" if f["events"] else "survived" if f["ref"]==next_ref else "replaced"
    return frames

def independent_plan(sample,age,horizon):
    strata = lambda a: min(a,2) if a<4 else 3
    def category(a,name):
        local = [y for x,y in sample if strata(x)==strata(a)]
        prior = (1+sum(y==name for x,y in sample))/(3+len(sample))
        return (local.count(name)+prior*3)/(len(local)+3)
    # Given no earlier arrival/replacement, the next observation is survival.
    # Enumerate the first planned buy boundary, including never buying.
    alive = 1
    incidence = 0
    cold_loss = 0
    waits = []
    for j in range(horizon):
        if j:
            waits.append(cold_loss+alive*protocol["readCost"])
        demand = category(age+j,"demand")
        incidence += alive*demand
        cold_loss += alive*demand*(protocol["readCost"]+protocol["coldPremium"])
        alive *= category(age+j,"survived")
    waits.append(cold_loss)
    wait = min(waits)
    return dict(oneWeek=category(age,"demand"),demandWithin=incidence,readCost=protocol["readCost"],
                waitCost=wait,wantRead=wait>protocol["readCost"])

def forecast(frames,i,arm,horizon):
    if arm in ("reactive","prefetch","per-offer"):
        return None
    if arm == "weekly":
        history = frames[max(0,i-8):i]
        weights = [.75**k for k in range(len(history)-1,-1,-1)]
        p = (1+sum(w for w,f in zip(weights,history) if f["events"]))/(2+sum(weights))
        return dict(oneWeek=p,demandWithin=None,readCost=1,waitCost=None,wantRead=p>.5)
    rows = [(j,f["age"],f["outcome"]) for j,f in enumerate(frames[:i]) if f["risk"]]
    train = protocol["train"]
    if i>=train:
        if arm=="reset":
            rows=[]
        elif arm=="frozen":
            rows=[r for r in rows if r[0]<train]
        elif arm=="shuffled":
            boundary=sum(j<train for j,_,_ in rows)
            for k in range(boundary,len(rows)-3,4):
                sub=rows[k:k+4]
                rows[k:k+4]=[(r[0],r[1],v[2]) for r,v in zip(sub,reversed(sub))]
    return independent_plan([(x,y) for j,x,y in rows],frames[i]["age"],horizon)

def same_numbers(actual,expected):
    if isinstance(expected,dict):
        assert isinstance(actual,dict) and actual.keys()==expected.keys()
        for key,value in expected.items():
            same_numbers(actual[key],value)
    elif isinstance(expected,list):
        assert isinstance(actual,list) and len(actual)==len(expected)
        for item,value in zip(actual,expected):
            same_numbers(item,value)
    elif isinstance(expected,str):
        assert actual==expected
    elif expected is None or isinstance(expected,bool):
        assert actual is expected
    else:
        assert type(actual) in (float,int) and math.isclose(actual,expected,rel_tol=1e-12,abs_tol=1e-12)

def evaluate(run,panel,arm,frames,forecast_fn=forecast,policy_version='revision-lifetime.v1'):
    tenant="release-range/"+panel["consumer"]
    assert (run["arm"],run["tenant"],run["provider"],run["binding"]) == (arm,tenant,panel["provider"],binding)
    assert len(run["records"]) == len(frames)
    cache, ops = {}, {}
    receipts,attempts,unspent_evidence = set(),set(),set()
    m={k:0 for k in ("offers","yes","no","missing","absentDeclaration","unsupportedRange","noReadEvidence","early","cold","bytes","crossWeekAnswers","identityChecks","atRiskWeeks","wrong",
                      "oneWeekCount","horizonCount","oneWeekSquaredError","horizonSquaredError")}
    for i,(week,f) in enumerate(zip(run["records"],frames)):
        evaluation = i>=protocol["train"]
        if i in (0,protocol["train"]):
            spent=0
            if evaluation and arm=="per-offer":
                cache.clear()
        ref=f["ref"]
        key=encode(ref)
        prior=cache.get(key)
        horizon=min(protocol["horizon"],len(frames)-i)
        p=forecast_fn(frames,i,arm,horizon)
        available=prior is None and spent<protocol["readsPerPhase"]
        buy=bool(evaluation and available and (arm=="prefetch" or p and p["wantRead"]))
        target="offer-this-week" if arm=="weekly" else "offer-before-replacement-within-horizon" if p else None
        def check(step,stage,suffix,at,options,choice,ctx,pred=None):
            d=step["decision"]
            assert re.fullmatch(r"decision\.[0-9a-f-]{36}",d["id"]) and d["id"] not in receipts
            receipts.add(d["id"])
            assert d["nodeId"]==f["week"]+"/"+suffix and d["taskType"]=="revision-"+stage
            assert (d["policyVersion"],d["at"],d["chosenModel"],d["candidates"])==(policy_version+"/"+arm,at,choice,options)
            assert d["context"]==dict(tenant=tenant,provider=panel["provider"],ref=ref,index=i,age=f["age"],**ctx)
            assert d["behaviorProbabilities"]=={k:int(k==choice) for k in options}
            assert d["budget"]==dict(tokens=0,cost=protocol["readsPerPhase"]-spent,wallClockMs=None)
            assert set(d["predictions"])==set(options)
            for v in d["predictions"].values():
                same_numbers(v,pred)
            if choice!="read":
                assert "lease" not in step and "readBytes" not in step
        def purchase(step,stage):
            nonlocal spent
            d=step["decision"]
            identity=dict(tenantId=tenant,instanceId=d["nodeId"],occurrence="manifest-read")
            op="op1."+sha(encode(list(identity.values())).encode())
            attempt=step["lease"]["attemptId"]
            assert step["lease"]["operationId"]==op and op not in ops
            assert re.fullmatch(r"attempt\.[0-9a-f-]{36}",attempt) and attempt not in attempts
            attempts.add(attempt)
            book=sha(json.dumps(["read-declared-range",{"consumer":ref,"provider":panel["provider"]}],sort_keys=True,separators=(",",":")).encode())
            ops[op]=dict(id=op,identity=identity,binding=book,state="tool-completed",cancelRequested=False,
                         attempts=[dict(id=attempt,state="tool-completed",startedAt=d["at"],updatedAt=d["at"],evidence=ref["digest"])])
            fact=dict(range=f["decl"],source=d["id"],operation=op,attempt=attempt,at=d["at"])
            assert step["fact"]==fact and step["readBytes"]==f["size"]
            spent+=1
            assert spent<=protocol["readsPerPhase"]
            if evaluation:
                m[stage]+=1
                m["bytes"]+=step["readBytes"]
                if stage=="early":
                    unspent_evidence.add(fact["source"])
            if not (evaluation and arm=="per-offer"):
                cache[key]=(i,fact)
            return i,fact
        advance=week["advance"]
        captured=advance["decision"]["context"]["forecast"]
        if p is None:
            assert captured is None
        else:
            assert set(captured)==set(p)
            for k,v in p.items():
                same_numbers(captured[k],v)
        point=p["demandWithin"] if p and p["demandWithin"] is not None else p["oneWeek"] if p else None
        check(advance,"advance","advance",f["at"],["read","wait"] if available else ["wait"],"read" if buy else "wait",
              dict(atRisk=f["risk"],horizon=horizon,priorRead=prior[1]["source"] if prior else None,forecast=captured,target=target),point)
        assert "goal" not in advance
        if buy:
            purchase(advance,"early")
        else:
            assert "fact" not in advance
        if evaluation:
            m["identityChecks"]+=1
            if f["risk"]:
                m["atRiskWeeks"]+=1
                if captured:
                    m["oneWeekCount"]+=1
                    m["oneWeekSquaredError"]+=(captured["oneWeek"]-bool(f["events"]))**2
                    if captured["demandWithin"] is not None:
                        label=False
                        for future in frames[i:i+horizon]:
                            if future["ref"]!=ref:
                                break
                            if future["events"]:
                                label=True
                                break
                        m["horizonCount"]+=1
                        m["horizonSquaredError"]+=(advance["decision"]["predictions"][advance["decision"]["chosenModel"]]-label)**2
        assert len(week["offers"])==len(f["events"])
        for step,(at,v) in zip(week["offers"],f["events"]):
            prior=cache.get(key)
            action="reuse" if prior else "read" if spent<protocol["readsPerPhase"] else "missing"
            check(step,"offer",v,at,[action],action,dict(version=v,priorRead=prior[1]["source"] if prior else None))
            evidence=purchase(step,"cold") if action=="read" else prior
            fact=evidence[1] if evidence else None
            assert step["fact"]==fact
            if evaluation:
                m["offers"]+=1
                m["identityChecks"]+=1
            value=truth(f["decl"],v)
            if evidence and value is not None:
                artifact=step["goal"]
                assert isinstance(artifact,dict)
                raw=base64.b64decode(artifact["base64"],validate=True)
                assert sha(raw)==artifact["digest"]
                obj=json.loads(raw)
                assert type(obj["allowed"]) is bool and obj==dict(schema="revision-verdict.v1",tenant=tenant,ref=ref,provider=panel["provider"],
                    version=v,decision=step["decision"]["id"],source=fact["source"],operation=fact["operation"],attempt=fact["attempt"],allowed=value)
                if evaluation:
                    m["yes" if value else "no"]+=1
                    m["crossWeekAnswers"]+=int(evidence[0]<i)
                    unspent_evidence.discard(fact["source"])
            else:
                assert step["goal"] is None
                if evaluation:
                    m["missing"]+=1
                    m["noReadEvidence" if not evidence else "absentDeclaration" if f["decl"] is None else "unsupportedRange"]+=1
    assert run["operations"]["version"]==1 and len(ops)==len(run["operations"]["records"])
    for op in run["operations"]["records"]:
        assert ops.pop(op["id"])==op
    assert not ops
    reads=m["early"]+m["cold"]
    m.update(reads=reads,unusedEarly=len(unspent_evidence),cost={str(w):reads+w*m["cold"] for w in (0,.5,1,2)})
    for which in ("oneWeek","horizon"):
        error=m.pop(which+"SquaredError")
        m[which+"Brier"]=error/m[which+"Count"] if m[which+"Count"] else None
    assert all(type(run[k]) in (int,float) and math.isfinite(run[k]) and run[k]>=0 for k in ("cpuMs","wallMs"))
    return dict(**m,cpuMs=run["cpuMs"],wallMs=run["wallMs"],decisionCount=len(receipts))

def tamper_controls(run,score):
    def goal(step):
        obj=json.loads(base64.b64decode(step["goal"]["base64"]))
        obj["allowed"]=not obj["allowed"]
        raw=encode(obj).encode()
        step["goal"]=dict(base64=base64.b64encode(raw).decode(),digest=sha(raw))
    tests=["prediction","clock","propensity","missing-arrival","goal-rehashed","operation","price","horizon","future-label"]
    for name in tests:
        copy_run=copy.deepcopy(run)
        w=copy_run["records"][protocol["train"]]
        d=w["advance"]["decision"]
        first=next(x for row in copy_run["records"] for x in row["offers"] if x.get("goal"))
        if name=="prediction": d["predictions"][d["chosenModel"]]=None
        if name=="clock": d["at"]+=1
        if name=="propensity": d["behaviorProbabilities"]=None
        if name=="missing-arrival": next(x for x in copy_run["records"] if x["offers"])["offers"].pop()
        if name=="goal-rehashed": goal(first)
        if name=="operation": copy_run["operations"]["records"][0]["attempts"][0]["state"]="goal-verified"
        if name=="price": d["context"]["forecast"]["waitCost"]+=.1
        if name=="horizon": d["context"]["horizon"]+=1
        if name=="future-label": d["context"]["atRisk"]=not d["context"]["atRisk"]
        try:
            score(copy_run)
        except AssertionError:
            continue
        raise AssertionError("accepted mutation "+name)
    return tests

if __name__ == "__main__":
    results={}
    differences={}
    controls=["frozen","reset","shuffled","weekly","prefetch","reactive"]
    for panel in protocol["panels"]:
        frames=frames_for(panel)
        arms={}
        advances={}
        for arm in protocol["arms"]:
            run=unpack(args.runs/(panel["id"]+"-"+arm+".json.gz"))
            score=lambda r:evaluate(r,panel,arm,frames)
            arms[arm]=score(run)
            advances[arm]=[row["advance"]["decision"] for row in run["records"][protocol["train"]:]]
            if not results and arm=="lifetime":
                controls_checked=tamper_controls(run,score)
        accurate=all(r["yes"]+r["no"]==r["offers"] and not r["missing"] for r in arms.values())
        cost=lambda a:arms[a]["cost"]["1"]
        passed=accurate and all(cost("lifetime")<cost(a) for a in controls) if arms["lifetime"]["offers"] else None
        results[panel["id"]]=dict(arms=arms,primaryGate=passed)
        changes={}
        for other in ("frozen","shuffled","weekly","prefetch","reactive"):
            pairs=list(zip(advances["lifetime"],advances[other]))
            common=[(a,b) for a,b in pairs if a["candidates"]==b["candidates"]==["read","wait"]]
            count=lambda rows:sum(a["chosenModel"]!=b["chosenModel"] for a,b in rows)
            changes[other]=dict(allChangedActions=count(pairs),bothCouldBuy=len(common),changedWhenBothCouldBuy=count(common))
            if other in ("frozen","shuffled"):
                changes[other]["changedLifetimeForecasts"]=sum(abs(a["context"]["forecast"]["demandWithin"]-b["context"]["forecast"]["demandWithin"])>1e-12 for a,b in common)
        differences[panel["id"]]=changes
        print(panel["id"],arms["lifetime"]["offers"],[cost(a) for a in protocol["arms"]],passed)
    gates=[p["primaryGate"] for p in results.values() if p["primaryGate"] is not None]
    assert differences==json.loads((here/"action-differences.json").read_bytes())
    report=dict(binding=binding,panels=results,gate=bool(gates) and all(gates),tamper=controls_checked,
                counterfactualValue="not identifiable for unchosen actions under deterministic behavior; comparisons are direct replays")
    if args.out.exists():
        assert json.loads(args.out.read_bytes())==report
    else:
        with args.out.open("x",encoding="utf8",newline="\n") as stream:
            json.dump(report,stream,indent=2)
            stream.write("\n")
