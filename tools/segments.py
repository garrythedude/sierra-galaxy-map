# -*- coding: utf-8 -*-
"""Find border segments = long runs of a DOUBLE line (line, gap, line) of one colour.
Labels and underlines of the same colour do not form such runs, so they are ignored.
usage: python segments.py <map.raw> <RRGGBB[+RRGGBB]> <out.json> [min_run] [wide]
  wide: two different factions' single lines running side by side (shared border)
"""
import sys, json, math

W = H = 1200
raw = open(sys.argv[1], 'rb').read()
cols = set(bytes.fromhex(c)[::-1] for c in sys.argv[2].split('+'))
MIN = int(sys.argv[4]) if len(sys.argv) > 4 else 8
C = set()
for i in range(W * H):
    if raw[i * 3:i * 3 + 3] in cols:
        C.add((i % W, i // W))

# axis-aligned double lines are 2px apart; 45-degree ones are 3px apart horizontally
OFFS = [((0, 2), [(1, 0)]), ((2, 0), [(0, 1)]), ((3, 0), [(1, 1), (1, -1)])]
if len(sys.argv) > 5 and sys.argv[5] == 'wide':
    OFFS = [((0, d), [(1, 0)]) for d in (3, 4, 5)] + [((d, 0), [(0, 1)]) for d in (3, 4, 5)] + \
           [((d, 0), [(1, 1), (1, -1)]) for d in (4, 5, 6, 7)]

segs = []
for off, dirs in OFFS:
    half = (off[0] / 2, off[1] / 2)
    mids = [(k * (off[0] > 0), k * (off[1] > 0)) for k in range(1, max(off))]
    T = {p for p in C if (p[0] + off[0], p[1] + off[1]) in C and all((p[0] + m[0], p[1] + m[1]) not in C for m in mids)}
    for d in dirs:
        seen = set()
        for p in T:
            if p in seen or (p[0] - d[0], p[1] - d[1]) in T:
                continue  # already used, or not the start of a run
            run = [p]
            q = (p[0] + d[0], p[1] + d[1])
            while q in T:
                run.append(q)
                q = (q[0] + d[0], q[1] + d[1])
            seen.update(run)
            if len(run) >= MIN:
                a, b = run[0], run[-1]
                segs.append([a[0] + half[0], a[1] + half[1], b[0] + half[0], b[1] + half[1]])


def contains(big, small):
    (x1, y1, x2, y2), (u1, v1, u2, v2) = big, small
    L = math.hypot(x2 - x1, y2 - y1)
    if L == 0:
        return False
    for (px, py) in ((u1, v1), (u2, v2)):
        t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / L ** 2
        d = abs((x2 - x1) * (y1 - py) - (x1 - px) * (y2 - y1)) / L
        if d > 1.6 or t < -0.05 or t > 1.05:
            return False
    return True


segs.sort(key=lambda s: -math.hypot(s[2] - s[0], s[3] - s[1]))
keep = []
for s in segs:
    if not any(contains(k, s) for k in keep):
        keep.append(s)
json.dump(keep, open(sys.argv[3], 'w'))
print(len(segs), '->', len(keep))
