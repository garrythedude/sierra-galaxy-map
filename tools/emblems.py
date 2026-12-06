# -*- coding: utf-8 -*-
"""Vectorize faction emblems (SCG laurel, GCC sign) from Baymap.png pixels.
Pixels are classed as emblem / background / unknown (grid, lines, labels drawn over the
emblem); unknown pixels take the class of the nearest known pixel, then every emblem
component is traced together with its holes and written as an SVG path (evenodd).
usage: python emblems.py <map.raw>   -> extracted/emblems.json
"""
import sys, os, json
from collections import deque
from vectorize_lib import trace, simplify_closed

HERE = os.path.dirname(os.path.abspath(__file__))
W = H = 1200
raw = open(sys.argv[1], 'rb').read()
GRID = {(0x30, 0x10, 0x00), (0x00, 0x56, 0x08), (0x60, 0x31, 0x00)}


def rgb(x, y):
    i = (y * W + x) * 3
    b, g, r = raw[i:i + 3]
    return r, g, b


def unknown(c):
    return max(c) >= 0xB0 or c in GRID


def classify(box, is_emblem):
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    cls = [[None] * w for _ in range(h)]
    q = deque()
    for y in range(h):
        for x in range(w):
            c = rgb(x0 + x, y0 + y)
            on_grid = (x0 + x) % 10 == 0 or (y0 + y) % 10 == 0  # grid lines are blended into the emblem
            if not unknown(c) and not on_grid:
                cls[y][x] = bool(is_emblem(c))
                q.append((x, y))
    while q:  # multi-source BFS: unknown pixels inherit the nearest known class
        x, y = q.popleft()
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            u, v = x + dx, y + dy
            if 0 <= u < w and 0 <= v < h and cls[v][u] is None:
                cls[v][u] = cls[y][x]
                q.append((u, v))
    return cls


def components(cls, val, w, h):
    seen = [[False] * w for _ in range(h)]
    out = []
    for y in range(h):
        for x in range(w):
            if cls[y][x] == val and not seen[y][x]:
                comp, edge = [], False
                seen[y][x] = True
                q = deque([(x, y)])
                while q:
                    a, b = q.popleft()
                    comp.append((a, b))
                    if a in (0, w - 1) or b in (0, h - 1):
                        edge = True
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        u, v = a + dx, b + dy
                        if 0 <= u < w and 0 <= v < h and not seen[v][u] and cls[v][u] == val:
                            seen[v][u] = True
                            q.append((u, v))
                out.append((comp, edge))
    return out


def chaikin(pts, n):
    for _ in range(n):
        out = []
        for i in range(len(pts)):
            (ax, ay), (bx, by) = pts[i], pts[(i + 1) % len(pts)]
            out += [(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by), (0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by)]
        pts = out
    return pts


def ring(pix, w, h, x0, y0, eps, smooth):
    idx = set(y * w + x for x, y in pix)
    pts = trace(idx, w, h)
    if len(pts) < 3:
        return None
    pts = simplify_closed(pts, eps)
    if len(pts) < 3:
        return None
    pts = chaikin(pts, smooth)
    return 'M' + 'L'.join('%.1f %.1f' % (x0 + x + 0.5, y0 + y + 0.5) for x, y in pts) + 'Z'


def majority(cls, w, h, r):
    """box majority filter: removes speckles and ragged edges left by labels and lines"""
    out = [[False] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            n = t = 0
            for v in range(max(0, y - r), min(h, y + r + 1)):
                row = cls[v]
                for u in range(max(0, x - r), min(w, x + r + 1)):
                    n += 1
                    t += row[u]
            out[y][x] = t * 2 > n
    return out


def emblem(box, is_emblem, min_area, eps=1.0, smooth=0, holes=True, clean=0, passes=1):
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    cls = classify(box, is_emblem)
    for _ in range(passes if clean else 0):
        cls = majority(cls, w, h, clean)
    d = []
    for comp, _ in components(cls, True, w, h):
        if len(comp) >= min_area:
            r = ring(comp, w, h, x0, y0, eps, smooth)
            if r:
                d.append(r)
    if holes:
        for comp, edge in components(cls, False, w, h):
            if not edge and len(comp) >= min_area:
                r = ring(comp, w, h, x0, y0, eps, smooth)
                if r:
                    d.append(r)
    return ''.join(d)


def grey(c):
    r, g, b = c
    return abs(r - g) <= 9 and abs(g - b) <= 10 and r >= 0x2A


def gcc_red(c):
    r, g, b = c
    return r >= 0x30 and g <= 0x20 and b <= 0x20 and r > 3 * g


out = {
    'scg-laurel': dict(d=emblem((505, 515, 696, 692), grey, 30, eps=1.0, smooth=2, holes=False, clean=1, passes=2), fill='#bdbdbd', opacity=0.4),
    'gcc-sign': dict(d=emblem((698, 533, 878, 715), gcc_red, 40, eps=1.6, smooth=0, holes=True, clean=2, passes=2), fill='#d0001f', opacity=0.42),
}
for k, v in out.items():
    print(k, v['d'].count('M'), 'rings,', len(v['d']), 'chars')
json.dump(out, open(os.path.join(HERE, 'extracted', 'emblems.json'), 'w'), indent=0)
