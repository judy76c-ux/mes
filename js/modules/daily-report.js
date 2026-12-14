/**
 * 일일 생산 보고서(daily-report) · 인원·공수 입력(daily-manpower)
 * 계산은 daily-report-calc.js, 표준시간·검사 이력은 도장·레이저 모듈의 것을 그대로 쓴다.
 */
(function () {
    'use strict';

    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const n0 = v => Math.round(Number(v) || 0).toLocaleString('ko-KR');
    const n1 = v => (Math.round((Number(v) || 0) * 10) / 10).toLocaleString('ko-KR');
    const pct = v => (v == null ? '-' : Math.round(v * 100) + '%');
    const pct1 = v => (v == null ? '-' : (Math.round(v * 1000) / 10) + '%');
    const hm = min => String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(Math.round(min % 60)).padStart(2, '0');
    const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
    const dateLabel = d => d + '(' + WEEK[new Date(d + 'T00:00:00').getDay()] + ')';

    function shiftDate(dateStr, delta) {
        const d = new Date(dateStr + 'T00:00:00');
        d.setDate(d.getDate() + delta);
        const p = x => String(x).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }

    async function ensureStores(stores) {
        const missing = stores.filter(s => !Storage.isStoreReady(s));
        if (missing.length) await Promise.all(missing.map(s => Storage.refresh(s)));
        return Storage.areStoresReady(stores);
    }

    /* ════════════════ 일일 생산 보고서 ════════════════ */
    const DailyReportModule = (function () {
        let _date = '';
        let _container = null;

        const stores = () => [
            DB.STORES.PRODUCTION_PLANS, DB.STORES.PAINTING_WORK, DB.STORES.PAINTING_INSPECTIONS,
            DB.STORES.LASER_WORK_LOG, DB.STORES.LASER_INSPECTIONS, DB.STORES.PRODUCTS,
            DB.STORES.DEFECT_TYPES, DB.STORES.DAILY_MANPOWER, DB.STORES.EQUIP_DOWNTIME, DB.STORES.EQUIP_MASTER
        ];
        const all = s => Storage.getAll(s) || [];

        function workDates() {
            const set = new Set();
            [DB.STORES.PAINTING_WORK, DB.STORES.LASER_WORK_LOG].forEach(s => all(s).forEach(w => {
                const d = String((w && w.date) || '').slice(0, 10);
                if (d) set.add(d);
            }));
            return Array.from(set).sort();
        }

        /** 다음 날 보고 — 오늘 이전의 마지막 작업일 */
        function defaultDate() {
            const today = UIUtils.today();
            const past = workDates().filter(d => d < today);
            return past.length ? past[past.length - 1] : shiftDate(today, -1);
        }

        function computeFor(date) {
            return DailyReportCalc.compute({
                date,
                plans: all(DB.STORES.PRODUCTION_PLANS),
                paintWorks: all(DB.STORES.PAINTING_WORK),
                laserWorks: all(DB.STORES.LASER_WORK_LOG),
                laserInspections: all(DB.STORES.LASER_INSPECTIONS),
                products: all(DB.STORES.PRODUCTS),
                defectTypes: all(DB.STORES.DEFECT_TYPES),
                manpower: all(DB.STORES.DAILY_MANPOWER).find(r => r.date === date) || null
            }, {
                paintMetrics: w => PaintingWorkModule.getWorkMetrics(w),
                paintInspections: w => PaintingInspectionModule.getWorkInspectionSummary(w),
                laserSpec: w => LaserWorkModule.getCycleSpec(w.carModel, w.partName, w.color)
            });
        }

        async function render(container) {
            _container = container;
            container.innerHTML = '<div class="empty-state"><h4>보고서에 필요한 자료를 불러오는 중입니다…</h4></div>';
            const ready = await ensureStores(stores());
            if (_container !== container || !container.querySelector('.empty-state')) return;
            if (!ready) {
                container.innerHTML = '<div class="empty-state"><h4>자료를 다 불러오지 못했습니다. 잠시 후 다시 열어 주세요.</h4></div>';
                return;
            }
            if (!_date) _date = defaultDate();
            paint();
        }

        function paint() {
            if (!_container) return;
            _container.innerHTML = `
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px;">
                    <button class="btn btn-outline btn-sm" onclick="DailyReportModule.move(-1)">◀</button>
                    <input type="date" class="form-input" style="width:auto;" value="${esc(_date)}" onchange="DailyReportModule.setDate(this.value)">
                    <button class="btn btn-outline btn-sm" onclick="DailyReportModule.move(1)">▶</button>
                    <span style="flex:1;"></span>
                    <button class="btn btn-secondary" onclick="Router.navigateTo('daily-manpower')">인원·공수 입력</button>
                    <button class="btn btn-primary" onclick="DailyReportModule.print()">A3 인쇄</button>
                </div>
                <div style="overflow:auto;"><style>${CSS}</style>${buildSheet(computeFor(_date))}</div>`;
        }

        function setDate(v) { if (v) { _date = v; paint(); } }
        function move(delta) { setDate(shiftDate(_date, delta)); }

        /* ── 보고서 본문 (화면·인쇄 공용) ─────────────────── */
        const CSS = `
            .dr-sheet{background:#fff;color:#111;padding:14px;min-width:1100px;font-size:11px;line-height:1.35;border-radius:8px;}
            .dr-sheet table{width:100%;border-collapse:collapse;}
            .dr-sheet th,.dr-sheet td{border:1px solid #999;padding:2px 5px;text-align:center;color:#111;background:#fff;}
            .dr-sheet th{background:#eef1f5;font-weight:700;}
            .dr-sheet td.r{text-align:right;white-space:nowrap;} .dr-sheet td.l{text-align:left;}
            .dr-head{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;margin-bottom:6px;}
            .dr-head h2{margin:0;font-size:20px;color:#111;}
            .dr-sheet .dr-sign{width:240px;} .dr-sign td{height:34px;}
            .dr-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:8px;}
            .dr-kpi{border:1.5px solid #333;border-radius:4px;padding:5px 8px;}
            .dr-kpi h3{margin:0 0 3px;font-size:13px;color:#111;}
            .dr-kpi .big{display:flex;gap:16px;margin-bottom:3px;} .dr-kpi .big b{font-size:20px;display:block;}
            .dr-sec{margin:8px 0 3px;font-size:12px;font-weight:700;}
            .dr-tl{display:flex;align-items:center;gap:6px;margin-bottom:1px;}
            .dr-tl .nm{width:92px;flex:none;} .dr-tl .bar{position:relative;flex:1;height:9px;background:#f1f1f1;}
            .dr-tl .bar i{position:absolute;top:0;bottom:0;display:block;}
            .dr-tl .eff{width:70px;flex:none;text-align:right;}
            .dr-cols{display:grid;grid-template-columns:1fr 1fr 1.2fr;gap:8px;align-items:start;}
            .dr-note{color:#555;font-size:10px;margin-top:4px;}
        `;

        const money = v => n0(v) + '원';

        function kpiBox(title, st, productivity, mh, withPlan) {
            const big = [];
            if (withPlan) big.push(`<span>달성률<b>${pct(st.achieve)}</b></span>`);
            big.push(`<span>작업효율<b>${pct(st.efficiency)}</b></span>`);
            big.push(`<span>불량률<b>${pct1(st.defectRate)}</b></span>`);
            const out = withPlan
                ? `산출 ${n0(st.output)} / 계획 ${n0(st.planQty)}${st.unplannedOutput ? ' (계획 외 ' + n0(st.unplannedOutput) + ' 포함)' : ''}`
                : `산출 ${n0(st.output)}`;
            return `<div class="dr-kpi"><h3>${esc(title)}</h3><div class="big">${big.join('')}</div>
                <div>${out} · 검사 진행 ${pct(st.inspProgress)}${st.inspBase > st.inspQty ? ' (미검사 ' + n0(st.inspBase - st.inspQty) + ')' : ''}</div>
                <div>불량 ${n0(st.defectQty)} · ${money(st.defectAmt)} &nbsp;|&nbsp; 공정 LOSS ${n0(st.lossQty)} · ${money(st.lossAmt)}${st.unpricedQty ? ' &nbsp;|&nbsp; 단가 미등록 ' + n0(st.unpricedQty) + '개' : ''}</div>
                <div>투입 MH ${mh == null ? '미입력' : n1(mh)} · 인당 시간당 ${productivity == null ? '-' : n1(productivity)}</div></div>`;
        }

        function manpowerTable(r) {
            const mp = r.manpower;
            if (!mp) return '<table><tr><td>이 날짜의 인원·공수가 입력되지 않았습니다.</td></tr></table>';
            return `<table><tr><th>구분</th>${mp.groups.map(g => `<th>${esc(g.label)}</th>`).join('')}<th>합계</th></tr>
                <tr><th>정규 출근</th>${mp.groups.map(g => `<td>${n0(g.regular)}</td>`).join('')}<td>${n0(mp.groups.reduce((s, g) => s + g.regular, 0))}</td></tr>
                <tr><th>잔업 (명 / 인시)</th>${mp.groups.map(g => `<td>${g.otCount ? n0(g.otCount) + ' / ' + n1(g.otHours) : '-'}</td>`).join('')}<td>${n1(mp.groups.reduce((s, g) => s + g.otHours, 0))}</td></tr>
                <tr><th>투입 MH</th>${mp.groups.map(g => `<td><b>${n1(g.mh)}</b></td>`).join('')}<td><b>${n1(mp.total)}</b></td></tr></table>
                <div class="dr-note">도장 전체 ${n1(mp.paint)} MH (공통 ${n1(mp.paintCommon)} 포함) · 인당 시간당 ${r.productivity.paint == null ? '-' : n1(r.productivity.paint)} · 레이저 ${n1(mp.laser)} MH · 기록상 작업 MH: 도장 ${n1(DailyReportCalc.PAINT_LINES.reduce((s, l) => s + r.paint.stats[l].workMH, 0))} / 레이저 ${n1(r.laser.stat.workMH)}</div>`;
        }

        function timeline(r) {
            const items = DailyReportCalc.PAINT_LINES.map(l => ({ name: l, data: r.paint.timeline[l], eff: r.paint.stats[l].efficiency }));
            DailyReportCalc.MACHINES.forEach(m => items.push({ name: '레이저 ' + m, data: r.laser.timeline[m] || { plan: [], actual: [] } }));
            const ends = items.flatMap(i => i.data.plan.concat(i.data.actual).map(v => v[1]));
            const from = Math.min(8 * 60 + 30, ...items.flatMap(i => i.data.plan.concat(i.data.actual).map(v => v[0])));
            const to = Math.max(17 * 60 + 30, ...ends);
            const bars = (list, color) => list.map(([a, b]) =>
                `<i title="${hm(a)}~${hm(b)}" style="left:${(a - from) / (to - from) * 100}%;width:${(b - a) / (to - from) * 100}%;background:${color};-webkit-print-color-adjust:exact;print-color-adjust:exact;"></i>`).join('');
            const line = (name, list, color, extra) =>
                `<div class="dr-tl"><span class="nm">${esc(name)}</span><span class="bar">${bars(list, color)}</span><span class="eff">${extra || ''}</span></div>`;
            const occupied = list => DailyReportCalc.unionMinutes(list);
            return `<div class="dr-sec">시간대 ${hm(from)} ~ ${hm(to)} <span class="dr-note">회색 = 계획, 파랑 = 실적 · 오른쪽 = 가동 시간</span></div>` +
                items.map(i => (i.data.plan.length ? line(i.name + ' 계획', i.data.plan, '#b8bec8', hm(occupied(i.data.plan))) : '') +
                    line(i.name + ' 실적', i.data.actual, '#2563eb', occupied(i.data.actual) ? hm(occupied(i.data.actual)) : '-')).join('');
        }

        function detailTable(r) {
            const rows = r.paint.rows.concat(r.laser.rows);
            const body = rows.map(x => `<tr>
                <td>${esc(x.process)}</td><td>${esc(x.carModel)}</td><td class="l">${esc(x.partName)}</td><td>${esc(x.color)}</td>
                <td class="r">${x.planQty == null ? '-' : n0(x.planQty)}</td><td class="r">${n0(x.output)}</td><td class="r">${pct(x.achieve)}</td>
                <td class="r">${x.actualMin ? hm(x.actualMin) : '-'}</td><td class="r">${x.stdMin ? hm(x.stdMin) : '-'}</td><td class="r">${pct(x.efficiency)}</td>
                <td class="r">${x.inspQty ? n0(x.inspQty) : (x.output ? '미검사' : '-')}</td><td class="r">${x.inspQty ? n0(x.defectQty) : '-'}</td><td class="r">${x.inspQty ? n0(x.defectAmt) : '-'}</td>
                <td class="l">${esc(x.reason)}</td></tr>`).join('');
            return `<div class="dr-sec">품목별 실적</div><table><tr>
                <th>공정</th><th>차종</th><th>품명</th><th>컬러</th><th>계획</th><th>산출</th><th>달성률</th><th>실작업</th><th>표준</th><th>작업효율</th><th>검사</th><th>불량</th><th>손실금액</th><th>사유·비고</th></tr>
                ${body || '<tr><td colspan="14">작업 기록이 없습니다.</td></tr>'}</table>`;
        }

        function bottom(r) {
            const top = r.defects.slice(0, 5).map(d =>
                `<tr><td>${esc(d.process)}</td><td class="l">${esc(d.name)}</td><td class="r">${n0(d.qty)}</td><td class="r">${n0(d.amt)}</td></tr>`).join('');
            const recent = workDates().filter(d => d <= r.date).slice(-5).map(d => {
                const x = d === r.date ? r : computeFor(d);
                const stats = DailyReportCalc.PAINT_LINES.map(l => x.paint.stats[l]).concat(x.laser.stat);
                const sum = k => stats.reduce((s, st) => s + st[k], 0);
                return `<tr><td>${esc(d.slice(5))}</td><td class="r">${pct(sum('inspBase') ? Math.min(1, sum('inspQty') / sum('inspBase')) : null)}</td>
                    <td class="r">${pct1(sum('inspQty') ? sum('defectQty') / sum('inspQty') : null)}</td><td class="r">${n0(sum('defectAmt'))}</td></tr>`;
            }).join('');
            const equips = new Map(all(DB.STORES.EQUIP_MASTER).map(e => [String(e.id), e]));
            const downs = all(DB.STORES.EQUIP_DOWNTIME).filter(d => String(d.date || '').slice(0, 10) === r.date).map(d => {
                const e = equips.get(String(d.equipId)) || {};
                return `<tr><td>${esc(e.name || e.equipName || '-')}</td><td>${esc(d.category)}</td><td class="r">${n0(d.duration)}분</td><td class="l">${esc([d.cause, d.action].filter(Boolean).join(' → '))}</td></tr>`;
            }).join('');
            return `<div class="dr-cols">
                <div><div class="dr-sec">불량 상위 5 유형</div><table><tr><th>공정</th><th>유형</th><th>수량</th><th>손실금액</th></tr>${top || '<tr><td colspan="4">등록된 불량 없음</td></tr>'}</table></div>
                <div><div class="dr-sec">최근 5일 생산분 (현재 기준)</div><table><tr><th>생산일</th><th>검사 진행</th><th>불량률</th><th>손실금액</th></tr>${recent}</table></div>
                <div><div class="dr-sec">비가동 · 조치</div><table><tr><th>설비</th><th>분류</th><th>시간</th><th>원인 → 조치</th></tr>${downs || '<tr><td colspan="4">등록된 비가동 없음</td></tr>'}</table>
                <table style="margin-top:4px;"><tr><th style="width:70px;">특이사항</th><td style="height:44px;"></td></tr></table></div></div>`;
        }

        function buildSheet(r) {
            const s = r.paint.stats, mp = r.manpower, p = r.productivity, src = r.laser.endSources;
            return `<div class="dr-sheet">
                <div class="dr-head"><div><h2>일일 생산 보고서</h2>생산일 <b>${esc(dateLabel(r.date))}</b> · 작성 ${esc(UIUtils.today())}</div>
                    <table class="dr-sign"><tr><th>작성</th><th>검토</th><th>승인</th></tr><tr><td></td><td></td><td></td></tr></table></div>
                <div class="dr-kpis">
                    ${kpiBox('도장 A라인', s['도장-A'], p.paintA, mp && mp.paintA, true)}
                    ${kpiBox('도장 B라인', s['도장-B'], p.paintB, mp && mp.paintB, true)}
                    ${kpiBox('레이저', r.laser.stat, p.laser, mp && mp.laser, false)}
                </div>
                <div class="dr-sec">인원 · 공수</div>${manpowerTable(r)}
                ${timeline(r)}
                ${detailTable(r)}
                ${bottom(r)}
                <div class="dr-note">작업효율 = 표준시간 ÷ 실작업시간(식사 제외). 불량은 생산일 기준이며 출하검사는 제외. 손실금액은 제조가격 기준.
                    레이저 종료시각: 직접 입력 ${src.manual}건 · 완료 버튼 ${src.button}건 · 자동값(미확인) ${src.auto}건${r.laser.inProgress ? ' · 작업중(제외) ' + r.laser.inProgress + '건' : ''}.
                    표준을 못 구해 효율에서 뺀 작업 ${s['도장-A'].noStdCount + s['도장-B'].noStdCount + r.laser.stat.noStdCount}건.</div>
            </div>`;
        }

        function print() {
            const win = window.open('', '_blank');
            if (!win) { UIUtils.toast('팝업이 차단되어 인쇄 창을 열 수 없습니다.', 'warning'); return; }
            // A3 가로(420×297mm, 여백 8mm) 한 장에 들어가도록 넘치면 비율로 줄인다.
            win.document.write(`<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>일일 생산 보고서 ${esc(_date)}</title>
                <style>@page{size:A3 landscape;margin:8mm;}body{margin:0;font-family:'Malgun Gothic',sans-serif;}${CSS}
                .dr-sheet{width:404mm;min-width:0;padding:0;box-sizing:border-box;}</style></head><body>${buildSheet(computeFor(_date))}
                <script>window.onload=function(){var s=document.querySelector('.dr-sheet');var max=279*96/25.4;
                if(s.scrollHeight>max){s.style.zoom=(max/s.scrollHeight).toFixed(3);}setTimeout(function(){window.print();},300);};<\/script></body></html>`);
            win.document.close();
        }

        return { render, setDate, move, print, computeFor };
    })();

    /* ════════════════ 인원·공수 입력 ════════════════ */
    const DailyManpowerModule = (function () {
        const PAGE = 'daily-manpower';
        let _date = '';
        let _rows = {};
        let _container = null;

        const records = () => Storage.getAll(DB.STORES.DAILY_MANPOWER) || [];
        const canWrite = () => AuthModule.canWritePage(PAGE);

        function loadRows(record) {
            _rows = {};
            DailyReportCalc.MP_GROUPS.forEach(g => {
                const r = (record && record.rows && record.rows[g.key]) || {};
                _rows[g.key] = Object.assign({}, r, {
                    ot: (r.ot && r.ot.length ? r.ot : [{}]).map(o => Object.assign({}, o))
                });
            });
        }

        async function render(container) {
            _container = container;
            container.innerHTML = '<div class="empty-state"><h4>불러오는 중입니다…</h4></div>';
            await Storage.refresh(DB.STORES.DAILY_MANPOWER);
            if (_container !== container || !container.querySelector('.empty-state')) return;
            if (!Storage.isStoreReady(DB.STORES.DAILY_MANPOWER)) {
                container.innerHTML = '<div class="empty-state"><h4>자료를 불러오지 못했습니다. 잠시 후 다시 열어 주세요.</h4></div>';
                return;
            }
            if (!_date) _date = UIUtils.today();
            open(_date);
        }

        // 입력 중인 값이 다른 창의 저장 때문에 지워지지 않게 그대로 둔다.
        function refreshInPlace() {}

        function open(date) {
            _date = date;
            loadRows(records().find(r => r.date === date));
            paint();
        }

        function input(key, field, value, width) {
            const attrs = field === 'note' ? 'type="text"' : 'type="number" min="0" step="any" inputmode="decimal"';
            return `<input ${attrs} class="form-input" style="width:${width}px;padding:4px 6px;" value="${esc(value)}" ${canWrite() ? '' : 'disabled'}
                oninput="DailyManpowerModule.set('${key}','${field}',this.value)">`;
        }

        function paint() {
            if (!_container) return;
            const saved = records().find(r => r.date === _date);
            const body = DailyReportCalc.MP_GROUPS.map(g => {
                const r = _rows[g.key];
                const ot = r.ot.map((o, i) => `<div style="display:flex;gap:4px;align-items:center;white-space:nowrap;margin:1px 0;">
                    ${input(g.key, 'ot.' + i + '.count', o.count, 60)}명 ×
                    ${input(g.key, 'ot.' + i + '.hours', o.hours, 60)}h</div>`).join('');
                return `<tr>
                    <td style="white-space:nowrap;font-weight:700;">${esc(g.label)}</td>
                    <td>${input(g.key, 'regular', r.regular, 70)}</td>
                    <td><div style="display:flex;gap:6px;align-items:flex-end;justify-content:center;"><div>${ot}</div>
                        ${canWrite() ? `<button class="btn btn-outline btn-sm" title="잔업 시간이 다른 인원 추가" onclick="DailyManpowerModule.addOt('${g.key}')">+</button>` : ''}</div></td>
                    <td>${input(g.key, 'supportIn', r.supportIn, 70)}</td>
                    <td>${input(g.key, 'supportOut', r.supportOut, 70)}</td>
                    <td>${input(g.key, 'early', r.early, 70)}</td>
                    <td style="text-align:right;font-weight:700;" id="mpMh_${g.key}">${n1(DailyReportCalc.manHours(r))}</td>
                    <td>${input(g.key, 'note', r.note, 180)}</td></tr>`;
            }).join('');
            _container.innerHTML = `
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px;">
                    <input type="date" class="form-input" style="width:auto;" value="${esc(_date)}" onchange="DailyManpowerModule.open(this.value)">
                    <span style="color:var(--text-muted);white-space:nowrap;">${saved ? '저장됨' + (saved.updatedByName ? ' · ' + esc(saved.updatedByName) : '') : '미입력'}</span>
                    <span style="flex:1;"></span>
                    ${canWrite() ? '<button class="btn btn-outline" onclick="DailyManpowerModule.copyPrevious()">전일 값 불러오기</button>' : ''}
                    <button class="btn btn-secondary" onclick="Router.navigateTo('daily-report')">일일 생산 보고서</button>
                    ${canWrite() ? '<button class="btn btn-primary" onclick="UIUtils.guardClick(\'daily-manpower-save\', () => DailyManpowerModule.save(), event)">저장</button>' : ''}
                </div>
                <div class="card"><div class="card-body" style="overflow:auto;">
                    <table class="data-table" style="text-align:center;">
                        <thead><tr><th>구분</th><th>정규 출근(명)</th><th>잔업 (명 × 시간)</th><th>지원 받음(MH)</th><th>지원 보냄(MH)</th><th>조퇴·외출(MH)</th><th>투입 MH</th><th>비고</th></tr></thead>
                        <tbody>${body}<tr><td colspan="6" style="text-align:right;font-weight:700;">합계</td><td style="text-align:right;font-weight:700;" id="mpTotal">${n1(total())}</td><td></td></tr></tbody>
                    </table>
                    <p style="color:var(--text-muted);font-size:0.82rem;margin:10px 0 0;">
                        투입 MH = 정규 출근 × ${DailyReportCalc.REGULAR_HOURS}시간 + 잔업 + 지원 받음 − 지원 보냄 − 조퇴·외출. 결근자는 정규 출근에서 빼고 적습니다. 그날 일한 인원을 적습니다.</p>
                </div></div>`;
        }

        const total = () => Object.values(_rows).reduce((s, r) => s + DailyReportCalc.manHours(r), 0);

        function set(key, field, value) {
            const row = _rows[key];
            const m = field.match(/^ot\.(\d+)\.(count|hours)$/);
            if (m) row.ot[Number(m[1])][m[2]] = value;
            else row[field] = value;
            const cell = document.getElementById('mpMh_' + key);
            if (cell) cell.textContent = n1(DailyReportCalc.manHours(row));
            const sum = document.getElementById('mpTotal');
            if (sum) sum.textContent = n1(total());
        }

        function addOt(key) { _rows[key].ot.push({}); paint(); }

        function copyPrevious() {
            const prev = records().filter(r => r.date < _date).sort((a, b) => b.date.localeCompare(a.date))[0];
            if (!prev) { UIUtils.toast('불러올 이전 입력이 없습니다.', 'warning'); return; }
            loadRows(prev);
            // 비고는 그날의 일이므로 가져오지 않는다.
            Object.values(_rows).forEach(r => { r.note = ''; });
            paint();
            UIUtils.toast(prev.date + ' 값을 불러왔습니다. 확인 후 저장하세요.', 'success');
        }

        async function save() {
            if (!canWrite()) { UIUtils.toast('인원·공수 입력 권한이 없습니다.', 'warning'); return; }
            const rows = {};
            for (const g of DailyReportCalc.MP_GROUPS) {
                const r = _rows[g.key];
                const row = {
                    regular: r.regular || '', supportIn: r.supportIn || '', supportOut: r.supportOut || '',
                    early: r.early || '', note: String(r.note || '').trim(),
                    ot: r.ot.filter(o => Number(o.count) || Number(o.hours))
                };
                if (row.ot.some(o => !(Number(o.count) > 0 && Number(o.hours) > 0))) {
                    UIUtils.toast(g.label + ': 잔업 인원과 시간을 함께 입력하세요.', 'warning');
                    return;
                }
                if (DailyReportCalc.manHours(row) < 0) {
                    UIUtils.toast(g.label + ': 투입 MH가 0보다 작습니다.', 'warning');
                    return;
                }
                rows[g.key] = row;
            }
            const user = AuthModule.getCurrentUser() || {};
            const data = { date: _date, rows, updatedAt: new Date().toISOString(), updatedByName: user.name || user.username || '' };
            const existing = records().find(r => r.date === _date);
            try {
                if (existing) await Storage.update(DB.STORES.DAILY_MANPOWER, existing.id, data);
                // 날짜로 id를 고정해, 두 사람이 동시에 저장해도 같은 날 기록이 둘이 되지 않게 한다.
                else await Storage.add(DB.STORES.DAILY_MANPOWER, Object.assign({ id: 'manpower_' + _date }, data));
            } catch (e) {
                UIUtils.toast('저장하지 못했습니다.', 'error');
                return;
            }
            UIUtils.toast('저장했습니다.', 'success');
            paint();
        }

        return { render, refreshInPlace, open, set, addOt, copyPrevious, save };
    })();

    window.DailyReportModule = DailyReportModule;
    window.DailyManpowerModule = DailyManpowerModule;
})();
