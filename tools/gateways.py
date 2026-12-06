# -*- coding: utf-8 -*-
"""Detect gateway lanes (dotted lines between systems) on Baymap.png.
usage: python gateways.py <path to map.raw (1200x1200 BGR)>
"""
import sys, os, json, math
from nodes import load_nodes, HERE

W = H = 1200
raw = open(sys.argv[1], 'rb').read()
COLORS = {'working': ['4800FF'], 'closed': ['FF142E', 'FF0000'], 'unstable': ['FFA502', 'FF6E0A', 'A85C00', 'A95F0C']}


def has(x, y, cols):
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            xx, yy = x + dx, y + dy
            if 0 <= xx < W and 0 <= yy < H:
                i = (yy * W + xx) * 3
                if raw[i:i + 3] in cols:
                    return True
    return False


def coverage(a, b, cols, margin=7):
    x1, y1, x2, y2 = a['x'], a['y'], b['x'], b['y']
    L = math.hypot(x2 - x1, y2 - y1)
    if L < 2 * margin + 6:
        return 0, 0
    n = int(L)
    hit = tot = 0
    for k in range(n + 1):
        t = k / n
        if t * L < margin or (1 - t) * L < margin:
            continue
        tot += 1
        if has(round(x1 + (x2 - x1) * t), round(y1 + (y2 - y1) * t), cols):
            hit += 1
    return hit / max(tot, 1), L


def point_seg_dist(p, a, b):
    ax, ay, bx, by, px, py = a['x'], a['y'], b['x'], b['y'], p['x'], p['y']
    dx, dy = bx - ax, by - ay
    L2 = dx * dx + dy * dy
    t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L2))
    return math.hypot(ax + t * dx - px, ay + t * dy - py), t


nodes = [n for n in load_nodes() if n['kind'] != 'special' or n['id'] in ('dionaea',)]
found = []
for kind, cl in COLORS.items():
    cols = set(bytes.fromhex(c)[::-1] for c in cl)
    for i in range(len(nodes)):
        for j in range(i + 1, len(nodes)):
            a, b = nodes[i], nodes[j]
            if math.hypot(a['x'] - b['x'], a['y'] - b['y']) > 700:
                continue
            cov, L = coverage(a, b, cols)
            if cov >= float(os.environ.get('GW_MIN', '0.72')):
                found.append(dict(a=a['id'], b=b['id'], kind=kind, cov=round(cov, 2), len=round(L)))

# drop A-C when some node B lies on segment A-C and both A-B and B-C exist
byid = {n['id']: n for n in nodes}
keyset = {(f['a'], f['b']) for f in found} | {(f['b'], f['a']) for f in found}
keep = []
for f in found:
    a, c = byid[f['a']], byid[f['b']]
    redundant = False
    for n in nodes:
        if n['id'] in (a['id'], c['id']):
            continue
        d, t = point_seg_dist(n, a, c)
        if d < 4 and 0.02 < t < 0.98 and (a['id'], n['id']) in keyset and (n['id'], c['id']) in keyset:
            redundant = True
            break
    if not redundant:
        keep.append(f)
keep.sort(key=lambda f: (f['kind'], f['a']))
for f in keep:
    print(f)
print(len(found), '->', len(keep))
json.dump(keep, open(os.path.join(HERE, 'extracted', 'gateways.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

