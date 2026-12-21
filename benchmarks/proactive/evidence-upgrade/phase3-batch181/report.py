from pathlib import Path
import json
HERE=Path(__file__).resolve().parent
def render():
 d=json.loads((HERE/'result.json').read_bytes())
 out=['| 策略 | 目标达成 | 读取 | 挽回 | 逻辑分 | 集成分 | 净分 |','|---|---:|---:|---:|---:|---:|---:|']
 for m,v in d['totals'].items():
  out.append(f"| {m} | {v['hits']:.0f} | {v['reads']:.0f} | {v['rescued']:.0f} | {v['logical']:.1f} | {v['integrated']:.1f} | {v['net']:.4f} |")
 out += ['', '| 对照 | 源级胜负 | 逻辑差 | 集成差 | 净差 | 不同动作 |','|---|---:|---:|---:|---:|---:|']
 for m,x in d['contrasts'].items():
  q=x['delta'];out.append(f"| {m} | {x['wins']}–{x['losses']} | {q['logical']:.1f} | {q['integrated']:.1f} | {q['net']:.4f} | {x['differentActions']} |")
 return '\n'.join(out)
if __name__=='__main__':
 p=Path(__file__).resolve().parents[4]/'docs/inspection-reserve-batch181.md'
 s=p.read_text(encoding='utf8');a,b=s.split('<!-- calculated -->');c,d=b.split('<!-- end -->')
 p.write_text(a+'<!-- calculated -->\n\n'+render()+'\n\n<!-- end -->'+d,encoding='utf8',newline='\n')
 print('B181 table rendered')
