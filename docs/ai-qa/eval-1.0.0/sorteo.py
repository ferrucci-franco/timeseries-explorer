"""The draw of the 1.0.0 evaluation: 20 of the saved scenarios, by area.

    python3 sorteo.py            -> sorteo.json, and the list on screen

Method, written before the draw and kept with it:
- Pool: the 191 scenarios of docs/ai-qa/runs/2026-12-gemini, with the area each
  was given in verdicts.json. A request run more than once (the same turns,
  as when a fix was checked again) is one entry: its first run's id.
- Seed: SEED below. Every choice orders candidates by sha256("<SEED>:<name>")
  as a hex number, ascending, and takes the first ones: the same result in any
  language or version, and anyone can check it by hand.
- 20 over 8 areas: the 4 areas first in that order for their own names get 3
  draws, the other 4 get 2. An area with fewer entries than its share gives
  all it has, and the rest goes, one by one, to the next area in that order.
- Each area is then filled to 5 with new requests written by another person.
"""
import hashlib, json, os

SEED = '20261222'
AREAS = ['archivos y formatos', 'gráficos y paneles', 'análisis', 'herramientas de datos', 'Python',
         'archivos grandes y cancelar', 'exportar y guardar', 'pedidos ambiguos o difíciles']
HERE = os.path.dirname(os.path.abspath(__file__))
RUNS = os.path.join(HERE, '..', 'runs', '2026-12-gemini')

rank = lambda name: int(hashlib.sha256(f'{SEED}:{name}'.encode('utf-8')).hexdigest(), 16)

def pool():
    verdicts = {x['id']: x for x in json.load(open(os.path.join(RUNS, 'verdicts.json'), encoding='utf-8'))}
    counts = json.load(open(os.path.join(RUNS, 'counts.json'), encoding='utf-8'))
    lots = {}
    for i in range(1, 18):
        for sc in json.load(open(os.path.join(RUNS, 'lots', f'b{i}.json'), encoding='utf-8')):
            lots[sc['id']] = sc
    seen, entries = set(), []
    for sid in sorted(counts, key=lambda k: counts[k]['started_utc']):
        sc = lots[sid]
        key = json.dumps([sc.get('files'), sc.get('turns')], ensure_ascii=False)
        if key in seen:
            continue
        seen.add(key)
        entries.append({'id': sid, 'area': verdicts[sid]['area'], 'files': sc.get('files', []),
                        'lazy': bool(sc.get('lazy')), 'answers': sc.get('answers', []),
                        'turns': sc.get('turns', []), 'lot': counts[sid]['lot']})
    return entries

def draw():
    entries = pool()
    by_area = {a: sorted((e for e in entries if e['area'] == a), key=lambda e: rank(e['id'])) for a in AREAS}
    order = sorted(AREAS, key=rank)
    share = {a: (3 if a in order[:4] else 2) for a in AREAS}
    spare = 0
    for a in order:
        if len(by_area[a]) < share[a]:
            spare += share[a] - len(by_area[a]); share[a] = len(by_area[a])
    for a in order:
        while spare and len(by_area[a]) > share[a]:
            share[a] += 1; spare -= 1
    picked = {a: by_area[a][:share[a]] for a in AREAS}
    return {'seed': SEED, 'pool_size': len(entries), 'area_order': order,
            'pool_by_area': {a: len(by_area[a]) for a in AREAS}, 'share': share, 'picked': picked}

if __name__ == '__main__':
    out = draw()
    json.dump(out, open(os.path.join(HERE, 'sorteo.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('pool', out['pool_size'], out['pool_by_area'])
    print('order', out['area_order'])
    for a in AREAS:
        print(f'\n## {a} ({out["share"][a]})')
        for e in out['picked'][a]:
            print(' ', e['id'], e['files'], 'lazy' if e['lazy'] else '', '|', ' / '.join(e['turns']))
