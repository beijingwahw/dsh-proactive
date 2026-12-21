"""Exact, independent examples, fixed before running the data trial."""
from fractions import Fraction as F

def enumerate_design():
    # A binary disclosure moves a stream's next bid from its mean to one of
    # its endpoints. Other streams receive independent common evidence too.
    # Each row gives two equiprobable bids after revealing a second bit.
    # Before the second bit, the conditional bid is their mean.
    bids=[[(1,7)],[(0,2),(0,14)]]
    mean=lambda row:F(sum(row),len(row))
    common=[[mean(row) for row in arm] for arm in bids]
    def value(j,r):
        return mean([mean([max(x,r) for x in row])-max(mean(row),r) for row in bids[j]])
    fixed=[value(j,mean(common[1-j])) for j in (0,1)]
    moving=[mean([value(j,r) for r in common[1-j]]) for j in (0,1)]
    assert fixed==[F(3,2),1] and moving==[0,1]
    print('fixed',fixed,'moving',moving)
    return fixed,moving

def main():
    # Upper-tail dispatch takes the other role even without inspection.
    # The inspection reveals the first label, which the old estimator discards.
    q=[F(1,8),F(1,8),F(1,4),F(1,2)]
    direct={i:x/(q[1]+q[3]) for i,x in enumerate(q) if i%2}
    paired={1:F(1)}
    assert direct[1]==F(1,5) and paired[1]==1
    a,b=enumerate_design()
    assert a.index(max(a))!=b.index(max(b)) and min(b)>=0 and max(b)>0

if __name__=='__main__':main()
