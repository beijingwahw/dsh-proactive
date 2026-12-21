"""An unequal-feedback competition rewards ignoring a useful observation."""
from fractions import Fraction as F
import json

# Same direct hit. The observed second role is also a hit.
direct=[F(2,10),F(2,10),F(3,10),F(3,10)]
paired=[F(1,10),F(1,10),F(5,10),F(3,10)]
p=sum(direct[2:])
q=sum(paired[2:])
assert q>p>paired[3]
wrong=paired[3]/(p+paired[3])
right=q/(p+q)
assert wrong==F(1,3) and right==F(4,7)
print(json.dumps(dict(direct=list(map(float,direct)),paired=list(map(float,paired)),
    wrong=float(wrong),right=float(right))))
