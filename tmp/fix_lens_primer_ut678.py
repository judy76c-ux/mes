# -*- coding: utf-8 -*-
"""
T1XX LENS 도장-A 하도 사용등록 정정 (2026-07-08 ~ 2026-09-30, 16건)
  SHIELDING BLACK(로얄페인트) → UT678(A)-BLACK(PC)

배합실 잔량 = 창고→배합실 출고 + 사용등록 꺼낸 캔 − 사용량 ± 실사조정 (_calcMixingRoomResiduals)
현재 두 도료의 배합실 잔량은 이미 실사조정으로 실물과 맞춰져 있으므로,
사용등록만 바꾸지 않고 같은 양의 실사조정(paint_residual_adjust)을 LOT별로 함께 추가해
두 도료의 LOT별 현재 잔량이 1g도 변하지 않게 한다. (적용 전 자동 검증)

  - 창고에서 SHIELDING을 직접 꺼낸 기록(warehouseCans>0, 7/08·7/11 각 1캔)은
    창고 출고 원장과 연결돼 있으므로 SHIELDING 행을 '꺼낸 캔만, 사용량 0'으로 남긴다.
  - 도료 창고 원장(paint_inventory)은 건드리지 않는다.

사용법 (F:\\AI\\생산일보 에서):
  python tmp/fix_lens_primer_ut678.py              # 미리보기(서버 쓰기 없음)
  python tmp/fix_lens_primer_ut678.py --apply      # 백업 파일 저장 후 서버 반영
  python tmp/fix_lens_primer_ut678.py --rollback tmp/fix_lens_primer_backup_YYYYMMDD_HHMMSS.json
"""
import json, sys, time, random, datetime, urllib.request

API = 'http://192.168.10.2:3000'
STORE_MIX = 'prod_conditions'
S_ID = 'mnjwcl0307cnszju'   # SHIELDING BLACK (15kg)
U_ID = 'mpnau5sb5fhkk9lh'   # UT678(A)-BLACK(PC) (4kg)
TARGET_IDS = [
    'mrbr75avttw7fe4q', 'mrj3hyj4vkfy2oke', 'mrogh728eawduf0i', 'mryo7cbanyccbbqd',
    'mryo7qlw2d8fqcm7', 'ms4hwyj0jxbxp9u4', 'msie3cg61bghd0d6', 'msie3j127wpvsoip',
    'mss9oliuuqbjp8xb', 'mswyrjzb0ykt6lhj', 'mt6o4pt0q7xn91ph', 'mtgtn0vypmhuxikm',
    'mtqo1h6u23affax5', 'mu23sevuealpe8id', 'mu84gn7eak810ur4', 'mupcwzr1e16mqvvr',
]
# UT678 LOT 배정: 260129(7/13 배합실 7캔=28kg, 7/29 실사 −28kg)를 먼저 채우고 나머지는 260416
U_LOT_FIRST, U_LOT_FIRST_CAP_G, U_LOT_REST = '260129', 28000, '260416'
FIX_TAG = 'fix-2026-11-03-lens-primer-ut678'
ADJ_DATE = '2026-11-03'
ADJ_NOTE = '정정: T1XX LENS 하도 사용등록 SHIELDING BLACK→UT678(A)-BLACK(PC) 교체(7/08~9/30 16건) 상쇄'


def req(method, path, body=None, timeout=60):
    data = json.dumps(body, ensure_ascii=False).encode('utf-8') if body is not None else None
    r = urllib.request.Request(API + path, data=data, method=method,
                               headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(r, timeout=timeout) as res:
        return json.loads(res.read().decode('utf-8'))


def get_all(store):
    d = req('GET', f'/api/docs/{store}')
    if isinstance(d, dict):
        d = d.get('data') or d.get('docs') or d.get('rows') or []
    return d


def gen_id():
    n = int(time.time() * 1000)
    s = ''
    while n:
        n, r = divmod(n, 36)
        s = '0123456789abcdefghijklmnopqrstuvwxyz'[r] + s
    return s + ''.join(random.choice('0123456789abcdefghijklmnopqrstuvwxyz') for _ in range(8))


def residuals(mats, inv, docs):
    """production_mgmt_v91.js _calcMixingRoomResiduals() 와 같은 규칙 (A/S 제외)"""
    out = {}
    def add(mid, lot, g):
        if mid not in mats:
            return
        k = (mid, lot or '미기입')
        out[k] = out.get(k, 0) + g
    for r in inv:
        if r.get('type') != '출고' or r.get('destination') == '외주처' or r.get('paintMixId'):
            continue
        mid = r.get('materialId') or ''
        if mid in mats:
            add(mid, r.get('prodLot') or r.get('lotNo'), (float(r.get('quantity') or 0)) * float(mats[mid].get('packUnit') or 0) * 1000)
    for m in docs:
        if m.get('_docKind') != 'paint_mix':
            continue
        for u in m.get('usages') or []:
            mid = u.get('materialId') or ''
            if mid not in mats:
                continue
            pk = float(u.get('packUnitKg') or 0) or float(mats[mid].get('packUnit') or 0)
            lot = u.get('residualProdLot') or u.get('prodLot') or u.get('lotNo')
            add(mid, lot, float(u.get('warehouseCans') or 0) * pk * 1000 - float(u.get('usageG') or 0))
    for a in docs:
        if a.get('_docKind') != 'paint_residual_adjust' or a.get('isAs'):
            continue
        add(a.get('materialId') or '', a.get('lotNo'), float(a.get('adjustG') or 0))
    return out


def build(mats, docs):
    by_id = {d.get('id'): d for d in docs}
    if any(d.get('_fixTag') == FIX_TAG for d in docs):
        sys.exit('이미 정정이 적용되어 있습니다 (_fixTag 발견). 중단합니다.')
    missing = [i for i in TARGET_IDS if i not in by_id]
    if missing:
        sys.exit(f'대상 사용등록이 서버에 없습니다: {missing}')
    targets = sorted((by_id[i] for i in TARGET_IDS), key=lambda d: (d.get('date', ''), d.get('createdAt', '')))
    for t in targets:
        if not any(u.get('materialId') == S_ID for u in t.get('usages') or []):
            sys.exit(f'{t["id"]}({t.get("date")})에 SHIELDING BLACK 사용 행이 없습니다. 중단합니다.')

    um = mats[U_ID]
    now = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.') + '000Z'
    first_used = 0
    u_lot_g, s_lot_g = {}, {}
    new_mixes, log = [], []
    for t in targets:
        nm = json.loads(json.dumps(t))
        new_usages = []
        for u in nm.get('usages') or []:
            if u.get('materialId') != S_ID:
                new_usages.append(u)
                continue
            g = float(u.get('usageG') or 0)
            s_lot = u.get('residualProdLot') or u.get('prodLot') or u.get('lotNo') or '미기입'
            s_lot_g[s_lot] = s_lot_g.get(s_lot, 0) + g
            if first_used + g <= U_LOT_FIRST_CAP_G:
                ulot = U_LOT_FIRST
                first_used += g
            else:
                ulot = U_LOT_REST
            u_lot_g[ulot] = u_lot_g.get(ulot, 0) + g
            cans = float(u.get('warehouseCans') or 0)
            if cans > 0:
                # 창고에서 실제 꺼낸 SHIELDING 캔은 그대로 두고 사용량만 뺀다
                keep = dict(u)
                keep.update({'usageG': 0, 'warehouseUseG': 0, 'residualUseG': 0})
                new_usages.append(keep)
            new_usages.append({
                'materialId': U_ID,
                'paintName': um.get('name') or 'UT678(A)-BLACK(PC)',
                'supplier': um.get('supplier') or '',
                'role': u.get('role') or '',
                'paintSpec': u.get('paintSpec') or um.get('paintSpec') or 'Primer',
                'packUnit': float(um.get('packUnit') or 4),
                'residualProdLot': ulot,
                'warehouseProdLot': '',
                'prodLot': ulot,
                'lotNo': ulot,
                'warehouseCans': 0,
                'residualUseG': g,
                'warehouseUseG': 0,
                'usageG': g,
                'quantity': 0,
            })
            log.append(f'  {t.get("date")} {t["id"]}  SHIELDING {s_lot} {g/1000:.1f}kg'
                       f'{" (꺼낸 1캔 유지)" if cans > 0 else ""} → UT678 {ulot}')
        nm['usages'] = new_usages
        nm['updatedAt'] = now
        nm['_fixTag'] = FIX_TAG
        new_mixes.append(nm)

    adjs = []
    def mk_adj(mid, lot, g):
        adjs.append({'id': gen_id(), 'createdAt': now, '_docKind': 'paint_residual_adjust',
                     'kind': 'adjust', 'isAs': False, 'materialId': mid, 'lotNo': lot,
                     'adjustG': round(g, 3), 'date': ADJ_DATE, 'note': ADJ_NOTE, 'operator': '',
                     '_fixTag': FIX_TAG})
        time.sleep(0.002)
    for lot, g in sorted(u_lot_g.items()):
        mk_adj(U_ID, lot, +g)
    for lot, g in sorted(s_lot_g.items()):
        mk_adj(S_ID, lot, -g)
    return targets, new_mixes, adjs, log


def main():
    args = sys.argv[1:]
    if args[:1] == ['--rollback']:
        bk = json.load(open(args[1], encoding='utf-8'))
        print(f'롤백: 사용등록 {len(bk["original_mixes"])}건 복원, 실사조정 {len(bk["added_adjust_ids"])}건 삭제')
        for d in bk['original_mixes']:
            req('PUT', f'/api/docs/{STORE_MIX}/{d["id"]}', d)
        for i in bk['added_adjust_ids']:
            req('DELETE', f'/api/docs/{STORE_MIX}/{i}')
        print('롤백 완료. MES 화면을 새로고침하세요.')
        return

    apply = '--apply' in args
    mats = {m['id']: m for m in get_all('paint_materials')}
    inv = get_all('paint_inventory')
    docs = get_all(STORE_MIX)
    for mid in (S_ID, U_ID):
        if mid not in mats:
            sys.exit(f'도료 마스터에 {mid}가 없습니다.')

    targets, new_mixes, adjs, log = build(mats, docs)
    print(f'사용등록 교체 {len(new_mixes)}건:')
    print('\n'.join(log))
    print('추가할 실사조정:')
    for a in adjs:
        print(f'  {mats[a["materialId"]]["name"]}  LOT {a["lotNo"]}  {a["adjustG"]/1000:+.1f}kg')

    # 검증: 두 도료의 LOT별 배합실 잔량이 정정 전후 같아야 한다
    before = residuals(mats, inv, docs)
    new_ids = {d['id'] for d in new_mixes}
    after_docs = [d for d in docs if d.get('id') not in new_ids] + new_mixes + adjs
    after = residuals(mats, inv, after_docs)
    bad = [(k, before.get(k, 0), after.get(k, 0)) for k in set(before) | set(after)
           if abs(before.get(k, 0) - after.get(k, 0)) > 0.5]
    print('LOT별 배합실 잔량 (정정 전 = 정정 후):')
    for k in sorted(k for k in before if k[0] in (S_ID, U_ID)):
        print(f'  {mats[k[0]]["name"]}  LOT {k[1]}  {before[k]/1000:.1f}kg → {after.get(k, 0)/1000:.1f}kg')
    if bad:
        print('검증 실패 — 잔량이 바뀌는 LOT:', bad)
        sys.exit(1)
    print('검증 통과: 모든 도료·LOT의 배합실 잔량 변화 없음.')

    if not apply:
        print('\n미리보기만 했습니다. 반영하려면 --apply 를 붙여 실행하세요.')
        return

    stamp = datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
    bk_path = f'tmp/fix_lens_primer_backup_{stamp}.json'
    with open(bk_path, 'w', encoding='utf-8') as f:
        json.dump({'original_mixes': targets, 'added_adjust_ids': [a['id'] for a in adjs]},
                  f, ensure_ascii=False, indent=1)
    print(f'백업 저장: {bk_path}')
    for d in new_mixes + adjs:
        req('PUT', f'/api/docs/{STORE_MIX}/{d["id"]}', d)
    print(f'반영 완료: 사용등록 {len(new_mixes)}건 수정, 실사조정 {len(adjs)}건 추가. MES 화면을 새로고침하세요.')
    print(f'되돌리기: python tmp/fix_lens_primer_ut678.py --rollback {bk_path}')


if __name__ == '__main__':
    main()
