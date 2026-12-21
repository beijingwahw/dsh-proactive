"""Freeze first-parent transitions and exact regular Git blobs for the file-change study."""
import argparse
import base64
import concurrent.futures
import hashlib
import json
from pathlib import Path
import subprocess


def git_id(kind, data):
    return hashlib.sha1(kind.encode() + b" " + str(len(data)).encode() + b"\0" + data).hexdigest()


def run(*args):
    return subprocess.check_output(list(args))


def extract(panel, repo):
    paths = panel["paths"]
    tip = panel["tip"]
    count = panel["parents"] + 1
    blobs = {}
    def git(*args):
        return run("git", "-C", repo, *args)
    history = git("rev-list", "--first-parent", "--parents", "--max-count=" + str(count), tip).decode().splitlines()
    graph = [line.split() for line in history]
    def inspect(row):
        parts = git("ls-tree", "-z", row[0], "--", *paths).split(b"\0")
        objects = {}
        for part in filter(None, parts):
            meta, name = part.split(b"\t", 1)
            mode, kind, oid = meta.decode().split()
            assert mode in ("100644", "100755") and kind == "blob"
            objects[name.decode()] = oid
        return [objects[p] for p in paths]
    def blob(oid):
        return git("cat-file", "blob", oid)
    assert len(graph) == count and graph[0][0] == tip
    assert all(graph[i][1] == graph[i+1][0] for i in range(count-1))
    graph.reverse()
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        rows = [{"commit": r[0], "firstParent": r[1] if len(r)>1 else None, "blobs": ids}
                for r, ids in zip(graph, pool.map(inspect, graph))]
        ids = sorted({oid for row in rows for oid in row["blobs"]})
        for oid, data in zip(ids, pool.map(blob, ids)):
            assert git_id("blob", data) == oid and len(data) <= 65536
            blobs[oid] = base64.b64encode(data).decode()
    return {"panel":panel["id"],"paths":paths,"tip":tip,"rows":rows,"blobs":blobs}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("protocol")
    parser.add_argument("panel")
    parser.add_argument("output", type=Path)
    parser.add_argument("--git", required=True, help="local repository, including a bare mirror")
    args = parser.parse_args()
    panel = next(p for p in json.loads(Path(args.protocol).read_text())["panels"] if p["id"] == args.panel)
    data = extract(panel, args.git)
    with args.output.open("x", encoding="utf-8") as out:
        json.dump(data,out,separators=(",",":"))
    print(json.dumps({"panel":args.panel,"commits":len(data["rows"]),"distinctBlobs":len(data["blobs"])}))
