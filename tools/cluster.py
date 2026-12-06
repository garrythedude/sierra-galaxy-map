import csv, sys, json
s = sys.argv[1]
pts = []
with open(s + '/crosses.csv', encoding='utf-8-sig') as f:
    for row in csv.reader(f):
        pts.append({'x': int(row[0]), 'y': int(row[1]), 'c': row[2], 'g': -1})
gid = 0
for p in pts:
    if p['g'] >= 0: continue
    p['g'] = gid; stack = [p]
    while stack:
        q = stack.pop()
        for o in pts:
            if o['g'] < 0 and o['c'] == q['c'] and abs(o['x']-q['x']) <= 6 and abs(o['y']-q['y']) <= 6:
                o['g'] = gid; stack.append(o)
    gid += 1
groups = {}
for p in pts: groups.setdefault(p['g'], []).append(p)
sysl = []
for g, m in groups.items():
    sysl.append({'x': round(sum(p['x'] for p in m)/len(m), 1), 'y': round(sum(p['y'] for p in m)/len(m), 1), 'c': m[0]['c'], 'n': len(m)})
sysl.sort(key=lambda d: (d['y'], d['x']))
for i, d in enumerate(sysl): d['id'] = i
json.dump(sysl, open(s + '/systems_raw.json', 'w'), indent=0)
from collections import Counter
print(len(sysl), Counter(d['n'] for d in sysl), Counter(d['c'] for d in sysl))

