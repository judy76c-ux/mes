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
        const laserWorks = () => all(DB.STORES.LASER_WORK_LOG).filter(w => w && LaserWorkModule.isProductionRecord(w));

        function workDates() {
            const set = new Set();
            all(DB.STORES.PAINTING_WORK).concat(laserWorks()).forEach(w => {
                const d = String((w && w.date) || '').slice(0, 10);
                if (d) set.add(d);
            });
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
                laserWorks: laserWorks(),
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
            .dr-tl-axis{display:flex;} .dr-tl-axis>span{width:150px;flex:none;} .dr-tl-axis>.scale{position:relative;flex:1;width:auto;height:12px;font-size:9px;color:#555;}
            .dr-tl-axis .scale b{position:absolute;transform:translateX(-50%);font-weight:400;} .dr-tl-axis>.end{width:56px;}
            .dr-tl-group{display:flex;border:1.5px solid var(--c);border-radius:4px;margin-bottom:4px;overflow:hidden;}
            .dr-tl-name{width:88px;flex:none;display:flex;align-items:center;justify-content:center;background:var(--c);color:#fff;font-size:12px;font-weight:700;}
            .dr-tl-rows{flex:1;min-width:0;}
            .dr-tl{display:flex;align-items:center;height:28px;} .dr-tl.slim{height:16px;} .dr-tl+.dr-tl{border-top:1px dashed #ccc;}
            .dr-tl .nm{width:60px;flex:none;padding-left:6px;font-size:10px;}
            .dr-tl .bar{position:relative;flex:1;align-self:stretch;}
            .dr-tl .bar i{position:absolute;top:1px;bottom:1px;display:block;overflow:hidden;white-space:nowrap;text-align:center;font-style:normal;font-size:9px;line-height:13px;font-weight:700;box-sizing:border-box;border-right:1px solid #fff;}
            .dr-tl .bar u{position:absolute;top:0;bottom:0;border-left:1px solid #ddd;}
            .dr-tl .bar s{position:absolute;top:0;bottom:0;background:#fde68a;text-decoration:none;text-align:center;font-size:9px;line-height:16px;overflow:hidden;white-space:nowrap;}
            .dr-tl .eff{width:56px;flex:none;text-align:right;padding-right:4px;font-size:10px;}
            .dr-tl-name,.dr-tl .bar i,.dr-tl .bar s{-webkit-print-color-adjust:exact;print-color-adjust:exact;}
            .dr-sheet tr.grp td{font-weight:700;font-size:12px;}
            .dr-sheet tr.sum td{background:var(--t);font-weight:700;}
            .dr-sheet tr.grp td,.dr-sheet tr.sum td,.dr-sheet td[style*="border-left"]{-webkit-print-color-adjust:exact;print-color-adjust:exact;}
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

        function rosterRow(mp) {
            if (!mp.groups.some(g => g.people.length)) return '';
            const name = p => esc(p.name) + (Number(p.ot) ? '(+' + n1(p.ot) + ')' : '') + (Number(p.off) ? '(−' + n1(p.off) + ')' : '');
            return `<tr><th>명단</th>${mp.groups.map(g => `<td style="vertical-align:top;word-break:keep-all;">${g.people.map(name).join(', ') || '-'}</td>`).join('')}<td></td></tr>`;
        }

        function manpowerTable(r) {
            const mp = r.manpower;
            if (!mp) return '<table><tr><td>이 날짜의 인원·공수가 입력되지 않았습니다.</td></tr></table>';
            return `<table><tr><th>구분</th>${mp.groups.map(g => `<th>${esc(g.label)}</th>`).join('')}<th>합계</th></tr>
                ${rosterRow(mp)}
                <tr><th>인원(명)</th>${mp.groups.map(g => `<td>${n0(g.regular)}</td>`).join('')}<td>${n0(mp.groups.reduce((s, g) => s + g.regular, 0))}</td></tr>
                <tr><th>잔업 (명 / 인시)</th>${mp.groups.map(g => `<td>${g.otCount ? n0(g.otCount) + ' / ' + n1(g.otHours) : '-'}</td>`).join('')}<td>${n1(mp.groups.reduce((s, g) => s + g.otHours, 0))}</td></tr>
                <tr><th>투입 MH</th>${mp.groups.map(g => `<td><b>${n1(g.mh)}</b></td>`).join('')}<td><b>${n1(mp.total)}</b></td></tr></table>
                <div class="dr-note">도장 전체 ${n1(mp.paint)} MH (공통 ${n1(mp.paintCommon)} 포함) · 인당 시간당 ${r.productivity.paint == null ? '-' : n1(r.productivity.paint)} · 레이저 ${n1(mp.laser)} MH · 기록상 작업 MH: 도장 ${n1(DailyReportCalc.PAINT_LINES.reduce((s, l) => s + r.paint.stats[l].workMH, 0))} / 레이저 ${n1(r.laser.stat.workMH)}</div>`;
        }

        function timeline(r) {
            const laserData = m => r.laser.timeline[m] || { plan: [], actual: [] };
            const paintGroup = (line, name, color, planColor) => {
                const d = r.paint.timeline[line];
                return { name, color, rows: [{ label: '계획', list: d.plan, fill: planColor, ink: '#111' }, { label: '실적', list: d.actual, fill: color }] };
            };
            // 조업 8시간 = 08:30~17:30 에서 점심 1시간 제외
            const shift = DailyReportCalc.intervals('08:30', '17:30');
            const groups = [
                { name: '조업 8시간', color: '#4b5563', rows: [{ label: '정규', list: shift, fill: '#d1d5db', ink: '#111', shift: true }] },
                paintGroup('도장-A', '도장 A', '#1d4ed8', '#a9c1f5'),
                paintGroup('도장-B', '도장 B', '#c2410c', '#f5bf9f'),
                { name: '레이저', color: '#047857', rows: DailyReportCalc.MACHINES.map(m => ({ label: m, list: laserData(m).actual, fill: '#047857' })) }
            ];
            const spans = groups.flatMap(g => g.rows.flatMap(x => x.list));
            const from = Math.min(8 * 60 + 30, ...spans.map(v => v[0]));
            const to = Math.max(17 * 60 + 30, ...spans.map(v => v[1]));
            const at = min => (min - from) / (to - from) * 100;
            const hours = [];
            for (let h = Math.ceil(from / 60) * 60; h <= to; h += 60) hours.push(h);
            const grid = hours.map(h => `<u style="left:${at(h)}%"></u>`).join('');
            // 식사 시간 음영(석식은 17:30 넘게 일한 날만). 식사시간에 가동한 막대는 음영 위에 그려진다.
            const meals = [[750, 810, '점심']].concat(to > 17 * 60 + 30 ? [[1050, 1080, '석식']] : []);
            const shade = label => meals.map(([a, b, name]) =>
                `<s style="left:${at(a)}%;width:${(Math.min(b, to) - a) / (to - from) * 100}%">${label ? name + ' ' + hm(a) + '~' + hm(b) : ''}</s>`).join('');
            // 같은 시간대(분리 등록 등)의 품목은 한 막대에 함께 적는다.
            const merge = list => Array.from(list.reduce((map, [a, b, label]) => {
                const hit = map.get(a + '-' + b) || { a, b, labels: new Set() };
                if (label) hit.labels.add(label);
                return map.set(a + '-' + b, hit);
            }, new Map()).values());
            const bars = (list, fill, ink) => merge(list).map(({ a, b, labels }) => {
                const item = Array.from(labels).join(' + ');
                const time = hm(a) + '~' + hm(b);
                const text = (item ? esc(item) + '<br>' : '') + (b - a >= 25 ? time : '');
                return `<i title="${esc(item)} ${time}" style="left:${at(a)}%;width:${(b - a) / (to - from) * 100}%;background:${fill};color:${ink};">${text}</i>`;
            }).join('');
            const row = x => {
                const used = DailyReportCalc.unionMinutes(x.list);
                return `<div class="dr-tl${x.shift ? ' slim' : ''}"><span class="nm">${esc(x.label)}</span><span class="bar">${grid}${shade(x.shift)}${bars(x.list, x.fill, x.ink || '#fff')}</span><span class="eff">${used ? hm(used) : '-'}</span></div>`;
            };
            return `<div class="dr-sec">시간대 ${hm(from)} ~ ${hm(to)} <span class="dr-note">연한 색 = 계획, 진한 색 = 실적, 노란 띠 = 식사 · 오른쪽 = 가동 시간</span></div>
                <div class="dr-tl-axis"><span></span><span class="scale">${hours.map(h => `<b style="left:${at(h)}%">${hm(h)}</b>`).join('')}</span><span class="end"></span></div>` +
                groups.map(g => `<div class="dr-tl-group" style="--c:${g.color}"><div class="dr-tl-name">${esc(g.name)}</div><div class="dr-tl-rows">${g.rows.map(row).join('')}</div></div>`).join('');
        }

        /* 품목별 실적 — 도장 A·B·레이저를 머리줄과 소계로 나눈다. 색은 타임라인과 같다. */
        function detailTable(r) {
            const mhSum = rows => rows.reduce((s, x) => s + (x.mh || 0), 0);
            const groups = [
                { name: '도장 A라인', color: '#1d4ed8', tint: '#e3eafd', rows: r.paint.rows.filter(x => x.process === '도장-A'), st: r.paint.stats['도장-A'], plan: true, label: () => '도장 A' },
                { name: '도장 B라인', color: '#c2410c', tint: '#fbe8df', rows: r.paint.rows.filter(x => x.process === '도장-B'), st: r.paint.stats['도장-B'], plan: true, label: () => '도장 B' },
                { name: '레이저', color: '#047857', tint: '#def1ea', rows: r.laser.rows, st: r.laser.stat, plan: false, label: x => (x.process === '-' ? '호기 미지정' : x.process) }
            ];
            const time = min => (min ? hm(min) : '-');
            const inspCells = (inspQty, output, defectQty, amt) =>
                `<td class="r">${inspQty ? n0(inspQty) : (output ? '미검사' : '-')}</td><td class="r">${inspQty ? n0(defectQty) : '-'}</td><td class="r">${inspQty ? n0(amt) : '-'}</td>`;
            const body = groups.map(g => {
                const edge = `border-left:5px solid ${g.color};`;
                const head = `<tr class="grp"><td colspan="16" class="l" style="background:${g.color};color:#fff;">${esc(g.name)} · ${g.rows.length}건</td></tr>`;
                if (!g.rows.length) return head + `<tr><td colspan="16" style="${edge}">작업 기록이 없습니다.</td></tr>`;
                const rows = g.rows.map(x => `<tr>
                    <td style="${edge}white-space:nowrap;">${esc(g.label(x))}</td><td>${esc(x.carModel)}</td><td class="l">${esc(x.partName)}</td><td>${esc(x.color)}</td>
                    <td class="r">${x.planQty == null ? '-' : n0(x.planQty)}</td><td class="r">${n0(x.output)}</td><td class="r">${pct(x.achieve)}</td>
                    <td class="r">${time(x.actualMin)}</td><td class="r">${time(x.stdMin)}</td><td class="r">${pct(x.efficiency)}</td>
                    <td class="r">${x.workers ? n0(x.workers) : '-'}</td><td class="r">${x.mh ? n1(x.mh) : '-'}</td>
                    ${inspCells(x.inspQty, x.output, x.defectQty, x.defectAmt)}
                    <td class="l">${esc(x.reason)}</td></tr>`).join('');
                const st = g.st;
                const total = `<tr class="sum" style="--t:${g.tint}">
                    <td colspan="4" style="${edge}">${esc(g.name)} 소계</td>
                    <td class="r">${g.plan ? n0(st.planQty) : '-'}</td><td class="r">${n0(st.output)}</td><td class="r">${g.plan ? pct(st.achieve) : '-'}</td>
                    <td class="r">${time(st.actualMin)}</td><td class="r">${time(st.stdMin)}</td><td class="r">${pct(st.efficiency)}</td>
                    <td class="r">-</td><td class="r">${mhSum(g.rows) ? n1(mhSum(g.rows)) : '-'}</td>
                    ${inspCells(st.inspQty, st.output, st.defectQty, st.defectAmt)}<td></td></tr>`;
                return head + rows + total;
            }).join('');
            return `<div class="dr-sec">품목별 실적</div><table><tr>
                <th>라인·호기</th><th>차종</th><th>품명</th><th>컬러</th><th>계획</th><th>산출</th><th>달성률</th><th>실작업</th><th>표준</th><th>작업효율</th><th>인원</th><th>공수(MH)</th><th>검사</th><th>불량</th><th>손실금액</th><th>사유·비고</th></tr>
                ${body}</table>`;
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
                _rows[g.key] = { people: (r.people || []).map(p => Object.assign({}, p)), note: r.note || '' };
            });
        }

        /** 등록된 작업자·검사자 이름 */
        function registered() {
            const names = [];
            [[DB.STORES.OPERATORS, '작업자'], [DB.STORES.INSPECTORS, '검사자']].forEach(([store, kind]) => {
                (Storage.getAll(store) || []).forEach(p => {
                    const name = String(p.name || '').trim();
                    if (name && !names.some(n => n.name === name)) names.push({ name, info: p.dept || p.position || kind });
                });
            });
            return names.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
        }

        async function render(container) {
            _container = container;
            container.innerHTML = '<div class="empty-state"><h4>불러오는 중입니다…</h4></div>';
            await Storage.refresh(DB.STORES.DAILY_MANPOWER);
            await ensureStores([DB.STORES.OPERATORS, DB.STORES.INSPECTORS]);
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

        const attr = () => (canWrite() ? '' : 'disabled');
        const countText = key => `${_rows[key].people.length}명 · ${n1(DailyReportCalc.manHours(_rows[key]))} MH`;
        const total = () => Object.values(_rows).reduce((s, r) => s + DailyReportCalc.manHours(r), 0);
        const totalText = () => `합계 ${Object.values(_rows).reduce((s, r) => s + r.people.length, 0)}명 · ${n1(total())} MH`;

        function hoursInput(key, index, field, value, placeholder) {
            return `<input type="number" min="0" step="any" inputmode="decimal" class="form-input" style="width:64px;padding:4px 6px;text-align:right;"
                value="${esc(value)}" placeholder="${placeholder}" ${attr()} oninput="DailyManpowerModule.set('${key}',${index},'${field}',this.value)">`;
        }

        function card(g) {
            const r = _rows[g.key];
            const people = r.people.map((p, i) => `<tr>
                <td style="white-space:nowrap;font-weight:700;">${esc(p.name)}</td>
                <td>${hoursInput(g.key, i, 'regular', p.regular, DailyReportCalc.REGULAR_HOURS)}</td>
                <td>${hoursInput(g.key, i, 'ot', p.ot, '0')}</td>
                <td>${hoursInput(g.key, i, 'off', p.off, '0')}</td>
                <td>${canWrite() ? `<button class="btn btn-outline btn-sm" title="명단에서 빼기" onclick="DailyManpowerModule.removePerson('${g.key}',${i})">×</button>` : ''}</td></tr>`).join('');
            return `<div class="card"><div class="card-body" style="padding:12px;">
                <div style="display:flex;gap:8px;align-items:center;white-space:nowrap;margin-bottom:6px;">
                    <strong>${esc(g.label)}</strong><span id="mpSum_${g.key}" style="color:var(--text-muted);">${countText(g.key)}</span>
                    <span style="flex:1;"></span>
                    ${canWrite() ? `<button class="btn btn-outline btn-sm" onclick="DailyManpowerModule.openPicker('${g.key}')">+ 인원 추가</button>` : ''}
                </div>
                ${r.people.length ? `<table class="data-table" style="text-align:center;">
                    <thead><tr><th>이름</th><th>정규(h)</th><th>잔업(h)</th><th>제외(h)</th><th></th></tr></thead><tbody>${people}</tbody></table>` : ''}
                <input type="text" class="form-input" style="margin-top:6px;padding:4px 6px;" placeholder="비고" value="${esc(r.note)}" ${attr()}
                    oninput="DailyManpowerModule.setNote('${g.key}',this.value)">
            </div></div>`;
        }

        function paint() {
            if (!_container) return;
            const saved = records().find(r => r.date === _date);
            const legacy = saved && Object.values(saved.rows || {}).some(r => !r.people && Number(r.regular));
            _container.innerHTML = `
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px;">
                    <input type="date" class="form-input" style="width:auto;" value="${esc(_date)}" onchange="DailyManpowerModule.open(this.value)">
                    <span style="color:var(--text-muted);white-space:nowrap;">${saved ? '저장됨' + (saved.updatedByName ? ' · ' + esc(saved.updatedByName) : '') : '미입력'}</span>
                    <strong id="mpTotal" style="white-space:nowrap;">${totalText()}</strong>
                    <span style="flex:1;"></span>
                    ${canWrite() ? '<button class="btn btn-outline" onclick="DailyManpowerModule.copyPrevious()">전일 명단 불러오기</button>' : ''}
                    <button class="btn btn-secondary" onclick="Router.navigateTo('daily-report')">일일 생산 보고서</button>
                    ${canWrite() ? '<button class="btn btn-primary" onclick="UIUtils.guardClick(\'daily-manpower-save\', () => DailyManpowerModule.save(), event)">저장</button>' : ''}
                </div>
                ${legacy ? '<p style="color:var(--accent-red);">이 날짜는 인원 수로 저장돼 있습니다. 명단을 입력해 저장하면 명단 방식으로 바뀝니다.</p>' : ''}
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(400px,1fr));gap:12px;align-items:start;">${DailyReportCalc.MP_GROUPS.map(card).join('')}</div>
                <p style="color:var(--text-muted);font-size:0.82rem;margin:10px 0 0;">
                    MH = 정규(비워 두면 ${DailyReportCalc.REGULAR_HOURS}시간) + 잔업 − 제외(조퇴·외출·지원 보냄). 그날 일한 사람만 넣고, 두 구분에서 일한 사람은 정규 시간을 나눠 적습니다.</p>`;
        }

        function refreshSums(key) {
            const sum = document.getElementById('mpSum_' + key);
            if (sum) sum.textContent = countText(key);
            const all = document.getElementById('mpTotal');
            if (all) all.textContent = totalText();
        }

        function set(key, index, field, value) {
            _rows[key].people[index][field] = value;
            refreshSums(key);
        }

        function setNote(key, value) { _rows[key].note = value; }

        function removePerson(key, index) { _rows[key].people.splice(index, 1); paint(); }

        function openPicker(key) {
            const group = DailyReportCalc.MP_GROUPS.find(g => g.key === key);
            const inGroup = new Set(_rows[key].people.map(p => p.name));
            const elsewhere = {};
            DailyReportCalc.MP_GROUPS.forEach(g => _rows[g.key].people.forEach(p => { elsewhere[p.name] = g.label; }));
            const list = registered().filter(p => !inGroup.has(p.name)).map(p => `
                <label style="display:flex;gap:6px;align-items:center;white-space:nowrap;">
                    <input type="checkbox" class="mp-pick" value="${esc(p.name)}">${esc(p.name)}
                    <span style="color:var(--text-muted);font-size:0.75rem;">${esc(elsewhere[p.name] || p.info)}</span></label>`).join('');
            UIUtils.showModal(group.label + ' 인원 추가', `
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:6px;max-height:50vh;overflow:auto;">
                    ${list || '<span style="color:var(--text-muted);">추가할 등록 인원이 없습니다.</span>'}</div>
                <div class="form-group" style="margin-top:12px;">
                    <label class="form-label">직접 입력 (지원·파견 등, 쉼표로 여러 명)</label>
                    <input type="text" class="form-input" id="mpCustom"></div>`,
                `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
                 <button class="btn btn-primary" onclick="DailyManpowerModule.addPicked('${key}')">추가</button>`, 'md');
        }

        function addPicked(key) {
            const names = Array.from(document.querySelectorAll('.mp-pick:checked')).map(el => el.value)
                .concat(String((document.getElementById('mpCustom') || {}).value || '').split(','))
                .map(n => n.trim()).filter(Boolean);
            names.forEach(name => {
                if (!_rows[key].people.some(p => p.name === name)) _rows[key].people.push({ name, regular: '', ot: '', off: '' });
            });
            UIUtils.closeModal();
            paint();
        }

        function copyPrevious() {
            const prev = records().filter(r => r.date < _date).sort((a, b) => b.date.localeCompare(a.date))[0];
            if (!prev) { UIUtils.toast('불러올 이전 입력이 없습니다.', 'warning'); return; }
            loadRows(prev);
            // 비고·잔업·제외 시간은 그날의 일이므로 가져오지 않는다.
            Object.values(_rows).forEach(r => {
                r.note = '';
                r.people = r.people.map(p => ({ name: p.name, regular: p.regular, ot: '', off: '' }));
            });
            paint();
            UIUtils.toast(prev.date + ' 명단을 불러왔습니다. 확인 후 저장하세요.', 'success');
        }

        async function save() {
            if (!canWrite()) { UIUtils.toast('인원·공수 입력 권한이 없습니다.', 'warning'); return; }
            const rows = {};
            const regularByName = {};
            for (const g of DailyReportCalc.MP_GROUPS) {
                const r = _rows[g.key];
                for (const p of r.people) {
                    if (DailyReportCalc.personHours(p) < 0) {
                        UIUtils.toast(g.label + ' ' + p.name + ': 제외 시간이 근무 시간보다 큽니다.', 'warning');
                        return;
                    }
                    const regular = DailyReportCalc.personHours({ regular: p.regular });
                    regularByName[p.name] = (regularByName[p.name] || 0) + regular;
                }
                rows[g.key] = { people: r.people, note: String(r.note || '').trim() };
            }
            const over = Object.keys(regularByName).filter(n => regularByName[n] > DailyReportCalc.REGULAR_HOURS);
            if (over.length) {
                UIUtils.toast(over.join(', ') + ': 정규 시간 합계가 8시간을 넘습니다. 구분별로 나눠 적으세요.', 'warning');
                return;
            }
            const user = AuthModule.getCurrentUser() || {};
            const data = { date: _date, rows, updatedAt: new Date().toISOString(), updatedByName: user.name || user.username || '' };
            const existing = records().find(r => r.date === _date);
            if (existing && !AuthModule.canAdjustPage(PAGE)) { UIUtils.toast('수정 권한이 없습니다.', 'warning'); return; }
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

        return { render, refreshInPlace, open, set, setNote, removePerson, openPicker, addPicked, copyPrevious, save };
    })();

    window.DailyReportModule = DailyReportModule;
    window.DailyManpowerModule = DailyManpowerModule;
})();
