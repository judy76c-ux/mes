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
        let _detail = null;   // 손실금액 상세 페이지의 대상. null 이면 보고서
        const _links = [];    // 링크 번호 → 대상 (품명에 따옴표·괄호가 있어 번호로 넘긴다)

        /** 손실금액에 붙이는 링크. kind: 'defect' 불량 손실 · 'loss' 공정 LOSS */
        function link(text, scope) {
            _links.push(scope);
            return `<a href="#" class="dr-link" title="산출 방법 보기" onclick="DailyReportModule.openLoss(${_links.length - 1});return false;">${text}</a>`;
        }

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
            _links.length = 0;
            if (_detail) { _container.innerHTML = detailPage(_detail); return; }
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

        function setDate(v) { if (v) { _date = v; _detail = null; paint(); } }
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
            .dr-cols{display:grid;grid-template-columns:2.2fr 1fr;gap:8px;align-items:start;}
            .dr-note{color:#555;font-size:10px;margin-top:4px;}
            .dr-link{color:#1d4ed8;text-decoration:underline;cursor:pointer;}
            .dr-formula{border:1.5px solid #333;border-radius:4px;padding:8px 12px;margin:6px 0;font-size:15px;font-weight:700;}
            .dr-how{margin:4px 0 8px;padding-left:18px;font-size:12px;}
        `;

        const money = v => n0(v) + '원';
        const prodText = (amt, output) => (amt ? n0(amt) : (output ? '단가 미등록' : '-'));

        /* 계획도 작업 기록도 없는 도장 라인은 그날 비가동으로 본다 (조업 8시간 = 480분). */
        const IDLE_MIN = 480;
        const isIdle = (r, line) => !r.paint.timeline[line].plan.length
            && !r.paint.stats[line].planQty && !r.paint.rows.some(x => x.process === line);

        function kpiBox(title, st, productivity, mh, withPlan, idle, line) {
            if (idle) return `<div class="dr-kpi"><h3>${esc(title)}</h3><div class="big"><span><b>비가동</b></span></div>
                <div>생산 계획 없음</div><div>투입 MH ${mh == null ? '미입력' : n1(mh)}</div></div>`;
            const big = [];
            if (withPlan) big.push(`<span>달성률<b>${pct(st.achieve)}</b></span>`);
            big.push(`<span>작업효율<b>${pct(st.efficiency)}</b></span>`);
            big.push(`<span>불량률<b>${pct1(st.defectRate)}</b></span>`);
            const out = withPlan
                ? `산출 ${n0(st.output)} / 계획 ${n0(st.planQty)}${st.unplannedOutput ? ' (계획 외 ' + n0(st.unplannedOutput) + ' 포함)' : ''}`
                : `산출 ${n0(st.output)}`;
            return `<div class="dr-kpi"><h3>${esc(title)}</h3><div class="big">${big.join('')}</div>
                <div>${out} · 검사 진행 ${pct(st.inspProgress)}${st.inspBase > st.inspQty ? ' (미검사 ' + n0(st.inspBase - st.inspQty) + ')' : ''}</div>
                <div>생산금액 <b>${money(st.prodAmt)}</b>${st.noSaleQty ? ' (판매가 미등록 ' + n0(st.noSaleQty) + '개 제외)' : ''}</div>
                <div>불량 ${n0(st.defectQty)} · ${link(money(st.defectAmt), { kind: 'defect', dates: [_date], line })} &nbsp;|&nbsp; 공정 LOSS ${n0(st.lossQty)} · ${link(money(st.lossAmt), { kind: 'loss', dates: [_date], line })}${st.unpricedQty ? ' &nbsp;|&nbsp; 단가 미등록 ' + n0(st.unpricedQty) + '개' : ''}</div>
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
            const shift = DailyReportCalc.intervals('08:30', '17:30');
            const paintGroup = (line, name, color, planColor) => {
                const d = r.paint.timeline[line];
                if (isIdle(r, line)) return { name, color, rows: [{ label: '비가동', list: shift.map(([a, b]) => [a, b, '비가동 · 계획 없음']), fill: '#d1d5db', ink: '#111', right: '비가동' }] };
                return { name, color, rows: [{ label: '계획', list: d.plan, fill: planColor, ink: '#111' }, { label: '실적', list: d.actual, fill: color }] };
            };
            // 조업 8시간 = 08:30~17:30 에서 점심 1시간 제외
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
                return `<div class="dr-tl${x.shift ? ' slim' : ''}"><span class="nm">${esc(x.label)}</span><span class="bar">${grid}${shade(x.shift)}${bars(x.list, x.fill, x.ink || '#fff')}</span><span class="eff">${x.right || (used ? hm(used) : '-')}</span></div>`;
            };
            return `<div class="dr-sec">시간대 ${hm(from)} ~ ${hm(to)} <span class="dr-note">연한 색 = 계획, 진한 색 = 실적, 노란 띠 = 식사 · 오른쪽 = 가동 시간</span></div>
                <div class="dr-tl-axis"><span></span><span class="scale">${hours.map(h => `<b style="left:${at(h)}%">${hm(h)}</b>`).join('')}</span><span class="end"></span></div>` +
                groups.map(g => `<div class="dr-tl-group" style="--c:${g.color}"><div class="dr-tl-name">${esc(g.name)}</div><div class="dr-tl-rows">${g.rows.map(row).join('')}</div></div>`).join('');
        }

        /* 품목별 실적 — 도장 A·B·레이저를 머리줄과 소계로 나눈다. 색은 타임라인과 같다. */
        function detailTable(r) {
            const mhSum = rows => rows.reduce((s, x) => s + (x.mh || 0), 0);
            const groups = [
                { name: '도장 A라인', line: '도장-A', idle: isIdle(r, '도장-A'), color: '#1d4ed8', tint: '#e3eafd', rows: r.paint.rows.filter(x => x.process === '도장-A'), st: r.paint.stats['도장-A'], plan: true, label: () => '도장 A' },
                { name: '도장 B라인', line: '도장-B', idle: isIdle(r, '도장-B'), color: '#c2410c', tint: '#fbe8df', rows: r.paint.rows.filter(x => x.process === '도장-B'), st: r.paint.stats['도장-B'], plan: true, label: () => '도장 B' },
                { name: '레이저', line: '레이저', color: '#047857', tint: '#def1ea', rows: r.laser.rows, st: r.laser.stat, plan: false, label: x => (x.process === '-' ? '호기 미지정' : x.process) }
            ];
            const time = min => (min ? hm(min) : '-');
            const inspCells = (inspQty, output, defectQty, amt, scope) =>
                `<td class="r">${inspQty ? n0(inspQty) : (output ? '미검사' : '-')}</td><td class="r">${inspQty ? n0(defectQty) : '-'}</td><td class="r">${inspQty ? link(n0(amt), scope) : '-'}</td>`;
            const body = groups.map(g => {
                const edge = `border-left:5px solid ${g.color};`;
                const head = `<tr class="grp"><td colspan="17" class="l" style="background:${g.color};color:#fff;">${esc(g.name)} · ${g.idle ? '비가동' : g.rows.length + '건'}</td></tr>`;
                if (g.idle) return head + `<tr><td colspan="17" style="${edge}"><b>비가동</b> · 생산 계획 없음</td></tr>`;
                if (!g.rows.length) return head + `<tr><td colspan="17" style="${edge}">작업 기록이 없습니다.</td></tr>`;
                const rows = g.rows.map(x => `<tr>
                    <td style="${edge}white-space:nowrap;">${esc(g.label(x))}</td><td>${esc(x.carModel)}</td><td class="l">${esc(x.partName)}</td><td>${esc(x.color)}</td>
                    <td class="r">${x.planQty == null ? '-' : n0(x.planQty)}</td><td class="r">${n0(x.output)}</td><td class="r">${prodText(x.prodAmt, x.output)}</td><td class="r">${pct(x.achieve)}</td>
                    <td class="r">${time(x.actualMin)}</td><td class="r">${time(x.stdMin)}</td><td class="r">${pct(x.efficiency)}</td>
                    <td class="r">${x.workers ? n0(x.workers) : '-'}</td><td class="r">${x.mh ? n1(x.mh) : '-'}</td>
                    ${inspCells(x.inspQty, x.output, x.defectQty, x.defectAmt, { kind: 'defect', dates: [r.date], line: g.line, item: itemKey(x) })}
                    <td class="l">${esc(x.reason)}</td></tr>`).join('');
                const st = g.st;
                const total = `<tr class="sum" style="--t:${g.tint}">
                    <td colspan="4" style="${edge}">${esc(g.name)} 소계</td>
                    <td class="r">${g.plan ? n0(st.planQty) : '-'}</td><td class="r">${n0(st.output)}</td><td class="r">${prodText(st.prodAmt, st.output)}</td><td class="r">${g.plan ? pct(st.achieve) : '-'}</td>
                    <td class="r">${time(st.actualMin)}</td><td class="r">${time(st.stdMin)}</td><td class="r">${pct(st.efficiency)}</td>
                    <td class="r">-</td><td class="r">${mhSum(g.rows) ? n1(mhSum(g.rows)) : '-'}</td>
                    ${inspCells(st.inspQty, st.output, st.defectQty, st.defectAmt, { kind: 'defect', dates: [r.date], line: g.line })}<td></td></tr>`;
                return head + rows + total;
            }).join('');
            return `<div class="dr-sec">품목별 실적</div><table><tr>
                <th>라인·호기</th><th>차종</th><th>품명</th><th>컬러</th><th>계획</th><th>산출</th><th>생산금액</th><th>달성률</th><th>실작업</th><th>표준</th><th>작업효율</th><th>인원</th><th>공수(MH)</th><th>검사</th><th>불량</th><th>손실금액</th><th>사유·비고</th></tr>
                ${body}</table>`;
        }

        /* 라인·품목별 불량 집계 — 품목별 실적 행을 라인+차종+품명+컬러로 합친다. */
        const LINES = [
            { key: '도장-A', name: '도장 A', color: '#1d4ed8', tint: '#e3eafd' },
            { key: '도장-B', name: '도장 B', color: '#c2410c', tint: '#fbe8df' },
            { key: '레이저', name: '레이저', color: '#047857', tint: '#def1ea' }
        ];
        const itemKey = x => [x.carModel, x.partName, x.color].map(v => String(v || '')).join('|');

        function itemsOf(r, line) {
            const rows = line === '레이저' ? r.laser.rows : r.paint.rows.filter(x => x.process === line);
            const map = new Map();
            rows.forEach(x => {
                if (!x.output && !x.inspQty) return;
                const key = itemKey(x);
                const it = map.get(key) || { key, carModel: x.carModel, partName: x.partName, color: x.color, output: 0, prod: 0, inspQty: 0, defectQty: 0, amt: 0, types: new Map() };
                it.output += x.output;
                it.prod += x.prodAmt;
                it.inspQty += x.inspQty;
                it.defectQty += x.defectQty;
                it.amt += x.defectAmt;
                (x.defects || []).forEach(d => { if (d.qty > 0) it.types.set(d.name, (it.types.get(d.name) || 0) + d.qty); });
                map.set(key, it);
            });
            return Array.from(map.values()).sort((a, b) => b.amt - a.amt || b.defectQty - a.defectQty);
        }

        const sumItems = list => list.reduce((s, x) => {
            s.output += x.output; s.prod += x.prod; s.inspQty += x.inspQty; s.defectQty += x.defectQty; s.amt += x.amt;
            return s;
        }, { output: 0, prod: 0, inspQty: 0, defectQty: 0, amt: 0 });

        const itemCells = x => `<td>${esc(x.carModel)}</td><td class="l">${esc(x.partName)}</td><td>${esc(x.color)}</td>`;

        function lossTable(r) {
            const all3 = [];
            // 합계 줄의 생산금액은 비운다 — 도장품이 레이저를 거치면 같은 제품이 두 번 더해진다.
            const figures = (x, noProd, scope) => `<td class="r">${noProd ? '-' : prodText(x.prod, x.output)}</td>` + (x.inspQty
                ? `<td class="r">${n0(x.inspQty)}</td><td class="r">${n0(x.defectQty)}</td><td class="r">${pct1(x.defectQty / x.inspQty)}</td><td class="r">${link(n0(x.amt), Object.assign({ kind: 'defect', dates: [r.date] }, scope))}</td>`
                : '<td class="r">미검사</td><td class="r">-</td><td class="r">-</td><td class="r">-</td>');
            const body = LINES.map(g => {
                const items = itemsOf(r, g.key);
                if (!items.length) return '';
                all3.push(...items);
                const edge = `border-left:5px solid ${g.color};`;
                const rows = items.map(x => {
                    const top = Array.from(x.types).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, qty]) => esc(name) + ' ' + n0(qty)).join(', ');
                    return `<tr><td style="${edge}white-space:nowrap;">${g.name}</td>${itemCells(x)}${figures(x, false, { line: g.key, item: x.key })}<td class="l">${top || '-'}</td></tr>`;
                }).join('');
                return rows + `<tr class="sum" style="--t:${g.tint}"><td colspan="4" style="${edge}">${g.name} 소계</td>${figures(sumItems(items), false, { line: g.key })}<td></td></tr>`;
            }).join('');
            const total = body ? `<tr class="sum" style="--t:#eef1f5"><td colspan="4">합계</td>${figures(sumItems(all3), true, {})}<td></td></tr>` : '';
            return `<div class="dr-sec">라인·품목별 생산금액 · 불량 손실금액</div><table><tr>
                <th>라인</th><th>차종</th><th>품명</th><th>컬러</th><th>생산금액</th><th>검사</th><th>불량</th><th>불량률</th><th>손실금액</th><th>불량 상위 유형</th></tr>
                ${body || '<tr><td colspan="10">생산 실적 없음</td></tr>'}${total}</table>`;
        }

        function recentTable(r) {
            const dates = workDates().filter(d => d <= r.date).slice(-5);
            const days = dates.map(d => (d === r.date ? r : computeFor(d)));
            // 생산금액 / 손실금액 (불량률) — 검사가 덜 끝난 날은 진행률을 함께 적는다.
            const cell = (x, noProd, scope) => {
                if (!x || (!x.output && !x.inspQty)) return '<td class="r">-</td>';
                const prod = noProd ? '' : `<b>${prodText(x.prod, x.output)}</b> / `;
                if (!x.inspQty) return `<td class="r">${prod}미검사</td>`;
                const progress = x.output > x.inspQty ? ` · 검${Math.round(x.inspQty / x.output * 100)}%` : '';
                return `<td class="r">${prod}${link(n0(x.amt), Object.assign({ kind: 'defect', dates }, scope))} <span class="dr-note">(${pct1(x.defectQty / x.inspQty)}${progress})</span></td>`;
            };
            const everyDay = days.map(() => []);
            const body = LINES.map(g => {
                const perDay = days.map(x => itemsOf(x, g.key));
                const keys = new Map();
                perDay.forEach((list, i) => {
                    everyDay[i].push(...list);
                    list.forEach(x => keys.set(x.key, x));
                });
                if (!keys.size) return '';
                const edge = `border-left:5px solid ${g.color};`;
                const rows = Array.from(keys.values()).map(item => {
                    const hits = perDay.map(list => list.find(x => x.key === item.key));
                    return { item, hits, sum: sumItems(hits.filter(Boolean)) };
                }).sort((a, b) => b.sum.amt - a.sum.amt).map(({ item, hits, sum }) =>
                    `<tr><td style="${edge}white-space:nowrap;">${g.name}</td>${itemCells(item)}${hits.map((x, i) => cell(x, false, { dates: [dates[i]], line: g.key, item: item.key })).join('')}${cell(sum, false, { line: g.key, item: item.key })}</tr>`).join('');
                return rows + `<tr class="sum" style="--t:${g.tint}"><td colspan="4" style="${edge}">${g.name} 소계</td>${perDay.map((l, i) => cell(sumItems(l), false, { dates: [dates[i]], line: g.key })).join('')}${cell(sumItems(perDay.flat()), false, { line: g.key })}</tr>`;
            }).join('');
            const total = body ? `<tr class="sum" style="--t:#eef1f5"><td colspan="4">합계</td>${everyDay.map((l, i) => cell(sumItems(l), true, { dates: [dates[i]] })).join('')}${cell(sumItems(everyDay.flat()), true, {})}</tr>` : '';
            return `<div class="dr-sec">최근 5일 생산분 — 라인·품목별 생산·손실금액 <span class="dr-note">생산금액 / 손실금액 (불량률 · 검사 진행) · 합계 줄은 손실금액만 · 현재 기준</span></div><table><tr>
                <th>라인</th><th>차종</th><th>품명</th><th>컬러</th>${dates.map(d => `<th>${esc(d.slice(5))}</th>`).join('')}<th>5일 합계</th></tr>
                ${body || `<tr><td colspan="${dates.length + 5}">생산 실적 없음</td></tr>`}${total}</table>`;
        }

        function bottom(r) {
            const equips = new Map(all(DB.STORES.EQUIP_MASTER).map(e => [String(e.id), e]));
            const idleRows = DailyReportCalc.PAINT_LINES.filter(l => isIdle(r, l)).map(l =>
                `<tr><td>${esc(l.replace('-', ' '))}라인</td><td>계획 없음</td><td class="r">${IDLE_MIN}분</td><td class="l">생산 계획 없음</td></tr>`).join('');
            const downs = idleRows + all(DB.STORES.EQUIP_DOWNTIME).filter(d => String(d.date || '').slice(0, 10) === r.date).map(d => {
                const e = equips.get(String(d.equipId)) || {};
                return `<tr><td>${esc(e.name || e.equipName || '-')}</td><td>${esc(d.category)}</td><td class="r">${n0(d.duration)}분</td><td class="l">${esc([d.cause, d.action].filter(Boolean).join(' → '))}</td></tr>`;
            }).join('');
            return `<div class="dr-cols">
                <div>${lossTable(r)}</div>
                <div><div class="dr-sec">비가동 · 조치</div><table><tr><th>설비</th><th>분류</th><th>시간</th><th>원인 → 조치</th></tr>${downs || '<tr><td colspan="4">등록된 비가동 없음</td></tr>'}</table>
                <table style="margin-top:4px;"><tr><th style="width:70px;">특이사항</th><td style="height:44px;"></td></tr></table></div></div>
                ${recentTable(r)}`;
        }

        function buildSheet(r) {
            const s = r.paint.stats, mp = r.manpower, p = r.productivity, src = r.laser.endSources;
            return `<div class="dr-sheet">
                <div class="dr-head"><div><h2>일일 생산 보고서</h2>생산일 <b>${esc(dateLabel(r.date))}</b> · 작성 ${esc(UIUtils.today())}</div>
                    <table class="dr-sign"><tr><th>작성</th><th>검토</th><th>승인</th></tr><tr><td></td><td></td><td></td></tr></table></div>
                <div class="dr-kpis">
                    ${kpiBox('도장 A라인', s['도장-A'], p.paintA, mp && mp.paintA, true, isIdle(r, '도장-A'), '도장-A')}
                    ${kpiBox('도장 B라인', s['도장-B'], p.paintB, mp && mp.paintB, true, isIdle(r, '도장-B'), '도장-B')}
                    ${kpiBox('레이저', r.laser.stat, p.laser, mp && mp.laser, false, false, '레이저')}
                </div>
                <div class="dr-sec">인원 · 공수</div>${manpowerTable(r)}
                ${timeline(r)}
                ${detailTable(r)}
                ${bottom(r)}
                <div class="dr-note">작업효율 = 표준시간 ÷ 실작업시간(식사 제외). 불량은 생산일 기준이며 출하검사는 제외. 생산금액은 산출×판매가(라인별 합산, 라인 간 합계는 내지 않음), 손실금액은 제조가격 기준.
                    레이저 종료시각: 직접 입력 ${src.manual}건 · 완료 버튼 ${src.button}건 · 자동값(미확인) ${src.auto}건${r.laser.inProgress ? ' · 작업중(제외) ' + r.laser.inProgress + '건' : ''}.
                    표준을 못 구해 효율에서 뺀 작업 ${s['도장-A'].noStdCount + s['도장-B'].noStdCount + r.laser.stat.noStdCount}건.</div>
            </div>`;
        }

        /* ── 손실금액 상세 (산출 방법) ───────────────────── */
        function detailRows(scope) {
            const out = [];
            scope.dates.forEach(date => {
                const r = computeFor(date);
                LINES.forEach(g => {
                    if (scope.line && scope.line !== g.key) return;
                    const rows = g.key === '레이저' ? r.laser.rows : r.paint.rows.filter(x => x.process === g.key);
                    rows.forEach(x => {
                        if (!x.basis || (scope.item && itemKey(x) !== scope.item)) return;
                        if (scope.kind === 'loss' ? !x.basis.lossQty : !x.inspQty) return;
                        out.push({ date, line: g.key === '레이저' ? '레이저 ' + (x.process === '-' ? '호기 미지정' : x.process) : g.name, x });
                    });
                });
            });
            return out;
        }

        function detailSheet(scope) {
            const defect = scope.kind !== 'loss';
            const title = defect ? '불량 손실금액' : '공정 LOSS 손실금액';
            const list = detailRows(scope);
            const qtyOf = x => (defect ? x.defectQty : x.basis.lossQty);
            const amtOf = x => (defect ? x.defectAmt : x.basis.lossAmt);
            const qty = list.reduce((s, { x }) => s + qtyOf(x), 0);
            const amt = list.reduce((s, { x }) => s + amtOf(x), 0);
            const unpriced = list.reduce((s, { x }) => s + (x.basis.price > 0 ? 0 : qtyOf(x)), 0);
            const prices = Array.from(new Set(list.filter(({ x }) => qtyOf(x) > 0 && x.basis.price > 0).map(({ x }) => x.basis.price)));
            const span = scope.dates.length > 1 ? dateLabel(scope.dates[0]) + ' ~ ' + dateLabel(scope.dates[scope.dates.length - 1]) : dateLabel(scope.dates[0]);
            const first = scope.item && list[0] ? list[0].x : null;
            const target = [scope.line ? LINES.find(g => g.key === scope.line).name : '전체 라인',
                first ? [first.carModel, first.partName, first.color].filter(Boolean).join(' ') : '전체 품목'].join(' · ');
            const formula = !list.length ? '해당하는 기록이 없습니다.'
                : prices.length === 1 && !unpriced
                    ? `${defect ? '불량 수량' : '공정 LOSS 수량'} ${n0(qty)}개 × 제조가격 ${n0(prices[0])}원 = ${n0(amt)}원`
                    : `작업별 (${defect ? '불량 수량' : '공정 LOSS 수량'} × 제조가격)의 합 = ${n0(amt)}원 · 수량 합계 ${n0(qty)}개`;
            const how = (defect ? [
                '손실금액 = 불량 수량 × 제조가격 (작업 기록마다 계산해서 더합니다)',
                '도장 불량 수량 = 그 작업에 연결된 도장 검사 기록의 불량 수량 합',
                '레이저 불량 수량 = 그 작업일지에 연결된 레이저 검사 기록의 불량 수량 합',
                '생산일 기준입니다. 검사를 다음 날 해도 생산한 날의 손실로 잡으므로, 검사가 진행되면 금액이 늘 수 있습니다. 출하검사 불량은 넣지 않습니다.'
            ] : [
                '손실금액 = 공정 LOSS 수량 × 제조가격',
                '도장 공정 LOSS = 투입 수량 − 산출 수량',
                '레이저 공정 LOSS = 작업일지의 QC 초물 + 중물 + 종물 LOSS'
            ]).concat([
                '제조가격 = 제품 정보의 제조가격. 차종·품명·컬러가 같은 제품을 쓰고, 같은 컬러가 없으면 같은 차종·품명의 다른 컬러 제품 가격을 씁니다(표에 표시).',
                '제조가격이 없는 수량은 금액에서 빠집니다.'
            ]);
            const priceCell = x => {
                if (!x.basis.priceFound) return '제품 미등록';
                if (!(x.basis.price > 0)) return '미등록';
                const other = x.basis.priceColor !== String(x.color || '');
                return n0(x.basis.price) + (other ? `<div class="dr-note">${esc(x.basis.priceColor || '컬러 없음')} 제품 가격</div>` : '');
            };
            const qtyCells = x => (defect
                ? `<td class="r">${n0(x.output)}</td><td class="r">${n0(x.inspQty)}</td><td class="r">${n0(x.defectQty)}</td>`
                : `<td class="r">${n0(x.basis.inputQty)}</td><td class="r">${n0(x.output)}</td><td class="r">${n0(x.basis.lossQty)}</td>`);
            const source = x => {
                if (!defect) return x.basis.qcLoss ? `QC 초 ${n0(x.basis.qcLoss[0])} · 중 ${n0(x.basis.qcLoss[1])} · 종 ${n0(x.basis.qcLoss[2])}` : `투입 ${n0(x.basis.inputQty)} − 산출 ${n0(x.output)}`;
                const insp = x.basis.inspections.map(i => `${esc(i.date ? i.date.slice(5) : '')} 검사 ${n0(i.inspQty)} / 불량 ${n0(i.defectQty)}`).join('<br>');
                const types = (x.defects || []).filter(d => d.qty > 0).map(d => esc(d.name) + ' ' + n0(d.qty)).join(', ');
                return insp + (types ? `<div class="dr-note">유형: ${types}</div>` : '');
            };
            const rows = list.map(({ date, line, x }) => `<tr><td>${esc(date.slice(5))}</td><td>${esc(line)}</td>${itemCells(x)}
                <td style="white-space:nowrap;">${esc(x.basis.startTime)}~${esc(x.basis.endTime)}</td>${qtyCells(x)}
                <td class="r">${priceCell(x)}</td><td class="r"><b>${n0(amtOf(x))}</b></td><td class="l">${source(x)}</td></tr>`).join('');
            const heads = defect ? ['산출', '검사', '불량'] : ['투입', '산출', '공정 LOSS'];
            return `<div class="dr-sheet">
                <div class="dr-head"><div><h2>${title} 산출 상세</h2>생산일 <b>${esc(span)}</b> · ${esc(target)}</div></div>
                <div class="dr-formula">${formula}${unpriced ? ` <span class="dr-note">(제조가격 미등록 ${n0(unpriced)}개 제외)</span>` : ''}</div>
                <div class="dr-sec">산출 방법</div><ul class="dr-how">${how.map(t => `<li>${t}</li>`).join('')}</ul>
                <div class="dr-sec">작업별 계산 근거</div><table><tr><th>생산일</th><th>라인</th><th>차종</th><th>품명</th><th>컬러</th><th>작업시간</th>
                ${heads.map(h => `<th>${h}</th>`).join('')}<th>제조가격</th><th>손실금액</th><th>${defect ? '검사 기록' : '수량 근거'}</th></tr>
                ${rows || '<tr><td colspan="12">해당하는 기록이 없습니다.</td></tr>'}
                ${rows ? `<tr class="sum" style="--t:#eef1f5"><td colspan="8">합계</td><td class="r">${n0(qty)}</td><td></td><td class="r">${n0(amt)}</td><td></td></tr>` : ''}</table>
            </div>`;
        }

        function detailPage(scope) {
            return `<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;">
                    <button class="btn btn-outline btn-sm" onclick="DailyReportModule.closeLoss()">← 보고서로</button>
                    <span style="flex:1;"></span>
                    <button class="btn btn-primary" onclick="DailyReportModule.printLoss()">A3 인쇄</button>
                </div>
                <div style="overflow:auto;"><style>${CSS}</style>${detailSheet(scope)}</div>`;
        }

        function openLoss(index) {
            if (!_links[index]) return;
            _detail = _links[index];
            paint();
            _container.scrollIntoView();
        }

        function closeLoss() { _detail = null; paint(); }

        function printLoss() {
            if (!_detail) return;
            const win = window.open('', '_blank');
            if (!win) { UIUtils.toast('팝업이 차단되어 인쇄 창을 열 수 없습니다.', 'warning'); return; }
            win.document.write(`<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>손실금액 산출 상세</title>
                <style>@page{size:A3 landscape;margin:8mm;}body{margin:0;font-family:'Malgun Gothic',sans-serif;}${CSS}
                .dr-sheet{min-width:0;padding:0;}</style></head><body>${detailSheet(_detail)}
                <script>window.onload=function(){setTimeout(function(){window.print();},300);};<\/script></body></html>`);
            win.document.close();
        }

        function print() {
            const win = window.open('', '_blank');
            if (!win) { UIUtils.toast('팝업이 차단되어 인쇄 창을 열 수 없습니다.', 'warning'); return; }
            // A3 가로(420×297mm, 여백 8mm) 한 장에 들어가도록 넘치면 비율로 줄인다.
            win.document.write(`<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>일일 생산 보고서 ${esc(_date)}</title>
                <style>@page{size:A3 landscape;margin:8mm;}body{margin:0;font-family:'Malgun Gothic',sans-serif;}${CSS}
                .dr-sheet{width:404mm;min-width:0;padding:0;box-sizing:border-box;}.dr-link{color:inherit;text-decoration:none;}</style></head><body>${buildSheet(computeFor(_date))}
                <script>window.onload=function(){var s=document.querySelector('.dr-sheet');var max=270*96/25.4;
                if(s.scrollHeight>max){s.style.zoom=(max/s.scrollHeight).toFixed(3);}setTimeout(function(){window.print();},300);};<\/script></body></html>`);
            win.document.close();
        }

        return { render, setDate, move, print, computeFor, openLoss, closeLoss, printLoss };
    })();

    /* ════════════════ 인원·공수 일지 ════════════════ */
    const DailyManpowerModule = (function () {
        const PAGE = 'daily-manpower';
        const OUTSOURCING_DOC_KEY = 'daily_manpower_outsourcing_v1';
        let _date = '';
        let _calMonth = '';
        let _historyScope = 'month'; // 'month' | 'recent'
        let _dirty = false;
        let _rows = {};
        let _outsourcing = [];
        let _editingOsId = '';
        let _osReturnGroup = '';
        let _container = null;

        // 입력 그룹은 DailyReportCalc.MP_GROUPS 가 원천이다 (그룹을 바꿔도 이 화면이 깨지지 않게 키를 직접 쓰지 않는다)
        const groupKeys = pred => DailyReportCalc.MP_GROUPS.filter(pred).map(g => g.key);
        const AREAS = [
            { key: 'paint', label: '도장', color: '#1d4ed8', tint: '#eff6ff', keys: groupKeys(g => g.area === 'paint') },
            { key: 'laser', label: '레이저', color: '#047857', tint: '#ecfdf5', keys: groupKeys(g => g.area === 'laser') },
            { key: 'etc', label: '기타', color: '#475569', tint: '#f8fafc', keys: ['etc'] }
        ];
        const GROUP_ACCENT = {
            paintA: '#1d4ed8', paintAOpMix: '#2563eb', paintAInsp: '#0284c7',
            paintB: '#c2410c', paintBOpMix: '#ea580c', paintBInsp: '#f59e0b',
            laserWork: '#047857', etc: '#475569'
        };

        const records = () => Storage.getAll(DB.STORES.DAILY_MANPOWER) || [];
        const canWrite = () => AuthModule.canWritePage(PAGE);
        const numVal = v => Number(String(v == null ? '' : v).replace(/,/g, '')) || 0;
        const regHours = p => (p.regular === '' || p.regular == null ? DailyReportCalc.REGULAR_HOURS : numVal(p.regular));
        const otHours = p => numVal(p.ot);
        const offHours = p => numVal(p.off);

        const MP_CSS = `
            .mp-wrap{display:flex;flex-direction:column;gap:12px;}
            .mp-topbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:12px 16px;}
            .mp-date-nav{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
            .mp-date-title{font-size:1.05rem;font-weight:800;color:var(--text-primary);margin-left:4px;white-space:nowrap;}
            .mp-badge{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:999px;font-size:0.76rem;font-weight:700;white-space:nowrap;}
            .mp-badge-ok{background:#dcfce7;color:#15803d;border:1px solid #86efac;}
            .mp-badge-miss{background:#fef3c7;color:#b45309;border:1px solid #fcd34d;}
            .mp-badge-warn{background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;}
            .mp-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
            .mp-cal-card .card-header{padding:8px 14px;}
            .mp-cal-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(52px,1fr));gap:4px;}
            .mp-cal-day{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:4px 2px;border-radius:7px;border:1px solid var(--border-color);background:var(--bg-secondary);cursor:pointer;font-size:0.72rem;line-height:1.25;transition:all .15s;min-height:42px;}
            .mp-cal-day:hover{border-color:var(--accent-blue);transform:translateY(-1px);}
            .mp-cal-day.done{background:#f0fdf4;border-color:#86efac;}
            .mp-cal-day.miss{background:#fef2f2;border-color:#fca5a5;}
            .mp-cal-day.wknd{background:#f8fafc;color:var(--text-muted);}
            .mp-cal-day.future{background:#f8fafc;opacity:0.65;}
            .mp-cal-day.selected{border:2px solid var(--accent-blue);box-shadow:0 0 0 2px rgba(59,130,246,0.18);}
            .mp-cal-num{font-weight:700;white-space:nowrap;}
            .mp-cal-num.sun{color:#dc2626;} .mp-cal-num.sat{color:#2563eb;}
            .mp-cal-sub{font-size:0.66rem;font-weight:600;white-space:nowrap;}
            .mp-cal-day.done .mp-cal-sub{color:#15803d;}
            .mp-cal-day.miss .mp-cal-sub{color:#dc2626;}
            .mp-miss-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px dashed var(--border-color);font-size:0.78rem;}
            .mp-miss-chip{border:1px solid #fca5a5;background:#fef2f2;color:#b91c1c;border-radius:999px;padding:2px 9px;font-size:0.74rem;font-weight:700;cursor:pointer;}
            .mp-miss-chip:hover{background:#fee2e2;}
            .mp-sheet-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;border-bottom:2px solid var(--border-color);background:linear-gradient(180deg,#ffffff,#f8fafc);}
            .mp-sheet-title{font-size:1.08rem;font-weight:800;color:var(--text-primary);display:flex;align-items:center;gap:8px;}
            .mp-sheet-meta{font-size:0.8rem;color:var(--text-secondary);margin-top:2px;}
            .mp-meta-box{display:grid;grid-template-columns:repeat(4,auto);border:1px solid var(--border-color);border-radius:8px;overflow:hidden;background:var(--bg-secondary);font-size:0.76rem;}
            .mp-meta-cell{padding:4px 10px;border-left:1px solid var(--border-color);text-align:center;white-space:nowrap;}
            .mp-meta-cell:first-child{border-left:none;}
            .mp-meta-cell span{display:block;font-size:0.68rem;color:var(--text-muted);}
            .mp-meta-cell strong{font-size:0.84rem;color:var(--text-primary);}
            .mp-log-table{width:100%;table-layout:auto;border-collapse:collapse;font-size:0.84rem;}
            .mp-log-table th,.mp-log-table td{border:1px solid var(--border-color);padding:5px 8px;vertical-align:middle;}
            .mp-log-table thead th{background:#f1f5f9;color:var(--text-secondary);font-size:0.76rem;font-weight:700;text-align:center;white-space:nowrap;padding:7px 8px;}
            .mp-log-table td.mp-col-fit{width:1%;white-space:nowrap;}
            .mp-log-table td.mp-col-note{width:auto;min-width:120px;padding:3px 6px;background:#fff;}
            .mp-area-cell{text-align:center;font-weight:800;font-size:0.82rem;white-space:nowrap;width:1%;}
            .mp-grp-cell{background:#fafbfc;white-space:nowrap;width:1%;}
            .mp-grp-inner{display:flex;align-items:center;justify-content:space-between;gap:8px;}
            .mp-grp-name{font-weight:700;color:var(--text-primary);}
            .mp-person-cell{display:flex;align-items:center;justify-content:space-between;gap:6px;white-space:nowrap;}
            .mp-person-name{font-weight:700;color:var(--text-primary);}
            .mp-dup-tag{font-size:0.68rem;padding:1px 5px;border-radius:4px;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;font-weight:600;}
            .mp-os-tag{font-size:0.68rem;padding:1px 5px;border-radius:4px;background:#fff7ed;color:#c2410c;border:1px solid #fdba74;font-weight:700;}
            .mp-pick-sec{margin-bottom:12px;}
            .mp-pick-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;font-size:0.82rem;font-weight:700;color:var(--text-secondary);}
            .mp-pick-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(124px,1fr));gap:8px;}
            .mp-pick-card{display:flex;gap:8px;align-items:center;min-width:0;padding:7px 10px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-secondary);cursor:pointer;}
            .mp-pick-card.os{background:#fffaf5;border-color:#fed7aa;}
            .mp-pick-card span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--text-primary);}
            .mp-del-btn{border:none;background:transparent;color:var(--text-muted);cursor:pointer;font-size:0.95rem;line-height:1;padding:2px 4px;border-radius:4px;}
            .mp-del-btn:hover{background:#fee2e2;color:#dc2626;}
            .mp-num-input{width:58px;padding:4px 6px;text-align:right;font-variant-numeric:tabular-nums;}
            .mp-mh-val{text-align:right;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;width:1%;}
            .mp-mh-val.neg{color:#dc2626;} .mp-mh-val.over{color:#1d4ed8;}
            .mp-sub-cell{text-align:right;white-space:nowrap;width:1%;background:#fafbfc;font-variant-numeric:tabular-nums;}
            .mp-sub-cell b{display:block;font-size:0.86rem;color:var(--text-primary);}
            .mp-sub-cell span{font-size:0.72rem;color:var(--text-muted);}
            .mp-empty-row{color:var(--text-muted);font-size:0.78rem;text-align:center;background:#fcfcfd;}
            .mp-area-sum td{font-weight:700;font-size:0.8rem;font-variant-numeric:tabular-nums;white-space:nowrap;}
            .mp-log-table tfoot td{background:#eef2ff;font-weight:800;font-size:0.84rem;border-top:2px solid #cbd5e1;font-variant-numeric:tabular-nums;white-space:nowrap;}
            .mp-sheet-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 16px;background:#f8fafc;border-top:1px solid var(--border-color);}
            .mp-warn-banner{margin:10px 16px 0;padding:8px 12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:0.8rem;font-weight:600;}
            .mp-hist-row{cursor:pointer;}
            .mp-hist-row.active td{background:#eff6ff !important;}
        `;

        function loadRows(record) {
            _rows = {};
            DailyReportCalc.MP_GROUPS.forEach(g => {
                const r = (record && record.rows && record.rows[g.key]) || {};
                _rows[g.key] = { people: (r.people || []).map(p => Object.assign({}, p)), note: r.note || '' };
            });
        }

        function normOutsourcing(item) {
            return {
                id: String((item && item.id) || ('os_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6))),
                name: String((item && item.name) || '').trim(),
                vendor: String((item && item.vendor) || '').trim(),
                note: String((item && item.note) || '').trim(),
                active: !(item && item.active === false),
                updatedAt: (item && item.updatedAt) || ''
            };
        }

        function sortOutsourcing(list) {
            return list.slice().sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'ko'));
        }

        async function loadOutsourcing() {
            try {
                const doc = typeof Storage.getConfigDoc === 'function'
                    ? await Storage.getConfigDoc(OUTSOURCING_DOC_KEY)
                    : await Storage.getConfigValue(OUTSOURCING_DOC_KEY);
                _outsourcing = Array.isArray(doc) ? sortOutsourcing(doc.map(normOutsourcing).filter(x => x.name)) : [];
            } catch (e) {
                _outsourcing = [];
            }
        }

        async function saveOutsourcingList(nextList) {
            const sorted = sortOutsourcing(nextList.map(normOutsourcing).filter(x => x.name));
            if (typeof Storage.setConfigDoc === 'function') await Storage.setConfigDoc(OUTSOURCING_DOC_KEY, sorted);
            else await Storage.setConfigValue(OUTSOURCING_DOC_KEY, sorted);
            _outsourcing = sorted;
        }

        const outsourcingMap = () => new Map(_outsourcing.map(x => [x.name, x]));
        const isOutsourcingPerson = p => Boolean(p && (p.empType === 'outsourcing' || outsourcingMap().has(p.name)));

        /** 등록된 사내 작업자·검사자 이름 */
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

        /** 근무중인 아웃소싱 인원 */
        function registeredOutsourcing() {
            return _outsourcing.filter(p => p.active !== false).slice().sort((a, b) => a.name.localeCompare(b.name, 'ko'));
        }

        async function render(container) {
            _container = container;
            container.innerHTML = '<div class="empty-state"><h4>불러오는 중입니다…</h4></div>';
            await Promise.all([
                Storage.refresh(DB.STORES.DAILY_MANPOWER),
                ensureStores([DB.STORES.OPERATORS, DB.STORES.INSPECTORS]),
                loadOutsourcing()
            ]);
            if (_container !== container || !container.querySelector('.empty-state')) return;
            if (!Storage.isStoreReady(DB.STORES.DAILY_MANPOWER)) {
                container.innerHTML = '<div class="empty-state"><h4>자료를 불러오지 못했습니다. 잠시 후 다시 열어 주세요.</h4></div>';
                return;
            }
            if (!_date) _date = UIUtils.today();
            _openImmediate(_date);
        }

        // 입력 중인 값이 다른 창의 저장 때문에 지워지지 않게 그대로 둔다.
        function refreshInPlace() {}

        function _openImmediate(date) {
            if (!date) return;
            _date = date;
            _calMonth = date.slice(0, 7);
            _dirty = false;
            loadRows(records().find(r => r.date === date));
            paint();
        }

        function open(date) {
            if (!date) return;
            if (_dirty && date !== _date && typeof UIUtils.confirm === 'function') {
                UIUtils.confirm('저장하지 않은 일지 변경사항이 있습니다. 저장하지 않고 다른 날짜로 이동할까요?', function () {
                    _openImmediate(date);
                });
                return;
            }
            _openImmediate(date);
        }

        function move(delta) { open(shiftDate(_date, delta)); }
        function goToday() { open(UIUtils.today()); }

        function setCalMonth(ym) {
            if (!ym) return;
            _calMonth = ym;
            paint();
        }

        function shiftCalMonth(delta) {
            const [y, m] = (_calMonth || _date.slice(0, 7)).split('-').map(Number);
            const d = new Date(y, m - 1 + delta, 1);
            const p = x => String(x).padStart(2, '0');
            setCalMonth(`${d.getFullYear()}-${p(d.getMonth() + 1)}`);
        }

        function setHistoryScope(scope) {
            _historyScope = scope === 'recent' ? 'recent' : 'month';
            paint();
        }

        function jumpTo(date) {
            open(date);
            if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
                window.scrollTo({ top: 0, behavior: 'smooth' });
            }
        }

        const attr = () => (canWrite() ? '' : 'disabled');
        const countText = key => `${_rows[key].people.length}명 · ${n1(DailyReportCalc.manHours(_rows[key]))} MH`;

        function computeLiveStats() {
            const byGroup = {};
            const nameCounts = {};
            const regularByName = {};
            DailyReportCalc.MP_GROUPS.forEach(g => {
                const r = _rows[g.key] || { people: [], note: '' };
                let reg = 0, ot = 0, off = 0, mh = 0;
                r.people.forEach(p => {
                    const pr = regHours(p), po = otHours(p), pf = offHours(p);
                    reg += pr; ot += po; off += pf;
                    mh += DailyReportCalc.personHours(p);
                    nameCounts[p.name] = (nameCounts[p.name] || 0) + 1;
                    regularByName[p.name] = (regularByName[p.name] || 0) + pr;
                });
                byGroup[g.key] = { count: r.people.length, reg, ot, off, mh };
            });

            const byArea = {};
            let totalPeople = 0, totalReg = 0, totalOt = 0, totalOff = 0, totalMh = 0;
            let osPeople = 0, osMh = 0;
            AREAS.forEach(a => {
                const s = a.keys.reduce((acc, k) => {
                    const g = byGroup[k];
                    acc.count += g.count; acc.reg += g.reg; acc.ot += g.ot; acc.off += g.off; acc.mh += g.mh;
                    return acc;
                }, { count: 0, reg: 0, ot: 0, off: 0, mh: 0 });
                byArea[a.key] = s;
                totalPeople += s.count; totalReg += s.reg; totalOt += s.ot; totalOff += s.off; totalMh += s.mh;
            });
            DailyReportCalc.MP_GROUPS.forEach(g => {
                ((_rows[g.key] && _rows[g.key].people) || []).forEach(p => {
                    if (isOutsourcingPerson(p)) {
                        osPeople += 1;
                        osMh += DailyReportCalc.personHours(p);
                    }
                });
            });
            const overNames = Object.keys(regularByName).filter(n => regularByName[n] > DailyReportCalc.REGULAR_HOURS);
            return { byGroup, byArea, nameCounts, overNames, totalPeople, totalReg, totalOt, totalOff, totalMh, osPeople, osMh };
        }

        function hoursInput(key, index, field, value, placeholder) {
            return `<input type="number" min="0" step="any" inputmode="decimal" class="form-input mp-num-input"
                value="${esc(value)}" placeholder="${placeholder}" ${attr()} oninput="DailyManpowerModule.set('${key}',${index},'${field}',this.value)">`;
        }

        function renderCalendarCard() {
            const ym = _calMonth || _date.slice(0, 7);
            const [y, m] = ym.split('-').map(Number);
            const daysInMonth = new Date(y, m, 0).getDate();
            const today = UIUtils.today();
            const p2 = x => String(x).padStart(2, '0');
            const recByDate = new Map(records().map(r => [r.date, r]));

            let doneCount = 0;
            const missedWeekdays = [];
            const tiles = [];

            for (let d = 1; d <= daysInMonth; d++) {
                const ds = `${ym}-${p2(d)}`;
                const dow = new Date(y, m - 1, d).getDay();
                const isWeekend = dow === 0 || dow === 6;
                const rec = recByDate.get(ds);
                const mp = rec ? DailyReportCalc.manpowerSummary(rec) : null;
                const peopleCount = mp ? mp.groups.reduce((s, g) => s + g.regular, 0) : 0;

                let cls = '';
                let sub = '-';
                if (rec) {
                    cls = 'done';
                    doneCount += 1;
                    sub = peopleCount + '명';
                } else if (!isWeekend && ds < today) {
                    cls = 'miss';
                    sub = '미작성';
                    missedWeekdays.push(ds);
                } else if (ds === today && !isWeekend) {
                    cls = 'miss';
                    sub = '오늘';
                    missedWeekdays.push(ds);
                } else if (isWeekend) {
                    cls = 'wknd';
                    sub = WEEK[dow];
                } else {
                    cls = 'future';
                }
                if (ds === _date) cls += ' selected';
                const numCls = dow === 0 ? 'sun' : (dow === 6 ? 'sat' : '');
                const title = `${ds}(${WEEK[dow]}) · ${rec ? `${peopleCount}명 / ${n1(mp.total)} MH` : '미작성'}`;
                tiles.push(`<button type="button" class="mp-cal-day ${cls}" title="${esc(title)}" onclick="DailyManpowerModule.open('${ds}')">
                    <span class="mp-cal-num ${numCls}">${d}<small style="font-weight:500;">(${WEEK[dow]})</small></span>
                    <span class="mp-cal-sub">${esc(sub)}</span>
                </button>`);
            }

            const missRecent = missedWeekdays.slice(-6).map(ds =>
                `<button type="button" class="mp-miss-chip" onclick="DailyManpowerModule.open('${ds}')">${esc(ds.slice(5))}(${WEEK[new Date(ds + 'T00:00:00').getDay()]})</button>`
            ).join('');

            return `<div class="card mp-cal-card">
                <div class="card-header" style="flex-wrap:wrap;gap:8px;">
                    <h4 style="margin:0;">
                        <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-blue);">calendar_month</span>
                        ${y}년 ${m}월 일지 작성 현황
                    </h4>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <span class="mp-badge mp-badge-ok">작성 ${doneCount}일</span>
                        <span class="mp-badge ${missedWeekdays.length ? 'mp-badge-warn' : 'mp-badge-ok'}">${missedWeekdays.length ? `미작성(평일) ${missedWeekdays.length}일` : '평일 누락 없음'}</span>
                        <button type="button" class="btn btn-outline btn-sm" onclick="DailyManpowerModule.shiftCalMonth(-1)">◀ 이전달</button>
                        <button type="button" class="btn btn-outline btn-sm" onclick="DailyManpowerModule.shiftCalMonth(1)">다음달 ▶</button>
                    </div>
                </div>
                <div class="card-body" style="padding:10px 14px;">
                    <div class="mp-cal-grid">${tiles.join('')}</div>
                    ${missedWeekdays.length ? `<div class="mp-miss-bar">
                        <span style="color:#b91c1c;font-weight:700;">미작성 일자 바로가기:</span>
                        ${missRecent}${missedWeekdays.length > 6 ? `<span style="color:var(--text-muted);">외 ${missedWeekdays.length - 6}일</span>` : ''}
                    </div>` : ''}
                </div>
            </div>`;
        }

        // 라인(A/B)에 속한 모든 그룹(라인 작업·운전/배합·검사자)의 인원 합
        function lineCount(byGroup, line) {
            return DailyReportCalc.MP_GROUPS.filter(g => g.line === line).reduce((n, g) => n + ((byGroup[g.key] && byGroup[g.key].count) || 0), 0);
        }

        function peopleSubText(stats) {
            const base = `도장 ${stats.byArea.paint.count} · 레이저 ${stats.byArea.laser.count} · 기타 ${stats.byArea.etc.count}`;
            return stats.osPeople > 0 ? `${base} (외주 ${stats.osPeople}명 · ${n1(stats.osMh)} MH)` : base;
        }

        function renderKpis(stats) {
            const { byGroup, byArea, totalPeople, totalReg, totalOt, totalOff, totalMh } = stats;
            return `<div class="stat-cards" style="margin-bottom:0;">
                <div class="stat-card blue">
                    <div class="stat-card-value" id="mpKpiPeople">${totalPeople}명</div>
                    <div class="stat-card-label">총 출근 인원</div>
                    <div id="mpKpiPeopleSub" style="font-size:0.74rem;color:var(--text-muted);margin-top:4px;">${peopleSubText(stats)}</div>
                </div>
                <div class="stat-card green">
                    <div class="stat-card-value" id="mpKpiTotalMh">${n1(totalMh)} MH</div>
                    <div class="stat-card-label">총 투입 공수</div>
                    <div id="mpKpiTotalSub" style="font-size:0.74rem;color:var(--text-muted);margin-top:4px;">정규 ${n1(totalReg)}h · 잔업 +${n1(totalOt)}h · 제외 -${n1(totalOff)}h</div>
                </div>
                <div class="stat-card orange">
                    <div class="stat-card-value" id="mpKpiPaintMh">${n1(byArea.paint.mh)} MH</div>
                    <div class="stat-card-label">도장 공정 공수</div>
                    <div id="mpKpiPaintSub" style="font-size:0.74rem;color:var(--text-muted);margin-top:4px;">${byArea.paint.count}명 (A ${lineCount(byGroup, 'A')} · B ${lineCount(byGroup, 'B')})</div>
                </div>
                <div class="stat-card purple">
                    <div class="stat-card-value" id="mpKpiLaserMh">${n1(byArea.laser.mh)} MH</div>
                    <div class="stat-card-label">레이저 공정 공수</div>
                    <div id="mpKpiLaserSub" style="font-size:0.74rem;color:var(--text-muted);margin-top:4px;">${byArea.laser.count}명</div>
                </div>
            </div>`;
        }

        function renderLogSheet(saved, legacy, stats) {
            const user = AuthModule.getCurrentUser() || {};
            const writer = (saved && saved.updatedByName) || user.name || user.username || '-';
            const savedAt = saved && saved.updatedAt ? String(saved.updatedAt).slice(0, 16).replace('T', ' ') : '미저장';

            const bodyRows = AREAS.map(area => {
                const areaGroups = area.keys.map(k => DailyReportCalc.MP_GROUPS.find(g => g.key === k)).filter(Boolean);
                const areaDataRowCount = areaGroups.reduce((s, g) => s + Math.max(1, _rows[g.key].people.length), 0);

                const groupHtml = areaGroups.map((g, gIdx) => {
                    const r = _rows[g.key];
                    const people = r.people;
                    const rowSpan = Math.max(1, people.length);
                    const gStat = stats.byGroup[g.key];
                    const accent = GROUP_ACCENT[g.key] || area.color;

                    const areaCell = gIdx === 0
                        ? `<td class="mp-area-cell" rowspan="${areaDataRowCount}" style="background:${area.tint};color:${area.color};border-left:4px solid ${area.color};">${esc(area.label)}</td>`
                        : '';
                    const grpCell = `<td class="mp-grp-cell" rowspan="${rowSpan}" style="border-left:3px solid ${accent};">
                        <div class="mp-grp-inner">
                            <span class="mp-grp-name">${esc(g.label)}</span>
                            ${canWrite() ? `<button type="button" class="btn btn-outline btn-sm" style="padding:2px 7px;font-size:0.74rem;" onclick="DailyManpowerModule.openPicker('${g.key}')">+ 인원 추가</button>` : ''}
                        </div>
                    </td>`;
                    const subCell = `<td class="mp-sub-cell" rowspan="${rowSpan}" id="mpSum_${g.key}">
                        <b>${n1(gStat.mh)} MH</b><span>${gStat.count}명</span>
                    </td>`;
                    const noteCell = `<td class="mp-col-note" rowspan="${rowSpan}">
                        <input type="text" class="form-input data-table-cell-input" placeholder="특이사항·지원 내용 등" value="${esc(r.note)}" ${attr()}
                            oninput="DailyManpowerModule.setNote('${g.key}',this.value)">
                    </td>`;

                    if (!people.length) {
                        return `<tr>
                            ${areaCell}${grpCell}
                            <td colspan="5" class="mp-empty-row">배치 인원이 없습니다.${canWrite() ? " (왼쪽 '+ 인원 추가'로 등록)" : ''}</td>
                            ${subCell}${noteCell}
                        </tr>`;
                    }

                    return people.map((p, i) => {
                        const mh = DailyReportCalc.personHours(p);
                        const mhCls = mh < 0 ? 'neg' : (mh > DailyReportCalc.REGULAR_HOURS ? 'over' : '');
                        const osInfo = outsourcingMap().get(p.name);
                        const osTag = isOutsourcingPerson(p)
                            ? `<span class="mp-os-tag" title="아웃소싱${osInfo && osInfo.vendor ? ' (' + esc(osInfo.vendor) + ')' : ''}">외주</span>`
                            : '';
                        const dupTag = stats.nameCounts[p.name] > 1 ? '<span class="mp-dup-tag" title="두 개 이상의 구분에 배치됨 — 정규시간 합계가 8시간 이내여야 합니다.">겸임</span>' : '';
                        const personCells = `
                            <td class="mp-col-fit"><div class="mp-person-cell">
                                <span class="mp-person-name">${esc(p.name)}</span>
                                <span style="display:inline-flex;align-items:center;gap:2px;">${osTag}${dupTag}${canWrite() ? `<button type="button" class="mp-del-btn" title="명단에서 빼기" onclick="DailyManpowerModule.removePerson('${g.key}',${i})">×</button>` : ''}</span>
                            </div></td>
                            <td class="mp-col-fit">${hoursInput(g.key, i, 'regular', p.regular, DailyReportCalc.REGULAR_HOURS)}</td>
                            <td class="mp-col-fit">${hoursInput(g.key, i, 'ot', p.ot, '0')}</td>
                            <td class="mp-col-fit">${hoursInput(g.key, i, 'off', p.off, '0')}</td>
                            <td class="mp-mh-val ${mhCls}" id="mpPersonMh_${g.key}_${i}">${n1(mh)}</td>`;
                        return i === 0
                            ? `<tr>${areaCell}${grpCell}${personCells}${subCell}${noteCell}</tr>`
                            : `<tr>${personCells}</tr>`;
                    }).join('');
                }).join('');

                if (area.key === 'etc') return groupHtml;
                const aStat = stats.byArea[area.key];
                return groupHtml + `<tr class="mp-area-sum" style="background:${area.tint};color:${area.color};">
                    <td colspan="2" style="text-align:center;border-left:4px solid ${area.color};">${esc(area.label)} 부문 소계</td>
                    <td style="text-align:right;" id="mpAreaPeople_${area.key}">${aStat.count}명</td>
                    <td style="text-align:right;" id="mpAreaReg_${area.key}">${n1(aStat.reg)}</td>
                    <td style="text-align:right;" id="mpAreaOt_${area.key}">${aStat.ot ? '+' + n1(aStat.ot) : '-'}</td>
                    <td style="text-align:right;" id="mpAreaOff_${area.key}">${aStat.off ? '-' + n1(aStat.off) : '-'}</td>
                    <td style="text-align:right;" id="mpAreaMh_${area.key}">${n1(aStat.mh)} MH</td>
                    <td></td><td></td>
                </tr>`;
            }).join('');

            return `<div class="card">
                <div class="mp-sheet-head">
                    <div>
                        <div class="mp-sheet-title">
                            <span class="material-symbols-outlined" style="color:var(--accent-blue);">edit_note</span>
                            일일 인원 · 공수 일지
                        </div>
                        <div class="mp-sheet-meta">근무일자 <strong>${esc(dateLabel(_date))}</strong> · 기준 정규시간 ${DailyReportCalc.REGULAR_HOURS}시간/일</div>
                    </div>
                    <div class="mp-meta-box">
                        <div class="mp-meta-cell"><span>작성자</span><strong>${esc(writer)}</strong></div>
                        <div class="mp-meta-cell"><span>최종 저장</span><strong>${esc(savedAt)}</strong></div>
                        <div class="mp-meta-cell"><span>총 출근</span><strong id="mpHeadPeople">${stats.totalPeople}명</strong></div>
                        <div class="mp-meta-cell"><span>총 투입 MH</span><strong id="mpHeadMh" style="color:var(--accent-blue);">${n1(stats.totalMh)}</strong></div>
                    </div>
                </div>
                ${legacy ? '<div class="mp-warn-banner">이 날짜는 예전 인원 수 방식으로 저장돼 있습니다. 명단을 입력해 저장하면 명단 방식으로 바뀝니다.</div>' : ''}
                <div id="mpRegularWarn" class="mp-warn-banner" style="display:${stats.overNames.length ? 'block' : 'none'};">
                    ${stats.overNames.length ? `${esc(stats.overNames.join(', '))}: 정규 시간 합계가 ${DailyReportCalc.REGULAR_HOURS}시간을 넘습니다. 구분별로 나눠 입력하세요.` : ''}
                </div>
                <div class="data-table-wrapper" style="padding:12px 16px;">
                    <table class="mp-log-table">
                        <thead>
                            <tr>
                                <th style="width:48px;">부문</th>
                                <th style="width:1%;">공정 · 구분</th>
                                <th style="width:116px;">성명</th>
                                <th style="width:68px;">정규(h)</th>
                                <th style="width:68px;">잔업(h)</th>
                                <th style="width:68px;">제외(h)</th>
                                <th style="width:74px;">개인 MH</th>
                                <th style="width:84px;">구분 소계</th>
                                <th>특이사항 · 비고</th>
                            </tr>
                        </thead>
                        <tbody>${bodyRows}</tbody>
                        <tfoot>
                            <tr>
                                <td colspan="2" style="text-align:center;">일지 총 합계</td>
                                <td style="text-align:right;" id="mpFootPeople">${stats.totalPeople}명</td>
                                <td style="text-align:right;" id="mpFootReg">${n1(stats.totalReg)}</td>
                                <td style="text-align:right;" id="mpFootOt">${stats.totalOt ? '+' + n1(stats.totalOt) : '-'}</td>
                                <td style="text-align:right;" id="mpFootOff">${stats.totalOff ? '-' + n1(stats.totalOff) : '-'}</td>
                                <td style="text-align:right;color:var(--accent-blue);" id="mpFootMh">${n1(stats.totalMh)} MH</td>
                                <td colspan="2" style="text-align:left;font-weight:500;font-size:0.78rem;color:var(--text-secondary);">
                                    정규(빈칸=${DailyReportCalc.REGULAR_HOURS}h) + 잔업 − 제외(조퇴·외출·지원)
                                </td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <div class="mp-sheet-foot">
                    <span style="font-size:0.78rem;color:var(--text-muted);">
                        그날 실제 출근한 인원만 등록하고, 두 공정에 걸친 인원은 정규 시간을 나눠 입력하세요. 일일 생산 보고서 공수(MH)에 바로 반영됩니다.
                    </span>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        ${canWrite() ? '<button type="button" class="btn btn-outline btn-sm" onclick="DailyManpowerModule.copyPrevious()">전일 명단 불러오기</button>' : ''}
                        ${canWrite() ? '<button type="button" class="btn btn-primary btn-sm" onclick="UIUtils.guardClick(\'daily-manpower-save\', () => DailyManpowerModule.save(), event)">일지 저장</button>' : ''}
                    </div>
                </div>
            </div>`;
        }

        function renderHistoryCard() {
            const ym = _calMonth || _date.slice(0, 7);
            const allRecs = records().slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
            const list = _historyScope === 'month'
                ? allRecs.filter(r => String(r.date || '').startsWith(ym))
                : allRecs.slice(0, 30);

            const rowsHtml = list.length ? list.map(r => {
                const mp = DailyReportCalc.manpowerSummary(r);
                const dow = r.date ? WEEK[new Date(r.date + 'T00:00:00').getDay()] : '-';
                const sumArea = keys => {
                    const gs = mp.groups.filter(g => keys.includes(g.key));
                    return { people: gs.reduce((s, g) => s + g.regular, 0), mh: gs.reduce((s, g) => s + g.mh, 0) };
                };
                const paint = sumArea(groupKeys(g => g.area === 'paint'));
                const laser = sumArea(groupKeys(g => g.area === 'laser'));
                const etc = sumArea(['etc']);
                const totalPeople = mp.groups.reduce((s, g) => s + g.regular, 0);
                const totalOt = mp.groups.reduce((s, g) => s + g.otHours, 0);
                const notes = mp.groups.filter(g => g.note).map(g => `${g.label}: ${g.note}`).join(' / ');
                const active = r.date === _date ? ' active' : '';
                return `<tr class="mp-hist-row${active}" onclick="DailyManpowerModule.jumpTo('${esc(r.date)}')">
                    <td style="white-space:nowrap;font-weight:700;">${esc(r.date)}</td>
                    <td style="white-space:nowrap;text-align:center;">${esc(dow)}</td>
                    <td style="white-space:nowrap;text-align:right;">${paint.people}명 / ${n1(paint.mh)}</td>
                    <td style="white-space:nowrap;text-align:right;">${laser.people}명 / ${n1(laser.mh)}</td>
                    <td style="white-space:nowrap;text-align:right;">${etc.people ? etc.people + '명 / ' + n1(etc.mh) : '-'}</td>
                    <td style="white-space:nowrap;text-align:right;font-weight:700;">${totalPeople}명</td>
                    <td style="white-space:nowrap;text-align:right;">${totalOt ? '+' + n1(totalOt) : '-'}</td>
                    <td style="white-space:nowrap;text-align:right;font-weight:800;color:var(--accent-blue);">${n1(mp.total)} MH</td>
                    <td style="white-space:nowrap;">${esc(r.updatedByName || '-')}</td>
                    <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(notes)}">${esc(notes || '-')}</td>
                    <td style="white-space:nowrap;text-align:center;">
                        <button type="button" class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:0.74rem;" onclick="event.stopPropagation();DailyManpowerModule.jumpTo('${esc(r.date)}')">${r.date === _date ? '작성중' : '열기'}</button>
                    </td>
                </tr>`;
            }).join('')
                : `<tr><td colspan="11" style="text-align:center;padding:28px;color:var(--text-muted);">저장된 일지 이력이 없습니다.</td></tr>`;

            return `<div class="card">
                <div class="card-header" style="flex-wrap:wrap;gap:8px;">
                    <h4 style="margin:0;">
                        <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-blue);">assignment</span>
                        일지 작성 이력 <span style="font-size:0.8rem;font-weight:500;color:var(--text-muted);">(${list.length}건)</span>
                    </h4>
                    <div style="display:flex;gap:6px;align-items:center;">
                        <button type="button" class="btn btn-sm ${_historyScope === 'month' ? 'btn-primary' : 'btn-outline'}" onclick="DailyManpowerModule.setHistoryScope('month')">${esc(ym)} 월</button>
                        <button type="button" class="btn btn-sm ${_historyScope === 'recent' ? 'btn-primary' : 'btn-outline'}" onclick="DailyManpowerModule.setHistoryScope('recent')">최근 30건</button>
                    </div>
                </div>
                <div class="card-body" style="padding:0;">
                    <div class="data-table-wrapper">
                        <table class="data-table data-table--compact">
                            <thead>
                                <tr>
                                    <th>일자</th><th>요일</th><th style="text-align:right;">도장(명/MH)</th><th style="text-align:right;">레이저(명/MH)</th>
                                    <th style="text-align:right;">기타(명/MH)</th><th style="text-align:right;">총 인원</th><th style="text-align:right;">잔업(h)</th>
                                    <th style="text-align:right;">총 공수</th><th>작성자</th><th>비고 요약</th><th style="text-align:center;">작업</th>
                                </tr>
                            </thead>
                            <tbody>${rowsHtml}</tbody>
                        </table>
                    </div>
                </div>
            </div>`;
        }

        function paint() {
            if (!_container) return;
            const saved = records().find(r => r.date === _date);
            const legacy = saved && Object.values(saved.rows || {}).some(r => !r.people && Number(r.regular));
            const stats = computeLiveStats();

            let statusBadge = '';
            if (_dirty) {
                statusBadge = '<span id="mpStatusBadge" class="mp-badge mp-badge-warn">● 수정중 (미저장)</span>';
            } else if (saved) {
                statusBadge = `<span id="mpStatusBadge" class="mp-badge mp-badge-ok">✓ 작성완료${saved.updatedByName ? ' · ' + esc(saved.updatedByName) : ''}</span>`;
            } else {
                statusBadge = '<span id="mpStatusBadge" class="mp-badge mp-badge-miss">○ 미작성</span>';
            }

            _container.innerHTML = `<style>${MP_CSS}</style>
                <div class="mp-wrap">
                    <div class="card mp-topbar">
                        <div class="mp-date-nav">
                            <button type="button" class="btn btn-outline btn-sm" onclick="DailyManpowerModule.move(-1)" title="전일">◀</button>
                            <input type="date" class="form-input" style="width:auto;" value="${esc(_date)}" onchange="DailyManpowerModule.open(this.value)">
                            <button type="button" class="btn btn-outline btn-sm" onclick="DailyManpowerModule.move(1)" title="익일">▶</button>
                            <button type="button" class="btn btn-outline btn-sm" onclick="DailyManpowerModule.goToday()">오늘</button>
                            <span class="mp-date-title">${esc(dateLabel(_date))}</span>
                            ${statusBadge}
                        </div>
                        <div class="mp-actions">
                            <button type="button" class="btn btn-outline" onclick="DailyManpowerModule.openOutsourcingModal()">아웃소싱 인원 관리</button>
                            ${canWrite() ? '<button type="button" class="btn btn-outline" onclick="DailyManpowerModule.copyPrevious()">전일 명단 불러오기</button>' : ''}
                            <button type="button" class="btn btn-secondary" onclick="Router.navigateTo('daily-report')">일일 생산 보고서</button>
                            ${canWrite() ? '<button type="button" class="btn btn-primary" onclick="UIUtils.guardClick(\'daily-manpower-save\', () => DailyManpowerModule.save(), event)">일지 저장</button>' : ''}
                        </div>
                    </div>
                    ${renderCalendarCard()}
                    ${renderKpis(stats)}
                    ${renderLogSheet(saved, legacy, stats)}
                    ${renderHistoryCard()}
                </div>`;
        }

        function markDirty() {
            if (_dirty) return;
            _dirty = true;
            const badge = document.getElementById('mpStatusBadge');
            if (badge) {
                badge.className = 'mp-badge mp-badge-warn';
                badge.textContent = '● 수정중 (미저장)';
            }
        }

        function refreshSums(key, index) {
            const stats = computeLiveStats();
            const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };

            if (key != null && index != null && _rows[key] && _rows[key].people[index]) {
                const mh = DailyReportCalc.personHours(_rows[key].people[index]);
                const pEl = document.getElementById(`mpPersonMh_${key}_${index}`);
                if (pEl) {
                    pEl.textContent = n1(mh);
                    pEl.className = 'mp-mh-val' + (mh < 0 ? ' neg' : (mh > DailyReportCalc.REGULAR_HOURS ? ' over' : ''));
                }
            }

            if (key && stats.byGroup[key]) {
                const sumEl = document.getElementById('mpSum_' + key);
                if (sumEl) {
                    sumEl.innerHTML = `<b>${n1(stats.byGroup[key].mh)} MH</b><span>${stats.byGroup[key].count}명</span>`;
                }
            }

            ['paint', 'laser'].forEach(ak => {
                const a = stats.byArea[ak];
                setText('mpAreaPeople_' + ak, a.count + '명');
                setText('mpAreaReg_' + ak, n1(a.reg));
                setText('mpAreaOt_' + ak, a.ot ? '+' + n1(a.ot) : '-');
                setText('mpAreaOff_' + ak, a.off ? '-' + n1(a.off) : '-');
                setText('mpAreaMh_' + ak, n1(a.mh) + ' MH');
            });

            setText('mpFootPeople', stats.totalPeople + '명');
            setText('mpFootReg', n1(stats.totalReg));
            setText('mpFootOt', stats.totalOt ? '+' + n1(stats.totalOt) : '-');
            setText('mpFootOff', stats.totalOff ? '-' + n1(stats.totalOff) : '-');
            setText('mpFootMh', n1(stats.totalMh) + ' MH');

            setText('mpHeadPeople', stats.totalPeople + '명');
            setText('mpHeadMh', n1(stats.totalMh));

            setText('mpKpiPeople', stats.totalPeople + '명');
            setText('mpKpiPeopleSub', peopleSubText(stats));
            setText('mpKpiTotalMh', n1(stats.totalMh) + ' MH');
            setText('mpKpiTotalSub', `정규 ${n1(stats.totalReg)}h · 잔업 +${n1(stats.totalOt)}h · 제외 -${n1(stats.totalOff)}h`);
            setText('mpKpiPaintMh', n1(stats.byArea.paint.mh) + ' MH');
            setText('mpKpiPaintSub', `${stats.byArea.paint.count}명 (A ${lineCount(stats.byGroup, 'A')} · B ${lineCount(stats.byGroup, 'B')})`);
            setText('mpKpiLaserMh', n1(stats.byArea.laser.mh) + ' MH');
            setText('mpKpiLaserSub', `${stats.byArea.laser.count}명`);

            const warn = document.getElementById('mpRegularWarn');
            if (warn) {
                if (stats.overNames.length) {
                    warn.style.display = 'block';
                    warn.textContent = `${stats.overNames.join(', ')}: 정규 시간 합계가 ${DailyReportCalc.REGULAR_HOURS}시간을 넘습니다. 구분별로 나눠 입력하세요.`;
                } else {
                    warn.style.display = 'none';
                    warn.textContent = '';
                }
            }
        }

        function set(key, index, field, value) {
            _rows[key].people[index][field] = value;
            markDirty();
            refreshSums(key, index);
        }

        function setNote(key, value) {
            _rows[key].note = value;
            markDirty();
        }

        function removePerson(key, index) {
            _rows[key].people.splice(index, 1);
            _dirty = true;
            paint();
        }

        function renderPickerCards(list, inGroup, elsewhere, isOs) {
            return list.filter(p => !inGroup.has(p.name)).map(p => {
                const sub = isOs && p.vendor ? p.vendor : '';
                const detail = [sub, elsewhere[p.name] ? '현재: ' + elsewhere[p.name] : ''].filter(Boolean).join(' · ');
                const hint = detail ? `${p.name} (${detail})` : p.name;
                return `<label title="${esc(hint)}" class="mp-pick-card${isOs ? ' os' : ''}">
                    <input type="checkbox" class="mp-pick" value="${esc(p.name)}" data-emp-type="${isOs ? 'outsourcing' : 'internal'}" style="flex-shrink:0;margin:0;">
                    <span>${esc(p.name)}</span>
                </label>`;
            }).join('');
        }

        function openPicker(key) {
            const group = DailyReportCalc.MP_GROUPS.find(g => g.key === key);
            const inGroup = new Set(_rows[key].people.map(p => p.name));
            const elsewhere = {};
            DailyReportCalc.MP_GROUPS.forEach(g => _rows[g.key].people.forEach(p => { elsewhere[p.name] = g.label; }));

            const internalCards = renderPickerCards(registered(), inGroup, elsewhere, false);
            const osList = registeredOutsourcing();
            const osCards = renderPickerCards(osList, inGroup, elsewhere, true);
            const manageBtn = canWrite()
                ? `<button type="button" class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:0.74rem;" onclick="DailyManpowerModule.openOutsourcingModal('${key}')">아웃소싱 명단 관리</button>`
                : '';

            UIUtils.showModal(group.label + ' 인원 추가', `
                <div style="max-height:52vh;overflow-y:auto;overflow-x:hidden;padding:2px;">
                    <div class="mp-pick-sec">
                        <div class="mp-pick-head"><span>사내 인원 (작업자 · 검사자)</span></div>
                        <div class="mp-pick-grid">
                            ${internalCards || '<span style="color:var(--text-muted);grid-column:1/-1;font-size:0.82rem;">추가할 등록 인원이 없습니다.</span>'}
                        </div>
                    </div>
                    <div class="mp-pick-sec" style="margin-bottom:0;">
                        <div class="mp-pick-head"><span>아웃소싱 인원 (근무중)</span>${manageBtn}</div>
                        <div class="mp-pick-grid">
                            ${osCards || `<span style="color:var(--text-muted);grid-column:1/-1;font-size:0.82rem;">${osList.length ? '추가할 아웃소싱 인원이 없습니다.' : '등록된 근무중 아웃소싱 인원이 없습니다.'}</span>`}
                        </div>
                    </div>
                </div>
                <div class="form-group" style="margin-top:12px;">
                    <label class="form-label">직접 입력 (지원·파견 등, 쉼표로 여러 명)</label>
                    <input type="text" class="form-input" id="mpCustom"></div>`,
                `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
                 <button class="btn btn-primary" onclick="DailyManpowerModule.addPicked('${key}')">추가</button>`, 'md');
        }

        function addPicked(key) {
            const osMap = outsourcingMap();
            const picked = Array.from(document.querySelectorAll('.mp-pick:checked')).map(el => ({
                name: String(el.value || '').trim(),
                empType: el.dataset.empType === 'outsourcing' ? 'outsourcing' : ''
            }));
            const custom = String((document.getElementById('mpCustom') || {}).value || '').split(',')
                .map(n => n.trim()).filter(Boolean)
                .map(name => ({ name, empType: osMap.has(name) ? 'outsourcing' : '' }));

            let added = false;
            picked.concat(custom).forEach(item => {
                if (!item.name || _rows[key].people.some(p => p.name === item.name)) return;
                const row = { name: item.name, regular: '', ot: '', off: '' };
                if (item.empType === 'outsourcing') row.empType = 'outsourcing';
                _rows[key].people.push(row);
                added = true;
            });
            UIUtils.closeModal();
            if (added) _dirty = true;
            paint();
        }

        function renderOutsourcingModalBody() {
            const activeCount = _outsourcing.filter(x => x.active !== false).length;
            const inactiveCount = _outsourcing.length - activeCount;
            const rowsHtml = _outsourcing.length ? _outsourcing.map(item => {
                const isEdit = _editingOsId === item.id;
                const badge = item.active !== false
                    ? '<span class="mp-badge mp-badge-ok" style="padding:2px 8px;font-size:0.72rem;">근무중</span>'
                    : '<span class="mp-badge" style="padding:2px 8px;font-size:0.72rem;background:#f1f5f9;color:var(--text-muted);border:1px solid var(--border-color);">종료</span>';
                if (isEdit) {
                    return `<tr>
                        <td style="white-space:nowrap;"><input type="text" class="form-input" id="mpOsEditName" value="${esc(item.name)}" style="min-width:90px;padding:4px 6px;"></td>
                        <td style="white-space:nowrap;"><input type="text" class="form-input" id="mpOsEditVendor" value="${esc(item.vendor)}" style="min-width:100px;padding:4px 6px;" placeholder="업체/소속"></td>
                        <td style="text-align:center;white-space:nowrap;">${badge}</td>
                        <td><input type="text" class="form-input" id="mpOsEditNote" value="${esc(item.note)}" style="min-width:120px;padding:4px 6px;" placeholder="비고"></td>
                        <td style="white-space:nowrap;text-align:center;">
                            <button type="button" class="btn btn-primary btn-sm" onclick="DailyManpowerModule.saveOutsourcingEdit('${esc(item.id)}')">저장</button>
                            <button type="button" class="btn btn-outline btn-sm" onclick="DailyManpowerModule.cancelOutsourcingEdit()">취소</button>
                        </td>
                    </tr>`;
                }
                return `<tr style="${item.active === false ? 'opacity:0.62;' : ''}">
                    <td style="white-space:nowrap;font-weight:700;">${esc(item.name)}</td>
                    <td style="white-space:nowrap;">${esc(item.vendor || '-')}</td>
                    <td style="text-align:center;white-space:nowrap;">${badge}</td>
                    <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(item.note)}">${esc(item.note || '-')}</td>
                    <td style="white-space:nowrap;text-align:center;">
                        ${canWrite() ? `
                            <button type="button" class="btn btn-outline btn-sm" onclick="DailyManpowerModule.editOutsourcing('${esc(item.id)}')">수정</button>
                            <button type="button" class="btn btn-outline btn-sm" onclick="DailyManpowerModule.toggleOutsourcingActive('${esc(item.id)}')">${item.active !== false ? '종료' : '재사용'}</button>
                            <button type="button" class="btn btn-danger btn-sm" onclick="DailyManpowerModule.removeOutsourcing('${esc(item.id)}')">삭제</button>
                        ` : '-'}
                    </td>
                </tr>`;
            }).join('')
                : '<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted);">등록된 아웃소싱 인원이 없습니다.</td></tr>';

            return `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
                    <span style="font-size:0.82rem;color:var(--text-secondary);">MES 로그인 계정 없이 인원·공수 일지에만 불러와 관리하는 외주/도급 작업자 명단입니다.</span>
                    <span style="font-size:0.8rem;font-weight:700;">근무중 ${activeCount}명 · 종료 ${inactiveCount}명</span>
                </div>
                ${canWrite() ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;padding:10px 12px;background:var(--bg-primary);border:1px solid var(--border-color);border-radius:8px;margin-bottom:12px;">
                    <div class="form-group" style="margin:0;flex:1 1 140px;">
                        <label class="form-label">성명 <span style="color:var(--accent-red);">*</span> (쉼표로 여러 명 가능)</label>
                        <input type="text" class="form-input" id="mpOsName" placeholder="예: 김도급, 이파견">
                    </div>
                    <div class="form-group" style="margin:0;flex:1 1 130px;">
                        <label class="form-label">업체 / 소속</label>
                        <input type="text" class="form-input" id="mpOsVendor" placeholder="예: OO도급">
                    </div>
                    <div class="form-group" style="margin:0;flex:1 1 140px;">
                        <label class="form-label">비고</label>
                        <input type="text" class="form-input" id="mpOsNote" placeholder="담당 작업 등">
                    </div>
                    <button type="button" class="btn btn-primary" onclick="DailyManpowerModule.addOutsourcing()">등록</button>
                </div>` : ''}
                <div class="data-table-wrapper" style="max-height:44vh;overflow:auto;">
                    <table class="data-table data-table--compact">
                        <thead><tr><th>성명</th><th>업체/소속</th><th style="text-align:center;">상태</th><th>비고</th><th style="text-align:center;">관리</th></tr></thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>`;
        }

        function showOutsourcingModalView() {
            const footer = _osReturnGroup
                ? `<button type="button" class="btn btn-primary" onclick="DailyManpowerModule.closeOutsourcingModal()">인원 추가 화면으로 돌아가기</button>`
                : `<button type="button" class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`;
            UIUtils.showModal('아웃소싱 인원 명단 관리', renderOutsourcingModalBody(), footer, 'lg');
        }

        function openOutsourcingModal(returnGroupKey) {
            _editingOsId = '';
            _osReturnGroup = returnGroupKey || '';
            showOutsourcingModalView();
        }

        function closeOutsourcingModal() {
            const backKey = _osReturnGroup;
            _editingOsId = '';
            _osReturnGroup = '';
            UIUtils.closeModal();
            if (backKey) openPicker(backKey);
        }

        async function addOutsourcing() {
            if (!canWrite()) { UIUtils.toast('아웃소싱 인원 등록 권한이 없습니다.', 'warning'); return; }
            const names = String((document.getElementById('mpOsName') || {}).value || '').split(',').map(s => s.trim()).filter(Boolean);
            const vendor = String((document.getElementById('mpOsVendor') || {}).value || '').trim();
            const note = String((document.getElementById('mpOsNote') || {}).value || '').trim();
            if (!names.length) { UIUtils.toast('성명을 입력해 주세요.', 'warning'); return; }

            const internalSet = new Set(registered().map(p => p.name));
            const existingSet = new Set(_outsourcing.map(x => x.name));
            const added = [];
            const skipped = [];
            names.forEach(name => {
                if (internalSet.has(name) || existingSet.has(name)) { skipped.push(name); return; }
                existingSet.add(name);
                added.push(normOutsourcing({ name, vendor, note, active: true, updatedAt: new Date().toISOString() }));
            });
            if (!added.length) {
                UIUtils.toast((skipped.join(', ') || '입력한 이름') + ': 사내 작업자 또는 아웃소싱 명단에 이미 등록되어 있습니다.', 'warning');
                return;
            }
            try {
                await saveOutsourcingList(_outsourcing.concat(added));
            } catch (e) {
                UIUtils.toast('아웃소싱 명단을 저장하지 못했습니다.', 'error');
                return;
            }
            UIUtils.toast(`${added.map(x => x.name).join(', ')} 등록했습니다.` + (skipped.length ? ` (중복 제외: ${skipped.join(', ')})` : ''), 'success');
            showOutsourcingModalView();
        }

        function editOutsourcing(id) {
            _editingOsId = id || '';
            showOutsourcingModalView();
        }

        function cancelOutsourcingEdit() {
            _editingOsId = '';
            showOutsourcingModalView();
        }

        async function saveOutsourcingEdit(id) {
            if (!canWrite()) { UIUtils.toast('수정 권한이 없습니다.', 'warning'); return; }
            const name = String((document.getElementById('mpOsEditName') || {}).value || '').trim();
            const vendor = String((document.getElementById('mpOsEditVendor') || {}).value || '').trim();
            const note = String((document.getElementById('mpOsEditNote') || {}).value || '').trim();
            if (!name) { UIUtils.toast('성명을 입력해 주세요.', 'warning'); return; }
            const internalSet = new Set(registered().map(p => p.name));
            const dup = _outsourcing.some(x => x.id !== id && x.name === name) || internalSet.has(name);
            if (dup) { UIUtils.toast('같은 이름이 이미 등록되어 있습니다.', 'warning'); return; }

            const next = _outsourcing.map(x => x.id === id ? Object.assign({}, x, { name, vendor, note, updatedAt: new Date().toISOString() }) : x);
            try {
                await saveOutsourcingList(next);
            } catch (e) {
                UIUtils.toast('수정하지 못했습니다.', 'error');
                return;
            }
            _editingOsId = '';
            UIUtils.toast('수정했습니다.', 'success');
            showOutsourcingModalView();
            paint();
        }

        async function toggleOutsourcingActive(id) {
            if (!canWrite()) { UIUtils.toast('수정 권한이 없습니다.', 'warning'); return; }
            const target = _outsourcing.find(x => x.id === id);
            if (!target) return;
            const next = _outsourcing.map(x => x.id === id ? Object.assign({}, x, { active: x.active === false, updatedAt: new Date().toISOString() }) : x);
            try {
                await saveOutsourcingList(next);
            } catch (e) {
                UIUtils.toast('상태를 변경하지 못했습니다.', 'error');
                return;
            }
            UIUtils.toast(target.active === false ? `${target.name}: 근무중으로 변경했습니다.` : `${target.name}: 종료 처리했습니다.`, 'success');
            showOutsourcingModalView();
        }

        function removeOutsourcing(id) {
            if (!canWrite()) { UIUtils.toast('삭제 권한이 없습니다.', 'warning'); return; }
            const target = _outsourcing.find(x => x.id === id);
            if (!target) return;
            UIUtils.confirm(`'${target.name}'을(를) 아웃소싱 명단에서 삭제할까요? (기존 일지 기록은 유지됩니다)`, async function () {
                try {
                    await saveOutsourcingList(_outsourcing.filter(x => x.id !== id));
                } catch (e) {
                    UIUtils.toast('삭제하지 못했습니다.', 'error');
                    return;
                }
                UIUtils.toast('삭제했습니다.', 'success');
                showOutsourcingModalView();
            });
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
            _dirty = true;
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
            _dirty = false;
            UIUtils.toast('저장했습니다.', 'success');
            paint();
        }

        return {
            render, refreshInPlace, open, move, goToday, setCalMonth, shiftCalMonth,
            setHistoryScope, jumpTo, set, setNote, removePerson, openPicker, addPicked, copyPrevious, save,
            openOutsourcingModal, closeOutsourcingModal, addOutsourcing, editOutsourcing, cancelOutsourcingEdit,
            saveOutsourcingEdit, toggleOutsourcingActive, removeOutsourcing
        };
    })();

    window.DailyReportModule = DailyReportModule;
    window.DailyManpowerModule = DailyManpowerModule;
})();
