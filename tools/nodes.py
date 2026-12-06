# -*- coding: utf-8 -*-
"""Resolve the final node list (systems, capitals, special objects) from raw detections + the curated table."""
import json, os, re
from systems_table import S, SPLIT, DROP, CAPITALS, SPECIAL

HERE = os.path.dirname(os.path.abspath(__file__))
TYPE_BY_COLOR = {'B200FF': 'populated', '54FF65': 'empty', 'FFFFFF': 'known', 'FF6A00': 'dead'}


def slug(name):
    s = name.lower().replace("'", '').replace('.', '').strip()
    return re.sub(r'[^a-z0-9]+', '-', s).strip('-')


def load_nodes():
    raw = json.load(open(os.path.join(HERE, 'extracted', 'systems_raw.json'), encoding='utf-8'))
    nodes = []
    missing = []
    for r in raw:
        rid = r['id']
        if rid in DROP:
            continue
        typ = TYPE_BY_COLOR.get(r['c'])
        if rid in SPLIT:
            for xy, meta in SPLIT[rid]:
                nodes.append(dict(meta, x=xy[0], y=xy[1], type=typ, mult=1, kind='system'))
            continue
        if rid not in S:
            missing.append(rid)
            continue
        nodes.append(dict(S[rid], x=r['x'], y=r['y'], type=typ, mult=r['n'], kind='system'))
    for c in CAPITALS:
        nodes.append(dict(c, x=c['xy'][0], y=c['xy'][1], type='capital', mult=1, kind='capital'))
    for s in SPECIAL:
        nodes.append(dict(s, x=s['xy'][0], y=s['xy'][1], type=s['kind'], mult=1, kind='special'))
    for n in nodes:
        n.pop('xy', None)
        n.setdefault('id', slug(n['name']))
        n.setdefault('label', 'a')
        n.setdefault('ru', None)
        n.setdefault('wiki', None)
        n.setdefault('desc', None)
    ids = [n['id'] for n in nodes]
    dup = {i for i in ids if ids.count(i) > 1}
    assert not dup, dup
    if missing:
        raise SystemExit('raw ids without metadata: %s' % missing)
    return nodes


if __name__ == '__main__':
    ns = load_nodes()
    from collections import Counter
    print(len(ns), Counter(n['faction'] for n in ns), Counter(n['type'] for n in ns))
