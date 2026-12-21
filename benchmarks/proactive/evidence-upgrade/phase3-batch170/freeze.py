"""Local registration of the archival follow-up before running any policy."""
from corpus import BASE,HERE,ROOT,PREV,read,sha,save
from hashlib import sha256


def digest(p):
    raw=p.read_bytes()
    if BASE not in p.parents:raw=raw.replace(b'\r\n',b'\n')
    return sha256(raw).hexdigest()


def freeze():
    assert not (HERE/'traces').exists() and not (HERE/'native.json').exists()
    assert sha(PREV/'binding.json')=='023069f7783e1bf867ce63a02606750272d414e933160736f80d9829e7a3c829'
    assert sha(HERE/'protocol.json')=='9260d100f782dfd0ec4d2d332367cc4cde03f8423dc44596ceaf98be6055ff55'
    names=set(read(PREV/'binding.json'))
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts}
    paths.update((ROOT/'src').rglob('*.ts'))
    paths.add(PREV/'binding.json')
    paths.update(BASE.glob('phase3-batch1[56]?/inputs.json'))
    names.update(p.relative_to(ROOT).as_posix() for p in paths)
    save('freeze.json',{name:digest(ROOT/name) for name in sorted(names)})
    print('Local follow-up',len(names),sha(HERE/'freeze.json'))


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    freeze()
