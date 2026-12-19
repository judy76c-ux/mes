/**
 * 품목구분(itemType) 공용 유틸 — A/S품 표기·판정의 단일 기준
 *
 * 저장·표시 모두 'A/S품' 하나로 통일한다. 예전 표기('A/S', 'A/S용', 'AS', 'AS용')는
 * 읽을 때만 받아들이고(isAs/norm), 새로 저장하는 값은 항상 ItemType.AS 를 쓴다.
 * 화면마다 따로 'A/S' 문자열을 비교하거나 startsWith('A') 로 판정하지 않는다.
 * (scripts/verify-as-labels.js 가 이 규칙을 검사한다.)
 * 사출 자재의 A/S 여부는 자재 칸이 아니라 그 자재로 만드는 제품으로 판정한다(materialIsAs / injItemIsAs).
 */
const ItemType = (function () {
    const AS = 'A/S품';
    const AS_RE = /^A\s*\/?\s*S\s*(품|용)?$/i;

    /** 값이 A/S 계열(A/S품, A/S, A/S용, AS, AS용)인지 */
    function isAs(value) {
        const s = String(value == null ? '' : value).trim();
        return !!s && AS_RE.test(s);
    }

    /** A/S 계열 표기는 'A/S품'으로, 그 외는 앞뒤 공백만 정리해 돌려준다 */
    function norm(value) {
        const s = String(value == null ? '' : value).trim();
        return AS_RE.test(s) ? AS : s;
    }

    /** 제품/자재/도료 등 itemType 필드를 가진 레코드가 A/S품인지 */
    function recordIsAs(record) {
        return !!record && isAs(record.itemType);
    }

    function _normCar(v) { return String(v == null ? '' : v).toUpperCase().replace(/[\s_\-]+/g, ''); }
    function _t(v) { return String(v == null ? '' : v).trim(); }
    function _store(name) {
        if (typeof Storage === 'undefined' || typeof DB === 'undefined' || !DB.STORES) return [];
        return Storage.getAll(DB.STORES[name]) || [];
    }

    /** 사출 자재로 만드는 제품(productIds, 같은 차종의 제조 품명 1·2) */
    function linkedProducts(material, products) {
        if (!material) return [];
        const list = products || _store('PRODUCTS');
        const ids = new Set(Array.isArray(material.productIds) ? material.productIds : []);
        const names = [material.mfgProductName, material.mfgProductName2].map(_t).filter(Boolean);
        const car = _normCar(material.carModel);
        return list.filter(p => ids.has(p.id)
            || (names.length && _normCar(p.carModel) === car && names.includes(_t(p.partName))));
    }

    /**
     * 사출 자재가 A/S품인지 — 자재 기초정보의 품목구분 칸은 보지 않고, 그 자재로 만드는 제품으로 판정한다.
     * 연결된 제품이 있으면 그 제품이 모두 A/S품일 때만 A/S. 연결된 제품이 하나도 없을 때만 자재 칸을 본다.
     */
    function materialIsAs(material, products) {
        if (!material) return false;
        const linked = linkedProducts(material, products);
        if (linked.length) return linked.every(p => isAs(p.itemType));
        return isAs(material.itemType);
    }

    /** 사출 창고 품목(차종·사출 품명·컬러)이 A/S품인지 — 자재 기초정보를 찾아 materialIsAs 로 판정 */
    function injItemIsAs(carModel, injPartName, injColor, materials, products) {
        const mats = materials || _store('INJECTION_MATERIALS');
        const car = _normCar(carModel), part = _t(injPartName), color = _t(injColor).toUpperCase();
        const same = mats.filter(m => _normCar(m.carModel) === car && _t(m.injPartName) === part);
        if (!same.length) return false;
        const exact = same.filter(m => !color || _t(m.injColor).toUpperCase() === color);
        const pool = exact.length ? exact : same;
        return pool.every(m => materialIsAs(m, products));
    }

    /* ── 구분확인: 자재·도료의 저장 구분이 그것을 쓰는 제품의 구분과 맞는지 ──
     *  쓰는 제품이 A/S품뿐 → A/S품, A/S품이 아닌 제품뿐 → A/S품이 아니어야 함, 둘 다 → 공용(도료만 해당).
     *  공용으로 저장된 것은 항상 맞는 것으로 본다(어느 쪽이든 쓸 수 있다는 뜻).
     *  저장값이 비었거나 쓰는 제품이 없으면 판단하지 않는다. */
    const SHARED = '공용';   // 양산품·A/S품이 같이 쓰는 도료
    function isShared(value) { return _t(value) === SHARED; }

    function _usage(products) {
        let hasAs = false, hasNonAs = false;
        (products || []).forEach(p => {
            if (!_t(p && p.itemType)) return;
            if (isAs(p.itemType)) hasAs = true; else hasNonAs = true;
        });
        return { hasAs, hasNonAs };
    }

    /** 쓰는 제품으로 본 구분(A/S 축만): 'A/S품' | '공용' | '' (A/S 아님·판단 불가) */
    function expectedAsType(products) {
        const u = _usage(products);
        if (u.hasAs && u.hasNonAs) return SHARED;
        if (u.hasAs) return AS;
        return '';
    }

    /** 저장 구분이 쓰는 제품과 맞지 않으면 true.
     *  공용은 "양산·A/S 어느 쪽이든 쓸 수 있는 도료"라는 뜻이라, 지금 한쪽만 쓰고 있어도 맞는 것으로 본다. */
    function typeMismatch(stored, products) {
        const s = _t(stored);
        if (!s || isShared(s)) return false;
        const u = _usage(products);
        if (!u.hasAs && !u.hasNonAs) return false;
        if (u.hasAs && u.hasNonAs) return true;   // 양쪽이 쓰는데 양산/A/S품 한쪽으로만 표시
        if (u.hasAs) return !isAs(s);
        return isAs(s);
    }

    /** 도료를 쓰는 제품(제품 도료 지정의 주제·경화제·희석제 어느 칸이든) */
    function paintUsers(paintId, products) {
        if (!paintId) return [];
        const list = products || _store('PRODUCTS');
        return list.filter(p => (Array.isArray(p.paintMaterials) ? p.paintMaterials : []).some(r => r
            && (r.mainId === paintId || r.paintMaterialId === paintId || r.hardId === paintId || r.thinnerId === paintId)));
    }

    /** 구분확인 배지 — title 에 제품 기준 구분을 보여준다 */
    function mismatchBadge(stored, products) {
        const exp = expectedAsType(products) || 'A/S품 아님';
        const tip = `저장된 구분: ${_t(stored) || '-'} / 쓰는 제품 기준: ${exp}`;
        return `<span class="badge" title="${tip.replace(/"/g, '&quot;')}" style="background:rgba(239,68,68,0.1);color:#dc2626;border:1px solid #fca5a5;white-space:nowrap;cursor:help;">구분확인</span>`;
    }

    return { AS, SHARED, isAs, isShared, norm, recordIsAs, linkedProducts, materialIsAs, injItemIsAs,
             expectedAsType, typeMismatch, paintUsers, mismatchBadge };
})();
