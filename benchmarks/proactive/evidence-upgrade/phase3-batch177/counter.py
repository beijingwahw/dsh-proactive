"""Synthetic mechanisms only. The direct predictor always prefers role 0."""
from oracle177 import criterion
from math import isclose
import json,sys
from pathlib import Path
here=Path(__file__).resolve().parent

def cases():
    for seq,risk,current,bonus in [
        ([1],1,-1.162061810188,.128416536823),
        ([1]*3,0,-.044386792453,.069477035481),
        ([1]*8+[2],1,-.022181691378,.072261887428),
        ([1]*37+[2]*3,1,-.003102325594,.012414648436),
    ]:
        v=criterion(seq,0,None,risk,True)
        assert isclose(v['current'],current,abs_tol=1e-10)
        assert isclose(v['bonus'],bonus,abs_tol=1e-10)
        assert v['current']<0 and v['switchProbability']>0
        assert (v['total']>0)==(len(seq)>1)
        if len(seq)==1:assert criterion(seq,0,None,0,False)['total']>0
        if risk==0:assert abs(v['meanContrast']-v['bonus'])<1e-10
        for future in (True,False):
            yield dict(seq=seq,expected=criterion(seq,0,None,risk,future))

if __name__=='__main__':
    assert __debug__
    path=here/'counter.json'
    rows=list(cases())
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(rows,f,indent=2)
    else:assert not sys.argv[1:] and json.loads(path.read_bytes())==rows
    print('Verified',len(rows),'synthetic decisions.')
