# -*- coding: utf-8 -*-
"""Territories from double-line border SEGMENTS (see segments.py) instead of raw colour pixels,
so labels of the same colour that touch a border no longer bend it.
usage: python territories2.py <segments dir>
Replaces the matching entries of extracted/territories.json (run territories.py first).
"""
import sys, os, json, math
from collections import deque
from vectorize_lib import trace, simplify_closed

HERE = os.path.dirname(os.path.abspath(__file__))
W = H = 1200
# group -> extra barrier segments, read off the pixels by hand, where labels cover the
# shared SCG/GCC border (Victor's Star, Valy, Kvasvezda, Providence, Lacaille, Galilei)
MANUAL = {'humans': [
    [698, 612, 698, 641], [698, 641, 712, 655],                                   # Lacaille corner
    [727, 670, 728, 684], [728, 684, 722, 697], [722, 697, 722, 698],             # Galilei, SCG side
    [732, 671, 732, 682], [732, 682, 740, 682], [740, 682, 746, 688], [746, 688, 740, 699],  # Galilei, GCC side
    [758, 549, 750, 557], [750, 557, 739, 558], [739, 558, 736, 561],             # Providence, SCG side
    [776, 556, 743, 556], [743, 556, 741, 562], [741, 562, 736, 567],             # Providence, GCC side
    [762, 545, 762, 551], [762, 551, 757, 556],
    [700, 440, 772, 440], [772, 440, 781, 449], [781, 449, 781, 467],             # Victor's Star -> Partheno (SCG)
    [781, 467, 759, 489], [759, 489, 759, 549],
    [784, 468, 802, 468], [802, 468, 812, 479], [812, 479, 812, 501],             # Valy corridor (GCC)
    [812, 501, 802, 511], [802, 511, 802, 540], [802, 540, 820, 558],
    [784, 468, 762, 490], [762, 490, 762, 551],
]}


def load(sd, *names):
    out = []
    for n in names:
        out += json.load(open(os.path.join(sd, 'seg_%s.json' % n)))
    return [s for s in out if math.hypot(s[2] - s[0], s[3] - s[1]) >= 9]


def bridges(segs, maxd=24):
    """join each segment end to the nearest end of another segment (closes corners and gaps under labels)"""
    ends = [((s[0], s[1]), k) for k, s in enumerate(segs)] + [((s[2], s[3]), k) for k, s in enumerate(segs)]
    out = []
    for p, k in ends:
        best = None
        for q, j in ends:
            if j == k:
                continue
            d = math.hypot(p[0] - q[0], p[1] - q[1])
            if d <= maxd and (best is None or d < best[0]):
                best = (d, q)
        if best and best[0] > 0:
            out.append([p[0], p[1], best[1][0], best[1][1]])
    return out


def raster(segs, r=1, extra=()):
    m = bytearray(W * H)
    for x1, y1, x2, y2 in list(segs) + list(extra):
        n = int(max(abs(x2 - x1), abs(y2 - y1))) + 1
        for k in range(n + 1):
            x = round(x1 + (x2 - x1) * k / n)
            y = round(y1 + (y2 - y1) * k / n)
            for dy in range(-r, r + 1):
                for dx in range(-r, r + 1):
                    if 0 <= x + dx < W and 0 <= y + dy < H:
                        m[(y + dy) * W + x + dx] = 1
    return m


def barrier(sd, group, names):
    segs = load(sd, *names)
    return raster(segs, extra=bridges(segs) + MANUAL.get(group, []))


def region(bar, seed):
    s = seed[1] * W + seed[0]
    assert not bar[s], 'seed on barrier %s' % (seed,)
    seen = bytearray(W * H)
    seen[s] = 1
    q = deque([s])
    pix = []
    edge = False
    while q:
        i = q.popleft()
        pix.append(i)
        x, y = i % W, i // W
        if x in (0, W - 1) or y in (0, H - 1):
            edge = True
        for j, ok in ((i - 1, x > 0), (i + 1, x < W - 1), (i - W, y > 0), (i + W, y < H - 1)):
            if ok and not bar[j] and not seen[j]:
                seen[j] = 1
                q.append(j)
    return pix, edge


GROUPS = {
    'humans': ['0094FF', 'FF0033', '7F3300', 'shared', 'lord'],
    'green': ['007235'],
    'tajara': ['8559FF'],
}
REGIONS = [
    ('scg-main', 'humans', (600, 640), 'scg', 'Центральное Правительство Солнечной Системы', 'Центральное_Правительство_Солнечной_Системы', {}),
    ('gcc-main', 'humans', (800, 640), 'gcc', 'Гильгамешская Колониальная Конфедерация', 'Гильгамешская_Колониальная_Конфедерация', {}),
    ('alliance', 'green', (120, 600), 'alliance', 'Альянс Фронтира', 'Альянс_Фронтира', {}),
    ('kharybdis-zone', 'green', (213, 630), 'independent', 'Харибда', None, {'zone': True}),
    ('tajara', 'tajara', (900, 485), 'tajara', 'Таяра', 'Таяра', {}),
]

if __name__ == '__main__':
    sd = sys.argv[1]
    old = {t['id']: t for t in json.load(open(os.path.join(HERE, 'extracted', 'territories.json'), encoding='utf-8'))}
    bars = {}
    for tid, group, seed, fac, name, wiki, extra in REGIONS:
        if group not in bars:
            bars[group] = barrier(sd, group, GROUPS[group])
        pix, edge = region(bars[group], seed)
        xs = [i % W for i in pix]
        ys = [i // W for i in pix]
        print('%-14s area %6d bbox %s%s' % (tid, len(pix), (min(xs), min(ys), max(xs), max(ys)), '  LEAKS' if edge else ''), flush=True)
        if edge:
            raise SystemExit('%s leaks to the map edge — border has a gap' % tid)
        pts = [list(p) for p in simplify_closed(trace(set(pix), W, H), 1.3)]
        old[tid] = dict(id=tid, faction=fac, name=name, wiki=wiki, points=pts, **extra)
    json.dump(list(old.values()), open(os.path.join(HERE, 'extracted', 'territories.json'), 'w', encoding='utf-8'), ensure_ascii=False)
    print('written; regions from segments:', [r[0] for r in REGIONS])
