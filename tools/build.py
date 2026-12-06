# -*- coding: utf-8 -*-
"""Assemble site/data/map-data.js from extracted geometry + curated metadata.
usage: python build.py
"""
import json, os
from nodes import load_nodes, HERE
from systems_table import WIKI_FACTION

ROOT = os.path.dirname(HERE)
EX = os.path.join(HERE, 'extracted')

FACTIONS = [
    dict(id='scg', name='ЦПСС', full='Центральное Правительство Солнечной Системы', color='#2f9bff', capital='sol',
         desc='Федеративная республика человеческих государств во многих звёздных системах. Крупнейшая сила человеческого космоса.'),
    dict(id='gcc', name='ГКК', full='Гильгамешская Колониальная Конфедерация', color='#ff2d4f', capital='gilgamesh',
         desc='Второе по силе человеческое государство и главный соперник ЦПСС. Столица — город Амарант на Терре.'),
    dict(id='pu', name='ИПС', full='Позитронный Союз', color='#34ff7a', capital='kernel',
         desc='Государство позитронных разумов со столицей в системе Кернел.'),
    dict(id='skrell', name='Скреллы', full='Скреллианская Империя', color='#ffef5e', capital='qerrbalak',
         desc='Древняя раса гуманоидных амфибий с влажного Кверрбалака и их обширная империя.'),
    dict(id='tajara', name='Таяра', full='Конфедеративное Содружество Адомая', color='#9b74ff', capital='zamsiin-ir',
         desc='Кошачья раса с холодного Адомая, быстро осваивающая космос после веков рабства и гражданской войны.'),
    dict(id='unathi', name='Унати', full='Унати', color='#c6ff3d', capital='moghes',
         desc='Рептилоиды с сурового Могеса. Общество построено на кланах, традициях и вере.'),
    dict(id='rezomi', name='Резоми', full='Священная Империя Сирисай', color='#c3c3c3', capital='aneech',
         desc='Раптороподобные гуманоиды с тундрового Сирисая. Империя закрыта, её точное расположение неизвестно.'),
    dict(id='dionaea', name='Дионеи', full='Дионеи', color='#7fae6a', capital='dionaea',
         desc='Медленные существа-гештальты, странствующие между звёзд.'),
    dict(id='vox', name='Воксы', full='Воксы', color='#ff7a1a', capital=None,
         desc='Кочевые биоинженерные создания на Ковчегах величиной с луну.'),
    dict(id='alliance', name='Альянс Фронтира', full='Альянс Фронтира', color='#1fa356', capital='copernicus',
         desc='Слабо организованный союз колоний фронтира, противостоящий и ЦПСС, и ГКК.'),
    dict(id='ascent', name='Восхождение', full='Восхождение', color='#b3262e', capital=None,
         desc='Древняя изоляционистская держава кхармаани и серпентидов-монархов на краю территорий скреллов.'),
    dict(id='independent', name='Независимые', full='Независимые системы', color='#ffffff', capital=None,
         desc='Системы вне власти крупных фракций.'),
]
for f in FACTIONS:
    f['wiki'] = WIKI_FACTION.get(f['id'])

# gateway list = detection (coverage >= 0.72) with manual review applied
DROP_GW = {('luytens-star', 'sirius'), ('valy', 'providence'), ('d-pavonis', 'phiros'), ('phiros', 'sirius')}
ADD_GW = [dict(a='moghes', b='sirius', kind='working'), dict(a='d-pavonis', b='sirius', kind='closed')]
STUBS = [  # lanes that end in open space; the original map has two from Alkidr, drawn here as one
    dict(a='alkidr', to=[2, 512], kind='unstable', note='?'),
]


def main():
    nodes = load_nodes()
    ids = {n['id'] for n in nodes}
    gws = []
    for g in json.load(open(os.path.join(EX, 'gateways.json'), encoding='utf-8')):
        if g['cov'] < 0.72 or (g['a'], g['b']) in DROP_GW or (g['b'], g['a']) in DROP_GW:
            continue
        gws.append(dict(a=g['a'], b=g['b'], kind=g['kind']))
    gws += ADD_GW
    for g in gws:
        assert g['a'] in ids and g['b'] in ids, g
    terr = json.load(open(os.path.join(EX, 'territories.json'), encoding='utf-8'))
    # The two small Lordanian enclaves are cut apart by same-coloured labels during pixel tracing;
    # the wiki's own imagemap (page «Галактическая карта») has exact polygons for them.
    imagemap = {
        'scg-lordania': [248, 317, 299, 370, 331, 371, 331, 326, 292, 288, 292, 266, 265, 265, 247, 282],
        # the imagemap's west edge (x 291-292) runs on top of the SCG enclave; Baymap.png draws it ~4 px
        # further east, parallel to the SCG border, so the two double lines sit side by side
        'gcc-lordania': [403, 322, 402, 300, 370, 267, 297, 266, 297, 288, 334, 325, 334, 371, 354, 373],
    }
    for t in terr:
        if t['id'] in imagemap:
            v = imagemap[t['id']]
            t['points'] = [[v[i], v[i + 1]] for i in range(0, len(v), 2)]
    # Victor's Star (773, 447) belongs to the SCG but the traced corner cuts it off: square the corner
    # off to the east of it, still short of independent Klaudof (789, 447).
    for t in terr:
        if t['id'] == 'scg-main':
            p = t['points']
            i = p.index([764, 442])
            assert p[i + 1:i + 3] == [[779, 454], [779, 466]]
            p[i:i + 3] = [[778, 442], [782, 446], [782, 468]]
    # SCG/GCC frontier from Victor's Star down to Galilei: the trace is jagged and the GCC side swallowed
    # PROVIDENCE's label underline. Redraw it straight, like Baymap.png: both lines run parallel to the
    # Victor's Star - Partheno lane (slope dx/dy = -23/104) on its GCC side, so the lane stays inside the SCG
    # while Kvasvezda keeps inside the GCC; then 45 degrees down to the vertical stretch at x~700.
    lane = lambda off, y: round(773 + off - 23 / 104 * (y - 447), 1)
    for t in terr:
        p = t['points']
        if t['id'] == 'scg-main':
            i, j = p.index([782, 468]), p.index([725, 668])
            p[i:j + 2] = [[782, 462], [770, 474], [lane(3, 545), 545], [lane(3, 545), 553], [700, 553 + lane(3, 545) - 700],
                          [700, 641.5], [727, 668.5], [727, 684]]
        elif t['id'] == 'gcc-main':
            assert p[0] == [786, 471] and p[-1] == [764, 491]
            p[0] = [778, 471]
            i = p.index([702, 638])
            p[i:] = [[703.5, 640.5], [703.5, 611], [758, 556.5], [758, 544], [lane(6.5, 476), 476]]
    # The Ascent's "Forbidden area" (dotted outline at the top edge, traced by hand)
    terr.append(dict(id='ascent', faction='ascent', name='Восхождение — запретная зона', wiki='Восхождение', dashed=True,
                     points=[[489, 0], [481.5, 7.5], [481.5, 29.5], [492.5, 40.5], [492.5, 55.5], [505, 55.5], [515, 65.5], [524, 65.5],
                             [542, 83.5], [559, 83.5], [568, 74.5], [578, 74.5], [583.5, 69], [583.5, 45], [606, 22.5], [606, 0]]))
    out_nodes = []
    for n in nodes:
        o = {k: n[k] for k in ('id', 'name', 'ru', 'faction', 'type', 'mult', 'kind', 'label', 'wiki', 'desc') if n.get(k) is not None}
        o['x'] = round(n['x'], 1)
        o['y'] = round(n['y'], 1)
        if n.get('aff'):
            o['aff'] = n['aff']
        if n.get('nolabel'):
            o['nolabel'] = True
        out_nodes.append(o)
    data = dict(
        version=1,
        size=[1200, 1200],
        wikiBase='https://sierra.celadon.pro/index.php/',
        source='Baymap.png (Wiki Sierra, «Галактическая карта»)',
        factions=FACTIONS,
        territories=terr,
        nodes=out_nodes,
        gateways=gws,
        stubs=STUBS,
        emblems=json.load(open(os.path.join(EX, 'emblems.json'), encoding='utf-8')),
    )
    os.makedirs(os.path.join(ROOT, 'data'), exist_ok=True)
    js = '/* generated by tools/build.py — do not edit by hand */\nwindow.MAP_DATA = ' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + ';\n'
    open(os.path.join(ROOT, 'data', 'map-data.js'), 'w', encoding='utf-8').write(js)
    print('nodes', len(out_nodes), 'gateways', len(gws), 'territories', len(terr), 'bytes', len(js.encode('utf-8')))


if __name__ == '__main__':
    main()
