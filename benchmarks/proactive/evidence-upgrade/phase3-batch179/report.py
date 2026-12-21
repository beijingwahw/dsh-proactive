"""Render or verify the measured tables. All numbers come from the scored records."""
from pathlib import Path
import json, sys

def table(folder):
    data=json.loads((folder/'result.json').read_bytes())
    names=list(data['totals'])
    out=['| 策略 | 达成 | 执行期读取 | 审计读取 | 历史覆盖费用的来源 | 逻辑分 | 积分分 | 净分 |',
         '|---|---:|---:|---:|---:|---:|---:|---:|']
    for m in names:
        a=data['audit'].get(m)
        v=data['totals'][m]
        out.append(f"| {m} | {v['hits']:.0f} | {v['reads']:.0f} | {a['reads'] if a else '—'} | {a['passed'] if a else '—'} | {v['logical']:.1f} | {v['integrated']:.2f} | {v['net']:.4f} |")
    out+=['','| 来源 | 历史实际差 | 树审计后区间 | 树审计总成本 | 后续实际差 | 树选择 |',
          '|---|---:|---:|---:|---:|---|']
    for g in data['rows']:
        a=g['audits']['tree']
        delta=g['transfer']['support']['logical']-g['transfer']['never']['logical']
        out.append(f"| {g['source']} | {g['difference']:+.1f} | [{a['lo']:.1f}, {a['hi']:.1f}] | {a['cost']:.4f} | {delta:+.1f} | {a['choice']} |")
    return '\n'.join(out)

def verify(n):
    folder=Path(__file__).resolve().parent.parent/f'phase3-batch{n}'
    path=folder.parents[3]/f'docs/inspection-audit-tree-batch{n}.md'
    start='<!-- calculated -->'
    end='<!-- end -->'
    body=path.read_text(encoding='utf8')
    assert body.count(start)==body.count(end)==1
    left,right=body.split(start)
    old,tail=right.split(end)
    expected='\n\n'+table(folder)+'\n\n'
    if sys.argv[2:]==['--render']:
        path.write_text(left+start+expected+end+tail,encoding='utf8',newline='\n')
    else:
        assert not sys.argv[2:]
        assert expected==old,'score table has drifted'
    print('Matched tables',n)

if __name__=='__main__':
    if not __debug__ or sys.argv[1] not in ('179','180'):raise SystemExit('specify 179 or 180')
    verify(sys.argv[1])
