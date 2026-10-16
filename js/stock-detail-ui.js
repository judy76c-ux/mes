/**
 * 재고 상세 모달 — 입출고 이력 섹션 공용 UI (사출 창고 패턴)
 */
var StockDetailUI = (function() {

    function _stockColor(val) {
        if (val == null) return 'var(--text-muted)';
        return val < 0 ? 'var(--accent-red)' : (val === 0 ? 'var(--text-muted)' : 'var(--accent-blue)');
    }

    // 이력의 기존/현재 수량은 0도 의미 있는 값이다. (UIUtils.formatNumber는 0을 '-'로 바꿈)
    function _formatStockQty(n) {
        if (n == null || n === '') return '-';
        const num = Number(n);
        if (isNaN(num)) return String(n);
        return num.toLocaleString('ko-KR');
    }

    function _formatDeductionSummary(deductions) {
        if (!deductions || !deductions.length) return '';
        return deductions.map(function(d) {
            if (d.lotNo === InvCalc.UNMATCHED) return '자동 리셋 ' + UIUtils.formatNumber(d.qty);
            return d.lotNo + ' −' + UIUtils.formatNumber(d.qty);
        }).join(', ');
    }

    function _escAttr(s) {
        return String(s || '').replace(/"/g, '&quot;');
    }

    function _escHtml(s) {
        return String(s ?? '').replace(/[&<>"']/g, function(ch) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
        });
    }

    // LOT 칩 색상 — 도장 LOT은 녹색계열, 사출 LOT은 그 외 색상계열.
    // 같은 LOT 번호는 어느 행에서든 같은 색이 나오도록 번호로 색을 고른다.
    const _LOT_CHIP_PALETTES = {
        paint: [
            { bg: 'rgba(22,163,74,.12)',  bd: 'rgba(22,163,74,.40)',  fg: '#15803d' },
            { bg: 'rgba(13,148,136,.12)', bd: 'rgba(13,148,136,.40)', fg: '#0f766e' },
            { bg: 'rgba(101,163,13,.14)', bd: 'rgba(101,163,13,.40)', fg: '#4d7c0f' },
            { bg: 'rgba(5,150,105,.12)',  bd: 'rgba(5,150,105,.40)',  fg: '#047857' }
        ],
        inj: [
            { bg: 'rgba(37,99,235,.10)',  bd: 'rgba(37,99,235,.38)',  fg: '#1d4ed8' },
            { bg: 'rgba(180,83,9,.12)',   bd: 'rgba(180,83,9,.38)',   fg: '#b45309' },
            { bg: 'rgba(124,58,237,.10)', bd: 'rgba(124,58,237,.38)', fg: '#6d28d9' },
            { bg: 'rgba(190,24,93,.10)',  bd: 'rgba(190,24,93,.38)',  fg: '#be185d' },
            { bg: 'rgba(2,132,199,.10)',  bd: 'rgba(2,132,199,.38)',  fg: '#0369a1' }
        ]
    };
    const _LOT_CHIP_MUTED = { bg: 'rgba(148,163,184,.14)', bd: 'rgba(148,163,184,.40)', fg: 'var(--text-muted)' };

    function _lotChipColor(lotText, family) {
        const s = String(lotText || '');
        if (!s || !/\d/.test(s)) return _LOT_CHIP_MUTED;
        const palette = _LOT_CHIP_PALETTES[family] || _LOT_CHIP_PALETTES.inj;
        let hash = 0;
        for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) % 99991;
        return palette[hash % palette.length];
    }

    /** LOT 셀 — 한 칸에 LOT이 여러 개면 각각 다른 음영 칩으로 분리해 보여준다 */
    function _renderLotChips(value, family) {
        const raw = String(value == null ? '' : value).trim();
        if (!raw || raw === '-') return '<span style="color:var(--text-muted);">-</span>';
        const parts = raw.split(/[,\s]+/).map(function(v) { return v.trim(); }).filter(Boolean);
        if (!parts.length) return '<span style="color:var(--text-muted);">-</span>';
        const title = parts.length > 1 ? ` title="${_escAttr('LOT ' + parts.length + '건: ' + parts.join(', '))}"` : '';
        const chips = parts.map(function(lot) {
            const c = _lotChipColor(lot, family);
            return `<span style="display:inline-block;padding:1px 6px;border-radius:4px;font-family:monospace;
                        font-size:0.76rem;font-weight:700;white-space:nowrap;
                        background:${c.bg};border:1px solid ${c.bd};color:${c.fg};">${_escHtml(lot)}</span>`;
        }).join('');
        return `<span style="display:inline-flex;align-items:center;gap:4px;flex-wrap:nowrap;"${title}>${chips}</span>`;
    }

    /** 일시 표시 — date에 시각이 없으면 등록시각(createdAt, 로컬)을 덧붙인다 */
    function _stampWithTime(item) {
        const date = String((item && item.date) || '-');
        if (/\d{1,2}:\d{2}/.test(date)) return date.replace('T', ' ').slice(0, 16);
        const src = item && (item.displayAt || item.createdAt);
        const ts = src ? new Date(src) : null;
        if (!ts || isNaN(ts.getTime())) return date;
        const hh = String(ts.getHours()).padStart(2, '0');
        const mm = String(ts.getMinutes()).padStart(2, '0');
        return date + ' ' + hh + ':' + mm;
    }

    /** 경로 배지 — link={onclick,title} 있으면 클릭 이동 */
    function _renderRouteBadge(route, link) {
        const badgeStyle = `font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:4px;
                        border:1px solid ${route.color}44;background:${route.color}12;color:${route.color};`;
        const label = _escHtml(route.label || '-');
        if (!link || !link.onclick) {
            return `<span style="${badgeStyle}">${label}</span>`;
        }
        const title = _escAttr(link.title || (route.label + '로 이동'));
        return `<a href="javascript:void(0)" title="${title}"
                    onclick="event.preventDefault();event.stopPropagation();${link.onclick}"
                    style="${badgeStyle}display:inline-flex;align-items:center;gap:2px;text-decoration:none;cursor:pointer;">
                    ${label}
                    <span class="material-symbols-outlined" style="font-size:12px;">open_in_new</span>
                </a>`;
    }

    function renderInvStepRow(step, isCurrent, opts) {
        opts = opts || {};
        const d = step.rec;
        const isOut = d.type === '출고';
        const route = (opts.routeFn || function() { return { label: '-', color: '#6b7280', detail: '' }; })(d);
        const routeLink = typeof opts.routeLinkFn === 'function' ? opts.routeLinkFn(d, route) : null;
        const splitLots = !!opts.splitLots;
        const qty = InvCalc.qtyOf(d);
        const who = opts.whoFn ? opts.whoFn(d) : (d.receivedBy || d.outgoingBy || d.issuedBy || '-');
        const dateStamp = InvCalc.recordStamp(d) || InvCalc.normDate(d.date).stamp || (d.date || '-');
        const stockBefore = step.stockBefore;
        const stockAfter = step.stockAfter;
        const unmatchedAfter = step.unmatchedAfter;
        const dedTitle = step.deductions ? _formatDeductionSummary(step.deductions) : (d.deductionSummary || '');
        const beforeColor = _stockColor(stockBefore);
        const afterColor = _stockColor(stockAfter);
        const detail = _escAttr(route.detail);

        let lotCell;
        if (splitLots) {
            const paintLot = opts.paintLotFn
                ? opts.paintLotFn(d)
                : (d.paintLot || '-');
            const injLot = opts.injLotFn
                ? opts.injLotFn(d)
                : (d.injLot || d.lotNo || '무표기');
            lotCell = `<td style="white-space:nowrap;">${_renderLotChips(paintLot, 'paint')}</td>
                       <td style="white-space:nowrap;">${_renderLotChips(injLot, 'inj')}</td>`;
        } else {
            const lotText = opts.lotFn
                ? opts.lotFn(d)
                : ((Array.isArray(d.lots) && d.lots.length)
                    ? d.lots.map(function(l) { return l.lotNo; }).filter(Boolean).join(', ')
                    : (d.lotNo || '무표기'));
            lotCell = `<td style="white-space:nowrap;">${_renderLotChips(lotText, 'inj')}</td>`;
        }

        return `
            <tr${isCurrent ? ' style="background:rgba(37,99,235,.05);"' : ''}>
                <td style="white-space:nowrap;font-size:0.8rem;">${dateStamp}</td>
                <td style="white-space:nowrap;">
                    <span style="font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:999px;
                        background:${isOut ? 'rgba(220,38,38,.10)' : 'rgba(22,163,74,.10)'};
                        color:${isOut ? '#dc2626' : '#16a34a'};">${isOut ? '출고' : '입고'}</span>
                </td>
                <td style="white-space:nowrap;">
                    ${_renderRouteBadge(route, routeLink)}
                    <div style="font-size:0.68rem;color:var(--text-muted);margin-top:2px;max-width:160px;
                        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${detail}">${route.detail || ''}</div>
                </td>
                ${lotCell}
                <td style="text-align:right;font-weight:600;color:${isOut ? 'var(--accent-red)' : 'var(--accent-green)'};">
                    ${isOut ? '−' : '+'}${UIUtils.formatNumber(qty)}
                </td>
                <td style="text-align:right;font-weight:700;color:${beforeColor};white-space:nowrap;">
                    ${_formatStockQty(stockBefore)}
                </td>
                <td style="text-align:right;white-space:nowrap;"${dedTitle ? ` title="${_escAttr(dedTitle)}"` : ''}>
                    <div style="font-weight:700;color:${afterColor};">${_formatStockQty(stockAfter)}${isCurrent ? ' <span style="font-size:0.65rem;color:var(--text-muted);font-weight:600;">현재</span>' : ''}</div>
                    ${unmatchedAfter > 0 ? `<div style="font-size:0.68rem;color:var(--accent-red);font-weight:700;">미차감 ${UIUtils.formatNumber(unmatchedAfter)}</div>` : ''}
                </td>
                <td style="font-size:0.78rem;color:var(--text-muted);">${who || '-'}</td>
                ${opts.showActions ? `<td style="white-space:nowrap;text-align:center;">${(typeof opts.actionHtmlFn === 'function' ? opts.actionHtmlFn(d, step) : '') || ''}</td>` : ''}
            </tr>`;
    }

    function renderSimpleStepRow(step, isCurrent, opts) {
        opts = opts || {};
        const item = step.item;
        const isOut = !!item.isOut;
        const archiveOnly = !!(step.archiveOnly || item.beforeReset || item.archiveOnly);
        const routeLabel = archiveOnly && item.routeLabel !== '이력 리셋'
            ? ((item.routeLabel || '-') + ' · 리셋 이전')
            : (item.routeLabel || '-');
        const route = { label: routeLabel, color: archiveOnly ? '#94a3b8' : (item.routeColor || '#6b7280'), detail: item.routeDetail || '' };
        const routeLink = (!archiveOnly && typeof opts.routeLinkFn === 'function')
            ? opts.routeLinkFn(item, route)
            : null;
        const qty = Number(item.qty) || 0;
        // 미차감 반영/리셋처럼 입출고 델타가 없는 "보정" 기록은 입고 +0으로 보이면 오해를 사므로
        // 구분/수량 열을 따로 표시한다(처리한 미차감 수량은 아래 줄에 빨간 글씨로).
        const adjustOnly = !!item.isAdjustOnly;
        const unmatchedHandled = Math.max(0, Number(item.unmatchedHandled) || 0);
        const who = _escHtml(item.author || item.who || '-');
        const noteTitle = item.note ? _escAttr(item.note) : '';
        const dateStamp = _escHtml(_stampWithTime(item));
        const beforeColor = _stockColor(step.stockBefore);
        const afterColor = _stockColor(step.stockAfter);
        const detail = _escAttr(route.detail || item.note || '');
        const splitLots = !!opts.splitLots;
        const paintLot = item.paintLot || '-';
        const injLot = item.injLot || item.lot || '-';
        const lotCell = splitLots
            ? `<td style="white-space:nowrap;">${_renderLotChips(paintLot, 'paint')}</td>
               <td style="white-space:nowrap;">${_renderLotChips(injLot, 'inj')}</td>`
            : `<td style="white-space:nowrap;">${_renderLotChips(item.lot || '-', 'inj')}</td>`;
        // 행 음영은 "도장 LOT" 기준 — 같은 도장 LOT 이력은 같은 좌측 컬러 바 + 옅은 배경으로 묶어 보인다.
        const paintKeyLot = splitLots ? paintLot : (item.paintLot || item.lot || '-');
        const paintShade = (!archiveOnly && /\d/.test(String(paintKeyLot || '')))
            ? _lotChipColor(paintKeyLot, 'paint') : null;
        // 수기조정으로 재고가 줄어든 이력(sourceType=manual_override 출고)은 이력표에 조용히
        // 묻히지 않도록 깜빡이는 배경으로 강조한다 (css/style.css의 manual-adjust-loss-row).
        const isManualLossRow = !archiveOnly && isOut && String(item.sourceType || '') === 'manual_override';
        let rowStyle;
        let rowClass = '';
        let firstCellExtra = '';
        if (isManualLossRow) {
            rowClass = ' class="manual-adjust-loss-row"';
        } else if (archiveOnly) {
            rowStyle = ' style="opacity:0.72;background:rgba(148,163,184,0.08);"';
        } else if (paintShade) {
            const bg = isCurrent ? 'rgba(37,99,235,.05)' : paintShade.bg;
            rowStyle = ` style="background:${bg};"`;
            firstCellExtra = `border-left:4px solid ${paintShade.fg};`;
        } else {
            rowStyle = isCurrent ? ' style="background:rgba(37,99,235,.05);"' : '';
        }
        const paintLotData = encodeURIComponent(String(paintKeyLot || '-'));

        return `
            <tr data-paint-lots="${paintLotData}"${rowStyle || ''}${rowClass}>
                <td style="white-space:nowrap;font-size:0.8rem;${firstCellExtra}">${dateStamp}</td>
                <td style="white-space:nowrap;">
                    ${adjustOnly
                        ? `<span style="font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:999px;
                            background:rgba(180,83,9,.10);color:#b45309;">보정</span>`
                        : `<span style="font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:999px;
                            background:${isOut ? 'rgba(220,38,38,.10)' : 'rgba(22,163,74,.10)'};
                            color:${isOut ? '#dc2626' : '#16a34a'};">${isOut ? '출고' : '입고'}</span>`}
                </td>
                <td style="white-space:nowrap;">
                    ${_renderRouteBadge(route, routeLink)}
                    <div style="font-size:0.68rem;color:var(--text-muted);margin-top:2px;max-width:140px;
                        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${detail}">${_escHtml(route.detail || '')}</div>
                </td>
                ${lotCell}
                ${adjustOnly
                    ? `<td style="text-align:right;white-space:nowrap;">
                        ${qty > 0 && !isOut
                            ? `<div style="font-weight:600;color:var(--accent-green);">+${_formatStockQty(qty)}</div>`
                            : `<div style="font-weight:600;color:var(--text-muted);">±0</div>`}
                        ${unmatchedHandled > 0 ? `<div style="font-size:0.68rem;color:var(--accent-red);font-weight:700;">미차감 −${_formatStockQty(unmatchedHandled)}</div>` : ''}
                       </td>`
                    : `<td style="text-align:right;font-weight:600;color:${isOut ? 'var(--accent-red)' : 'var(--accent-green)'};white-space:nowrap;">
                        ${isOut ? '−' : '+'}${_formatStockQty(qty)}
                       </td>`}
                <td style="text-align:right;font-weight:700;color:${beforeColor};white-space:nowrap;">
                    ${archiveOnly ? '—' : _formatStockQty(step.stockBefore)}
                </td>
                <td style="text-align:right;white-space:nowrap;">
                    <div style="font-weight:700;color:${afterColor};">${archiveOnly ? '—' : (_formatStockQty(step.stockAfter) + (isCurrent ? ' <span style="font-size:0.65rem;color:var(--text-muted);font-weight:600;">현재</span>' : ''))}</div>
                </td>
                <td style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;"${noteTitle ? ` title="${noteTitle}"` : ''}>${who}</td>
                ${opts.showActions ? `<td style="white-space:nowrap;text-align:center;">${(item.isHistoryReset || item.routeLabel === '이력 리셋') ? '' : ((typeof opts.actionHtmlFn === 'function' ? opts.actionHtmlFn(item) : '') || '')}</td>` : ''}
            </tr>`;
    }

    function simpleReplaySteps(items, getSignedQty, opts) {
        opts = opts || {};
        const perLotKey = typeof opts.perLotKey === 'function' ? opts.perLotKey : null;
        // 0-절단은 LOT 단위 재생(perLotKey)에서만 적용한다 — 개별 LOT은 물리적으로 음수 잔량이
        // 있을 수 없기 때문. 품목 전체(__ALL__) 집계 재생에서 절단하면, 출고 기록이 날짜상
        // 대응 입고보다 먼저 저장된 경우(입력 순서 문제) 절단된 값이 이후 입고로 되메워지지 않고
        // 사라져 재생된 "현재 수량"이 실제 재고(입고합계-출고합계)와 어긋나 보이는 오탐이 있었다.
        // 집계 재생은 절단 없이 마이너스를 그대로 들고 가게 하면 최종값이 항상 실제 재고와
        // 일치한다(날짜 순서와 무관하게 총합은 보존되므로).
        const floorZero = !!opts.floorZero && !!perLotKey;
        const getAbsoluteAfter = typeof opts.getAbsoluteAfter === 'function' ? opts.getAbsoluteAfter : null;
        // date는 'YYYY-MM-DD'(시각 없음)와 'YYYY-MM-DDTHH:MM:SS...'(전체 타임스탬프)가 섞여 있다.
        // 문자열 그대로 비교하면 같은 날 안에서 시각 없는 값이 항상 "더 이르다"로 취급돼(짧은 문자열이
        // 접두어로 작다), 시각 없이 저장된 이후 이벤트가 그날의 정밀 타임스탬프 이벤트보다 앞으로
        // 잘못 재생되는 문제가 있었다. 날짜(앞 10자리)가 같으면 실제 저장 순서(_seq/createdAt/date)로
        // 다시 가려서, 같은 날 안에서는 진짜 발생 순서를 따르게 한다.
        const sorted = (items || []).slice().sort(function(a, b) {
            // 호출한 쪽이 재생 순번(_ord)을 정해 준 경우(원장 재생 순서)는 그 순서를 따른다.
            if (a && b && a._ord != null && b._ord != null && a._ord !== b._ord) return a._ord - b._ord;
            const aDay = String(a.date || '').slice(0, 10);
            const bDay = String(b.date || '').slice(0, 10);
            if (aDay !== bDay) return aDay.localeCompare(bDay);
            const aSeq = String(a._seq || a.createdAt || a.date || '');
            const bSeq = String(b._seq || b.createdAt || b.date || '');
            return aSeq.localeCompare(bSeq);
        });
        const runningByKey = {};
        var runningAll = 0;

        return sorted.map(function(item) {
            // 이력 리셋 이전 기록: 화면에는 남기되 재고 재생(기존/현재 수량)에는 반영하지 않는다.
            if (item && (item.beforeReset || item.archiveOnly)) {
                return { item: item, stockBefore: null, stockAfter: null, archiveOnly: true };
            }

            // 호출한 쪽이 원장 재생 결과(합계 전/후)를 이미 계산해 넘긴 행은 그대로 쓴다.
            if (item && item.pcDetail) {
                return { item: item, stockBefore: null, stockAfter: null, detailOnly: true };
            }
            if (item && item.pcBefore != null && item.pcAfter != null) {
                return { item: item, stockBefore: Number(item.pcBefore), stockAfter: Number(item.pcAfter) };
            }

            const key = perLotKey ? (perLotKey(item) || '__ALL__') : '__ALL__';
            var running = perLotKey ? (runningByKey[key] || 0) : runningAll;
            var before = floorZero ? Math.max(0, running) : running;

            var absRaw = getAbsoluteAfter ? getAbsoluteAfter(item) : item.absoluteAfter;
            if (absRaw != null && absRaw !== '' && Number.isFinite(Number(absRaw))) {
                var absAfter = Number(absRaw);
                if (floorZero) absAfter = Math.max(0, absAfter);
                if (perLotKey) runningByKey[key] = absAfter;
                else runningAll = absAfter;
                return { item: item, stockBefore: before, stockAfter: absAfter };
            }

            var delta = getSignedQty(item);
            // 입고(양수)는 항상 전량 가산. 출고로 잔량이 0 밑으로 내려갈 때만 0으로 절단(음수 채무 미이월).
            var after = before + delta;
            if (floorZero && delta < 0 && after < 0) after = 0;
            if (perLotKey) runningByKey[key] = after;
            else runningAll = after;
            return { item: item, stockBefore: before, stockAfter: after };
        });
    }

    function buildHistorySection(rowsHtml, totalCount, opts) {
        opts = opts || {};
        const splitLots = !!opts.splitLots;
        const showActions = !!opts.showActions;
        const actionHeader = _escHtml(opts.actionHeader || '수정');
        const colSpan = (splitLots ? 9 : 8) + (showActions ? 1 : 0);
        const lotHeaders = splitLots
            ? '<th>도장 LOT</th><th>사출 LOT</th>'
            : '<th>LOT번호</th>';
        // 내용 길이에 맞춰 열이 줄어들도록 auto + nowrap. 빈 공간은 남기지 않는다.
        const empty = `<tr><td colspan="${colSpan}" style="text-align:center;padding:20px;color:var(--text-muted);">입출고 이력이 없습니다.</td></tr>`;
        return `
            <div style="margin-top:18px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="font-size:17px;color:var(--text-muted);">history</span>
                <strong style="font-size:0.86rem;">입출고 이력</strong>
                <span style="font-size:0.75rem;color:var(--text-muted);">전체 ${totalCount}건 · 최신순 (위가 최근)</span>
                <span style="font-size:0.72rem;color:var(--text-muted);margin-left:auto;">아래에서 위로 읽으면 재고 변화 흐름</span>
            </div>
            <div style="overflow:auto;margin-top:6px;max-height:380px;">
                <table class="data-table" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;">
                    <thead>
                        <tr>
                            <th style="white-space:nowrap;">일시</th>
                            <th style="white-space:nowrap;">구분</th>
                            <th style="white-space:nowrap;">경로</th>
                            ${lotHeaders}
                            <th style="text-align:right;white-space:nowrap;">입출고 수량</th>
                            <th style="text-align:right;white-space:nowrap;">기존 수량</th>
                            <th style="text-align:right;white-space:nowrap;">현재 수량</th>
                            <th style="white-space:nowrap;">작성자</th>
                            ${showActions ? `<th style="white-space:nowrap;text-align:center;">${actionHeader}</th>` : ''}
                        </tr>
                    </thead>
                    <tbody>
                        ${rowsHtml || empty}
                    </tbody>
                </table>
            </div>`;
    }

    function buildInvHistorySection(records, opts) {
        const steps = InvCalc.replaySteps(records || []).slice().reverse();
        const rows = steps.map(function(step, idx) {
            return renderInvStepRow(step, idx === 0, opts);
        }).join('');
        return buildHistorySection(rows, (records || []).length, opts);
    }

    function buildSimpleHistorySection(items, opts) {
        opts = opts || {};
        const getSigned = opts.getSignedQty || function(item) {
            return item.isOut ? -(Number(item.qty) || 0) : (Number(item.qty) || 0);
        };
        const perLotKeyFn = typeof opts.perLotKey === 'function' ? opts.perLotKey : null;
        const steps = simpleReplaySteps(items, getSigned, {
            floorZero: opts.floorZero !== false,
            perLotKey: opts.perLotKey,
            getAbsoluteAfter: opts.getAbsoluteAfter
        }).slice().reverse();
        // LOT별로 나눠 재생할 때(perLotKey)는 "현재" 표시도 LOT별로 가장 최근 한 건씩 붙여야 한다.
        // 전체 목록에서 맨 위 한 줄에만 붙이면, 동시각(예: 이력 리셋)에 LOT가 여러 개 있을 때
        // 그중 하나의 값만 우연히 "현재"로 보여서 품목 합계(헤더)와 달라 보이는 문제가 있었다.
        let currentMarked = false;
        const currentMarkedKeys = perLotKeyFn ? new Set() : null;
        const rows = steps.map(function(step) {
            const isArchive = !!(step.archiveOnly || step.detailOnly || (step.item && (step.item.beforeReset || step.item.archiveOnly)));
            let isCurrent = false;
            if (!isArchive) {
                if (currentMarkedKeys) {
                    const key = perLotKeyFn(step.item) || '__ALL__';
                    isCurrent = !currentMarkedKeys.has(key);
                    if (isCurrent) currentMarkedKeys.add(key);
                } else {
                    isCurrent = !currentMarked;
                    if (isCurrent) currentMarked = true;
                }
            }
            return renderSimpleStepRow(step, isCurrent, opts);
        }).join('');
        return buildHistorySection(rows, (items || []).length, opts);
    }

    // (하위 호환: buildSimpleHistorySection이 opts.showActions/actionHtmlFn을 그대로 전달)

    function lotBalancesFromRecords(records, opts) {
        opts = opts || {};
        const balance = InvCalc.lotBalances(records || []);
        const positiveOnly = opts.positiveOnly !== false;
        const lots = balance.lots
            .filter(function(l) {
                if (l.lotNo === InvCalc.UNMATCHED) return !positiveOnly;
                return positiveOnly ? l.qty > 0 : l.qty !== 0;
            })
            .sort(function(a, b) {
                return (b.date || '').localeCompare(a.date || '') || String(a.lotNo).localeCompare(String(b.lotNo));
            });
        return { balance: balance, lots: lots };
    }

    function buildLotTableSection(opts) {
        opts = opts || {};
        const title = opts.title || '현재 보관 LOT';
        const headers = opts.headers || ['입고일', 'LOT번호', '생산처', '현재 수량'];
        const colSpan = opts.colSpan || headers.length;
        const emptyText = opts.emptyText || '현재 보관중인 LOT가 없습니다.';
        const headHtml = headers.map(function(h) {
            const right = /수량/.test(h) ? ' style="text-align:right;"' : '';
            return '<th' + right + '>' + h + '</th>';
        }).join('');
        const hasRows = !!(opts.rowsHtml && String(opts.rowsHtml).trim());
        const body = hasRows
            ? opts.rowsHtml
            : ('<tr><td colspan="' + colSpan + '" style="text-align:center;padding:20px;color:var(--text-muted);">' + emptyText + '</td></tr>');
        const totalQty = opts.totalQty;
        const showTotal = totalQty != null && isFinite(Number(totalQty));
        const totalLabel = opts.totalLabel || '보관 합계';
        const fmt = (typeof UIUtils !== 'undefined' && UIUtils.formatNumber)
            ? UIUtils.formatNumber
            : function(n) { return String(n); };
        const totalColor = opts.totalColor || 'var(--accent-blue)';
        const titleTotalHtml = showTotal
            ? `<span style="margin-left:auto;display:inline-flex;align-items:center;gap:6px;padding:5px 12px;
                            border-radius:6px;background:rgba(100,116,139,.12);border:1px solid rgba(100,116,139,.28);
                            font-size:0.82rem;color:var(--text-secondary);white-space:nowrap;">
                    <span style="font-weight:600;color:var(--text-muted);">${totalLabel}</span>
                    <strong style="color:${totalColor};font-size:0.98rem;">${fmt(Number(totalQty))}</strong>
                    <span style="color:var(--text-muted);">EA</span>
               </span>`
            : '';
        let footerHtml = '';
        if (showTotal && hasRows && opts.showFooterTotal !== false) {
            const qtyIdx = opts.qtyColIndex != null
                ? Number(opts.qtyColIndex)
                : Math.max(0, headers.findIndex(function(h) { return /수량/.test(String(h || '')); }));
            const shade = 'background:rgba(100,116,139,.10);border-top:2px solid rgba(100,116,139,.35);';
            const cells = [];
            for (let i = 0; i < colSpan; i++) {
                if (i === 0) {
                    cells.push(`<td colspan="${Math.max(1, qtyIdx)}" style="font-weight:700;white-space:nowrap;${shade}">${totalLabel}</td>`);
                    i = qtyIdx - 1;
                    continue;
                }
                if (i === qtyIdx) {
                    cells.push(`<td style="text-align:right;font-weight:800;color:${totalColor};white-space:nowrap;${shade}">${fmt(Number(totalQty))} <span style="font-size:0.75rem;font-weight:600;color:var(--text-muted);">EA</span></td>`);
                } else {
                    cells.push(`<td style="${shade}"></td>`);
                }
            }
            footerHtml = `<tfoot><tr>${cells.join('')}</tr></tfoot>`;
        }
        return `
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="font-size:17px;color:var(--text-muted);">inventory_2</span>
                <strong style="font-size:0.86rem;">${title}</strong>
                ${titleTotalHtml}
            </div>
            <div style="overflow-x:auto;margin-bottom:4px;">
                <table class="data-table" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;">
                    <thead><tr>${headHtml}</tr></thead>
                    <tbody>${body}</tbody>
                    ${footerHtml}
                </table>
            </div>`;
    }

    /** LOT 번호별 고정 음영 스타일 — 이력·LOT 표에서 같은 LOT이 같은 색으로 보이게 공용 사용 */
    function lotChipStyle(lotText, family) {
        const c = _lotChipColor(lotText, family);
        return `background:${c.bg};border:1px solid ${c.bd};color:${c.fg};`;
    }

    return {
        buildHistorySection,
        buildInvHistorySection,
        buildSimpleHistorySection,
        buildLotTableSection,
        lotBalancesFromRecords,
        renderInvStepRow,
        renderSimpleStepRow,
        renderLotChips: _renderLotChips,
        lotChipStyle,
        simpleReplaySteps
    };
})();
