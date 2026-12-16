"""도료 수입검사의 '특채' 값을 '단기소진 조건 입고'로 바꾼다.

새 코드를 배포한 뒤에 실행한다. 배포 전 화면은 새 판정값을 인식하지 못한다.

    python scripts/migrate-short-use-verdict.py           # 미리보기 (읽기만 함)
    python scripts/migrate-short-use-verdict.py --apply   # 백업 후 실제 변경

다시 실행해도 안전하다(남은 '특채'만 바꾼다).
"""
import datetime
import io
import json
import os
import sys
import urllib.parse
import urllib.request

sys.stdout.reconfigure(encoding='utf-8')

API = 'http://192.168.10.2:3000/api/docs/paint_incoming_inspections'
NEW = '단기소진 조건 입고'


def call(url, doc=None):
    data = None if doc is None else json.dumps(doc, ensure_ascii=False).encode('utf-8')
    req = urllib.request.Request(url, data=data, method='GET' if doc is None else 'PUT',
                                 headers={'Content-Type': 'application/json; charset=utf-8'})
    with urllib.request.urlopen(req, timeout=60) as res:
        return json.load(res)


def converted(doc):
    out = dict(doc)
    if out.get('verdict') == '특채':
        out['verdict'] = NEW
    reason = out.get('specialReason')
    if isinstance(reason, str):
        out['specialReason'] = reason.replace('특채 입고', NEW).replace('특채', NEW)
    return out


def main():
    apply = '--apply' in sys.argv
    targets = [d for d in call(API) if converted(d) != d]
    print(f'대상 {len(targets)}건')
    for d in targets:
        print(f"  {str(d.get('date', ''))[:10]}  {d.get('paintName', '-')}  판정 {d.get('verdict', '-')}  ({d.get('warehouseStatus', '-')})")
    if not targets:
        return
    if not apply:
        print('미리보기입니다. 바꾸려면 --apply 를 붙여 실행하세요.')
        return

    # 사진까지 포함한 원본을 건별로 받아 백업한 뒤 저장한다
    url = lambda d: API + '/' + urllib.parse.quote(str(d['id']), safe='')
    originals = [call(url(d)) for d in targets]
    os.makedirs('tmp', exist_ok=True)
    backup = f"tmp/short_use_backup_{datetime.datetime.now():%Y%m%d_%H%M%S}.json"
    with io.open(backup, 'w', encoding='utf-8') as f:
        json.dump(originals, f, ensure_ascii=False, indent=1)
    print('백업:', backup)

    for d in originals:
        call(url(d), converted(d))

    left = [d for d in call(API) if converted(d) != d]
    print(f'완료 {len(originals)}건, 남은 대상 {len(left)}건')


main()
