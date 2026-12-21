"""Rational two-stream oracle, independent of native planning or scoring."""
from fractions import Fraction as F
from itertools import product

N = 1 << 48
L, H = N // 20, 19 * N // 20


def actions(n):
    return [a for a in product(range(4), repeat=n) if sum(k >= 2 for k in a) <= 1]


def outcomes(a, z):
    b = z // 2, z % 2
    f = a % 2
    check = b[f] if a >= 2 else None
    threshold = L if check == 0 else H
    for role, length in [(f, threshold), (1-f, N-threshold)]:
        yield (check, role, b[role]), F(length, N), F(105*b[role]-22-4*(a >= 2),10)


def tree(rows, a):
    reward = F()
    joint = {}
    for r, row in enumerate(rows):
        for z, likelihood in enumerate(row):
            for observation, prob, credit in outcomes(a, z):
                weight = prob * likelihood / len(rows)
                reward += weight * credit
                joint.setdefault(observation, [F() for _ in rows])[r] += weight
    future = [sum(q*prob*v for z,q in enumerate(row) for _,prob,v in outcomes(t,z))
              for t in range(4) for row in rows]
    branches = []
    for masses in joint.values():
        p = sum(masses)
        if p:
            branches.append((p, [sum(w * future[t*len(rows)+r] for r,w in enumerate(masses))/p for t in range(4)]))
    assert sum(p for p,v in branches) == 1
    return reward, branches


def solve(streams):
    pairs = [[tree(s,a) for a in range(4)] for s in streams]
    feasible = actions(2)
    net = {}
    for a,b in feasible:
        x,y = pairs[0][a],pairs[1][b]
        stage = x[0]+y[0]
        follow = sum(p*q*max(u[i]+v[j] for i,j in feasible) for p,u in x[1] for q,v in y[1])
        net[a,b] = stage, stage+follow
    return net


def example():
    rows = [[(7,14,6,6), (1,9,22,1)], [(3,23,3,4), (1,5,18,9)]]
    return [[[F(x,33) for x in row] for row in s] for s in rows]


if __name__ == '__main__':
    result = solve(example())
    immediate = max(v[0] for v in result.values())
    optimal = max(result, key=lambda k: result[k][1])
    near = {k for k,v in result.items() if immediate-v[0] < F(1,10**10)}
    assert near == {(2,1),(3,1)} and optimal == (0,2)
    gap = result[optimal][1] - max(result[k][1] for k in near)
    assert gap > F(4,100) and immediate-result[optimal][0] > F(28,100)
    print('Immediate optimum', float(immediate), 'two dates', float(result[optimal][1]), 'gap', float(gap))
