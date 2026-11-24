import json, re, collections, os
def L(x): return x if isinstance(x, list) else list(x.values())[0]
inv = L(json.load(open('inv_now.json', encoding='utf-8')))
prod = L(json.load(open('prod_now.json', encoding='utf-8')))
strip = lambda c: re.sub(r'[\s.\-_]', '', str(c or '')).upper()
# 마스터 컬러: 차종+품명 단위 → {정규화컬러: 마스터표기}
by_part = collections.defaultdict(dict)
by_car = collections.defaultdict(dict)
for p in prod:
    c = str(p.get('color') or '').strip()
    if not c: continue
    by_part[(p.get('carModel'), p.get('partName'))].setdefault(strip(c), c)
    by_car[p.get('carModel')].setdefault(strip(c), c)
changes = []
unresolved = []
for x in inv:
    c = str(x.get('color') or '').strip()
    if not c: continue
    key = (x.get('carModel'), x.get('partName'))
    exact = set(by_part.get(key, {}).values())
    if c in exact: continue            # 이미 마스터 표기
    tgt = by_part.get(key, {}).get(strip(c))
    if not tgt:
        # 품명이 마스터에 없거나 컬러 자체가 다른 경우는 건드리지 않는다
        continue
    if tgt != c:
        changes.append((x, tgt))
print('변경 대상', len(changes))
cnt = collections.Counter((x.get('carModel'), x.get('color'), t) for x, t in changes)
for k, v in cnt.items(): print(k, v)
for x, t in changes:
    open('orig/%s.json' % x['id'], 'w', encoding='utf-8').write(json.dumps(x, ensure_ascii=False))
    y = dict(x); y['color'] = t
    open('new/%s.json' % x['id'], 'w', encoding='utf-8').write(json.dumps(y, ensure_ascii=False))
open('inv_before_all.json', 'w', encoding='utf-8').write(json.dumps(inv, ensure_ascii=False))
