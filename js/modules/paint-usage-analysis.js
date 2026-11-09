/**
 * 도료 사용 분석 (paint-usage-analysis)
 * ------------------------------------------------------------------
 * 근거 데이터: 배합작업(PaintMixModule) 도료사용 등록 기록
 *   - 스토어 prod_conditions 중 _docKind === 'paint_mix'
 *   - 기록 필드: date, line, carModel, partName, color, productionQty, workId, usages[]
 *   - usages[]: paintName, role, residualUseG, warehouseUseG, usageG
 * 개당 사용량: 생산수량이 있는 배합 기록만으로 (사용량 합 ÷ 생산수량 합) 가중 평균
 * 경화제·희석제는 기본 제외(배합 이력 화면과 동일 기준), 옵션으로 포함 가능
 */
var PaintUsageAnalysisModule = (function () {
    const DOC_KIND = 'paint_mix';
    const NO_LINE = '미지정';
    const LINE_COLORS = { A: '#3b82f6', B: '#10b981' };
    const _lineColor = l => LINE_COLORS[l] || '#94a3b8';
    const _lineLabel = l => (l === NO_LINE ? NO_LINE : l + ' 라인');
    const _lineOrder = l => (l === 'A' ? 0 : l === 'B' ? 1 : 2);

    let _charts = {};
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
    function _isSubRole(u) { return u.role === '경화제' || u.role === '희석제'; }
    function _dateOf(m) { return String(m.date || '').split(' ')[0].split('T')[0]; }

    /* ───────────── 화면 ───────────── */
    function render(container) {
        _destroyCharts();
        const mixes = _mixes();
        const cars = [...new Set(mixes.map(m => String(m.carModel || '').trim()).filter(Boolean))];
        const carList = (UIUtils.sortCarModels ? UIUtils.sortCarModels(cars) : cars.sort());
        const paints = [...new Set(mixes.flatMap(m => (m.usages || []).map(u => String(u.paintName || '').trim())).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'ko'));

        container.innerHTML = `
        <div class="fade-in-up pua-page">
            <div class="filter-bar" style="flex-wrap:wrap;gap:10px;margin-bottom:14px;align-items:flex-end;">
                <div class="form-group"><label class="form-label" style="white-space:nowrap;">시작일</label>
                    <input type="date" class="form-input" id="puaStart" value="${UIUtils.monthAgo()}"></div>
                <div class="form-group"><label class="form-label" style="white-space:nowrap;">종료일</label>
                    <input type="date" class="form-input" id="puaEnd" value="${UIUtils.today()}"></div>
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
                근거: 배합작업 도료사용 등록 기록 · 사용량 = 잔량 사용 + 창고 출고 사용(g) · 개당 평균 = 생산수량이 있는 배합 기록의 사용량 합 ÷ 생산수량 합
            </div>
            <div class="stat-cards" id="puaStats" style="margin-bottom:14px;"></div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:14px;margin-bottom:14px;">
                ${_chartCard('puaChartCar', 'directions_car', '차종별 평균 사용량')}
                ${_chartCard('puaChartLine', 'linear_scale', '라인별 평균 사용량')}
            </div>
            <div class="card" style="margin-bottom:14px;">
                <div class="card-header"><h4><span class="material-symbols-outlined">category</span> 품목별 개당 사용량 (상위 15)</h4></div>
                <div class="card-body"><div style="position:relative;height:380px;"><canvas id="puaChartItem"></canvas></div></div>
            </div>

            <div id="puaTables"></div>
        </div>`;
        ['puaStart', 'puaEnd'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('change', refresh);
        });
        refresh();
    }

    function _chartCard(id, icon, title) {
        return `<div class="card"><div class="card-header"><h4><span class="material-symbols-outlined">${icon}</span> ${title}</h4></div>
            <div class="card-body"><div style="position:relative;height:280px;"><canvas id="${id}"></canvas></div></div></div>`;
    }

    /* ───────────── 집계 ───────────── */
    function _filters() {
        const v = id => (document.getElementById(id) || {}).value || '';
        return {
            start: v('puaStart'), end: v('puaEnd'), line: v('puaLine'), car: v('puaCar'), paint: v('puaPaint'),
            includeSub: !!(document.getElementById('puaSub') || {}).checked
        };
    }

    function _collect(f) {
        const workStore = _store('PAINTING_WORK');
        const rows = [];
        _mixes().forEach(m => {
            const date = _dateOf(m);
            if (!date) return;
            if (f.start && date < f.start) return;
            if (f.end && date > f.end) return;
            const line = _lineCode(m.line);
            if (f.line && line !== f.line) return;
            const car = String(m.carModel || '').trim();
            if (f.car && car !== f.car) return;
            const usages = (m.usages || [])
                .filter(u => f.includeSub || !_isSubRole(u))
                .filter(u => !f.paint || String(u.paintName || '').trim() === f.paint)
                .map(u => ({ paintName: String(u.paintName || '').trim() || '(미지정)', role: u.role || '', g: _usageG(u) }))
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
        return rows;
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
            if (r.qty > 0) { g.qty += r.qty; g.gWithQty += r.totalG; }
        });
        return [...map.values()].map(g => Object.assign(g, {
            avgPerMix: g.count ? g.totalG / g.count : 0,
            perEa: g.qty ? g.gWithQty / g.qty : null
        }));
    }

    function _paintGroup(rows) {
        const map = new Map();
        rows.forEach(r => r.usages.forEach(u => {
            const k = u.paintName + '|' + u.role;
            let g = map.get(k);
            if (!g) { g = { key: k, label: u.paintName, role: u.role, count: 0, totalG: 0, qty: 0, gWithQty: 0 }; map.set(k, g); }
            g.count++;
            g.totalG += u.g;
            if (r.qty > 0) { g.qty += r.qty; g.gWithQty += u.g; }
        }));
        return [...map.values()].map(g => Object.assign(g, {
            avgPerMix: g.count ? g.totalG / g.count : 0,
            perEa: g.qty ? g.gWithQty / g.qty : null
        })).sort((a, b) => b.totalG - a.totalG);
    }

    function refresh() {
        const f = _filters();
        const rows = _collect(f);
        const byCar = _group(rows, r => r.car).sort((a, b) => b.totalG - a.totalG);
        const byLine = _group(rows, r => r.line).sort((a, b) => _lineOrder(a.key) - _lineOrder(b.key));
        // 품목 = 라인 + 차종 + 품명 + 컬러 (같은 품목도 A/B 라인은 별도 행)
        const byItem = _group(rows, r => [r.line, r.car, r.part, r.color].join('|'),
            r => ({ line: r.line, car: r.car, part: r.part, color: r.color }))
            .sort((a, b) => _lineOrder(a.label.line) - _lineOrder(b.label.line)
                || a.label.car.localeCompare(b.label.car, 'ko')
                || a.label.part.localeCompare(b.label.part, 'ko')
                || a.label.color.localeCompare(b.label.color, 'ko'));
        const byPaint = _paintGroup(rows);
        _last = { f, rows, byCar, byLine, byItem, byPaint };

        _renderStats(rows);
        _renderCharts(_last);
        _renderTables(_last);
    }

    function _renderStats(rows) {
        const el = document.getElementById('puaStats');
        if (!el) return;
        const totalG = rows.reduce((s, r) => s + r.totalG, 0);
        const withQty = rows.filter(r => r.qty > 0);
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

    /* ───────────── 차트 ───────────── */
    function _destroyCharts() {
        Object.keys(_charts).forEach(k => { try { _charts[k] && _charts[k].destroy(); } catch (e) { /* 무시 */ } });
        _charts = {};
    }

    function _mk(id, config) {
        if (_charts[id]) { try { _charts[id].destroy(); } catch (e) { /* 무시 */ } delete _charts[id]; }
        const el = document.getElementById(id);
        if (!el || typeof Chart === 'undefined') return;
        _charts[id] = new Chart(el, config);
    }

    function _dualCfg(labels, barLabel, barData, lineLabel, lineData, barColor) {
        return {
            type: 'bar',
            data: {
                labels,
                datasets: [
                    { type: 'bar', label: barLabel, data: barData, backgroundColor: barColor || '#3b82f6', yAxisID: 'y', order: 2 },
                    { type: 'line', label: lineLabel, data: lineData, borderColor: '#f59e0b', backgroundColor: '#f59e0b', yAxisID: 'y1', tension: 0.3, spanGaps: true, order: 1 }
                ]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: { legend: { position: 'top' } },
                scales: {
                    y: { beginAtZero: true, title: { display: true, text: barLabel } },
                    y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: lineLabel } }
                }
            }
        };
    }

    const _r1 = v => (v == null ? null : Math.round(v * 10) / 10);
    const _r2 = v => (v == null ? null : Math.round(v * 100) / 100);

    function _renderCharts(d) {
        _mk('puaChartCar', _dualCfg(d.byCar.map(g => g.label), '배합 1회 평균(g)', d.byCar.map(g => _r1(g.avgPerMix)),
            '개당 평균(g/ea)', d.byCar.map(g => _r2(g.perEa)), '#3b82f6'));
        _mk('puaChartLine', _dualCfg(d.byLine.map(g => _lineLabel(g.label)), '배합 1회 평균(g)', d.byLine.map(g => _r1(g.avgPerMix)),
            '개당 평균(g/ea)', d.byLine.map(g => _r2(g.perEa)), '#10b981'));

        const items = d.byItem.filter(g => g.perEa != null).sort((a, b) => b.perEa - a.perEa).slice(0, 15);
        _mk('puaChartItem', {
            type: 'bar',
            data: {
                labels: items.map(g => `[${g.label.line}] ${g.label.car} ${g.label.part}${g.label.color ? ' ' + g.label.color : ''}`),
                datasets: [{ label: '개당 평균(g/ea)', data: items.map(g => _r2(g.perEa)), backgroundColor: items.map(g => _lineColor(g.label.line)) }]
            },
            options: {
                indexAxis: 'y', responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: { beginAtZero: true, title: { display: true, text: 'g/ea' } } }
            }
        });
    }

    /* ───────────── 표 ───────────── */
    const TH = 'white-space:nowrap;padding:8px 10px;';
    const TD = 'white-space:nowrap;padding:6px 10px;';
    const TDR = TD + 'text-align:right;';

    function _metricCells(g) {
        return `<td style="${TDR}">${UIUtils.formatNumber(g.count)}</td>
            <td style="${TDR}font-weight:700;">${_fmt(g.totalG)}</td>
            <td style="${TDR}">${_fmt(g.avgPerMix)}</td>
            <td style="${TDR}">${g.qty ? UIUtils.formatNumber(g.qty) : '-'}</td>
            <td style="${TDR}color:var(--accent-blue);font-weight:700;">${g.perEa != null ? _fmt2(g.perEa) : '-'}</td>`;
    }
    const METRIC_TH = `<th style="${TH}text-align:right;">배합 횟수</th><th style="${TH}text-align:right;">합계(g)</th>
        <th style="${TH}text-align:right;">1회 평균(g)</th><th style="${TH}text-align:right;">생산수량(ea)</th><th style="${TH}text-align:right;">개당 평균(g/ea)</th>`;

    function _tableCard(icon, title, headHtml, bodyHtml, colspan) {
        return `<div class="card" style="margin-bottom:14px;">
            <div class="card-header"><h4><span class="material-symbols-outlined">${icon}</span> ${title}</h4></div>
            <div class="card-body" style="padding:0;"><div class="data-table-wrapper" style="overflow-x:auto;">
                <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">
                    <thead><tr>${headHtml}</tr></thead>
                    <tbody>${bodyHtml || `<tr><td colspan="${colspan}" style="text-align:center;padding:24px;color:var(--text-muted);">데이터가 없습니다.</td></tr>`}</tbody>
                </table></div></div></div>`;
    }

    function _renderTables(d) {
        const el = document.getElementById('puaTables');
        if (!el) return;
        const simple = (list, labelHead, labelFn) => list.map(g =>
            `<tr><td style="${TD}font-weight:600;">${_esc(labelFn ? labelFn(g) : g.label)}</td>${_metricCells(g)}</tr>`).join('');

        // 품목별: 라인별로 묶고 각 라인 끝에 소계 행
        const lineTotals = new Map(d.byLine.map(g => [g.key, g]));
        let itemRows = '';
        d.byItem.forEach((g, i) => {
            const ln = g.label.line;
            itemRows += `<tr>
            <td style="${TD}font-weight:700;color:${_lineColor(ln)};">${_esc(ln)}</td>
            <td style="${TD}font-weight:600;">${_esc(g.label.car)}</td>
            <td style="${TD}">${_esc(g.label.part)}</td>
            <td style="${TD}">${_esc(g.label.color || '-')}</td>${_metricCells(g)}</tr>`;
            const next = d.byItem[i + 1];
            if ((!next || next.label.line !== ln) && lineTotals.has(ln)) {
                itemRows += `<tr style="background:var(--bg-secondary);border-bottom:2px solid var(--border-color);">
            <td colspan="4" style="${TD}font-weight:700;">${_esc(_lineLabel(ln))} 소계</td>${_metricCells(lineTotals.get(ln))}</tr>`;
            }
        });

        const paintRows = d.byPaint.map(g => `<tr>
            <td style="${TD}font-weight:600;">${_esc(g.label)}</td>
            <td style="${TD}">${_esc(g.role || '-')}</td>${_metricCells(g)}</tr>`).join('');

        el.innerHTML =
            _tableCard('directions_car', '차종별 사용 평균', `<th style="${TH}">차종</th>${METRIC_TH}`, simple(d.byCar), 6) +
            _tableCard('linear_scale', '라인별 사용 평균', `<th style="${TH}">라인</th>${METRIC_TH}`,
                simple(d.byLine, '', g => _lineLabel(g.label)), 6) +
            _tableCard('category', '품목별 사용 평균 (라인별)', `<th style="${TH}">라인</th><th style="${TH}">차종</th><th style="${TH}">품명</th><th style="${TH}">컬러</th>${METRIC_TH}`, itemRows, 9) +
            _tableCard('format_color_fill', '도료별 사용 평균', `<th style="${TH}">도료</th><th style="${TH}">구분</th>${METRIC_TH}`, paintRows, 7);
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

        out.push([`조건: ${d.f.start || '-'} ~ ${d.f.end || '-'} / 라인 ${d.f.line || '전체'} / 차종 ${d.f.car || '전체'} / 도료 ${d.f.paint || '전체'} / 경화제·희석제 ${d.f.includeSub ? '포함' : '제외'}`]);
        out.push([]);
        sec('차종별', ['차종', ...METH], d.byCar.map(g => [g.label, ...met(g)]));
        sec('라인별', ['라인', ...METH], d.byLine.map(g => [g.label, ...met(g)]));
        sec('품목별(라인별)', ['라인', '차종', '품명', '컬러', ...METH], d.byItem.map(g => [g.label.line, g.label.car, g.label.part, g.label.color, ...met(g)]));
        sec('도료별', ['도료', '구분', ...METH], d.byPaint.map(g => [g.label, g.role, ...met(g)]));
        sec('배합 기록 상세', ['배합일', '라인', '차종', '품명', '컬러', '생산수량(ea)', '사용량(g)', '개당(g/ea)', '사용 도료'],
            d.rows.slice().sort((a, b) => a.date.localeCompare(b.date)).map(r => [
                r.date, r.line, r.car, r.part, r.color, r.qty || '', n1(r.totalG),
                r.qty ? n2(r.totalG / r.qty) : '', r.usages.map(u => `${u.paintName}${u.role ? '(' + u.role + ')' : ''} ${n1(u.g)}g`).join(' / ')
            ]));

        const width = Math.max(...out.map(r => r.length), 1);
        const norm = out.map(r => { const a = r.map(q); while (a.length < width) a.push(''); return a; });
        Storage.exportToCSV(norm[0], norm.slice(1), '도료사용분석');
        UIUtils.toast('내보내기 완료', 'success');
    }

    return { render, init: function () {}, refresh, exportCsv, destroy: _destroyCharts };
})();
