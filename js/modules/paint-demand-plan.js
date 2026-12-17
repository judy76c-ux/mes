/**
 * 도료 소요 계획 (틀)
 * 영업계획(차종·품명·컬러·수량) → 도료 필요량 → 현재재고 대비 부족량/발주 후보
 * ※ 영업계획·개당 소요량 연동이 미완성이므로 현재는 화면 골격과 데이터 연결 지점만 제공한다.
 */
var PaintDemandPlanModule = (function () {
    const PLAN_STORE = DB.STORES.SALES_DELIVERY_PLAN;
    const PAINT_STORE = DB.STORES.PAINT_MATERIALS;
    const INV_STORE = DB.STORES.PAINT_INVENTORY;
    const PRODUCTS_STORE = DB.STORES.PRODUCTS;

    let _activeTab = 'plan'; // plan | demand | order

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

    // ─── 데이터 스텁 (향후 본계산으로 교체) ───────────────────────────

    /** 영업계획 행 집계: 차종·품명·컬러별 계획 수량 */
    function _loadSalesPlanRows(start, end, carFilter) {
        let plans = [];
        try {
            if (Storage.getByDateRange) {
                plans = Storage.getByDateRange(PLAN_STORE, start, end) || [];
            } else {
                plans = (Storage.getAll(PLAN_STORE) || []).filter(p => {
                    const dt = String(p.date || p.planDate || '').slice(0, 10);
                    return dt >= start && dt <= end;
                });
            }
        } catch (e) {
            plans = [];
        }

        const map = {};
        plans.forEach(p => {
            const carModel = p.carModel || '';
            const partName = p.partName || '';
            const color = p.color || '';
            if (carFilter && carModel !== carFilter) return;
            const qty = _num(p.planQty != null ? p.planQty : (p.quantity != null ? p.quantity : p.qty));
            if (!carModel && !partName) return;
            const key = [carModel, partName, color].join('||');
            if (!map[key]) {
                map[key] = { carModel, partName, color, planQty: 0, planCount: 0 };
            }
            map[key].planQty += qty;
            map[key].planCount += 1;
        });
        return Object.values(map).sort((a, b) =>
            (a.carModel || '').localeCompare(b.carModel || '', 'ko') ||
            (a.partName || '').localeCompare(b.partName || '', 'ko') ||
            (a.color || '').localeCompare(b.color || '', 'ko')
        );
    }

    /** 제품 마스터의 도료 BOM (주제/경화제/희석제) — 소요량 g/EA 는 추후 사용량 기준 연동 */
    function _productPaintBom(carModel, partName, color) {
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const prod = products.find(p => p.carModel === carModel && p.partName === partName && (!color || !p.color || p.color === color))
            || products.find(p => p.carModel === carModel && p.partName === partName);
        if (!prod) return [];
        const rows = Array.isArray(prod.paintMaterials) ? prod.paintMaterials : [];
        const materials = [];
        rows.forEach(row => {
            [
                ['mainId', '주제', row.mainId || row.paintMaterialId],
                ['hardId', '경화제', row.hardId],
                ['thinnerId', '희석제', row.thinnerId]
            ].forEach(function (entry) {
                const role = entry[1];
                const id = entry[2];
                if (!id || id === '사용불필요') return;
                materials.push({
                    materialId: id,
                    role: role,
                    paintSpec: row.paintSpec || '',
                    // TODO: 개당 소요량(g) — PaintMix 사용량 기준 / 배합비 연동
                    usageGPerEa: null
                });
            });
        });
        return materials;
    }

    /** 도료 현재 재고(캔) — PAINT_INVENTORY 기준 */
    function _paintStockByMaterial() {
        // 도료 창고 상세와 같은 원장(InvCalc) 기준
        const stock = {};
        const balances = InvCalc.paintBalances(Storage.getAll(INV_STORE) || []);
        Object.keys(balances).forEach(function (id) { stock[id] = balances[id].total; });
        return stock;
    }

    /**
     * 도료별 소요·부족 집계 (틀)
     * 현재: 영업계획 × BOM 연결만 하고, 필요량(g)/캔 환산은 미구현 → null
     */
    function _buildDemandRows(planRows) {
        const paintMap = {};
        (Storage.getAll(PAINT_STORE) || []).forEach(function (m) {
            if (m.id) paintMap[m.id] = m;
        });
        const stockMap = _paintStockByMaterial();
        const demand = {};

        planRows.forEach(function (pr) {
            const bom = _productPaintBom(pr.carModel, pr.partName, pr.color);
            bom.forEach(function (b) {
                if (!demand[b.materialId]) {
                    const mat = paintMap[b.materialId] || {};
                    demand[b.materialId] = {
                        materialId: b.materialId,
                        name: mat.name || b.materialId,
                        supplier: mat.supplier || '',
                        paintType: mat.paintType || mat.type || '',
                        itemType: mat.itemType || '',
                        packUnitKg: _num(mat.packUnit),
                        linkedPlanQty: 0,
                        needG: null,
                        needCans: null,
                        stockCans: Math.max(0, stockMap[b.materialId] || 0),
                        shortageCans: null,
                        roles: new Set(),
                        linkedProducts: new Set()
                    };
                }
                const row = demand[b.materialId];
                row.linkedPlanQty += pr.planQty;
                row.roles.add(b.role);
                row.linkedProducts.add([pr.carModel, pr.partName, pr.color].filter(Boolean).join(' / '));
                // TODO: needG += pr.planQty * usageGPerEa
                // TODO: needCans = ceil(needG / (packUnitKg * 1000))
                // TODO: shortageCans = max(0, needCans - stockCans)
            });
        });

        return Object.values(demand).map(function (r) {
            return Object.assign({}, r, {
                roles: [...r.roles].join(', '),
                linkedProducts: [...r.linkedProducts]
            });
        }).sort(function (a, b) {
            return (a.supplier || '').localeCompare(b.supplier || '', 'ko')
                || (a.name || '').localeCompare(b.name || '', 'ko');
        });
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
            // A/S품은 도료 창고 재고가 아니라 배합실 A/S 도료를 쓰므로 합산하지 않는다
            if (row.product && ItemType.isAs(row.product.itemType)) { info.note = 'A/S품 — 합산 제외'; return; }
            const found = _productRates(history, row.carModel, row.partName, row.color);
            if (!found.rates.length) {
                info.note = (row.product && (row.product.paintMaterials || []).length) ? '배합 실적 없음' : '제품에 도료 미지정';
                return;
            }
            if (found.missing.length) info.note = '일부만 반영 (' + found.missing.join(', ') + ' 실적 없음)';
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

    function _kpi(icon, color, label, value, sub) {
        return '<div style="background:#fff;border-radius:14px;border:1px solid #e2e8f0;padding:16px 18px;box-shadow:0 1px 3px rgba(0,0,0,0.05);">' +
            '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">' +
                '<span class="material-symbols-outlined" style="width:34px;height:34px;border-radius:9px;display:flex;align-items:center;justify-content:center;background:' + color + '18;color:' + color + ';font-size:18px;">' + icon + '</span>' +
                '<span style="font-size:0.75rem;font-weight:700;color:var(--text-muted);">' + label + '</span>' +
            '</div>' +
            '<div style="font-size:1.35rem;font-weight:800;color:var(--text-primary);line-height:1.2;">' + value + '</div>' +
            '<div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">' + sub + '</div>' +
        '</div>';
    }

    function _tabBtn(id, label) {
        const active = _activeTab === id;
        return '<button type="button" class="btn btn-sm ' + (active ? 'btn-primary' : 'btn-outline') + '" ' +
            'onclick="PaintDemandPlanModule.switchTab(\'' + id + '\')">' + label + '</button>';
    }

    function _renderPlanTable(rows) {
        if (!rows.length) {
            return '<div style="padding:36px;text-align:center;color:var(--text-muted);line-height:1.6;">' +
                '조회 기간에 영업계획 데이터가 없습니다.<br>' +
                '<span style="font-size:0.82rem;">영업 관리 → 영업 계획에서 등록되면 여기에 집계됩니다. (현재 영업계획 기능은 보완 예정)</span>' +
            '</div>';
        }
        return '<div class="data-table-wrapper" style="overflow-x:auto;">' +
            '<table class="data-table data-table--content">' +
            '<thead><tr>' +
                '<th>차종</th><th>품명</th><th>컬러</th>' +
                '<th style="text-align:right;">계획수량 (EA)</th>' +
                '<th style="text-align:center;">도료 BOM</th>' +
                '<th>상태</th>' +
            '</tr></thead><tbody>' +
            rows.map(function (r) {
                const bom = _productPaintBom(r.carModel, r.partName, r.color);
                const bomOk = bom.length > 0;
                return '<tr>' +
                    '<td><strong>' + _esc(r.carModel || '-') + '</strong></td>' +
                    '<td>' + _esc(r.partName || '-') + '</td>' +
                    '<td>' + _esc(r.color || '-') + '</td>' +
                    '<td style="text-align:right;font-weight:700;">' + _fmt(r.planQty) + '</td>' +
                    '<td style="text-align:center;">' + (bomOk
                        ? '<span style="color:#059669;font-weight:700;">' + bom.length + '종</span>'
                        : '<span style="color:#dc2626;">미연결</span>') + '</td>' +
                    '<td><span style="font-size:0.72rem;color:var(--text-muted);">소요량 계산 준비중</span></td>' +
                '</tr>';
            }).join('') +
            '</tbody></table></div>';
    }

    function _renderDemandTable(demandRows) {
        if (!demandRows.length) {
            return '<div style="padding:36px;text-align:center;color:var(--text-muted);line-height:1.6;">' +
                '집계할 도료 소요가 없습니다.<br>' +
                '<span style="font-size:0.82rem;">영업계획 품목과 제품 마스터 도료 BOM이 연결되면 표시됩니다.</span>' +
            '</div>';
        }
        return '<div class="data-table-wrapper" style="overflow-x:auto;">' +
            '<table class="data-table data-table--content">' +
            '<thead><tr>' +
                '<th>구매처</th><th>도료명</th><th>종류</th><th>역할</th>' +
                '<th style="text-align:right;">연결 계획수량</th>' +
                '<th style="text-align:right;">필요량 (g)</th>' +
                '<th style="text-align:right;">필요 (캔)</th>' +
                '<th style="text-align:right;">현재재고 (캔)</th>' +
                '<th style="text-align:right;">부족 (캔)</th>' +
            '</tr></thead><tbody>' +
            demandRows.map(function (r) {
                return '<tr>' +
                    '<td>' + _esc(r.supplier || '-') + '</td>' +
                    '<td><strong>' + _esc(r.name) + '</strong></td>' +
                    '<td>' + _esc(r.paintType || '-') + '</td>' +
                    '<td style="font-size:0.78rem;">' + _esc(r.roles || '-') + '</td>' +
                    '<td style="text-align:right;">' + _fmt(r.linkedPlanQty) + '</td>' +
                    '<td style="text-align:right;color:var(--text-muted);">-</td>' +
                    '<td style="text-align:right;color:var(--text-muted);">-</td>' +
                    '<td style="text-align:right;font-weight:700;color:var(--accent-blue);">' + _fmt(r.stockCans) + '</td>' +
                    '<td style="text-align:right;color:var(--text-muted);">-</td>' +
                '</tr>';
            }).join('') +
            '</tbody></table></div>' +
            '<p style="margin:10px 0 0;font-size:0.78rem;color:var(--text-muted);">' +
                '※ 필요량(g)·필요 캔·부족량은 개당 도료 소요량 기준 연동 후 계산됩니다. 현재는 재고만 표시합니다.' +
            '</p>';
    }

    function _renderOrderTable(demandRows) {
        // 부족 계산 미구현 → 발주 후보 틀만
        return '<div style="padding:28px 20px;border:1px dashed var(--border-color);border-radius:12px;background:var(--bg-secondary);">' +
            '<div style="display:flex;align-items:flex-start;gap:12px;">' +
                '<span class="material-symbols-outlined" style="color:#d97706;font-size:28px;">pending</span>' +
                '<div>' +
                    '<div style="font-weight:700;margin-bottom:6px;">발주 후보 목록 (준비중)</div>' +
                    '<div style="font-size:0.85rem;color:var(--text-secondary);line-height:1.55;">' +
                        '부족량(캔) = 필요 캔 − 현재재고 로 계산되면, 부족 &gt; 0 인 도료가 이 탭에 표시됩니다.<br>' +
                        '연동 예정: 영업계획 · 제품 도료 BOM · 개당 소요량(g) · 포장용량(KG) · 도료 창고 재고' +
                    '</div>' +
                    '<div style="margin-top:10px;font-size:0.78rem;color:var(--text-muted);">' +
                        '현재 연결 가능 도료 ' + _fmt(demandRows.length) + '종 · 재고 데이터 읽기 가능' +
                    '</div>' +
                '</div>' +
            '</div>' +
        '</div>';
    }

    function _readFilters() {
        const start = document.getElementById('pdpStart')?.value || _today();
        const end = document.getElementById('pdpEnd')?.value || _addDays(start, 30);
        const car = document.getElementById('pdpCarFilter')?.value || '';
        return { start, end, car };
    }

    function _carOptions(selected) {
        const cars = [...new Set((Storage.getAll(PRODUCTS_STORE) || []).map(p => p.carModel).filter(Boolean))];
        if (typeof UIUtils !== 'undefined' && UIUtils.sortCarModels) {
            UIUtils.sortCarModels(cars);
        } else {
            cars.sort((a, b) => a.localeCompare(b, 'ko'));
        }
        return '<option value="">전체 차종</option>' +
            cars.map(c => '<option value="' + _esc(c) + '"' + (c === selected ? ' selected' : '') + '>' + _esc(c) + '</option>').join('');
    }

    function refresh() {
        const body = document.getElementById('pdpBody');
        if (!body) return;
        const f = _readFilters();
        const planRows = _loadSalesPlanRows(f.start, f.end, f.car);
        const demandRows = _buildDemandRows(planRows);
        const planQtySum = planRows.reduce((s, r) => s + r.planQty, 0);
        const stockLinked = demandRows.reduce((s, r) => s + r.stockCans, 0);

        const kpiHtml =
            '<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:14px;">' +
                _kpi('event_note', '#2563eb', '영업계획 품목', _fmt(planRows.length) + '건', '기간 내 차종·품명·컬러 집계') +
                _kpi('inventory_2', '#059669', '계획 수량 합계', _fmt(planQtySum) + ' EA', '영업계획 수량 (미완성 시 0)') +
                _kpi('palette', '#7c3aed', '연결 도료', _fmt(demandRows.length) + '종', '제품 BOM 기준') +
                _kpi('warehouse', '#d97706', '연결 도료 재고', _fmt(stockLinked) + ' 캔', '부족량 계산은 준비중') +
            '</div>';

        let tableHtml = '';
        if (_activeTab === 'plan') tableHtml = _renderPlanTable(planRows);
        else if (_activeTab === 'demand') tableHtml = _renderDemandTable(demandRows);
        else tableHtml = _renderOrderTable(demandRows);

        body.innerHTML = kpiHtml +
            '<div style="display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap;">' +
                _tabBtn('plan', '① 영업계획 기준') +
                _tabBtn('demand', '② 도료 소요·재고') +
                _tabBtn('order', '③ 발주 후보') +
            '</div>' +
            '<div class="card"><div class="card-body" style="padding:12px;">' + tableHtml + '</div></div>';
    }

    function switchTab(tab) {
        _activeTab = tab || 'plan';
        refresh();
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
                    '<strong style="color:var(--accent-blue);">도료 소요계획</strong> — 영업계획(차종·품명·컬러·수량)에 맞춰 도료 필요량을 산출하고, ' +
                    '현재 재고 대비 부족량·발주 후보를 보여 주는 화면입니다.<br>' +
                    '<span style="color:#d97706;font-weight:600;">현재 영업계획·개당 소요량 연동이 미완성이므로 화면 틀만 제공됩니다.</span> ' +
                    '재고 조회와 제품 BOM 연결 구조는 미리 반영해 두었습니다.' +
                '</div>' +
                '<div class="filter-bar" style="flex-wrap:wrap;gap:10px;align-items:flex-end;">' +
                    '<div class="form-group"><label class="form-label">시작일</label>' +
                        '<input type="date" class="form-input" id="pdpStart" value="' + start + '"></div>' +
                    '<div class="form-group"><label class="form-label">종료일</label>' +
                        '<input type="date" class="form-input" id="pdpEnd" value="' + end + '"></div>' +
                    '<div class="form-group"><label class="form-label">차종</label>' +
                        '<select class="form-select" id="pdpCarFilter">' + _carOptions('') + '</select></div>' +
                    '<div class="form-group" style="align-self:flex-end;">' +
                        '<button class="btn btn-outline" onclick="PaintDemandPlanModule.refresh()">' +
                            '<span class="material-symbols-outlined">search</span> 조회</button></div>' +
                    '<div class="form-group" style="align-self:flex-end;margin-left:auto;">' +
                        '<button class="btn btn-outline" onclick="Router.navigate(\'sales-delivery-plan\')">' +
                            '<span class="material-symbols-outlined">sell</span> 영업 계획</button></div>' +
                '</div>' +
                '<div id="pdpBody"></div>' +
            '</div>';

        _activeTab = 'plan';
        refresh();
    }

    return {
        render,
        refresh,
        switchTab,
        estimate,
        renderEstimate
    };
})();
