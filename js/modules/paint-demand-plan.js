/**
 * 도료 예상 소요량
 * 영업 관리 > 생산계획 자료의 도장 부족분 × 배합작업 실적의 개당 사용량 → 도료별 필요량·부족 캔.
 * 도료 창고의 '도료 소요계획' 탭과 생산계획 자료 화면이 같은 계산(estimate/renderEstimate)을 쓴다.
 */
var PaintDemandPlanModule = (function () {
    const PAINT_STORE = DB.STORES.PAINT_MATERIALS;
    const INV_STORE = DB.STORES.PAINT_INVENTORY;
    const PRODUCTS_STORE = DB.STORES.PRODUCTS;

    function _esc(s) {
        return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function _fmt(n) {
        return (typeof UIUtils !== 'undefined' && UIUtils.formatNumber)
            ? UIUtils.formatNumber(Number(n) || 0)
            : String(Number(n) || 0);
    }

    function _today() {
        return (typeof UIUtils !== 'undefined' && UIUtils.today) ? UIUtils.today() : new Date().toISOString().slice(0, 10);
    }

    function _addDays(dateText, days) {
        const d = new Date(String(dateText).slice(0, 10) + 'T00:00:00');
        d.setDate(d.getDate() + days);
        return d.toISOString().slice(0, 10);
    }

    function _num(v) {
        return Number(v) || 0;
    }

    /** 도료 현재 재고(캔) — 도료 창고 상세와 같은 원장(InvCalc) 기준 */
    function _paintStockByMaterial() {
        const stock = {};
        const balances = InvCalc.paintBalances(Storage.getAll(INV_STORE) || []);
        Object.keys(balances).forEach(function (id) { stock[id] = balances[id].total; });
        return stock;
    }

    // ─── 도료 예상 소요량 (배합작업 실적 기준, 주제 도료) ───────────────
    // 영업 관리 → 생산계획 자료에서 호출한다. 개당 g 은 배합작업 도료사용 등록 전체 이력
    // (도료 사용 분석과 같은 원천·이상치 기준, 경화제·희석제 제외)이다.

    const _normColor = v => String(v || '').toUpperCase().replace(/\s+/g, '');
    const _rateKey = u => (u.coat !== '미분류' ? 'coat:' + u.coat : 'mat:' + u.materialId);
    const _text = v => String(v || '').trim();

    /**
     * 같은 차종·품명·컬러 배합 기록 → 도료별 개당 g.
     * 분모는 도장 구분별 생산수량이라, 기간 중 도료가 바뀌면 사용 비율대로 나뉘고 합은 구분의 개당 g 이 된다.
     */
    function _ratesOfRows(rows) {
        const coats = new Map(); // rateKey → { qty, paints: Map }
        rows.forEach(function (r) {
            const seen = new Set();
            r.usages.forEach(function (u) {
                if (u.out) return;
                const key = _rateKey(u);
                let c = coats.get(key);
                if (!c) { c = { qty: 0, paints: new Map() }; coats.set(key, c); }
                if (!seen.has(key)) { c.qty += r.qty; seen.add(key); }
                const id = u.materialId || u.paintName;
                const p = c.paints.get(id) || { id: id, name: u.paintName, g: 0 };
                p.g += u.g;
                c.paints.set(id, p);
            });
        });
        const out = [];
        coats.forEach(function (c) {
            c.paints.forEach(function (p) { out.push({ id: p.id, name: p.name, perEa: p.g / c.qty }); });
        });
        return out;
    }

    /**
     * 품목 1건의 개당 사용량. 계획 컬러가 'BK+CLEAR' 처럼 합쳐져 있고 배합 기록은 BK·CLEAR 로
     * 나뉘어 있으면 컬러별 개당 g 을 더한다.
     */
    /** 제품 도료 지정(BOM)의 주제 도료 id */
    function _bomMainIds(product) {
        return (Array.isArray(product && product.paintMaterials) ? product.paintMaterials : [])
            .map(p => p && (p.mainId || p.paintMaterialId))
            .filter(id => id && id !== '사용불필요');
    }

    function _productRates(history, carModel, partName, color) {
        const mine = history.filter(r => r.qty > 0 && r.car === _text(carModel) && r.part === _text(partName));
        const ofColor = c => mine.filter(r => _normColor(r.color) === c);
        const full = _normColor(color);
        const parts = full.split('+').filter(Boolean);
        const found = parts.filter(c => ofColor(c).length);
        if (parts.length > 1 && found.length < parts.length && ofColor(full).length) {
            return { rates: _ratesOfRows(ofColor(full)), missing: [] };
        }
        if (parts.length > 1) {
            return {
                rates: [].concat.apply([], found.map(c => _ratesOfRows(ofColor(c)))),
                missing: parts.filter(c => found.indexOf(c) < 0)
            };
        }
        return { rates: _ratesOfRows(ofColor(full)), missing: [] };
    }

    /** 배합실 잔량(kg) — 도료별. 배합작업 모듈이 없으면 null */
    function _mixRoomKg() {
        if (typeof PaintMixModule === 'undefined' || !PaintMixModule.getMixingRoomResiduals) return null;
        const kg = {};
        (PaintMixModule.getMixingRoomResiduals() || []).forEach(function (r) {
            kg[r.materialId] = (kg[r.materialId] || 0) + _num(r.residualG) / 1000;
        });
        return kg;
    }

    // ─── 경화제·희석제 = 주제 소요량 × 배합 기준서 비율(주제 100% 기준) ───
    const _normPaint = v => _normColor(v).replace(/자폐/g, '차폐');
    const _AUX = [
        { role: '경화제', idKey: 'hardId', nameKey: 'hardener', ratioKey: 'hardenerRatio' },
        { role: '희석제', idKey: 'thinnerId', nameKey: 'thinner', ratioKey: 'thinnerRatio' }
    ];

    /** '15%' → 15, '50~60%' → 55(중간값), '표준'·빈 값 → null */
    function _parseRatio(v) {
        const n = (String(v || '').match(/\d+(\.\d+)?/g) || []).map(Number);
        if (!n.length) return null;
        return /~/.test(String(v)) && n.length > 1 ? (n[0] + n[1]) / 2 : n[0];
    }

    /**
     * 도료명이 같은 배합 기준 행에서 비율을 찾는다. 같은 차종 기준이 있으면 그것만 쓰고,
     * 값이 서로 다르면 임의로 고르지 않는다. (도료명이 비슷하기만 한 행은 쓰지 않는다)
     */
    function _stdRatio(stds, carModel, paintName, aux) {
        const norm = v => _normColor(v).replace(/[^0-9A-Z가-힣]/g, '');
        const want = _normPaint(paintName);
        const hits = [];
        stds.forEach(function (doc) {
            [].concat(doc.primers || [], doc.colors || []).forEach(function (row) {
                if (_normPaint(row.paint) !== want) return;
                const ratio = _parseRatio(row[aux.ratioKey]);
                if (ratio === null) return;
                hits.push({ car: norm(doc.carModel), ratio, name: _text(row[aux.nameKey]), text: _text(row[aux.ratioKey]) });
            });
        });
        const same = hits.filter(h => h.car === norm(carModel));
        const use = same.length ? same : hits;
        if (!use.length) return { ratio: null, reason: '배합 기준서 비율 미등록' };
        if (new Set(use.map(h => h.ratio)).size > 1) return { ratio: null, reason: '배합 기준서 비율이 차종마다 다름' };
        return { ratio: use[0].ratio, stdName: use[0].name, range: /~/.test(use[0].text) ? use[0].text : '' };
    }

    /** 'DH-230 경화제' 와 'DH-230' 처럼 품번이 같으면 같은 자재로 본다 */
    function _codeMismatch(stdName, matName) {
        const code = v => (String(v || '').toUpperCase().match(/[A-Z]+[- ]?\d{2,}/) || [''])[0].replace(/[- ]/g, '');
        const a = code(stdName), b = code(matName);
        return !!a && !!b && a !== b;
    }

    /**
     * items: [{ productId, carModel, partName, color, qty }] (qty = 도장 부족분)
     * 반환: { paints: 도료별 소요·재고·부족, items: 품목별 산출 근거 }
     */
    function estimate(items, lossPct) {
        const history = PaintUsageAnalysisModule.collectRateRows();
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const byProduct = new Map(products.map(p => [p.id, p]));
        const materials = new Map((Storage.getAll(PAINT_STORE) || []).map(m => [m.id, m]));
        const factor = 1 + Math.max(0, _num(lossPct)) / 100;

        const merged = new Map();
        (items || []).forEach(function (it) {
            if (!(it.qty > 0)) return;
            const prod = byProduct.get(it.productId) || null;
            const carModel = (prod && prod.carModel) || it.carModel;
            const partName = (prod && prod.partName) || it.partName;
            const color = (prod && prod.color) || it.color;
            const key = [carModel, partName, color].join('||');
            const row = merged.get(key) || { carModel, partName, color, product: prod, qty: 0 };
            row.qty += it.qty;
            merged.set(key, row);
        });

        const stds = Storage.getAll(DB.STORES.PAINT_MIX_STD) || [];
        const demand = new Map();
        const aux = new Map();
        const detail = [];

        // 주제 한 건(kg)에 딸린 경화제·희석제를 더한다. 어떤 자재를 쓰는지는 제품 정보의 도료 지정을 따른다.
        function addAux(row, rate, mainKg, mainName) {
            const has = x => (x.mainId || x.paintMaterialId) === rate.id;
            const own = ((row.product && row.product.paintMaterials) || []).find(has);
            const spec = own || products.reduce((f, p) => f || (p.paintMaterials || []).find(has), null);
            if (!spec) return;
            _AUX.forEach(function (kind) {
                const id = spec[kind.idKey];
                if (!id || id === '사용불필요') return;
                const mat = materials.get(id);
                let d = aux.get(id);
                if (!d) {
                    d = {
                        id, matched: !!mat, role: kind.role,
                        name: (mat && mat.name) || id,
                        supplier: (mat && mat.supplier) || '',
                        packKg: mat ? _num(mat.packUnit) : 0,
                        needKg: 0, products: new Set(), missing: new Set(), notes: new Set()
                    };
                    aux.set(id, d);
                }
                d.products.add([row.carModel, row.partName, row.color].filter(Boolean).join(' / '));
                const std = _stdRatio(stds, row.carModel, mainName, kind);
                if (std.ratio === null) { d.missing.add(mainName + ': ' + std.reason); return; }
                d.needKg += mainKg * std.ratio / 100;
                d.notes.add(mainName + ' ' + std.ratio + '%' + (std.range ? ' (' + std.range + ' 중간값)' : ''));
                if (_codeMismatch(std.stdName, d.name)) d.notes.add('기준서는 ' + std.stdName + ' — 확인 필요');
            });
        }
        merged.forEach(function (row) {
            const info = { carModel: row.carModel, partName: row.partName, color: row.color, qty: row.qty, perEa: null, needKg: null, note: '' };
            detail.push(info);
            // A/S품은 배합실 A/S 도료를 쓰므로 그 도료는 합산하지 않는다. 다만 양산품과 같은 도료(도료 품목구분이 A/S품이 아닌 것)를
            // 쓰는 A/S품은 그 도료만 합산한다 — 판정은 제품의 도료 지정(BOM) 기준.
            const isAsRow = !!(row.product && ItemType.isAs(row.product.itemType));
            let sharedIds = null;
            if (isAsRow) {
                sharedIds = new Set(_bomMainIds(row.product).filter(id => !ItemType.isAs((materials.get(id) || {}).itemType)));
                if (!sharedIds.size) { info.note = 'A/S품 — A/S 도료(배합실) 합산 제외'; return; }
            }
            const found = _productRates(history, row.carModel, row.partName, row.color);
            if (sharedIds) found.rates = found.rates.filter(r => sharedIds.has(r.id));
            if (!found.rates.length) {
                if (sharedIds) {
                    const names = [...sharedIds].map(id => (materials.get(id) || {}).name || id).join(', ');
                    info.note = 'A/S품 — 양산 공유 도료(' + names + ') 배합 실적 없음';
                    return;
                }
                info.note = (row.product && (row.product.paintMaterials || []).length) ? '배합 실적 없음' : '제품에 도료 미지정';
                return;
            }
            if (sharedIds) info.note = 'A/S품 — 양산 공유 도료만 합산';
            if (found.missing.length) info.note = (sharedIds ? info.note + ' · ' : '') + '일부만 반영 (' + found.missing.join(', ') + ' 실적 없음)';
            info.perEa = found.rates.reduce((s, r) => s + r.perEa, 0);
            info.needKg = info.perEa * row.qty * factor / 1000;
            found.rates.forEach(function (rate) {
                let d = demand.get(rate.id);
                if (!d) {
                    const mat = materials.get(rate.id);
                    d = {
                        id: rate.id, matched: !!mat,
                        name: (mat && mat.name) || rate.name,
                        supplier: (mat && mat.supplier) || '',
                        packKg: mat ? _num(mat.packUnit) : 0,
                        needKg: 0, products: new Set()
                    };
                    demand.set(rate.id, d);
                }
                d.needKg += rate.perEa * row.qty * factor / 1000;
                d.products.add([row.carModel, row.partName, row.color].filter(Boolean).join(' / '));
                addAux(row, rate, rate.perEa * row.qty * factor / 1000, d.name);
            });
        });

        const stockCans = _paintStockByMaterial();
        const mixKg = _mixRoomKg();
        const ROLE_ORDER = { '주제': 0, '경화제': 1, '희석제': 2 };
        const all = [...demand.values()].map(d => Object.assign(d, { role: '주제', missing: new Set(), notes: new Set() }))
            .concat([...aux.values()]);
        const paints = all.map(function (d) {
            const cans = Math.max(0, _num(stockCans[d.id]));
            const warehouseKg = d.packKg ? cans * d.packKg : null;
            const roomKg = mixKg ? Math.max(0, _num(mixKg[d.id])) : null;
            // 비율을 모르는 주제가 하나라도 있으면 합계가 모자라므로 부족 캔을 확정하지 않는다
            const known = d.matched && d.packKg > 0 && !d.missing.size;
            const noRatio = d.missing.size > 0 && !(d.needKg > 0);
            return Object.assign(d, {
                needKg: noRatio ? null : d.needKg,
                needCans: d.packKg && !noRatio ? d.needKg / d.packKg : null,
                stockCans: cans, warehouseKg, roomKg,
                shortCans: known ? Math.ceil(Math.max(0, d.needKg - warehouseKg - _num(roomKg)) / d.packKg - 1e-9) || 0 : null,
                products: [...d.products],
                note: [...d.missing].concat([...d.notes]).join(' · '),
                incomplete: d.missing.size > 0
            });
        }).sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || (b.shortCans || 0) - (a.shortCans || 0)
            || a.supplier.localeCompare(b.supplier, 'ko') || a.name.localeCompare(b.name, 'ko'));
        detail.sort((a, b) => (a.perEa === null ? 0 : 1) - (b.perEa === null ? 0 : 1) || b.qty - a.qty);
        return { paints, items: detail, mixRoomKnown: !!mixKg };
    }

    /** 생산계획 자료 화면에 넣는 "도료 예상 소요량" 카드 */
    async function renderEstimate(target, items, lossPct) {
        if (!target) return;
        const seq = target._pdpSeq = (target._pdpSeq || 0) + 1;
        const message = text => '<div class="card" style="margin-bottom:14px;"><div class="card-body" style="padding:20px;color:var(--text-muted);">' + text + '</div></div>';
        target.innerHTML = message('도료 예상 소요량 계산 중...');
        try {
            await Router.ensureLazyLoaded('paint-mix'); // 배합실 잔량 계산 모듈
        } catch (e) { /* 배합실 잔량 없이 계산 */ }
        if (seq !== target._pdpSeq) return;
        const needed = [PRODUCTS_STORE, PAINT_STORE, INV_STORE, DB.STORES.PROD_CONDITIONS, DB.STORES.PAINT_MIX_STD];
        if (!Storage.areStoresReady(needed)) {
            target.innerHTML = message('도료 데이터를 아직 불러오는 중입니다. 잠시 후 [조회]를 다시 눌러 주세요.');
            return;
        }
        const result = estimate(items, lossPct);
        const n1 = v => (v === null ? '-' : (Math.round(v * 10) / 10).toLocaleString('ko-KR'));
        const R = 'text-align:right;white-space:nowrap;';
        const L = 'white-space:nowrap;';
        // 열 제목은 값과 같은 쪽으로 정렬한다: 글자 열은 왼쪽, textCols 밖의 숫자 열은 오른쪽
        const table = (head, textCols, body) => '<div class="data-table-wrapper" style="max-height:640px;overflow:auto;">' +
            '<table class="data-table data-table--content" style="width:max-content;table-layout:auto;font-size:0.78rem;">' +
            '<thead><tr>' + head.map((h, i) => '<th style="white-space:nowrap;text-align:' + (textCols.indexOf(i) >= 0 ? 'left' : 'right') + ';">' + h + '</th>').join('') + '</tr></thead>' +
            '<tbody>' + body + '</tbody></table></div>';

        const paintBody = result.paints.map(function (p) {
            return '<tr>' +
                '<td style="' + L + '">' + p.role + '</td>' +
                '<td style="' + L + '">' + _esc(p.supplier || '-') + '</td>' +
                '<td style="' + L + 'font-weight:800;">' + _esc(p.name) + '</td>' +
                '<td style="' + R + '" title="' + _esc(p.products.join('\n')) + '">' + p.products.length + '</td>' +
                '<td style="' + R + 'font-weight:800;">' + n1(p.needKg) + (p.incomplete && p.needKg !== null ? ' + α' : '') + '</td>' +
                '<td style="' + R + '">' + n1(p.needCans) + '</td>' +
                '<td style="' + R + '">' + n1(p.warehouseKg) + (p.warehouseKg === null ? '' : ' <span style="color:var(--text-muted);">(' + n1(p.stockCans) + '캔)</span>') + '</td>' +
                '<td style="' + R + '">' + n1(p.roomKg) + '</td>' +
                '<td style="' + R + 'font-weight:800;color:' + (p.shortCans === null ? '#b45309' : p.shortCans > 0 ? 'var(--accent-red)' : 'var(--accent-green)') + ';">' + (p.shortCans === null ? '확인 필요' : _fmt(p.shortCans)) + '</td>' +
                '<td style="min-width:14em;font-size:0.72rem;color:' + (p.incomplete ? '#b45309' : 'var(--text-muted)') + ';">' + _esc(p.note) + '</td>' +
            '</tr>';
        }).join('') || '<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--text-muted);">계산할 도료 소요가 없습니다.</td></tr>';

        const itemBody = result.items.map(function (i) {
            return '<tr>' +
                '<td style="' + L + '">' + _esc(i.carModel || '-') + '</td>' +
                '<td style="' + L + '">' + _esc(i.partName || '-') + '</td>' +
                '<td style="' + L + '">' + _esc(i.color || '-') + '</td>' +
                '<td style="' + R + '">' + _fmt(i.qty) + '</td>' +
                '<td style="' + R + '">' + (i.perEa === null ? '-' : (Math.round(i.perEa * 100) / 100).toLocaleString('ko-KR')) + '</td>' +
                '<td style="' + R + '">' + n1(i.needKg) + '</td>' +
                '<td style="' + L + 'color:var(--accent-orange,#ea580c);">' + _esc(i.note) + '</td>' +
            '</tr>';
        }).join('');

        const excluded = result.items.filter(i => i.perEa === null);
        const partial = result.items.filter(i => i.perEa !== null && i.note);
        const warnings = [];
        if (excluded.length) warnings.push('계산에서 빠진 품목 ' + excluded.length + '건 (' + _fmt(excluded.reduce((s, i) => s + i.qty, 0)) + ' EA)');
        if (partial.length) warnings.push('일부 컬러만 반영된 품목 ' + partial.length + '건');
        const noRatio = result.paints.filter(p => p.incomplete);
        if (noRatio.length) warnings.push('배합비율이 없는 경화제·희석제 ' + noRatio.length + '종 (제조 관리 표준 → 배합 기준서에 입력)');
        if (!result.mixRoomKnown) warnings.push('배합실 잔량을 불러오지 못해 창고 재고만 차감');

        target.innerHTML =
            '<div class="card" style="margin-bottom:14px;">' +
                '<div class="card-header" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">' +
                    '<h4><span class="material-symbols-outlined">palette</span> 도료 예상 소요량 (주제·경화제·희석제)</h4>' +
                    '<label style="display:flex;align-items:center;gap:6px;white-space:nowrap;font-size:0.8rem;">추가 손실률(%)' +
                        '<input type="number" class="form-input pdp-loss" min="0" step="1" value="' + Math.max(0, _num(lossPct)) + '" style="width:80px;"></label>' +
                '</div>' +
                '<div style="font-size:0.72rem;color:var(--text-muted);padding:6px 14px;">' +
                    '소요량 = 도장 부족분 × 배합작업 실적의 개당 g (전체 이력, 이상치 제외) · 실적에는 작업 손실이 이미 포함 · 부족 = 필요 − 창고 재고 − 배합실 잔량 (캔 올림) · 경화제·희석제 = 주제 필요 kg × 배합 기준서 비율' +
                    (warnings.length ? '<br><strong style="color:#b45309;">' + warnings.join(' · ') + ' — 아래 품목별 산출 근거를 확인하세요.</strong>' : '') +
                '</div>' +
                '<div class="card-body" style="padding:0;">' +
                    table(['구분', '구매처', '도료명', '품목 수', '필요 (kg)', '필요 (캔)', '창고 재고 (kg)', '배합실 잔량 (kg)', '부족 (캔)', '비율·비고'], [0, 1, 2, 9], paintBody) +
                    '<details style="padding:8px 14px;"><summary style="cursor:pointer;font-weight:700;font-size:0.8rem;">품목별 산출 근거 ' + result.items.length + '건</summary>' +
                        table(['차종', '품명', '컬러', '도장 부족분', '개당 (g)', '필요 (kg)', '비고'], [0, 1, 2, 6], itemBody) +
                    '</details>' +
                '</div>' +
            '</div>';
        const input = target.querySelector('.pdp-loss');
        if (input) input.onchange = () => renderEstimate(target, items, input.value);
    }

    function _carOptions() {
        const cars = [...new Set((Storage.getAll(PRODUCTS_STORE) || []).map(p => p.carModel).filter(Boolean))];
        if (typeof UIUtils !== 'undefined' && UIUtils.sortCarModels) UIUtils.sortCarModels(cars);
        else cars.sort((a, b) => a.localeCompare(b, 'ko'));
        return '<option value="">전체 차종</option>' + cars.map(c => '<option value="' + _esc(c) + '">' + _esc(c) + '</option>').join('');
    }

    /** 도료 창고 탭: 조회 기간의 도장 부족분으로 도료 소요량을 계산해 표시 */
    async function refresh() {
        const body = document.getElementById('pdpBody');
        if (!body) return;
        const start = document.getElementById('pdpStart')?.value || _today();
        const end = document.getElementById('pdpEnd')?.value || _addDays(start, 30);
        const car = document.getElementById('pdpCarFilter')?.value || '';
        const seq = body._pdpLoad = (body._pdpLoad || 0) + 1;
        body.innerHTML = '<div style="padding:24px;color:var(--text-muted);">계산 중...</div>';
        let items = [];
        try {
            items = await SalesPlanningMaterialsModule.getPaintItems(start, end);
        } catch (e) {
            if (seq === body._pdpLoad) body.innerHTML = '<div style="padding:24px;color:var(--accent-red);">생산계획 자료를 불러오지 못했습니다.</div>';
            return;
        }
        if (seq !== body._pdpLoad) return;
        if (car) items = items.filter(i => i.carModel === car);
        body.innerHTML = '<div id="pdpEstimate"></div>';
        renderEstimate(document.getElementById('pdpEstimate'), items, 0);
    }

    function render(container, opts) {
        if (!container) return;
        opts = opts || {};
        const start = _today();
        const end = _addDays(start, 30);
        const embedded = !!opts.embedded;

        container.innerHTML =
            '<div class="' + (embedded ? '' : 'fade-in-up') + '">' +
                (embedded ? '' : ((typeof WarehouseNavUI !== 'undefined' && WarehouseNavUI.renderSection)
                    ? WarehouseNavUI.renderSection('paint-inventory') : '')) +
                '<div style="margin:0 0 12px;padding:12px 14px;border-radius:10px;background:rgba(37,99,235,0.06);border:1px solid rgba(37,99,235,0.18);font-size:0.82rem;color:var(--text-secondary);line-height:1.55;">' +
                    '<strong style="color:var(--accent-blue);">도료 소요 계획</strong> — 영업 관리 &gt; 생산계획 자료의 도장 부족분에 배합작업 실적의 개당 사용량을 곱해 도료별 필요량과 부족 캔을 보여 줍니다.' +
                '</div>' +
                '<div class="filter-bar" style="flex-wrap:wrap;gap:10px;align-items:flex-end;">' +
                    '<div class="form-group"><label class="form-label">시작일</label>' +
                        '<input type="date" class="form-input" id="pdpStart" value="' + start + '"></div>' +
                    '<div class="form-group"><label class="form-label">종료일</label>' +
                        '<input type="date" class="form-input" id="pdpEnd" value="' + end + '"></div>' +
                    '<div class="form-group"><label class="form-label">차종</label>' +
                        '<select class="form-select" id="pdpCarFilter">' + _carOptions() + '</select></div>' +
                    '<div class="form-group" style="align-self:flex-end;">' +
                        '<button class="btn btn-outline" onclick="PaintDemandPlanModule.refresh()">' +
                            '<span class="material-symbols-outlined">search</span> 조회</button></div>' +
                    '<div class="form-group" style="align-self:flex-end;margin-left:auto;">' +
                        '<button class="btn btn-outline" onclick="Router.navigate(\'sales-planning-materials\')">' +
                            '<span class="material-symbols-outlined">factory</span> 생산계획 자료</button></div>' +
                '</div>' +
                '<div id="pdpBody"></div>' +
            '</div>';
        refresh();
    }

    return {
        render,
        refresh,
        estimate,
        renderEstimate
    };
})();
