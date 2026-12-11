/**
 * 도료 사용 분석 (paint-usage-analysis)
 * ------------------------------------------------------------------
 * 근거 데이터: 배합작업(PaintMixModule) 도료사용 등록 기록
 *   - 스토어 prod_conditions 중 _docKind === 'paint_mix'
 *   - 기록 필드: date, line, carModel, partName, color, productionQty, workId, usages[]
 *   - usages[]: paintName, role, residualUseG, warehouseUseG, usageG
 * 개당 사용량: 전체 이력에서 생산수량이 있는 배합 기록만으로 (사용량 합 ÷ 생산수량 합) 가중 평균.
 *   단, 같은 품목·도장 구분의 중앙값보다 지나치게 많이/적게 쓴 배합(이상치)은 평균에서 뺀다 (_markOutliers)
 * 경화제·희석제는 기본 제외(배합 이력 화면과 동일 기준), 옵션으로 포함 가능
 * 하도/상도/클리어 판별: ① usage.paintSpec(Primer=하도, Color=상도, Clear=클리어)
 *   ② 도료명 표기 '(하도)'/'(상도)'/CLEAR·클리어 ③ 도료 마스터 paintSpec(공용 제외) ④ 미분류
 *   (도료 마스터의 '공용' 도료는 배합 건마다 쓰인 공정이 다르므로 usage 값이 우선)
 */
var PaintUsageAnalysisModule = (function () {
    const DOC_KIND = 'paint_mix';
    const NO_LINE = '미지정';
    const LINE_COLORS = { A: '#3b82f6', B: '#10b981' };
    const _lineColor = l => LINE_COLORS[l] || '#94a3b8';
    const _lineLabel = l => (l === NO_LINE ? NO_LINE : l + ' 라인');
    const _lineOrder = l => (l === 'A' ? 0 : l === 'B' ? 1 : 2);
    const COATS = ['하도', '상도', '클리어', '미분류'];
    const COAT_COLORS = { '하도': '#d97706', '상도': '#2563eb', '클리어': '#0891b2', '미분류': '#94a3b8' };
    const MIN_SAMPLES = 3;   // 기준 설정용 최소 표본(배합 건수)
    const OUT_LOW = 0.5, OUT_HIGH = 2;   // 개당 사용량이 중앙값의 이 배수를 벗어나면 이상치
    const OUT_TEXT = '중앙값의 절반 미만이거나 2배 초과';

    let _last = null;   // 마지막 집계 결과 (CSV 내보내기용)

    const _esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const _fmt = n => UIUtils.formatNumber(Math.round((Number(n) || 0) * 10) / 10);
    const _fmt2 = n => (Number.isFinite(n) ? (Math.round(n * 100) / 100).toLocaleString('ko-KR') : '-');

    function _store(key) { return (typeof DB !== 'undefined' && DB.STORES && DB.STORES[key]) || ''; }
    function _mixes() {
        return (Storage.getAll(_store('PROD_CONDITIONS')) || []).filter(d => d && d._docKind === DOC_KIND);
    }
    function _lineCode(v) {
        const m = String(v || '').trim().match(/([AB])\s*$/i);
        return m ? m[1].toUpperCase() : '';
    }
    function _usageG(u) {
        const r = Number(u.residualUseG), w = Number(u.warehouseUseG);
        if (Number.isFinite(r) || Number.isFinite(w)) return (Number(u.residualUseG) || 0) + (Number(u.warehouseUseG) || 0);
        return Number(u.usageG) || 0;
    }
    function _specToCoat(v) {
        const t = String(v || '').trim().toLowerCase();
        if (!t) return '';
        if (t === 'primer' || t.includes('하도') || t.includes('primer')) return '하도';
        if (t === 'clear' || t.includes('클리어') || t.includes('clear')) return '클리어';
        if (t === 'color' || t === 'base' || t.includes('상도') || t.includes('color')) return '상도';
        return '';
    }
    /** 사용 내역의 도장 구분 (하도/상도/클리어/미분류) */
    function _coatOf(u, matMap) {
        const bySpec = _specToCoat(u.paintSpec);
        if (bySpec) return bySpec;
        const name = String(u.paintName || '');
        if (/\(\s*하도\s*\)|하도/.test(name)) return '하도';
        if (/\(\s*상도\s*\)|상도/.test(name)) return '상도';
        if (/clear|클리어/i.test(name)) return '클리어';
        const mat = matMap && u.materialId ? matMap.get(u.materialId) : null;
        const byMat = mat ? _specToCoat(mat.paintSpec) : '';
        return byMat || '미분류';
    }
    function _median(arr) {
        if (!arr.length) return null;
        const a = arr.slice().sort((x, y) => x - y), h = Math.floor(a.length / 2);
        return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2;
    }
    function _isSubRole(u) { return u.role === '경화제' || u.role === '희석제'; }
    function _dateOf(m) { return String(m.date || '').split(' ')[0].split('T')[0]; }

    /* ───────────── 화면 ───────────── */
    function render(container) {
        const mixes = _mixes();
        const cars = [...new Set(mixes.map(m => String(m.carModel || '').trim()).filter(Boolean))];
        const carList = (UIUtils.sortCarModels ? UIUtils.sortCarModels(cars) : cars.sort());
        const paints = [...new Set(mixes.flatMap(m => (m.usages || []).map(u => String(u.paintName || '').trim())).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'ko'));

        container.innerHTML = `
        <div class="fade-in-up pua-page">
            <div class="filter-bar" style="flex-wrap:wrap;gap:10px;margin-bottom:14px;align-items:flex-end;">
                <div class="form-group"><label class="form-label" style="white-space:nowrap;">라인</label>
                    <select class="form-select" id="puaLine" onchange="PaintUsageAnalysisModule.refresh()">
                        <option value="">전체</option><option value="A">A 라인</option><option value="B">B 라인</option>
                    </select></div>
                <div class="form-group"><label class="form-label" style="white-space:nowrap;">차종</label>
                    <select class="form-select" id="puaCar" onchange="PaintUsageAnalysisModule.refresh()">
                        <option value="">전체</option>${carList.map(c => `<option value="${_esc(c)}">${_esc(c)}</option>`).join('')}
                    </select></div>
                <div class="form-group"><label class="form-label" style="white-space:nowrap;">도료</label>
                    <select class="form-select" id="puaPaint" onchange="PaintUsageAnalysisModule.refresh()" style="min-width:180px;">
                        <option value="">전체</option>${paints.map(p => `<option value="${_esc(p)}">${_esc(p)}</option>`).join('')}
                    </select></div>
                <div class="form-group" style="display:flex;align-items:center;gap:6px;white-space:nowrap;padding-bottom:8px;">
                    <input type="checkbox" id="puaSub" onchange="PaintUsageAnalysisModule.refresh()">
                    <label for="puaSub" style="font-size:0.85rem;">경화제·희석제 포함</label>
                </div>
                <div class="form-group" style="display:flex;gap:6px;">
                    <button class="btn btn-outline" onclick="PaintUsageAnalysisModule.refresh()"><span class="material-symbols-outlined">search</span> 조회</button>
                    <button class="btn btn-outline" onclick="PaintUsageAnalysisModule.exportCsv()"><span class="material-symbols-outlined">download</span> 엑셀(CSV)</button>
                </div>
            </div>
            <div style="font-size:0.78rem;color:var(--text-muted);margin:-6px 0 12px;">
                근거: 배합작업 도료사용 등록 전체 이력 · 사용량 = 잔량 사용 + 창고 출고 사용(g) · 개당 평균 = 생산수량이 있는 배합 기록의 사용량 합 ÷ 생산수량 합
                · 같은 품목·도장 구분에서 개당 사용량이 ${OUT_TEXT}인 배합은 평균에서 제외 (배합 ${MIN_SAMPLES}건 이상일 때)
            </div>
            <div id="puaCoatStd" style="margin-bottom:14px;"></div>
            <div class="stat-cards" id="puaStats" style="margin-bottom:14px;"></div>

            <div id="puaTables"></div>
        </div>`;
        refresh();
    }

    /* ───────────── 집계 ───────────── */
    function _filters() {
        const v = id => (document.getElementById(id) || {}).value || '';
        return {
            line: v('puaLine'), car: v('puaCar'), paint: v('puaPaint'),
            includeSub: !!(document.getElementById('puaSub') || {}).checked
        };
    }

    function _collect(f) {
        const workStore = _store('PAINTING_WORK');
        const matMap = new Map((Storage.getAll(_store('PAINT_MATERIALS')) || []).map(x => [x.id, x]));
        const rows = [];
        _mixes().forEach(m => {
            const date = _dateOf(m);
            if (!date) return;
            const line = _lineCode(m.line);
            if (f.line && line !== f.line) return;
            const car = String(m.carModel || '').trim();
            if (f.car && car !== f.car) return;
            const usages = (m.usages || [])
                .filter(u => f.includeSub || !_isSubRole(u))
                .filter(u => !f.paint || String(u.paintName || '').trim() === f.paint)
                .map(u => ({ materialId: u.materialId || '', paintName: String(u.paintName || '').trim() || '(미지정)', role: u.role || '', coat: _coatOf(u, matMap), g: _usageG(u) }))
                .filter(u => u.g > 0);
            const totalG = usages.reduce((s, u) => s + u.g, 0);
            if (totalG <= 0) return;
            const work = m.workId && workStore ? Storage.getById(workStore, m.workId) : null;
            const qty = Number(m.productionQty) || Number(work && work.productionQty) || 0;
            rows.push({
                id: m.id, date, line: line || NO_LINE, car: car || '(미지정)',
                part: String(m.partName || '').trim() || '(미지정)', color: String(m.color || '').trim(),
                qty, totalG, usages
            });
        });
        _markOutliers(rows);
        return rows;
    }

    // 이상치 판정 단위: 구분을 아는 도료는 도장 구분, 모르는 도료는 도료 단위
    const _rateKey = u => (u.coat !== '미분류' ? 'coat:' + u.coat : 'mat:' + u.materialId);

    /** 같은 라인·차종·품명·컬러·구분의 배합들 중 개당 사용량이 중앙값에서 크게 벗어난 것에 u.out 표시.
     *  표본이 MIN_SAMPLES 건 미만이면 어느 쪽이 정상인지 알 수 없으므로 제외하지 않는다.
     *  r.out = 그 배합에 이상치 구분이 하나라도 있음 (배합 전체 합계의 개당 평균에서 제외) */
    function _markOutliers(rows) {
        const groups = new Map();
        rows.forEach(r => {
            if (!(r.qty > 0)) return;
            const inRow = new Map();
            r.usages.forEach(u => {
                const k = _rateKey(u);
                if (!inRow.has(k)) inRow.set(k, []);
                inRow.get(k).push(u);
            });
            inRow.forEach((list, k) => {
                const key = [r.line, r.car, r.part, r.color, k].join('|');
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key).push({ r, list, perEa: list.reduce((s, u) => s + u.g, 0) / r.qty });
            });
        });
        groups.forEach(samples => {
            if (samples.length < MIN_SAMPLES) return;
            const med = _median(samples.map(x => x.perEa));
            samples.forEach(x => {
                if (x.perEa >= med * OUT_LOW && x.perEa <= med * OUT_HIGH) return;
                x.list.forEach(u => { u.out = true; });
                x.r.out = true;
            });
        });
    }

    function _group(rows, keyFn, labelFn) {
        const map = new Map();
        rows.forEach(r => {
            const k = keyFn(r);
            if (k == null) return;
            let g = map.get(k);
            if (!g) { g = { key: k, label: labelFn ? labelFn(r, k) : k, count: 0, totalG: 0, qty: 0, gWithQty: 0 }; map.set(k, g); }
            g.count++;
            g.totalG += r.totalG;
            if (r.qty > 0 && !r.out) { g.qty += r.qty; g.gWithQty += r.totalG; }
        });
        return [...map.values()].map(g => Object.assign(g, {
            avgPerMix: g.count ? g.totalG / g.count : 0,
            perEa: g.qty ? g.gWithQty / g.qty : null
        }));
    }

    function _paintGroup(rows) {
        const map = new Map();
        rows.forEach(r => {
            // 한 배합에서 같은 도료를 LOT별로 나눠 저장하므로, 배합 건 단위로 먼저 합친다 (횟수·생산수량 중복 합산 방지)
            const inRow = new Map();
            r.usages.forEach(u => {
                const k = u.paintName + '|' + u.role + '|' + u.coat;
                const x = inRow.get(k);
                if (x) x.g += u.g; else inRow.set(k, { paintName: u.paintName, role: u.role, coat: u.coat, g: u.g, out: u.out });
            });
            inRow.forEach((u, k) => {
                let g = map.get(k);
                if (!g) { g = { key: k, label: u.paintName, role: u.role, coat: u.coat, count: 0, totalG: 0, qty: 0, gWithQty: 0 }; map.set(k, g); }
                g.count++;
                g.totalG += u.g;
                if (r.qty > 0 && !u.out) { g.qty += r.qty; g.gWithQty += u.g; }
            });
        });
        return [...map.values()].map(g => Object.assign(g, {
            avgPerMix: g.count ? g.totalG / g.count : 0,
            perEa: g.qty ? g.gWithQty / g.qty : null
        })).sort((a, b) => b.totalG - a.totalG);
    }

    /** 품목(라인+차종+품명+컬러) × 도장 구분(하도/상도/클리어) 사용 기준 집계
     *  개당 평균 = Σ사용량 ÷ Σ생산수량 (생산수량 있는 건만), 최소·중앙·최대 = 배합 건별 개당 사용량 */
    function _coatStd(rows) {
        // 한 배합의 구분별 합계를 누적한다. 이상치는 횟수·사용량에는 남기고 개당 평균에서만 뺀다.
        const addSample = (st, r, c, g) => {
            st.count++;
            st.totalG += g;
            if (!(r.qty > 0)) return;
            st.perEaList.push(g / r.qty);
            if (r.usages.some(u => u.coat === c && u.out)) { st.excluded++; return; }
            st.qty += r.qty; st.gWithQty += g;
        };
        const newStat = extra => Object.assign({ count: 0, excluded: 0, totalG: 0, qty: 0, gWithQty: 0, perEaList: [] }, extra);
        const map = new Map();
        rows.forEach(r => {
            const key = [r.line, r.car, r.part, r.color].join('|');
            let it = map.get(key);
            if (!it) { it = { key, label: { line: r.line, car: r.car, part: r.part, color: r.color }, coats: {} }; map.set(key, it); }
            const byCoat = {};
            r.usages.forEach(u => { byCoat[u.coat] = (byCoat[u.coat] || 0) + u.g; });
            Object.keys(byCoat).forEach(c => {
                const g = byCoat[c];
                if (!(g > 0)) return;
                const st = it.coats[c] || (it.coats[c] = newStat());
                addSample(st, r, c, g);
            });
        });
        // 라인 × 구분 소계 — 생산수량은 해당 구분이 쓰인 배합 건마다 1회만 더한다 (하도·상도 중복 합산 없음)
        const lineCoat = new Map();
        rows.forEach(r => {
            const byCoat = {};
            r.usages.forEach(u => { byCoat[u.coat] = (byCoat[u.coat] || 0) + u.g; });
            Object.keys(byCoat).forEach(c => {
                const g = byCoat[c];
                if (!(g > 0)) return;
                const k = r.line + '|' + c;
                const st = lineCoat.get(k) || newStat({ line: r.line, coat: c });
                lineCoat.set(k, st);
                addSample(st, r, c, g);
            });
        });
        const _fin = st => {
            st.avgPerMix = st.count ? st.totalG / st.count : 0;
            st.perEa = st.qty ? st.gWithQty / st.qty : null;
            st.min = st.perEaList.length ? Math.min(...st.perEaList) : null;
            st.max = st.perEaList.length ? Math.max(...st.perEaList) : null;
            st.median = _median(st.perEaList);
            st.lowSample = st.count - st.excluded < MIN_SAMPLES;
        };
        lineCoat.forEach(_fin);
        const items = [...map.values()];
        items.forEach(it => Object.values(it.coats).forEach(st => {
            _fin(st);
        }));
        items.sort((a, b) => _lineOrder(a.label.line) - _lineOrder(b.label.line)
            || a.label.car.localeCompare(b.label.car, 'ko')
            || a.label.part.localeCompare(b.label.part, 'ko')
            || a.label.color.localeCompare(b.label.color, 'ko'));
        // 차종 × 구분 — 라인 × 구분과 같은 방식 (생산수량은 배합 건마다 1회)
        const carCoat = new Map();
        rows.forEach(r => {
            const byCoat = {};
            r.usages.forEach(u => { byCoat[u.coat] = (byCoat[u.coat] || 0) + u.g; });
            Object.keys(byCoat).forEach(c => {
                const g = byCoat[c];
                if (!(g > 0)) return;
                const k = r.car + '|' + c;
                const st = carCoat.get(k) || newStat({ car: r.car, coat: c });
                carCoat.set(k, st);
                addSample(st, r, c, g);
            });
        });
        carCoat.forEach(_fin);
        const coats = COATS.filter(c => items.some(it => it.coats[c]));
        return { items, coats, lineCoat, carCoat };
    }

    /** 도료사용등록·실적 표 참고용 개당 평균(g/ea) — 이 분석 화면의 "품목별 하도·상도 사용 기준"과 같은 값.
     *  같은 라인·차종·품명·컬러의 전체 이력을 도장 구분별로 (이상치 제외) 사용량 합 ÷ 생산수량 합.
     *  구분을 알 수 없는 도료는 도료 단위로 계산한다. */
    // 목록처럼 여러 건을 계산할 때는 collectRateRows() 결과를 rows 로 넘겨 재집계를 피한다.
    function collectRateRows() { return _collect({ includeSub: false }); }

    function getUsageRates(target, rows) {
        const t = target || {};
        const line = _lineCode(t.line) || NO_LINE;
        const car = String(t.carModel || '').trim();
        const part = String(t.partName || '').trim();
        const color = String(t.color || '').trim();
        const stats = new Map();
        if (car && part) {
            (rows || collectRateRows()).forEach(r => {
                if (!(r.qty > 0)) return;
                if (r.line !== line || r.car !== car || r.part !== part || r.color !== color) return;
                const sums = new Map();
                r.usages.forEach(u => {
                    const k = _rateKey(u);
                    const x = sums.get(k) || { g: 0, out: false };
                    x.g += u.g; x.out = x.out || !!u.out;
                    sums.set(k, x);
                });
                sums.forEach((x, k) => {
                    const st = stats.get(k) || { g: 0, qty: 0, count: 0, excluded: 0 };
                    stats.set(k, st);
                    if (x.out) { st.excluded++; return; }
                    st.g += x.g; st.qty += r.qty; st.count++;
                });
            });
        }
        const matMap = new Map((Storage.getAll(_store('PAINT_MATERIALS')) || []).map(x => [x.id, x]));
        return {
            find(u) {
                const coat = _coatOf(u, matMap);
                const st = stats.get(_rateKey({ coat, materialId: u.materialId }));
                if (!st || !st.count) return null;
                return {
                    perEa: st.g / st.qty, count: st.count, excluded: st.excluded, lowSample: st.count < MIN_SAMPLES,
                    coat: coat !== '미분류' ? coat : '',
                    period: st.excluded ? `전체 이력, 이상치 ${st.excluded}건 제외` : '전체 이력'
                };
            }
        };
    }

    function refresh() {
        const f = _filters();
        const rows = _collect(f);
        const byCar = _group(rows, r => r.car).sort((a, b) => b.totalG - a.totalG);
        const byLine = _group(rows, r => r.line).sort((a, b) => _lineOrder(a.key) - _lineOrder(b.key));
        const byPaint = _paintGroup(rows);
        const coatStd = _coatStd(rows);
        _last = { f, rows, byCar, byLine, byPaint, coatStd };
        _renderCoatStd(coatStd, rows, byLine);

        _renderStats(rows);
        _renderTables(_last);
    }

    function _renderStats(rows) {
        const el = document.getElementById('puaStats');
        if (!el) return;
        const totalG = rows.reduce((s, r) => s + r.totalG, 0);
        const withQty = rows.filter(r => r.qty > 0 && !r.out);
        const qty = withQty.reduce((s, r) => s + r.qty, 0);
        const gq = withQty.reduce((s, r) => s + r.totalG, 0);
        const days = new Set(rows.map(r => r.date)).size;
        el.innerHTML = `
            <div class="stat-card blue"><div class="stat-card-value">${UIUtils.formatNumber(rows.length)}</div><div class="stat-card-label">배합 횟수</div></div>
            <div class="stat-card green"><div class="stat-card-value">${_fmt(totalG / 1000)}kg</div><div class="stat-card-label">총 사용량</div></div>
            <div class="stat-card purple"><div class="stat-card-value">${rows.length ? _fmt(totalG / rows.length) : 0}g</div><div class="stat-card-label">배합 1회 평균</div></div>
            <div class="stat-card orange"><div class="stat-card-value">${qty ? _fmt2(gq / qty) : '-'}g</div><div class="stat-card-label">생산 개당 평균 (${UIUtils.formatNumber(qty)}ea)</div></div>
            <div class="stat-card blue"><div class="stat-card-value">${days ? _fmt(totalG / days / 1000) : 0}kg</div><div class="stat-card-label">작업일 평균 (${days}일)</div></div>`;
    }

    /* ───────────── 표 ───────────── */
    const TH = 'white-space:nowrap;padding:8px 10px;';
    const TD = 'white-space:nowrap;padding:6px 10px;';
    const TDR = TD + 'text-align:right;';

    // LOT 크기(생산수량)별 예상 사용량 = 개당 평균(g/ea) × LOT 수량
    const LOT_SIZES = [500, 1000, 2000, 3000, 5000];
    const _lotCells = g => LOT_SIZES.map((n, i) => `<td style="${TDR}${i === 0 ? 'border-left:2px solid var(--border-color);' : ''}">${g.perEa != null ? UIUtils.formatNumber(Math.round(g.perEa * n)) : '-'}</td>`).join('');
    const LOT_TH = LOT_SIZES.map((n, i) => `<th style="${TH}text-align:right;${i === 0 ? 'border-left:2px solid var(--border-color);' : ''}">${UIUtils.formatNumber(n)}개당(g)</th>`).join('');

    function _metricCells(g) {
        return `<td style="${TDR}">${UIUtils.formatNumber(g.count)}</td>
            <td style="${TDR}font-weight:700;">${_fmt(g.totalG)}</td>
            <td style="${TDR}">${_fmt(g.avgPerMix)}</td>
            <td style="${TDR}">${g.qty ? UIUtils.formatNumber(g.qty) : '-'}</td>
            <td style="${TDR}color:var(--accent-blue);font-weight:700;">${g.perEa != null ? _fmt2(g.perEa) : '-'}</td>${_lotCells(g)}`;
    }
    const METRIC_TH = `<th style="${TH}text-align:right;">배합 횟수</th><th style="${TH}text-align:right;">합계(g)</th>
        <th style="${TH}text-align:right;">1회 평균(g)</th><th style="${TH}text-align:right;">생산수량(ea)</th><th style="${TH}text-align:right;">개당 평균(g/ea)</th>${LOT_TH}`;

    function _tableCard(icon, title, headHtml, bodyHtml, colspan) {
        return `<div class="card" style="margin-bottom:14px;">
            <div class="card-header"><h4><span class="material-symbols-outlined">${icon}</span> ${title}</h4></div>
            <div class="card-body" style="padding:0;"><div class="data-table-wrapper" style="overflow-x:auto;">
                <table class="data-table data-table--content" style="width:100%;min-width:max-content;table-layout:auto;border-collapse:collapse;">
                    <thead><tr>${headHtml}</tr></thead>
                    <tbody>${bodyHtml || `<tr><td colspan="${colspan}" style="text-align:center;padding:24px;color:var(--text-muted);">데이터가 없습니다.</td></tr>`}</tbody>
                </table></div></div></div>`;
    }

    function _renderTables(d) {
        const el = document.getElementById('puaTables');
        if (!el) return;
        const cs = d.coatStd;
        // 그룹(차종/라인) 안에서 구분별 행 + 합계 행. 합계의 생산수량은 배합 건마다 1회만 더한 값(그룹 전체 집계)
        const coatRows = (list, coatMap, labelFn, colorFn) => list.map(g => {
            const sts = cs.coats.map(c => coatMap.get(g.key + '|' + c)).filter(Boolean);
            const rs = ` rowspan="${sts.length + 1}"`;
            const color = colorFn ? colorFn(g) : 'inherit';
            return sts.map((st, i) => `<tr>` +
                (i === 0 ? `<td${rs} style="${TD}font-weight:700;vertical-align:middle;color:${color};border-bottom:2px solid var(--border-color);">${_esc(labelFn ? labelFn(g) : g.label)}</td>` : '') +
                `<td style="${TD}">${_coatBadge(st.coat)}</td>${_coatCells(st, st.coat, false)}</tr>`).join('') +
                `<tr style="background:var(--bg-secondary);border-bottom:2px solid var(--border-color);">` +
                (sts.length ? '' : `<td style="${TD}font-weight:700;color:${color};">${_esc(labelFn ? labelFn(g) : g.label)}</td>`) +
                `<td style="${TD}font-weight:700;">합계</td>${_totalCells(g)}</tr>`;
        }).join('');
        const GROUP_TH = (h) => `<th style="${TH}">${h}</th><th style="${TH}">구분</th>${COAT_TH}`;

        // 하도·상도(·클리어)를 열 그룹으로 가로 나열 — 그룹(차종/라인)당 1행
        const pivotHead = (h) => {
            const bl = 'border-left:2px solid var(--border-color);';
            const grp = cs.coats.map(c => `<th colspan="8" style="${TH}text-align:center;color:#fff;background:${COAT_COLORS[c] || '#94a3b8'};${bl}">${_esc(c)}</th>`).join('') +
                `<th colspan="5" style="${TH}text-align:center;${bl}">합계</th>`;
            const subTh = cs.coats.map(() => ['배합 횟수', '합계(g)', '1회 평균(g)', '생산수량(ea)', '개당 평균(g/개)', '최소', '중앙값', '최대']
                .map((t, i) => `<th style="${TH}text-align:right;${i === 0 ? bl : ''}">${t}</th>`).join('')).join('') +
                ['배합 횟수', '합계(g)', '1회 평균(g)', '생산수량(ea)', '개당 평균(g/개)']
                    .map((t, i) => `<th style="${TH}text-align:right;${i === 0 ? bl : ''}">${t}</th>`).join('');
            return `<th rowspan="2" style="${TH}vertical-align:middle;">${h}</th>${grp}</tr><tr>${subTh}`;
        };
        const pivotRows = (list, coatMap, labelFn, colorFn) => list.map(g => {
            const bl = 'border-left:2px solid var(--border-color);';
            const color = colorFn ? colorFn(g) : 'inherit';
            const cells = cs.coats.map(c => {
                const st = coatMap.get(g.key + '|' + c);
                if (!st) return `<td style="${TDR}color:var(--text-muted);${bl}">-</td>` + `<td style="${TDR}color:var(--text-muted);">-</td>`.repeat(7);
                return _coatCells(st, c, false).replace('<td style="', `<td style="${bl}`);
            }).join('');
            const tot = _totalCells(g).split('<td style="').slice(1, 6).map(s => '<td style="' + s).join('')
                .replace('<td style="', `<td style="${bl}`);
            return `<tr style="border-bottom:1px solid var(--border-color);"><td style="${TD}font-weight:700;color:${color};">${_esc(labelFn ? labelFn(g) : g.label)}</td>${cells}${tot}</tr>`;
        }).join('');
        const pivotCols = 2 + cs.coats.length * 8 + 4;

        const paintRows = d.byPaint.map(g => `<tr>
            <td style="${TD}font-weight:600;">${_esc(g.label)}</td>
            <td style="${TD}font-weight:600;color:${COAT_COLORS[g.coat] || 'inherit'};">${_esc(g.coat)}</td>
            <td style="${TD}">${_esc(g.role || '-')}</td>${_metricCells(g)}</tr>`).join('');

        el.innerHTML =
            _tableCard('directions_car', '차종별 사용 평균 (하도·상도)', pivotHead('차종'), pivotRows(d.byCar, cs.carCoat), pivotCols) +
            _tableCard('linear_scale', '라인별 사용 평균 (하도·상도)', pivotHead('라인'),
                pivotRows(d.byLine, cs.lineCoat, g => _lineLabel(g.label), g => _lineColor(g.key)), pivotCols) +
            _tableCard('format_color_fill', '도료별 사용 평균', `<th style="${TH}">도료</th><th style="${TH}">도장 구분</th><th style="${TH}">역할</th>${METRIC_TH}`, paintRows, 8 + LOT_SIZES.length);
    }

    /* ───────────── 품목별 하도·상도 사용 기준 (주요 섹션) ─────────────
     * 행: 라인 → 차종 → 품명 → 컬러 → 구분(하도/상도/클리어). 라인 끝에 구분별 소계 + 라인 합계 */
    function _coatCells(st, c, strong) {
        const low = st.lowSample ? ` <span style="font-size:0.7rem;font-weight:600;color:#b45309;background:#fef3c7;border-radius:4px;padding:1px 5px;">표본 부족</span>` : '';
        const cut = st.excluded ? ` <span style="font-size:0.7rem;color:var(--text-muted);" title="${OUT_TEXT}인 배합은 개당 평균에서 제외">(${st.excluded}건 제외)</span>` : '';
        return `<td style="${TDR}">${UIUtils.formatNumber(st.count)}</td>
            <td style="${TDR}${strong ? 'font-weight:700;' : ''}">${_fmt(st.totalG)}</td>
            <td style="${TDR}">${_fmt(st.avgPerMix)}</td>
            <td style="${TDR}">${st.qty ? UIUtils.formatNumber(st.qty) : '-'}</td>
            <td style="${TDR}font-weight:700;color:${st.lowSample ? 'var(--text-muted)' : COAT_COLORS[c] || 'inherit'};">${st.perEa != null ? _fmt2(st.perEa) : '-'}${cut}${low}</td>
            <td style="${TDR}">${_fmt2(st.min)}</td>
            <td style="${TDR}">${_fmt2(st.median)}</td>
            <td style="${TDR}">${_fmt2(st.max)}</td>`;
    }

    const _coatBadge = c => `<span style="display:inline-block;font-weight:700;color:#fff;background:${COAT_COLORS[c] || '#94a3b8'};border-radius:4px;padding:1px 8px;">${c}</span>`;
    function _totalCells(g) {
        return `<td style="${TDR}">${UIUtils.formatNumber(g.count)}</td>
            <td style="${TDR}font-weight:700;">${_fmt(g.totalG)}</td>
            <td style="${TDR}">${_fmt(g.avgPerMix)}</td>
            <td style="${TDR}">${g.qty ? UIUtils.formatNumber(g.qty) : '-'}</td>
            <td style="${TDR}font-weight:700;">${g.perEa != null ? _fmt2(g.perEa) : '-'}</td>
            <td style="${TDR}color:var(--text-muted);">-</td><td style="${TDR}color:var(--text-muted);">-</td><td style="${TDR}color:var(--text-muted);">-</td>`;
    }
    const COAT_TH = ['배합 횟수', '합계(g)', '1회 평균(g)', '생산수량(ea)', '개당 평균(g/개)', '최소', '중앙값', '최대']
        .map(h => `<th style="${TH}text-align:right;">${h}</th>`).join('');

    /** 라인 1개 분량의 품목×구분 기준 표 (라인 열 없음, 끝에 구분별 소계 + 합계) */
    function _coatStdLineTable(ln, items, d, lineTotal) {
        const PART = 'white-space:normal;word-break:keep-all;min-width:9em;max-width:16em;padding:6px 8px;';
        const head = `<th style="${TH}">차종</th><th style="white-space:nowrap;padding:8px;min-width:9em;">품명</th><th style="${TH}">컬러</th><th style="${TH}">구분</th>${COAT_TH}`;
        let body = '';
        items.forEach(it => {
            const cs = d.coats.filter(c => it.coats[c]);
            cs.forEach((c, ci) => {
                const rs = ` rowspan="${cs.length}"`;
                body += `<tr${ci === cs.length - 1 ? ' style="border-bottom:2px solid var(--border-color);"' : ''}>` +
                    (ci === 0 ? `<td${rs} style="${TD}font-weight:600;vertical-align:middle;">${_esc(it.label.car)}</td>
                        <td${rs} style="${PART}vertical-align:middle;">${_esc(it.label.part)}</td>
                        <td${rs} style="${TD}vertical-align:middle;">${_esc(it.label.color || '-')}</td>` : '') +
                    `<td style="${TD}">${_coatBadge(c)}</td>${_coatCells(it.coats[c], c, false)}</tr>`;
            });
        });
        const subs = d.coats.map(c => d.lineCoat.get(ln + '|' + c)).filter(Boolean);
        subs.forEach((st, si) => {
            body += `<tr style="background:var(--bg-secondary);">` +
                (si === 0 ? `<td colspan="3" rowspan="${subs.length + (lineTotal ? 1 : 0)}" style="${TD}font-weight:700;vertical-align:middle;color:${_lineColor(ln)};">${_esc(_lineLabel(ln))} 소계</td>` : '') +
                `<td style="${TD}">${_coatBadge(st.coat)}</td>${_coatCells(st, st.coat, true)}</tr>`;
        });
        if (lineTotal) {
            body += `<tr style="background:var(--bg-secondary);border-bottom:3px solid var(--border-color);">` +
                (subs.length ? '' : `<td colspan="3" style="${TD}font-weight:700;">${_esc(_lineLabel(ln))}</td>`) +
                `<td style="${TD}font-weight:700;">합계</td>${_totalCells(lineTotal)}</tr>`;
        }
        const empty = `<tr><td colspan="12" style="text-align:center;padding:24px;color:var(--text-muted);">데이터가 없습니다.</td></tr>`;
        return `<div class="pua-std-pane" style="min-width:0;border:1px solid var(--border-color);border-radius:10px;overflow:hidden;">
            <div style="padding:8px 12px;font-weight:800;color:#fff;background:${_lineColor(ln)};">${_esc(_lineLabel(ln))}</div>
            <div class="data-table-wrapper" style="overflow:auto;max-height:75vh;">
                <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">
                    <thead style="position:sticky;top:0;z-index:1;background:var(--bg-primary, #fff);"><tr>${head}</tr></thead>
                    <tbody>${items.length ? body : empty}</tbody>
                </table></div></div>`;
    }

    function _renderCoatStd(d, rows, byLine) {
        const el = document.getElementById('puaCoatStd');
        if (!el) return;
        const unclassified = rows.reduce((n, r) => n + r.usages.filter(u => u.coat === '미분류').length, 0);
        const lineTotals = new Map((byLine || []).map(g => [g.key, g]));
        const itemsOf = ln => d.items.filter(it => it.label.line === ln);
        const note = `개당 평균 = 구분별 사용량 합 ÷ 생산수량 합 (${OUT_TEXT}인 이상치 제외, 괄호는 제외 건수) · 최소/중앙값/최대 = 이상치를 포함한 배합 건별 개당 사용량(g/개) · 제외 후 ${MIN_SAMPLES}건 미만은 '표본 부족'` +
            ` · 합계의 생산수량은 배합 건마다 한 번만 더함(하도·상도 중복 합산 없음)` +
            ` · 구분 판별: 배합 기록의 도료 사양(Primer=하도, Color=상도, Clear=클리어) → 도료명 → 도료 마스터` +
            (unclassified ? ` · <strong style="color:#b45309;">미분류 사용 내역 ${unclassified}건</strong>` : '');
        // 생산수량 입력 오류 의심(배합 1건 100만 개 초과) — 개당 사용량을 왜곡하므로 화면에 알린다
        const suspect = rows.filter(r => r.qty > 1000000);
        const warn = suspect.length ? `<div style="margin:8px 14px 0;padding:8px 12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:0.8rem;">
                <strong>생산수량 확인 필요 ${suspect.length}건</strong> — 개당 사용량이 0에 가깝게 왜곡됩니다. 해당 도장 작업일지의 생산수량을 확인하세요:
                ${suspect.map(r => `${_esc(r.date)} ${_esc(r.line)}라인 ${_esc(r.car)} ${_esc(r.part)} ${_esc(r.color)} (${UIUtils.formatNumber(r.qty)}ea)`).join(' / ')}
            </div>` : '';
        // 왼쪽 A라인 · 오른쪽 B라인 (라인 필터로 한쪽만 고르면 그 라인만), 미지정은 아래에 따로
        const f = _last && _last.f ? _last.f : {};
        const sideLines = ['A', 'B'].filter(l => !f.line || f.line === l);
        const noLineItems = itemsOf(NO_LINE);
        const panes = sideLines.map(l => _coatStdLineTable(l, itemsOf(l), d, lineTotals.get(l))).join('');
        const noLine = noLineItems.length ? `<div style="margin-top:12px;max-width:100%;">${_coatStdLineTable(NO_LINE, noLineItems, d, lineTotals.get(NO_LINE))}</div>` : '';
        el.innerHTML = `<style>
                .pua-std-grid { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; }
                @media (min-width:1400px) { .pua-std-grid.two { grid-template-columns:minmax(0,1fr) minmax(0,1fr); } }
            </style>
            <div class="card" style="border:2px solid #2563eb;">
            <div class="card-header"><h4><span class="material-symbols-outlined">rule</span> 품목별 하도·상도 사용 기준 (개당 사용량)</h4></div>${warn}
            <div style="font-size:0.78rem;color:var(--text-muted);padding:6px 14px 0;">${note}</div>
            <div class="card-body" style="padding:12px;">
                <div class="pua-std-grid${sideLines.length > 1 ? ' two' : ''}">${panes}</div>
                ${noLine}
            </div></div>`;
    }

    /* ───────────── CSV ───────────── */
    function exportCsv() {
        if (!_last || !_last.rows.length) { UIUtils.toast('내보낼 데이터가 없습니다.', 'warning'); return; }
        const d = _last;
        const q = v => String(v ?? '').replace(/"/g, '""');
        const n1 = v => (v == null ? '' : Math.round(v * 10) / 10);
        const n2 = v => (v == null ? '' : Math.round(v * 100) / 100);
        const met = g => [g.count, n1(g.totalG), n1(g.avgPerMix), g.qty || '', n2(g.perEa)];
        const METH = ['배합 횟수', '합계(g)', '1회 평균(g)', '생산수량(ea)', '개당 평균(g/ea)'];
        const out = [];
        const sec = (title, head, list) => { out.push([`[${title}]`]); out.push(head); list.forEach(r => out.push(r)); out.push([]); };

        out.push([`조건: 전체 이력 (개당 평균은 ${OUT_TEXT}인 배합 제외) / 라인 ${d.f.line || '전체'} / 차종 ${d.f.car || '전체'} / 도료 ${d.f.paint || '전체'} / 경화제·희석제 ${d.f.includeSub ? '포함' : '제외'}`]);
        out.push([]);
        const cs = d.coatStd;
        const CH = ['라인', '차종', '품명', '컬러', '구분', '배합 횟수', '합계(g)', '1회 평균(g)', '생산수량(ea)', '개당 평균(g/개)', '최소(g/개)', '중앙값(g/개)', '최대(g/개)', '표본', '이상치 제외(건)'];
        const cv = st => [st.count, n1(st.totalG), n1(st.avgPerMix), st.qty || '', n2(st.perEa), n2(st.min), n2(st.median), n2(st.max), st.lowSample ? '표본 부족' : '', st.excluded || ''];
        const lt = new Map(d.byLine.map(g => [g.key, g]));
        const stdRows = [];
        cs.items.forEach((it, idx) => {
            cs.coats.forEach(c => { if (it.coats[c]) stdRows.push([it.label.line, it.label.car, it.label.part, it.label.color, c, ...cv(it.coats[c])]); });
            const next = cs.items[idx + 1];
            if (!next || next.label.line !== it.label.line) {
                cs.coats.forEach(c => { const st = cs.lineCoat.get(it.label.line + '|' + c); if (st) stdRows.push([`${it.label.line} 소계`, '', '', '', c, ...cv(st)]); });
                const g = lt.get(it.label.line);
                if (g) stdRows.push([`${it.label.line} 합계`, '', '', '', '전체', g.count, n1(g.totalG), n1(g.avgPerMix), g.qty || '', n2(g.perEa), '', '', '', '']);
            }
        });
        sec('품목별 하도·상도 사용 기준', CH, stdRows);
        const GH = ['구분', '배합 횟수', '합계(g)', '1회 평균(g)', '생산수량(ea)', '개당 평균(g/개)', '최소(g/개)', '중앙값(g/개)', '최대(g/개)', '표본', '이상치 제외(건)'];
        const groupRows = (list, coatMap) => {
            const outRows = [];
            list.forEach(g => {
                cs.coats.forEach(c => { const st = coatMap.get(g.key + '|' + c); if (st) outRows.push([g.label, c, ...cv(st)]); });
                outRows.push([g.label, '합계', g.count, n1(g.totalG), n1(g.avgPerMix), g.qty || '', n2(g.perEa), '', '', '', '']);
            });
            return outRows;
        };
        sec('차종별(하도·상도)', ['차종', ...GH], groupRows(d.byCar, cs.carCoat));
        sec('라인별(하도·상도)', ['라인', ...GH], groupRows(d.byLine, cs.lineCoat));
        sec('도료별', ['도료', '도장 구분', '역할', ...METH], d.byPaint.map(g => [g.label, g.coat, g.role, ...met(g)]));
        sec('배합 기록 상세', ['배합일', '라인', '차종', '품명', '컬러', '생산수량(ea)', '사용량(g)', '개당(g/ea)', '사용 도료'],
            d.rows.slice().sort((a, b) => a.date.localeCompare(b.date)).map(r => [
                r.date, r.line, r.car, r.part, r.color, r.qty || '', n1(r.totalG),
                r.qty ? n2(r.totalG / r.qty) : '', r.usages.map(u => `[${u.coat}] ${u.paintName}${u.role ? '(' + u.role + ')' : ''} ${n1(u.g)}g`).join(' / ')
            ]));

        const width = Math.max(...out.map(r => r.length), 1);
        const norm = out.map(r => { const a = r.map(q); while (a.length < width) a.push(''); return a; });
        Storage.exportToCSV(norm[0], norm.slice(1), '도료사용분석');
        UIUtils.toast('내보내기 완료', 'success');
    }

    return { render, init: function () {}, refresh, exportCsv, getUsageRates, collectRateRows };
})();
