"""Replay the public prefix, enumerate first-purchase times, and verify outcome artifacts."""
import argparse
from collections import Counter
import copy
import importlib.util
import json
import math
from pathlib import Path

here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("declared_range_score", here.parent/"phase3-batch80/score.py")
core = importlib.util.module_from_spec(spec)
spec.loader.exec_module(core)
core.here = here
protocol = core.protocol = json.loads((here/"protocol.json").read_bytes())
modeled = {"world","shallow","pooled","frozen","reset","shuffled"}

def reconstruct(frames, receipts, i, arm, horizon):
    if arm not in modeled:
        return core.forecast(frames,i,arm,horizon)
    train = protocol["train"]
    slots = [j for j in range(i) if frames[j]["risk"] and
             (i < train or (arm != "reset" and (arm != "frozen" or j < train)))]
    origins = list(slots)
    if arm == "shuffled":
        boundary = sum(j < train for j in slots)
        for k in range(boundary,len(slots)-3,4):
            origins[k:k+4] = reversed(slots[k:k+4])
    def group(j):
        return "unavailable" if j == 0 else "active" if frames[j-1]["events"] else "quiet"
    counts = Counter()
    sources = []
    for j,source in zip(slots[-32:],origins[-32:]):
        replacement = frames[source]["ref"] != frames[source+1]["ref"]
        cell = 2*bool(frames[source]["events"]) + replacement
        counts["all",cell] += 1
        counts[group(j),cell] += 1
        sources.append([receipts[n]["advance"]["decision"]["id"] for n in (j,source)])
    def cells(g):
        return [counts[g,k] for k in range(4)]
    pooled = cells("all")
    prior = [(v+.5)/(sum(pooled)+2) for v in pooled]
    def distribution(g):
        local = cells(g)
        return prior if arm == "pooled" else [(v+3*p)/(sum(local)+3) for v,p in zip(local,prior)]
    # A wait policy buys at its first chosen future boundary conditional on survival.
    # Enumerate those boundaries directly instead of using the actor's Bellman recursion.
    alive, arrivals, paid, options = 1, 0, 0, []
    price, premium = protocol["readCost"], protocol["coldPremium"]
    for step in range(horizon):
        if step:
            options.append(paid + alive*price)
        probs = distribution(group(i) if step == 0 else "quiet")
        incidence = alive * sum(probs[2:])
        arrivals += incidence
        paid += incidence * (price+premium)
        alive *= probs[0]
    one = sum(distribution(group(i))[2:])
    wait = one*(price+premium) if arm == "shallow" else min(options+[paid])
    return dict(oneWeek=one,demandWithin=arrivals,readCost=price,waitCost=wait,wantRead=wait>price+1e-12,
                evidence=dict(pool=pooled,current=cells(group(i)),quiet=cells("quiet"),group=group(i),sources=sources))

def score_run(run,panel,arm,frames):
    updates = 0
    def reference(f,i,a,h):
        nonlocal updates
        p = reconstruct(f,run["records"],i,a,h)
        if a in modeled:
            updates += 2*len(p["evidence"]["sources"])
        return p
    m = core.evaluate(run,panel,arm,frames,reference,protocol["version"])
    assert run.get("modelUpdates",0)==updates
    host = run["hostWallMs"]
    assert type(host) in (float,int) and math.isfinite(host) and host>=m["wallMs"]
    m.update(modelUpdates=updates,hostWallMs=host,budgetPass=updates<=6000 and m["cpuMs"]<=5000 and host<=60000)
    return m

def score_study(runs):
    core.binding = core.sha((here/"binding.json").read_bytes())
    for name,digest in json.loads((here/"binding.json").read_bytes()).items():
        assert core.sha((here/name).read_bytes())==digest,name
    report = {}
    tamper = []
    for panel in protocol["panels"]:
        frames = core.frames_for(panel)
        arms,decisions = {},{}
        for arm in protocol["arms"]:
            run = core.unpack(runs/(panel["id"]+"-"+arm+".json.gz"))
            check = lambda r: score_run(r,panel,arm,frames)
            arms[arm] = check(run)
            decisions[arm] = [row["advance"]["decision"] for row in run["records"][protocol["train"]:]]
            if arm=="world" and not tamper and any(step.get("goal") for row in run["records"] for step in row["offers"]):
                tamper = core.tamper_controls(run,check)
                for field in ("sources","pool","modelUpdates"):
                    copied=copy.deepcopy(run)
                    if field=="modelUpdates":
                        copied[field]+=1
                    else:
                        forecast=copied["records"][protocol["train"]]["advance"]["decision"]["context"]["forecast"]
                        if field=="pool":
                            forecast["evidence"]["pool"][1]+=1
                        else:
                            forecast["evidence"]["sources"][0][1]=copied["records"][-1]["advance"]["decision"]["id"]
                    try:
                        check(copied)
                    except AssertionError:
                        tamper.append(field)
                    else:
                        raise ValueError("accepted "+field)
        costs = {a:m["cost"]["1"] for a,m in arms.items()}
        changes = {}
        for arm in protocol["arms"][1:]:
            pairs = list(zip(decisions["world"],decisions[arm]))
            common = [(a,b) for a,b in pairs if a["candidates"]==b["candidates"]==["read","wait"]]
            diff = lambda pair: pair[0]["chosenModel"]!=pair[1]["chosenModel"]
            changes[arm] = dict(actionChanges=sum(map(diff,pairs)),commonOpportunities=len(common),
                                changesOnCommon=sum(map(diff,common)))
            if arm in modeled:
                changes[arm]["forecastChangesOnCommon"] = sum(abs(a["context"]["forecast"]["demandWithin"]-
                      b["context"]["forecast"]["demandWithin"])>1e-12 for a,b in common)
        accurate = all(m["offers"]==m["yes"]+m["no"] and not m["missing"] for m in arms.values())
        budget = all(m["budgetPass"] for m in arms.values())
        passed = accurate and budget and all(costs["world"]<costs[a] for a in changes)
        report[panel["id"]]=dict(arms=arms,changes=changes,gate=passed if arms["world"]["offers"] else None)
        print(panel["id"],arms["world"]["offers"],costs,report[panel["id"]]["gate"])
    gates=[row["gate"] for row in report.values() if row["gate"] is not None]
    return dict(binding=core.binding,panels=report,tamper=tamper,gate=bool(gates) and all(gates),
                evaluation="Direct chronological replays. Alternative actions have zero logged behavior support; offline advantage is not identifiable.")

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--runs",type=Path,default=here/"runs")
    parser.add_argument("--out",type=Path,default=here/"results.json")
    args=parser.parse_args()
    results=score_study(args.runs)
    if args.out.exists():
        assert json.loads(args.out.read_bytes())==results
    else:
        with args.out.open("x",encoding="utf8",newline="\n") as stream:
            json.dump(results,stream,indent=2)
            stream.write("\n")
