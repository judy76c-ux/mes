/**
 * 제품 창고(product_inventory) 기록의 공정 컬러(BK / CLEAR)를 제품 마스터 복합 컬러(BK+CLEAR)로 보정한다.
 *
 * 사용법 (Node 18+):
 *   node scripts/fix-product-inventory-color.js            # 미리보기 (읽기 전용, 서버 쓰기 없음)
 *   node scripts/fix-product-inventory-color.js --apply    # 백업 파일 저장 후 실제 반영(PUT) + GET 검증
 *
 * 규칙: 같은 차종+품명의 마스터 컬러가 'A+B' 형태이고, 기록 컬러가 A 또는 B 단독이며,
 *       마스터에 그 품목의 A/B 단독 컬러가 따로 없을 때만 'A+B'로 바꾼다. (color 필드만 수정)
 * 되돌리기: --apply 때 저장되는 백업 JSON(원본 문서)을 다시 PUT 하면 된다. --restore <백업파일>
 */
const fs = require('fs');
const BASE = process.env.MES_API || 'http://192.168.10.2:3000';
const STORE = 'product_inventory';
const args = process.argv.slice(2);

const strip = c => String(c || '').toUpperCase().replace(/[\s.\-_]/g, '');
const pk = (car, part) => String(car || '').trim() + '||' +
    String(part || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();

async function getJson(path) {
    const r = await fetch(BASE + path);
    if (!r.ok) throw new Error(path + ' → HTTP ' + r.status);
    return r.json();
}
async function putDoc(doc) {
    const r = await fetch(`${BASE}/api/docs/${STORE}/${encodeURIComponent(doc.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(doc)
    });
    if (!r.ok) throw new Error(`PUT ${doc.id} → HTTP ${r.status}`);
}

async function restore(file) {
    const originals = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const doc of originals) await putDoc(doc);
    console.log(`복원 완료: ${originals.length}건`);
}

async function main() {
    const ri = args.indexOf('--restore');
    if (ri >= 0) return restore(args[ri + 1]);

    const [inv, products] = await Promise.all([getJson(`/api/docs/${STORE}`), getJson('/api/docs/products')]);
    const compound = {}, exact = {};
    products.forEach(p => {
        const c = String(p.color || '').trim();
        if (!c) return;
        const k = pk(p.carModel, p.partName);
        exact[k + '||' + strip(c)] = true;
        if (c.includes('+')) {
            const cs = c.split('+').map(strip).filter(Boolean);
            if (cs.length > 1 && !compound[k]) compound[k] = { color: c, cs };
        }
    });

    const targets = [];
    inv.forEach(d => {
        const c = String(d.color || '').trim();
        if (!c) return;
        const k = pk(d.carModel, d.partName || '미분류');
        const m = compound[k];
        if (m && !exact[k + '||' + strip(c)] && m.cs.includes(strip(c))) targets.push({ doc: d, to: m.color });
    });

    const sum = {};
    targets.forEach(({ doc, to }) => {
        const k = `${doc.carModel} | ${doc.partName} | ${doc.color} → ${to}`;
        const s = sum[k] || (sum[k] = { 건수: 0, 입고: 0, 출고: 0 });
        s.건수++;
        if (doc.type === '출고') s.출고 += Number(doc.quantity) || 0; else s.입고 += Number(doc.quantity) || 0;
    });
    console.log(`전체 ${inv.length}건 중 보정 대상 ${targets.length}건`);
    console.table(sum);

    if (!args.includes('--apply')) {
        console.log('미리보기만 했습니다. 반영하려면 --apply 를 붙여 다시 실행하세요.');
        return;
    }
    if (!targets.length) return;

    const backup = `product_inventory_color_backup_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    fs.writeFileSync(backup, JSON.stringify(targets.map(t => t.doc), null, 1));
    console.log('원본 백업 저장:', backup);

    for (const { doc, to } of targets) await putDoc({ ...doc, color: to });

    const after = await getJson(`/api/docs/${STORE}`);
    const byId = new Map(after.map(d => [String(d.id), d]));
    const bad = targets.filter(t => (byId.get(String(t.doc.id)) || {}).color !== t.to);
    console.log(bad.length ? `검증 실패 ${bad.length}건: ${bad.map(b => b.doc.id).join(', ')}` : `검증 완료: ${targets.length}건 모두 반영됨, 전체 ${after.length}건 (보정 전 ${inv.length}건)`);
}

main().catch(e => { console.error(e); process.exit(1); });
