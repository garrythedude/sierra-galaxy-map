# -*- coding: utf-8 -*-
"""Vectorize faction territories from Baymap.png pixels.
usage: python territories.py <map.raw (1200x1200 BGR)>
Writes extracted/territories.json.
"""
import sys, os, json
from collections import deque
from vectorize_lib import trace, simplify_closed

HERE = os.path.dirname(os.path.abspath(__file__))
W = H = 1200
raw = open(sys.argv[1], 'rb').read()


def color_mask(cols):
    want = set(bytes.fromhex(c)[::-1] for c in cols)
    return bytearray(1 if raw[i * 3:i * 3 + 3] in want else 0 for i in range(W * H))


def _dilate_1d(line, r):
    n = len(line)
    pre = [0] * (n + 1)
    for k in range(n):
        pre[k + 1] = pre[k] + line[k]
    return [1 if pre[min(n, k + r + 1)] - pre[max(0, k - r)] else 0 for k in range(n)]


def dilate(m, r):
    """square (2r+1) dilation, separable via prefix sums"""
    if r <= 0:
        return bytearray(m)
    tmp = bytearray(W * H)
    for y in range(H):
        tmp[y * W:(y + 1) * W] = bytes(_dilate_1d(m[y * W:(y + 1) * W], r))
    out = bytearray(W * H)
    for x in range(W):
        col = _dilate_1d(tmp[x::W], r)
        out[x::W] = bytes(col)
    return out


def erode(m, r):
    inv = bytearray(1 - v for v in m)
    return bytearray(1 - v for v in dilate(inv, r))


def flood(barrier, seeds):
    seen = bytearray(W * H)
    q = deque()
    for s in seeds:
        if not barrier[s] and not seen[s]:
            seen[s] = 1
            q.append(s)
    while q:
        i = q.popleft()
        x, y = i % W, i // W
        for j, ok in ((i - 1, x > 0), (i + 1, x < W - 1), (i - W, y > 0), (i + W, y < H - 1)):
            if ok and not barrier[j] and not seen[j]:
                seen[j] = 1
                q.append(j)
    return seen


def inner_components(barrier, min_area):
    """Connected non-barrier components that do not touch the image edge."""
    lab = bytearray(W * H)
    comps = []
    for start in range(W * H):
        if barrier[start] or lab[start]:
            continue
        lab[start] = 1
        q = deque([start])
        pix = []
        edge = False
        while q:
            i = q.popleft()
            pix.append(i)
            x, y = i % W, i // W
            if x in (0, W - 1) or y in (0, H - 1):
                edge = True
            for j, ok in ((i - 1, x > 0), (i + 1, x < W - 1), (i - W, y > 0), (i + W, y < H - 1)):
                if ok and not barrier[j] and not lab[j]:
                    lab[j] = 1
                    q.append(j)
        if not edge and len(pix) >= min_area:
            comps.append(pix)
    return comps


def to_poly(pixlists, close_r=3, eps=1.4):
    m = bytearray(W * H)
    for pl in pixlists:
        for i in pl:
            m[i] = 1
    if close_r:
        m = erode(dilate(m, close_r), close_r)
    pix = set(i for i in range(W * H) if m[i])
    return [list(p) for p in simplify_closed(trace(pix, W, H), eps)]


def bbox(pix):
    xs = [i % W for i in pix]
    ys = [i // W for i in pix]
    return min(xs), min(ys), max(xs), max(ys)


def find(comps, cx, cy):
    """smallest component whose bounding box contains the point"""
    hits = [c for c in comps if bbox(c)[0] <= cx <= bbox(c)[2] and bbox(c)[1] <= cy <= bbox(c)[3]]
    if not hits:
        raise SystemExit('no component at %d,%d' % (cx, cy))
    return min(hits, key=len)


out = []

# SCG + GCC + Lordanian GCC enclave share borders: use the union as one barrier
bar = dilate(color_mask(['0094FF', 'FF0033', '7F3300']), 2)
comps = inner_components(bar, 400)
print('scg/gcc comps', [(len(c), bbox(c)) for c in comps], flush=True)
out.append(dict(id='scg-main', faction='scg', name='Центральное Правительство Солнечной Системы', wiki='Центральное_Правительство_Солнечной_Системы',
                points=to_poly([find(comps, 600, 640)])))
out.append(dict(id='scg-lordania', faction='scg', name='Вторая Лорданианская Республика', wiki='Вторая_Лорданианская_Республика',
                points=to_poly([find(comps, 262, 300)])))
out.append(dict(id='gcc-lordania', faction='gcc', name='Конфедеративные Системы Лордании', wiki='Конфедеративные_Системы_Лордании',
                points=to_poly([find(comps, 360, 300)])))
gcc_main = find(comps, 800, 620)
gcc_rest = [c for c in comps if bbox(c)[1] >= 840 and 690 <= bbox(c)[0] <= 800]
out.append(dict(id='gcc-main', faction='gcc', name='Гильгамешская Колониальная Конфедерация', wiki='Гильгамешская_Колониальная_Конфедерация',
                points=to_poly([gcc_main] + gcc_rest, close_r=4)))

# Frontier Alliance (and the Kharybdis octagon inside it) — same dark green
bar = dilate(color_mask(['007235']), 1)
comps = inner_components(bar, 600)
print('green comps', [(len(c), bbox(c)) for c in comps], flush=True)
khar = find(comps, 213, 640)
ally = [c for c in comps if c is not khar and len(c) > 20000]
out.append(dict(id='alliance', faction='alliance', name='Альянс Фронтира', wiki='Альянс_Фронтира', points=to_poly(ally + [khar], close_r=5)))
out.append(dict(id='kharybdis-zone', faction='independent', name='Харибда', wiki=None, points=to_poly([khar], close_r=0), zone=True))

# Tajara
bar = dilate(color_mask(['8559FF']), 1)
comps = inner_components(bar, 600)
out.append(dict(id='tajara', faction='tajara', name='Таяра', wiki='Таяра', points=to_poly([find(comps, 930, 480)])))

# Skrell / Rezomi: open frontier lines closed by the image edge
bar = dilate(color_mask(['FFFF5E', 'C3C3C3']), 1)
sk = flood(bar, [150 * W + 1000])
out.append(dict(id='skrell', faction='skrell', name='Скреллианская Империя', wiki='Скреллы',
                points=to_poly([[i for i in range(W * H) if sk[i]]], close_r=2, eps=1.6)))
rz = flood(bar, [420 * W + 1185])
out.append(dict(id='rezomi', faction='rezomi', name='Священная Империя Сирисай', wiki='Резоми',
                points=to_poly([[i for i in range(W * H) if rz[i]]], close_r=2, eps=1.6)))

for t in out:
    print(t['id'], len(t['points']))
json.dump(out, open(os.path.join(HERE, 'extracted', 'territories.json'), 'w', encoding='utf-8'), ensure_ascii=False)
