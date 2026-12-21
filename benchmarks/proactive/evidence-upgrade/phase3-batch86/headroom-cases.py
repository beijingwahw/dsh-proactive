"""Synthetic counterexamples to treating every contested audit as a learning opportunity."""
from pathlib import Path
import runpy

bounds=runpy.run_path(str(Path(__file__).resolve().parents[2]/'decision-headroom.py'))['decision_headroom']
def test(actions,chosen,expected):
    a=bounds([('case',chosen,actions)])
    assert (a['lower'],a['upper'])==expected
test({'a':(0,0),'b':(0,0)},'a',(0,0))
test({'a':(-4,-4),'b':(-2,-2)},'a',(2,2))
test({'a':(-1,1)},'a',(0,0))
test({'a':(0,0),'b':(0,1)},'a',(0,1))
test({'a':(0,1),'b':(2,3)},'a',(1,3))
for bad in ([('x','a',{'a':(1,0)})],[('x','x',{'a':(0,1)})],[('x','a',{'a':(0,float('inf'))})],
            [('x','a',{'a':(0,1)})]*2):
    try: bounds(bad)
    except ValueError: continue
    raise AssertionError('invalid audit accepted')
print('passed: identical outcomes, signed rewards, shared uncertain action, incomplete labels, invalid evidence')
