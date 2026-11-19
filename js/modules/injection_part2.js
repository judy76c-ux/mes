// ===================================================================
// 사출 창고 (자재 재고관리)
// ===================================================================
var InjectionWarehouseModule = (function() {
    const STORE = DB.STORES.INJECTION_INVENTORY;
    /** 차종 필터의 특수값 — 기초정보에 없는 차종으로 쌓인 재고만 모아 본다. */
    const UNKNOWN_CAR_FILTER = '__UNKNOWN_CAR__';
    let _pendingInspDate = '';
    // 수입검사에서 연 입고 폼 — LOT·수량을 합격수량으로 고정 (입력·수정 불가)
    let _lockedInspInbound = null;

    function _isInspectionQtyLockedRecord(d) {
        if (!d || d.type !== '입고') return false;
        if (_isSiteReturnInbound(d)) return false;
        if (d.inspId || d.inspLinkedManually) return true;
        return /수입검사/.test(String(d.source || ''));
    }

    // ── 사출 창고 입고 대기품 목록에서만 숨기는 항목(관리자 전용) ─────────
    // 검사 기록(INJECTION_INSPECTIONS)이나 창고 재고(INJECTION_INVENTORY)는 전혀 건드리지 않고,
    // "입고 대기" 화면에 다시 뜨지 않도록 표시만 남긴다.
    const DISMISSED_PENDING_KEY = 'injection_inbound_pending_dismissed_v1';
    let _dismissedPending = [];
    let _dismissedPendingLoaded = false;

    // 현장 입고 필요 수량 중 창고 재고 부족분 — 사유 입력 후 에러 처리(확인) 기록
    const SITE_INBOUND_SHORTAGE_ACK_KEY = 'injection_site_inbound_shortage_ack_v1';
    let _siteInboundShortageAcks = {}; // { [car||part||color]: { ackedQty, reason, reasonCode, resolvedAt, resolvedBy, ... } }
    let _siteInboundShortageAcksLoaded = false;

    // 장기 데이터 분석용 기본 사유 (코드는 고정, 화면 라벨만 변경 가능)
    const SITE_INBOUND_SHORTAGE_REASON_OPTIONS = [
        { code: 'material_inbound_delay', label: '자재 입고 지연' },
        { code: 'stock_qty_mismatch', label: '현재 창고 재고 수량 불일치' },
        { code: 'material_shortage_blocked', label: '자재부족 입고 불가' },
        { code: 'material_defect', label: '자재 불량' }
    ];

    function _findSiteInboundShortageReason(code) {
        const key = String(code || '').trim();
        for (let i = 0; i < SITE_INBOUND_SHORTAGE_REASON_OPTIONS.length; i++) {
            if (SITE_INBOUND_SHORTAGE_REASON_OPTIONS[i].code === key) {
                return SITE_INBOUND_SHORTAGE_REASON_OPTIONS[i];
            }
        }
        return null;
    }

    function _composeSiteInboundShortageReason(categoryLabel, extraNote) {
        const cat = String(categoryLabel || '').trim();
        const extra = String(extraNote || '').trim();
        if (cat && extra) return cat + ' — ' + extra;
        return cat || extra;
    }

    function _readSiteInboundShortageReasonForm() {
        const sel = document.getElementById('injSiteInboundShortageReasonCode');
        const noteEl = document.getElementById('injSiteInboundShortageReason');
        const opt = _findSiteInboundShortageReason(sel ? sel.value : '');
        const extra = noteEl ? String(noteEl.value || '').trim() : '';
        return {
            code: opt ? opt.code : '',
            category: opt ? opt.label : '',
            extra: extra,
            reason: _composeSiteInboundShortageReason(opt ? opt.label : '', extra)
        };
    }

    function _dismissedPendingKey(inspId, lotNo) { return `${inspId}||${lotNo}`; }

    // 숨김 기록 삭제 이력 — 숨김/복원과 달리 되돌릴 수 없으므로 누가 왜 지웠는지 남긴다
    // (입고 대상 제외 여부를 바꾸는 조작이라, 흔적 없이 사라지면 이번 같은 사고를 다시 추적할 수 없다)
    const DISMISSED_REMOVED_LOG_KEY = 'injection_inbound_pending_dismissed_removed_v1';
    const DISMISSED_REMOVED_LOG_MAX = 200;
    let _dismissedRemovedLog = [];

    async function _ensureDismissedPendingLoaded(forceReload) {
        if (_dismissedPendingLoaded && !forceReload) return _dismissedPending;
        const rows = await Storage.getConfigValue(DISMISSED_PENDING_KEY);
        _dismissedPending = Array.isArray(rows) ? rows : [];
        _dismissedPendingLoaded = true;
        try {
            const logs = await Storage.getConfigValue(DISMISSED_REMOVED_LOG_KEY);
            _dismissedRemovedLog = Array.isArray(logs) ? logs : [];
        } catch (e) { _dismissedRemovedLog = []; }
        return _dismissedPending;
    }

    async function _logDismissedRemoval(entries, reason) {
        const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
            ? AuthModule.getCurrentUser() : null;
        const who = (user && (user.displayName || user.username)) || '알 수 없음';
        const now = new Date().toISOString();
        (entries || []).forEach(function(d) {
            _dismissedRemovedLog.push({
                inspId: d.inspId, lotNo: d.lotNo,
                carModel: d.carModel, partName: d.partName, color: d.color,
                dismissedAt: d.dismissedAt, dismissedBy: d.dismissedBy,
                removedAt: now, removedBy: who, reason: String(reason || '')
            });
        });
        if (_dismissedRemovedLog.length > DISMISSED_REMOVED_LOG_MAX) {
            _dismissedRemovedLog = _dismissedRemovedLog.slice(-DISMISSED_REMOVED_LOG_MAX);
        }
        try { await Storage.setConfigValue(DISMISSED_REMOVED_LOG_KEY, _dismissedRemovedLog); }
        catch (e) { console.warn('[InjectionWarehouseModule] 숨김 삭제 이력 저장 실패:', e); }
    }

    function _siteInboundShortageKey(carModel, partName, color) {
        return [_normKeyStr(carModel), _normKeyStr(partName), _normKeyStr(color)].join('||');
    }

    async function _ensureSiteInboundShortageAcksLoaded(forceReload) {
        if (_siteInboundShortageAcksLoaded && !forceReload) return _siteInboundShortageAcks;
        const raw = await Storage.getConfigValue(SITE_INBOUND_SHORTAGE_ACK_KEY);
        _siteInboundShortageAcks = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
        _siteInboundShortageAcksLoaded = true;
        return _siteInboundShortageAcks;
    }

    function _getSiteInboundAckedQty(carModel, partName, color) {
        const rec = _siteInboundShortageAcks[_siteInboundShortageKey(carModel, partName, color)];
        return Math.max(0, Number(rec && rec.ackedQty) || 0);
    }

    /**
     * IL 계열 — 사출창고 생산출고가 아니라 잔여 재공품 → 도장현장 출고로 투입한다.
     * (예: T1XX / IL / BLACK)
     */
    function _isReworkSourcedPart(partName) {
        const p = String(partName || '').trim().toUpperCase().replace(/\s+/g, ' ');
        if (!p) return false;
        if (p === 'IL') return true;
        if (/^IL[\s\-_\/]/.test(p)) return true;
        return false;
    }

    /**
     * 도장현장 반납의 목적지 판정 — 사출창고인가, 잔여 재공품인가.
     *
     * 품명이 IL이면 무조건 잔여 재공품로 보내던 로직이 사고의 원인이었다. 같은 IL이라도
     * 사출창고 생산출고로 현장에 나간 물량이 있고, 그걸 반납하면 사출창고 재고가 복구돼야
     * 하는데 잔여 재공품로 새어 나가 창고 재고가 안 늘었다(T1XX·IL·BLACK 4,500 EA).
     *
     * 그래서 판정은 자재의 **실제 입고 경로**를 아는 PaintingInputModule에 위임한다.
     * 품명 매칭은 그쪽에서도 근거가 하나도 없을 때의 마지막 폴백으로만 쓰인다.
     */
    function _resolveSiteReturnDest(r) {
        const fallback = {
            dest: (r && r.refReworkOutId) || _isReworkSourcedPart(r && r.partName)
                ? 'rework' : 'injection',
            reason: '입고 경로를 확인할 수 없어 기본값 적용',
            evidence: false
        };
        if (!r) return fallback;
        // 등록 시점에 근거를 갖고 판정해 둔 값이 있으면 그대로 신뢰한다.
        if (r.returnDest === 'rework' || r.returnDest === 'injection') {
            return {
                dest: r.returnDest,
                reason: r.returnDestReason || '반납 등록 시 판정',
                evidence: !!r.returnDestEvidence
            };
        }
        try {
            if (typeof PaintingInputModule !== 'undefined'
                && typeof PaintingInputModule.resolveReturnDestination === 'function') {
                return PaintingInputModule.resolveReturnDestination({
                    line: r.paintLine || r.line,
                    carModel: r.carModel,
                    partName: r.partName,
                    color: r.color,
                    lots: r.lots || (r.lotNo ? [{ lotNo: r.lotNo }] : []),
                    // 낡은 isReworkReturn 플래그는 일부러 넘기지 않는다. 품명만 보고 잘못
                    // 찍힌 값이 바로 이번 사고의 원인이라, 그대로 신뢰하면 재판정이 무의미해진다.
                    // 구조적 근거인 refReworkOutId(리워크 출고 참조)만 넘긴다.
                    refReworkOutId: r.refReworkOutId
                });
            }
        } catch (e) {
            console.warn('[InjectionWarehouseModule] 반납 목적지 판정 실패:', e);
        }
        return fallback;
    }

    /** 도장현장 반납이 리워크 재공으로 돌아가야 하는지 */
    function _isReworkSiteReturn(r) {
        return _resolveSiteReturnDest(r).dest === 'rework';
    }

    /** 잔여 재공품 재고(재공품 창고에 아직 남아있는 분) + 도장현장에 이미 입고 확인된 분(양쪽 라인
     *  합산, 아직 미소진)의 합. 재공품은 도장현장으로 출고되는 순간 재공 재고에서는 빠지지만
     *  실제로는 현장에 도착해 있으므로, 현장 확인분을 더하지 않으면 이미 도착한 자재를
     *  중복으로 "부족"이라 잡는다(리워크 → 도장현장 입고 경로가 반영되면 부족이 자동 해소돼야 함). */
    function _getReworkWipStock(carModel, partName, color) {
        let stock = 0;
        try {
            if (typeof ReworkWipModule !== 'undefined' && typeof ReworkWipModule.getStockQty === 'function') {
                stock += Math.max(0, Number(ReworkWipModule.getStockQty(carModel, partName, color)) || 0);
            }
        } catch (e) { /* ignore */ }
        try {
            if (typeof PaintingInputModule !== 'undefined' && typeof PaintingInputModule.getReworkSiteBalance === 'function') {
                stock += Math.max(0, Number(PaintingInputModule.getReworkSiteBalance(carModel, partName, color)) || 0);
            }
        } catch (e) { /* ignore */ }
        return stock;
    }

    /** 현장 입고 필요 표시량·부족량 (창고 재고 대비, 에러 처리분 차감)
     *  대기+진행(미실적) 계획 합계 — 현장에 아직 안 넣은 전체 필요량
     *  IL 등 리워크 투입품은 사출창고가 아니라 잔여 재공품 재고로 부족을 판정한다.
     */
    function _calcSiteInboundNeed(item, reserved) {
        const fromRework = _isReworkSourcedPart(item && item.partName);
        const injStock = Math.max(0, Number(item && item.stock) || 0);
        const reworkStock = fromRework ? _getReworkWipStock(item.carModel, item.partName, item.color) : 0;
        const stock = fromRework ? reworkStock : injStock;
        const pending = Math.max(0, Number(reserved && reserved.pending) || 0);
        const inProgress = Math.max(0, Number(reserved && reserved.inProgress) || 0);
        const rawNeed = pending + inProgress;
        const acked = _getSiteInboundAckedQty(item.carModel, item.partName, item.color);
        const need = Math.max(0, rawNeed - Math.min(acked, rawNeed));
        const shortage = Math.max(0, need - stock);
        return {
            rawNeed: rawNeed,
            pending: pending,
            inProgress: inProgress,
            need: need,
            stock: stock,
            injStock: injStock,
            reworkStock: reworkStock,
            fromRework: fromRework,
            shortage: shortage,
            acked: acked
        };
    }

    /**
     * 이 품목의 소재를 소비할 "가장 빠른 생산 계획"의 일시.
     * 부족 경고에 언제까지 소재가 있어야 하는지가 없으면 긴급도를 판단할 수 없다.
     * 진행 중 계획을 대기 계획보다 먼저 본다(이미 라인이 돌고 있는 쪽이 더 급함).
     */
    function _earliestPlanSchedule(partName, carModel, color) {
        const empty = { id: '', date: '', time: '', line: '', status: '', count: 0 };
        if (typeof ProductionPlanModule === 'undefined' ||
            typeof ProductionPlanModule._getInjReserveDetail !== 'function') return empty;
        let detail;
        try {
            detail = ProductionPlanModule._getInjReserveDetail(partName, carModel, color, { skipWarehouseConsume: true });
        } catch (e) { return empty; }

        const all = (detail.inProgressPlans || []).concat(detail.pendingPlans || []);
        if (!all.length) return empty;
        const sorted = all.slice().sort(function(a, b) {
            return String(a.date || '').localeCompare(String(b.date || ''))
                || String(a.startTime || '').localeCompare(String(b.startTime || ''));
        });
        const first = sorted[0];
        const time = [first.startTime, first.endTime].filter(Boolean).join('~');
        return {
            id: String(first.id || ''),
            date: String(first.date || ''),
            time: time,
            line: String(first.line || ''),
            status: String(first.status || ''),
            count: all.length
        };
    }

    function _collectSiteInboundShortages(stockMap) {
        const rows = [];
        Object.values(stockMap || {}).forEach(function (item) {
            if (!item || !item.partName) return;
            if (_isDisplayInvalidColor && _isDisplayInvalidColor(item.color)) return;
            const r = (typeof ProductionPlanModule !== 'undefined' && ProductionPlanModule._calcInjPlanReserved)
                ? ProductionPlanModule._calcInjPlanReserved(item.partName, null, item.carModel, item.color)
                : { pending: 0, inProgress: 0 };
            const calc = _calcSiteInboundNeed(item, r);
            if (calc.shortage <= 0) return;
            const sched = _earliestPlanSchedule(item.partName, item.carModel, item.color);
            // 가장 빠른 생산 계획이 아직 오지 않았으면(내일 이후) 에러로 올리지 않는다.
            // 생산일이 되기 전에는 입고가 들어올 시간이 있어 부족 에러 처리가 불필요하다. (생산일이 없으면 그대로 표시)
            if (sched.date && String(sched.date).slice(0, 10) > UIUtils.today()) return;
            rows.push({
                carModel: item.carModel || '',
                partName: item.partName || '',
                color: item.color || '',
                need: calc.need,
                stock: calc.stock,
                shortage: calc.shortage,
                fromRework: !!calc.fromRework,
                planDate: sched.date,
                planId: sched.id,
                planTime: sched.time,
                planLine: sched.line,
                planStatus: sched.status,
                planCount: sched.count
            });
        });
        rows.sort(function (a, b) {
            return b.shortage - a.shortage
                || String(a.carModel).localeCompare(String(b.carModel))
                || String(a.partName).localeCompare(String(b.partName));
        });
        return rows;
    }

    function _renderSiteInboundShortageList(stockMap) {
        const card = document.getElementById('injSiteInboundShortageCard');
        const body = document.getElementById('injSiteInboundShortageBody');
        const badge = document.getElementById('injSiteInboundShortageBadge');
        if (!card || !body) return;
        const rows = _collectSiteInboundShortages(stockMap);
        if (!rows.length) {
            card.style.display = 'none';
            body.innerHTML = '';
            if (badge) badge.textContent = '';
            return;
        }
        card.style.display = '';
        if (badge) badge.textContent = rows.length + '건';
        const hasRework = rows.some(function (r) { return r.fromRework; });
        const hint = document.querySelector('#injSiteInboundShortageCard .card-header > span:last-child');
        if (hint) {
            hint.textContent = hasRework
                ? 'IL 등은 잔여 재공품 재고(+도장현장 입고 확인분) 기준입니다. 부족 시 사유 입력 후 현장 사출 요청하세요.'
                : '계획 대비 현장 입고가 필요한데 창고 재고가 부족합니다. 사유 입력 후 에러 처리하세요.';
        }
        body.innerHTML = rows.map(function (row) {
            const em = encodeURIComponent(row.carModel);
            const ep = encodeURIComponent(row.partName);
            const ec = encodeURIComponent(row.color || '');
            // 생산 일시 — 소재가 언제까지 필요한지. 오늘/지연 여부에 따라 색을 달리한다.
            const planDay = String(row.planDate || '').slice(0, 10);
            const todayDay = String(UIUtils.today()).slice(0, 10);
            const overdue = planDay && planDay < todayDay;
            const isToday = planDay && planDay === todayDay;
            const schedColor = overdue ? 'var(--accent-red)' : (isToday ? '#ea580c' : 'var(--text-primary)');
            const schedHtml = planDay
                ? '<div style="font-weight:700;color:' + schedColor + ';">' + planDay +
                    (overdue ? ' <span style="font-size:0.68rem;">지연</span>' : (isToday ? ' <span style="font-size:0.68rem;">오늘</span>' : '')) + '</div>' +
                  '<div style="font-size:0.72rem;color:var(--text-muted);">' +
                    (row.planTime ? row.planTime + ' · ' : '') + (row.planLine || '-') +
                    (row.planStatus ? ' · ' + row.planStatus : '') +
                    (row.planCount > 1 ? ' 외 ' + (row.planCount - 1) + '건' : '') +
                  '</div>'
                : '<span style="color:var(--text-muted);">-</span>';
            const stockLabel = row.fromRework
                ? '<div style="font-size:0.68rem;color:#7c3aed;font-weight:700;">리워크재고</div>'
                : '';
            const partTag = row.fromRework
                ? ' <span style="font-size:0.68rem;font-weight:700;padding:1px 6px;border-radius:999px;background:rgba(124,58,237,.12);color:#7c3aed;">잔여 재공품</span>'
                : '';
            return '<tr>' +
                '<td style="white-space:nowrap;"><strong>' + (row.carModel || '-') + '</strong></td>' +
                '<td style="white-space:nowrap;">' + (row.partName || '-') + partTag + '</td>' +
                '<td style="white-space:nowrap;">' + (row.color || '-') + '</td>' +
                '<td style="white-space:nowrap;">' + schedHtml + '</td>' +
                '<td style="text-align:right;font-weight:700;color:#ea580c;">' + UIUtils.formatNumber(row.need) + '</td>' +
                '<td style="text-align:right;font-weight:700;color:' + (row.stock > 0 ? 'var(--accent-blue)' : 'var(--accent-red)') + ';">' +
                    stockLabel + UIUtils.formatNumber(row.stock) + '</td>' +
                '<td style="text-align:right;font-weight:800;color:var(--accent-red);">' + UIUtils.formatNumber(row.shortage) + '</td>' +
                '<td style="white-space:nowrap;">' +
                    '<button type="button" class="btn btn-sm" style="background:#ea580c;color:#fff;border:none;padding:4px 10px;"' +
                    ' onclick="InjectionWarehouseModule.openSiteInboundShortageResolve(\'' + em + '\',\'' + ep + '\',\'' + ec + '\',' +
                    row.need + ',' + row.stock + ',' + row.shortage + ',' + (row.fromRework ? '1' : '0') + ')">' +
                    '<span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">task_alt</span> ' +
                    (row.fromRework ? '현장 사출 요청' : '에러 처리') +
                    '</button>' +
                    (row.fromRework
                        ? ' <button type="button" class="btn btn-sm btn-outline" style="padding:4px 8px;font-size:0.76rem;margin-left:4px;border-color:#7c3aed;color:#7c3aed;"' +
                          ' title="실제로 사용한 잔여 재공품 수량만큼 부족 알림에서 제외합니다"' +
                          ' onclick="InjectionWarehouseModule.openReworkUsageConfirm(\'' + em + '\',\'' + ep + '\',\'' + ec + '\',' + row.need + ',' + row.shortage + ')">' +
                          '<span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">inventory</span> 잔여 재공품 사용 입력' +
                          '</button>'
                        : '') +
                    (row.planId
                        ? ' <button type="button" class="btn btn-sm btn-outline" style="padding:4px 8px;font-size:0.76rem;margin-left:4px;border-color:#fca5a5;color:#b91c1c;"' +
                          ' title="현장 입고 부족 생산계획 취소"' +
                          ' onclick="InjectionWarehouseModule.cancelSiteInboundShortagePlan(\'' + row.planId + '\')">' +
                          '<span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">cancel</span> 계획 취소' +
                          '</button>'
                        : '') +
                '</td></tr>';
        }).join('');
    }

    async function cancelSiteInboundShortagePlan(planId) {
        const id = String(planId || '').trim();
        if (!id) {
            UIUtils.toast('연결된 생산계획을 찾을 수 없습니다.', 'warning');
            return;
        }
        const plan = Storage.getById(DB.STORES.PRODUCTION_PLANS, id);
        if (!plan) {
            UIUtils.toast('생산계획을 찾을 수 없습니다.', 'warning');
            return;
        }
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' &&
            !window.confirm('현장 입고 부족 계획을 취소하시겠습니까?\n\n관련 창고 출고·현장입고·도장 실적이 「계획 취소」로 표시됩니다.')) return;
        try {
            if (typeof ProductionPlanModule !== 'undefined' &&
                typeof ProductionPlanModule.cancelMaterialFlowsForPlan === 'function') {
                await ProductionPlanModule.cancelMaterialFlowsForPlan(
                    id, '현장 입고 부족 계획 취소', plan, { cancelPlan: true }
                );
            } else {
                await Storage.update(DB.STORES.PRODUCTION_PLANS, id, {
                    status: '취소', cancelled: true,
                    cancelledAt: UIUtils.now ? UIUtils.now() : new Date().toISOString(),
                    cancelReason: '현장 입고 부족 계획 취소'
                });
            }
            UIUtils.toast('계획 취소 처리되었습니다.', 'success');
            loadData();
        } catch (e) {
            console.error('[InjectionWarehouse] 현장 입고 부족 계획 취소 실패:', e);
            UIUtils.toast('계획 취소 처리에 실패했습니다.', 'error');
        }
    }

    // 현장 입고 부족 사유 보고 쪽지 — 생산관리자·도장라인운영자 대상 (선택값 저장)
    const SITE_INBOUND_SHORTAGE_NOTIFY_KEY = 'injection_site_inbound_shortage_notify_recipients_v1';
    let _siteInboundShortageNotifyIds = null; // string[] | null (미로드)

    async function _ensureSiteInboundShortageNotifyIdsLoaded(forceReload) {
        if (_siteInboundShortageNotifyIds !== null && !forceReload) return _siteInboundShortageNotifyIds;
        try {
            const raw = await Storage.getConfigValue(SITE_INBOUND_SHORTAGE_NOTIFY_KEY);
            _siteInboundShortageNotifyIds = Array.isArray(raw) ? raw.map(String) : [];
        } catch (e) {
            _siteInboundShortageNotifyIds = [];
        }
        return _siteInboundShortageNotifyIds;
    }

    function _getSiteInboundShortageNotifyCandidates() {
        try {
            if (typeof AuthModule === 'undefined' || typeof AuthModule.getUsers !== 'function') return [];
            const roleMap = (AuthModule.ROLES || []).reduce(function (map, role) {
                map[role.key] = role;
                return map;
            }, {});
            const allow = { prod_manager: true, paint_line_op: true };
            return (AuthModule.getUsers() || [])
                .filter(function (u) {
                    return u && u.active !== false && allow[u.role];
                })
                .map(function (u) {
                    const role = roleMap[u.role] || null;
                    return {
                        id: String(u.id || ''),
                        name: String(u.displayName || u.username || u.id || ''),
                        role: String(u.role || ''),
                        roleLabel: role ? role.label : String(u.role || ''),
                        roleColor: role ? role.color : 'var(--text-muted)'
                    };
                })
                .filter(function (u) { return u.id; });
        } catch (e) {
            return [];
        }
    }

    function _buildSiteInboundShortageNotifyHtml(savedIds) {
        const users = _getSiteInboundShortageNotifyCandidates();
        const saved = Array.isArray(savedIds) ? savedIds.map(String) : [];
        const useSaved = saved.length > 0;
        if (!users.length) {
            return '<div style="margin-top:12px;padding:10px 12px;border:1px dashed rgba(234,88,12,0.35);border-radius:8px;font-size:0.8rem;color:var(--text-muted);">' +
                '쪽지 대상(생산관리자·도장라인운영자) 계정이 없습니다.</div>';
        }
        const groups = {};
        users.forEach(function (u) {
            if (!groups[u.role]) groups[u.role] = { label: u.roleLabel, color: u.roleColor, items: [] };
            groups[u.role].items.push(u);
        });
        const order = ['prod_manager', 'paint_line_op'];
        const blocks = order.filter(function (k) { return groups[k]; }).map(function (key) {
            const g = groups[key];
            return '<div style="display:flex;flex-direction:column;gap:6px;">' +
                '<div style="font-size:0.78rem;font-weight:700;color:' + g.color + ';">' + g.label + '</div>' +
                '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;">' +
                g.items.map(function (u) {
                    const checked = useSaved ? (saved.indexOf(u.id) >= 0) : true;
                    return '<label style="display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid rgba(234,88,12,0.22);border-radius:8px;background:#fff;cursor:pointer;">' +
                        '<input type="checkbox" class="inj-site-shortage-notify-user" value="' + _escapeHtml(u.id) + '"' +
                        (checked ? ' checked' : '') + ' style="width:15px;height:15px;accent-color:#ea580c;">' +
                        '<span style="font-size:0.82rem;font-weight:600;">' + _escapeHtml(u.name) + '</span></label>';
                }).join('') +
                '</div></div>';
        }).join('');
        return '<div style="margin-top:12px;padding:12px;border:1px solid rgba(234,88,12,0.28);border-radius:8px;background:rgba(234,88,12,0.04);">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">' +
            '<div style="font-size:0.84rem;font-weight:700;color:#ea580c;display:flex;align-items:center;gap:6px;">' +
            '<span class="material-symbols-outlined" style="font-size:18px;">mail</span> 사유 보고 (쪽지)</div>' +
            '<button type="button" class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:0.72rem;" ' +
            'onclick="InjectionWarehouseModule.toggleSiteInboundShortageNotify(true)">전체 선택</button></div>' +
            '<div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:10px;">' +
            '생산관리자·도장라인운영자를 선택하세요. 선택한 대상은 저장되며, 에러 처리 시 쪽지로 발송됩니다.</div>' +
            '<div style="display:flex;flex-direction:column;gap:12px;max-height:200px;overflow:auto;">' + blocks + '</div></div>';
    }

    function toggleSiteInboundShortageNotify(forceCheck) {
        const checks = Array.from(document.querySelectorAll('.inj-site-shortage-notify-user'));
        if (!checks.length) return;
        const shouldCheck = typeof forceCheck === 'boolean'
            ? forceCheck
            : checks.some(function (c) { return !c.checked; });
        checks.forEach(function (c) { c.checked = shouldCheck; });
    }

    function _getSelectedSiteInboundShortageNotifyIds() {
        return Array.from(document.querySelectorAll('.inj-site-shortage-notify-user:checked'))
            .map(function (el) { return String(el.value || '').trim(); })
            .filter(Boolean);
    }

    async function _saveSiteInboundShortageNotifyIds(ids) {
        const list = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
        _siteInboundShortageNotifyIds = list;
        try {
            await Storage.setConfigValue(SITE_INBOUND_SHORTAGE_NOTIFY_KEY, list);
        } catch (e) {
            console.warn('[InjectionWarehouse] 쪽지 대상 저장 실패:', e);
        }
    }

    function _sendSiteInboundShortageReport(opts) {
        opts = opts || {};
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') {
            return { ok: false, reason: 'no_api' };
        }
        const ids = Array.isArray(opts.recipientIds) ? opts.recipientIds.filter(Boolean) : [];
        if (!ids.length) return { ok: false, reason: 'no_recipients' };
        try {
            AuthModule.sendInternalMessage({
                targetType: 'user',
                targetIds: ids,
                title: opts.title || '현장 입고 부족 사유 보고',
                body: opts.body || '',
                category: 'injection_site_inbound_shortage',
                priority: 'high'
            });
            return { ok: true, count: ids.length };
        } catch (e) {
            console.warn('[InjectionWarehouse] 사유 보고 쪽지 실패:', e);
            return { ok: false, reason: 'send_failed' };
        }
    }

    function _notifyLaserInboundFromOutgoing(rows) {
        const list = (Array.isArray(rows) ? rows : [rows]).filter(function (r) {
            if (!r) return false;
            const oType = String(r.outgoingType || '');
            const src = String(r.source || '');
            const isProd = oType === '생산출고' || src === '사출 창고 생산출고' || src === 'dispatch_to_line';
            if (!isProd) return false;
            const line = String(r.paintLine || r.line || '').trim();
            return line === '레이져' || line === '레이저';
        });
        if (!list.length) return;
        if (typeof LaserStandbyModule === 'undefined'
            || typeof LaserStandbyModule.notifyInboundPending !== 'function') return;
        LaserStandbyModule.notifyInboundPending(list.map(function (r) {
            return {
                carModel: r.carModel,
                partName: r.partName,
                color: r.color,
                qty: r.quantity != null ? r.quantity : r.qty,
                line: '레이져',
                date: r.date,
                lots: r.lots,
                lotNo: r.lotNo,
                createdAt: r.createdAt,
                source: '사출 창고 출고(레이져 직행)'
            };
        }));
    }

    function openSiteInboundShortageResolve(carEnc, partEnc, colorEnc, need, stock, shortage, fromReworkFlag) {
        const carModel = decodeURIComponent(carEnc || '');
        const partName = decodeURIComponent(partEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const needQty = Number(need) || 0;
        const stockQty = Number(stock) || 0;
        const shortQty = Number(shortage) || 0;
        const fromRework = fromReworkFlag === 1 || fromReworkFlag === '1' || fromReworkFlag === true
            || _isReworkSourcedPart(partName);
        const stockLabel = fromRework ? '잔여 재공품 재고' : '현재고';
        const modalTitle = fromRework ? '현장 사출 요청 (잔여 재공품 부족)' : '현장 입고 부족 에러 처리';
        const guideText = fromRework
            ? 'IL 등은 사출창고가 아니라 <strong>잔여 재공품 → 도장현장 출고</strong>로 투입합니다. 재공 재고가 부족하면 사유를 남기고 관리자에게 쪽지로 보고합니다. (재고 수량은 변경되지 않습니다)'
            : '창고 재고가 부족해 현장 입고가 불가한 경우 사유를 남기고, 선택한 관리자에게 쪽지로 보고합니다. (재고 수량은 변경되지 않습니다)';
        const extraPlaceholder = fromRework
            ? '예: 외관검사 리워크 입고 대기 / 도장현장 출고 지연'
            : '예: 추가 사출 대기, LOT·일정 등 구체 내용';
        const reworkActions = (fromRework && stockQty > 0)
            ? '<div style="margin:10px 0 0;padding:10px 12px;border-radius:8px;border:1px solid rgba(124,58,237,.28);background:rgba(124,58,237,.06);font-size:0.82rem;">' +
                '<div style="margin-bottom:8px;color:#7c3aed;font-weight:700;">잔여 재공품 ' + UIUtils.formatNumber(stockQty) + ' EA 보유 — 먼저 현장 출고할 수 있습니다.</div>' +
                '<button type="button" class="btn btn-sm btn-outline" style="border-color:#7c3aed;color:#7c3aed;" ' +
                'onclick="InjectionWarehouseModule.openReworkDispatchFromShortage(\'' +
                encodeURIComponent(carModel) + '\',\'' + encodeURIComponent(partName) + '\',\'' +
                encodeURIComponent(color) + '\',' + stockQty + ')">' +
                '<span class="material-symbols-outlined" style="font-size:15px;vertical-align:middle;">autorenew</span> 잔여 재공품에서 출고</button>' +
              '</div>'
            : (fromRework
                ? '<div style="margin:10px 0 0;font-size:0.78rem;color:#7c3aed;">잔여 재공품 재고가 없습니다. 「잔여 재공품」에서 입고(외관검사 리워크) 후 현장 출고하세요.</div>'
                : '');

        function _show(savedIds) {
            UIUtils.showModal(
                modalTitle,
                '<div style="margin-bottom:12px;padding:10px 12px;border-radius:8px;background:rgba(234,88,12,0.08);border:1px solid rgba(234,88,12,0.25);font-size:0.85rem;">' +
                    '<div><strong>' + _escapeHtml(carModel || '-') + '</strong> / ' + _escapeHtml(partName || '-') +
                    (color ? ' / ' + _escapeHtml(color) : '') +
                    (fromRework ? ' <span style="font-size:0.68rem;font-weight:700;padding:1px 6px;border-radius:999px;background:rgba(124,58,237,.12);color:#7c3aed;">리워크 투입</span>' : '') +
                    '</div>' +
                    '<div style="margin-top:6px;color:var(--text-secondary);">' +
                        '현장 입고 필요 <strong style="color:#ea580c;">' + UIUtils.formatNumber(needQty) + '</strong> EA · ' +
                        stockLabel + ' <strong>' + UIUtils.formatNumber(stockQty) + '</strong> EA · ' +
                        '부족 <strong style="color:var(--accent-red);">' + UIUtils.formatNumber(shortQty) + '</strong> EA' +
                    '</div>' +
                    '<div style="margin-top:6px;font-size:0.78rem;color:var(--text-muted);">' + guideText + '</div>' +
                    reworkActions +
                '</div>' +
                '<div class="form-group">' +
                    '<label class="form-label">사유 <span style="color:var(--accent-red);">*</span></label>' +
                    '<div style="font-size:0.75rem;color:var(--text-muted);margin:-2px 0 8px;">' +
                        '기본 항목은 장기 데이터 분석용으로 반드시 선택하세요.</div>' +
                    '<select id="injSiteInboundShortageReasonCode" class="form-select" style="width:100%;">' +
                        '<option value="">선택 필요</option>' +
                        SITE_INBOUND_SHORTAGE_REASON_OPTIONS.map(function (o) {
                            return '<option value="' + o.code + '">' + _escapeHtml(o.label) + '</option>';
                        }).join('') +
                    '</select>' +
                '</div>' +
                '<div class="form-group">' +
                    '<label class="form-label">입력 추가 사유 <span style="color:var(--accent-red);">*</span></label>' +
                    '<textarea id="injSiteInboundShortageReason" class="form-input" rows="2" ' +
                        'placeholder="' + _escapeHtml(extraPlaceholder) + '" style="width:100%;resize:vertical;"></textarea>' +
                '</div>' +
                _buildSiteInboundShortageNotifyHtml(savedIds),
                '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>' +
                '<button class="btn btn-primary" style="background:#ea580c;border-color:#ea580c;" ' +
                    'onclick="InjectionWarehouseModule.confirmSiteInboundShortageResolve(\'' +
                    encodeURIComponent(carModel) + '\',\'' + encodeURIComponent(partName) + '\',\'' +
                    encodeURIComponent(color) + '\',' + needQty + ',' + stockQty + ',' + shortQty + ',' +
                    (fromRework ? '1' : '0') + ')">' +
                    '<span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;">send</span> ' +
                    (fromRework ? '요청 보내기' : '저장하고 보내기') + '</button>',
                'md'
            );
        }

        _ensureSiteInboundShortageNotifyIdsLoaded().then(_show).catch(function () { _show([]); });
    }

    function openReworkDispatchFromShortage(carEnc, partEnc, colorEnc, availableQty) {
        const carModel = decodeURIComponent(carEnc || '');
        const partName = decodeURIComponent(partEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const max = Math.max(0, Number(availableQty) || 0);
        UIUtils.closeModal();
        if (typeof ReworkWipModule !== 'undefined' && typeof ReworkWipModule.openDispatchModal === 'function') {
            ReworkWipModule.openDispatchModal(carModel, partName, color, max);
            return;
        }
        if (typeof Router !== 'undefined' && Router.navigate) {
            Router.navigate('painting-rework-wip');
            UIUtils.toast('잔여 재공품 화면에서 도장현장 출고를 진행하세요.', 'info');
            return;
        }
        UIUtils.toast('잔여 재공품 모듈을 찾을 수 없습니다.', 'error');
    }

    async function confirmSiteInboundShortageResolve(carEnc, partEnc, colorEnc, need, stock, shortage, fromReworkFlag) {
        const formReason = _readSiteInboundShortageReasonForm();
        if (!formReason.code) {
            UIUtils.toast('사유 기본 항목을 선택하세요.', 'warning');
            return;
        }
        if (!formReason.extra) {
            UIUtils.toast('입력 추가 사유를 입력하세요.', 'warning');
            return;
        }
        const reason = formReason.reason;
        const recipientIds = _getSelectedSiteInboundShortageNotifyIds();
        if (!recipientIds.length) {
            UIUtils.toast('쪽지 대상(생산관리자·도장라인운영자)을 선택하세요.', 'warning');
            return;
        }
        const carModel = decodeURIComponent(carEnc || '');
        const partName = decodeURIComponent(partEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const needQty = Number(need) || 0;
        const stockQty = Number(stock) || 0;
        const shortQty = Number(shortage) || 0;
        const fromRework = fromReworkFlag === 1 || fromReworkFlag === '1' || fromReworkFlag === true
            || _isReworkSourcedPart(partName);
        if (shortQty <= 0) {
            UIUtils.toast('처리할 부족 수량이 없습니다.', 'info');
            UIUtils.closeModal();
            return;
        }

        await _saveSiteInboundShortageNotifyIds(recipientIds);

        const actor = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
            ? AuthModule.getCurrentUser() : null;
        const actorLabel = actor
            ? String(actor.displayName || actor.name || actor.username || actor.id || '')
            : '';
        const stockLabel = fromRework ? '잔여 재공품 재고' : '현재고';
        const reportTitle = fromRework
            ? '현장 사출 요청 (잔여 재공품 부족) — ' + (partName || carModel || '')
            : '현장 입고 부족 사유 보고 — ' + (partName || carModel || '');
        const reportBody =
            (fromRework ? '[현장 사출 요청 — 잔여 재공품 부족]\n' : '[현장 입고 부족 사유 보고]\n') +
            '차종/사출명/컬러: ' + (carModel || '-') + ' / ' + (partName || '-') + (color ? ' / ' + color : '') + '\n' +
            (fromRework ? '투입 경로: 잔여 재공품 → 도장현장 출고\n' : '') +
            '현장 입고 필요: ' + UIUtils.formatNumber(needQty) + ' EA\n' +
            stockLabel + ': ' + UIUtils.formatNumber(stockQty) + ' EA\n' +
            '부족: ' + UIUtils.formatNumber(shortQty) + ' EA\n' +
            '사유 구분: ' + formReason.category + '\n' +
            '추가 사유: ' + formReason.extra + '\n' +
            '보고자: ' + (actorLabel || '-');
        const sendResult = _sendSiteInboundShortageReport({
            recipientIds: recipientIds,
            title: reportTitle,
            body: reportBody
        });
        if (!sendResult.ok) {
            if (sendResult.reason === 'no_api') {
                UIUtils.toast('쪽지 기능을 사용할 수 없습니다.', 'error');
            } else {
                UIUtils.toast('쪽지 발송에 실패했습니다. 로그인·대상 계정을 확인하세요.', 'error');
            }
            return;
        }

        await _ensureSiteInboundShortageAcksLoaded();
        const key = _siteInboundShortageKey(carModel, partName, color);
        const prev = _siteInboundShortageAcks[key] || {};
        _siteInboundShortageAcks[key] = {
            ackedQty: Math.max(0, Number(prev.ackedQty) || 0) + shortQty,
            reason: reason,
            reasonCode: formReason.code,
            reasonCategory: formReason.category,
            reasonNote: formReason.extra,
            needAtResolve: needQty,
            stockAtResolve: stockQty,
            shortageAtResolve: shortQty,
            fromRework: !!fromRework,
            notifiedUserIds: recipientIds,
            resolvedAt: (UIUtils.now ? UIUtils.now() : new Date().toISOString().slice(0, 16).replace('T', ' ')),
            resolvedBy: actorLabel,
            history: (Array.isArray(prev.history) ? prev.history : []).concat([{
                reason: reason,
                reasonCode: formReason.code,
                reasonCategory: formReason.category,
                reasonNote: formReason.extra,
                shortage: shortQty,
                need: needQty,
                stock: stockQty,
                fromRework: !!fromRework,
                notifiedUserIds: recipientIds,
                at: UIUtils.now ? UIUtils.now() : new Date().toISOString(),
                by: actorLabel
            }]).slice(-20)
        };
        try {
            await Storage.setConfigValue(SITE_INBOUND_SHORTAGE_ACK_KEY, _siteInboundShortageAcks);
        } catch (e) {
            UIUtils.toast((fromRework ? '현장 사출 요청' : '에러 처리') + ' 저장에 실패했습니다. (쪽지는 발송됨)', 'error');
            return;
        }
        UIUtils.closeModal();
        UIUtils.toast(
            (fromRework ? '현장 사출 요청 쪽지를 보냈습니다.' : '사유 보고 쪽지를 보내고 에러 처리했습니다.') +
            ' (' + sendResult.count + '명)', 'success');
        loadData();
    }

    /** 잔여 재공품을 실제 사용한 수량만큼 부족 알림에서 제외한다.
     *  재고 원장은 건드리지 않으며, 이미 실물 사용은 했지만 시스템 사용 반영이 누락된 경우를 위한 확인 입력이다. */
    function openReworkUsageConfirm(carEnc, partEnc, colorEnc, need, shortage) {
        const carModel = decodeURIComponent(carEnc || '');
        const partName = decodeURIComponent(partEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const needQty = Math.max(0, Number(need) || 0);
        const shortageQty = Math.max(0, Number(shortage) || 0);
        if (needQty <= 0 || shortageQty <= 0) return;
        UIUtils.showModal(
            '잔여 재공품 사용 확인',
            '<div style="padding:12px 14px;border:1px solid rgba(124,58,237,.28);border-radius:10px;background:rgba(124,58,237,.06);">' +
                '<div style="font-weight:800;color:#6d28d9;">' + _escapeHtml(carModel || '-') + ' / ' +
                    _escapeHtml(partName || '-') + (color ? ' / ' + _escapeHtml(color) : '') + '</div>' +
                '<div style="margin-top:8px;font-size:.86rem;">현장 필요량 <strong>' + UIUtils.formatNumber(needQty) +
                    ' EA</strong> · 현재 부족 <strong style="color:var(--accent-red);">' +
                    UIUtils.formatNumber(shortageQty) + ' EA</strong></div>' +
            '</div>' +
            '<label style="display:flex;align-items:center;gap:9px;margin-top:16px;padding:12px;border:1px solid #c4b5fd;border-radius:9px;cursor:pointer;">' +
                '<input id="injConfirmReworkUsed" type="checkbox" onchange="InjectionWarehouseModule.toggleReworkUsageQty(this.checked)">' +
                '<strong>이 품목에 잔여 재공품을 실제 투입했습니다</strong>' +
            '</label>' +
            '<div class="form-group" style="margin-top:12px;">' +
                '<label class="form-label" for="injConfirmReworkQty">잔여 재공품 사용 수량 (EA)</label>' +
                '<input id="injConfirmReworkQty" class="form-input" type="number" min="1" max="' + needQty + '" step="1" value="' +
                    Math.min(shortageQty, needQty) + '" disabled style="width:100%;opacity:.55;">' +
                '<div style="margin-top:5px;font-size:.76rem;color:var(--text-muted);">입력한 수량만 부족 알림에서 제외됩니다. 재고 수량은 변경되지 않습니다.</div>' +
            '</div>',
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>' +
            '<button class="btn btn-primary" style="background:#7c3aed;border-color:#7c3aed;" onclick="InjectionWarehouseModule.confirmReworkUsage(\'' +
                encodeURIComponent(carModel) + '\',\'' + encodeURIComponent(partName) + '\',\'' + encodeURIComponent(color) + '\',' + needQty + ')">사용 반영</button>',
            'sm'
        );
    }

    function toggleReworkUsageQty(enabled) {
        const qtyInput = document.getElementById('injConfirmReworkQty');
        if (!qtyInput) return;
        qtyInput.disabled = !enabled;
        qtyInput.style.opacity = enabled ? '1' : '.55';
        if (enabled) {
            qtyInput.focus();
            qtyInput.select();
        }
    }

    async function confirmReworkUsage(carEnc, partEnc, colorEnc, maxNeed) {
        const checked = document.getElementById('injConfirmReworkUsed');
        const qtyInput = document.getElementById('injConfirmReworkQty');
        if (!checked || !checked.checked) {
            UIUtils.toast('잔여 재공품 실제 투입 여부를 체크하세요.', 'warning');
            return;
        }
        const qty = Math.floor(Number(qtyInput && qtyInput.value) || 0);
        const max = Math.max(0, Number(maxNeed) || 0);
        if (qty < 1 || qty > max) {
            UIUtils.toast('사용 수량은 1~' + UIUtils.formatNumber(max) + ' EA 범위로 입력하세요.', 'warning');
            return;
        }
        const carModel = decodeURIComponent(carEnc || '');
        const partName = decodeURIComponent(partEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const r = await ackReworkUsageFromWork(carModel, partName, color, qty, {
            note: '잔여 재공품 실제 투입 확인 — 사용 수량 ' + qty + ' EA'
        });
        if (!r || !r.ok) {
            UIUtils.toast('사용 수량 반영에 실패했습니다.', 'error');
            return;
        }
        UIUtils.closeModal();
        UIUtils.toast(UIUtils.formatNumber(qty) + ' EA를 잔여 재공품 사용량으로 반영했습니다.', 'success');
        loadData();
    }

    /** 도장 실적 입력 화면에서 "잔여 재공품 사용"을 적용했을 때 호출 — 사유 입력·쪽지 발송
     *  없이, 그 실적 입력 자체를 처리 근거로 삼아 「현장 사출 요청」(부족)을 즉시 그만큼
     *  줄인다. 내부적으로 기존 수동 "에러 처리" 확인과 같은 acked 저장소를 공유하므로,
     *  need(=계획 대비 미해결 필요량) 계산에서 자동으로 빠진다. */
    async function ackReworkUsageFromWork(carModel, partName, color, qty, opts) {
        opts = opts || {};
        const q = Math.max(0, Number(qty) || 0);
        if (q <= 0) return { ok: false, reason: 'invalid_qty' };
        const actor = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
            ? AuthModule.getCurrentUser() : null;
        const actorLabel = actor
            ? String(actor.displayName || actor.name || actor.username || actor.id || '')
            : '';
        const reason = String(opts.note || '').trim() || '도장 실적 입력 — 잔여 재공품 사용';
        try {
            await _ensureSiteInboundShortageAcksLoaded();
            const key = _siteInboundShortageKey(carModel, partName, color);
            const prev = _siteInboundShortageAcks[key] || {};
            _siteInboundShortageAcks[key] = {
                ackedQty: Math.max(0, Number(prev.ackedQty) || 0) + q,
                reason: reason,
                fromRework: true,
                resolvedAt: (UIUtils.now ? UIUtils.now() : new Date().toISOString().slice(0, 16).replace('T', ' ')),
                resolvedBy: actorLabel,
                history: (Array.isArray(prev.history) ? prev.history : []).concat([{
                    reason: reason,
                    shortage: q,
                    fromRework: true,
                    at: UIUtils.now ? UIUtils.now() : new Date().toISOString(),
                    by: actorLabel,
                    source: 'painting_work_input'
                }]).slice(-20)
            };
            await Storage.setConfigValue(SITE_INBOUND_SHORTAGE_ACK_KEY, _siteInboundShortageAcks);
        } catch (e) {
            console.warn('[InjectionWarehouse] 리워크 사용 반영 실패:', e);
            return { ok: false, reason: 'save_failed' };
        }
        return { ok: true };
    }

    // ── 수량 보정 시점(컷오버) 이전 검사건은 입고 대기에서 제외 ──────────────
    // 보정 시점 이전의 과거 검사건은 창고 재고가 이미 (수동)정합 처리된 것으로 보고, 입고 대기 목록과
    // 일괄입고 대상에서 제외한다. LOT번호가 생산일자 기준으로 재사용되는 탓에 과거 항목이 다시 대기로
    // 떠서 이중 입고되는 문제를 원천 차단하기 위함이며, 검사(INJECTION_INSPECTIONS)·재고 원본은 보존한다.
    // (서버 공유 config에 최초 활성화 '일자'를 고정 저장 — 이후 검사건만 입고 대기 대상)
    const PENDING_CUTOVER_KEY = 'injection_inbound_pending_cutover_v1';
    let _pendingCutover = '';        // 'YYYY-MM-DD' (day). '' = 미설정(제외 안 함)
    let _pendingCutoverLoaded = false;

    function _cutoverDay(v) { return String(v == null ? '' : v).trim().slice(0, 10); }

    async function _ensurePendingCutoverLoaded(forceReload) {
        if (_pendingCutoverLoaded && !forceReload) return _pendingCutover;
        let v = '';
        try {
            v = await Storage.getConfigValue(PENDING_CUTOVER_KEY);
        } catch (e) {
            // 서버 config 조회 자체가 실패한 경우(네트워크·서버 재시작 등) — 실패를 "설정 없음"
            // 으로 오인해 아래에서 오늘 날짜로 확정 저장하면 안 된다. 필터링 없이 이번만 넘어가고,
            // _pendingCutoverLoaded를 true로 고정하지 않아 다음 조회 때 다시 시도한다.
            console.warn('[InjectionWarehouseModule] 입고 대기 컷오버 조회 실패 — 이번 조회는 필터링 없이 표시합니다.', e);
            _pendingCutover = '';
            return _pendingCutover;
        }
        // ⚠ 예전에는 v가 비어 있으면(설정이 없다고 보고) 오늘 날짜를 컷오버로 자동 확정해
        // 서버에 저장했다. 그런데 Storage.getConfig()는 네트워크 오류가 나도 조용히 {}를
        // 반환하므로(js/storage.js), 서버가 잠깐 응답을 못 하거나 재시작 중이었을 뿐인데도
        // "한 번도 설정된 적 없음"으로 오인해 컷오버를 오늘로 덮어써 버렸다 — 그 순간 몇 주치
        // 입고 대기 backlog(예: 80건, 최장 69일 지연)가 화면에서 통째로 사라지는 사고가 실제로
        // 있었다(검사·재고 원본은 그대로라 데이터 손실은 아니지만, 아무도 못 보게 숨겨졌다).
        // 컷오버는 관리자가 의도적으로 설정한 값만 신뢰하고, 비어 있으면 "필터링 없음"으로 둔다.
        _pendingCutover = _cutoverDay(v);
        _pendingCutoverLoaded = true;
        return _pendingCutover;
    }

    // 예전 입고 경로는 inspDate만 넣고 inspId를 안 남겼다. 검사 원장·창고 수량을 지우지 않고
    // 대기에서만 영구히 빠지도록, 검사일시+품명이 1:1인 입고에 검사 ID를 한 번만 채운다.
    const INSP_ID_BACKFILL_KEY = 'injection_inbound_insp_id_backfill_v1';
    let _inspIdBackfillDone = false;
    let _inspIdBackfillRunning = false;

    function _inspLotsOf(insp) {
        if (insp && insp.lots && insp.lots.length) return insp.lots;
        if (insp && insp.lotNo) return [{ lotNo: insp.lotNo, qty: insp.passQty }];
        return [];
    }

    function _invLotsOf(inv) {
        if (inv && inv.lots && inv.lots.length) return inv.lots;
        if (inv && inv.lotNo) return [{ lotNo: inv.lotNo, qty: inv.quantity }];
        return [];
    }

    async function _backfillMissingInspectionInboundIds() {
        if (_inspIdBackfillDone || _inspIdBackfillRunning) return 0;
        _inspIdBackfillRunning = true;
        try {
            let already = null;
            try { already = await Storage.getConfigValue(INSP_ID_BACKFILL_KEY); }
            catch (e) { return 0; }
            if (already && already.done) {
                _inspIdBackfillDone = true;
                return 0;
            }

            const inspections = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];
            const inventory = Storage.getAll(STORE) || [];
            const byDatePart = {};
            inspections.forEach(function (insp) {
                if (!insp || !insp.id || !insp.date) return;
                const k = String(insp.partName || '') + '||' + String(insp.date);
                (byDatePart[k] = byDatePart[k] || []).push(insp);
            });

            const updates = [];
            inventory.forEach(function (inv) {
                if (!inv || inv.type !== '입고' || inv.inspId || !inv.inspDate) return;
                if (typeof _isSiteReturnInbound === 'function' && _isSiteReturnInbound(inv)) return;
                const k = String(inv.partName || '') + '||' + String(inv.inspDate);
                const cands = byDatePart[k] || [];
                if (cands.length !== 1) return;
                const insp = cands[0];
                const inspLots = {};
                _inspLotsOf(insp).forEach(function (l) {
                    const n = String(l.lotNo || '').trim();
                    if (n) inspLots[n] = true;
                });
                const overlap = _invLotsOf(inv).some(function (l) {
                    return inspLots[String(l.lotNo || '').trim()];
                });
                if (!overlap) return;
                updates.push({ id: inv.id, inspId: insp.id, inspDate: inv.inspDate || insp.date });
            });

            for (let i = 0; i < updates.length; i++) {
                const u = updates[i];
                try {
                    await Storage.update(STORE, u.id, {
                        inspId: u.inspId,
                        inspDate: u.inspDate,
                        inspIdBackfilled: true
                    });
                } catch (e) {
                    console.warn('[InjectionWarehouse] 검사 ID 백필 실패:', u.id, e);
                }
            }

            try {
                await Storage.setConfigValue(INSP_ID_BACKFILL_KEY, {
                    done: true,
                    at: new Date().toISOString(),
                    count: updates.length
                });
            } catch (e) {
                console.warn('[InjectionWarehouse] 검사 ID 백필 플래그 저장 실패', e);
            }
            _inspIdBackfillDone = true;
            return updates.length;
        } finally {
            _inspIdBackfillRunning = false;
        }
    }

    // 검사 ID·검사일시 없이 LOT·수량만 맞는 옛 입고(28건) — 원장에 이미 들어가 있으면
    // 검사 LOT에 inboundSettled 만 표시한다. 창고 수량은 추가·삭제하지 않는다.
    const QTYONLY_SETTLE_KEY = 'injection_pending_qtyonly_settle_v1';
    let _qtyonlySettleDone = false;
    let _qtyonlySettleRunning = false;

    function _isAdjustmentInbound(d) {
        const src = String((d && d.source) || '');
        return /재고 수정 보정|일괄 현재고 보정|현재고 확정|재고실사/.test(src);
    }

    function _qtyonlyClaimKey(car, part, color, lotNo, qty) {
        return [String(car || '').trim(), String(part || '').trim(), String(color || '').trim(),
            String(lotNo || '').trim(), String(qty)].join('||');
    }

    async function _settleQtyonlyPendingLots() {
        if (_qtyonlySettleDone || _qtyonlySettleRunning) return 0;
        _qtyonlySettleRunning = true;
        try {
            let already = null;
            try { already = await Storage.getConfigValue(QTYONLY_SETTLE_KEY); }
            catch (e) { return 0; }
            if (already && already.done) {
                _qtyonlySettleDone = true;
                return 0;
            }

            const inspections = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];
            const inventory = Storage.getAll(STORE) || [];
            const inboundIndex = {};
            inventory.forEach(function (inv) {
                if (!inv || inv.type !== '입고') return;
                _invLotsOf(inv).forEach(function (l) {
                    const qty = _lotNum(l.qty);
                    const lotNo = String(l.lotNo || '').trim();
                    if (!lotNo || qty <= 0) return;
                    const k = _qtyonlyClaimKey(inv.carModel, inv.partName, inv.color, lotNo, qty);
                    (inboundIndex[k] = inboundIndex[k] || []).push(inv);
                });
            });

            const nowIso = new Date().toISOString();
            const inspUpdates = [];
            const claimedInv = {};
            inspections.forEach(function (insp) {
                const lots = _inspLotsOf(insp);
                if (!lots.length) return;
                let changed = false;
                const nextLots = lots.map(function (l) {
                    const lot = Object.assign({}, l);
                    if (lot.inboundSettled) return lot;
                    const qty = _lotNum(lot.qty);
                    const lotNo = String(lot.lotNo || '').trim();
                    if (!lotNo || qty <= 0) return lot;
                    const hits = inboundIndex[_qtyonlyClaimKey(insp.carModel, insp.partName, insp.color, lotNo, qty)] || [];
                    if (!hits.length) return lot;
                    lot.inboundSettled = true;
                    lot.inboundSettledAt = nowIso;
                    lot.inboundSettledReason = 'qtyonly-ledger';
                    changed = true;
                    const linkable = hits.filter(function (h) {
                        if (h.inspId) return false;
                        if (typeof _isSiteReturnInbound === 'function' && _isSiteReturnInbound(h)) return false;
                        if (_isAdjustmentInbound(h)) return false;
                        return true;
                    });
                    if (linkable.length === 1) {
                        const invId = linkable[0].id;
                        if (!claimedInv[invId]) claimedInv[invId] = insp.id;
                        else if (claimedInv[invId] !== insp.id) claimedInv[invId] = '__conflict__';
                    }
                    return lot;
                });
                if (changed) inspUpdates.push({ id: insp.id, lots: nextLots });
            });

            for (let i = 0; i < inspUpdates.length; i++) {
                const u = inspUpdates[i];
                try { await Storage.update(DB.STORES.INJECTION_INSPECTIONS, u.id, { lots: u.lots }); }
                catch (e) { console.warn('[InjectionWarehouse] qtyonly 대기 정리 실패:', u.id, e); }
            }

            const invIds = Object.keys(claimedInv);
            for (let i = 0; i < invIds.length; i++) {
                const invId = invIds[i];
                const inspId = claimedInv[invId];
                if (!inspId || inspId === '__conflict__') continue;
                const insp = inspections.find(function (x) { return String(x.id) === String(inspId); });
                try {
                    await Storage.update(STORE, invId, {
                        inspId: inspId,
                        inspDate: (insp && insp.date) || undefined,
                        inspIdBackfilled: true
                    });
                } catch (e) {
                    console.warn('[InjectionWarehouse] qtyonly 입고 연결 실패:', invId, e);
                }
            }

            try {
                await Storage.setConfigValue(QTYONLY_SETTLE_KEY, {
                    done: true,
                    at: nowIso,
                    inspectionCount: inspUpdates.length
                });
            } catch (e) {
                console.warn('[InjectionWarehouse] qtyonly 대기 정리 플래그 저장 실패', e);
            }
            _qtyonlySettleDone = true;
            return inspUpdates.length;
        } finally {
            _qtyonlySettleRunning = false;
        }
    }

    /** 기준일로부터 오늘까지 경과 일수 (날짜 불명이면 null) */
    function _daysSince(dateLike) {
        const day = String(dateLike || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
        const from = new Date(day + 'T00:00:00');
        const today = new Date(String(UIUtils.today()).slice(0, 10) + 'T00:00:00');
        if (isNaN(from.getTime()) || isNaN(today.getTime())) return null;
        return Math.max(0, Math.round((today - from) / 86400000));
    }

    // 검사일(day)이 컷오버 이전이면 true → 입고 대기·일괄입고에서 제외
    //
    // 과거에는 이 함수를 항상 false로 막아 두었다. 예전 브라우저 탭이 컷오버 값을
    // "오늘"로 덮어써서 대기 목록이 통째로 사라지는 사고가 있었기 때문이다.
    // 자동 저장은 이미 제거됐고, 값을 오늘로 바꾸지 않는다.
    // 필터를 꺼 두면 창고에 이미 넣은 과거 검사건이 대기에 다시 올라온다
    // (2026-08-18 기준 172건). 설정된 일자 이전만 제외한다.
    function _isBeforePendingCutover(inspDate) {
        const cut = _cutoverDay(_pendingCutover);
        if (!cut) return false;
        const day = _cutoverDay(inspDate);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
        return day < cut;
    }

    // key/표시용 문자열 정규화 (콤마/공백/트림)
    // 재고 기록 × 사출 자재 비교에서 같은 문자열을 수만 번 정규화하므로 결과를 기억해 둔다
    // (태블릿에서 사출 자재 창고 화면이 수 초씩 멈추던 주원인).
    const _normKeyCache = new Map();
    function _normKeyStr(v) {
        const raw = String(v || '');
        let out = _normKeyCache.get(raw);
        if (out !== undefined) return out;
        out = raw
            .replace(/[，]/g, ',')         // 전각 콤마 → 반각
            .replace(/\s*,\s*/g, ',')     // 콤마 전후 공백 정리
            .replace(/\s+/g, ' ')         // 연속 공백 정리
            .trim();
        if (_normKeyCache.size > 20000) _normKeyCache.clear();
        _normKeyCache.set(raw, out);
        return out;
    }

    // 사출 창고 화면의 대표 표기. 기존 재고 데이터(GOLF-7)와
    // 제품 마스터 표기(GOLF_7)를 사용자에게는 하나의 이름으로 보여준다.
    function _displayCarModel(v) {
        const raw = _normKeyStr(v);
        return UIUtils.normCarModel(raw) === 'GOLF7' ? 'GOLF_7' : raw;
    }

    function _colorAliasKey(c) {
        return typeof UIUtils.normalizeColorAlias === 'function'
            ? UIUtils.normalizeColorAlias(c)
            : _normKeyStr(c).toLowerCase();
    }

    function _splitMasterColors(m) {
        const raw = _normKeyStr(typeof m === 'string' ? m : (m.injColor || m.color || ''));
        if (!raw) return [];
        return raw.split(/[,，、\/·|]/).map(function(s) { return s.trim(); }).filter(Boolean);
    }

    function _colorsMatch(c1, c2) {
        const a = _normKeyStr(c1);
        const b = _normKeyStr(c2);
        if (!a || !b) return a === b;
        return _colorAliasKey(a) === _colorAliasKey(b);
    }

    /** 마스터 injColor 표기로 컬러 별칭(BK 등)을 통일 */
    function _resolveMasterColor(carModel, partName, color, materials) {
        const c = _normKeyStr(color);
        if (!c) return '';
        const mats = (materials || []).filter(function(m) {
            return _normKeyStr(m.carModel) === _normKeyStr(carModel) &&
                _normKeyStr(m.injPartName || m.partName) === _normKeyStr(partName);
        });
        if (!mats.length) return c;
        const alias = _colorAliasKey(c);
        for (let i = 0; i < mats.length; i++) {
            const parts = _splitMasterColors(mats[i]);
            for (let j = 0; j < parts.length; j++) {
                if (_colorAliasKey(parts[j]) === alias) return parts[j];
            }
        }
        return c;
    }

    /**
     * 수입검사에 컬러가 비어 있을 때 입고 컬러를 마스터로 정한다.
     * 차종+품명의 마스터 컬러가 하나뿐이면 그 컬러, 여러 개면 정할 수 없어 빈 문자열(→ 입고 중단).
     */
    function _inferColorFromMaster(carModel, partName, materials) {
        const colors = [];
        (materials || []).forEach(function(m) {
            if (_normKeyStr(m.carModel) !== _normKeyStr(carModel) ||
                _normKeyStr(m.injPartName || m.partName) !== _normKeyStr(partName)) return;
            _splitMasterColors(m).forEach(function(c) {
                if (!colors.some(function(x) { return _colorsMatch(x, c); })) colors.push(c);
            });
        });
        return colors.length === 1 ? colors[0] : '';
    }

    function _recordMatchesMaster(d, materials) {
        if (_isInvalidColor(d.color)) return false;
        const mats = (materials || []).filter(function(m) {
            return _normKeyStr(m.carModel) === _normKeyStr(d.carModel) &&
                _normKeyStr(m.injPartName || m.partName) === _normKeyStr(d.partName);
        });
        if (!mats.length) return false;
        const resolved = _resolveMasterColor(d.carModel, d.partName, d.color, materials);
        return mats.some(function(m) {
            return _splitMasterColors(m).some(function(mc) {
                return _normKeyStr(mc) === _normKeyStr(resolved);
            });
        });
    }

    /** 제품 마스터 라인 코드(6PS·AZ3 등) — 사출 injColor가 아님 */
    function _isProductLineCode(color) {
        const c = _normKeyStr(color).toLowerCase().replace(/\s+/g, '');
        if (!c) return false;
        if (/^\d{1,2}[a-z]{2,4}$/i.test(c)) return true;
        return ['6ps', 'az3', '1ph', '2ph', '3ph'].indexOf(c) >= 0;
    }

    /** 입출고 이력만으로 타일 키를 새로 만들지 말아야 하는 비마스터 컬러 */
    function _isOrphanInventoryColor(carModel, partName, color, materials) {
        const raw = _normKeyStr(color);
        if (!raw) return false;
        if (_isProductLineCode(raw)) return true;
        return !_recordMatchesMaster({ carModel: carModel, partName: partName, color: raw }, materials);
    }

    function _isAliasOnlyMismatch(d, materials) {
        if (!_recordMatchesMaster(d, materials)) return false;
        const resolved = _resolveMasterColor(d.carModel, d.partName, d.color, materials);
        return _normKeyStr(d.color) !== _normKeyStr(resolved);
    }

    function _countAliasMismatchRecords(materials, data) {
        const mats = materials || Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        return (data || Storage.getAll(STORE) || []).filter(function(d) {
            return _isAliasOnlyMismatch(d, mats);
        }).length;
    }

    function _renderAliasCleanupBanner(materials, data) {
        const mats = materials || Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const inv = data || Storage.getAll(STORE) || [];
        const aliasCount = _countAliasMismatchRecords(mats, inv);
        const host = document.getElementById('injAliasCleanupBanner');
        if (!host) return;
        if (!aliasCount || !_isAdminUser()) {
            host.innerHTML = '';
            host.style.display = 'none';
            return;
        }
        host.style.display = '';
        host.innerHTML = `
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;
                        border:1px solid #fed7aa;border-radius:10px;background:#fffbeb;">
                <span class="material-symbols-outlined" style="color:#b45309;font-size:22px;">warning</span>
                <div style="flex:1;min-width:200px;font-size:0.86rem;line-height:1.5;">
                    <strong style="color:#b45309;">별칭 컬러 입출고 ${aliasCount}건</strong>
                    <span style="color:var(--text-secondary);"> — BK·BLACK 등 마스터와 다른 표기 (예: IL · BK)</span>
                </div>
                <button type="button" class="btn btn-sm" style="background:#7c2d12;color:#fff;border-color:#7c2d12;"
                    onclick="InjectionWarehouseModule.openColorCleanupModal()">
                    <span class="material-symbols-outlined" style="font-size:16px;">delete_sweep</span>
                    별칭 이력 삭제/통합
                </button>
            </div>`;
    }

    // 타일/목록 표시에서만 제외할 "명백한" 컬러 오입력(숫자형 LOT)
    function _isDisplayInvalidColor(color) {
        const c = _normKeyStr(color);
        if (/^\d[\d,.\s]*$/.test(c)) return true;
        return false;
    }

    function _matHasMfgMapping(mat) {
        if (!mat) return false;
        const n1 = _normKeyStr(mat.mfgProductName);
        const n2 = _normKeyStr(mat.mfgProductName2);
        const hasIds = Array.isArray(mat.productIds) && mat.productIds.length > 0;
        // v19: productIds가 비어 있어도 mfgProductName/2가 있으면 "설정됨"으로 간주 (하위호환)
        return Boolean(n1 || n2 || hasIds);
    }

    function _findMatEntryForTile(allMats, carModel, itemPartName, itemColor) {
        const mats = allMats || [];
        const cCar  = _normKeyStr(carModel);
        const cPart = _normKeyStr(itemPartName);
        const cCol  = _normKeyStr(itemColor);

        // 1) 차종+품명(+컬러) 정규화 기반 매칭 (가능하면 컬러까지)
        let candidates = mats.filter(m =>
            _normKeyStr(m.carModel) === cCar &&
            _normKeyStr(m.injPartName || m.partName) === cPart
        );

        if (candidates.length > 1 && cCol) {
            const byColor = candidates.filter(m => {
                const parts = _splitMasterColors(m);
                if (!parts.length) return false;
                return parts.some(function(mc) { return _colorsMatch(mc, cCol); });
            });
            if (byColor.length === 1) return byColor[0];
            if (byColor.length > 1) candidates = byColor;
        }
        if (candidates.length === 1) return candidates[0];

        // 2) 차종 없이 품명만(레거시) — 마지막 fallback
        return mats.find(m => _normKeyStr(m.injPartName || m.partName) === cPart) || null;
    }

    function _hasRole(user, roleKey) {
        if (!user || !roleKey) return false;
        const keys = [];
        if (Array.isArray(user.roles)) keys.push.apply(keys, user.roles);
        if (user.role) keys.push(user.role);
        return keys.map(function(value) { return String(value || '').trim(); }).includes(String(roleKey));
    }

    /** 사출 출고자 — 물류작업자·생산관리자만 대상. "자재 창고 입력 권한이 있는 역할 전부"로
     *  넓혀봤더니 품질검사자처럼 다른 이유로 자재 창고 입력 권한을 가진 역할까지 딸려 들어와서,
     *  출고 처리를 실제로 담당하는 이 두 역할만 명시적으로 고정한다. 목록도 이 순서(물류작업자 →
     *  생산관리자)로 묶어서 보여준다.
     *
     *  키가 아니라 라벨로 찾는 이유: 관리/설정 > 역할 관리에서 "역할 추가"로 물류작업자를
     *  다시 만들었거나 키를 손으로 입력했다면(한글 등 비ASCII는 saveRole()에서 전부 '_'로
     *  치환됨 — settings.js의 key.replace(/[^a-z0-9_]/gi,'_')), 실제 저장된 key가 기본값
     *  'logistics_worker'/'prod_manager'와 달라져 있을 수 있다. 그 상태에서 key를 그대로
     *  하드코딩해 비교하면 역할별 접근 권한 화면엔 정상으로 보여도(라벨 기준) 이 목록에서는
     *  아무도 안 걸려 조용히 텅 비어 보인다 — 라벨로 먼저 찾고, 못 찾을 때만 기본 key로
     *  폴백한다. */
    const OUTGOING_ACTOR_ROLE_LABELS = ['물류작업자', '생산관리자'];
    const OUTGOING_ACTOR_ROLES = ['logistics_worker', 'prod_manager'];

    function _resolveOutgoingActorRoleKeys() {
        try {
            if (typeof AuthModule === 'undefined' || typeof AuthModule.getRoles !== 'function') return OUTGOING_ACTOR_ROLES;
            const roles = AuthModule.getRoles() || [];
            return OUTGOING_ACTOR_ROLE_LABELS.map(function(label, i) {
                const found = roles.find(function(r) { return r && r.label === label; });
                return found ? found.key : OUTGOING_ACTOR_ROLES[i];
            }).filter(Boolean);
        } catch (e) {
            return OUTGOING_ACTOR_ROLES;
        }
    }

    function _userHasAnyRole(user, roleKeys) {
        if (!user || !roleKeys || !roleKeys.length) return false;
        const keys = [];
        if (Array.isArray(user.roles)) keys.push.apply(keys, user.roles);
        if (user.role) keys.push(user.role);
        return keys.some(function(value) {
            return roleKeys.includes(String(value || '').trim());
        });
    }

    function _getUsersByRoles(roleKeys) {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.getUsers !== 'function') return [];
        return (AuthModule.getUsers() || [])
            .filter(function(user) {
                return user && user.active !== false && _userHasAnyRole(user, roleKeys);
            })
            .map(function(user) {
                return {
                    id: String(user.id || user.username || user.displayName || ''),
                    name: String(user.displayName || user.name || user.username || user.id || '')
                };
            })
            .filter(function(user) { return user.id && user.name; })
            .sort(function(a, b) { return a.name.localeCompare(b.name, 'ko'); });
    }

    // ── 입고자/출고자 표시 순서(MES 관리자 지정) ──
    const INJ_ACTOR_ORDER_KEYS = { receiver: 'inj_wh_receiver_order', issuer: 'inj_wh_issuer_order' };
    let _injActorOrder = { receiver: [], issuer: [] };
    let _injActorOrderLoaded = false;

    async function _loadInjActorOrders() {
        try {
            const r = await Storage.getConfigValue(INJ_ACTOR_ORDER_KEYS.receiver);
            const i = await Storage.getConfigValue(INJ_ACTOR_ORDER_KEYS.issuer);
            _injActorOrder = {
                receiver: Array.isArray(r) ? r.map(String) : [],
                issuer: Array.isArray(i) ? i.map(String) : []
            };
        } catch (e) { /* 순서 없이 기본 정렬 */ }
        _injActorOrderLoaded = true;
    }

    function _applyInjActorOrder(users, kind) {
        const order = _injActorOrder[kind] || [];
        if (!order.length) return users;
        const rank = function(u) { const i = order.indexOf(u.id); return i < 0 ? 1e6 : i; };
        return users.map(function(u, i) { return { u: u, i: i }; })
            .sort(function(a, b) { return (rank(a.u) - rank(b.u)) || (a.i - b.i); })
            .map(function(x) { return x.u; });
    }

    function _injActorOrderBtnHtml(kind) {
        if (!_isAdminUser()) return '';
        return ' <button type="button" class="btn btn-sm btn-outline" style="padding:1px 8px;font-size:0.72rem;margin-left:6px;"' +
            ' onclick="InjectionWarehouseModule.openActorOrderEditor(\'' + kind + '\')">순서 설정</button>';
    }

    let _injOrderDraft = [];
    let _injOrderKind = 'receiver';
    async function openActorOrderEditor(kind) {
        if (!_isAdminUser()) { UIUtils.toast('MES 관리자만 순서를 정할 수 있습니다.', 'warning'); return; }
        _injOrderKind = kind === 'issuer' ? 'issuer' : 'receiver';
        await _loadInjActorOrders();
        const users = _injOrderKind === 'issuer' ? _getLogisticsWorkerUsers() : _getProductionWorkerUsers();
        _injOrderDraft = users.map(function(u) { return { id: u.id, name: u.name }; });
        const title = _injOrderKind === 'issuer' ? '출고자 표시 순서' : '입고자 표시 순서';
        const body = '<div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:8px;">▲▼로 순서를 바꾸고 저장하세요.</div><div id="injActorOrderList"></div>';
        const footer = '<button class="btn btn-secondary" onclick="UIUtils.closeChildModal ? UIUtils.closeChildModal() : UIUtils.closeModal()">취소</button>' +
            '<button class="btn btn-primary" onclick="InjectionWarehouseModule.saveActorOrder()">저장</button>';
        if (typeof UIUtils.showChildModal === 'function') UIUtils.showChildModal(title, body, footer, 'sm');
        else UIUtils.showModal(title, body, footer, 'sm');
        _renderInjActorOrderList();
    }

    function _renderInjActorOrderList() {
        const el = document.getElementById('injActorOrderList');
        if (!el) return;
        el.innerHTML = _injOrderDraft.map(function(u, i) {
            return '<div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-bottom:1px solid var(--border-color);">' +
                '<span style="width:22px;color:var(--text-muted);font-size:0.78rem;">' + (i + 1) + '</span>' +
                '<span style="flex:1;font-weight:600;">' + _escapeHtml(u.name) + '</span>' +
                '<button type="button" class="btn btn-sm btn-outline"' + (i === 0 ? ' disabled' : '') + ' onclick="InjectionWarehouseModule.moveActorOrder(' + i + ',-1)">▲</button>' +
                '<button type="button" class="btn btn-sm btn-outline"' + (i === _injOrderDraft.length - 1 ? ' disabled' : '') + ' onclick="InjectionWarehouseModule.moveActorOrder(' + i + ',1)">▼</button>' +
                '</div>';
        }).join('') || '<div style="color:var(--text-muted);">대상 사용자가 없습니다.</div>';
    }

    function moveActorOrder(i, d) {
        const j = i + d;
        if (j < 0 || j >= _injOrderDraft.length) return;
        const t = _injOrderDraft[i]; _injOrderDraft[i] = _injOrderDraft[j]; _injOrderDraft[j] = t;
        _renderInjActorOrderList();
    }

    async function saveActorOrder() {
        if (!_isAdminUser()) return;
        const ids = _injOrderDraft.map(function(u) { return u.id; });
        try {
            await Storage.setConfigValue(INJ_ACTOR_ORDER_KEYS[_injOrderKind], ids);
            _injActorOrder[_injOrderKind] = ids;
        } catch (e) {
            UIUtils.toast('순서 저장에 실패했습니다.', 'error');
            return;
        }
        if (typeof UIUtils.closeChildModal === 'function') UIUtils.closeChildModal(); else UIUtils.closeModal();
        _refillInjActorSelects();
        if (document.getElementById('injOutListupIssuer') && typeof renderOutgoingListup === 'function') renderOutgoingListup();
        UIUtils.toast('표시 순서를 저장했습니다.', 'success');
    }

    /** 열려 있는 입고자/출고자 드롭다운을 현재 순서로 다시 채우고, 선택값(없으면 로그인한 사용자)을 유지 */
    function _refillInjActorSelects() {
        const rcv = document.getElementById('addInvReceivedBy');
        if (rcv) {
            const cur = rcv.value;
            rcv.innerHTML = '<option value="">-- 선택 --</option>' + _buildProductionWorkerOptionHtml();
            if (cur) { _ensureActorOption(rcv); rcv.value = cur; }
        }
        const out = document.getElementById('addInvOutgoingBy');
        if (out) {
            const cur = out.value;
            out.innerHTML = '<option value="">-- 출고자 선택 --</option>' + _buildLogisticsWorkerOptionHtml();
            if (cur) out.value = cur;
        }
        if (rcv || out) _prefillActorSelect(rcv ? '입고' : '출고', true);
    }

    // 입고자(임의 입고) 후보 — 사출 창고에 입력 권한이 있는 사용자. 역할 이름(생산작업자 등)이 아니라
    // 역할별 접근 권한 설정을 따른다(입력 권한이 없는 사용자는 목록에서 빠진다).
    function _getProductionWorkerUsers() {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.canUserWritePage !== 'function' || typeof AuthModule.getUsers !== 'function') {
            return _applyInjActorOrder(_getUsersByRoles(['prod_worker']), 'receiver');
        }
        const list = (AuthModule.getUsers() || [])
            .filter(function(user) { return user && user.active !== false && AuthModule.canUserWritePage(user, 'injection-warehouse'); })
            .map(function(user) {
                return {
                    id: String(user.id || user.username || user.displayName || ''),
                    name: String(user.displayName || user.name || user.username || user.id || '')
                };
            })
            .filter(function(user) { return user.id && user.name; })
            .sort(function(a, b) { return a.name.localeCompare(b.name, 'ko'); });
        return _applyInjActorOrder(list, 'receiver');
    }

    // 순서(물류작업자 → 생산관리자)대로 역할별로 묶어서 반환한다.
    // _getUsersByRoles는 이름 가나다순으로만 섞어 역할 구분 없이 보여주므로 여기선 쓰지 않는다.
    function _getLogisticsWorkerUsers() {
        const seen = new Set();
        const result = [];
        _resolveOutgoingActorRoleKeys().forEach(function(roleKey) {
            _getUsersByRoles([roleKey]).forEach(function(u) {
                if (seen.has(u.id)) return;
                seen.add(u.id);
                result.push(u);
            });
        });
        return _applyInjActorOrder(result, 'issuer');
    }

    function _isValidOutgoingActor(actorId) {
        const id = String(actorId || '').trim();
        if (!id) return false;
        return _getLogisticsWorkerUsers().some(function(user) { return user.id === id; });
    }

    function _buildProductionWorkerOptionHtml() {
        return _getProductionWorkerUsers()
            .map(function(user) {
                return '<option value="' + user.id.replace(/"/g, '&quot;') + '">' + user.name + '</option>';
            })
            .join('');
    }

    function _buildLogisticsWorkerOptionHtml() {
        return _getLogisticsWorkerUsers()
            .map(function(user) {
                return '<option value="' + user.id.replace(/"/g, '&quot;') + '">' + user.name + '</option>';
            })
            .join('');
    }

    function _getCurrentActorId() {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.getCurrentUser !== 'function') return '';
        const user = AuthModule.getCurrentUser();
        if (!user) return '';
        return String(user.id || user.username || '').trim();
    }

    function _formatActorLabel(value) {
        const v = String(value || '').trim();
        if (!v) return '';
        if (typeof AuthModule !== 'undefined' && typeof AuthModule.getUsers === 'function') {
            const matched = (AuthModule.getUsers() || []).find(function(user) {
                return String(user.id || '') === v || String(user.username || '') === v;
            });
            if (matched) return String(matched.displayName || matched.username || v);
        }
        const current = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
            ? AuthModule.getCurrentUser() : null;
        if (current && (String(current.id) === v || String(current.username) === v)) {
            return String(current.displayName || current.username || v);
        }
        return v;
    }

    /** 입출고 기록의 정렬·표시용 일시 (date에 시각이 없으면 createdAt/updatedAt 복원) */
    function _txRecordStamp(d) {
        if (typeof InvCalc !== 'undefined' && typeof InvCalc.recordStamp === 'function') {
            const s = InvCalc.recordStamp(d);
            if (s) return String(s).slice(0, 16);
        }
        const raw = String((d && d.date) || '').trim();
        if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(raw)) return raw.slice(0, 16).replace('T', ' ');
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw + ' 00:00';
        return raw;
    }

    function _fmtTxDateCell(raw) {
        const stamp = String(raw || '').trim().replace('T', ' ');
        const sp = stamp.split(' ');
        const pp = (sp[0] || '').split('-');
        const tt = sp[1] ? sp[1].slice(0, 5) : '';
        if (pp.length !== 3) return raw ? String(raw) : '-';
        return '<span style="font-size:0.68rem;color:var(--text-muted);display:block;line-height:1;">' + pp[0] + '</span>' +
               '<span style="font-weight:600;white-space:nowrap;">' + pp[1] + '-' + pp[2] + '</span>' +
               (tt
                   ? '<span style="font-size:0.72rem;color:var(--text-secondary);display:block;line-height:1.4;font-weight:600;">' + tt + '</span>'
                   : '<span style="font-size:0.68rem;color:var(--text-muted);display:block;line-height:1.4;">--:--</span>');
    }

    function _buildInspDateContext() {
        const inspections = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];
        const inspDateMap = {};
        inspections.forEach(function(insp) {
            const lots = (insp.lots && insp.lots.length > 0)
                ? insp.lots
                : (insp.lotNo ? [{ lotNo: insp.lotNo }] : []);
            lots.forEach(function(lot) {
                if (lot.lotNo && insp.partName) {
                    const k = `${insp.partName}||${lot.lotNo}`;
                    if (!inspDateMap[k]) inspDateMap[k] = insp.date || '';
                }
            });
        });

        const inboundInspMap = {};
        (Storage.getAll(STORE) || []).forEach(function(r) {
            if (r.type === '출고' || !r.partName || !r.lotNo) return;
            const k = `${r.partName}||${r.lotNo}`;
            if (inboundInspMap[k]) return;
            const src = String(r.source || '');
            inboundInspMap[k] = {
                inspDate: r.inspDate || '',
                fromInsp: /수입검사/.test(src) || !!r.inspDate
            };
        });
        return { inspDateMap, inboundInspMap };
    }

    function _formatInspDateCell(d, isIncoming, inspDateMap, inboundInspMap) {
        const key = `${d.partName || ''}||${d.lotNo || ''}`;
        const fullDate = d.inspDate || inspDateMap[key] || (inboundInspMap[key] && inboundInspMap[key].inspDate) || '';
        if (fullDate) return _fmtTxDateCell(fullDate);

        if (isIncoming) {
            const src = String(d.source || '');
            const linkedInsp = /수입검사/.test(src) || !!d.inspDate;
            if (linkedInsp) {
                return '<span style="font-size:0.78rem;color:var(--accent-orange);font-weight:600;" title="수입검사 연동 건이나 검사일 미등록">미등록</span>';
            }
            return '<span style="font-size:0.78rem;color:var(--text-muted);" title="수입검사 없이 직접 입고">해당없음</span>';
        }

        const inbound = inboundInspMap[key];
        if (inbound && !inbound.fromInsp) {
            return '<span style="font-size:0.78rem;color:var(--text-muted);" title="수동 입고 LOT">해당없음</span>';
        }
        if (inbound && inbound.fromInsp) {
            return '<span style="font-size:0.78rem;color:var(--accent-orange);font-weight:600;" title="수입검사 연동 LOT이나 검사일 미연동">미연동</span>';
        }
        return '<span style="font-size:0.78rem;color:var(--text-muted);" title="연결된 수입검사 없음">-</span>';
    }

    /** 창고 입고 기록 → 연동 사출 수입검사 ID 조회 (실재하는 검사건만 반환) */
    function _findLinkedInspectionId(d) {
        if (!d) return '';
        // inspId 가 있어도 검사 기록이 삭제됐을 수 있다. 실재 확인 없이 그대로 반환하면
        // 경로 배지가 "열리지 않는 링크"가 되고, 검사 이력 없는 입고를 정상 건으로 오인한다.
        if (d.inspId) {
            const byId = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, String(d.inspId));
            if (byId) return String(d.inspId);
            // 삭제된 검사건 — 아래 LOT/검사일 매칭으로 대체 검사건을 찾고, 없으면 '' (링크 없음)
        }
        const partName = String(d.partName || '').trim();
        const lotNo = String(d.lotNo || '').trim();
        if (!partName || !lotNo) return '';

        const inspDateRaw = String(d.inspDate || '').trim();
        const inspDateKey = inspDateRaw.slice(0, 10);
        const carModel = String(d.carModel || '').trim();
        const color = String(d.color || '').trim();
        const inspections = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];

        function hasLot(insp) {
            const lots = (insp.lots && insp.lots.length)
                ? insp.lots
                : (insp.lotNo ? [{ lotNo: insp.lotNo }] : []);
            return lots.some(function(l) { return String(l.lotNo || '').trim() === lotNo; });
        }

        let candidates = inspections.filter(function(insp) {
            return String(insp.partName || '').trim() === partName && hasLot(insp);
        });
        if (!candidates.length) return '';

        if (inspDateKey) {
            const byDate = candidates.filter(function(insp) {
                return String(insp.date || '').slice(0, 10) === inspDateKey
                    || String(insp.date || '') === inspDateRaw;
            });
            if (byDate.length) candidates = byDate;
        }
        if (carModel) {
            const byCar = candidates.filter(function(insp) {
                return !insp.carModel || String(insp.carModel).trim() === carModel;
            });
            if (byCar.length) candidates = byCar;
        }
        if (color) {
            const byColor = candidates.filter(function(insp) {
                return !insp.color || String(insp.color).trim() === color;
            });
            if (byColor.length) candidates = byColor;
        }

        candidates.sort(function(a, b) {
            return String(b.date || '').localeCompare(String(a.date || ''));
        });
        return candidates[0] ? String(candidates[0].id) : '';
    }

    function openLinkedInspection(inspId) {
        const id = String(inspId || '').trim();
        if (!id) {
            UIUtils.toast('연결된 사출 수입검사가 없습니다.', 'warning');
            return;
        }
        if (typeof InjectionIncomingModule === 'undefined' || typeof InjectionIncomingModule.view !== 'function') {
            UIUtils.toast('사출 수입검사 모듈을 불러올 수 없습니다.', 'error');
            return;
        }
        const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, id);
        if (!insp) {
            UIUtils.toast('사출 수입검사 기록을 찾을 수 없습니다.', 'error');
            return;
        }
        UIUtils.closeModal();
        InjectionIncomingModule.view(id);
    }

    /** 수입검사 없이 먼저 입고된 창고 기록에, 나중에 등록된 수입검사를 수동으로 골라 연결한다.
     * 사출명·LOT번호가 같으면 화면은 이미 자동으로 연결해 보여주지만(_findLinkedInspectionId),
     * LOT 표기가 다르거나 검사건이 여러 건이라 자동 매칭이 애매할 때 사람이 직접 골라 붙이는 경로.
     * (주말 등 수입검사보다 입고가 먼저 필요했던 경우를 위한 사후 연결 기능)
     */
    function openLinkInspectionModal(id) {
        const d = Storage.getById(STORE, id);
        if (!d) { UIUtils.toast('기록을 찾을 수 없습니다.', 'error'); return; }
        const partName = String(d.partName || '').trim();
        const inspections = (Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [])
            .filter(function (insp) { return String(insp.partName || '').trim() === partName; })
            .sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });

        const lotText = (d.lots && d.lots.length)
            ? d.lots.map(function (l) { return (l.lotNo || '-') + ' (' + UIUtils.formatNumber(Number(l.qty) || 0) + ' EA)'; }).join(', ')
            : ((d.lotNo || '-') + ' (' + UIUtils.formatNumber(Number(d.quantity) || 0) + ' EA)');

        const rowsHtml = inspections.length
            ? inspections.slice(0, 30).map(function (insp) {
                const lots = (insp.lots && insp.lots.length) ? insp.lots : (insp.lotNo ? [{ lotNo: insp.lotNo, qty: insp.passQty }] : []);
                const inspLotText = lots.map(function (l) { return (l.lotNo || '-') + ' (' + UIUtils.formatNumber(Number(l.qty) || 0) + ' EA)'; }).join(', ');
                return '<tr style="cursor:pointer;" onmouseover="this.style.background=\'var(--bg-secondary)\'" onmouseout="this.style.background=\'\'"' +
                    ' onclick="InjectionWarehouseModule._confirmLinkInspection(\'' + id + '\',\'' + insp.id + '\')">' +
                    '<td style="padding:6px 8px;white-space:nowrap;">' + _escapeHtml(String(insp.date || '-').slice(0, 16)) + '</td>' +
                    '<td style="padding:6px 8px;white-space:nowrap;">' + _escapeHtml(insp.carModel || '-') + '</td>' +
                    '<td style="padding:6px 8px;white-space:nowrap;">' + _escapeHtml(insp.color || '-') + '</td>' +
                    '<td style="padding:6px 8px;font-family:monospace;font-size:0.82rem;">' + _escapeHtml(inspLotText || '-') + '</td>' +
                    '<td style="padding:6px 8px;text-align:center;"><button type="button" class="btn btn-sm btn-primary">연결</button></td>' +
                '</tr>';
            }).join('')
            : '<tr><td colspan="5" style="padding:16px;text-align:center;color:var(--text-muted);">품명 "' + _escapeHtml(partName) + '"의 수입검사 기록이 아직 없습니다.<br>수입검사를 먼저 등록한 뒤 다시 연결하세요.</td></tr>';

        UIUtils.showModal(
            '<span class="material-symbols-outlined" style="vertical-align:middle;color:var(--accent-blue);">link</span> 수입검사 연결',
            '<div style="margin-bottom:10px;padding:9px 12px;border-radius:8px;background:rgba(37,99,235,.06);border:1px solid rgba(37,99,235,.25);font-size:0.82rem;line-height:1.5;">' +
                '이 입고(<strong>' + _escapeHtml(d.carModel || '-') + ' / ' + _escapeHtml(partName || '-') + (d.color ? ' / ' + _escapeHtml(d.color) : '') + '</strong>, LOT ' +
                _escapeHtml(lotText) + ')와 연결할 수입검사를 아래에서 선택하세요.' +
            '</div>' +
            '<div style="max-height:360px;overflow-y:auto;border:1px solid var(--border-color);border-radius:8px;">' +
                '<table class="data-table" style="width:100%;margin:0;">' +
                    '<thead><tr>' +
                        '<th style="padding:6px 8px;">검사일</th><th style="padding:6px 8px;">차종</th><th style="padding:6px 8px;">컬러</th>' +
                        '<th style="padding:6px 8px;">LOT</th><th style="padding:6px 8px;"></th>' +
                    '</tr></thead>' +
                    '<tbody>' + rowsHtml + '</tbody>' +
                '</table>' +
            '</div>',
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>',
            '620px'
        );
    }

    /** 연결 대상 검사건 클릭 → 확인 후 연결 확정 (inspId·inspDate·inspLinkedManually 기록) */
    function _confirmLinkInspection(recordId, inspId) {
        const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId);
        const d = Storage.getById(STORE, recordId);
        if (!insp || !d) { UIUtils.toast('연결에 필요한 정보를 찾을 수 없습니다.', 'error'); return; }
        UIUtils.confirm(
            '이 입고 기록을 ' + _escapeHtml(String(insp.date || '-').slice(0, 16)) + ' 수입검사에 연결하시겠습니까?',
            async function () {
                await Storage.update(STORE, recordId, {
                    inspId: insp.id,
                    inspDate: insp.date || '',
                    inspLinkedManually: true
                });
                UIUtils.closeModal();
                UIUtils.toast('수입검사에 연결했습니다.', 'success');
                loadData();
            }
        );
    }

    function _inspDateLinkHtml(d, inspDateHtml) {
        const inspId = _findLinkedInspectionId(d);
        if (!inspId) {
            // 수입검사 연동 입고인데 검사 기록이 없으면(삭제 등) 날짜만 보여주면 정상 건으로 오해한다
            const fromInsp = /수입검사/.test(String((d && d.source) || '')) || !!(d && (d.inspDate || d.inspId));
            if (fromInsp && !/해당없음/.test(inspDateHtml)) {
                return `${inspDateHtml}
                    <span style="margin-left:6px;font-size:0.72rem;font-weight:700;color:var(--accent-red);"
                        title="연결된 수입검사 기록을 찾을 수 없습니다 (검사건 삭제 등)">⚠ 검사 이력 없음</span>`;
            }
            return inspDateHtml;
        }
        if (/해당없음/.test(inspDateHtml)) return inspDateHtml;
        return `<a href="javascript:void(0)"
            onclick="event.preventDefault();InjectionWarehouseModule.openLinkedInspection('${inspId}')"
            style="color:var(--accent-blue);text-decoration:underline;cursor:pointer;display:inline-block;"
            title="사출 수입검사 보기">${inspDateHtml}
            <span style="font-size:0.72rem;font-weight:600;margin-left:4px;white-space:nowrap;">보기</span>
        </a>`;
    }

    function _normalizePaintLine(line) {
        const s = String(line || '').trim();
        if (!s) return '';
        if (/도장[-\s]?B|\(B\)|B\s*라인|^B$/i.test(s) || s === '도장(B)') return '도장-B';
        if (/도장[-\s]?A|\(A\)|A\s*라인|^A$/i.test(s) || s === '도장(A)') return '도장-A';
        return s;
    }

    /** 제품 마스터 제조공정 → 도장-A/B 목록 */
    function _productPaintProcs(product) {
        if (!product) return [];
        return [product.process1, product.process2, product.process3, product.process4]
            .map(_normalizePaintLine)
            .filter(function (p) { return p === '도장-A' || p === '도장-B'; });
    }

    /** 사출 품명 → 연동 제품 마스터 목록 */
    function _productsForInjPart(carModel, partName, color) {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const mats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const mat = _findMatEntryForTile(mats, carModel, partName, color);
        const byId = {};

        function add(p) {
            if (p && p.id) byId[p.id] = p;
        }

        if (mat) {
            (mat.productIds || []).forEach(function (id) {
                add(Storage.getById(DB.STORES.PRODUCTS, id));
            });
            const names = [_normKeyStr(mat.mfgProductName), _normKeyStr(mat.mfgProductName2)].filter(Boolean);
            products.forEach(function (p) {
                if (_normKeyStr(p.carModel) !== _normKeyStr(carModel)) return;
                if (names.indexOf(_normKeyStr(p.partName)) >= 0) add(p);
            });
        }

        products.forEach(function (p) {
            if (_normKeyStr(p.carModel) === _normKeyStr(carModel)
                && _normKeyStr(p.partName) === _normKeyStr(partName)) {
                add(p);
            }
        });

        return Object.keys(byId).map(function (k) { return byId[k]; });
    }

    /**
     * 기초정보(제품 마스터 제조공정·도장A/B 컬러)로 도착 라인 자동 판정
     * - 도장-A만 → A / 도장-B만 → B
     * - 둘 다 있으면 paintColorA/B 와 사출 컬러 매칭
     * - 오늘 생산계획 line 폴백
     */
    /** 도장 단계 없이 사출 → 레이져로 바로 가는 제품인가 (예: A3 PA KNOB-ECALL) */
    function _hasDirectLaserRoute(product) {
        if (!product) return false;
        const procs = [product.process1, product.process2, product.process3, product.process4]
            .map(function (p) { return String(p || '').trim(); })
            .filter(Boolean);
        if (!procs.length) return false;
        const hasPaint = procs.some(function (p) {
            const n = _normalizePaintLine(p);
            return n === '도장-A' || n === '도장-B';
        });
        if (hasPaint) return false;
        return procs.some(function (p) { return /레이저|레이져/.test(p); });
    }

    function _inferPaintLineFromMaster(carModel, partName, color) {
        const prods = _productsForInjPart(carModel, partName, color);
        let voteA = 0;
        let voteB = 0;
        const colorStr = String(color || '').trim();

        prods.forEach(function (product) {
            const procs = [];
            _productPaintProcs(product).forEach(function (p) {
                if (procs.indexOf(p) < 0) procs.push(p);
            });
            const hasA = procs.indexOf('도장-A') >= 0;
            const hasB = procs.indexOf('도장-B') >= 0;
            if (hasA && !hasB) { voteA += 1; return; }
            if (hasB && !hasA) { voteB += 1; return; }
            if (hasA && hasB) {
                const cA = String(product.paintColorA || '').trim();
                const cB = String(product.paintColorB || '').trim();
                if (colorStr && cA && _colorsMatch(cA, colorStr)) { voteA += 2; return; }
                if (colorStr && cB && _colorsMatch(cB, colorStr)) { voteB += 2; return; }
                const base = String(product.color || '').trim();
                if (colorStr && base && _colorsMatch(base, colorStr)) {
                    // 기본 컬러만 있으면 A 우선(단일 라인 관례)
                    voteA += 1;
                    return;
                }
            }
        });

        if (voteB > voteA) return { line: '도장-B', source: '제품 마스터' };
        if (voteA > voteB) return { line: '도장-A', source: '제품 마스터' };

        // 도장 단계가 아예 없고 레이져로 바로 가는 구성이면(사출→레이져) 레이져를 목적지로 추정
        if (!voteA && !voteB && prods.length && prods.some(_hasDirectLaserRoute)) {
            return { line: '레이져', source: '제품 마스터(레이져 직행)' };
        }

        // 오늘 생산계획 라인 폴백
        try {
            const today = UIUtils.today ? UIUtils.today() : '';
            const plans = Storage.getAll(DB.STORES.PRODUCTION_PLANS) || [];
            const hit = plans.find(function (p) {
                if (!p || String(p.date || '').slice(0, 10) !== today) return false;
                if (_normKeyStr(p.carModel) !== _normKeyStr(carModel)) return false;
                const line = _normalizePaintLine(p.line);
                if (line !== '도장-A' && line !== '도장-B') return false;
                const pn = _normKeyStr(p.partName);
                return pn === _normKeyStr(partName)
                    || prods.some(function (pr) { return _normKeyStr(pr.partName) === pn; });
            });
            if (hit) {
                return { line: _normalizePaintLine(hit.line), source: '생산계획' };
            }
        } catch (e) { /* ignore */ }

        if (voteB && !voteA) return { line: '도장-B', source: '제품 마스터' };
        return { line: '도장-A', source: prods.length ? '제품 마스터' : '기본값' };
    }

    function _applyPaintLineRadio(radioName, line, hintElId) {
        const want = line === '도장-B' ? '도장-B' : (line === '레이져' ? '레이져' : '도장-A');
        document.querySelectorAll('input[name="' + radioName + '"]').forEach(function (el) {
            el.checked = el.value === want;
        });
        if (hintElId) {
            const hint = document.getElementById(hintElId);
            if (hint) {
                hint.textContent = '기초정보 기준 자동 선택: ' + want
                    + ' · 필요 시 변경 가능';
            }
        }
    }

    function _buildPaintWorkLineMap() {
        const map = {};
        (Storage.getAll(DB.STORES.PAINTING_WORK) || []).forEach(function(w) {
            if (w.id) map[w.id] = w.line || '';
        });
        return map;
    }

    /** 도장 투입 입고(refOutId) → 라인 맵 (출고 이력에 paintLine 없을 때 복원) */
    function _buildPaintLineFromInputMap() {
        const byOutId = {};
        const byKey = {};
        const store = DB.STORES.PAINTING_INPUT_INVENTORY;
        if (!store) return { byOutId: byOutId, byKey: byKey };
        (Storage.getAll(store) || []).forEach(function(r) {
            if (String(r.type || '') !== '입고') return;
            const line = _normalizePaintLine(r.paintLine || r.line);
            if (line !== '도장-A' && line !== '도장-B') return;
            if (r.refOutId) byOutId[String(r.refOutId)] = line;
            const day = String(r.date || '').slice(0, 10);
            const lot = String(r.lotNo || (r.lots && r.lots[0] && r.lots[0].lotNo) || '').trim();
            const key = [day, r.carModel || '', r.partName || '', r.color || '', lot].join('||');
            if (day) byKey[key] = line;
        });
        return { byOutId: byOutId, byKey: byKey };
    }

    function _resolveOutgoingPaintLine(d, workLineMap, inputMaps) {
        if (!d) return '';
        let paintLine = _normalizePaintLine(
            d.paintLine || d.line || d.paint_line || d.destinationLine || d.destLine || ''
        );
        if (paintLine === '도장-A' || paintLine === '도장-B') return paintLine;

        if (d.refWorkId && workLineMap && workLineMap[d.refWorkId]) {
            paintLine = _normalizePaintLine(workLineMap[d.refWorkId]);
            if (paintLine === '도장-A' || paintLine === '도장-B') return paintLine;
        }

        if (inputMaps && d.id && inputMaps.byOutId[String(d.id)]) {
            return inputMaps.byOutId[String(d.id)];
        }

        if (inputMaps && inputMaps.byKey) {
            const day = String(d.date || '').slice(0, 10);
            const lot = String(d.lotNo || (d.lots && d.lots[0] && d.lots[0].lotNo) || '').trim();
            const key = [day, d.carModel || '', d.partName || '', d.color || '', lot].join('||');
            if (inputMaps.byKey[key]) return inputMaps.byKey[key];
        }

        // 비고/출처에 도장-A/B 표기가 있으면 사용
        paintLine = _normalizePaintLine(String(d.note || '') + ' ' + String(d.source || ''));
        if (paintLine === '도장-A' || paintLine === '도장-B') return paintLine;
        return '';
    }

    function _outgoingActorLabel(d) {
        const direct = String(d.outgoingByName || '').trim();
        if (direct) return direct;
        return _formatActorLabel(d.outgoingBy || d.processedBy || '');
    }

    function _outgoingTypeHtml(d, workLineMap, inputMaps) {
        const src = String(d.source || '').trim();
        const paintLine = _resolveOutgoingPaintLine(d, workLineMap, inputMaps);

        // 생산출고(도장 투입) → 유형을 도장-A / 도장-B로 표시
        if (paintLine === '도장-A' || paintLine === '도장-B') {
            const bg = paintLine === '도장-B' ? '#ffedd5' : '#ede9fe';
            const fg = paintLine === '도장-B' ? '#c2410c' : '#6d28d9';
            const br = paintLine === '도장-B' ? '#fdba74' : '#c4b5fd';
            return `<span style="display:inline-block;font-size:0.78rem;background:${bg};color:${fg};border:1px solid ${br};padding:2px 10px;border-radius:10px;font-weight:800;letter-spacing:-0.02em;">${paintLine}</span>`;
        }

        let detailBadge = '';
        if (d.outgoingType === '반출') {
            detailBadge = `<span style="margin-left:4px;font-size:0.72rem;background:#fef3c7;color:#b45309;border:1px solid #fcd34d;padding:1px 7px;border-radius:10px;font-weight:700;">반출</span>`;
        } else if (d.outgoingType === '외주처') {
            detailBadge = `<span style="margin-left:4px;font-size:0.72rem;background:#ccfbf1;color:#0f766e;border:1px solid #5eead4;padding:1px 7px;border-radius:10px;font-weight:700;">외주 · ${_escapeHtml(d.outsourcingName || '-')}</span>`;
        } else if (d.outgoingType === '생산출고' || src === '도장 작업 출고' || src === '사출 창고 생산출고') {
            detailBadge = `<span style="margin-left:4px;font-size:0.72rem;background:#ede9fe;color:#7c3aed;border:1px solid #c4b5fd;padding:1px 7px;border-radius:10px;font-weight:700;">생산출고</span>`;
        } else if (src === '도장 입고') {
            detailBadge = `<span style="margin-left:4px;font-size:0.72rem;background:#dbeafe;color:#2563eb;border:1px solid #93c5fd;padding:1px 7px;border-radius:10px;font-weight:700;">도장입고</span>`;
        }

        return `${UIUtils.badge('출고', 'danger')}${detailBadge}`;
    }

    function _actorFieldsForRecord(type) {
        const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
            ? AuthModule.getCurrentUser() : null;
        const actorId = _getCurrentActorId();
        const label = user
            ? String(user.displayName || user.name || user.username || actorId || '')
            : '';
        if (type === '출고') {
            if (actorId) return { outgoingBy: actorId };
            if (label) return { outgoingBy: label };
            return {};
        }
        if (actorId) return { receivedBy: actorId };
        if (label) return { receivedBy: label };
        return {};
    }

    /**
     * 입고 처리 담당 확인 — 로그인 세션이 없으면 입고를 막는다.
     * 이 앱은 비로그인 상태에서도 화면 조작이 가능하고 Storage 쓰기도 열려 있어,
     * 담당 정보 없이 재고가 늘어나는 기록이 만들어질 수 있었다(추적 불가).
     */
    function _requireInboundActor(actionLabel) {
        const fields = _actorFieldsForRecord('입고');
        if (!fields.receivedBy) {
            UIUtils.toast(`로그인 후 ${actionLabel || '입고 처리'}를 진행하세요. 담당 없이 재고를 늘릴 수 없습니다.`, 'warning');
            return null;
        }
        return fields;
    }

    function _getResetActorFields() {
        const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
            ? AuthModule.getCurrentUser() : null;
        const actorId = _getCurrentActorId();
        const displayName = user
            ? String(user.displayName || user.name || user.username || '관리자')
            : '관리자';
        return {
            receivedBy: actorId || displayName,
            resetBy: displayName,
            resetById: actorId || '',
            resetAt: new Date().toISOString()
        };
    }

    // ── 수량 보정 → 생산관리자 통보 (선택형) ────────────────────────────
    function _getProdManagerUsers() {
        try {
            if (typeof AuthModule === 'undefined' || typeof AuthModule.getUsers !== 'function') return [];
            return (AuthModule.getUsers() || [])
                .filter(function(u) { return u && u.active !== false && u.role === 'prod_manager'; })
                .map(function(u) { return { id: String(u.id || ''), name: String(u.displayName || u.username || u.id || '') }; });
        } catch (e) { return []; }
    }

    function _buildAdjustNotifyHtml(prefix) {
        const users = _getProdManagerUsers();
        if (!users.length) return '';
        const checks = users.map(function(u) {
            const checked = (typeof AuthModule !== 'undefined' && AuthModule.shouldPrecheckProdNotify)
                ? AuthModule.shouldPrecheckProdNotify(u.id, { defaultChecked: true })
                : true;
            return `<label style="display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid rgba(220,38,38,0.18);border-radius:6px;background:var(--bg-primary);font-size:0.8rem;cursor:pointer;">
                <input type="checkbox" class="${prefix}-notify-user" value="${_escapeHtml(u.id)}"${checked ? ' checked' : ''} style="width:14px;height:14px;accent-color:#dc2626;">
                ${_escapeHtml(u.name)}
            </label>`;
        }).join('');
        return `
            <div style="margin-top:14px;padding:12px;border:1px solid rgba(220,38,38,0.25);border-radius:8px;background:rgba(220,38,38,0.03);">
                <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;font-weight:700;color:#dc2626;cursor:pointer;">
                    <input type="checkbox" id="${prefix}NotifyEnable" checked
                        onchange="document.getElementById('${prefix}NotifyUserWrap').style.display=this.checked?'grid':'none';">
                    생산관리자에게 해당 사항을 전달합니다.
                </label>
                <div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">선택한 담당자는 저장되어 다음에도 미리 선택됩니다.</div>
                <div id="${prefix}NotifyUserWrap" style="margin-top:8px;display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:6px;">
                    ${checks}
                </div>
            </div>`;
    }

    function _sendAdjustNotify(prefix, opts) {
        try {
            if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return;
            const enableEl = document.getElementById(prefix + 'NotifyEnable');
            if (!enableEl || !enableEl.checked) return;
            const userIds = Array.from(document.querySelectorAll('.' + prefix + '-notify-user:checked'))
                .map(function(el) { return String(el.value || '').trim(); })
                .filter(Boolean);
            userIds.forEach(function(userId) {
                AuthModule.sendInternalMessage({
                    targetType: 'user',
                    targetId: userId,
                    title: opts.title,
                    body: opts.body,
                    category: opts.category || 'injection-warehouse',
                    priority: opts.priority || 'high'
                });
            });
            if (typeof AuthModule.saveProdNotifyRecipients === 'function') {
                AuthModule.saveProdNotifyRecipients(userIds);
            }
        } catch (e) {
            console.warn('[InjectionWarehouseModule] 생산관리자 통보 실패:', e);
        }
    }

    function _formatResetHistoryDetail(d) {
        const parts = [];
        if (d.resetReason) parts.push(String(d.resetReason).trim());
        if (d.stockBefore != null) {
            const after = d.stockAfterTarget != null ? d.stockAfterTarget : 0;
            parts.push(`${UIUtils.formatNumber(d.stockBefore)} EA → ${UIUtils.formatNumber(after)} EA`);
        }
        const who = d.resetBy || _formatActorLabel(d.receivedBy || '');
        if (who) parts.push('처리: ' + who);
        if (d.resetAt) parts.push(String(d.resetAt).slice(0, 16).replace('T', ' '));
        return parts.join(' · ') || '재고 오류 보정 입고';
    }

    function _isStockErrorResetRecord(d) {
        return !!(d && (d.isStockErrorReset || d.resetAction === 'stock_error_reset' || /재고 오류 초기화/.test(String(d.source || ''))));
    }

    /** 현재고 확정(재고 기준점) — 이 시점 이후 입출고만 재고·LOT 계산에 사용 */
    function _isStockBaselineRecord(d) {
        return !!(d && (d.isStockBaseline || d.baselineAction === 'stock_baseline' || /현재고 확정/.test(String(d.source || ''))));
    }

    /** 재고실사 보정 — 실사수량이 장부수량보다 많아 생긴 차이만큼 넣은 입고.
     *  수입검사 합격수량과 비교하는 "초과 입고"가 아니다 — 실물을 센 결과다. */
    function _isStockCountAdjustmentRecord(d) {
        return !!(d && (d.isStockCountAdjustment || /재고실사 보정/.test(String(d.source || ''))));
    }

    /** 도장현장 반납 입고 — 이미 출고한 재고를 창고로 되돌린 건.
     *  수입검사 합격수량과 비교하는 "초과 입고"가 아니다.
     *  예: 검사 1000 → 현장 출고 500 → 사용 300·반납 200 이면 창고는 700 (1000−500+200). */
    function _isSiteReturnInbound(d) {
        if (!d || d.type === '출고') return false;
        if (d.refReturnId || d.isSiteReturn) return true;
        const src = String(d.source || '').trim();
        return src === '도장현장 반납' || src === '도장현장 반납 입고' || src === '현장 반납';
    }

    function _findLatestStockBaseline(records) {
        const list = (records || []).filter(_isStockBaselineRecord);
        if (!list.length) return null;
        return list.slice().sort(function (a, b) {
            return InvCalc.recordStamp(a).localeCompare(InvCalc.recordStamp(b))
                || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
                || String(a.id || '').localeCompare(String(b.id || ''));
        }).pop();
    }

    /**
     * 재고·LOT 계산용 원장.
     * 최신 「현재고 확정」이 있으면 그 기록 + 확정 시각 이후 이동만 재생한다.
     * 입고/출고 이력 탭은 전체 원장을 그대로 쓰므로 이 함수를 쓰지 않는다.
     */
    function _recordsForStockCalc(records) {
        const all = records || [];
        const baseline = _findLatestStockBaseline(all);
        if (!baseline) return all.slice();

        const cut = InvCalc.recordStamp(baseline);
        const cutCreated = String(baseline.createdAt || '');
        const cutId = String(baseline.id || '');
        const after = all.filter(function (r) {
            if (!r || r === baseline) return false;
            if (_isStockBaselineRecord(r)) return false;
            const s = InvCalc.recordStamp(r);
            if (s > cut) return true;
            if (s < cut) return false;
            const c = String(r.createdAt || '');
            if (cutCreated && c) {
                if (c > cutCreated) return true;
                if (c < cutCreated) return false;
            }
            if (cutId && r.id) return String(r.id) > cutId;
            return false;
        });
        return [baseline].concat(after);
    }

    function _isUnmatchedActionRecord(d) {
        return !!(d && (d.unmatchedAction === 'clear' || d.unmatchedAction === 'absorb'));
    }

    /** 재고 수량 표시 — formatNumber(0)==='-' 이므로 0도 숫자로 보여준다 */
    function _fmtStockQty(n) {
        if (n == null || n === '') return '-';
        const num = Number(n);
        if (isNaN(num)) return String(n);
        return num.toLocaleString('ko-KR');
    }

    function _ensureActorOption(selectEl) {
        if (!selectEl) return;
        const actorId = _getCurrentActorId();
        if (!actorId) return;
        const exists = Array.from(selectEl.options).some(function(opt) { return opt.value === actorId; });
        if (exists) return;
        const current = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
            ? AuthModule.getCurrentUser() : null;
        const label = current
            ? String(current.displayName || current.username || actorId)
            : actorId;
        const opt = document.createElement('option');
        opt.value = actorId;
        opt.textContent = label;
        selectEl.appendChild(opt);
    }

    function _prefillActorSelect(type, keepIfSet) {
        const actorId = _getCurrentActorId();
        if (!actorId) return;
        const sel = document.getElementById(type === '입고' ? 'addInvReceivedBy' : 'addInvOutgoingBy');
        if (!sel) return;
        if (keepIfSet && sel.value) return;
        if (type === '출고') {
            if (!_isValidOutgoingActor(actorId)) return;
        } else {
            _ensureActorOption(sel);
        }
        sel.value = actorId;
    }

    function _formatDeductionSummary(deductions) {
        if (!deductions || !deductions.length) return '';
        return deductions.map(function(d) {
            if (d.lotNo === InvCalc.UNMATCHED) return '자동 리셋 ' + UIUtils.formatNumber(d.qty);
            return d.lotNo + ' −' + UIUtils.formatNumber(d.qty);
        }).join(', ');
    }

    function _enrichStockSnapshot(record) {
        const siblings = (Storage.getAll(STORE) || []).filter(function(d) {
            return d.carModel === record.carModel &&
                d.partName === record.partName &&
                (d.color || '') === (record.color || '');
        });
        const step = InvCalc.replaySteps(siblings.concat([record])).find(function(s) { return s.rec === record; });
        if (!step) return record;
        record.stockBefore = step.stockBefore;
        record.stockAfter = step.stockAfter;
        record.unmatchedAfter = step.unmatchedAfter;
        if (step.deductions && step.deductions.length) {
            record.deductionSummary = _formatDeductionSummary(step.deductions);
        }
        return record;
    }

    /** LOT 번호 없이("무표기") 입고되는 건을 막는다. 같은 차종·품명·컬러의 다른 무표기 건과
     *  하나의 재고 버킷(InvCalc)으로 묶여 FIFO 잔량 계산이 서로 뒤섞이는 사고 — 도장현장
     *  쪽에서 실제로 겪었다(방금 도착한 자재인데 무관한 과거 무표기 출고에 흡수돼 "잔량 0"으로
     *  보임) — 를 창고 입고 단계에서 원천적으로 막는다. 출고(type:'출고')는 손대지 않는다:
     *  출고는 항상 기존 LOT을 지정해서 나가야 하므로 새 LOT을 만들어 붙이면 오히려
     *  차감 대상을 못 찾게 만든다. */
    function _ensureUniqueLotOnInbound(record) {
        if (!record || record.type !== '입고') return record;
        const day = String(record.date || (UIUtils.today ? UIUtils.today() : '') || '').slice(0, 10).replace(/-/g, '').slice(2) || '000000';
        let seq = 0;
        function freshLot() {
            seq++;
            return 'DT' + day + Date.now().toString().slice(-5) + (seq > 1 ? '-' + seq : '');
        }
        if (Array.isArray(record.lots) && record.lots.length) {
            record.lots = record.lots.map(function (l) {
                let lotNo = String((l && l.lotNo) || '').trim();
                if (!lotNo || lotNo === '무표기') lotNo = freshLot();
                return { lotNo: lotNo, qty: Number(l && l.qty) || 0 };
            });
            record.lotNo = record.lots[0].lotNo;
        } else {
            let lotNo = String(record.lotNo || '').trim();
            if (!lotNo || lotNo === '무표기') {
                lotNo = freshLot();
                record.lotNo = lotNo;
                record.lots = [{ lotNo: lotNo, qty: Number(record.quantity) || 0 }];
            }
        }
        return record;
    }

    async function _addInventoryRecord(record) {
        _assertSiteReturnInjColor(record);
        _ensureUniqueLotOnInbound(record);
        _stampInspPassQty(record);
        _enrichStockSnapshot(record);
        return Storage.add(STORE, record);
    }

    /** 반납은 사출 자재의 반납 — 사출자재 마스터에 이 품목이 있으면 마스터 컬러로만 입고한다.
     *  어느 경로로 들어오든 여기서 마지막으로 막는다(도장 컬러 G.B 반납이 CROM 재고에 안 잡힌 사례). */
    function _assertSiteReturnInjColor(record) {
        if (!_isSiteReturnInbound(record)) return;
        const mats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const hasMaster = mats.some(function (m) {
            return _normKeyStr(m.carModel) === _normKeyStr(record.carModel) &&
                _normKeyStr(m.injPartName || m.partName) === _normKeyStr(record.partName);
        });
        if (!hasMaster || _recordMatchesMaster(record, mats)) return;
        throw new Error('반납 컬러 「' + (record.color || '없음') + '」는 사출자재 마스터의 컬러('
            + _knownColorsFor(record.carModel, record.partName).join(', ') + ')가 아닙니다. 반납은 사출 컬러로만 입고할 수 있습니다.');
    }

    /** 사출 창고에 들어간 반납 입고 중 사출자재 마스터 컬러가 아닌 건 — 별개 품목으로 쌓여 재고에 안 잡힌다 */
    function _siteReturnColorMismatchRecords(materials, data) {
        const mats = materials || Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        return (data || Storage.getAll(STORE) || []).filter(function (d) {
            if (!_isSiteReturnInbound(d)) return false;
            const hasMaster = mats.some(function (m) {
                return _normKeyStr(m.carModel) === _normKeyStr(d.carModel) &&
                    _normKeyStr(m.injPartName || m.partName) === _normKeyStr(d.partName);
            });
            return hasMaster && !_recordMatchesMaster(d, mats);
        });
    }

    /** 수입검사 연동 입고에 합격수량을 스냅샷으로 남긴다. 검사 기록이 나중에 지워져도 대조할 수 있다. */
    function _stampInspPassQty(record) {
        if (!record || record.type === '출고') return;
        if (_lotNum(record.inspPassQty) > 0) return;
        const inspId = String(record.inspId || '').trim();
        if (!inspId) return;
        const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId);
        if (!insp) return;
        const qty = _inspLotsQtyFor(insp, _inboundLotNos(record));
        if (qty > 0) record.inspPassQty = qty;
    }

    /**
     * 입고 기록의 수입검사 일시 — 기록에 박힌 inspDate 우선, 없으면 연동 검사건에서 조회.
     * 창고 입고 일시(= 입고 처리한 시각)와 검사 일시는 며칠씩 차이날 수 있어, 이력에서
     * 둘을 함께 보여주지 않으면 "검사 이력이 없다"고 오해하게 된다.
     */
    function _inspDateTextFor(d) {
        if (!d || d.type === '출고') return '';
        let raw = String(d.inspDate || '').trim();
        if (!raw) {
            const inspId = _findLinkedInspectionId(d);
            const insp = inspId ? Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId) : null;
            raw = insp ? String(insp.date || '').trim() : '';
        }
        return raw ? raw.replace('T', ' ').slice(0, 16) : '';
    }

    function _inboundLotNos(d) {
        if (Array.isArray(d && d.lots) && d.lots.length) {
            return d.lots.map(function(l) { return String(l.lotNo || '').trim(); }).filter(Boolean);
        }
        const lotNo = String((d && d.lotNo) || '').trim();
        return lotNo ? [lotNo] : [];
    }

    function _inspLotsQtyFor(insp, lotNos) {
        if (!insp) return 0;
        const want = {};
        (lotNos || []).forEach(function(n) { if (n) want[String(n)] = true; });
        const lots = (insp.lots && insp.lots.length)
            ? insp.lots
            : (insp.lotNo ? [{ lotNo: insp.lotNo, qty: insp.passQty }] : []);
        let sum = 0;
        let matched = false;
        lots.forEach(function(l) {
            const n = String(l.lotNo || '').trim();
            if (!n || !want[n]) return;
            matched = true;
            sum += _lotNum(l.qty);
        });
        if (matched) return sum;
        if (lotNos && lotNos.length && _lotNum(insp.passQty) > 0 && lots.length === 0) {
            return _lotNum(insp.passQty);
        }
        return 0;
    }

    function _inspLinkedAdjustOutQty(d) {
        const inspId = String((d && d.inspId) || '').trim();
        if (!inspId) return 0;
        const want = {};
        _inboundLotNos(d).forEach(function (n) { if (n) want[String(n)] = true; });
        if (!Object.keys(want).length) return 0;
        let sum = 0;
        (Storage.getAll(STORE) || []).forEach(function (x) {
            if (!x || x.type !== '출고') return;
            if (String(x.inspId || '') !== inspId) return;
            if (String(x.source || '') !== '재고 수정 보정') return;
            _inboundLotList(x).forEach(function (l) {
                if (!want[String(l.lotNo || '')]) return;
                sum += Number(l.qty) || 0;
            });
        });
        return sum;
    }

    /**
     * 입고 수량 ↔ 수입검사 합격수량 대조.
     * 입고경로가 수입검사일 때만 비교한다. 분할 입고는 이 건 수량이 합격수량보다 작아도 정상이다.
     */
    function _inspQtyMatchForInbound(d) {
        const inboundQtyRaw = (typeof InvCalc !== 'undefined' && InvCalc.qtyOf)
            ? (InvCalc.qtyOf(d) || _lotNum(d && d.quantity))
            : _lotNum(d && d.quantity);
        const adjustOut = _inspLinkedAdjustOutQty(d);
        const inboundQty = Math.max(0, inboundQtyRaw - adjustOut);
        const na = {
            status: 'na', label: '-', color: 'var(--text-muted)',
            inboundQty: inboundQty, inspQty: 0, inspId: '', title: '수입검사 경로가 아님'
        };
        if (!d || d.type === '출고') return na;
        if (_isStockBaselineRecord(d) || _isStockErrorResetRecord(d) || _isSiteReturnInbound(d)) return na;
        const route = _invRoute(d);
        const fromInsp = route.label === '수입검사' || route.label === '수입검사 없음';
        if (!fromInsp) return na;

        const inspId = _findLinkedInspectionId(d);
        const insp = inspId ? Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId) : null;
        let inspQty = insp ? _inspLotsQtyFor(insp, _inboundLotNos(d)) : 0;
        if (!inspQty) inspQty = _lotNum(d.inspPassQty);

        if (!insp) {
            return {
                status: 'missing', label: '미연동', color: '#dc2626',
                inboundQty: inboundQty, inspQty: inspQty, inspId: '',
                title: inspQty
                    ? ('검사 기록 없음 · 입고 당시 합격수량 ' + UIUtils.formatNumber(inspQty) + ' EA')
                    : '연결된 수입검사 기록을 찾을 수 없습니다'
            };
        }
        if (inspQty <= 0) {
            return {
                status: 'missing', label: '수량없음', color: '#b45309',
                inboundQty: inboundQty, inspQty: 0, inspId: inspId,
                title: '연동된 수입검사에서 해당 LOT 합격수량을 찾을 수 없습니다'
            };
        }
        if (inboundQty === inspQty) {
            return {
                status: 'match', label: '일치', color: '#16a34a',
                inboundQty: inboundQty, inspQty: inspQty, inspId: inspId,
                title: '입고수량 = 검사 합격수량'
                    + (adjustOut > 0 ? (' (입고 ' + UIUtils.formatNumber(inboundQtyRaw)
                        + ' − 검사수정 보정 ' + UIUtils.formatNumber(adjustOut) + ')') : '')
            };
        }
        if (inboundQty > inspQty) {
            return {
                status: 'excess', label: '초과', color: '#dc2626',
                inboundQty: inboundQty, inspQty: inspQty, inspId: inspId,
                title: '입고 ' + UIUtils.formatNumber(inboundQty) + ' EA > 검사 합격 '
                    + UIUtils.formatNumber(inspQty) + ' EA'
                    + (adjustOut > 0 ? (' (원입고 ' + UIUtils.formatNumber(inboundQtyRaw)
                        + ' − 보정 ' + UIUtils.formatNumber(adjustOut) + ')') : '')
            };
        }
        return {
            status: 'partial', label: '분할', color: '#2563eb',
            inboundQty: inboundQty, inspQty: inspQty, inspId: inspId,
            title: '이 건 입고 ' + UIUtils.formatNumber(inboundQty) + ' EA < 검사 합격 '
                + UIUtils.formatNumber(inspQty) + ' EA (분할 입고)'
        };
    }

    function _inspQtyCellHtml(match) {
        if (!match || match.status === 'na') {
            return '<span style="color:var(--text-muted);">-</span>';
        }
        if (!match.inspQty) {
            return '<span style="color:var(--accent-red);font-weight:700;">-</span>';
        }
        return UIUtils.formatNumber(match.inspQty);
    }

    function _inspMatchBadgeHtml(match) {
        if (!match || match.status === 'na') {
            return '<span style="color:var(--text-muted);">-</span>';
        }
        return '<span style="font-size:0.75rem;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap;'
            + 'border:1px solid ' + match.color + '44;background:' + match.color + '12;color:' + match.color + ';"'
            + ' title="' + _escapeHtml(match.title || match.label) + '">' + match.label + '</span>';
    }

    function _renderInvHistoryRow(step, isLast, showActions) {
        const d = step.rec;
        const isOut = d.type === '출고';
        const isReset = _isStockErrorResetRecord(d);
        const isBaseline = _isStockBaselineRecord(d);
        const isUnmatchedAct = _isUnmatchedActionRecord(d);
        const route = _invRoute(d);
        const lotText = isUnmatchedAct
            ? '—'
            : _lotBreakdownHtml(d);
        const qty = isUnmatchedAct
            ? (Number(d.quantity) || 0)
            : InvCalc.qtyOf(d);
        const who = d.resetBy || _formatActorLabel(d.receivedBy || d.outgoingBy || '');
        const stockBefore = step.stockBefore;
        const stockAfter = step.stockAfter;
        const unmatchedAfter = step.unmatchedAfter;
        const dedTitle = step.deductions ? _formatDeductionSummary(step.deductions) : (d.deductionSummary || '');
        const beforeColor = stockBefore < 0 ? 'var(--accent-red)' : (stockBefore === 0 ? 'var(--text-muted)' : 'var(--accent-blue)');
        const afterColor = stockAfter < 0 ? 'var(--accent-red)' : (stockAfter === 0 ? 'var(--text-muted)' : 'var(--accent-blue)');
        const typeBadge = isUnmatchedAct
            ? `<span style="font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:999px;
                background:rgba(180,83,9,.12);color:#b45309;">보정</span>
               <span style="margin-left:4px;font-size:0.65rem;font-weight:700;background:${d.unmatchedAction === 'absorb' ? '#b45309' : '#0369a1'};color:#fff;padding:1px 6px;border-radius:10px;">
                 ${d.unmatchedAction === 'absorb' ? '미차감 반영' : '미차감 리셋'}
               </span>`
            : (isBaseline
                ? `<span style="font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:999px;
                    background:rgba(15,118,110,.12);color:#0f766e;">기준</span>
                   <span style="margin-left:4px;font-size:0.65rem;font-weight:700;background:#0f766e;color:#fff;padding:1px 6px;border-radius:10px;">현재고 확정</span>`
                : `<span style="font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:999px;
                background:${isOut ? 'rgba(220,38,38,.10)' : 'rgba(22,163,74,.10)'};
                color:${isOut ? '#dc2626' : '#16a34a'};">${isOut ? '출고' : '입고'}</span>
               ${isReset ? `<span style="margin-left:4px;font-size:0.65rem;font-weight:700;background:#dc2626;color:#fff;padding:1px 6px;border-radius:10px;">재고오류 초기화</span>` : ''}`);
        const qtyMatch = (!isOut && !isUnmatchedAct && !isBaseline) ? _inspQtyMatchForInbound(d) : null;
        const qtyHtml = isUnmatchedAct
            ? `<span style="color:#b45309;">${UIUtils.formatNumber(qty)}</span>
               <div style="font-size:0.65rem;color:var(--text-muted);font-weight:600;">미차감 처리</div>`
            : (isBaseline
                ? `<span style="color:#0f766e;">${UIUtils.formatNumber(qty)}</span>
                   <div style="font-size:0.65rem;color:var(--text-muted);font-weight:600;">잔량 확정(가산 아님)</div>`
                : `${isOut ? '−' : '+'}${UIUtils.formatNumber(qty)}`
                    + (qtyMatch && qtyMatch.status !== 'na'
                        ? `<div style="font-size:0.65rem;font-weight:700;color:${qtyMatch.color};margin-top:2px;"
                               title="${_escapeHtml(qtyMatch.title || '')}">검사 ${qtyMatch.inspQty ? UIUtils.formatNumber(qtyMatch.inspQty) : '-'} · ${qtyMatch.label}</div>`
                        : ''));
        const rowBg = isLast
            ? ' style="background:rgba(37,99,235,.05);"'
            : (isUnmatchedAct ? ' style="background:rgba(180,83,9,.06);"'
                : (isBaseline ? ' style="background:rgba(15,118,110,.06);"'
                : (isReset ? ' style="background:rgba(220,38,38,.05);"' : '')));
        // 일시 열 = 창고 입출고 일시. 수입검사 연동 입고는 검사 일시를 아랫줄에 함께 보여준다.
        const stampText = InvCalc.normDate(d.date).stamp || (d.date || '-');
        const stampLabel = isUnmatchedAct ? '창고 보정' : (isBaseline ? '현재고 확정' : (isOut ? '창고 출고' : '창고 입고'));
        const inspText = _inspDateTextFor(d);
        let inspLine = '';
        if (route.label === '수입검사') {
            inspLine = `<div style="font-size:0.68rem;color:#2563eb;font-weight:600;margin-top:2px;">
                    수입검사 ${_escapeHtml(inspText || '일시 미등록')}</div>`;
        } else if (route.label === '수입검사 없음') {
            inspLine = `<div style="font-size:0.68rem;color:var(--accent-red);font-weight:700;margin-top:2px;"
                    title="연결된 수입검사 기록을 찾을 수 없습니다">
                    수입검사 ${inspText ? _escapeHtml(inspText) + ' · 이력 없음' : '이력 없음'}</div>`;
        } else if (route.label === '현장 반납') {
            inspLine = `<div style="font-size:0.68rem;color:#059669;font-weight:600;margin-top:2px;">출고분 재입고 (검사 입고 아님)</div>`;
        }
        // 현재고 확정(기준점)은 잘못 확정된 경우 되돌릴 방법이 없었다 — 관리자에 한해 수정/삭제 제공.
        // 일반 입출고 행도 중복 등록(예: 반납 입고 이중 처리) 정리를 위해 관리자에게만 삭제를 열어둔다.
        const actionsHtml = !showActions ? '' : (isBaseline
            ? `<div style="display:flex;gap:4px;flex-wrap:nowrap;">
                <button class="btn btn-sm btn-outline" style="padding:2px 8px;font-size:0.72rem;white-space:nowrap;"
                    onclick="InjectionWarehouseModule.openEditBaselineModal('${d.id}')">수정</button>
                <button class="btn btn-sm btn-outline" style="padding:2px 8px;font-size:0.72rem;white-space:nowrap;color:#dc2626;border-color:#fca5a5;"
                    onclick="InjectionWarehouseModule.deleteBaselineRecord('${d.id}')">삭제</button>
               </div>`
            : `<button class="btn btn-sm btn-outline" style="padding:2px 8px;font-size:0.72rem;white-space:nowrap;color:#dc2626;border-color:#fca5a5;"
                    onclick="InjectionWarehouseModule.deleteInventoryRecord('${d.id}')">삭제</button>`);
        return `
            <tr${rowBg}>
                <td style="white-space:nowrap;font-size:0.8rem;">
                    <div>${stampText}</div>
                    <div style="font-size:0.66rem;color:var(--text-muted);margin-top:1px;">${stampLabel} 일시</div>
                    ${inspLine}
                </td>
                <td style="white-space:nowrap;">${typeBadge}</td>
                <td style="white-space:nowrap;">
                    ${_renderRouteBadge(d, route)}
                    <div style="font-size:0.68rem;color:var(--text-muted);margin-top:2px;max-width:220px;
                        white-space:normal;line-height:1.35;" title="${_escapeHtml(String(route.detail || ''))}">${_escapeHtml(String(route.detail || ''))}</div>
                </td>
                <td style="font-size:0.8rem;">${lotText}</td>
                <td style="text-align:right;font-weight:600;color:${isUnmatchedAct ? '#b45309' : (isBaseline ? '#0f766e' : (isOut ? 'var(--accent-red)' : 'var(--accent-green)'))};">
                    ${qtyHtml}
                </td>
                <td style="text-align:right;font-weight:700;color:${beforeColor};white-space:nowrap;">
                    ${stockBefore != null ? _fmtStockQty(stockBefore) : '-'}
                </td>
                <td style="text-align:right;white-space:nowrap;"${dedTitle ? ` title="${dedTitle.replace(/"/g, '&quot;')}"` : ''}>
                    <div style="font-weight:700;color:${afterColor};">${stockAfter != null ? _fmtStockQty(stockAfter) : '-'}${isLast ? ' <span style="font-size:0.65rem;color:var(--text-muted);font-weight:600;">현재</span>' : ''}</div>
                    ${unmatchedAfter > 0 ? `<div style="font-size:0.68rem;color:var(--accent-red);font-weight:700;">미차감 ${_fmtStockQty(unmatchedAfter)}</div>` : ''}
                </td>
                <td style="font-size:0.78rem;color:var(--text-muted);">${who || '-'}</td>
                ${showActions ? `<td style="white-space:nowrap;">${actionsHtml}</td>` : ''}
            </tr>`;
    }

    let _activeTab = 'stock';
    let _injOutListupRows = [];
    let _injOutListupIssuerId = '';

    function _txHistoryCard(tab) {
        const isIn = tab === 'incoming';
        const suffix = isIn ? 'In' : 'Out';
        const title = isIn ? '입고 이력' : '출고 이력';
        const icon = isIn ? 'move_to_inbox' : 'outbox';
        const monthAgo = UIUtils.monthAgo ? UIUtils.monthAgo() : '';
        const today = UIUtils.today ? UIUtils.today() : '';
        return `
                <div class="card">
                    <div class="card-header" style="flex-wrap:wrap; gap:8px;">
                        <h4><span class="material-symbols-outlined">${icon}</span> ${title}</h4>
                        <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
                            <input type="date" id="injTxStart${suffix}" class="form-input" style="width:165px;min-width:165px;" value="${monthAgo}">
                            <span style="color:var(--text-muted);">~</span>
                            <input type="date" id="injTxEnd${suffix}" class="form-input" style="width:165px;min-width:165px;" value="${today}">
                            <select id="injTxCar${suffix}" class="form-select" style="width:150px;min-width:150px;"
                                onchange="InjectionWarehouseModule.onTxCarChange('${suffix}')">
                                <option value="">전체 차종</option>
                            </select>
                            <select id="injTxPart${suffix}" class="form-select" style="width:200px;min-width:200px;">
                                <option value="">전체 품명</option>
                            </select>
                            <button class="btn btn-primary" onclick="InjectionWarehouseModule.filterTransactions('${tab}')">
                                <span class="material-symbols-outlined">search</span> 조회
                            </button>
                        </div>
                    </div>
                    <div class="card-body" style="padding:0;">
                        <div class="data-table-wrapper">
                            <table class="data-table inj-tx-history-table">
                                <thead>
                                    <tr>
                                        <th style="white-space:nowrap;">${isIn ? '창고 입고일' : '출고일시'}</th>
                                        <th>수입검사일</th>
                                        <th style="white-space:nowrap;">차종</th>
                                        <th style="white-space:nowrap;">품명</th>
                                        <th style="white-space:nowrap;">컬러</th>
                                        <th style="white-space:nowrap;">사출처</th>
                                        <th class="col-inj-lot">사출 LOT(수량)</th>
                                        <th style="white-space:nowrap;text-align:right;">수량</th>
                                        ${isIn ? '<th style="white-space:nowrap;text-align:right;">검사수량</th><th style="white-space:nowrap;">대조</th>' : ''}
                                        <th style="white-space:nowrap;text-align:right;">금액</th>
                                        <th style="white-space:nowrap;">유형</th>
                                        ${isIn ? '<th style="white-space:nowrap;">입고경로</th><th style="white-space:nowrap;">입고자</th>' : '<th style="white-space:nowrap;">출고자</th>'}
                                        <th>작업</th>
                                    </tr>
                                </thead>
                                <tbody id="injInvTableBody${suffix}"></tbody>
                            </table>
                        </div>
                    </div>
                </div>`;
    }

    function render(container) {
        const actionCards = `
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-left:auto;">
                ${ProdAppleMenu.card({ label: '레이아웃', subtitle: '보관창고 배치도', icon: 'map', accent: '#06b6d4', onClick: "sessionStorage.setItem('mes_layout_back','injection-warehouse');Router.navigate('injection-layout')" })}
                ${ProdAppleMenu.card({ label: '사출입고', subtitle: '사출 자재 입고', icon: 'move_to_inbox', accent: '#10b981', onClick: "InjectionWarehouseModule.openAddModal('입고')" })}
                ${ProdAppleMenu.card({ label: '사출 출고', subtitle: '사출 자재 출고', icon: 'outbox', accent: '#f59e0b', onClick: "InjectionWarehouseModule.openAddModal('출고')" })}
                ${_canEditWarehouseLot() ? ProdAppleMenu.card({ label: '수량 정정 입고', subtitle: '포장 수량 오기 보정', icon: 'edit_note', accent: '#b45309', onClick: "InjectionWarehouseModule.openQtyCorrectionModal()" }) : ''}
                ${_canEditWarehouseLot() ? ProdAppleMenu.card({ label: '재고실사', subtitle: '실사수량 일괄 보정', icon: 'fact_check', accent: '#0f766e', onClick: "InjectionWarehouseModule.openStockCountModal()" }) : ''}
            </div>`;

        container.innerHTML = `
            <div class="fade-in-up">
                <div id="injNavStrip" class="mes-apple-menu-hero" style="padding:16px 20px;margin-bottom:20px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                    ${[
                        { tab:'stock',    icon:'inventory_2',  title:'사출품현황', sub:'차종별 재고·입고대기', active:true  },
                        { tab:'incoming', icon:'move_to_inbox',title:'입고이력',   sub:'사출 자재 입고 기록', active:false },
                        { tab:'outgoing', icon:'outbox',       title:'출고 이력', sub:'사출 자재 출고 기록', active:false }
                    ].map(m => `
                        <button type="button" class="inj-tab-btn${m.active?' inj-tab-active':''}" data-tab="${m.tab}"
                            onclick="InjectionWarehouseModule._switchTab('${m.tab}')"
                            style="display:flex;align-items:center;gap:12px;padding:12px 18px;border-radius:14px;
                                   border:${m.active?'2px solid var(--accent-blue)':'1.5px solid var(--border-color)'};
                                   background:var(--bg-primary);color:var(--text-primary);
                                   cursor:pointer;min-width:160px;text-align:left;box-shadow:0 1px 4px rgba(0,0,0,.06);">
                            <span style="display:inline-flex;align-items:center;justify-content:center;
                                         width:42px;height:42px;border-radius:10px;flex-shrink:0;
                                         background:${m.active?'var(--accent-blue)':'var(--bg-secondary)'};">
                                <span class="material-symbols-outlined" style="font-size:24px;color:${m.active?'#fff':'var(--text-muted)'};">${m.icon}</span>
                            </span>
                            <span style="display:flex;flex-direction:column;gap:2px;">
                                <span style="font-size:0.92rem;font-weight:700;">${m.title}</span>
                                <span style="font-size:0.73rem;color:var(--text-muted);">${m.sub}</span>
                            </span>
                        </button>`).join('')}
                    </div>
                    ${actionCards}
                </div>

                <div id="injTabStock">
                    <div id="injOrphanInboundCard"></div>
                    <div id="injInspStandbyCard" style="margin-bottom:20px;"></div>
                    <div class="card" style="margin-bottom:20px; border-left:3px solid var(--accent-red);">
                        <div class="card-header" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
                            <h4 style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                <span class="material-symbols-outlined" style="color:var(--accent-red);">checklist</span>
                                사출 창고 출고 리스트업
                                <span id="injOutListupBadge" style="font-size:0.78rem; background:var(--accent-red); color:#fff; padding:2px 8px; border-radius:12px; font-weight:600; display:none;"></span>
                            </h4>
                            <button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.renderOutgoingListup()">
                                <span class="material-symbols-outlined" style="font-size:1rem;">refresh</span>
                            </button>
                        </div>
                        <div class="card-body" id="injOutListupBody" style="padding:0;"></div>
                    </div>
                    <div class="card" id="injSiteReturnCard" style="margin-bottom:20px; border-left:3px solid #7c2d12; display:none;">
                        <div class="card-header" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                            <h4 style="display:flex;align-items:center;gap:8px;margin:0;">
                                <span class="material-symbols-outlined" style="color:#7c2d12;">undo</span>
                                도장현장 반납 입고 확인 대기
                                <span id="injSiteReturnBadge" style="font-size:0.78rem;background:#7c2d12;color:#fff;padding:2px 8px;border-radius:12px;font-weight:600;"></span>
                            </h4>
                            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                                ${(typeof AuthModule !== 'undefined' && AuthModule.incomingInspNotifyAdminButtonHtml)
                                    ? AuthModule.incomingInspNotifyAdminButtonHtml('site_return', { small: true }) : ''}
                                <span style="font-size:0.75rem;color:var(--text-muted);">도장현장에서 계획 미달 등으로 반납한 사출 소재입니다. 실물을 확인한 뒤 입고 처리하세요.</span>
                            </div>
                        </div>
                        <div class="card-body" style="padding:0;">
                            <div class="data-table-wrapper" style="overflow-x:auto;">
                                <table class="data-table compact" style="width:100%;">
                                    <thead>
                                        <tr>
                                            <th style="white-space:nowrap;">반납일시</th>
                                            <th style="white-space:nowrap;">차종</th>
                                            <th style="white-space:nowrap;">사출명</th>
                                            <th style="white-space:nowrap;">컬러</th>
                                            <th style="white-space:nowrap;">LOT(수량)</th>
                                            <th style="text-align:right;white-space:nowrap;">합계수량</th>
                                            <th style="white-space:nowrap;">반납 사유</th>
                                            <th style="white-space:nowrap;">반납자</th>
                                            <th style="white-space:nowrap;">작업</th>
                                        </tr>
                                    </thead>
                                    <tbody id="injSiteReturnBody"></tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                    <div class="card" id="injSiteInboundShortageCard" style="margin-bottom:20px; border-left:3px solid #ea580c; display:none;">
                        <div class="card-header" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                            <h4 style="display:flex;align-items:center;gap:8px;margin:0;">
                                <span class="material-symbols-outlined" style="color:#ea580c;">error</span>
                                현장 입고 부족 에러
                                <span id="injSiteInboundShortageBadge" style="font-size:0.78rem;background:#ea580c;color:#fff;padding:2px 8px;border-radius:12px;font-weight:600;"></span>
                            </h4>
                            <span style="font-size:0.75rem;color:var(--text-muted);">계획 대비 현장 입고가 필요한데 창고 재고가 부족합니다. 사유 입력 후 에러 처리하세요.</span>
                        </div>
                        <div class="card-body" style="padding:0;">
                            <div class="data-table-wrapper" style="overflow-x:auto;">
                                <table class="data-table compact" style="width:100%;">
                                    <thead>
                                        <tr>
                                            <th style="white-space:nowrap;">차종</th>
                                            <th style="white-space:nowrap;">사출명</th>
                                            <th style="white-space:nowrap;">컬러</th>
                                            <th style="white-space:nowrap;">생산 일시
                                                <div style="font-weight:400;font-size:0.68rem;color:var(--text-muted);">가장 빠른 계획 · 라인</div>
                                            </th>
                                            <th style="text-align:right;white-space:nowrap;">현장 입고 필요</th>
                                            <th style="text-align:right;white-space:nowrap;">현재고
                                                <div style="font-weight:400;font-size:0.68rem;color:var(--text-muted);">IL=리워크재고+현장입고확인분</div>
                                            </th>
                                            <th style="text-align:right;white-space:nowrap;">부족</th>
                                            <th style="white-space:nowrap;">작업</th>
                                        </tr>
                                    </thead>
                                    <tbody id="injSiteInboundShortageBody"></tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                    <div class="card" style="margin-bottom:20px;">
                        <div class="card-header" style="flex-wrap:wrap;gap:8px;">
                            <h4><span class="material-symbols-outlined">grid_view</span> 차종별 재고 현황</h4>
                            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-left:auto;">
                                <div id="injStockErrorAdminBar"></div>
                                <label style="display:flex;align-items:center;gap:4px;font-size:0.84rem;white-space:nowrap;cursor:pointer;">
                                    <input type="checkbox" id="injShowAsTiles" onchange="InjectionWarehouseModule.renderCarTiles()">
                                    A/S품 표시 <span id="injShowAsCount" style="color:var(--text-muted);"></span>
                                </label>
                                <select id="injTileCarFilter" class="form-select" style="width:140px;"
                                    onchange="InjectionWarehouseModule.renderCarTiles()">
                                    <option value="">전체 차종</option>
                                </select>
                            </div>
                        </div>
                        <div class="card-body">
                            <div id="injAliasCleanupBanner" style="display:none;"></div>
                            <div id="injCarTiles" style="display:flex; gap:12px; align-items:flex-start;"></div>
                        </div>
                    </div>
                </div>
                <div id="injTabIncoming" style="display:none;">
                    ${_txHistoryCard('incoming')}
                </div>
                <div id="injTabOutgoing" style="display:none;">
                    ${_txHistoryCard('outgoing')}
                </div>
            </div>
        `;
        _activeTab = 'stock';
        loadData();
    }

    function _switchTab(tab) {
        _activeTab = tab;
        ['stock', 'incoming', 'outgoing'].forEach(function (t) {
            const panelEl = document.getElementById('injTab' + t.charAt(0).toUpperCase() + t.slice(1));
            if (panelEl) panelEl.style.display = t === tab ? '' : 'none';
        });
        document.querySelectorAll('.inj-tab-btn').forEach(function (btn) {
            const isActive = btn.dataset.tab === tab;
            btn.style.border = isActive ? '2px solid var(--accent-blue)' : '1.5px solid var(--border-color)';
            const iconBox = btn.querySelector('span[style*="border-radius:10px"]');
            const icon = btn.querySelector('.material-symbols-outlined');
            if (iconBox) iconBox.style.background = isActive ? 'var(--accent-blue)' : 'var(--bg-secondary)';
            if (icon) icon.style.color = isActive ? '#fff' : 'var(--text-muted)';
        });
        // 종료일이 오늘보다 이전이면 보정 (UTC today 버그·장시간 열린 탭 대비)
        if (tab === 'incoming' || tab === 'outgoing') {
            const suffix = tab === 'incoming' ? 'In' : 'Out';
            const todayStr = UIUtils.today ? UIUtils.today() : '';
            const endEl = document.getElementById('injTxEnd' + suffix);
            if (endEl && todayStr && (!endEl.value || endEl.value < todayStr)) endEl.value = todayStr;
            filterTransactions(tab);
        }
    }

    function _buildDisplayStockMap() {
        const data = Storage.getAll(STORE) || [];
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const stockMap = {};

        (materials || []).forEach(function(m) {
            const carModel = _normKeyStr(m.carModel);
            const partName = _normKeyStr(m.injPartName || m.partName);
            const color = _normKeyStr(m.injColor || m.color);
            if (!carModel && !partName && !color) return;
            const key = `${carModel}||${partName}||${color}`;
            if (!stockMap[key]) {
                stockMap[key] = {
                    carModel: carModel,
                    partName: partName,
                    color: color,
                    stock: 0,
                    price: Number(m.unitPrice) || 0
                };
            } else if (!stockMap[key].price) {
                stockMap[key].price = Number(m.unitPrice) || 0;
            }
        });

        (data || []).forEach(function(d) {
            const dCar = _normKeyStr(d.carModel);
            const dPart = _normKeyStr(d.partName);
            const dColorRaw = _normKeyStr(d.color);
            let mat = d.injMaterialId && materials.find(function(m) { return m.id === d.injMaterialId; });
            if (!mat) {
                const sameCarPart = materials.filter(function(m) {
                    return _normKeyStr(m.carModel) === dCar && _normKeyStr(m.injPartName) === dPart;
                });
                mat = sameCarPart.find(function(m) {
                    return _splitMasterColors(m).some(function(mc) { return _colorsMatch(mc, dColorRaw); });
                }) || (sameCarPart.length === 1 ? sameCarPart[0] : null);
            }
            if (mat && dColorRaw) {
                const matColors = _splitMasterColors(mat);
                if (matColors.length && !matColors.some(function(mc) { return _colorsMatch(mc, dColorRaw); })) mat = null;
            }
            const carModel = _normKeyStr((mat && mat.carModel) || d.carModel);
            const partName = _normKeyStr((mat && (mat.injPartName || mat.partName)) || d.partName);
            const color = _resolveMasterColor(carModel, partName, dColorRaw || (mat && (mat.injColor || mat.color)), materials);
            const key = `${carModel}||${partName}||${color}`;
            if (!stockMap[key]) {
                // 제품 라인코드(6PS/AZ3)·제품 컬러(75 GRAY 등)는 사출 마스터 키가 아님 → 유령 타일 방지
                if (_isOrphanInventoryColor(carModel, partName, dColorRaw || color, materials)) return;
                stockMap[key] = {
                    carModel: carModel,
                    partName: partName,
                    color: color,
                    stock: 0,
                    price: Number(mat ? mat.unitPrice : 0) || 0
                };
            }
        });

        Object.keys(stockMap).forEach(function(key) {
            const g = stockMap[key];
            const bal = InvCalc.lotBalances(_recordsForStockCalc(_filterProductRecords(g.carModel, g.partName, g.color)));
            g.stock = bal.total;
            g.unmatched = bal.unmatched || 0;
        });
        return stockMap;
    }

    /**
     * 컬러 없이 확정돼 버린 「도장현장 반납」 입고 기록을 한 번 고쳐준다.
     *
     * 반납 등록 쪽에서 컬러를 못 넘기던 시절(도장 실적엔 사출 컬러 필드가 없어 항상 빈 값)에
     * 만들어진 기록들은 `차종||사출명||`이라는 컬러 없는 별개 품목으로 쌓여 있다. 그대로 두면
     * 원래 품목(예: CROM) 재고에 영영 합쳐지지 않으므로, LOT의 원래 입고 이력으로 컬러를
     * 되찾아 채운다. 되찾지 못하면 손대지 않고 남겨 둔다(사람이 확인해야 하는 건).
     */
    let _returnColorBackfillDone = false;
    async function _backfillSiteReturnColors() {
        if (_returnColorBackfillDone) return;
        _returnColorBackfillDone = true;
        if (typeof PaintingInputModule === 'undefined'
            || typeof PaintingInputModule.resolveReturnColor !== 'function') return;
        try {
            const rows = (Storage.getAll(STORE) || []).filter(function (r) {
                return r && String(r.type || '') === '입고'
                    && String(r.source || '') === '도장현장 반납'
                    && !String(r.color || '').trim();
            });
            let fixed = 0;
            for (let i = 0; i < rows.length; i++) {
                const r = rows[i];
                const color = PaintingInputModule.resolveReturnColor(r.carModel, r.partName, r.lots || []);
                if (!color) continue;
                await Storage.update(STORE, r.id, { color: color });
                fixed++;
            }
            if (fixed > 0) {
                console.info('[InjectionWarehouseModule] 컬러 없는 반납 입고 ' + fixed + '건 보정 완료');
                if (typeof UIUtils !== 'undefined' && UIUtils.toast) {
                    UIUtils.toast('컬러 정보가 빠져 있던 반납 입고 ' + fixed + '건을 원래 품목으로 합쳤습니다.', 'info');
                }
                loadData();
            }
        } catch (e) {
            console.warn('[InjectionWarehouseModule] 반납 입고 컬러 보정 실패:', e);
        }
    }

    function loadData() {
        _resetAuthLotQtyCache();
        _backfillSiteReturnColors();
        const data = Storage.getAll(STORE);
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);

        const stockMap = _buildDisplayStockMap();
        let totalValue = 0;
        Object.keys(stockMap).forEach(function(key) {
            const g = stockMap[key];
            totalValue += g.stock * (Number(g.price) || 0);
        });

        const totalStock = Object.values(stockMap).reduce((s, v) => s + v.stock, 0);
        const partCount  = Object.keys(stockMap).length;


        // ── 차종 드롭다운 채우기 ───────────────────────────────────
        // 목록은 기초정보(제품·사출자재 마스터)에 등록된 차종만 올린다. 다만 기초정보에 없는
        // 차종으로 쌓인 재고를 목록에서 빼기만 하면 그 재고가 화면에서 사라져 버리므로,
        // 그런 값이 있으면 「⚠ 기초정보 미등록」 항목을 따로 만들어 눈에 보이게 한다.
        const allCarModels = Object.values(stockMap).map(v => v.carModel);
        const carModels = UIUtils.sortCarModels(allCarModels);
        const knownSet = new Set(carModels);
        const unknownCars = [...new Set(allCarModels
            .map(v => String(v || '').trim())
            .filter(v => v && !knownSet.has(v)))];
        if (unknownCars.length) {
            console.warn('[InjectionWarehouseModule] 기초정보에 없는 차종:', unknownCars.join(', '));
        }
        ['injTileCarFilter', 'injTxCarIn', 'injTxCarOut'].forEach(id => {
            const sel = document.getElementById(id);
            if (!sel) return;
            const cur = sel.value;
            sel.innerHTML = `<option value="">전체 차종</option>` +
                carModels.map(c => `<option value="${c}">${_displayCarModel(c)}</option>`).join('') +
                (unknownCars.length
                    ? `<option value="${UNKNOWN_CAR_FILTER}">⚠ 기초정보 미등록 (${unknownCars.length})</option>`
                    : '');
            sel.value = cur;
        });

        // ── 차종별 타일 렌더링 ─────────────────────────────────────
        _ensureSiteInboundShortageAcksLoaded().then(function () {
            renderCarTiles(stockMap, data);
        }).catch(function () {
            renderCarTiles(stockMap, data);
        });

        if (_activeTab === 'incoming') filterTransactions('incoming');
        else if (_activeTab === 'outgoing') filterTransactions('outgoing');

        renderInspStandby();
        renderOutgoingListup();
        renderSiteReturns();
        renderOrphanInboundAudit();
    }

    // 차종 카드 HTML 생성
    /**
     * 품명 정렬 키 — 같은 계열(사양만 다른 품명)이 붙어 보이도록 한다.
     * 예) `OTR LH` / `OTR CAP LH(CAPTAIN)`, `TBU ASSY-2ND LH` / `TBU 2ND LH(CAPTAIN)`이 인접.
     * 괄호·대괄호 안(사양)과 CAP·ASSY·BEZEL 같은 군더더기, LH/RH를 뺀 이름이 계열 키가 된다.
     */
    function _partSortKey(name) {
        const raw = String(name || '').trim();
        const spec = (raw.match(/[(\[][^)\]]*[)\]]/g) || []).join('');
        const base = raw.replace(/[(\[][^)\]]*[)\]]/g, ' ').toUpperCase()
            .replace(/[-–\/]/g, ' ')
            .replace(/\b(CAP|ASSY|BEZEL)\b/g, ' ')
            .replace(/\s+/g, ' ').trim();
        const sideMatch = base.match(/\b(LH|RH)\b/);
        const family = base.replace(/\b(LH|RH)\b/g, ' ').replace(/\s+/g, ' ').trim();
        return {
            head: family.split(' ')[0] || '',
            family: family,
            side: sideMatch ? (sideMatch[1] === 'LH' ? 0 : 1) : 2,
            hasSpec: spec ? 1 : 0,
            spec: spec,
            raw: raw
        };
    }

    function _comparePartNames(a, b) {
        const ka = _partSortKey(a), kb = _partSortKey(b);
        const cmp = (x, y) => String(x).localeCompare(String(y), 'ko', { numeric: true });
        // (CAPTAIN) 사양은 한 덩어리로 모아 뒤쪽에 둔다 — 기본 사양 품명 뒤에 CAPTAIN 품명이 이어진다.
        const capA = /CAPTAIN/i.test(ka.spec) ? 1 : 0, capB = /CAPTAIN/i.test(kb.spec) ? 1 : 0;
        if (capA !== capB) return capA - capB;
        return cmp(ka.head, kb.head) || cmp(ka.family, kb.family) || (ka.side - kb.side)
            || (ka.hasSpec - kb.hasSpec) || cmp(ka.spec, kb.spec) || cmp(ka.raw, kb.raw);
    }

    function _buildCarCard(carModel, items) {
        const totalCarStock = items.reduce((s, i) => s + i.stock, 0);
        const unmatchedCount = items.filter(function(i) { return (Number(i.unmatched) || 0) > 0; }).length;
        // 사출자재 마스터에서 제작품목 설정 여부 확인용
        const _allMats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const _products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const _itemTypeLabel = _getCarItemTypeLabel(carModel, items, _allMats, _products);
        const rows = items
            .sort((a, b) => _comparePartNames(a.partName, b.partName))
            .map(item => {
                // 생산 계획 예약 수량 조회
                const r = (typeof ProductionPlanModule !== 'undefined' && ProductionPlanModule._calcInjPlanReserved)
                    ? ProductionPlanModule._calcInjPlanReserved(item.partName, null, item.carModel, item.color)
                    : { pending: 0, inProgress: 0 };

                // ── 제작품목 미설정 경고 뱃지 ──────────────────────────
                // v19+: 타일 쪽 partName은 _normKeyStr()로 canonicalize 될 수 있어 .trim() 단독 비교는 매칭 실패 가능
                //      → 차종+품명(+컬러) 정규화 키로 사출자재 마스터를 찾는다.
                const _matEntry = _findMatEntryForTile(_allMats, carModel, item.partName, item.color);
                const _hasMfgMapping = _matHasMfgMapping(_matEntry);
                const _noMappingBadge = (!_hasMfgMapping)
                    ? `<span title="설정 > 사출자재에서 제작품목1/2를 입력해야 예약 수량이 표시됩니다"
                             style="font-size:0.62rem;background:rgba(234,179,8,0.15);color:#b45309;
                                    border:1px solid rgba(234,179,8,0.4);border-radius:3px;
                                    padding:0 4px;margin-left:4px;cursor:help;vertical-align:middle;">
                            ⚠ 제작품목 미설정
                        </span>`
                    : '';

                // 재고 표시 (예약 있을 때는 취소선 + 가용 표시)
                const _ep = encodeURIComponent(item.partName);
                const _em = encodeURIComponent(carModel);
                const _ec = encodeURIComponent(item.color || '');
                const _resolvedColor = _resolveMasterColor(carModel, item.partName, item.color, _allMats);
                const _isOrphanAlias = !!item.isAliasOrphan || (
                    item.color && _resolvedColor &&
                    _normKeyStr(item.color) !== _normKeyStr(_resolvedColor) &&
                    _colorsMatch(item.color, _resolvedColor)
                );
                const _aliasDeleteBtn = (_isOrphanAlias && _isAdminUser())
                    ? `<button type="button"
                            onclick="event.stopPropagation();InjectionWarehouseModule.deleteProductColorRecords('${_em}','${_ep}','${_ec}')"
                            title="마스터에 없는 별칭 컬러(${item.color}) 입출고 이력 전체 삭제"
                            style="display:inline-block;margin-left:4px;font-size:0.58rem;font-weight:700;background:#7c2d12;
                                   color:#fff;border:none;border-radius:3px;padding:1px 6px;cursor:pointer;vertical-align:middle;white-space:nowrap;">
                            별칭삭제
                       </button>`
                    : '';
                // 현장 입고 필요 = 대기+진행 잔량(창고 출고 차감 후)
                // 도장 실적 미입력 = 출고와 무관하게 진행/완료(미실적) 계획 잔량
                const siteNeed = _calcSiteInboundNeed(item, r);
                let paintUnentered = 0;
                if (typeof ProductionPlanModule !== 'undefined' && ProductionPlanModule._getInjReserveDetail) {
                    const rawDetail = ProductionPlanModule._getInjReserveDetail(
                        item.partName, item.carModel, item.color, { skipWarehouseConsume: true }
                    );
                    paintUnentered = Math.max(0, Number(rawDetail && rawDetail.inProgressTotal) || 0);
                }
                let stockHtml;
                if (siteNeed.need > 0) {
                    const shortageHint = siteNeed.shortage > 0
                        ? (siteNeed.fromRework ? ' · 리워크부족 ' : ' · 재고부족 ') + UIUtils.formatNumber(siteNeed.shortage)
                        : '';
                    const needTitle = siteNeed.fromRework
                        ? 'IL은 잔여 재공품 재고 기준 · 대기 ' + UIUtils.formatNumber(siteNeed.pending) + ' + 진행 ' + UIUtils.formatNumber(siteNeed.inProgress) + ' = 현장 입고 필요' + shortageHint
                        : '대기 ' + UIUtils.formatNumber(siteNeed.pending) + ' + 진행 ' + UIUtils.formatNumber(siteNeed.inProgress) + ' = 현장 입고 필요' + shortageHint;
                    stockHtml = `
                        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:1px;">
                            <span style="font-size:0.85rem;font-weight:700;color:${item.stock > 0 ? 'var(--accent-blue)' : 'var(--accent-red)'};">${UIUtils.formatNumber(item.stock)} EA</span>
                            <span onclick="event.stopPropagation();InjectionWarehouseModule.showReserveDetailPopup(event,'${_ep}','${_em}','${_ec}')"
                                  style="font-size:0.68rem;background:${siteNeed.shortage > 0 ? 'rgba(220,38,38,0.12)' : 'rgba(234,88,12,0.12)'};color:${siteNeed.shortage > 0 ? '#dc2626' : '#ea580c'};border:1px solid ${siteNeed.shortage > 0 ? 'rgba(220,38,38,0.35)' : 'rgba(234,88,12,0.3)'};border-radius:3px;padding:0 4px;white-space:nowrap;cursor:pointer;"
                                  title="${needTitle}">현장 입고 필요 -${UIUtils.formatNumber(siteNeed.need)} ℹ</span>
                        </div>`;
                } else if (paintUnentered > 0) {
                    stockHtml = `
                        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:1px;">
                            <span style="font-size:0.85rem;font-weight:700;color:${item.stock > 0 ? 'var(--accent-blue)' : 'var(--accent-red)'};">${UIUtils.formatNumber(item.stock)} EA</span>
                            <span onclick="event.stopPropagation();InjectionWarehouseModule.showReserveDetailPopup(event,'${_ep}','${_em}','${_ec}')"
                                  style="font-size:0.68rem;background:rgba(234,88,12,0.12);color:#ea580c;border:1px solid rgba(234,88,12,0.3);border-radius:3px;padding:0 4px;white-space:nowrap;cursor:pointer;"
                                  title="창고 출고는 됐지만 도장 작업 실적이 없습니다">도장 실적 미입력 -${UIUtils.formatNumber(paintUnentered)} ℹ</span>
                        </div>`;
                } else {
                    stockHtml = `<span style="font-size:0.85rem;font-weight:700;color:${item.stock > 0 ? 'var(--accent-blue)' : 'var(--accent-red)'};">${UIUtils.formatNumber(item.stock)} EA</span>`;
                }

                // 재고 마이너스는 데이터(입출고 기록) 오류 — 숨기지 않고 경고 뱃지로 노출
                // 관리자는 뱃지를 클릭하면 아래 "입출고 조회"로 바로 이동해 원인 기록을 찾아 삭제할 수 있다.
                if (item.stock < 0) {
                    const badgeClick = _isAdminUser()
                        ? `event.stopPropagation();InjectionWarehouseModule.jumpToTxHistory('${_em}','${_ep}','${_ec}');`
                        : '';
                    const resetBtn = _isAdminUser()
                        ? `${_isOrphanAlias ? _aliasDeleteBtn : ''}<button type="button"
                                onclick="event.stopPropagation();InjectionWarehouseModule.openResetStockErrorModal('${_em}','${_ep}','${_ec}',${item.stock})"
                                title="보정 입고로 재고를 0 EA로 초기화"
                                style="display:inline-block;margin-left:4px;font-size:0.58rem;font-weight:700;background:#dc2626;
                                       color:#fff;border:none;border-radius:3px;padding:1px 6px;cursor:pointer;vertical-align:middle;white-space:nowrap;">
                                초기화
                           </button>`
                        : '';
                    stockHtml += `<span title="입출고 합계가 마이너스입니다.${_isAdminUser() ? ' 클릭하면 입출고 조회에서 원인 기록을 확인/삭제할 수 있습니다.' : ' 최근 입고/출고/LOT 수정 기록을 확인하세요.'}"
                        onclick="${badgeClick}"
                        style="display:inline-block;margin-left:4px;font-size:0.6rem;font-weight:700;background:rgba(220,38,38,0.12);
                               color:#b91c1c;border:1px solid rgba(220,38,38,0.4);border-radius:3px;padding:0 4px;
                               vertical-align:middle;${_isAdminUser() ? 'cursor:pointer;' : 'cursor:help;'}white-space:nowrap;">⚠ 재고 오류</span>${resetBtn}`;
                } else if (_isOrphanAlias) {
                    stockHtml += _aliasDeleteBtn;
                }

                // 미차감(과다출고) — LOT에서 차감하지 못한 출고 잔액. 클릭하면 상세에서 반영/리셋 가능
                const unmatchedQty = Number(item.unmatched) || 0;
                if (unmatchedQty > 0) {
                    stockHtml += `<span title="과다 출고(미차감) ${_fmtStockQty(unmatchedQty)} EA — 클릭하면 상세에서 반영/리셋할 수 있습니다."
                        onclick="event.stopPropagation();InjectionWarehouseModule.showPartDetail('${carModel}','${item.partName}','${item.color || ''}')"
                        style="display:inline-block;margin-left:4px;font-size:0.6rem;font-weight:700;background:rgba(180,83,9,0.12);
                               color:#b45309;border:1px solid rgba(180,83,9,0.45);border-radius:3px;padding:0 4px;
                               vertical-align:middle;cursor:pointer;white-space:nowrap;">⚠ 미차감 ${_fmtStockQty(unmatchedQty)}</span>`;
                }

                return `
                <tr onclick="InjectionWarehouseModule.showPartDetail('${carModel}','${item.partName}','${item.color}')"
                    style="cursor:pointer;"
                    onmouseover="this.style.background='var(--bg-secondary)'"
                    onmouseout="this.style.background=''">
                    <td style="padding:5px 8px; font-size:0.82rem; font-weight:600; white-space:nowrap;
                               border-bottom:1px solid var(--border-color);">
                        ${item.partName}${_noMappingBadge}
                    </td>
                    <td style="padding:5px 8px; font-size:0.82rem; color:var(--text-muted); white-space:nowrap;
                               border-bottom:1px solid var(--border-color);">
                        ${item.color || '-'}
                        ${_isOrphanAlias ? `<span style="margin-left:4px;font-size:0.58rem;color:#b45309;font-weight:700;" title="마스터 컬러(${_resolvedColor})와 다른 별칭 표기">⚠ 별칭</span>` : ''}
                    </td>
                    <td style="padding:5px 8px; text-align:right; border-bottom:1px solid var(--border-color);">
                        ${stockHtml}
                    </td>
                </tr>`;
            }).join('');
        return `
            <div style="border:1px solid var(--border-color); border-radius:6px;
                        overflow:hidden; background:var(--bg-primary); margin-bottom:12px;">
                <div style="background:#7ec8e3; padding:6px 10px;
                            display:flex; justify-content:space-between; align-items:center;">
                    <span style="font-weight:700; font-size:0.92rem; color:#1a3a4a;">${_displayCarModel(carModel)}${_itemTypeLabel}</span>
                    <span style="font-size:0.78rem; color:#1a3a4a; font-weight:600;display:flex;align-items:center;gap:6px;">
                        ${unmatchedCount > 0
                            ? `<span title="미차감(과다출고) 품목 ${unmatchedCount}건"
                                     style="font-size:0.65rem;font-weight:800;background:#b45309;color:#fff;
                                            border-radius:3px;padding:1px 6px;white-space:nowrap;">미차감 ${unmatchedCount}</span>`
                            : ''}
                        ${items.length}개품목
                    </span>
                </div>
                <table style="width:100%; border-collapse:collapse;">
                    <tbody>${rows}</tbody>
                </table>
                <div style="padding:5px 8px; background:var(--bg-secondary);
                            border-top:2px solid var(--border-color);
                            display:flex; justify-content:space-between; align-items:center;">
                    <span style="font-size:0.78rem; color:var(--text-muted);">합계</span>
                    <span style="font-size:0.88rem; font-weight:800; color:var(--accent-blue);">
                        ${UIUtils.formatNumber(totalCarStock)} EA
                    </span>
                </div>
            </div>
        `;
    }

    function _shortItemType(type) {
        const t = String(type || '').trim();
        if (!t) return '';
        if (t === 'A/S품') return 'A/S';
        if (t === '양산품') return '양산';
        if (t === '개발품') return '개발';
        return t.replace(/품$/, '');
    }

    function _getCarItemTypeLabel(carModel, items, materials, products) {
        const labels = [..._getCarItemTypeSet(carModel, items, materials, products)];
        return labels.length ? ` (${labels.join('/')})` : '';
    }

    function _getCarItemTypeSet(carModel, items, materials, products) {
        const types = new Set();
        const itemParts = new Set((items || []).map(i => (i.partName || '').trim()).filter(Boolean));
        const addType = type => {
            const short = _shortItemType(type);
            if (short) types.add(short);
        };

        const carProducts = (products || []).filter(p => UIUtils.sameCarModel(p.carModel, carModel));

        // 1순위: 창고 품목(재질)과 실제 연결된 제품의 구분
        carProducts.forEach(p => {
            const productName = (p.partName || '').trim();
            const linkedByMaterial = (materials || []).some(m => {
                if (!UIUtils.sameCarModel(m.carModel, carModel)) return false;
                if (!itemParts.has((m.injPartName || '').trim())) return false;
                return (m.productIds || []).includes(p.id)
                    || (m.mfgProductName || '').trim() === productName
                    || (m.mfgProductName2 || '').trim() === productName;
            });
            if (linkedByMaterial) addType(p.itemType);
        });

        // 2순위: 자재 마스터의 구분
        if (!types.size) {
            (materials || [])
                .filter(m => UIUtils.sameCarModel(m.carModel, carModel) && itemParts.has((m.injPartName || '').trim()))
                .forEach(m => addType(m.itemType));
        }

        // 3순위: 품명이 동일한 제품
        if (!types.size) {
            carProducts.forEach(p => {
                if (itemParts.has((p.partName || '').trim())) addType(p.itemType);
            });
        }

        return types;
    }

    // 차종별 타일 렌더링 (Greedy bin-packing 컬럼 배치)
    function renderCarTiles(stockMapArg, dataArg) {
        const tilesEl = document.getElementById('injCarTiles');
        if (!tilesEl) return;

        const data = dataArg || Storage.getAll(STORE);
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);
        const stockMap = stockMapArg || _buildDisplayStockMap();

        const mergedMap = Object.assign({}, stockMap);
        materials.forEach(mat => {
            const carModel = _normKeyStr(mat.carModel);
            const partName = _normKeyStr(mat.injPartName);
            const color = _normKeyStr(mat.injColor);
            const key = `${carModel}||${partName}||${color}`;
            // carModel/컬러가 비어도(미설정) 마스터 품목은 목록에 포함한다
            if (!mergedMap[key] && partName) {
                mergedMap[key] = {
                    carModel,
                    partName,
                    color,
                    stock:    0,
                    price:    Number(mat.unitPrice) || 0
                };
            }
        });

        _injectAliasOrphanTiles(mergedMap, materials, data);
        _renderAliasCleanupBanner(materials, data);

        const filterCar = (document.getElementById('injTileCarFilter') || {}).value || '';
        // 「⚠ 기초정보 미등록」을 고르면 마스터에 없는 차종의 재고만 모아 보여준다.
        const knownCars = typeof UIUtils.masterCarModelSet === 'function'
            ? UIUtils.masterCarModelSet() : new Set();

        // 차종별 그룹핑 (재고 없는 품목 포함)
        const byCarModel = {};
        Object.values(mergedMap).forEach(item => {
            const car = String(item.carModel || '').trim();
            if (filterCar === UNKNOWN_CAR_FILTER) {
                if (!car || (knownCars.size && knownCars.has(car))) return;
            } else if (filterCar && item.carModel !== filterCar) return;
            if (_isDisplayInvalidColor(item.color)) return;
            const groupKey = item.carModel || '(차종 미설정)';
            if (!byCarModel[groupKey]) byCarModel[groupKey] = [];
            byCarModel[groupKey].push(item);
        });

        const entries = Object.entries(byCarModel);
        if (entries.length === 0) {
            tilesEl.innerHTML = `<p style="color:var(--text-muted); padding:20px;">재고 데이터가 없습니다.</p>`;
            _renderStockErrorAdminBar(mergedMap);
            _renderSiteInboundShortageList(mergedMap);
            return;
        }

        // 양산품(구분 미지정 포함) 차종과 A/S품 전용 차종으로 분리 — 같은 그룹 안에서는 품목 수 내림차순
        const _products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const _isAsOnly = (carModel, items) => {
            const set = _getCarItemTypeSet(carModel, items, materials, _products);
            return set.size > 0 && [...set].every(t => t === 'A/S');
        };
        const _byCount = ([carA, a], [carB, b]) => (b.length - a.length) || carA.localeCompare(carB, 'ko');
        const mainEntries = entries.filter(([car, items]) => !_isAsOnly(car, items)).sort(_byCount);
        const asEntries   = entries.filter(([car, items]) => _isAsOnly(car, items)).sort(_byCount);

        const showAs = !!((document.getElementById('injShowAsTiles') || {}).checked);
        const asCountEl = document.getElementById('injShowAsCount');
        if (asCountEl) asCountEl.textContent = asEntries.length ? `(${asEntries.length})` : '';

        // Greedy bin-packing: 각 카드를 누적 품목 수가 가장 적은 컬럼에 배치
        const _renderCols = list => {
            if (!list.length) return '';
            const total = list.length;
            // 품명을 한 줄로 보이게 하려면 카드 폭이 필요하다 — 카드 폭 CARD_W 기준으로 열 수를 정한다(최대 3열).
            const CARD_W = 430;
            const wide = tilesEl.clientWidth || 1560;
            const COLS = Math.max(1, Math.min(total, 3, Math.floor((wide + 12) / (CARD_W + 12))));
            const cols = Array.from({ length: COLS }, () => []);
            const heights = Array(COLS).fill(0);
            for (const [carModel, items] of list) {
                const minIdx = heights.indexOf(Math.min(...heights));
                cols[minIdx].push([carModel, items]);
                heights[minIdx] += items.length + 1; // +1: 헤더/합계 행 높이 보정
            }
            return `<div style="display:flex; gap:12px; align-items:flex-start;">` + cols.map(colCards => `
                <div style="flex:0 1 ${CARD_W}px; width:${CARD_W}px; min-width:0; display:flex; flex-direction:column;">
                    ${colCards.map(([carModel, items]) => _buildCarCard(carModel, items)).join('')}
                </div>
            `).join('') + `</div>`;
        };

        let html = _renderCols(mainEntries);
        if (!mainEntries.length) {
            html = `<p style="color:var(--text-muted); padding:20px;">양산품 재고 데이터가 없습니다.</p>`;
        }
        if (showAs && asEntries.length) {
            html += `<div style="margin-top:18px;padding-top:12px;border-top:1px dashed var(--border-color);">
                <div style="font-weight:700;font-size:0.9rem;margin-bottom:10px;color:#b45309;">A/S품 (${asEntries.length}개 차종)</div>
                ${_renderCols(asEntries)}
            </div>`;
        }
        tilesEl.innerHTML = html;

        _renderStockErrorAdminBar(mergedMap);
        _renderSiteInboundShortageList(mergedMap);
    }

    function _getNegativeStockItems(stockMap) {
        return Object.values(stockMap || {})
            .filter(item => (Number(item.stock) || 0) < 0)
            .sort((a, b) => (Number(a.stock) || 0) - (Number(b.stock) || 0));
    }

    function _renderStockErrorAdminBar(stockMap) {
        const bar = document.getElementById('injStockErrorAdminBar');
        if (!bar) return;
        if (!_isAdminUser()) {
            bar.innerHTML = '';
            return;
        }
        const negatives = _getNegativeStockItems(stockMap);
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const invData = Storage.getAll(STORE) || [];
        const aliasCount = invData.filter(function(d) { return _isAliasOnlyMismatch(d, materials); }).length;
        const invalidCount = invData.filter(function(d) {
            if (_isInvalidColor(d.color)) return true;
            return !_recordMatchesMaster(d, materials);
        }).length;
        const parts = [];
        if (negatives.length) {
            parts.push(`
            <button class="btn btn-sm" style="background:#dc2626;color:#fff;border-color:#dc2626;"
                onclick="InjectionWarehouseModule.openBulkResetStockErrorsModal()"
                title="마이너스 재고 품목을 보정 입고로 0 EA로 맞춥니다">
                <span class="material-symbols-outlined" style="font-size:15px;">warning</span>
                재고 오류 초기화 (${negatives.length})
            </button>`);
        }
        // 반납 컬러 오류는 따로 크게 센다 — 일반 컬러 정리 건수에 섞이면 묻혀서, 반납 수량이
        // 재고에 안 잡힌 것을 아무도 모른 채 지나간다(G.B 반납 570 EA 사례).
        const returnColorBad = _siteReturnColorMismatchRecords(materials, invData);
        if (returnColorBad.length) {
            const badQty = returnColorBad.reduce(function (s, d) { return s + InvCalc.qtyOf(d); }, 0);
            parts.push(`
            <button class="btn btn-sm" style="background:#b45309;color:#fff;border-color:#b45309;"
                onclick="InjectionWarehouseModule.openColorCleanupModal()"
                title="사출 컬러가 아닌 컬러로 입고된 도장현장 반납 — 원래 품목 재고에 잡히지 않습니다. '반납 대기로 되돌리기' 후 사출 컬러로 다시 입고하세요.">
                <span class="material-symbols-outlined" style="font-size:15px;">assignment_return</span>
                반납 컬러 오류 ${returnColorBad.length}건 · ${UIUtils.formatNumber(badQty)} EA
            </button>`);
        }
        if (aliasCount || invalidCount) {
            parts.push(`
            <button class="btn btn-sm btn-outline" style="border-color:#f59e0b;color:#b45309;"
                onclick="InjectionWarehouseModule.openColorCleanupModal()"
                title="BK·BLACK 등 컬러 별칭 불일치 또는 마스터 미등록 컬러 정리">
                <span class="material-symbols-outlined" style="font-size:15px;">palette</span>
                컬러 데이터 정리 (${aliasCount + invalidCount})
            </button>`);
        }
        bar.innerHTML = parts.join('');
    }

    // 입출고 조회 필터 적용 (incoming | outgoing 탭)
    function filterTransactions(tab) {
        tab = tab || _activeTab;
        if (tab !== 'incoming' && tab !== 'outgoing') return;

        const suffix = tab === 'incoming' ? 'In' : 'Out';
        const typeFixed = tab === 'incoming' ? '입고' : '출고';
        const data      = Storage.getAll(STORE);
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);
        const start  = (document.getElementById('injTxStart' + suffix) || {}).value || '';
        const end    = (document.getElementById('injTxEnd' + suffix)   || {}).value || '';
        const car    = (document.getElementById('injTxCar' + suffix)   || {}).value || '';
        const part   = (document.getElementById('injTxPart' + suffix)  || {}).value || '';

        const filtered = data.filter(d => {
            const day = String(d.date || '').slice(0, 10);
            if (start && day < start) return false;
            if (end   && day > end)   return false;
            if (car   && d.carModel !== car)      return false;
            if (part  && d.partName !== part)     return false;
            if (d.type !== typeFixed)             return false;
            // 현재고 확정은 실물 입고가 아님 — 입고이력 탭에 넣지 않음(기존 type:'입고' 확정 건 포함)
            if (typeFixed === '입고' && _isStockBaselineRecord(d)) return false;
            return true;
        });

        // 최신 일시순 (시각 포함 — date만 있는 구기록은 createdAt으로 복원)
        filtered.sort(function (a, b) {
            return _txRecordStamp(b).localeCompare(_txRecordStamp(a));
        });
        renderTxTable(filtered, materials, 'injInvTableBody' + suffix, typeFixed);
    }

    // 차종 변경 시 품명 드롭다운 업데이트
    function onTxCarChange(suffix) {
        suffix = suffix || 'In';
        const car  = (document.getElementById('injTxCar' + suffix) || {}).value || '';
        const data = Storage.getAll(STORE);
        const parts = [...new Set(
            data.filter(d => !car || d.carModel === car).map(d => d.partName).filter(Boolean)
        )].sort();
        const sel = document.getElementById('injTxPart' + suffix);
        if (!sel) return;
        sel.innerHTML = `<option value="">전체 품명</option>` +
            parts.map(p => `<option value="${p}">${p}</option>`).join('');
    }

    // 재고 오류(마이너스) 뱃지 클릭 → 입고 이력을 해당 품목으로 필터링해 원인 기록을 바로 찾게 함 (관리자 전용)
    function jumpToTxHistory(carModel, partName, color) {
        if (!_isAdminUser()) return;
        _filterTxHistoryFor('incoming', carModel, partName);
    }

    // 입고/출고 이력 탭으로 이동해 차종·품명으로 필터링한다.
    function _filterTxHistoryFor(tab, carModel, partName) {
        const cm = decodeURIComponent(carModel || '');
        const pn = decodeURIComponent(partName || '');

        _switchTab(tab);

        setTimeout(function () {
            const suffix = tab === 'incoming' ? 'In' : 'Out';
            const startEl = document.getElementById('injTxStart' + suffix);
            const endEl   = document.getElementById('injTxEnd' + suffix);
            if (startEl) startEl.value = '2000-01-01';
            if (endEl) endEl.value = UIUtils.today ? UIUtils.today() : '';

            const carSel = document.getElementById('injTxCar' + suffix);
            if (carSel) carSel.value = cm;
            onTxCarChange(suffix);

            setTimeout(function () {
                const partSel = document.getElementById('injTxPart' + suffix);
                if (partSel) partSel.value = pn;
                filterTransactions(tab);
                const tbody = document.getElementById('injInvTableBody' + suffix);
                const card = tbody && tbody.closest('.card');
                if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 30);
        }, 30);
    }

    // 입출고 테이블 렌더링
    function renderTxTable(data, materials, tbodyId, typeLabel) {
        const tbody = document.getElementById(tbodyId || 'injInvTableBodyIn');
        if (!tbody) return;
        const isIncoming = typeLabel === '입고';
        const emptyColspan = isIncoming ? 15 : 12;
        const emptyMsg = typeLabel === '출고' ? '출고 이력이 없습니다.' : '입고 이력이 없습니다.';
        if (!data || data.length === 0) {
            tbody.innerHTML = `<tr><td colspan="${emptyColspan}" style="text-align:center;padding:40px;color:var(--text-muted);">${emptyMsg}</td></tr>`;
            return;
        }
        const mats = materials || Storage.getAll(DB.STORES.INJECTION_MATERIALS);
        const inspCtx = _buildInspDateContext();
        const workLineMap = isIncoming ? {} : _buildPaintWorkLineMap();
        const inputMaps = isIncoming ? null : _buildPaintLineFromInputMap();

        const rows = isIncoming ? _groupIncomingByInspection(data) : data;
        tbody.innerHTML = rows.map(d => {
            const mat   = mats.find(m => m.carModel === d.carModel && m.injPartName === d.partName);
            const price = Number(mat ? mat.unitPrice : 0) || 0;
            const value = (Number(d.quantity) || 0) * price;
            const typeBadge = d.type === '출고' ? 'danger' : 'success';
            const isReset = _isStockErrorResetRecord(d);
            const inspDateHtml = _formatInspDateCell(d, isIncoming, inspCtx.inspDateMap, inspCtx.inboundInspMap);
            const path = isIncoming ? _incomingPathLabel(d) : null;
            const qtyMatch = isIncoming ? _inspQtyMatchForInbound(d) : null;
            const who = d.resetBy || _formatActorLabel(d.receivedBy || d.outgoingBy || '');
            const outgoingActor = _outgoingActorLabel(d);
            const actionCell = isIncoming
                ? `<button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.openIncomingTxView('${d.id}')">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">visibility</span> 보기
                   </button>`
                : `<button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.openOutgoingTxView('${d.id}')">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">visibility</span> 보기
                   </button>
                        ${_isAdminUser() ? `
                        <button class="btn btn-sm btn-outline" style="color:#dc2626;border-color:#fca5a5;margin-left:4px;"
                                title="이 입출고 기록을 삭제합니다. 재고 오류(마이너스 재고) 수정 시 사용하세요."
                                onclick="InjectionWarehouseModule.remove('${d.id}')">삭제</button>` : ''}`;
            const typeCell = isIncoming
                ? `${UIUtils.badge(d.type || '입고', typeBadge)}`
                : _outgoingTypeHtml(d, workLineMap, inputMaps);
            return `
                <tr>
                    <td style="white-space:nowrap;line-height:1.3;">${_fmtTxDateCell(_txRecordStamp(d))}</td>
                    <td style="white-space:nowrap;">${inspDateHtml}</td>
                    <td style="white-space:nowrap;">${d.carModel || '-'}</td>
                    <td style="white-space:nowrap;"><strong>${d.partName || '-'}</strong></td>
                    <td style="white-space:nowrap;">${d.color || '-'}</td>
                    <td style="white-space:nowrap;">${d.supplier || '-'}</td>
                    <td class="col-inj-lot">${_lotBreakdownHtml(d)}</td>
                    <td style="text-align:right;white-space:nowrap;">${UIUtils.formatNumber(d.quantity)}</td>
                    ${isIncoming ? `<td style="text-align:right;white-space:nowrap;">${_inspQtyCellHtml(qtyMatch)}</td>
                    <td style="white-space:nowrap;">${_inspMatchBadgeHtml(qtyMatch)}</td>` : ''}
                    <td style="text-align:right;white-space:nowrap;">${UIUtils.formatNumber(value)}</td>
                    <td>
                        ${typeCell}
                        ${isReset ? `<span style="margin-left:4px;font-size:0.72rem;background:#dc2626;color:#fff;padding:1px 6px;border-radius:10px;">재고오류 초기화</span>` : ''}
                        ${isReset && d.stockBefore != null ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">${UIUtils.formatNumber(d.stockBefore)} EA → ${d.stockAfterTarget != null ? UIUtils.formatNumber(d.stockAfterTarget) : '0'} EA</div>` : ''}
                        ${isReset && d.resetReason ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">사유: ${_escapeHtml(d.resetReason)}</div>` : ''}
                        ${!isReset && d.returnReason ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">사유: ${d.returnReason}</div>` : ''}
                        ${!isIncoming && d.refWorkId ? `<div style="font-size:0.68rem;color:var(--text-muted);margin-top:2px;">작업연동</div>` : ''}
                    </td>
                    ${isIncoming ? `<td style="white-space:nowrap;">
                        ${_renderRouteBadge(d, path)}
                        ${path.detail ? `<div style="font-size:0.7rem;color:var(--text-muted);margin-top:3px;max-width:220px;
                            white-space:normal;line-height:1.35;" title="${_escapeHtml(path.detail)}">${_escapeHtml(path.detail)}</div>` : ''}
                        ${(d._groupCount > 1) ? `<div style="font-size:0.68rem;color:var(--text-muted);margin-top:2px;">검사 1건 · 입고 ${d._groupCount}건 합쳐 표시</div>` : ''}
                    </td>
                    <td style="white-space:nowrap;font-size:0.85rem;">${who ? _escapeHtml(who) : '<span style="color:var(--text-muted);font-size:0.78rem;">미등록</span>'}</td>` : `<td style="white-space:nowrap;font-size:0.85rem;">${outgoingActor ? _escapeHtml(outgoingActor) : '<span style="color:var(--text-muted);font-size:0.78rem;">미등록</span>'}</td>`}
                    <td style="white-space:nowrap;">${actionCell}</td>
                </tr>
            `;
        }).join('');
    }

    // 입출고 기록 1건의 '경로'를 분류한다.
    //   입고 → 수입검사 / 현장 반납 / 수동입고,  출고 → 생산 차감 / 수동 차감
    // (source 문자열이 시기별로 제각각이라 한 곳에서만 판별한다)
    function _invRoute(d) {
        const src  = String((d && d.source) || '').trim();
        const oType = String((d && d.outgoingType) || '').trim();

        if (d && _isUnmatchedActionRecord(d)) {
            const reason = String(d.resetReason || d.note || '').trim();
            if (d.unmatchedAction === 'absorb') {
                return {
                    label: '미차감 반영',
                    color: '#b45309',
                    detail: reason || '보유 LOT에서 미차감분 FIFO 차감 · 표시 재고 감소'
                };
            }
            return {
                label: '미차감 리셋',
                color: '#0369a1',
                detail: reason || '미차감만 0 · 표시 재고 유지'
            };
        }
        if (d && _isQtyCorrectionRecord(d)) {
            return {
                label: '수량 정정 입고',
                color: '#b45309',
                detail: String(d.note || d.resetReason || '').trim() || '실제 수량 정정'
            };
        }
        if (d && _isStockCountAdjustmentRecord(d)) {
            return {
                label: '재고실사 보정',
                color: '#b45309',
                detail: String(d.resetReason || d.note || d.source || '').trim() || '실사수량 반영'
            };
        }
        if (d && d.type === '출고') {
            const paintLine = _resolveOutgoingPaintLine(d, null, _buildPaintLineFromInputMap());
            if (paintLine === '도장-A' || paintLine === '도장-B') {
                return {
                    label: paintLine,
                    color: paintLine === '도장-B' ? '#c2410c' : '#6d28d9',
                    detail: src || oType || '생산출고 → 도장 투입'
                };
            }
            if (oType === '외주처') {
                return { label: '외주 출고', color: '#0f766e', detail: d.outsourcingName || '외주처' };
            }
            const isProd = src === '도장 작업 출고' || src === '도장 입고' || src === '사출 창고 생산출고' || oType === '생산출고';
            return isProd
                ? { label: '생산 차감', color: '#7c3aed', detail: src || oType || '도장 투입' }
                : { label: '수동 차감', color: '#dc2626', detail: src || oType || '수기 출고' };
        }
        if (d && _isStockErrorResetRecord(d)) {
            return { label: '재고 오류 초기화', color: '#dc2626', detail: _formatResetHistoryDetail(d) };
        }
        if (d && _isStockBaselineRecord(d)) {
            const reason = String(d.baselineReason || d.resetReason || d.note || '').trim();
            return {
                label: '현재고 확정',
                color: '#0f766e',
                detail: reason || '재고 계산 기준점 · 이전 이력은 조회만'
            };
        }
        if (d && _isSiteReturnInbound(d)) {
            return {
                label: '현장 반납',
                color: '#059669',
                detail: src || '도장현장 반납 · 출고분의 재입고'
            };
        }
        // 입고: source 가 비어있어도 검사일(inspDate)이 있으면 수입검사 연동 건이다.
        const fromInsp = /수입검사/.test(src) || !!(d && (d.inspDate || d.inspId));
        if (!fromInsp) {
            return { label: '수동입고', color: '#0891b2', detail: src || '수기 등록' };
        }
        // 연동돼 있어야 할 수입검사가 실제로 없으면(검사건 삭제 등) 정상 입고처럼 보이면 안 된다.
        if (!_findLinkedInspectionId(d)) {
            const delParts = [];
            if (d.inspDeleteReason) delParts.push('사유: ' + String(d.inspDeleteReason).trim());
            if (d.inspDeletedBy) delParts.push('삭제: ' + String(d.inspDeletedBy).trim());
            if (d.inspDeletedAt) delParts.push(String(d.inspDeletedAt).slice(0, 16).replace('T', ' '));
            const detail = delParts.length
                ? '수입검사 기록 삭제됨 · ' + delParts.join(' · ')
                : '⚠ 연결된 수입검사 이력 없음 · ' + (src || '검사 합격 입고');
            return { label: '수입검사 없음', color: '#dc2626', detail: detail };
        }
        return { label: '수입검사', color: '#2563eb', detail: src || '검사 합격 입고' };
    }

    // 경로 배지의 이동 대상 — 수입검사 → 검사 이력, 생산 차감 → 작업 실적, 수동입고 → 입고 이력
    function _routeLinkFor(d, route) {
        if (!d || !route) return null;
        if (route.label === '수입검사') {
            const inspId = _findLinkedInspectionId(d);
            if (!inspId) return null;
            return {
                onclick: `InjectionWarehouseModule.openLinkedInspection('${inspId}')`,
                title: '사출 수입검사 이력 보기'
            };
        }
        if (route.label === '생산 차감') {
            return {
                onclick: `InjectionWarehouseModule.openLinkedPaintWork('${d.id}')`,
                title: '도장 작업 실적으로 이동'
            };
        }
        if (route.label === '수동입고' || route.label === '직접 입고' || route.label === '현장 반납') {
            const em = encodeURIComponent(d.carModel || '');
            const ep = encodeURIComponent(d.partName || '');
            return {
                onclick: `InjectionWarehouseModule.openManualIncomingHistory('${em}','${ep}')`,
                title: route.label === '현장 반납' ? '입고 이력에서 이 반납 건 보기' : '입고 이력에서 이 품목 보기'
            };
        }
        return null;
    }

    function _renderRouteBadge(d, route) {
        const badgeStyle = `font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:4px;
                        border:1px solid ${route.color}44;background:${route.color}12;color:${route.color};`;
        const link = _routeLinkFor(d, route);
        if (!link) {
            return `<span style="${badgeStyle}">${route.label}</span>`;
        }
        return `<a href="javascript:void(0)" title="${link.title}"
                    onclick="event.preventDefault();event.stopPropagation();${link.onclick}"
                    style="${badgeStyle}display:inline-flex;align-items:center;gap:2px;text-decoration:none;cursor:pointer;">
                    ${route.label}
                    <span class="material-symbols-outlined" style="font-size:12px;">open_in_new</span>
                </a>`;
    }

    /** 생산 차감 출고 → 연동된 도장 작업 실적 보기 (계획은 이미 완료된 상태) */
    function openLinkedPaintWork(recordId) {
        const d = Storage.getById(STORE, recordId);
        if (!d) { UIUtils.toast('기록을 찾을 수 없습니다.', 'error'); return; }

        let work = null;
        const refWorkId = String(d.refWorkId || '').trim();
        if (refWorkId) {
            work = Storage.getById(DB.STORES.PAINTING_WORK, refWorkId);
        }
        if (!work) {
            const planId = String(d.planId || '').trim();
            if (planId) {
                work = (Storage.getAll(DB.STORES.PAINTING_WORK) || []).find(function(w) {
                    return String(w.planId || '') === planId;
                }) || null;
            }
        }
        if (!work) {
            const day = String(d.date || '').slice(0, 10);
            const injPart = String(d.partName || '').trim();
            const car = String(d.carModel || '').trim();
            const lotNo = String(d.lotNo || '').trim();
            const candidates = (Storage.getAll(DB.STORES.PAINTING_WORK) || []).filter(function(w) {
                if (day && String(w.date || '').slice(0, 10) !== day) return false;
                if (car && String(w.carModel || '').trim() && String(w.carModel || '').trim() !== car) return false;
                // 출고 LOT이 작업 lots[]에 포함되면 동일 실적으로 본다
                if (lotNo && Array.isArray(w.lots) && w.lots.length) {
                    return w.lots.some(function(l) {
                        return String(l.lotNo || '').trim() === lotNo ||
                            String(l.partName || '').trim() === injPart;
                    });
                }
                return injPart && (
                    String(w.partName || '').trim() === injPart ||
                    (Array.isArray(w.lots) && w.lots.some(function(l) {
                        return String(l.partName || '').trim() === injPart;
                    }))
                );
            });
            if (candidates.length === 1) work = candidates[0];
            else if (candidates.length > 1) {
                candidates.sort(function(a, b) {
                    return String(b.registeredAt || b.date || '').localeCompare(String(a.registeredAt || a.date || ''));
                });
                work = candidates[0];
            }
        }

        if (!work || !work.id) {
            // 창고 직접 생산출고(실적 미연동) → 예약 계획으로 안내
            const detail = (typeof ProductionPlanModule !== 'undefined' && ProductionPlanModule._getInjReserveDetail)
                ? ProductionPlanModule._getInjReserveDetail(d.partName || '', d.carModel || '', d.color || '', { skipWarehouseConsume: true })
                : null;
            const candidates = []
                .concat((detail && detail.pendingPlans) || [])
                .concat((detail && detail.inProgressPlans) || []);
            let planId = String(d.planId || '').trim();
            if (!planId && candidates.length) {
                const day = String(d.date || '').slice(0, 10);
                const sameDay = candidates.find(function(p) { return String(p.date || '').slice(0, 10) === day; });
                planId = String((sameDay || candidates[0]).id || '').trim();
            }
            if (planId && typeof PaintingWorkModule !== 'undefined' && typeof PaintingWorkModule.goToWorkFromPlan === 'function') {
                UIUtils.closeModal();
                UIUtils.toast('도장 실적 미연동 출고입니다. 예약 계획 실적입력으로 이동합니다.', 'info');
                PaintingWorkModule.goToWorkFromPlan(planId);
                return;
            }
            UIUtils.toast('연동된 도장 작업 실적을 찾을 수 없습니다. (창고 직접 출고 — 예약 계획에서 실적을 입력하세요)', 'warning');
            return;
        }

        const line = String(work.line || d.paintLine || '');
        const pageId = /도장[-\s]?B|\(B\)|B\s*라인|^B$/i.test(line) ? 'painting-work-b' : 'painting-work-a';

        UIUtils.closeModal();
        if (typeof Router !== 'undefined') Router.navigate(pageId);
        setTimeout(function() {
            if (typeof PaintingWorkModule !== 'undefined' && typeof PaintingWorkModule.openWorkViewPage === 'function') {
                PaintingWorkModule.openWorkViewPage(work.id);
            } else {
                UIUtils.toast('도장 작업 모듈을 불러올 수 없습니다.', 'error');
            }
        }, 300);
    }

    /** 수동입고 → 입고 이력 탭에서 해당 품목으로 필터 (권한 무관 조회) */
    function openManualIncomingHistory(carModelEnc, partNameEnc) {
        UIUtils.closeModal();
        _filterTxHistoryFor('incoming', carModelEnc, partNameEnc);
    }

    function _incomingPathLabel(d) {
        const route = _invRoute(d);
        if (route.label === '수동입고') {
            return { label: '직접 입고', color: route.color, detail: route.detail };
        }
        return { label: route.label, color: route.color, detail: route.detail };
    }

    /** 입고 기록 1건의 LOT 목록. lots[] 우선, 없으면 대표 lotNo. */
    function _inboundLotList(d) {
        if (Array.isArray(d && d.lots) && d.lots.length) {
            return d.lots.map(function (l) {
                return { lotNo: String((l && l.lotNo) || '').trim(), qty: Number(l && l.qty) || 0 };
            }).filter(function (l) { return l.lotNo || l.qty > 0; });
        }
        const lotNo = String((d && d.lotNo) || '').trim();
        if (!lotNo) return [];
        return [{ lotNo: lotNo, qty: Number(d && d.quantity) || 0 }];
    }

    /** 같은 수입검사(inspId)로 들어온 입고 기록을 1행으로 합친다.
     *  성적서 LOT을 따로 입고하고 나머지를 전체입고하면 이력이 두 줄로 갈라진다. */
    function _mergeInboundRecords(list) {
        if (!list || !list.length) return null;
        if (list.length === 1) return list[0];
        const sorted = list.slice().sort(function (a, b) {
            return _txRecordStamp(b).localeCompare(_txRecordStamp(a));
        });
        const lotsMap = {};
        const lotOrder = [];
        sorted.forEach(function (d) {
            _inboundLotList(d).forEach(function (l) {
                const n = l.lotNo || '-';
                if (!lotsMap[n]) {
                    lotsMap[n] = { lotNo: n, qty: 0 };
                    lotOrder.push(n);
                }
                lotsMap[n].qty += Number(l.qty) || 0;
            });
        });
        const lots = lotOrder.map(function (n) { return lotsMap[n]; });
        const quantity = lots.reduce(function (s, l) { return s + (Number(l.qty) || 0); }, 0);
        const primary = sorted[0];
        return Object.assign({}, primary, {
            lots: lots,
            lotNo: (lots[0] && lots[0].lotNo) || primary.lotNo,
            quantity: quantity,
            _groupIds: sorted.map(function (d) { return d.id; }),
            _groupCount: sorted.length
        });
    }

    function _siblingsForInbound(d) {
        if (!d) return [];
        const inspId = String(d.inspId || '').trim();
        const all = Storage.getAll(STORE) || [];
        if (!inspId) return [d];
        const sibs = all.filter(function (x) {
            return x && x.type === '입고'
                && String(x.inspId || '') === inspId
                && !_isSiteReturnInbound(x)
                && !_isStockBaselineRecord(x);
        });
        return sibs.length ? sibs : [d];
    }

    function _groupIncomingByInspection(rows) {
        const seen = {};
        const out = [];
        (rows || []).forEach(function (d) {
            const inspId = String((d && d.inspId) || '').trim();
            if (!inspId) { out.push(d); return; }
            if (seen[inspId]) return;
            seen[inspId] = true;
            const sibs = rows.filter(function (x) {
                return String((x && x.inspId) || '') === inspId;
            });
            out.push(_mergeInboundRecords(sibs) || d);
        });
        return out;
    }

    /** LOT별 수량 표시 — d.lotNo만 보면 lots[]가 여러 건이어도 항상 첫 LOT 하나만 보인다
     *  (d.lotNo는 대표값으로 항상 채워져 있어 "d.lotNo || lots 목록" 같은 폴백이 절대 lots로
     *  안 넘어감). lots[]가 있으면 그걸 우선해서 LOT마다 수량을 같이 보여준다. */
    function _lotBreakdownHtml(d) {
        const lots = (Array.isArray(d && d.lots) && d.lots.length)
            ? d.lots
            : ((d && String(d.lotNo || '').trim())
                ? [{ lotNo: d.lotNo, qty: d.quantity }]
                : []);
        if (!lots.length) return '-';
        return '<div class="inj-lot-chips">' + lots.map(function (l) {
            return '<span style="display:inline-flex;align-items:center;gap:4px;' +
                'padding:1px 8px;border-radius:999px;background:var(--bg-secondary);border:1px solid var(--border-color);' +
                'font-family:monospace;font-size:0.82rem;white-space:nowrap;">' +
                _escapeHtml((l && l.lotNo) || '-') +
                '<strong>(' + UIUtils.formatNumber(Number(l && l.qty) || 0) + ')</strong></span>';
        }).join('') + '</div>';
    }

    function openIncomingTxView(id) {
        const raw = Storage.getById(STORE, id);
        if (!raw) { UIUtils.toast('기록을 찾을 수 없습니다.', 'error'); return; }
        const d = _mergeInboundRecords(_siblingsForInbound(raw)) || raw;

        const mats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const mat = mats.find(m => m.carModel === d.carModel && m.injPartName === d.partName);
        const price = Number(mat ? mat.unitPrice : 0) || 0;
        const value = (Number(d.quantity) || 0) * price;
        const path = _incomingPathLabel(d);
        const qtyMatch = _inspQtyMatchForInbound(d);

        const inspCtx = _buildInspDateContext();
        const inspDateHtml = _inspDateLinkHtml(d, _formatInspDateCell(d, true, inspCtx.inspDateMap, inspCtx.inboundInspMap));

        const who = d.resetBy || _formatActorLabel(d.receivedBy || d.outgoingBy || '');
        const isReset = _isStockErrorResetRecord(d);
        const row = (label, val) => `
            <div style="display:flex;gap:8px;padding:6px 0;border-bottom:1px solid var(--border-color);">
                <span style="min-width:96px;font-size:0.82rem;color:var(--text-muted);flex-shrink:0;">${label}</span>
                <span style="font-size:0.88rem;color:var(--text-primary);word-break:break-word;">${val}</span>
            </div>`;

        const adminDel = _isAdminUser()
            ? `<button class="btn btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                    onclick="UIUtils.closeModal();InjectionWarehouseModule.remove('${id}')">삭제</button>`
            : '';

        const resetRows = isReset ? `
                ${row('초기화 구분', '<span style="font-weight:700;color:#dc2626;">재고 오류 초기화</span>')}
                ${row('초기화 사유', _escapeHtml(d.resetReason || '-'))}
                ${row('초기화 전 재고', d.stockBefore != null ? UIUtils.formatNumber(d.stockBefore) + ' EA' : '-')}
                ${row('초기화 후 목표', d.stockAfterTarget != null ? UIUtils.formatNumber(d.stockAfterTarget) + ' EA' : '0 EA')}
                ${row('보정 입고량', UIUtils.formatNumber(d.quantity || 0) + ' EA')}
                ${row('초기화 일시', _escapeHtml(String(d.resetAt || d.date || '-').slice(0, 19).replace('T', ' ')))}
        ` : '';

        UIUtils.showModal(
            '<span class="material-symbols-outlined" style="vertical-align:middle;color:' + (isReset ? '#dc2626' : 'var(--accent-blue)') + ';">' +
            (isReset ? 'warning' : 'inventory_2') + '</span> ' +
            (isReset ? '재고 오류 초기화 이력' : '입고 이력 상세'),
            `<div style="margin-bottom:12px;">
                ${_renderRouteBadge(d, path)}
                ${path.detail ? `<div style="margin-top:6px;font-size:0.82rem;color:var(--text-secondary);line-height:1.5;">${_escapeHtml(path.detail)}</div>` : ''}
            </div>
            <div style="background:var(--bg-secondary);border-radius:10px;padding:12px 14px;">
                ${resetRows}
                ${row('창고 입고일', _escapeHtml((d.date || '-') + (d.time ? ' ' + d.time : '')))}
                ${isReset ? '' : row('수입검사일', inspDateHtml)}
                ${row('차종', _escapeHtml(d.carModel || '-'))}
                ${row('품명', '<strong>' + _escapeHtml(d.partName || '-') + '</strong>')}
                ${row('컬러', _escapeHtml(d.color || '-'))}
                ${row('사출처', _escapeHtml(d.supplier || '-'))}
                ${(d._groupCount > 1) ? row('입고 기록', '같은 수입검사 입고 ' + d._groupCount + '건을 합쳐 표시') : ''}
                ${row('LOT번호', _lotBreakdownHtml(d))}
                ${isReset ? '' : row('수량', UIUtils.formatNumber(d.quantity || 0) + ' EA')}
                ${isReset ? '' : row('검사 합격수량', qtyMatch.status === 'na'
                    ? '<span style="color:var(--text-muted);">-</span>'
                    : (qtyMatch.inspQty
                        ? UIUtils.formatNumber(qtyMatch.inspQty) + ' EA'
                        : '<span style="color:var(--accent-red);font-weight:700;">-</span>'))}
                ${isReset ? '' : row('수량 대조', _inspMatchBadgeHtml(qtyMatch))}
                ${isReset ? '' : row('금액', UIUtils.formatNumber(value) + '원')}
                ${row('입고자', _escapeHtml(who || '미등록'))}
                ${row('비고', _escapeHtml(d.note || d.source || '-'))}
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
             ${(!isReset && d.type === '입고' && !_findLinkedInspectionId(d))
                ? `<button class="btn btn-primary" style="background:#dc2626;border-color:#dc2626;" onclick="InjectionWarehouseModule.goRegisterInspectionFor('${id}')">
                        <span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">fact_check</span> 수입검사 등록</button>`
                : ''}
             ${isReset ? '' : `<button class="btn btn-primary" onclick="UIUtils.closeModal();InjectionWarehouseModule.openEditModal('${id}')">수정</button>`}
             ${adminDel}`,
            'min(720px, calc(100vw - 32px))'
        );
    }

    /** "직접 입고(미검사)" 건의 「보기」 상세에서 곧바로 사출 수입검사 등록으로 이동 —
     *  차종·품명·컬러·LOT·수량을 그대로 채워 넘겨, 검사자가 값을 다시 옮겨 적지 않게 한다.
     *  등록 후에는 사출명+LOT번호 일치로 이 창고 기록과 자동 연결된다. */
    function goRegisterInspectionFor(id) {
        const d = Storage.getById(STORE, id);
        if (!d) { UIUtils.toast('기록을 찾을 수 없습니다.', 'error'); return; }
        const prefill = {
            carModel: d.carModel || '',
            partName: d.partName || '',
            color: d.color || '',
            lots: (d.lots && d.lots.length)
                ? d.lots.map(function (l) { return { lotNo: l.lotNo || '', qty: Number(l.qty) || 0 }; })
                : [{ lotNo: d.lotNo || '', qty: Number(d.quantity) || 0 }],
            note: '수입검사 이전 직접 입고건 사후 등록 (창고 입고일 ' + (d.date || '-') + ')'
        };
        UIUtils.closeModal();
        Router.navigate('injection-incoming');
        setTimeout(function () {
            if (typeof InjectionIncomingModule !== 'undefined' && InjectionIncomingModule.openAddModal) {
                InjectionIncomingModule.openAddModal(prefill);
            }
        }, 150);
    }

    // 창고 LOT 형식 유효성 — RST + 숫자, 또는 유효한 YYMMDD(6자리 날짜)만 정상.
    // 빈 값·'무표기'·자릿수/날짜 오류는 모두 형식 오류(대시보드 "사출 LOT 형식 오류"와 동일 기준).
    function _isValidLotFormat(v) {
        const s = String(v == null ? '' : v).trim();
        if (!s || s === '무표기') return false;
        if (/^RST\d+$/i.test(s)) return true;
        if (!/^\d{6}$/.test(s)) return false;
        const yy = parseInt(s.slice(0, 2), 10);
        const mm = parseInt(s.slice(2, 4), 10);
        const dd = parseInt(s.slice(4, 6), 10);
        const fy = yy >= 50 ? 1900 + yy : 2000 + yy;
        const d = new Date(fy, mm - 1, dd);
        return d.getFullYear() === fy && d.getMonth() === mm - 1 && d.getDate() === dd;
    }

    // 표시용 LOT 키 — 빈 값/공백은 '무표기'로 통일 (currentLots 표시 기준과 동일).
    function _lotKey(v) { return (String(v == null ? '' : v).trim() || '무표기'); }

    // 레코드가 (차종/품명/컬러) 일치하고, 최상위 lotNo 또는 lots[] 안에 targetLot 을 포함하는가.
    // 무표기 LOT은 lots[] 배열 안에만 있고 최상위 lotNo 는 다른 대표 LOT일 수 있어,
    // 최상위만 비교하면 못 찾는다("변경할 재고 없음" 버그). lots[] 까지 훑는다.
    function _recordMatchesLot(d, carModel, partName, color, targetLot) {
        if (d.carModel !== carModel || d.partName !== partName || (d.color || '') !== (color || '')) return false;
        if (Array.isArray(d.lots) && d.lots.length > 0) {
            return d.lots.some(l => _lotKey(l.lotNo) === targetLot);
        }
        return _lotKey(d.lotNo) === targetLot;
    }

    // 레코드의 LOT을 oldLot → newLot 으로 교체한 updates 객체 생성.
    // lots[] 가 있으면 그 안의 해당 항목만 바꾸고, 최상위 lotNo 는 그게 대표였을 때만 교체(다른 대표 LOT 보존).
    function _buildLotRenameUpdates(d, oldLot, newLot) {
        const updates = {};
        if (Array.isArray(d.lots) && d.lots.length > 0) {
            updates.lots = d.lots.map(l => (_lotKey(l.lotNo) === oldLot ? { ...l, lotNo: newLot } : l));
            if (_lotKey(d.lotNo) === oldLot) updates.lotNo = newLot;
        } else {
            updates.lotNo = newLot;
        }
        return updates;
    }

    // 품목 클릭 시 LOT 상세 팝업
    function showPartDetail(carModel, partName, color) {
        const data = Storage.getAll(STORE);
        const mats = Storage.getAll(DB.STORES.INJECTION_MATERIALS);

        const items = _filterProductRecords(carModel, partName, color)
            .slice()
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        const stockItems = _recordsForStockCalc(items);
        const baselineRec = _findLatestStockBaseline(items);

        const mat   = mats.find(m => m.carModel === carModel && m.injPartName === partName);
        const price = Number(mat ? mat.unitPrice : 0) || 0;

        const { balance, lots: lotList } = StockDetailUI.lotBalancesFromRecords(stockItems, { positiveOnly: false });
        const stock = balance.total;

        const currentLots = lotList
            .map(l => ({ lot: l.lotNo, qty: l.qty, date: l.date, supplier: l.supplier }))
            .filter(item => item.qty !== 0)
            .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.lot.localeCompare(b.lot));

        // 출고 리스트업 대기분 반영 — 이미 담은 LOT은 가용 수량에서 빼고 재선택 불가
        const listupPendingByLot = _getPendingOutgoingByLot(carModel, partName, color, null);
        const fifoHead = _getNextFifoLot(carModel, partName, color, null);
        const fifoHeadLotNo = fifoHead ? fifoHead.lotNo : '';

        const unmatchedQty   = balance.unmatched || 0;
        const corruptedCount = balance.corrupted.length;
        const physicalLotSum = currentLots
            .filter(function(l) { return l.lot !== InvCalc.UNMATCHED && (Number(l.qty) || 0) > 0; })
            .reduce(function(s, l) { return s + (Number(l.qty) || 0); }, 0);
        // 입출고 이력 표는 전체 원장 유지(기준점 이전 포함). 재고 숫자만 기준점 이후.
        const showHistoryActions = _isAdminUser();
        const historySteps = InvCalc.replaySteps(items).slice().reverse();
        const historyRows = historySteps.map(function(step, idx) {
            return _renderInvHistoryRow(step, idx === 0, showHistoryActions);
        }).join('');
        const _cmJs = carModel.replace(/'/g, "\\'");
        const _pnJs = partName.replace(/'/g, "\\'");
        const _clJs = (color || '').replace(/'/g, "\\'");
        const _emJs = encodeURIComponent(carModel);
        const _epJs = encodeURIComponent(partName);
        const _ecJs = encodeURIComponent(color || '');
        const _resolvedDetailColor = _resolveMasterColor(carModel, partName, color, mats);
        const _isAliasDetail = color && _resolvedDetailColor &&
            _normKeyStr(color) !== _normKeyStr(_resolvedDetailColor) &&
            _colorsMatch(color, _resolvedDetailColor);
        const canEditLot = _canEditWarehouseLot();
        const canDeleteLot = _isAdminUser();
        const baselineStamp = baselineRec ? InvCalc.recordStamp(baselineRec) : '';
        const baselineBanner = baselineRec ? `
            <div style="margin-bottom:14px;padding:10px 12px;border-radius:8px;border:1px solid rgba(15,118,110,.3);
                        background:rgba(15,118,110,.07);font-size:0.8rem;line-height:1.5;color:var(--text-secondary);">
                <strong style="color:#0f766e;">재고 계산 기준</strong>
                · ${ _escapeHtml(baselineStamp || String(baselineRec.date || '').slice(0, 16)) }
                확정 이후 입출고만 현재 재고·LOT에 반영됩니다. 아래 입출고 이력·입고/출고 이력 탭의 과거 기록은 그대로 조회됩니다.
            </div>` : `
            <div style="margin-bottom:14px;padding:10px 12px;border-radius:8px;border:1px solid rgba(245,158,11,.35);
                        background:rgba(245,158,11,.07);font-size:0.8rem;line-height:1.5;color:var(--text-secondary);">
                아직 <strong>현재고 확정</strong>이 없습니다. 과거 전체 이력으로 재고를 계산 중입니다.
                ${_isAdminUser() ? '관리자는 상단 <strong>현재고 확정</strong>으로 기준점을 만들 수 있습니다.' : ''}
            </div>`;

        // LOT별 수입검사 정보 — 그 LOT을 들여온 입고 기록에 박힌 값을 우선 쓰고,
        // 없으면 검사 테이블에서 찾는다(구 데이터). 사출 LOT 옆에 검사일이 같이 보여야
        // 창고에서 바로 "이 물건이 언제 검사받은 것인지" 확인할 수 있다.
        const _lotInspMap = {};
        items.filter(r => r.type !== '출고').forEach(r => {
            const rows2 = (r.lots && r.lots.length) ? r.lots : (r.lotNo ? [{ lotNo: r.lotNo }] : []);
            rows2.forEach(l => {
                const key = _lotKey(l.lotNo);
                if (_lotInspMap[key]) return;
                const inspDate = l.inspDate || r.inspDate;
                if (inspDate) _lotInspMap[key] = { date: String(inspDate), inspId: r.inspId || '' };
            });
        });
        const _lotInspCell = (lotNo) => {
            const key = _lotKey(lotNo);
            let info = _lotInspMap[key];
            if (!info && typeof Trace !== 'undefined') {
                const r = Trace.resolveInjInspection(partName, lotNo, null);
                if (r.inspDate) info = { date: r.inspDate, inspId: r.inspId };
            }
            if (!info) {
                return '<span style="font-size:0.75rem;color:var(--text-muted);" title="연결된 수입검사 정보 없음">-</span>';
            }
            const text = String(info.date).replace('T', ' ').slice(0, 16);
            if (!info.inspId || !Storage.getById(DB.STORES.INJECTION_INSPECTIONS, String(info.inspId))) {
                return `<span style="font-size:0.8rem;white-space:nowrap;">${_escapeHtml(text)}</span>`;
            }
            return `<a href="javascript:void(0)" title="사출 수입검사 보기"
                onclick="event.preventDefault();event.stopPropagation();InjectionWarehouseModule.openLinkedInspection('${info.inspId}')"
                style="font-size:0.8rem;white-space:nowrap;color:var(--accent-blue);text-decoration:underline;cursor:pointer;">${_escapeHtml(text)}</a>`;
        };

        // 선입 역전(보관 LOT): 더 최신 LOT이 이 LOT보다 먼저 창고에 입고된 경우.
        // 출고 FIFO는 창고 입고일 기준이라 이 LOT이 뒤로 밀려 오래 남게 된다.
        const _stockedLots = currentLots.filter(x => x.qty > 0 && _isComparableLot(x.lot));
        const _lateLotInfo = (d) => {
            if (!(d.qty > 0) || !_isComparableLot(d.lot) || !d.date) return null;
            const lotNo = String(d.lot).trim();
            let newer = '';
            _stockedLots.forEach(x => {
                const ln = String(x.lot).trim();
                if (ln > lotNo && x.date && String(x.date) < String(d.date) && ln > newer) newer = ln;
            });
            return newer || null;
        };
        const rows = currentLots.map(d => {
            const _lotJs = d.lot.replace(/'/g, "\\'");
            const isNeg = d.qty < 0;
            const _lateNewer = _lateLotInfo(d);
            const lateBadge = _lateNewer
                ? _fifoInversionBadge(_lateNewer, '선입 역전',
                    '더 최신 LOT ' + _lateNewer + '이(가) 이 LOT(' + d.lot + ')보다 먼저 입고되어 있습니다. 시스템 FIFO는 입고일 기준이므로 이 오래된 LOT을 먼저 출고하도록 확인하세요.')
                : '';
            const pendingQty = listupPendingByLot[_normInvLotNo(d.lot)] || 0;
            const availQty = isNeg ? d.qty : Math.max(0, (Number(d.qty) || 0) - pendingQty);
            // 형식 오류 LOT(빈 값·무표기·잘못된 날짜) → 빨간 강조 + 배지로 어느 행이 문제인지 즉시 보이게 한다.
            const isBadLot = !isNeg && !_isValidLotFormat(d.lot);
            const isFifoHead = !!(fifoHeadLotNo && _normInvLotNo(d.lot) === fifoHeadLotNo && availQty > 0);
            const fifoBadge = isFifoHead
                ? ' <span style="font-size:0.65rem;background:#dcfce7;color:#15803d;border-radius:4px;padding:1px 5px;font-weight:700;">FIFO</span>'
                : '';
            const pendingBadge = pendingQty > 0
                ? ` <span title="출고 리스트업 대기 ${UIUtils.formatNumber(pendingQty)} EA" style="font-size:0.65rem;background:#fee2e2;color:#b91c1c;border-radius:4px;padding:1px 5px;font-weight:700;">리스트업 ${UIUtils.formatNumber(pendingQty)}</span>`
                : '';
            const badLotBadge = isBadLot
                ? ' <span title="LOT 번호 형식 오류 — 수량 보정으로 올바른 LOT을 입력하세요" style="font-size:0.65rem;background:#fee2e2;color:#b91c1c;border-radius:4px;padding:1px 5px;font-weight:700;">⚠ LOT 오류</span>'
                : '';
            const rowStyle = isNeg ? ' style="background:rgba(239,68,68,.06);"'
                : (isBadLot ? ' style="background:rgba(239,68,68,.1);"'
                : (_lateNewer ? ' style="background:rgba(234,88,12,.07);"'
                : (pendingQty > 0 && availQty <= 0 ? ' style="background:rgba(220,38,38,.04);opacity:0.85;"' : '')));
            const qtyCell = pendingQty > 0
                ? `<span style="text-decoration:line-through;color:var(--text-muted);font-weight:500;">${UIUtils.formatNumber(d.qty)}</span>
                   <span style="margin-left:6px;color:${availQty > 0 ? 'var(--accent-green)' : 'var(--text-muted)'};font-weight:700;">${UIUtils.formatNumber(availQty)}</span>`
                : UIUtils.formatNumber(d.qty);
            let outBtnHtml = '';
            if (!isNeg) {
                if (availQty <= 0) {
                    outBtnHtml = `<span style="font-size:0.72rem;color:var(--text-muted);white-space:nowrap;">리스트업 중</span>`;
                } else {
                    outBtnHtml = `<button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;color:#dc2626;border-color:#dc2626;"
                            title="이 LOT을 출고 목록에 추가 (가용 ${UIUtils.formatNumber(availQty)} EA)"
                            onclick="InjectionWarehouseModule.openOutgoingListupItemModal('${_cmJs}','${_pnJs}','${_clJs}','${_lotJs}',${availQty})">
                            출고
                        </button>`;
                }
            }
            return `
                <tr${rowStyle}>
                    <td style="white-space:nowrap;">${d.date || '-'}</td>
                    <td>${d.lot || '-'}${fifoBadge}${lateBadge}${pendingBadge}${badLotBadge}${isNeg ? ' <span title="입고보다 출고가 많아 어느 LOT에서도 차감하지 못한 수량" style="font-size:0.7rem;color:var(--accent-red);font-weight:700;">⚠ 과다출고</span>' : ''}</td>
                    <td style="white-space:nowrap;">${isNeg ? '-' : _lotInspCell(d.lot)}</td>
                    <td>${d.supplier || '-'}</td>
                    <td style="text-align:right; color:${isNeg ? 'var(--accent-red)' : 'var(--accent-green)'}; font-weight:600;">
                        ${qtyCell}
                    </td>
                    ${canEditLot ? `<td style="text-align:center;">
                        ${isNeg ? '' : `<button class="btn btn-sm ${isBadLot ? 'btn-primary' : 'btn-outline'}" style="font-size:0.72rem;padding:2px 8px;${isBadLot ? 'background:#7c3aed;border-color:#7c3aed;' : 'color:#7c3aed;border-color:#7c3aed;'}"
                            onclick="InjectionWarehouseModule.openLotEditModal('${_cmJs}','${_pnJs}','${_clJs}','${_lotJs}',${Number(d.qty) || 0})">
                            ${isBadLot ? 'LOT 입력' : '수량 보정'}
                        </button>`}
                    </td>` : ''}
                    <td style="text-align:center;">
                        ${outBtnHtml}
                        ${(canDeleteLot && !isNeg) ? `<button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;margin-left:4px;color:#991b1b;border-color:#991b1b;"
                                title="이 LOT의 입출고 기록을 완전히 삭제합니다(관리자 전용, 되돌릴 수 없음)"
                                onclick="InjectionWarehouseModule.openDeleteLotModal('${_cmJs}','${_pnJs}','${_clJs}','${_lotJs}',${Number(d.qty) || 0})">
                                삭제
                            </button>` : ''}
                    </td>
                </tr>
            `;
        }).join('');

        // 상세창 위에서 이력 삭제·LOT 수정 등을 한 뒤 다시 그릴 때, 옛 상세창을 스택에 쌓으면
        // '닫기' 시 삭제 전 화면이 되살아나 새로고침해야 반영된 것처럼 보인다 — 열린 상세창은 교체한다.
        const replaceOpenDetail = !!document.querySelector('#modal.active #modalBody [data-inj-part-detail]');
        UIUtils.showModal({
            replace: replaceOpenDetail,
            size: 'lg',
            title: `📦 ${carModel} · ${partName}${color ? ' · ' + color : ''}`,
            body: `
            <div data-inj-part-detail hidden></div>
            <!-- 기본 정보 + 입고/출고 버튼 -->
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;padding:10px 14px;
                        background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;flex-wrap:wrap;">
                <span><strong>${carModel}</strong></span>
                <span style="color:var(--text-muted);">·</span>
                <span><strong>${partName}</strong></span>
                ${color ? `<span style="color:var(--text-muted);">·</span><span>${color}</span>` : ''}
                ${_isAliasDetail ? `<span style="margin-left:6px;font-size:0.72rem;color:#b45309;font-weight:700;">⚠ 마스터 컬러: ${_resolvedDetailColor}</span>` : ''}
                <div style="margin-left:auto;display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;">
                    ${_isAliasDetail && _isAdminUser() ? `
                    <button class="btn btn-sm" style="font-size:0.78rem;background:#7c2d12;color:#fff;border-color:#7c2d12;"
                        onclick="InjectionWarehouseModule.deleteProductColorRecords('${_emJs}','${_epJs}','${_ecJs}')">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">delete_sweep</span>
                        ${color} 별칭 이력 삭제
                    </button>` : ''}
                    ${_isAdminUser() ? `
                    <button class="btn btn-sm btn-outline" style="font-size:0.78rem;color:#0f766e;border-color:#0f766e;"
                        title="현재 잔량 LOT을 재고 계산 기준점으로 확정합니다. 과거 이력은 삭제되지 않습니다."
                        onclick="InjectionWarehouseModule.openConfirmStockBaselineModal('${_emJs}','${_epJs}','${_ecJs}')">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">flag</span> 현재고 확정
                    </button>` : ''}
                    <button class="btn btn-sm btn-outline" style="font-size:0.78rem;color:#dc2626;border-color:#dc2626;"
                        onclick="InjectionWarehouseModule.openBulkOutgoingListupModal('${_cmJs}','${_pnJs}','${_clJs}')">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">output</span> 전체 출고
                    </button>
                    <button class="btn btn-sm btn-primary" style="font-size:0.78rem;"
                        onclick="UIUtils.closeModal();setTimeout(()=>InjectionWarehouseModule._openAddModalForPart('입고','${_cmJs}','${_pnJs}','${_clJs}'),80);">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">login</span> 입고
                    </button>
                </div>
            </div>
            ${baselineBanner}
            <div style="margin-bottom:14px;padding:8px 12px;background:rgba(220,38,38,0.05);border-left:3px solid var(--accent-red);border-radius:0 6px 6px 0;font-size:0.8rem;color:var(--text-secondary);">
                출고할 LOT 옆의 <strong style="color:#dc2626;">출고</strong> 버튼을 누르면 출고 목록에 담기고, 재고 현황 화면의 '출고 리스트업'에서 <strong>출고 완료</strong>를 눌러야 재고에서 차감됩니다.
                <strong>생산출고</strong>는 도착 라인(도장-A/B)을 선택하면 해당 라인 작업현황의 <strong>입고 처리</strong> 대상이 됩니다.
            </div>
            <div style="margin-bottom:16px; display:flex; gap:16px; flex-wrap:wrap;">
                <div style="background:var(--bg-secondary); padding:12px 20px; border-radius:8px; text-align:center;">
                    <div style="font-size:1.4rem; font-weight:700; color:var(--accent-blue);">${_fmtStockQty(stock)}</div>
                    <div style="font-size:0.8rem; color:var(--text-muted);">현재 재고 (EA)</div>
                </div>
                <div style="background:var(--bg-secondary); padding:12px 20px; border-radius:8px; text-align:center;">
                    <div style="font-size:1.4rem; font-weight:700; color:var(--accent-green);">${_fmtStockQty(stock * price)}</div>
                    <div style="font-size:0.8rem; color:var(--text-muted);">재고 금액 (₩)</div>
                </div>
                <div style="background:var(--bg-secondary); padding:12px 20px; border-radius:8px; text-align:center;">
                    <div style="font-size:1.4rem; font-weight:700;">${currentLots.filter(l => l.qty > 0).length}</div>
                    <div style="font-size:0.8rem; color:var(--text-muted);">보유 LOT 수</div>
                </div>
            </div>
            ${unmatchedQty ? `
            <div style="margin-bottom:14px;padding:12px 14px;border-radius:8px;
                        border:1px solid rgba(239,68,68,.35);background:rgba(239,68,68,.07);
                        font-size:0.82rem;line-height:1.55;">
                <div style="display:flex;align-items:flex-start;gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-red);flex-shrink:0;">error</span>
                    <div style="flex:1;">
                        <strong style="color:var(--accent-red);">미차감(과다출고)이 남아 있습니다.</strong>
                        <div style="margin-top:8px;padding:10px 12px;border-radius:6px;background:var(--bg-primary);border:1px solid var(--border-color);">
                            <div style="display:flex;flex-wrap:wrap;gap:12px 18px;font-size:0.8rem;">
                                <span>LOT 잔량 합계 <strong>${_fmtStockQty(physicalLotSum)}</strong></span>
                                <span>미차감(과다출고) <strong style="color:var(--accent-red);">−${_fmtStockQty(unmatchedQty)}</strong></span>
                                <span>표시 재고 <strong style="color:var(--accent-blue);">${_fmtStockQty(stock)}</strong></span>
                            </div>
                            <div style="margin-top:8px;color:var(--text-secondary);">
                                과거 출고가 입고보다 많아 생긴 미차감입니다. 이후 입고로 자동 상쇄되지 않으니,
                                <strong>이력을 확인</strong>한 뒤 <strong>반영</strong>할지 <strong>리셋</strong>할지 선택하세요.
                            </div>
                            <ul style="margin:8px 0 0;padding-left:18px;color:var(--text-secondary);">
                                <li><strong>반영</strong> — 현재 보유 LOT을 과다출고로 처리 → 표시 재고 <strong>${_fmtStockQty(stock)}</strong> → <strong>0</strong>으로 줄어듭니다 (실물이 실제로 부족했던 경우)</li>
                                <li><strong>리셋</strong> — 미차감만 0 · 표시 재고 <strong>${_fmtStockQty(stock)}</strong> 그대로 유지 (과거 출고 기록 자체가 착오였던 경우)</li>
                                <li><strong>이력 확인</strong> — 처리하지 않고 입출고 이력에서 원인 출고를 먼저 확인</li>
                            </ul>
                            <div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px;">
                                <button type="button" class="btn btn-sm btn-outline"
                                    onclick="document.getElementById('injInvHistorySection')&&document.getElementById('injInvHistorySection').scrollIntoView({behavior:'smooth',block:'start'})">
                                    <span class="material-symbols-outlined" style="font-size:0.9rem;">history</span> 이력 확인
                                </button>
                                ${_isAdminUser() ? `
                                <button type="button" class="btn btn-sm" style="background:#b45309;color:#fff;border-color:#b45309;"
                                    onclick="InjectionWarehouseModule.openUnmatchedActionModal('${_emJs}','${_epJs}','${_ecJs}','absorb',${unmatchedQty},${stock},${physicalLotSum})">
                                    <span class="material-symbols-outlined" style="font-size:0.9rem;">playlist_add_check</span> 반영 (재고 0)
                                </button>
                                <button type="button" class="btn btn-sm" style="background:#0369a1;color:#fff;border-color:#0369a1;"
                                    onclick="InjectionWarehouseModule.openUnmatchedActionModal('${_emJs}','${_epJs}','${_ecJs}','clear',${unmatchedQty},${stock},${physicalLotSum})">
                                    <span class="material-symbols-outlined" style="font-size:0.9rem;">restart_alt</span> 리셋 (재고 ${_fmtStockQty(stock)} 유지)
                                </button>` : `
                                <span style="font-size:0.75rem;color:var(--text-muted);align-self:center;">반영·리셋은 관리자만 실행할 수 있습니다.</span>`}
                            </div>
                        </div>
                    </div>
                </div>
            </div>` : ''}
            ${corruptedCount ? `
            <div style="margin-bottom:14px;padding:12px 14px;border-radius:8px;
                        border:1px solid rgba(180,83,9,.35);background:rgba(180,83,9,.07);
                        font-size:0.82rem;line-height:1.55;">
                <div style="display:flex;align-items:flex-start;gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;color:#b45309;flex-shrink:0;">warning</span>
                    <div style="flex:1;">
                        <strong style="color:#b45309;">수량 필드 불일치 ${corruptedCount}건</strong>
                        <div style="margin-top:6px;color:var(--text-secondary);">
                            일부 입출고 기록의 <code>quantity</code> 값이 LOT별 수량 합계와 다릅니다.
                            재고·LOT 계산은 이미 <strong>LOT 합계 기준</strong>이라 표시 숫자는 맞습니다.
                            경고만 없애려면 아래 버튼으로 quantity 필드를 LOT 합계에 맞추면 됩니다.
                            ${unmatchedQty ? '' : '<br><span style="color:var(--text-muted);">※ 미차감 반영/리셋과는 별개 이슈입니다.</span>'}
                        </div>
                        ${_isAdminUser() ? `
                        <div style="margin-top:10px;">
                            <button type="button" class="btn btn-sm" style="background:#b45309;color:#fff;border-color:#b45309;"
                                onclick="InjectionWarehouseModule.fixCorruptedQtyFields('${_emJs}','${_epJs}','${_ecJs}')">
                                <span class="material-symbols-outlined" style="font-size:0.9rem;">build</span>
                                수량 필드 맞추기 (${corruptedCount}건)
                            </button>
                        </div>` : `
                        <div style="margin-top:8px;font-size:0.75rem;color:var(--text-muted);">수량 필드 보정은 관리자만 실행할 수 있습니다.</div>`}
                    </div>
                </div>
            </div>` : ''}
            ${StockDetailUI.buildLotTableSection({
                headers: canEditLot
                    ? ['창고 입고일', '사출 LOT번호', '사출 수입검사일', '생산처', '현재 수량', '', '출고']
                    : ['창고 입고일', '사출 LOT번호', '사출 수입검사일', '생산처', '현재 수량', '출고'],
                colSpan: canEditLot ? 7 : 6,
                rowsHtml: rows
            })}


            <!-- 입출고 이력 -->
            <div id="injInvHistorySection" style="margin-top:18px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="font-size:17px;color:var(--text-muted);">history</span>
                <strong style="font-size:0.86rem;">입출고 이력</strong>
                <span style="font-size:0.75rem;color:var(--text-muted);">전체 ${items.length}건 · 최신순 (위가 최근)</span>
                <span style="font-size:0.72rem;color:var(--text-muted);margin-left:auto;">아래에서 위로 읽으면 재고 변화 흐름</span>
            </div>
            <div style="overflow:auto;margin-top:6px;max-height:380px;">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th style="white-space:nowrap;">창고 입출고 일시
                                <div style="font-weight:400;font-size:0.68rem;color:var(--text-muted);">수입검사 건은 검사일시 병기</div>
                            </th>
                            <th>구분</th>
                            <th>경로</th>
                            <th>LOT번호</th>
                            <th style="text-align:right;">입출고 수량</th>
                            <th style="text-align:right;">기존 수량</th>
                            <th style="text-align:right;">현재 수량</th>
                            <th>담당</th>
                            ${showHistoryActions ? '<th style="white-space:nowrap;">관리</th>' : ''}
                        </tr>
                    </thead>
                    <tbody>
                        ${historyRows || `<tr><td colspan="${showHistoryActions ? 9 : 8}" style="text-align:center;padding:20px;color:var(--text-muted);">입출고 이력이 없습니다.</td></tr>`}
                    </tbody>
                </table>
            </div>
            `,
            footer: `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`
        });
    }

    // LOT번호 수정 모달 — 동일 (차종/품명/컬러) 내 특정 LOT의 번호를 일괄 변경한다.
    function openLotRenameModal(carModel, partName, color, oldLot) {
        const _cmJs = carModel.replace(/'/g, "\\'");
        const _pnJs = partName.replace(/'/g, "\\'");
        const _clJs = (color || '').replace(/'/g, "\\'");
        const _olJs = oldLot.replace(/'/g, "\\'");
        const displayLot = oldLot === '무표기' ? '' : oldLot;

        UIUtils.showModal(
            'LOT번호 수정',
            `
            <div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;margin-bottom:14px;font-size:0.85rem;">
                <div><strong>${carModel}</strong> · ${partName}${color ? ' · ' + color : ''}</div>
                <div style="margin-top:4px;color:var(--text-muted);">기존 LOT번호: <strong>${oldLot === '무표기' ? '(미표기)' : oldLot}</strong></div>
            </div>
            <div class="form-group">
                <label class="form-label">새 LOT번호 (YYMMDD) <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="lotRenameInput" value="${displayLot}" maxlength="6"
                    placeholder="예: 250625" style="font-family:monospace; letter-spacing:1px;"
                    oninput="InjectionWarehouseModule.onLotInput(this, 'lotRenameMsg')">
                <div id="lotRenameMsg" style="margin-top:6px;font-size:0.8rem;"></div>
            </div>
            `,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="InjectionWarehouseModule.saveLotRename('${_cmJs}','${_pnJs}','${_clJs}','${_olJs}')">저장</button>`,
            'sm'
        );
    }

    async function saveLotRename(carModel, partName, color, oldLot) {
        const input = document.getElementById('lotRenameInput');
        const newLot = ((input || {}).value || '').trim();

        if (!/^\d{6}$/.test(newLot)) {
            UIUtils.toast('LOT번호는 YYMMDD 형식으로 6자리 숫자를 입력하세요.', 'warning');
            if (input) input.focus();
            return;
        }

        if (newLot === oldLot) {
            UIUtils.closeModal();
            return;
        }

        const data = Storage.getAll(STORE);
        const targets = data.filter(d => _recordMatchesLot(d, carModel, partName, color, oldLot));

        if (targets.length === 0) {
            UIUtils.toast('변경할 재고 기록을 찾을 수 없습니다.', 'error');
            return;
        }

        try {
            for (const d of targets) {
                await Storage.update(STORE, d.id, _buildLotRenameUpdates(d, oldLot, newLot));
            }
            UIUtils.closeModal();
            UIUtils.toast(`LOT번호가 ${newLot}(으)로 변경되었습니다.`, 'success');
            loadData();
            showPartDetail(carModel, partName, color);
        } catch (e) {
            console.error('LOT번호 수정 실패:', e);
            UIUtils.toast('LOT번호 수정 실패: ' + e.message, 'error');
        }
    }

    // LOT 정보 전체 수정 모달 — 입고일·생산처·LOT번호·현재 수량을 함께 편집한다.
    function openLotEditModal(carModel, partName, color, oldLot, currentQty) {
        if (!_canEditWarehouseLot()) {
            UIUtils.toast('수량 보정 권한이 있는 사용자만 LOT 수량을 수정할 수 있습니다.', 'warning');
            return;
        }
        const _cmJs = carModel.replace(/'/g, "\\'");
        const _pnJs = partName.replace(/'/g, "\\'");
        const _clJs = (color || '').replace(/'/g, "\\'");
        const _olJs = oldLot.replace(/'/g, "\\'");
        const displayLot = oldLot === '무표기' ? '' : oldLot;

        // 이 LOT의 대표 입고 기록에서 입고일·생산처 기본값 조회 (lots[] 안의 무표기도 매칭)
        const recs = (Storage.getAll(STORE) || []).filter(d =>
            d.type !== '출고' && _recordMatchesLot(d, carModel, partName, color, oldLot));
        recs.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        const primary = recs[0] || {};
        const dateOnly = String(primary.date || '').slice(0, 10);
        const supplier = String(primary.supplier || '').replace(/"/g, '&quot;');

        UIUtils.showModal(
            '수량 보정',
            `
            <div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;margin-bottom:14px;font-size:0.85rem;">
                <div><strong>${carModel}</strong> · ${partName}${color ? ' · ' + color : ''}</div>
                <div style="margin-top:4px;color:var(--text-muted);">기존 LOT번호: <strong>${oldLot === '무표기' ? '(미표기)' : oldLot}</strong></div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">입고일</label>
                    <input type="date" class="form-input" id="lotEditDate" value="${dateOnly}">
                </div>
                <div class="form-group">
                    <label class="form-label">생산처</label>
                    <input type="text" class="form-input" id="lotEditSupplier" value="${supplier}" placeholder="예: 알리">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">LOT번호 (YYMMDD) <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="lotEditLot" value="${displayLot}" maxlength="6"
                        placeholder="예: 250625" style="font-family:monospace;letter-spacing:1px;"
                        oninput="InjectionWarehouseModule.onLotInput(this, 'lotEditMsg')">
                    <div id="lotEditMsg" style="margin-top:6px;font-size:0.8rem;"></div>
                </div>
                <div class="form-group">
                    <label class="form-label">현재 수량 (EA) <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="lotEditQty" value="${Number(currentQty) || 0}" min="0"
                        inputmode="numeric" enterkeyhint="done" style="text-align:right;">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">처리 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="lotEditReason" class="form-textarea" rows="2"
                    placeholder="예: 실사 재고와 차이 확인 — 250 EA 부족분 반영"></textarea>
            </div>
            <div style="font-size:0.75rem;color:var(--text-muted);margin-top:2px;">※ 수량을 변경하면 차이만큼 재고 보정 입·출고가 자동으로 기록됩니다.</div>
            ${_buildAdjustNotifyHtml('injLotEdit')}
            `,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" style="background:#7c3aed;border-color:#7c3aed;" onclick="InjectionWarehouseModule.saveLotEdit('${_cmJs}','${_pnJs}','${_clJs}','${_olJs}',${Number(currentQty) || 0})">수량 보정 저장</button>`,
            'md'
        );
    }

    // 같은 LOT을 아주 짧은 시간 안에 반복 보정하는 것을 감지 — 저장할 때마다 차이만큼 레코드가
    // '추가'되는 방식이라(값을 덮어쓰는 게 아님), 재시도를 반복하면 매번 누적돼 실제 의도보다
    // 훨씬 큰 보정이 쌓이는 사고가 실제로 있었다(예: 47분 사이 5회 저장, 합계 13,338 EA).
    /** 이 날짜로 저장하면 이미 있는 "현재고 확정"(기준점)보다 이전이라 재고 계산에서
     *  조용히 제외되는지 확인한다 — _recordsForStockCalc가 기준점 이전 이동을 전부 걸러내기
     *  때문에, 관리자가 과거 날짜를 보정해도 "저장 성공"이라고만 뜨고 실제 재고 숫자는
     *  전혀 안 바뀌어 혼란을 준다(실제로 이런 사고가 있었다 — painting.js의 "사용일 변경"
     *  건도 같은 원리로 리스크가 있으나, 도장현장 재고는 기준재고 확정 기능이 없어 해당 없음). */
    function _baselineWarningFor(carModel, partName, color, newDate) {
        if (!newDate) return '';
        const all = _filterProductRecords(carModel, partName, color);
        const baseline = _findLatestStockBaseline(all);
        if (!baseline) return '';
        const cutDay = InvCalc.recordStamp(baseline).slice(0, 10);
        const editDay = String(newDate).slice(0, 10);
        if (!cutDay || !editDay || editDay >= cutDay) return '';
        return `⚠ 이 품목은 ${cutDay}에 "현재고 확정"(기준점)이 이미 있습니다.\n` +
            `기준점보다 이전 날짜(${editDay})로 저장하면, 이 보정은 재고 계산에서 조용히 제외되어 ` +
            `화면 재고 수치에는 반영되지 않습니다(과거 이력에는 남습니다).\n\n` +
            `그래도 이 날짜로 저장하시겠습니까?`;
    }

    function _recentLotEditWarning(carModel, partName, color, lotNo) {
        const WINDOW_MIN = 30;
        const now = Date.now();
        const all = Storage.getAll(STORE) || [];
        const recent = all.filter(d => {
            if (d.source !== '재고 수정 보정') return false;
            if (!_recordMatchesLot(d, carModel, partName, color, lotNo)) return false;
            const t = new Date(d.createdAt || d.date).getTime();
            return !isNaN(t) && (now - t) >= 0 && (now - t) <= WINDOW_MIN * 60000;
        });
        if (recent.length === 0) return '';
        const sum = recent.reduce((s, d) => s + (Number(d.quantity) || 0), 0);
        return `⚠ 최근 ${WINDOW_MIN}분 안에 같은 LOT을 이미 ${recent.length}번 보정했습니다(합계 ${UIUtils.formatNumber(sum)} EA).\n` +
               `저장할 때마다 차이만큼 새로 누적되니, 중복 저장이 아닌지 다시 확인해 주세요.\n\n그래도 계속하시겠습니까?`;
    }

    async function saveLotEdit(carModel, partName, color, oldLot, oldQty) {
        if (!_canEditWarehouseLot()) {
            UIUtils.toast('수량 보정 권한이 있는 사용자만 LOT 수량을 수정할 수 있습니다.', 'warning');
            return;
        }
        const newLot      = ((document.getElementById('lotEditLot')      || {}).value || '').trim();
        const newDate     = ((document.getElementById('lotEditDate')     || {}).value || '').trim();
        const newSupplier = ((document.getElementById('lotEditSupplier') || {}).value || '').trim();
        const newQty      = Number((document.getElementById('lotEditQty') || {}).value);
        const reasonEl     = document.getElementById('lotEditReason');
        const reason       = reasonEl ? reasonEl.value.trim() : '';

        if (!/^\d{6}$/.test(newLot)) {
            UIUtils.toast('LOT번호는 YYMMDD 형식 6자리 숫자로 입력하세요.', 'warning');
            return;
        }
        if (isNaN(newQty) || newQty < 0) {
            UIUtils.toast('현재 수량을 0 이상으로 입력하세요.', 'warning');
            return;
        }
        if (!reason) {
            UIUtils.toast('처리 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        const all = Storage.getAll(STORE) || [];
        const targets = all.filter(d => _recordMatchesLot(d, carModel, partName, color, oldLot));

        if (targets.length === 0) {
            UIUtils.toast('변경할 재고 기록을 찾을 수 없습니다.', 'error');
            return;
        }

        const delta = newQty - (Number(oldQty) || 0);

        // 확인 다이얼로그를 거치는 동안 모달 DOM이 바뀔 수 있으므로, 통보 대상은
        // 여기서(사용자가 실제로 체크한 시점) 미리 읽어 끝까지 값으로 들고 간다.
        const notifyEnabled = !!(document.getElementById('injLotEditNotifyEnable') || {}).checked;
        const notifyUserIds = Array.from(document.querySelectorAll('.injLotEdit-notify-user:checked'))
            .map(function(el) { return String(el.value || '').trim(); })
            .filter(Boolean);

        const proceed = () => {
            // ★ 이 보정을 적용했을 때 해당 품목의 전체 재고(모든 LOT 합산)가
            //   마이너스가 되면 그대로 진행하지 않고 먼저 확인을 받는다.
            //   (LOT 하나만 보고 수정하면 다른 LOT과 합산한 실제 재고가 이미
            //    부족한 상태를 놓쳐 마이너스 재고 오류로 이어질 수 있음)
            if (delta !== 0) {
                const productItems = (all || []).filter(function(d) {
                    return d.carModel === carModel && d.partName === partName && (d.color || '') === (color || '');
                });
                const currentTotal = InvCalc.lotBalances(_recordsForStockCalc(productItems)).total;
                const projected = currentTotal + delta;
                if (projected < 0) {
                    UIUtils.confirm(
                        `이 수정을 적용하면 "${partName}"의 전체 재고가 ${UIUtils.formatNumber(projected)} EA(마이너스)가 됩니다.\n` +
                        `다른 LOT의 실제 재고나 이전 입출고 기록을 다시 확인해 주세요.\n\n그래도 계속하시겠습니까?`,
                        () => _commitLotEdit(carModel, partName, color, oldLot, newLot, newDate, newSupplier, targets, delta, reason, notifyEnabled, notifyUserIds)
                    );
                    return;
                }
            }
            _commitLotEdit(carModel, partName, color, oldLot, newLot, newDate, newSupplier, targets, delta, reason, notifyEnabled, notifyUserIds);
        };

        const afterBaselineCheck = () => {
            const dupWarning = delta !== 0 ? _recentLotEditWarning(carModel, partName, color, oldLot) : '';
            if (dupWarning) {
                UIUtils.confirm(dupWarning, proceed);
                return;
            }
            proceed();
        };

        const baselineWarning = _baselineWarningFor(carModel, partName, color, newDate);
        if (baselineWarning) {
            UIUtils.confirm(baselineWarning, afterBaselineCheck);
            return;
        }
        afterBaselineCheck();
    }

    async function _commitLotEdit(carModel, partName, color, oldLot, newLot, newDate, newSupplier, targets, delta, reason, notifyEnabled, notifyUserIds) {
        try {
            for (const d of targets) {
                let updates = {};
                // LOT번호 변경 — lots[] 안의 해당 항목만 교체(다른 대표 LOT 보존)
                if (newLot !== oldLot) {
                    updates = _buildLotRenameUpdates(d, oldLot, newLot);
                }
                // 입고일·생산처는 입고 기록에만 반영
                if (d.type !== '출고') {
                    if (newDate) {
                        const timePart = String(d.date || '').slice(10); // " HH:MM" 시간부 보존
                        updates.date = (newDate + timePart).trim();
                    }
                    updates.supplier = newSupplier;
                }
                if (Object.keys(updates).length > 0) await Storage.update(STORE, d.id, updates);
            }

            // 수량 보정 — 차이만큼 입/출고 기록을 추가해 재고에 반영 (기존 기록 무손상)
            if (delta !== 0) {
                const adjQty = Math.abs(delta);
                const nowStr = (UIUtils.now ? UIUtils.now() : new Date().toISOString().slice(0, 16).replace('T', ' '));
                await _addInventoryRecord({
                    date: nowStr,
                    type: delta > 0 ? '입고' : '출고',
                    carModel: carModel,
                    partName: partName,
                    color: color || '',
                    supplier: newSupplier,
                    lotNo: newLot,
                    lots: [{ lotNo: newLot, qty: adjQty }],
                    quantity: adjQty,
                    unit: 'EA',
                    source: '재고 수정 보정',
                    resetReason: reason,
                    note: reason,
                    ..._actorFieldsForRecord(delta > 0 ? '입고' : '출고')
                });
            }

            if (notifyEnabled && notifyUserIds && notifyUserIds.length
                    && typeof AuthModule !== 'undefined' && typeof AuthModule.sendInternalMessage === 'function') {
                try {
                    notifyUserIds.forEach(function(userId) {
                        AuthModule.sendInternalMessage({
                            targetType: 'user',
                            targetId: userId,
                            title: '사출창고 수량 보정 알림',
                            body: [
                                `차종: ${carModel}`,
                                `품명: ${partName}`,
                                `컬러: ${color || '-'}`,
                                `LOT: ${oldLot}${newLot !== oldLot ? ' → ' + newLot : ''}`,
                                delta !== 0 ? `수량 변경: ${delta > 0 ? '+' : ''}${UIUtils.formatNumber(delta)} EA` : null,
                                `사유: ${reason}`
                            ].filter(Boolean).join('\n'),
                            category: 'injection-warehouse',
                            priority: 'high'
                        });
                    });
                } catch (e) {
                    console.warn('[InjectionWarehouseModule] 생산관리자 통보 실패:', e);
                }
                if (typeof AuthModule.saveProdNotifyRecipients === 'function') {
                    AuthModule.saveProdNotifyRecipients(notifyUserIds);
                }
            }

            UIUtils.closeModal();
            UIUtils.toast('LOT 정보가 수정되었습니다.', 'success');
            loadData();
            showPartDetail(carModel, partName, color);
        } catch (e) {
            console.error('LOT 정보 수정 실패:', e);
            UIUtils.toast('LOT 정보 수정 실패: ' + e.message, 'error');
        }
    }

    // ── 잘못된 LOT 삭제 (관리자 전용) ──────────────────────────────────
    // "현재 보관 LOT" 표에서 특정 LOT의 입출고 기록을 완전히 삭제한다. 되돌릴 수 없으므로
    // 사유를 필수로 받고, 삭제 전 이력을 INSPECTION_DELETE_LOGS에 남긴다.
    // 한 레코드가 여러 LOT을 담고 있으면(lots[] 다건) 그 레코드 전체를 지우지 않고
    // 대상 LOT 항목만 lots[]에서 제거해 다른 LOT의 데이터를 보존한다.
    function openDeleteLotModal(carModel, partName, color, lotNo, qty) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 LOT을 삭제할 수 있습니다.', 'warning');
            return;
        }
        const _cmJs = carModel.replace(/'/g, "\\'");
        const _pnJs = partName.replace(/'/g, "\\'");
        const _clJs = (color || '').replace(/'/g, "\\'");
        const _lnJs = lotNo.replace(/'/g, "\\'");

        UIUtils.showModal('LOT 삭제', `
            <div style="padding:10px 12px;background:rgba(153,27,27,.08);border:1px solid rgba(153,27,27,.3);border-radius:8px;margin-bottom:14px;font-size:0.85rem;line-height:1.6;">
                <div><strong>${_escapeHtml(carModel)}</strong> · ${_escapeHtml(partName)}${color ? ' · ' + _escapeHtml(color) : ''}</div>
                <div style="margin-top:4px;">LOT <strong>${_escapeHtml(lotNo)}</strong> · 현재 수량 <strong>${UIUtils.formatNumber(qty)} EA</strong></div>
                <div style="margin-top:8px;color:#991b1b;font-weight:600;">이 LOT의 입출고 기록을 완전히 삭제합니다. 되돌릴 수 없습니다.</div>
            </div>
            <div class="form-group">
                <label class="form-label">삭제 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="lotDeleteReason" class="form-textarea" rows="3"
                    placeholder="예: 재고 오류 초기화 시 잘못 생성된 LOT — 실물 없음"></textarea>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" style="background:#991b1b;border-color:#991b1b;"
                onclick="InjectionWarehouseModule.confirmDeleteLot('${_cmJs}','${_pnJs}','${_clJs}','${_lnJs}',${Number(qty) || 0})">
                <span class="material-symbols-outlined">delete_forever</span> 삭제 실행
            </button>
        `, 'md');

        setTimeout(function() {
            const el = document.getElementById('lotDeleteReason');
            if (el) el.focus();
        }, 100);
    }

    async function confirmDeleteLot(carModel, partName, color, lotNo, qty) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 LOT을 삭제할 수 있습니다.', 'warning');
            return;
        }
        const reasonEl = document.getElementById('lotDeleteReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('삭제 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        try {
            const all = Storage.getAll(STORE) || [];
            const targets = all.filter(d => _recordMatchesLot(d, carModel, partName, color, _lotKey(lotNo)));
            if (targets.length === 0) {
                UIUtils.toast('삭제할 기록을 찾을 수 없습니다.', 'error');
                return;
            }

            let deletedCount = 0, trimmedCount = 0;
            for (const d of targets) {
                if (Array.isArray(d.lots) && d.lots.length > 1) {
                    // 여러 LOT을 담은 레코드 — 대상 LOT 항목만 제거, 나머지 LOT은 보존
                    const remaining = d.lots.filter(l => _lotKey(l.lotNo) !== _lotKey(lotNo));
                    const newQty = remaining.reduce(function(s, l) { return s + (Number(l.qty) || 0); }, 0);
                    const updates = { lots: remaining, quantity: newQty };
                    if (_lotKey(d.lotNo) === _lotKey(lotNo)) updates.lotNo = remaining[0] ? remaining[0].lotNo : '';
                    await Storage.update(STORE, d.id, updates);
                    trimmedCount++;
                } else {
                    await Storage.remove(STORE, d.id);
                    deletedCount++;
                }
            }

            const actor = _getResetActorFields();
            await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                id: Storage.generateId(),
                type: 'injection_lot_delete',
                typeLabel: '사출 창고 LOT 삭제',
                deletedAt: actor.resetAt,
                deletedBy: actor.resetBy,
                reason: reason,
                originalData: { carModel, partName, color: color || '', lotNo, qty, deletedCount, trimmedCount },
                summary: `${carModel} / ${partName} ${color || ''} / LOT ${lotNo} (${UIUtils.formatNumber(qty)} EA) 삭제 — 레코드 ${deletedCount}건 삭제, ${trimmedCount}건 부분정리`
            });

            UIUtils.closeModal();
            UIUtils.toast(`LOT ${lotNo} 삭제 완료 (레코드 ${deletedCount}건 삭제, ${trimmedCount}건 부분정리)`, 'success');
            loadData();
            showPartDetail(carModel, partName, color);
        } catch (e) {
            console.error('LOT 삭제 실패:', e);
            UIUtils.toast('LOT 삭제 실패: ' + e.message, 'error');
        }
    }

    function _openAddModalForPart(type, carModel, partName, color) {
        openAddModal(type);
        setTimeout(() => {
            const carSel = document.getElementById('addInvCarModel');
            if (carSel) {
                carSel.value = carModel;
                InjectionWarehouseModule.onModalCarModelChange();
            }
            setTimeout(() => {
                const partSel = document.getElementById('addInvPart');
                if (partSel) {
                    partSel.value = partName;
                    InjectionWarehouseModule.onModalPartChange();
                }
                setTimeout(() => {
                    if (color) {
                        const colorSel = document.getElementById('addInvColor');
                        if (colorSel) colorSel.value = color;
                    }
                    InjectionWarehouseModule.onModalColorChange();
                }, 80);
            }, 80);
        }, 80);
    }

    // ── 사출 창고 출고 리스트업 (도료 출고 리스트업과 동일한 방식) ──────────
    // 재고 상세에서 LOT의 "출고"를 누르면 바로 창고에서 빠지는 게 아니라
    // 이 리스트업에 쌓이고, "출고 완료"를 눌러야 한 번에 반영된다.
    function _scrollToOutgoingListup() {
        if (_activeTab !== 'stock') _switchTab('stock');
        setTimeout(function() {
            const body = document.getElementById('injOutListupBody');
            const card = body && body.closest('.card');
            if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 120);
    }

    function openOutgoingListupItemModal(carModel, partName, color, lotNo, maxQty) {
        // 호출부 maxQty와 무관하게, 실재고 − 리스트업 대기분을 가용 상한으로 다시 계산
        const { lots: balLots } = _getLotBalancesForProduct(carModel, partName, color);
        const lotBal = Number((balLots.find(l => _normInvLotNo(l.lotNo) === _normInvLotNo(lotNo)) || {}).qty) || 0;
        const pendingMap = _getPendingOutgoingByLot(carModel, partName, color, null);
        const pendingQty = pendingMap[_normInvLotNo(lotNo)] || 0;
        const avail = Math.max(0, lotBal - pendingQty);
        const qtyMax = Math.min(Number(maxQty) > 0 ? Number(maxQty) : avail, avail);
        if (qtyMax <= 0) {
            UIUtils.toast(
                pendingQty > 0
                    ? `LOT ${lotNo}은(는) 이미 출고 리스트업에 담겨 있습니다. (대기 ${UIUtils.formatNumber(pendingQty)} EA)`
                    : `LOT ${lotNo} 출고 가능 수량이 없습니다.`,
                'warning'
            );
            return;
        }
        const todayStr = UIUtils.today();
        const _cmJs = carModel.replace(/'/g, "\\'");
        const _pnJs = partName.replace(/'/g, "\\'");
        const _clJs = (color || '').replace(/'/g, "\\'");
        const _lnJs = lotNo.replace(/'/g, "\\'");
        const fifoHead = _getNextFifoLot(carModel, partName, color, null);
        const fifoViolated = fifoHead && _normInvLotNo(lotNo) !== fifoHead.lotNo;

        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;color:var(--accent-red);">output</span> 사출 출고 등록`,
            `
            <div style="margin-bottom:12px;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;">
                <span style="font-weight:700;">${carModel} · ${partName}${color ? ' · ' + color : ''}</span><br>
                <span>LOT: <strong style="font-family:monospace;">${lotNo}</strong>
                <span style="color:var(--text-muted);margin:0 8px;">|</span>
                가용 수량: <strong style="color:var(--accent-blue);">${UIUtils.formatNumber(qtyMax)} EA</strong>
                ${pendingQty > 0 ? `<span style="color:var(--text-muted);margin-left:6px;">(재고 ${UIUtils.formatNumber(lotBal)} − 리스트업 ${UIUtils.formatNumber(pendingQty)})</span>` : ''}</span>
                ${fifoHead ? `<br><span style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;display:inline-block;">선입선출 우선 LOT: <strong style="font-family:monospace;color:#16a34a;">${fifoHead.lotNo}</strong>${fifoHead.date ? ' (' + fifoHead.date + ')' : ''}</span>` : ''}
            </div>
            ${fifoViolated ? `
            <div id="injOutItemFifoWarn" style="margin-bottom:12px;padding:10px 12px;border-radius:8px;border:1px solid rgba(245,158,11,0.55);background:#fffbeb;font-size:0.82rem;color:#b45309;line-height:1.5;">
                <div style="display:flex;align-items:flex-start;gap:6px;margin-bottom:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;">warning</span>
                    <span><strong>선입선출 위반</strong> — LOT <strong style="font-family:monospace;">${fifoHead.lotNo}</strong> 재고를 먼저 출고해야 합니다.</span>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                    <label style="font-size:0.76rem;white-space:nowrap;font-weight:700;">미준수 사유 <span style="color:var(--accent-red);">*</span></label>
                    ${_invFifoReasonSelectHtml().replace('inv-fifo-reason', 'inv-out-fifo-reason')}
                </div>
            </div>` : ''}
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">출고 일자 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="injOutItemDate" value="${todayStr}">
                </div>
                <div class="form-group">
                    <label class="form-label">출고 수량 <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="injOutItemQty" min="1" max="${qtyMax}"
                        placeholder="최대 ${UIUtils.formatNumber(qtyMax)}"
                        oninput="this.value=Math.min(Math.max(this.value,1),${qtyMax})">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">출고 구분 <span style="color:var(--accent-red)">*</span></label>
                <div style="display:flex;gap:16px;align-items:center;padding:8px 0;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injOutItemType" id="injOutItemTypeProd" value="생산출고" checked
                            onchange="InjectionWarehouseModule._onOutItemTypeChange()">
                        <span style="font-weight:600;color:var(--accent-blue);">생산 출고</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injOutItemType" id="injOutItemTypeReturn" value="반출"
                            onchange="InjectionWarehouseModule._onOutItemTypeChange()">
                        <span style="font-weight:600;color:var(--accent-orange,#f59e0b);">반출</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injOutItemType" id="injOutItemTypeOutsourcing" value="외주처"
                            onchange="InjectionWarehouseModule._onOutItemTypeChange()">
                        <span style="font-weight:600;color:#0d9488;">외주처 출고</span>
                    </label>
                </div>
            </div>
            ${_outsourcingPartnerGroupHtml('injOutItem')}
            <div id="injOutItemPaintLineGroup" class="form-group">
                <label class="form-label">도착 라인 (도장 투입 자재) <span style="color:var(--accent-red)">*</span></label>
                <div style="display:flex;gap:28px;align-items:center;padding:8px 0;flex-wrap:wrap;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injOutItemPaintLine" id="injOutItemLineA" value="도장-A">
                        <span style="font-weight:700;color:#2563eb;">도장-A 자재</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injOutItemPaintLine" id="injOutItemLineB" value="도장-B">
                        <span style="font-weight:700;color:#ea580c;">도장-B 자재</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injOutItemPaintLine" id="injOutItemLineLaser" value="레이져">
                        <span style="font-weight:700;color:#7c3aed;">레이져 (도장 없이 직행)</span>
                    </label>
                </div>
                <div id="injOutItemPaintLineHint" style="font-size:0.75rem;color:var(--text-muted);">기초정보(제품 마스터) 기준으로 자동 선택됩니다.</div>
            </div>
            <div id="injOutItemReturnReasonGroup" style="display:none;margin-bottom:12px;">
                <label class="form-label">반출 사유 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="injOutItemReturnReason" placeholder="반출 사유를 입력하세요">
            </div>
            <div class="form-group">
                <label class="form-label">비고 (선택)</label>
                <input type="text" class="form-input" id="injOutItemMemo" placeholder="출고 용도 또는 메모">
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary"
                onclick="InjectionWarehouseModule.saveOutgoingListupItem('${_cmJs}','${_pnJs}','${_clJs}','${_lnJs}',${qtyMax})">
                출고 목록에 추가
             </button>`
        );

        setTimeout(() => {
            const inferred = _inferPaintLineFromMaster(carModel, partName, color);
            _applyPaintLineRadio('injOutItemPaintLine', inferred.line, 'injOutItemPaintLineHint');
            const qtyInput = document.getElementById('injOutItemQty');
            if (qtyInput) qtyInput.focus();
        }, 100);
    }

    // 보관 중인 LOT 전체를 한 번에 출고 목록에 담는다. 남김없이 전부 내보내는 동작이라
    // 개별 LOT 모달과 달리 선입선출 미준수 사유는 물을 필요가 없다(뒤에 남는 LOT이 없으므로).
    function _bulkOutAvailableLots(carModel, partName, color) {
        const pendingMap = _getPendingOutgoingByLot(carModel, partName, color, null);
        return _getFifoOrderedLots(carModel, partName, color)
            .map(function(l) {
                const lotBal = Number(l.qty) || 0;
                const pendingQty = pendingMap[_normInvLotNo(l.lotNo)] || 0;
                return { lotNo: l.lotNo, date: l.date, avail: Math.max(0, lotBal - pendingQty) };
            })
            .filter(function(l) { return l.avail > 0; });
    }

    function openBulkOutgoingListupModal(carModel, partName, color) {
        const availableLots = _bulkOutAvailableLots(carModel, partName, color);
        if (!availableLots.length) {
            UIUtils.toast('출고 가능한 LOT이 없습니다.', 'warning');
            return;
        }
        const totalQty = availableLots.reduce(function(s, l) { return s + l.avail; }, 0);
        const todayStr = UIUtils.today();
        const _cmJs = carModel.replace(/'/g, "\\'");
        const _pnJs = partName.replace(/'/g, "\\'");
        const _clJs = (color || '').replace(/'/g, "\\'");
        const lotRowsHtml = availableLots.map(function(l) {
            return `<tr><td style="font-family:monospace;">${l.lotNo}</td><td>${l.date || '-'}</td>
                <td style="text-align:right;font-weight:600;">${UIUtils.formatNumber(l.avail)}</td></tr>`;
        }).join('');

        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;color:var(--accent-red);">output</span> 전체 출고 등록`,
            `
            <div style="margin-bottom:12px;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;">
                <span style="font-weight:700;">${carModel} · ${partName}${color ? ' · ' + color : ''}</span><br>
                현재 보관 중인 <strong style="color:var(--accent-blue);">${availableLots.length}개 LOT · ${UIUtils.formatNumber(totalQty)} EA</strong> 전체를 출고 목록에 한 번에 추가합니다.
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">출고 일자 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="injBulkOutDate" value="${todayStr}">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">출고 구분 <span style="color:var(--accent-red)">*</span></label>
                <div style="display:flex;gap:16px;align-items:center;padding:8px 0;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injBulkOutType" id="injBulkOutTypeProd" value="생산출고" checked
                            onchange="InjectionWarehouseModule._onBulkOutTypeChange()">
                        <span style="font-weight:600;color:var(--accent-blue);">생산 출고</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injBulkOutType" id="injBulkOutTypeReturn" value="반출"
                            onchange="InjectionWarehouseModule._onBulkOutTypeChange()">
                        <span style="font-weight:600;color:var(--accent-orange,#f59e0b);">반출</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injBulkOutType" id="injBulkOutTypeOutsourcing" value="외주처"
                            onchange="InjectionWarehouseModule._onBulkOutTypeChange()">
                        <span style="font-weight:600;color:#0d9488;">외주처 출고</span>
                    </label>
                </div>
            </div>
            ${_outsourcingPartnerGroupHtml('injBulkOut')}
            <div id="injBulkOutPaintLineGroup" class="form-group">
                <label class="form-label">도착 라인 (도장 투입 자재) <span style="color:var(--accent-red)">*</span></label>
                <div style="display:flex;gap:28px;align-items:center;padding:8px 0;flex-wrap:wrap;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injBulkOutPaintLine" id="injBulkOutLineA" value="도장-A">
                        <span style="font-weight:700;color:#2563eb;">도장-A 자재</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injBulkOutPaintLine" id="injBulkOutLineB" value="도장-B">
                        <span style="font-weight:700;color:#ea580c;">도장-B 자재</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="injBulkOutPaintLine" id="injBulkOutLineLaser" value="레이져">
                        <span style="font-weight:700;color:#7c3aed;">레이져 (도장 없이 직행)</span>
                    </label>
                </div>
                <div id="injBulkOutPaintLineHint" style="font-size:0.75rem;color:var(--text-muted);">기초정보(제품 마스터) 기준으로 자동 선택됩니다.</div>
            </div>
            <div id="injBulkOutReturnReasonGroup" style="display:none;margin-bottom:12px;">
                <label class="form-label">반출 사유 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="injBulkOutReturnReason" placeholder="반출 사유를 입력하세요">
            </div>
            <div class="form-group">
                <label class="form-label">비고 (선택)</label>
                <input type="text" class="form-input" id="injBulkOutMemo" placeholder="출고 용도 또는 메모">
            </div>
            <div style="margin-top:10px;max-height:220px;overflow:auto;border:1px solid var(--border-color);border-radius:8px;">
                <table class="data-table" style="width:100%;font-size:0.82rem;">
                    <thead><tr><th>LOT번호</th><th>입고일</th><th style="text-align:right;">출고수량</th></tr></thead>
                    <tbody>${lotRowsHtml}</tbody>
                    <tfoot><tr style="background:var(--bg-secondary);font-weight:800;">
                        <td colspan="2">합계 (${availableLots.length}개 LOT)</td>
                        <td style="text-align:right;color:var(--accent-blue);">${UIUtils.formatNumber(totalQty)} EA</td>
                    </tr></tfoot>
                </table>
            </div>
            `,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary"
                onclick="InjectionWarehouseModule.saveBulkOutgoingListup('${_cmJs}','${_pnJs}','${_clJs}')">
                전체 출고 목록에 추가 (${availableLots.length}건 · ${UIUtils.formatNumber(totalQty)} EA)
             </button>`
        );

        setTimeout(() => {
            const inferred = _inferPaintLineFromMaster(carModel, partName, color);
            _applyPaintLineRadio('injBulkOutPaintLine', inferred.line, 'injBulkOutPaintLineHint');
        }, 100);
    }

    // ── 외주처 출고 — 외주처 마스터(영업관리 › 외주처 관리)에서 선택 ──────────
    function _outsourcingPartnerGroupHtml(prefix) {
        const opts = (typeof SalesOutsourcingModule !== 'undefined' && SalesOutsourcingModule.partnerOptionsHtml)
            ? SalesOutsourcingModule.partnerOptionsHtml('')
            : '<option value="">-- 외주처 선택 --</option>';
        return `
            <div id="${prefix}OutsourcingGroup" class="form-group" style="display:none;">
                <label class="form-label">외주처 <span style="color:var(--accent-red)">*</span></label>
                <select class="form-select" id="${prefix}OutsourcingName">${opts}</select>
                <div style="font-size:0.75rem;color:var(--text-muted);margin-top:4px;">외주처 출고는 사출 창고 재고에서 차감되고, 외주처 입출고 이력(영업관리 › 외주처 관리)에 별도로 기록됩니다.</div>
            </div>`;
    }

    /** 외주처 목록이 아직 로드 전이면(외주처 관리 화면을 안 연 경우) 비동기로 채운다 */
    function _refreshOutsourcingPartnerSelect(selectId) {
        if (typeof SalesOutsourcingModule === 'undefined' || !SalesOutsourcingModule.ensurePartnersLoaded) return;
        SalesOutsourcingModule.ensurePartnersLoaded().then(function() {
            const sel = document.getElementById(selectId);
            if (!sel) return;
            const cur = sel.value;
            sel.innerHTML = SalesOutsourcingModule.partnerOptionsHtml(cur);
        });
    }

    function _applyOutTypeVisibility(prefix, outgoingType) {
        const grp = document.getElementById(prefix + 'ReturnReasonGroup');
        if (grp) grp.style.display = outgoingType === '반출' ? '' : 'none';
        const lineGrp = document.getElementById(prefix + 'PaintLineGroup');
        if (lineGrp) lineGrp.style.display = outgoingType === '생산출고' ? '' : 'none';
        const osGrp = document.getElementById(prefix + 'OutsourcingGroup');
        if (osGrp) osGrp.style.display = outgoingType === '외주처' ? '' : 'none';
        if (outgoingType === '외주처') _refreshOutsourcingPartnerSelect(prefix + 'OutsourcingName');
    }

    function _checkedOutType(radioName) {
        const el = document.querySelector('input[name="' + radioName + '"]:checked');
        const v = el ? String(el.value || '') : '';
        return (v === '반출' || v === '외주처') ? v : '생산출고';
    }

    function _onBulkOutTypeChange() {
        _applyOutTypeVisibility('injBulkOut', _checkedOutType('injBulkOutType'));
    }

    function saveBulkOutgoingListup(carModel, partName, color) {
        const date = (document.getElementById('injBulkOutDate') || {}).value || '';
        const outgoingType = _checkedOutType('injBulkOutType');
        const isReturn = outgoingType === '반출';
        const isOutsourcing = outgoingType === '외주처';
        const returnReason = isReturn ? ((document.getElementById('injBulkOutReturnReason') || {}).value || '').trim() : '';
        const outsourcingName = isOutsourcing ? ((document.getElementById('injBulkOutOutsourcingName') || {}).value || '').trim() : '';
        const memo = ((document.getElementById('injBulkOutMemo') || {}).value || '').trim();
        let paintLine = '';
        if (outgoingType === '생산출고') {
            const lineEl = document.querySelector('input[name="injBulkOutPaintLine"]:checked');
            paintLine = lineEl ? String(lineEl.value || '').trim() : '';
            if (paintLine !== '도장-A' && paintLine !== '도장-B' && paintLine !== '레이져') {
                paintLine = _inferPaintLineFromMaster(carModel, partName, color).line;
            }
        }
        if (!date) { UIUtils.toast('출고 일자를 선택하세요.', 'warning'); return; }
        if (isReturn && !returnReason) {
            UIUtils.toast('반출 사유를 입력하세요.', 'warning');
            document.getElementById('injBulkOutReturnReason')?.focus();
            return;
        }
        if (isOutsourcing && !outsourcingName) {
            UIUtils.toast('외주처를 선택하세요.', 'warning');
            document.getElementById('injBulkOutOutsourcingName')?.focus();
            return;
        }
        if (outgoingType === '생산출고' && !paintLine) {
            UIUtils.toast('도착 라인(도장-A/B/레이져)을 선택하세요.', 'warning');
            return;
        }

        // 모달이 열려 있는 사이 다른 곳에서 리스트업했을 수 있으니 최신 가용 수량으로 다시 계산.
        const availableLots = _bulkOutAvailableLots(carModel, partName, color);
        if (!availableLots.length) {
            UIUtils.toast('출고 가능한 LOT이 없습니다.', 'warning');
            return;
        }

        _syncOutgoingListupFromDom();
        availableLots.forEach(function(l) {
            _injOutListupRows.push({
                key: 'inj__' + Storage.generateId(),
                carModel, partName, color: color || '', lotNo: l.lotNo,
                qty: l.avail, maxQty: l.avail,
                outgoingType, returnReason, memo,
                outsourcingName: outsourcingName || undefined,
                paintLine: paintLine || undefined,
                fifoReason: undefined,
                date,
                selected: true
            });
        });

        const totalQty = availableLots.reduce(function(s, l) { return s + l.avail; }, 0);
        UIUtils.toast(`${availableLots.length}개 LOT · ${UIUtils.formatNumber(totalQty)} EA를 출고 목록에 추가했습니다. 출고자 선택 후 출고 완료를 누르세요.`, 'success');
        UIUtils.closeModal();
        renderOutgoingListup();
        _scrollToOutgoingListup();
    }

    function _onOutItemTypeChange() {
        _applyOutTypeVisibility('injOutItem', _checkedOutType('injOutItemType'));
    }

    function saveOutgoingListupItem(carModel, partName, color, lotNo, maxQty) {
        const date = (document.getElementById('injOutItemDate') || {}).value || '';
        const qty = Number((document.getElementById('injOutItemQty') || {}).value) || 0;
        const outgoingType = _checkedOutType('injOutItemType');
        const isReturn = outgoingType === '반출';
        const isOutsourcing = outgoingType === '외주처';
        const returnReason = isReturn ? ((document.getElementById('injOutItemReturnReason') || {}).value || '').trim() : '';
        const outsourcingName = isOutsourcing ? ((document.getElementById('injOutItemOutsourcingName') || {}).value || '').trim() : '';
        const memo = ((document.getElementById('injOutItemMemo') || {}).value || '').trim();
        let paintLine = '';
        if (outgoingType === '생산출고') {
            const lineEl = document.querySelector('input[name="injOutItemPaintLine"]:checked');
            paintLine = lineEl ? String(lineEl.value || '').trim() : '';
            if (paintLine !== '도장-A' && paintLine !== '도장-B' && paintLine !== '레이져') {
                paintLine = _inferPaintLineFromMaster(carModel, partName, color).line;
            }
        }

        if (!date) { UIUtils.toast('출고 일자를 선택하세요.', 'warning'); return; }
        if (qty <= 0) { UIUtils.toast('출고 수량을 입력하세요.', 'warning'); return; }
        if (qty > Number(maxQty)) { UIUtils.toast('현재 재고를 초과할 수 없습니다.', 'warning'); return; }
        if (isReturn && !returnReason) {
            UIUtils.toast('반출 사유를 입력하세요.', 'warning');
            document.getElementById('injOutItemReturnReason')?.focus();
            return;
        }
        if (isOutsourcing && !outsourcingName) {
            UIUtils.toast('외주처를 선택하세요.', 'warning');
            document.getElementById('injOutItemOutsourcingName')?.focus();
            return;
        }
        if (outgoingType === '생산출고' && !paintLine) {
            UIUtils.toast('도착 라인(도장-A/B/레이져)을 선택하세요.', 'warning');
            return;
        }

        // 이미 목록에 대기 중인 같은 LOT 수량까지 감안해 잔량 초과를 막는다.
        const pending = (_injOutListupRows || [])
            .filter(r => r.carModel === carModel && r.partName === partName
                && (r.color || '') === (color || '')
                && _normInvLotNo(r.lotNo) === _normInvLotNo(lotNo))
            .reduce((s, r) => s + (Number(r.qty) || 0), 0);
        if (pending + qty > Number(maxQty)) {
            UIUtils.toast(
                `재고 부족 — 현재 재고 ${UIUtils.formatNumber(maxQty)} EA, 대기 중 ${UIUtils.formatNumber(pending)} EA, 요청 ${UIUtils.formatNumber(qty)} EA`,
                'error'
            );
            return;
        }

        const fifoHead = _getNextFifoLot(carModel, partName, color, null);
        const fifoViolated = fifoHead && _normInvLotNo(lotNo) !== fifoHead.lotNo;
        let fifoReason = '';
        if (fifoViolated) {
            fifoReason = ((document.querySelector('.inv-out-fifo-reason') || {}).value || '').trim();
            if (!fifoReason) {
                UIUtils.toast('선입선출 미준수 사유를 선택해 주세요.', 'warning');
                document.querySelector('.inv-out-fifo-reason')?.focus();
                return;
            }
        }
        const fifoCheck = _analyzeFifoViolations(carModel, partName, color, [{ lotNo: lotNo, qty: qty }], null);
        if (fifoCheck.violated && !fifoReason) {
            UIUtils.toast(fifoCheck.message || '선입선출 규칙을 확인해 주세요.', 'warning');
            return;
        }

        _syncOutgoingListupFromDom();
        _injOutListupRows.push({
            key: 'inj__' + Storage.generateId(),
            carModel, partName, color: color || '', lotNo,
            qty, maxQty: Number(maxQty) || qty,
            outgoingType, returnReason, memo,
            outsourcingName: outsourcingName || undefined,
            paintLine: paintLine || undefined,
            fifoReason: fifoReason || undefined,
            date,
            selected: true
        });

        UIUtils.toast('출고 목록에 추가되었습니다. 출고자 선택 후 출고 완료를 누르세요.', 'success');
        UIUtils.closeModal();
        renderOutgoingListup();
        _scrollToOutgoingListup();
    }

    /** 재렌더 전에 체크·수량 입력을 메모리에 반영 — 새로고침/loadData 시 선택이 다시 켜지지 않게 */
    function _syncOutgoingListupFromDom() {
        document.querySelectorAll('.inj-out-listup-chk').forEach(function(chk) {
            const row = (_injOutListupRows || []).find(r => r.key === chk.dataset.key);
            if (row) row.selected = !!chk.checked;
        });
        document.querySelectorAll('.inj-out-listup-qty').forEach(function(inp) {
            const row = (_injOutListupRows || []).find(r => r.key === inp.dataset.key);
            if (row) row.qty = Math.max(1, parseInt(inp.value, 10) || 1);
        });
        const issuerEl = document.getElementById('injOutListupIssuer');
        if (issuerEl) _injOutListupIssuerId = issuerEl.value || '';
    }

    function setOutgoingListupSelected(key, checked) {
        const row = (_injOutListupRows || []).find(r => r.key === key);
        if (row) row.selected = !!checked;
        const all = document.querySelectorAll('.inj-out-listup-chk');
        const allChk = document.getElementById('injOutListupCheckAll');
        if (allChk && all.length) {
            allChk.checked = Array.prototype.every.call(all, function(el) { return el.checked; });
        }
    }

    function removeOutgoingListupRow(key) {
        _syncOutgoingListupFromDom();
        _injOutListupRows = (_injOutListupRows || []).filter(r => r.key !== key);
        renderOutgoingListup();
    }

    function toggleOutgoingListupAll(checked) {
        (_injOutListupRows || []).forEach(function(r) { r.selected = !!checked; });
        document.querySelectorAll('.inj-out-listup-chk').forEach(el => { el.checked = checked; });
    }

    function renderOutgoingListup() {
        const body = document.getElementById('injOutListupBody');
        const badge = document.getElementById('injOutListupBadge');
        if (!body) return;

        // loadData/새로고침으로 다시 그려질 때 체크 해제가 날아가지 않도록 DOM → 메모리 동기화
        if (body.querySelector('.inj-out-listup-chk')) _syncOutgoingListupFromDom();

        const rows = _injOutListupRows || [];
        if (badge) {
            if (rows.length) { badge.textContent = `${rows.length}건`; badge.style.display = ''; }
            else badge.style.display = 'none';
        }

        if (!rows.length) {
            body.innerHTML = `
                <div style="display:flex;align-items:center;gap:10px;padding:18px;color:var(--text-muted);font-size:0.9rem;">
                    <span class="material-symbols-outlined">inventory_2</span>
                    <span>출고 대기 중인 항목이 없습니다. 아래 재고 목록에서 품목을 클릭한 뒤 LOT의 '출고' 버튼을 눌러 추가하세요.</span>
                </div>`;
            return;
        }

        if (!_injActorOrderLoaded) {
            _injActorOrderLoaded = true;
            _loadInjActorOrders().then(function() {
                if (document.getElementById('injOutListupIssuer')) renderOutgoingListup();
            });
        }
        const defaultActorId = _injOutListupIssuerId || _getCurrentActorId();
        const issuerOpts = '<option value="">-- 출고자 선택 --</option>' +
            _getLogisticsWorkerUsers().map(function(u) {
                const sel = u.id === defaultActorId && _isValidOutgoingActor(defaultActorId) ? ' selected' : '';
                return `<option value="${_escapeHtml(u.id)}"${sel}>${_escapeHtml(u.name)}</option>`;
            }).join('');
        const allSelected = rows.every(function(r) { return r.selected !== false; });

        const rowsHtml = rows.map(function(r) {
            const typeBadge = r.outgoingType === '반출'
                ? '<span style="font-size:0.68rem;background:#fef3c7;color:#b45309;border-radius:4px;padding:1px 6px;white-space:nowrap;">반출</span>'
                : r.outgoingType === '외주처'
                ? '<span style="font-size:0.68rem;background:#ccfbf1;color:#0f766e;border-radius:4px;padding:1px 6px;white-space:nowrap;font-weight:700;">외주 · ' + _escapeHtml(r.outsourcingName || '-') + '</span>'
                : (r.paintLine === '레이져'
                    ? '<span style="font-size:0.68rem;background:#f3e8ff;color:#7c3aed;border-radius:4px;padding:1px 6px;white-space:nowrap;font-weight:700;">레이져</span>'
                : r.paintLine === '도장-B'
                    ? '<span style="font-size:0.68rem;background:#ffedd5;color:#c2410c;border-radius:4px;padding:1px 6px;white-space:nowrap;font-weight:700;">도장-B</span>'
                    : '<span style="font-size:0.68rem;background:#ede9fe;color:#6d28d9;border-radius:4px;padding:1px 6px;white-space:nowrap;font-weight:700;">도장-A</span>');
            const fifoBadge = r.fifoReason
                ? '<span style="font-size:0.65rem;background:#fffbeb;color:#b45309;border:1px solid #fcd34d;border-radius:4px;padding:1px 5px;margin-left:4px;" title="' + _escapeHtml(r.fifoReason) + '">FIFO예외</span>'
                : '';
            const isChecked = r.selected !== false;
            return `
                <tr data-key="${r.key}">
                    <td style="text-align:center;"><input type="checkbox" class="inj-out-listup-chk" data-key="${_escapeHtml(r.key)}"${isChecked ? ' checked' : ''}
                        onchange="InjectionWarehouseModule.setOutgoingListupSelected('${r.key}', this.checked)"></td>
                    <td><strong>${_escapeHtml(r.carModel)}</strong></td>
                    <td>${_escapeHtml(r.partName)}</td>
                    <td>${_escapeHtml(r.color || '-')}</td>
                    <td style="font-family:monospace;">${_escapeHtml(r.lotNo)}${fifoBadge}</td>
                    <td style="text-align:right;">
                        <input type="number" class="form-input inj-out-listup-qty" data-key="${_escapeHtml(r.key)}"
                            value="${r.qty}" min="1" max="${r.maxQty || r.qty}"
                            style="width:70px;text-align:right;font-weight:700;padding:4px 6px;font-size:0.85rem;">
                    </td>
                    <td>${typeBadge}</td>
                    <td style="font-size:0.78rem;color:var(--text-muted);max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${_escapeHtml(r.memo || '')}">${_escapeHtml(r.memo || '-')}</td>
                    <td style="text-align:center;">
                        <button type="button" class="btn btn-xs btn-outline" title="삭제"
                            onclick="InjectionWarehouseModule.removeOutgoingListupRow('${r.key}')">
                            <span class="material-symbols-outlined" style="font-size:14px;">close</span>
                        </button>
                    </td>
                </tr>`;
        }).join('');

        body.innerHTML = `
            <div style="padding:12px 16px;background:rgba(220,38,38,0.05);border-bottom:1px solid rgba(220,38,38,0.15);font-size:0.82rem;color:var(--text-secondary);line-height:1.55;">
                <span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;color:var(--accent-red);">info</span>
                <span style="margin-left:4px;">출고할 항목을 모두 선택한 뒤 출고자를 고르고 <strong>출고 완료</strong>를 누르세요. <strong style="color:#b45309;">선입선출</strong> — 오래된 LOT부터 출고해야 합니다.</span>
            </div>
            <div class="data-table-wrapper">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th style="width:42px;text-align:center;">
                                <input type="checkbox" id="injOutListupCheckAll"${allSelected ? ' checked' : ''}
                                    onchange="InjectionWarehouseModule.toggleOutgoingListupAll(this.checked)" title="전체 선택">
                            </th>
                            <th>차종</th><th>품명</th><th>컬러</th><th>LOT</th>
                            <th style="text-align:right;width:90px;">수량</th>
                            <th>구분</th><th>메모</th><th style="width:44px;"></th>
                        </tr>
                    </thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>
            <div style="padding:12px 16px;border-top:1px solid var(--border-color);background:var(--bg-secondary);display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;">
                <div class="form-group" style="margin:0;min-width:180px;flex:1 1 180px;">
                    <label class="form-label" style="font-size:0.75rem;">출고자 <span style="color:var(--accent-red);">*</span>${_injActorOrderBtnHtml('issuer')}</label>
                    <select class="form-select" id="injOutListupIssuer" style="font-size:0.85rem;">${issuerOpts}</select>
                </div>
                <button class="btn btn-primary" onclick="InjectionWarehouseModule.confirmOutgoingListup()">
                    <span class="material-symbols-outlined" style="font-size:18px;">logout</span> 출고 완료
                </button>
            </div>`;
        // issuer onchange → 모듈 변수 동기화 (인라인 window 대신)
        const issuerSel = document.getElementById('injOutListupIssuer');
        if (issuerSel) {
            issuerSel.onchange = function() { _injOutListupIssuerId = this.value || ''; };
        }
    }

    /**
     * 생산출고 자재가 출고일·도장라인 생산계획의 BOM(사출자재 마스터 연결)에 없는지 확인한다.
     * 그날 그 라인에 계획이 있는데 어느 계획도 이 자재를 쓰지 않으면 경고 문구를 돌려준다(없으면 '').
     * 예: PA2 B-CALL KNOB 계획인데 HIGH BCALL KNOB(다른 품목)으로 출고 → 현장 입고가 계획과 매칭되지 않아
     *     실적 입력이 막히고 계획이 취소·삭제된 사례(2026-10-14).
     */
    function _planBomMismatchWarning(items) {
        const injMats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const plans = (Storage.getAll(DB.STORES.PRODUCTION_PLANS) || []).filter(function (p) {
            return p && !p.cancelled && p.status !== '취소' && (p.carModel || p.partName);
        });
        const today = UIUtils.today();
        const sameCar = function (a, b) {
            if (!a || !b) return true;
            return UIUtils.sameCarModel ? UIUtils.sameCarModel(a, b) : String(a).trim() === String(b).trim();
        };
        const matUsedByPlan = function (m, p) {
            if (p.productId && Array.isArray(m.productIds) && m.productIds.indexOf(p.productId) >= 0) return true;
            const pn = String(p.partName || '').trim();
            return !!pn && (String(m.mfgProductName || '').trim() === pn || String(m.mfgProductName2 || '').trim() === pn);
        };
        const lines = [];
        const seen = new Set();
        (items || []).forEach(function (it) {
            if (!it || it.outgoingType !== '생산출고') return;
            const day = String(it.date || '').slice(0, 10) || today;
            const line = it.paintLine === '도장-B' ? '도장-B' : '도장-A';
            const key = [day, line, it.carModel, it.partName, it.color || ''].join('||');
            if (seen.has(key)) return;
            seen.add(key);
            const dayPlans = plans.filter(function (p) {
                return String(p.date || '').slice(0, 10) === day && p.line === line;
            });
            if (!dayPlans.length) return; // 계획 없는 날의 선출고는 판단 근거가 없으므로 통과
            const injName = String(it.partName || '').trim();
            const mats = injMats.filter(function (m) {
                return String(m.injPartName || '').trim() === injName && sameCar(m.carModel, it.carModel);
            });
            const used = dayPlans.some(function (p) {
                return mats.some(function (m) { return matUsedByPlan(m, p); });
            });
            if (used) return;
            const needs = dayPlans
                .slice()
                .sort(function (a, b) { return String(a.startTime || a.slot || '').localeCompare(String(b.startTime || b.slot || '')); })
                .map(function (p) {
                    const req = injMats.filter(function (m) { return matUsedByPlan(m, p); })
                        .map(function (m) { return m.injPartName; }).filter(Boolean);
                    return '  · ' + (p.startTime || p.slot || '') + ' ' + (p.partName || '') +
                        ' → ' + (req.length ? Array.from(new Set(req)).join(', ') : '(사출자재 미연결)');
                });
            lines.push('[' + injName + (it.color ? ' / ' + it.color : '') + '] 은(는) ' + day + ' ' + line +
                ' 생산계획 BOM에 없는 자재입니다.\n그날 계획에 필요한 사출 자재:\n' + needs.join('\n'));
        });
        if (!lines.length) return '';
        return '⚠ 계획과 다른 자재 출고\n\n' + lines.join('\n\n') +
            '\n\n이대로 출고하면 현장 입고가 계획과 연결되지 않아 도장 실적을 입력할 수 없습니다.\n그래도 출고하시겠습니까?';
    }

    async function confirmOutgoingListup() {
        _syncOutgoingListupFromDom();
        const issuer = ((document.getElementById('injOutListupIssuer') || {}).value || '').trim()
            || _injOutListupIssuerId;
        if (!issuer) { UIUtils.toast('출고자를 선택하세요.', 'warning'); return; }
        if (!_isValidOutgoingActor(issuer)) {
            UIUtils.toast('출고자는 물류 담당자(물류작업자)만 선택할 수 있습니다.', 'warning');
            return;
        }

        const items = (_injOutListupRows || []).filter(r => r.selected !== false);
        if (!items.length) { UIUtils.toast('출고할 품목을 1건 이상 선택하세요.', 'warning'); return; }
        const checkedKeys = new Set(items.map(r => r.key));

        // 목록에 담은 뒤 다른 경로로 재고가 바뀌었을 수 있으니 실행 직전 다시 검증한다.
        for (const item of items) {
            const { lots: availableLots } = _getLotBalancesForProduct(item.carModel, item.partName, item.color);
            const lotBal = (availableLots.find(l => l.lotNo === item.lotNo) || {}).qty || 0;
            if (item.qty > lotBal) {
                UIUtils.toast(`LOT ${item.lotNo} 가용 재고(${UIUtils.formatNumber(lotBal)} EA)를 초과합니다. 목록을 다시 확인하세요.`, 'danger');
                return;
            }
        }

        // 선입선출 — 품목별로 출고 목록 전체를 검증
        const productGroups = {};
        items.forEach(function(item) {
            const gk = [item.carModel, item.partName, item.color || ''].join('||');
            if (!productGroups[gk]) productGroups[gk] = { carModel: item.carModel, partName: item.partName, color: item.color || '', items: [] };
            productGroups[gk].items.push(item);
        });
        for (const gk of Object.keys(productGroups)) {
            const group = productGroups[gk];
            const allocs = group.items.map(function(it) { return { lotNo: it.lotNo, qty: it.qty }; });
            const excludeKeys = new Set(group.items.map(function(it) { return it.key; }));
            const analysis = _analyzeFifoViolations(group.carModel, group.partName, group.color, allocs, excludeKeys);
            if (analysis.violated) {
                const missingReason = group.items.some(function(it) {
                    return analysis.violatingLots.indexOf(_normInvLotNo(it.lotNo)) >= 0 && !it.fifoReason;
                });
                if (missingReason) {
                    UIUtils.toast(analysis.message || '선입선출 미준수 항목에 사유가 없습니다. 해당 LOT를 다시 추가해 주세요.', 'warning');
                    return;
                }
            }
        }

        const bomWarning = _planBomMismatchWarning(items);
        if (bomWarning && typeof window !== 'undefined' && typeof window.confirm === 'function'
            && !window.confirm(bomWarning)) return;

        // 출고일(YYYY-MM-DD) + 현재 시각 — 이력 필터/정렬이 시각 포함 문자열과 섞여도 끊기지 않게
        const nowStamp = (UIUtils.now ? UIUtils.now() : '').slice(0, 16);
        const nowTime = nowStamp.length >= 16 ? nowStamp.slice(11, 16) : '00:00';

        let savedCount = 0;
        try {
            for (const item of items) {
                let planId = '';
                if (item.outgoingType === '생산출고' && typeof ProductionPlanModule !== 'undefined'
                    && typeof ProductionPlanModule._getInjReserveDetail === 'function') {
                    const detail = ProductionPlanModule._getInjReserveDetail(item.partName, item.carModel, item.color || '');
                    const plans = [].concat(detail.pendingPlans || [], detail.inProgressPlans || []);
                    if (plans.length) {
                        const day = String(item.date || '').slice(0, 10);
                        const sameDay = plans.find(function(p) { return String(p.date || '').slice(0, 10) === day; });
                        planId = String((sameDay || plans[0]).id || '');
                    }
                }
                const paintLine = item.outgoingType === '생산출고'
                    ? (item.paintLine === '도장-B' ? '도장-B' : '도장-A')
                    : undefined;
                const day = String(item.date || '').slice(0, 10)
                    || (nowStamp ? nowStamp.slice(0, 10) : '');
                const dateStamp = day ? (day + ' ' + nowTime) : nowStamp;

                const isOutsourcing = item.outgoingType === '외주처';
                const saved = await _addInventoryRecord({
                    date: dateStamp,
                    type: '출고',
                    outgoingType: item.outgoingType,
                    returnReason: item.returnReason || undefined,
                    outsourcingName: isOutsourcing ? (item.outsourcingName || '') : undefined,
                    carModel: item.carModel,
                    partName: item.partName,
                    color: item.color || '',
                    lots: [{ lotNo: item.lotNo, qty: item.qty, fifoReason: item.fifoReason || undefined }],
                    lotNo: item.lotNo,
                    quantity: item.qty,
                    unit: 'EA',
                    note: item.memo || undefined,
                    fifoReason: item.fifoReason || undefined,
                    outgoingBy: issuer,
                    planId: planId || undefined,
                    paintLine: paintLine,
                    line: paintLine,
                    source: item.outgoingType === '생산출고' ? '사출 창고 생산출고'
                        : (isOutsourcing ? '사출 창고 외주출고' : undefined)
                });
                savedCount++;
                if (isOutsourcing && typeof SalesOutsourcingModule !== 'undefined' && SalesOutsourcingModule.addLedger) {
                    await SalesOutsourcingModule.addLedger({
                        date: dateStamp, type: '출고', category: '사출자재',
                        partner: item.outsourcingName,
                        carModel: item.carModel, partName: item.partName, color: item.color || '',
                        lotNo: item.lotNo, qty: item.qty, unit: 'EA', note: item.memo || '',
                        refStore: STORE, refId: (saved && saved.id) || '',
                        processedBy: _outgoingActorLabel({ outgoingBy: issuer }) || issuer
                    });
                }
                // 도장 투입 재고는 라인 운영자가 작업현황에서 「입고 처리」할 때 반영
            }
        } catch (e) {
            console.error('[confirmOutgoingListup] 저장 실패:', e);
            UIUtils.toast(
                savedCount > 0
                    ? `출고 일부만 저장됨(${savedCount}/${items.length}건). 나머지를 다시 시도하세요: ${e.message || e}`
                    : `출고 저장 실패: ${e.message || e}`,
                'error'
            );
            // 성공분만 목록에서 제거
            if (savedCount > 0) {
                const doneKeys = new Set(items.slice(0, savedCount).map(function (it) { return it.key; }));
                _injOutListupRows = (_injOutListupRows || []).filter(r => !doneKeys.has(r.key));
                renderOutgoingListup();
            }
            loadData();
            return;
        }

        _injOutListupRows = (_injOutListupRows || []).filter(r => !checkedKeys.has(r.key));
        const hasPaintOut = items.some(function (it) { return it.outgoingType === '생산출고'; });
        if (hasPaintOut && typeof PaintingInputModule !== 'undefined' && typeof PaintingInputModule.notifyTodaySiteInbound === 'function') {
            PaintingInputModule.notifyTodaySiteInbound(items.filter(function (it) {
                return it.outgoingType === '생산출고';
            }).map(function (it) {
                return {
                    outgoingType: '생산출고',
                    source: '사출 창고 생산출고',
                    paintLine: it.paintLine === '도장-B' ? '도장-B' : (it.paintLine === '레이져' ? '레이져' : '도장-A'),
                    line: it.paintLine,
                    carModel: it.carModel,
                    partName: it.partName,
                    color: it.color,
                    lots: [{ lotNo: it.lotNo, qty: it.qty }],
                    lotNo: it.lotNo,
                    quantity: it.qty,
                    outgoingBy: issuer
                };
            }));
        }
        if (hasPaintOut) {
            _notifyLaserInboundFromOutgoing(items.filter(function (it) {
                return it.outgoingType === '생산출고';
            }).map(function (it) {
                return {
                    outgoingType: '생산출고',
                    source: '사출 창고 생산출고',
                    paintLine: it.paintLine === '레이져' || it.paintLine === '레이저' ? '레이져' : it.paintLine,
                    line: it.paintLine,
                    carModel: it.carModel,
                    partName: it.partName,
                    color: it.color,
                    lots: [{ lotNo: it.lotNo, qty: it.qty }],
                    lotNo: it.lotNo,
                    quantity: it.qty
                };
            }));
        }
        UIUtils.toast(
            hasPaintOut
                ? `${items.length}건 출고 완료 — 도장 라인에서 입고 처리하세요.`
                : `${items.length}건 출고 완료`,
            'success'
        );
        renderOutgoingListup();
        loadData();

        // 출고 이력 탭으로 이동해 방금 저장분이 보이게 (종료일이 오늘보다 이전이면 보정)
        const todayStr = UIUtils.today ? UIUtils.today() : '';
        const endEl = document.getElementById('injTxEndOut');
        if (endEl && todayStr && (!endEl.value || endEl.value < todayStr)) endEl.value = todayStr;
        _switchTab('outgoing');
    }

    // ── 도장현장 반납 입고 확인 대기 ──────────────────────────────────
    // 도장 작업 실적에서 계획 미달로 남은 사출 소재를 도장현장이 "반납 처리"하면
    // PAINTING_INPUT_INVENTORY에 반납 대기(pending) 기록이 생긴다. 여기서는 그 기록을 눈으로
    // 확인하고, 물류담당자가 실물을 확인한 뒤 「입고 처리」를 눌러야 비로소 이 창고 재고로
    // 정식 편입된다 — 도장현장 처리만으로 자동 재입고되지 않는다("반납"과 "재입고"의 구분).
    /**
     * 이미 확정됐지만 **목적지가 잘못 판정된 반납**을 찾아낸다.
     *
     * 품명이 IL이라는 이유만으로 사출창고 자재가 잔여 재공품로 새어 나간 건들이 대상이다.
     * 조용히 틀리는 게 이 사고의 본질이라, 자동으로 고치지 않고 화면에 드러내 관리자가
     * 확인하고 옮기게 한다.
     */
    /** 반납 건의 컬러 — 비어 있으면 LOT 입고 이력에서 되찾는다(실패해도 화면을 깨뜨리지 않음). */
    function _resolveReturnColorSafe(r) {
        try {
            if (typeof PaintingInputModule === 'undefined'
                || typeof PaintingInputModule.resolveReturnColor !== 'function') return '';
            return PaintingInputModule.resolveReturnColor(r.carModel, r.partName, r.lots || []) || '';
        } catch (e) { return ''; }
    }

    /** 반납 건의 LOT→수량 지도 (합계 대조용) */
    function _returnLotQtyMap(r) {
        const m = {};
        const lots = (Array.isArray(r && r.lots) && r.lots.length)
            ? r.lots
            : (r && r.lotNo ? [{ lotNo: r.lotNo, qty: r.quantity }] : []);
        lots.forEach(function (l) {
            const n = String((l && l.lotNo) || '').trim();
            if (n) m[n] = (m[n] || 0) + (Number(l && l.qty) || 0);
        });
        return m;
    }

    /**
     * 이 반납이 이미 사출창고로 입고됐는지.
     *
     * refReturnId로 잇는 게 정석이지만, 그 필드가 붙기 전에 만들어진 입고 기록도 있다.
     * 그것까지 "미입고"로 잡으면 관리자가 「사출창고로 이동」을 눌러 **이중 입고**가 난다.
     * 그래서 참조 id가 없으면 차종·품명·LOT·수량이 모두 맞는 「도장현장 반납」 입고를
     * 같은 건으로 본다.
     */
    function _returnAlreadyInWarehouse(r, invRows) {
        const rid = String((r && r.id) || '');
        const rows = invRows || Storage.getAll(STORE) || [];
        const wantLots = _returnLotQtyMap(r);
        const wantKeys = Object.keys(wantLots);
        const car = String((r && r.carModel) || '').trim();
        const part = String((r && r.partName) || '').trim();

        return rows.some(function (x) {
            if (!x || String(x.type || '') !== '입고') return false;
            if (String(x.refReturnId || '') === rid) return true;
            if (x.refReturnId) return false;                       // 다른 반납 건에 귀속된 입고
            if (String(x.source || '') !== '도장현장 반납') return false;
            if (car && String(x.carModel || '').trim() !== car) return false;
            if (part && String(x.partName || '').trim() !== part) return false;
            if (!wantKeys.length) return false;
            const got = _returnLotQtyMap(x);
            if (Object.keys(got).length !== wantKeys.length) return false;
            return wantKeys.every(function (k) { return got[k] === wantLots[k]; });
        });
    }

    /** 이 반납이 잔여 재공품 재고로 들어가 있는지 (오입고 여부를 단정하기 전 실제 확인) */
    function _returnLandedInRework(r) {
        try {
            if (typeof ReworkWipModule === 'undefined'
                || typeof ReworkWipModule.findSiteReturnReceipt !== 'function') return false;
            return ReworkWipModule.findSiteReturnReceipt({
                refReturnId: r.id, carModel: r.carModel, partName: r.partName,
                color: r.color, lots: r.lots || []
            }).length > 0;
        } catch (e) { return false; }
    }

    /**
     * 확정됐는데 사출 창고 재고에 반영되지 않은 반납을 찾아낸다.
     *
     * 대표 원인은 목적지 오판정(품명이 IL이라는 이유로 잔여 재공품로 감)이지만, 확정 도중
     * 입고 기록 생성이 실패한 고아 건도 같은 증상이라 함께 잡는다. 어느 쪽인지는 단정하지
     * 않고 `landedInRework`로 구분해 화면에 사실만 적는다.
     */
    function _findMisroutedReturns() {
        if (typeof DB === 'undefined' || !DB.STORES || !DB.STORES.PAINTING_INPUT_INVENTORY) return [];
        const invRows = Storage.getAll(STORE) || [];
        return (Storage.getAll(DB.STORES.PAINTING_INPUT_INVENTORY) || []).filter(function (r) {
            if (!r || !r.isSiteReturn || r.returnStatus !== 'confirmed') return false;
            if (r.refReworkOutId) return false;                   // 애초에 리워크 입고 건의 반납
            if (_returnAlreadyInWarehouse(r, invRows)) return false;
            const info = _resolveSiteReturnDest(r);
            return info.dest === 'injection' && info.evidence;    // 근거상 사출창고인데 안 들어옴
        }).map(function (r) {
            // 컬러가 빈 옛 기록은 LOT 이력에서 되찾아 화면에도 보여준다 — '-'로 두면
            // 관리자가 어느 품목으로 들어갈지 모른 채 버튼을 누르게 된다.
            const color = String(r.color || '').trim() || _resolveReturnColorSafe(r);
            return Object.assign({}, r, {
                _resolvedColor: color,
                _landedInRework: _returnLandedInRework(r)
            });
        });
    }

    /** 관리자 — 잘못 잔여 재공품로 들어간 반납을 사출창고 재고로 옮긴다. */
    async function repairMisroutedReturn(id) {
        const r = Storage.getById(DB.STORES.PAINTING_INPUT_INVENTORY, id);
        if (!r || !r.isSiteReturn) { UIUtils.toast('반납 기록을 찾을 수 없습니다.', 'error'); return; }
        // refReturnId가 없던 시절의 입고 기록까지 대조한다 — 이 가드가 느슨하면 이중 입고가 난다.
        if (_returnAlreadyInWarehouse(r)) {
            UIUtils.toast('이미 사출창고로 입고된 반납입니다.', 'info');
            renderSiteReturns();
            return;
        }
        const lots = (r.lots || []).map(function (l) { return { lotNo: l.lotNo, qty: Number(l.qty) || 0 }; });
        let color = String(r.color || '').trim();
        if (!color && typeof PaintingInputModule !== 'undefined'
            && typeof PaintingInputModule.resolveReturnColor === 'function') {
            color = PaintingInputModule.resolveReturnColor(r.carModel, r.partName, lots) || '';
        }
        if (!color) {
            // LOT 이력에도 근거가 없는 옛 기록 — 컬러 없이 넣으면 '컬러 없음' 품목이 또 생긴다.
            const known = _knownColorsFor(r.carModel, r.partName);
            const promptMsg = r.carModel + ' / ' + r.partName
                + ' · LOT ' + lots.map(function (l) { return l.lotNo; }).join(', ')
                + ' — 이 반납 건에 컬러 정보가 없습니다. 실물 컬러를 입력하세요.'
                + (known.length ? ' (등록된 컬러: ' + known.join(', ') + ')' : '');
            color = String(prompt(promptMsg, known.length === 1 ? known[0] : '') || '').trim();
            if (!color) {
                UIUtils.toast('컬러를 입력해야 사출창고로 옮길 수 있습니다.', 'warning');
                return;
            }
        }
        const inRework = _returnLandedInRework(r);
        if (!confirm(
            `${r.carModel} / ${r.partName} / ${color} · ${UIUtils.formatNumber(r.quantity)} EA를 ` +
            (inRework ? '잔여 재공품 재고에서 빼고 ' : '') + '사출 창고 재고로 입고합니다. 계속할까요?')) return;

        const actor = _getResetActorFields();
        try {
            // 먼저 잘못 들어간 잔여 재공품 입고를 걷어낸다 — 실패해도 사출창고 입고는 진행하되
            // 몇 건을 못 지웠는지 알려 사람이 직접 정리할 수 있게 한다.
            let removed = 0;
            if (inRework && typeof ReworkWipModule !== 'undefined'
                && typeof ReworkWipModule.removeSiteReturnReceipt === 'function') {
                removed = await ReworkWipModule.removeSiteReturnReceipt({
                    refReturnId: r.id, carModel: r.carModel, partName: r.partName, color: color, lots: lots
                });
            }
            await _addInventoryRecord({
                date: InvCalc.stampFor(UIUtils.today()),
                type: '입고',
                carModel: r.carModel || '',
                partName: r.partName || '',
                color: color,
                lots: lots,
                lotNo: r.lotNo || (lots[0] && lots[0].lotNo) || '',
                quantity: Number(r.quantity) || 0,
                unit: 'EA',
                source: '도장현장 반납',
                receivedBy: actor.receivedBy,
                refReturnId: r.id
            });
            await Storage.update(DB.STORES.PAINTING_INPUT_INVENTORY, r.id, {
                returnDest: 'injection',
                returnDestReason: '관리자 보정 — 사출창고 자재로 확인',
                returnDestEvidence: true,
                isReworkReturn: false,
                color: color
            });
            UIUtils.toast(
                `사출 창고로 입고했습니다 — ${UIUtils.formatNumber(r.quantity)} EA (${color})` +
                (inRework && !removed ? ' · 잔여 재공품 쪽 기록을 지우지 못했습니다 — 확인 필요' : ''),
                (inRework && !removed) ? 'warning' : 'success');
            renderSiteReturns();
            loadData();
        } catch (e) {
            console.error('[InjectionWarehouseModule] 반납 목적지 보정 실패:', e);
            UIUtils.toast('보정 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    async function renderSiteReturns() {
        const card = document.getElementById('injSiteReturnCard');
        const body = document.getElementById('injSiteReturnBody');
        const badge = document.getElementById('injSiteReturnBadge');
        if (!card || !body) return;
        if (typeof PaintingInputModule === 'undefined' || !PaintingInputModule.listPendingReturns) {
            card.style.display = 'none';
            return;
        }
        card.style.display = '';
        if (typeof PaintingInputModule.alignInflatedSiteReturns === 'function') {
            body.innerHTML = '<tr><td colspan="9" style="padding:18px;text-align:center;color:var(--text-muted);font-size:0.85rem;">반납 수량 확인 중…</td></tr>';
            try { await PaintingInputModule.alignInflatedSiteReturns({ force: true }); }
            catch (e) { console.warn('[InjectionWarehouseModule] 반납수량 정리 실패:', e); }
        }
        // 잔여 재공품으로 판정된 반납은 사출창고 대기 목록에 두지 않는다 — 잔여 재공품 화면에서 입고 확인한다.
        const list = PaintingInputModule.listPendingReturns().filter(function (r) { return !_isReworkSiteReturn(r); });
        const isAdmin = typeof AuthModule !== 'undefined' && typeof AuthModule.isAdminUser === 'function' && AuthModule.isAdminUser();
        const misrouted = _findMisroutedReturns();
        if (!list.length && !misrouted.length && !isAdmin) {
            card.style.display = 'none';
            body.innerHTML = '';
            return;
        }
        card.style.display = '';
        if (badge) {
            const badgeCount = list.length + misrouted.length;
            badge.textContent = badgeCount ? (badgeCount + '건') : '';
            badge.style.display = badgeCount ? '' : 'none';
        }
        // 목적지가 잘못 판정돼 사출창고로 안 들어온 확정 반납 — 조용히 지나가면 안 되는 건이라
        // 대기 목록 위에 따로 띄우고, 관리자가 한 번에 옮길 수 있게 한다.
        const misroutedHtml = misrouted.map(function (r) {
            const lots = (Array.isArray(r.lots) && r.lots.length)
                ? r.lots.map(function (l) { return (l.lotNo || '-') + '(' + UIUtils.formatNumber(l.qty) + ')'; }).join(', ')
                : (r.lotNo || '-');
            return `<tr style="background:rgba(220,38,38,.06);">
                <td style="white-space:nowrap;font-size:0.82rem;">${_escapeHtml(String(r.date || '-').slice(0, 16))}</td>
                <td style="white-space:nowrap;"><strong>${_escapeHtml(r.carModel || '-')}</strong></td>
                <td style="white-space:nowrap;">${_escapeHtml(r.partName || '-')}
                    <span style="font-size:0.68rem;font-weight:700;padding:1px 6px;border-radius:999px;background:rgba(220,38,38,.12);color:#dc2626;">창고 미입고</span></td>
                <td style="white-space:nowrap;">${r._resolvedColor
                    ? _escapeHtml(r._resolvedColor) + (r.color ? '' : ' <span style="font-size:0.68rem;color:var(--text-muted);">(LOT 이력에서 확인)</span>')
                    : '<span style="color:var(--accent-red);font-weight:700;">컬러 확인 필요</span>'}</td>
                <td>${_escapeHtml(lots)}</td>
                <td style="text-align:right;font-weight:800;white-space:nowrap;">${UIUtils.formatNumber(r.quantity)}</td>
                <td colspan="2" style="font-size:0.8rem;color:#dc2626;">
                    ${r._landedInRework
                        ? '반납 확정됐지만 사출 창고가 아니라 <strong>잔여 재공품</strong>로 입고됐습니다.'
                        : '반납 확정됐지만 <strong>사출 창고 재고에 반영되지 않았습니다</strong>(입고 기록 없음). 실물을 확인한 뒤 옮기세요.'}</td>
                <td style="white-space:nowrap;">
                    ${!(isAdmin || _canManageStockData())
                        ? '<span style="font-size:0.78rem;color:var(--text-muted);" title="사출 창고 입력 권한이 필요합니다. 관리/설정 › 사용자 관리에서 해당 사용자에게 사출 창고 입력 권한을 부여하세요.">사출 창고 입력 권한 필요</span>'
                        : (r._resolvedColor
                            ? `<button class="btn btn-sm btn-primary" onclick="InjectionWarehouseModule.repairMisroutedReturn('${r.id}')">사출창고로 이동</button>`
                            : `<button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.repairMisroutedReturn('${r.id}')">컬러 입력 후 이동</button>`)}
                </td>
            </tr>`;
        }).join('');

        if (!list.length) {
            body.innerHTML = misroutedHtml
                || '<tr><td colspan="9" style="padding:18px;text-align:center;color:var(--text-muted);font-size:0.85rem;">대기 중인 반납 입고가 없습니다.</td></tr>';
            return;
        }
        body.innerHTML = misroutedHtml + list.map(function (r) {
            const lotsTxt = (Array.isArray(r.lots) && r.lots.length)
                ? r.lots.map(function (l) { return (l.lotNo || '-') + '(' + UIUtils.formatNumber(l.qty) + ')'; }).join(', ')
                : (r.lotNo || '-');
            return `<tr>
                <td style="white-space:nowrap;font-size:0.82rem;">${_escapeHtml(String(r.date || '-').slice(0, 16))}</td>
                <td style="white-space:nowrap;"><strong>${_escapeHtml(r.carModel || '-')}</strong></td>
                <td style="white-space:nowrap;">${_escapeHtml(r.partName || '-')}${_isReworkSiteReturn(r)
                    ? ' <span style="font-size:0.68rem;font-weight:700;padding:1px 6px;border-radius:999px;background:rgba(124,58,237,.12);color:#7c3aed;">잔여 재공품</span>'
                    : ''}</td>
                <td style="white-space:nowrap;">${(function () {
                    // 컬러가 빈 옛 반납 건은 LOT 이력에서 되찾아 보여준다 — '-'로 두면 어느
                    // 품목으로 들어갈지 모른 채 입고 처리하게 된다.
                    const c = String(r.color || '').trim() || _resolveReturnColorSafe(r);
                    if (!c) return '<span style="color:var(--accent-red);font-weight:700;">확인 필요</span>';
                    return _escapeHtml(c) + (r.color ? '' : ' <span style="font-size:0.68rem;color:var(--text-muted);">(LOT 이력)</span>');
                })()}</td>
                <td>${_escapeHtml(lotsTxt)}</td>
                <td style="text-align:right;font-weight:800;white-space:nowrap;">${UIUtils.formatNumber(r.quantity)}</td>
                <td style="font-size:0.8rem;color:var(--text-secondary);max-width:220px;">${_escapeHtml(r.returnReason || '-')}</td>
                <td style="white-space:nowrap;font-size:0.82rem;">${_escapeHtml(r.returnedBy || '-')}</td>
                <td style="white-space:nowrap;">
                    <button type="button" class="btn btn-sm btn-primary" style="padding:4px 10px;font-size:0.78rem;"
                        onclick="InjectionWarehouseModule.openConfirmSiteReturnModal('${r.id}')">
                        <span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">move_to_inbox</span> 입고 처리
                    </button>
                    ${isAdmin ? `<button type="button" class="btn btn-sm btn-danger" style="padding:4px 8px;font-size:0.78rem;margin-left:4px;"
                        title="이 반납 건을 취소(삭제)합니다 — 관리자 전용" onclick="InjectionWarehouseModule.cancelSiteReturn('${r.id}')">
                        <span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">delete</span>
                    </button>` : ''}
                </td>
            </tr>`;
        }).join('');
    }

    // 이 차종+품명으로 창고에 이미 등록된 컬러 목록 — 반납 건에 컬러가 비어 있을 때(도장 쪽에서
    // 컬러를 안 넘긴 과거 건 포함) 물류담당자가 실물을 보고 바로 골라 넣을 수 있게 후보로 제공.
    // 반납 입고 기록의 컬러는 빼고 센다 — 도장 컬러로 잘못 확정된 반납(예: G.B)이 후보에
    // 섞이면 다음 반납도 그 컬러로 확정돼 같은 별개 품목이 계속 불어난다.
    function _knownColorsFor(carModel, partName) {
        const seen = {};
        (Storage.getAll(DB.STORES.INJECTION_INVENTORY) || []).forEach(function (r) {
            if (String(r.carModel || '') !== String(carModel || '')) return;
            if (String(r.partName || '') !== String(partName || '')) return;
            if (_isSiteReturnInbound(r)) return;
            const c = String(r.color || '').trim();
            if (c) seen[c] = true;
        });
        (Storage.getAll(DB.STORES.INJECTION_MATERIALS) || []).forEach(function (m) {
            if (_normKeyStr(m.carModel) !== _normKeyStr(carModel)) return;
            if (_normKeyStr(m.injPartName || m.partName) !== _normKeyStr(partName)) return;
            _splitMasterColors(m).forEach(function (c) { if (c) seen[c] = true; });
        });
        return Object.keys(seen).sort();
    }

    function _isKnownColorOf(knownColors, color) {
        return (knownColors || []).some(function (c) { return _colorsMatch(c, color); });
    }

    async function openConfirmSiteReturnModal(id) {
        if (typeof PaintingInputModule === 'undefined') return;
        if (typeof PaintingInputModule.alignInflatedSiteReturns === 'function') {
            try { await PaintingInputModule.alignInflatedSiteReturns({ force: true }); }
            catch (e) { console.warn('[InjectionWarehouseModule] 반납수량 정리 실패:', e); }
        }
        const rec = (typeof Storage !== 'undefined' && Storage.getById)
            ? Storage.getById(DB.STORES.PAINTING_INPUT_INVENTORY, id)
            : null;
        const list = PaintingInputModule.listPendingReturns();
        const r = rec && rec.isSiteReturn && rec.returnStatus === 'pending'
            ? rec
            : list.find(function (x) { return String(x.id) === String(id); });
        if (!r) { UIUtils.toast('반납 기록을 찾을 수 없습니다.', 'warning'); return; }
        const lotsTxt = (Array.isArray(r.lots) && r.lots.length)
            ? r.lots.map(function (l) { return (l.lotNo || '-') + ' (' + UIUtils.formatNumber(l.qty) + ' EA)'; }).join(', ')
            : (r.lotNo || '-');
        const knownColors = _knownColorsFor(r.carModel, r.partName);
        // 컬러가 빈 반납 건은 LOT의 원래 입고 이력에서 되찾아 채워준다 — 빈 채로 확정하면
        // 사출창고에 '컬러 없음' 품목이 따로 생겨 원래 품목 재고가 늘지 않는다.
        let prefillColor = String(r.color || '').trim();
        if (!prefillColor && typeof PaintingInputModule.resolveReturnColor === 'function') {
            try { prefillColor = PaintingInputModule.resolveReturnColor(r.carModel, r.partName, r.lots || []) || ''; }
            catch (e) { console.warn('[InjectionWarehouseModule] 반납 컬러 역추적 실패:', e); }
        }
        // 반납은 사출 자재의 반납 — 컬러는 사출 컬러만 허용한다. 도장 컬러(예: G.B)로 등록된
        // 반납은 LOT 이력의 사출 컬러로, 그것도 없으면 이 품목의 유일한 사출 컬러로 바꿔 채운다.
        let paintColorNote = '';
        if (prefillColor && knownColors.length && !_isKnownColorOf(knownColors, prefillColor)) {
            let lotColor = '';
            if (typeof PaintingInputModule.resolveReturnColor === 'function') {
                try { lotColor = PaintingInputModule.resolveReturnColor(r.carModel, r.partName, r.lots || []) || ''; }
                catch (e) { console.warn('[InjectionWarehouseModule] 반납 컬러 역추적 실패:', e); }
            }
            if (!lotColor || !_isKnownColorOf(knownColors, lotColor)) {
                lotColor = knownColors.length === 1 ? knownColors[0] : '';
            }
            paintColorNote = prefillColor;
            prefillColor = lotColor;
        }
        const colorMissing = !prefillColor;
        const destInfo = _resolveSiteReturnDest(r);
        const isRework = destInfo.dest === 'rework';
        const destText = isRework
            ? '처리 즉시 이 소재가 <strong>잔여 재공품 재고</strong>로 반영됩니다.'
            : '처리 즉시 이 사출 소재가 <strong>사출 창고 재고</strong>(입고)로 반영됩니다.';

        UIUtils.showModal('도장현장 반납 입고 처리', `
            <div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;margin-bottom:14px;line-height:1.6;">
                <div><strong>${_escapeHtml(r.carModel || '-')}</strong> / <strong>${_escapeHtml(r.partName || '-')}</strong>
                    ${isRework ? ' <span style="font-size:0.68rem;font-weight:700;padding:1px 6px;border-radius:999px;background:rgba(124,58,237,.12);color:#7c3aed;">잔여 재공품</span>' : ''}</div>
                <div>반납 LOT: ${_escapeHtml(lotsTxt)}</div>
                <div>합계 수량: <strong>${UIUtils.formatNumber(r.quantity)} EA</strong></div>
                <div>반납 사유: ${_escapeHtml(r.returnReason || '-')}</div>
                <div>반납자: ${_escapeHtml(r.returnedBy || '-')} · ${_escapeHtml(String(r.date || '-').slice(0, 16))}</div>
            </div>
            <div class="form-group" style="margin-bottom:12px;">
                <label class="form-label">컬러 ${colorMissing ? '<span style="color:var(--accent-red);">* 확인 필요</span>' : ''}</label>
                <input type="text" class="form-input" id="injSiteReturnColorInput" value="${_escapeHtml(prefillColor)}"
                    list="injSiteReturnColorList" placeholder="예: CROM">
                <datalist id="injSiteReturnColorList">
                    ${knownColors.map(function (c) { return `<option value="${_escapeHtml(c)}">`; }).join('')}
                </datalist>
                ${(colorMissing && !paintColorNote) ? '<div style="font-size:0.74rem;color:var(--accent-red);margin-top:3px;">이 반납 건에는 컬러 정보가 없습니다. 실물을 보고 정확한 컬러를 입력해야 같은 품목으로 입고됩니다.</div>' : ''}
                ${paintColorNote ? `<div style="font-size:0.74rem;color:#b45309;margin-top:3px;">반납 건에 사출 컬러가 아닌 「${_escapeHtml(paintColorNote)}」가 적혀 있었습니다. 반납은 사출 컬러를 따르므로 ${prefillColor ? '「' + _escapeHtml(prefillColor) + '」로 바꿨습니다.' : '아래 사출 컬러 중에서 골라 주세요.'}</div>` : ''}
                ${knownColors.length ? `<div style="font-size:0.74rem;color:var(--text-secondary);margin-top:3px;">이 품목의 사출 컬러: ${knownColors.map(_escapeHtml).join(', ')} — 이 중 하나로만 입고할 수 있습니다.</div>` : ''}
            </div>
            <div class="form-group" style="margin-bottom:12px;">
                <label class="form-label">입고처 ${destInfo.evidence ? '' : '<span style="color:var(--accent-red);">* 확인 필요</span>'}</label>
                <select class="form-input" id="injSiteReturnDestSelect"${isRework ? ' disabled' : ''}>
                    ${isRework ? '' : '<option value="injection" selected>사출 창고 재고</option>'}
                    <option value="rework" ${isRework ? 'selected' : ''}>잔여 재공품 재고</option>
                </select>
                ${isRework ? '<div style="font-size:0.74rem;margin-top:3px;color:#7c3aed;">잔여 재공품 반납은 사출 창고로 입고할 수 없습니다.</div>' : ''}
                <div style="font-size:0.74rem;margin-top:3px;color:${destInfo.evidence ? 'var(--text-secondary)' : 'var(--accent-red)'};">
                    ${destInfo.evidence
                        ? '판정 근거: ' + _escapeHtml(destInfo.reason)
                        : '입고 경로 근거가 없어 추정한 값입니다(' + _escapeHtml(destInfo.reason) + '). 이 자재가 어디서 나왔는지 확인하고 고르세요.'}
                </div>
            </div>
            <div style="font-size:0.82rem;color:var(--text-secondary);background:rgba(124,45,18,.07);border:1px solid rgba(124,45,18,.25);border-radius:6px;padding:9px 12px;">
                실물을 확인한 뒤 입고 처리하세요. ${destText}
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="InjectionWarehouseModule.confirmSiteReturn('${id}')">
                <span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;">move_to_inbox</span> 입고 처리
            </button>
        `);
    }

    async function confirmSiteReturn(id) {
        if (typeof PaintingInputModule === 'undefined') return;

        // 중복 입고 방지 — 처리 중 버튼을 잠가 연타/재클릭으로 같은 반납이
        // 두 번 입고 처리되는 것을 막는다 (사용자 보고: 동일 LOT 6,120 EA 중복 입고).
        const confirmBtn = document.querySelector('#modal .modal-footer .btn-primary');
        if (confirmBtn) {
            if (confirmBtn.disabled) return;
            confirmBtn.disabled = true;
            confirmBtn.style.opacity = '0.6';
            confirmBtn.style.pointerEvents = 'none';
        }

        try {
            if (typeof PaintingInputModule.alignInflatedSiteReturns === 'function') {
                try { await PaintingInputModule.alignInflatedSiteReturns({ force: true }); }
                catch (e) { console.warn('[InjectionWarehouseModule] 반납수량 정리 실패:', e); }
            }
            const rec = (typeof Storage !== 'undefined' && Storage.getById)
                ? Storage.getById(DB.STORES.PAINTING_INPUT_INVENTORY, id)
                : null;
            const list = PaintingInputModule.listPendingReturns();
            const r = rec && rec.isSiteReturn && rec.returnStatus === 'pending'
                ? rec
                : list.find(function (x) { return String(x.id) === String(id); });
            if (!r) {
                // 이미 다른 클릭/세션에서 입고 처리됐을 수 있음 — 조용히 안내만 하고 종료
                UIUtils.toast('이미 입고 처리되었거나 반납 기록을 찾을 수 없습니다.', 'info');
                UIUtils.closeModal();
                renderSiteReturns();
                return;
            }
            const actor = _getResetActorFields();
            const colorInput = document.getElementById('injSiteReturnColorInput');
            const confirmedColor = colorInput ? colorInput.value.trim() : String(r.color || '').trim();
            // 컬러 없이 입고시키면 `차종||사출명||컬러` 키가 달라져 원래 품목이 아닌
            // 별개 품목으로 쌓인다(재고 미증가). 여기서 반드시 막는다.
            if (!confirmedColor) {
                UIUtils.toast('컬러를 입력해야 입고 처리할 수 있습니다. 실물 컬러를 확인해 주세요.', 'warning');
                if (colorInput) colorInput.focus();
                return;
            }
            // 반납은 사출 자재의 반납이라 사출 컬러로만 입고한다. 다른 컬러로 확정하면 별개 품목으로
            // 쌓인다(도장 컬러 G.B로 반납 570 EA가 CROM 재고에 안 잡힌 사례). 이 품목의 사출 컬러
            // 기록이 하나도 없을 때만(신규 품목) 입력값을 그대로 받는다.
            const knownColors = _knownColorsFor(r.carModel, r.partName);
            if (knownColors.length && !_isKnownColorOf(knownColors, confirmedColor)) {
                UIUtils.toast('「' + confirmedColor + '」는 이 품목의 사출 컬러가 아닙니다. 반납은 사출 컬러('
                    + knownColors.join(', ') + ')로만 입고할 수 있습니다.', 'warning');
                if (colorInput) colorInput.focus();
                return;
            }
            // IL 등 리워크 투입품은 애초에 사출 창고 재고가 아니다 — 이 반납을
            // INJECTION_INVENTORY로 입고시키면 사출 창고에 엉뚱한 품목이 쌓이고, 정작 도장현장
            // 출고로 줄어든 잔여 재공품 재고는 영영 복구되지 않는다(사용자 보고: "반납 시
            // 수량이 증가되는 문제"). 리워크 대상은 잔여 재공품 재고로 되돌린다.
            // 물류담당자가 모달에서 고른 입고처를 최우선으로 따른다. 자동 판정이 틀렸을 때
            // 사람이 바로잡을 수 있어야 같은 사고가 조용히 반복되지 않는다.
            const destSel = document.getElementById('injSiteReturnDestSelect');
            const pickedDest = destSel ? String(destSel.value || '') : '';
            // 잔여 재공품으로 판정된 반납은 사출 창고 입고를 허용하지 않는다(모달에서도 선택 불가).
            const isRework = _isReworkSiteReturn(r)
                ? true
                : ((pickedDest === 'rework' || pickedDest === 'injection')
                    ? pickedDest === 'rework'
                    : false);

            // 재고 반영보다 먼저 상태를 「확정」으로 바꿔 잠근다 — confirmSiteReturn 내부에서
            // returnStatus가 'pending'이 아니면 즉시 반환하므로, 뒤이은 동시 호출(재클릭 등)은
            // 여기서 걸러지고 재고 입고 기록이 두 번 생성되지 않는다.
            await PaintingInputModule.confirmSiteReturn(r.id, { confirmedBy: actor.resetBy });

            try {
                if (isRework) {
                    if (typeof ReworkWipModule === 'undefined' || typeof ReworkWipModule.receiveSiteReturn !== 'function') {
                        throw new Error('잔여 재공품 모듈을 사용할 수 없습니다.');
                    }
                    await ReworkWipModule.receiveSiteReturn({
                        carModel: r.carModel || '',
                        partName: r.partName || '',
                        color: confirmedColor,
                        lots: (r.lots || []).map(function (l) { return { lotNo: l.lotNo, qty: Number(l.qty) || 0 }; }),
                        quantity: Number(r.quantity) || 0,
                        note: '도장현장 반납 입고',
                        receivedBy: actor.receivedBy,
                        refReturnId: r.id
                    });
                } else {
                    await _addInventoryRecord({
                        date: InvCalc.stampFor(UIUtils.today()),
                        type: '입고',
                        carModel: r.carModel || '',
                        partName: r.partName || '',
                        color: confirmedColor,
                        lots: (r.lots || []).map(function (l) { return { lotNo: l.lotNo, qty: Number(l.qty) || 0 }; }),
                        lotNo: r.lotNo || (r.lots && r.lots[0] && r.lots[0].lotNo) || '',
                        quantity: Number(r.quantity) || 0,
                        unit: 'EA',
                        source: '도장현장 반납',
                        receivedBy: actor.receivedBy,
                        refReturnId: r.id
                    });
                }
            } catch (invErr) {
                // 재고 반영이 실패하면 확정 상태를 되돌려 「반납 대기」에서 다시 시도할 수 있게 한다.
                if (typeof PaintingInputModule.revertSiteReturn === 'function') {
                    try { await PaintingInputModule.revertSiteReturn(r.id); } catch (revertErr) { console.error(revertErr); }
                }
                throw invErr;
            }

            UIUtils.closeModal();
            UIUtils.toast(
                `입고 처리 완료 — ${UIUtils.formatNumber(r.quantity)} EA` +
                (isRework ? ' (잔여 재공품으로 반영)' : ''), 'success');
            renderSiteReturns();
            loadData();
        } catch (e) {
            console.error('[InjectionWarehouseModule] 반납 입고 처리 실패:', e);
            UIUtils.toast('입고 처리 실패: ' + (e && e.message ? e.message : e), 'error');
        } finally {
            if (confirmBtn) {
                confirmBtn.disabled = false;
                confirmBtn.style.opacity = '';
                confirmBtn.style.pointerEvents = '';
            }
        }
    }

    /** 관리자 — 아직 입고 처리 전(반납 대기)인 반납 건을 취소한다.
     *  잘못된 사유로 등록됐거나, 관련 없는 LOT까지 한꺼번에 묶여 반납된 경우 되돌리는 용도. */
    async function cancelSiteReturn(id) {
        const isAdmin = typeof AuthModule !== 'undefined' && typeof AuthModule.isAdminUser === 'function' && AuthModule.isAdminUser();
        if (!isAdmin) {
            UIUtils.toast('관리자만 반납 건을 취소할 수 있습니다.', 'warning');
            return;
        }
        if (typeof PaintingInputModule === 'undefined' || !PaintingInputModule.cancelSiteReturn) {
            UIUtils.toast('반납 취소 기능을 불러올 수 없습니다.', 'error');
            return;
        }
        const list = PaintingInputModule.listPendingReturns();
        const r = list.find(function (x) { return String(x.id) === String(id); });
        if (!r) { UIUtils.toast('반납 기록을 찾을 수 없습니다.', 'warning'); return; }
        const lotsTxt = (Array.isArray(r.lots) && r.lots.length)
            ? r.lots.map(function (l) { return (l.lotNo || '-') + '(' + UIUtils.formatNumber(l.qty) + ')'; }).join(', ')
            : (r.lotNo || '-');
        if (!confirm(
            '다음 반납 건을 취소(삭제)하시겠습니까?\n\n' +
            r.carModel + ' / ' + r.partName + (r.color ? ' / ' + r.color : '') + '\n' +
            'LOT: ' + lotsTxt + '\n합계: ' + UIUtils.formatNumber(r.quantity) + ' EA\n사유: ' + (r.returnReason || '-') +
            '\n\n삭제 후 복구할 수 없습니다. 도장현장에서 실제로 반납할 자재라면 다시 반납 처리해야 합니다.'
        )) return;
        try {
            await PaintingInputModule.cancelSiteReturn(id);
            UIUtils.toast('반납 건을 취소했습니다.', 'success');
            renderSiteReturns();
        } catch (e) {
            console.error('[InjectionWarehouseModule] 반납 취소 실패:', e);
            UIUtils.toast('반납 취소 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    /**
     * 입고 대기 LOT 목록 — 화면(창고 카드)과 대시보드가 **같은 규칙**을 쓰도록 하는 단일 출처.
     * 대시보드가 자기만의 계산을 하면 숨김·컷오버·검사건 매칭이 빠져 창고와 건수가 달라진다
     * (창고에서는 사라진 항목이 대시보드에는 계속 남아 있는 문제).
     */
    function _buildPendingInboundRows() {
        const inspections = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];
        const inStockSet = _buildInStockLotSet();
        const dismissedSet = _buildDismissedPendingSet();
        const rows = [];
        inspections
            .filter(i => (i.lots && i.lots.length > 0) || (Number(i.passQty) || 0) > 0)
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
            .forEach(insp => {
                _pendingLotsForInspection(insp, inStockSet, dismissedSet).forEach(lot => {
                    rows.push({
                        inspId: insp.id,
                        date: insp.date,
                        carModel: insp.carModel,
                        partName: insp.partName,
                        color: insp.color,
                        supplierName: insp.supplierName,
                        lotNo: lot.lotNo,
                        qty: lot.qty,
                        certReceived: lot.certReceived || false,
                        waitDays: _daysSince(insp.date)
                    });
                });
            });
        return rows;
    }

    /** 대시보드 등 외부 모듈용 — 설정(숨김·컷오버) 로드를 보장한 뒤 대기 목록 반환 */
    async function getPendingInboundRows() {
        await _ensurePendingCutoverLoaded();
        await _ensureDismissedPendingLoaded();
        await _backfillMissingInspectionInboundIds();
        await _settleQtyonlyPendingLots();
        return _buildPendingInboundRows();
    }

    // ── 수입 검사 완료품 입고 대기 섹션 ──────────────────────────────
    function renderInspStandby() {
        const card = document.getElementById('injInspStandbyCard');
        if (!card) return;

        if (!_dismissedPendingLoaded) {
            _ensureDismissedPendingLoaded().then(renderInspStandby).catch(() => {});
        }
        if (!_pendingCutoverLoaded) {
            _ensurePendingCutoverLoaded().then(renderInspStandby).catch(() => {});
        }
        if (!_inspIdBackfillDone && !_inspIdBackfillRunning) {
            _backfillMissingInspectionInboundIds().then(function (n) {
                if (n > 0) renderInspStandby();
            }).catch(function () {});
        }
        if (!_qtyonlySettleDone && !_qtyonlySettleRunning) {
            _settleQtyonlyPendingLots().then(function (n) {
                if (n > 0) renderInspStandby();
            }).catch(function () {});
        }

        // 창고 카드와 대시보드가 같은 규칙을 쓰도록 단일 출처(_buildPendingInboundRows)에서 가져온다
        const pendingRows = _buildPendingInboundRows();

        const dismissedCountBadge = _isAdminUser() && _dismissedPending.length > 0 ? `
            <button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.openDismissedPendingModal()"
                style="font-size:0.78rem;color:var(--text-muted);">
                <span class="material-symbols-outlined" style="font-size:0.9rem;">visibility_off</span>
                숨김 항목 (${_dismissedPending.length})
            </button>` : '';

        if (pendingRows.length === 0) {
            card.innerHTML = `
                <div style="display:flex; align-items:center; gap:8px; padding:10px 14px;
                            background:var(--bg-card); border:1px solid var(--border);
                            border-left:3px solid var(--accent-green); border-radius:8px;
                            margin-bottom:0; color:var(--accent-green); font-size:0.85rem;">
                    <span class="material-symbols-outlined" style="font-size:1.1rem;">check_circle</span>
                    <span style="font-weight:600;">사출 창고 입고 대기품</span>
                    <span style="color:var(--text-muted); font-size:0.8rem;">(수입 검사 완료품)</span>
                    <span style="margin-left:auto; display:flex; align-items:center; gap:6px;">
                        <span style="color:var(--text-muted); font-size:0.82rem;">입고 대기 없음</span>
                        ${dismissedCountBadge}
                        <button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.renderInspStandby()"
                            style="padding:2px 8px; font-size:0.78rem;">
                            <span class="material-symbols-outlined" style="font-size:0.9rem;">refresh</span>
                        </button>
                    </span>
                </div>`;
            return;
        }

        card.innerHTML = `
            <div class="card" style="margin-bottom:20px; border-left:3px solid var(--accent-orange,#f59e0b);">
                <div class="card-header" style="display:flex; align-items:center; justify-content:space-between;">
                    <h4 style="display:flex; align-items:center; gap:8px;">
                        <span class="material-symbols-outlined" style="color:var(--accent-orange,#f59e0b);">move_to_inbox</span>
                        사출 창고 입고 대기품
                        <span style="font-size:0.75rem; color:var(--text-muted); font-weight:400;">(수입 검사 완료품)</span>
                        <span style="font-size:0.78rem; background:var(--accent-orange,#f59e0b); color:#fff; padding:2px 8px; border-radius:12px; font-weight:600;">대기 ${pendingRows.length}건</span>
                        ${(function() {
                            // 3일 이상 방치된 건은 헤더에서 바로 눈에 띄게 — 늦은 입고가 미차감을 만든다
                            const overdue = pendingRows.map(function(r) { return _daysSince(r.date); })
                                .filter(function(w) { return w != null && w >= 3; });
                            if (!overdue.length) return '';
                            return `<span style="font-size:0.78rem;background:var(--accent-red);color:#fff;padding:2px 8px;border-radius:12px;font-weight:700;"
                                title="검사 후 3일 이상 창고 입고가 안 된 항목입니다. 늦게 입고하면 그 사이 출고가 미차감(과다출고)으로 잡힙니다.">
                                지연 ${overdue.length}건 · 최장 ${Math.max.apply(null, overdue)}일</span>`;
                        })()}
                    </h4>
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${_testInspections().length ? `
                        <button class="btn btn-sm" onclick="InjectionWarehouseModule.clearTestInspections()"
                            style="background:#fee2e2; color:#dc2626; border:1px solid #fca5a5;"
                            title="LOT 260101 등 [DEV] 테스트 시드 검사 데이터를 삭제합니다.">
                            <span class="material-symbols-outlined" style="font-size:1rem;">delete_sweep</span>
                            테스트 데이터 정리 (${_testInspections().length})
                        </button>` : ''}
                        ${pendingRows.length > 0 ? `
                        <button class="btn btn-sm btn-danger" onclick="InjectionWarehouseModule.addAllPendingInspections()"
                            title="현재 대기 중인 모든 검사건의 미입고 LOT을 성적서 접수 여부와 무관하게 합격수량 전체 일괄 입고 처리합니다.">
                            <span class="material-symbols-outlined" style="font-size:1rem;">done_all</span>
                            전체 일괄 입고 (${pendingRows.length}건)
                        </button>` : ''}
                        ${pendingRows.length > 0 && _isAdminUser() ? `
                        <button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.openBulkDeletePendingModal()"
                            style="color:#dc2626;border-color:#fca5a5;"
                            title="실물이 없는 대기 항목을 검토 후 일괄 삭제합니다 (관리자 전용, 재고 영향 없음, 삭제 전 자동 백업).">
                            <span class="material-symbols-outlined" style="font-size:1rem;">delete_forever</span>
                            일괄 삭제
                        </button>` : ''}
                        ${dismissedCountBadge}
                        <button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.renderInspStandby()">
                            <span class="material-symbols-outlined" style="font-size:1rem;">refresh</span>
                        </button>
                    </div>
                </div>
                <div class="card-body" id="injInspStandbyBody" style="padding:0;"></div>
            </div>`;
        // 검사 1건(inspId)에 몰려있는 미입고 LOT 개수 — 2건 이상이면 "전체입고" 버튼 노출
        const inspGroupCount = {};
        pendingRows.forEach(r => { inspGroupCount[r.inspId] = (inspGroupCount[r.inspId] || 0) + 1; });
        const inspGroupSeen = new Set();

        // 선입 역전: 창고에 더 최신 LOT이 이미 있는데 오래된 LOT이 나중에 입고 대기 중인 건
        const _fifoStockCache = {};
        const fifoInvMap = new Map();
        pendingRows.forEach(r => {
            const inv = _pendingLotFifoInversion(r, _fifoStockCache);
            if (inv) fifoInvMap.set(r.inspId + '|' + r.lotNo, inv);
        });
        if (fifoInvMap.size > 0) {
            const hdr = card.querySelector('.card-header h4');
            if (hdr) {
                hdr.insertAdjacentHTML('beforeend',
                    '<span style="font-size:0.78rem;background:#ea580c;color:#fff;padding:2px 8px;border-radius:12px;font-weight:700;" ' +
                    'title="창고에 이미 더 최신 LOT이 입고되어 있는데, 그보다 오래된 LOT이 나중에 검사·입고 대기 중입니다. 오래된 LOT부터 사용하도록 현장에 안내하세요.">' +
                    '선입 역전 ' + fifoInvMap.size + '건</span>');
            }
        }

        const body = card.querySelector('#injInspStandbyBody');
        body.innerHTML = `
            <div class="data-table-wrapper">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>검사일</th>
                            <th>차종</th>
                            <th>사출명</th>
                            <th>컬러</th>
                            <th>생산처</th>
                            <th>LOT번호</th>
                            <th style="text-align:center;">성적서</th>
                            <th style="text-align:right;">수량</th>
                            <th style="text-align:center;">상태</th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                        ${pendingRows.map(r => {
                            const groupCount = inspGroupCount[r.inspId] || 1;
                            const isFirstOfGroup = groupCount > 1 && !inspGroupSeen.has(r.inspId);
                            if (isFirstOfGroup) inspGroupSeen.add(r.inspId);
                            // 검사 후 방치된 일수 — 대기가 길수록 실물은 이미 나갔는데 장부 입고만
                            // 늦어져 미차감(과다출고)이 생긴다. 3일 넘으면 눈에 띄게 표시.
                            const waitDays = _daysSince(r.date);
                            const waitColor = waitDays >= 7 ? 'var(--accent-red)' : (waitDays >= 3 ? '#b45309' : 'var(--text-muted)');
                            const fifoInv = fifoInvMap.get(r.inspId + '|' + r.lotNo);
                            const fifoInvBadge = fifoInv
                                ? _fifoInversionBadge(fifoInv.newerLot, '선입 역전',
                                    '창고에 더 최신 LOT ' + fifoInv.newerLot + '이(가) 이미 입고되어 있습니다. 이 LOT(' + r.lotNo + ')이 더 오래된 물량이니 먼저 사용하도록 확인하세요.')
                                : '';
                            return `
                            <tr style="background:${fifoInv ? 'rgba(234,88,12,0.10)' : 'rgba(245,158,11,0.06)'};">
                                <td style="font-size:0.82rem;">
                                    ${(r.date || '').slice(0, 10)}
                                    ${waitDays != null ? `<div style="font-size:0.7rem;font-weight:${waitDays >= 3 ? '700' : '400'};color:${waitColor};">
                                        ${waitDays}일 대기</div>` : ''}
                                </td>
                                <td>${r.carModel || '-'}</td>
                                <td><strong>${r.partName || '-'}</strong></td>
                                <td>${r.color || '-'}</td>
                                <td style="font-size:0.82rem;">${r.supplierName || '-'}</td>
                                <td style="font-family:monospace; font-weight:600;">${r.lotNo || '-'}${fifoInvBadge}</td>
                                <td style="text-align:center;">
                                    ${r.certReceived
                                        ? '<span class="material-symbols-outlined" style="font-size:1.1rem;color:var(--accent-green);vertical-align:middle;">check_circle</span>'
                                        : '<span style="color:var(--text-muted);font-size:0.85rem;">-</span>'}
                                </td>
                                <td style="text-align:right; font-weight:700; color:var(--accent-blue);">${UIUtils.formatNumber(r.qty || 0)}</td>
                                <td style="text-align:center;">
                                    <span class="badge badge-warning" style="background:var(--accent-orange,#f59e0b);color:#fff;">입고대기</span>
                                </td>
                                <td style="white-space:nowrap;">
                                    <div style="display:flex; gap:4px; align-items:center;">
                                        <button class="btn btn-sm btn-outline" title="이 항목의 수입검사 상세 내용을 확인합니다."
                                                onclick="InjectionIncomingModule.view('${r.inspId}')">
                                            <span class="material-symbols-outlined" style="font-size:0.9rem;">visibility</span> 보기
                                        </button>
                                        <button class="btn btn-sm btn-primary" onclick="InjectionWarehouseModule.openAddFromInspection('${r.inspId}', '${r.lotNo}')">
                                            <span class="material-symbols-outlined" style="font-size:0.9rem;">add_circle</span> 입고
                                        </button>
                                        ${isFirstOfGroup ? `
                                        <button class="btn btn-sm btn-danger" title="이 검사건의 미입고 LOT ${groupCount}건을 합격수량 전체(성적서 접수 여부와 무관) 한 번에 입고 처리합니다."
                                                onclick="InjectionWarehouseModule.addAllFromInspection('${r.inspId}')">
                                            <span class="material-symbols-outlined" style="font-size:0.9rem;">done_all</span> 전체입고(${groupCount})
                                        </button>` : ''}
                                        <!-- 숨김(dismiss) 버튼 사용 중단 — 사용자 지시. 실물이 있는 대기 항목을 숨기면
                                             "실제로는 미처리인데 화면에서만 안 보이는" 상태가 되어 컷오버 버그와 같은
                                             부류의 혼란(재고-실물 불일치가 안 보이게 묻힘)을 만들 수 있다. 기존에
                                             숨긴 항목은 "숨김 항목" 버튼에서 계속 조회·복원 가능하다. -->
                                        ${false ? `
                                        <button class="btn btn-sm btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                                                title="이미 창고에 있는(반납·수동입고 포함) 중복 대기를 목록에서 삭제합니다. 수입검사 기록과 창고 재고는 건드리지 않습니다."
                                                onclick="InjectionWarehouseModule.dismissPendingLot('${r.inspId}', '${encodeURIComponent(r.lotNo || '')}')">
                                            <span class="material-symbols-outlined" style="font-size:0.9rem;">delete</span> 삭제
                                        </button>` : ''}
                                    </div>
                                </td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>`;
    }

    /** 관리자 전용 — 지금 "입고 대기" 목록에 떠 있는 항목을 검토 후 일괄 삭제한다.
     *  정의상 아직 창고(INJECTION_INVENTORY)에 입고되지 않은 항목만 대상이라 재고에는 영향이
     *  없다. 검사건의 LOT 일부만 대기 중이면(나머지는 이미 입고됨) 그 LOT만 골라 빼고 검사
     *  기록은 남긴다 — 이미 입고된 LOT의 이력·추적성은 절대 건드리지 않는다. 검사건 전체가
     *  대기 상태면 기록 자체를 지운다. 삭제 전 원본 전체를 INSPECTION_DELETE_LOGS에 백업하고,
     *  관리자 재인증 + 사유 입력을 강제한다(단건 삭제와 동일한 안전장치, injection_part1.js의
     *  _finalizeDeleteInspection과 같은 패턴). */
    function openBulkDeletePendingModal() {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 사용할 수 있습니다.', 'warning'); return; }
        const pendingRows = _buildPendingInboundRows();
        if (!pendingRows.length) { UIUtils.toast('삭제할 입고 대기 항목이 없습니다.', 'info'); return; }

        const byInsp = {};
        pendingRows.forEach(function (r) { (byInsp[r.inspId] = byInsp[r.inspId] || []).push(r); });
        const inspIds = Object.keys(byInsp);
        const totalQty = pendingRows.reduce(function (s, r) { return s + (Number(r.qty) || 0); }, 0);

        const rowsHtml = inspIds.map(function (inspId) {
            const rows = byInsp[inspId];
            const first = rows[0];
            const lotText = rows.map(function (r) { return r.lotNo + '(' + UIUtils.formatNumber(r.qty) + ')'; }).join(', ');
            const groupTotal = rows.reduce(function (s, r) { return s + (Number(r.qty) || 0); }, 0);
            return '<tr>' +
                '<td style="white-space:nowrap;padding:5px 8px;font-size:0.8rem;">' + _escapeHtml(String(first.date || '').slice(0, 10)) + '</td>' +
                '<td style="white-space:nowrap;padding:5px 8px;">' + _escapeHtml(first.carModel || '-') + '</td>' +
                '<td style="padding:5px 8px;">' + _escapeHtml(first.partName || '-') + '</td>' +
                '<td style="white-space:nowrap;padding:5px 8px;">' + _escapeHtml(first.color || '-') + '</td>' +
                '<td style="padding:5px 8px;font-family:monospace;font-size:0.78rem;">' + _escapeHtml(lotText) + '</td>' +
                '<td style="text-align:right;padding:5px 8px;font-weight:700;">' + UIUtils.formatNumber(groupTotal) + '</td>' +
            '</tr>';
        }).join('');

        UIUtils.showModal('입고 대기 항목 일괄 삭제 (관리자 전용)',
            '<div style="padding:4px 0;">' +
                '<div style="padding:12px 14px;border-radius:8px;border:1px solid rgba(220,38,38,.35);background:rgba(220,38,38,.07);font-size:0.85rem;line-height:1.6;margin-bottom:12px;">' +
                    '아직 창고에 입고되지 않은 수입검사 대기 항목 <strong>검사 ' + inspIds.length + '건 · LOT ' + pendingRows.length + '개 · 합계 ' +
                    UIUtils.formatNumber(totalQty) + ' EA</strong>를 삭제합니다.<br>' +
                    '창고 재고에는 영향이 없습니다(원래 입고 전이라 재고에 반영된 적이 없음). ' +
                    '삭제 전 원본은 자동으로 백업되며(수입검사 삭제 이력), <strong>되돌릴 수 없습니다.</strong><br>' +
                    '<strong style="color:#dc2626;">실물이 실제로 존재하는 자재라면 삭제하지 말고 「입고」로 처리하세요.</strong>' +
                '</div>' +
                '<div style="max-height:320px;overflow:auto;border:1px solid var(--border-color);border-radius:8px;margin-bottom:12px;">' +
                    '<table class="data-table compact" style="width:100%;border-collapse:collapse;">' +
                        '<thead><tr style="background:var(--bg-secondary);">' +
                            '<th style="padding:5px 8px;">검사일</th><th style="padding:5px 8px;">차종</th>' +
                            '<th style="padding:5px 8px;">사출명</th><th style="padding:5px 8px;">컬러</th>' +
                            '<th style="padding:5px 8px;">LOT(수량)</th><th style="text-align:right;padding:5px 8px;">합계</th>' +
                        '</tr></thead><tbody>' + rowsHtml + '</tbody>' +
                    '</table>' +
                '</div>' +
                '<div class="form-group">' +
                    '<label class="form-label">삭제 사유 <span style="color:var(--accent-red)">*</span></label>' +
                    '<textarea id="injBulkDeletePendingReason" class="form-textarea" rows="2" placeholder="예: 초기 테스트/오기입 검사건 — 실물 없음 확인"></textarea>' +
                '</div>' +
            '</div>',
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>' +
            '<button class="btn" style="background:#dc2626;color:#fff;" onclick="InjectionWarehouseModule.confirmBulkDeletePending()">' +
                '<span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;">delete_forever</span> 삭제(' + inspIds.length + '건)</button>',
            '720px'
        );
    }

    async function confirmBulkDeletePending() {
        const reasonEl = document.getElementById('injBulkDeletePendingReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('삭제 사유를 입력하세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }
        UIUtils.closeModal();

        AuthModule.requireAdminAuth(async function () {
            // 모달을 띄운 뒤 시간이 지났을 수 있으니 삭제 직전 다시 최신 목록으로 계산한다
            // (그 사이 누군가 일부를 입고 처리했을 수 있음 — 이미 입고된 건 절대 건드리면 안 됨).
            const pendingRows = _buildPendingInboundRows();
            const byInsp = {};
            pendingRows.forEach(function (r) { (byInsp[r.inspId] = byInsp[r.inspId] || []).push(r); });
            const inspIds = Object.keys(byInsp);
            if (!inspIds.length) { UIUtils.toast('삭제할 항목이 없습니다(이미 처리됨).', 'info'); return; }

            const user = AuthModule.getCurrentUser();
            const who = user ? (user.displayName || user.username) : '알 수 없음';
            let deletedInsp = 0, updatedInsp = 0, deletedLots = 0;

            for (const inspId of inspIds) {
                const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId);
                if (!insp) continue;
                const pendingLotNos = new Set(byInsp[inspId].map(function (r) { return String(r.lotNo || '').trim(); }));
                const sourceLots = (insp.lots && insp.lots.length > 0)
                    ? insp.lots
                    : (insp.lotNo ? [{ lotNo: insp.lotNo, qty: insp.passQty }] : []);
                const remainingLots = sourceLots.filter(function (l) { return !pendingLotNos.has(String(l.lotNo || '').trim()); });

                const logEntry = {
                    id: Storage.generateId(),
                    type: 'injection',
                    action: 'delete',
                    typeLabel: '사출 수입검사 (입고 대기 일괄 삭제)',
                    deletedAt: new Date().toISOString(),
                    deletedBy: who,
                    reason: reason,
                    originalId: inspId,
                    originalData: Object.assign({}, insp),
                    summary: (insp.date || '') + ' / ' + (insp.carModel || '') + ' ' + (insp.partName || '') +
                        ' / LOT ' + Array.from(pendingLotNos).join(',') + ' (' +
                        UIUtils.formatNumber(byInsp[inspId].reduce(function (s, r) { return s + (Number(r.qty) || 0); }, 0)) + 'EA)',
                    linkedInventoryDeleted: false
                };
                await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, logEntry);
                deletedLots += pendingLotNos.size;

                if (remainingLots.length === 0) {
                    await Storage.remove(DB.STORES.INJECTION_INSPECTIONS, inspId);
                    deletedInsp++;
                } else {
                    const remainQty = remainingLots.reduce(function (s, l) { return s + (Number(l.qty) || 0); }, 0);
                    await Storage.update(DB.STORES.INJECTION_INSPECTIONS, inspId, {
                        lots: remainingLots,
                        passQty: remainQty
                    });
                    updatedInsp++;
                }
            }

            UIUtils.toast(
                '입고 대기 ' + deletedLots + '개 LOT 삭제 완료 (검사건 전체삭제 ' + deletedInsp + '건 · 일부수정 ' + updatedInsp + '건)',
                'success'
            );
            renderInspStandby();
            loadData();
        });
    }

    // 대기 목록에서 특정 LOT을 숨김 처리하던 기능 — 사용 중단(사용자 지시).
    // 실물이 있는 대기 항목을 숨기면 "실제로는 미처리인데 화면에서만 안 보이는" 상태가 되어
    // 컷오버 버그와 같은 부류의 혼란(재고-실물 불일치가 안 보이게 묻힘)을 만들 수 있다.
    // 화면 버튼은 제거했고, 혹시 남은 참조가 호출해도 실행되지 않게 함수 자체도 막아둔다.
    // 기존에 이미 숨긴 항목은 openDismissedPendingModal에서 계속 조회·복원할 수 있다.
    async function dismissPendingLot() {
        UIUtils.toast('입고 대기 숨김 기능은 더 이상 사용하지 않습니다. 실물을 확인해 "입고" 처리하세요.', 'warning');
    }

    /**
     * 숨김 항목 1건의 현재 상태 — 삭제했을 때 무슨 일이 벌어지는지 판정한다.
     * 숨김 기록을 지우면 그 LOT은 다시 '입고 대기'로 올라온다. 이미 창고에 입고됐거나
     * 검사 기록이 없어진 건이면 되살아나지 않으므로 안전하게 정리할 수 있다.
     */
    function _dismissedEntryStatus(d) {
        const insp = d && d.inspId
            ? Storage.getById(DB.STORES.INJECTION_INSPECTIONS, String(d.inspId))
            : null;
        if (!insp) {
            return { kind: 'no-insp', label: '검사 기록 없음', color: 'var(--text-muted)',
                     note: '삭제해도 대기 목록에 다시 나타나지 않습니다.' };
        }
        const lots = (insp.lots && insp.lots.length > 0)
            ? insp.lots
            : (insp.lotNo ? [{ lotNo: insp.lotNo, qty: insp.passQty }] : []);
        const lot = lots.find(function(l) { return String(l.lotNo || '') === String(d.lotNo || ''); });
        const qty = _lotNum(lot ? lot.qty : 0);

        if (_isBeforePendingCutover(insp.date)) {
            return { kind: 'cutover', label: '컷오버 이전', color: 'var(--text-muted)', qty: qty,
                     note: '삭제해도 대기 목록에 다시 나타나지 않습니다.' };
        }
        if (_lotInStock(_buildInStockLotSet(), insp.partName, d.lotNo, qty, insp.id, insp.date)) {
            return { kind: 'stocked', label: '이미 입고됨', color: 'var(--accent-green)', qty: qty,
                     note: '이미 창고에 반영된 LOT입니다. 삭제해도 대기로 돌아오지 않습니다.' };
        }
        return { kind: 'pending', label: '미입고', color: 'var(--accent-red)', qty: qty,
                 note: '삭제하면 이 LOT이 입고 대기 목록에 다시 나타납니다.' };
    }

    // 숨김 처리된 항목 목록 (관리자 전용) — 복원 / 삭제 / 정리
    function openDismissedPendingModal() {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 볼 수 있습니다.', 'warning'); return; }
        const statuses = _dismissedPending.map(_dismissedEntryStatus);
        const cleanableCount = statuses.filter(function(s) { return s.kind !== 'pending'; }).length;

        const rows = _dismissedPending.map((d, idx) => {
            const st = statuses[idx];
            return `
            <tr>
                <td style="font-size:0.82rem;">${_escapeHtml(String(d.carModel || '-'))}</td>
                <td><strong>${_escapeHtml(String(d.partName || '-'))}</strong></td>
                <td>${_escapeHtml(String(d.color || '-'))}</td>
                <td style="font-family:monospace;">${_escapeHtml(String(d.lotNo || '-'))}</td>
                <td style="text-align:right;font-weight:600;">${st.qty ? UIUtils.formatNumber(st.qty) : '-'}</td>
                <td style="white-space:nowrap;">
                    <span style="font-size:0.76rem;font-weight:700;color:${st.color};">${st.label}</span>
                </td>
                <td style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">${_escapeHtml(String(d.dismissedAt || '').slice(0, 16).replace('T', ' '))}</td>
                <td style="font-size:0.78rem;">${_escapeHtml(String(d.dismissedBy || '-'))}</td>
                <td style="text-align:center;white-space:nowrap;">
                    ${d.inspId ? `
                    <button class="btn btn-sm btn-outline" title="이 LOT의 원천 수입검사 기록을 엽니다. 대기 목록에 다시 뜨지 않게 하려면 여기서 검사 기록을 삭제해야 합니다."
                        onclick="InjectionWarehouseModule.openLinkedInspection('${d.inspId}')">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">description</span> 원천 검사
                    </button>` : ''}
                    <button class="btn btn-sm btn-outline" title="대기 목록에 다시 노출합니다."
                        onclick="InjectionWarehouseModule.restoreDismissedPendingLot(${idx})">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">restore</span> 복원
                    </button>
                    <button class="btn btn-sm btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                        title="숨김 기록을 삭제합니다." onclick="InjectionWarehouseModule.removeDismissedPendingLot(${idx})">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">delete</span> 삭제
                    </button>
                </td>
            </tr>`;
        }).join('');

        const logRows = (_dismissedRemovedLog || []).slice(-20).reverse().map(function(l) {
            return `<tr>
                <td style="font-size:0.76rem;color:var(--text-muted);white-space:nowrap;">${_escapeHtml(String(l.removedAt || '').slice(0, 16).replace('T', ' '))}</td>
                <td style="font-size:0.78rem;">${_escapeHtml(String(l.partName || '-'))}</td>
                <td style="font-family:monospace;font-size:0.78rem;">${_escapeHtml(String(l.lotNo || '-'))}</td>
                <td style="font-size:0.78rem;">${_escapeHtml(String(l.removedBy || '-'))}</td>
                <td style="font-size:0.76rem;color:var(--text-muted);">${_escapeHtml(String(l.reason || '-'))}</td>
            </tr>`;
        }).join('');

        UIUtils.showModal('숨김 처리된 입고 대기 항목', `
            <div style="margin-bottom:10px;padding:10px 12px;border-radius:8px;background:var(--bg-secondary);
                        font-size:0.82rem;line-height:1.55;color:var(--text-secondary);">
                숨긴 항목은 대기 목록과 <strong>전체입고·일괄 입고 대상에서 모두 제외</strong>됩니다.
                <strong>복원</strong>은 대기 목록으로 되돌리고, <strong>삭제</strong>는 숨김 기록 자체를 지웁니다 —
                <span style="color:var(--accent-red);font-weight:600;">미입고 상태에서 삭제하면 그 LOT이 대기 목록에 다시 나타납니다.</span>
                <div style="margin-top:6px;">
                    대기 목록은 <strong>수입검사 기록에서 매번 다시 계산</strong>되므로, 숨김 기록만 지워서는 없앨 수 없습니다.
                    영구히 없애려면 <strong>원천 검사</strong>에서 수입검사 기록을 삭제하세요
                    (관리자 인증·사유 필요, 감사 로그에 남음). 검사 기록을 남겨야 한다면 <strong>숨김 상태 그대로 두는 것</strong>이 맞습니다.
                </div>
            </div>
            ${cleanableCount > 0 ? `
            <div style="margin-bottom:10px;text-align:right;">
                <button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.cleanupDismissedPending()"
                    title="이미 입고됐거나 검사 기록이 없어 대기로 돌아오지 않는 항목만 일괄 삭제합니다.">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;">cleaning_services</span>
                    정리 가능한 항목 일괄 삭제 (${cleanableCount})
                </button>
            </div>` : ''}
            <div class="data-table-wrapper">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>차종</th><th>사출명</th><th>컬러</th><th>LOT번호</th>
                            <th style="text-align:right;">수량</th><th>상태</th>
                            <th>숨김일시</th><th>숨김처리자</th><th></th>
                        </tr>
                    </thead>
                    <tbody>${rows || `<tr><td colspan="9" style="text-align:center;padding:20px;color:var(--text-muted);">숨김 처리된 항목이 없습니다.</td></tr>`}</tbody>
                </table>
            </div>
            ${logRows ? `
            <details style="margin-top:14px;">
                <summary style="cursor:pointer;font-size:0.82rem;font-weight:700;color:var(--text-secondary);">숨김 기록 삭제 이력 (최근 20건)</summary>
                <div class="data-table-wrapper" style="margin-top:8px;">
                    <table class="data-table compact">
                        <thead><tr><th>삭제일시</th><th>품명</th><th>LOT</th><th>삭제자</th><th>사유</th></tr></thead>
                        <tbody>${logRows}</tbody>
                    </table>
                </div>
            </details>` : ''}
        `, `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
            <button class="btn btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                title="중복 입고·검사 이력 없는 입고·숨김 항목을 한 번에 정리합니다 (백업 후 삭제)."
                onclick="UIUtils.closeModal();setTimeout(function(){InjectionWarehouseModule.openBulkCleanupModal();},80);">
                <span class="material-symbols-outlined" style="font-size:1rem;">cleaning_services</span> 과거 데이터 일괄 정리
            </button>`, '1000px');
    }

    // 숨김 기록 1건 삭제 — 되살아나는 항목이면 결과를 명시하고 사유를 받는다
    function removeDismissedPendingLot(idx) {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning'); return; }
        if (idx < 0 || idx >= _dismissedPending.length) return;
        const d = _dismissedPending[idx];
        const st = _dismissedEntryStatus(d);

        UIUtils.showModal('숨김 기록 삭제',
            `<div style="padding:4px 0;">
                <div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;line-height:1.6;">
                    <div><strong>${_escapeHtml(String(d.carModel || ''))} ${_escapeHtml(String(d.partName || ''))}</strong>
                        (${_escapeHtml(String(d.color || '-'))}) · LOT <strong>${_escapeHtml(String(d.lotNo || '-'))}</strong></div>
                    <div style="color:var(--text-muted);">숨김: ${_escapeHtml(String(d.dismissedAt || '').slice(0, 16).replace('T', ' '))}
                        · ${_escapeHtml(String(d.dismissedBy || '-'))}</div>
                </div>
                <div style="margin-top:10px;padding:10px 12px;border-radius:8px;
                            border:1px solid ${st.kind === 'pending' ? 'rgba(220,38,38,.3)' : 'rgba(148,163,184,.35)'};
                            background:${st.kind === 'pending' ? 'rgba(220,38,38,.06)' : 'rgba(148,163,184,.08)'};
                            font-size:0.83rem;line-height:1.55;">
                    <strong style="color:${st.color};">${st.label}</strong> — ${st.note}
                    ${st.kind === 'pending' ? `<div style="margin-top:6px;">대기로 되돌리려는 것이라면 <strong>복원</strong>을 쓰세요.
                        입고 대상에서 계속 빼두려면 <strong>숨김 상태 그대로</strong> 두면 됩니다.</div>` : ''}
                </div>
                <div class="form-group" style="margin-top:12px;">
                    <label class="form-label">삭제 사유 <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="dismissRemoveReason" placeholder="삭제 사유를 입력하세요">
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn" style="background:#dc2626;color:#fff;"
                onclick="InjectionWarehouseModule._confirmRemoveDismissedPendingLot(${idx})">삭제</button>`,
            '560px'
        );
    }

    async function _confirmRemoveDismissedPendingLot(idx) {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning'); return; }
        if (idx < 0 || idx >= _dismissedPending.length) return;
        const reasonEl = document.getElementById('dismissRemoveReason');
        const reason = reasonEl ? String(reasonEl.value || '').trim() : '';
        if (!reason) { UIUtils.toast('삭제 사유를 입력하세요.', 'warning'); reasonEl && reasonEl.focus(); return; }

        const [removed] = _dismissedPending.splice(idx, 1);
        await _logDismissedRemoval([removed], reason);
        await Storage.setConfigValue(DISMISSED_PENDING_KEY, _dismissedPending);

        UIUtils.closeModal();   // 사유 입력창 → 숨김 목록으로 복귀
        UIUtils.closeModal();   // 숨김 목록까지 닫고 새로 그린다
        UIUtils.toast('숨김 기록을 삭제했습니다.', 'success');
        openDismissedPendingModal();
        renderInspStandby();
    }

    // 대기로 되돌아오지 않는 항목(이미 입고됨·검사 없음·컷오버 이전)만 일괄 삭제
    function cleanupDismissedPending() {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 정리할 수 있습니다.', 'warning'); return; }
        const targets = _dismissedPending.filter(function(d) {
            return _dismissedEntryStatus(d).kind !== 'pending';
        });
        if (!targets.length) { UIUtils.toast('정리할 항목이 없습니다.', 'info'); return; }

        UIUtils.confirm(
            `정리 가능한 숨김 기록 ${targets.length}건을 삭제합니다.\n` +
            `이미 입고됐거나 검사 기록이 없는 항목이라 대기 목록에 다시 나타나지 않습니다.\n계속하시겠습니까?`,
            async () => {
                const keep = _dismissedPending.filter(function(d) {
                    return _dismissedEntryStatus(d).kind === 'pending';
                });
                await _logDismissedRemoval(targets, '정리 가능한 항목 일괄 삭제');
                _dismissedPending = keep;
                await Storage.setConfigValue(DISMISSED_PENDING_KEY, _dismissedPending);
                UIUtils.closeModal();
                UIUtils.toast(`${targets.length}건을 정리했습니다.`, 'success');
                openDismissedPendingModal();
                renderInspStandby();
            }
        );
    }

    // 숨김 처리 취소 — 대기 목록에 다시 노출
    async function restoreDismissedPendingLot(idx) {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 복원할 수 있습니다.', 'warning'); return; }
        if (idx < 0 || idx >= _dismissedPending.length) return;
        _dismissedPending.splice(idx, 1);
        await Storage.setConfigValue(DISMISSED_PENDING_KEY, _dismissedPending);
        UIUtils.toast('복원되었습니다.', 'success');
        UIUtils.closeModal();
        openDismissedPendingModal();
        renderInspStandby();
    }

    // 수입검사 1건의 LOT들이 이미 사출 창고(INJECTION_INVENTORY)에 입고 처리된 기록을 찾아 반환.
    // 각 항목에 consumed(이미 다른 출고 기록에서 사용됐는지)를 표시 — 수입검사 삭제 시
    // 창고 재고와의 정합성을 확인하는 용도로 사용한다(InjectionIncomingModule.remove에서 호출).
    function getLinkedInventoryForInspection(insp) {
        if (!insp) return [];
        const inventory = Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [];
        const sourceLots = (insp.lots && insp.lots.length > 0)
            ? insp.lots
            : (insp.lotNo ? [{ lotNo: insp.lotNo, qty: insp.passQty }] : []);

        const linked = [];
        sourceLots.forEach(lot => {
            if (!lot.lotNo) return;
            const qty = Number(lot.qty) || 0;
            if (qty <= 0) return;

            inventory.forEach(inv => {
                if (inv.type !== '입고' || inv.partName !== insp.partName) return;
                if (_isSiteReturnInbound(inv)) return;
                const invLots = (inv.lots && inv.lots.length > 0)
                    ? inv.lots
                    : (inv.lotNo ? [{ lotNo: inv.lotNo, qty: inv.quantity }] : []);
                invLots.forEach(invLot => {
                    if (invLot.lotNo !== lot.lotNo) return;
                    const invQty = Number(invLot.qty) || 0;
                    // 검사 인스턴스를 특정하는 inspId 가 가장 확실한 근거 — 수량이 보정돼 달라졌거나
                    // 검사일이 수정된 건도 놓치지 않도록 최우선으로 본다.
                    const matchesId = !!inv.inspId && String(inv.inspId) === String(insp.id);
                    const matchesQty = invQty === qty;
                    const matchesInsp = !!inv.inspDate && inv.inspDate === insp.date;
                    if (!matchesId && !matchesQty && !matchesInsp) return;

                    const consumed = inventory.some(o =>
                        o.type === '출고' && o.partName === insp.partName &&
                        (o.lotNo === lot.lotNo || (o.lots || []).some(l2 => l2.lotNo === lot.lotNo))
                    );
                    linked.push({ invId: inv.id, lotNo: lot.lotNo, qty: invQty, consumed });
                });
            });
        });
        return linked;
    }

    /** 창고에 이미 입고된 검사 LOT 수량 vs 수정 후 검사 LOT 수량 차이. */
    function diffLinkedInboundVsInspection(inspId, newLots) {
        const id = String(inspId || '').trim();
        if (!id) return [];
        const inbounds = (Storage.getAll(STORE) || []).filter(function (d) {
            return d && d.type === '입고'
                && String(d.inspId || '') === id
                && !_isSiteReturnInbound(d)
                && !_isStockBaselineRecord(d);
        });
        if (!inbounds.length) return [];
        const warehouse = {};
        inbounds.forEach(function (d) {
            _inboundLotList(d).forEach(function (l) {
                const n = String(l.lotNo || '').trim();
                if (!n) return;
                warehouse[n] = (warehouse[n] || 0) + (Number(l.qty) || 0);
            });
        });
        const inspection = {};
        (newLots || []).forEach(function (l) {
            const n = String((l && l.lotNo) || '').trim();
            if (!n) return;
            inspection[n] = (inspection[n] || 0) + (Number(l && l.qty) || 0);
        });
        const names = {};
        Object.keys(warehouse).forEach(function (n) { names[n] = true; });
        Object.keys(inspection).forEach(function (n) { names[n] = true; });
        const deltas = [];
        Object.keys(names).forEach(function (n) {
            const warehouseQty = warehouse[n] || 0;
            const inspQty = inspection[n] || 0;
            const delta = inspQty - warehouseQty;
            if (delta !== 0) {
                deltas.push({ lotNo: n, warehouseQty: warehouseQty, inspQty: inspQty, delta: delta });
            }
        });
        return deltas;
    }

    /** 수입검사 수정으로 줄어든 LOT 수량만큼 창고에 재고 수정 보정(출고)을 남긴다.
     *  기존 입고 기록은 지우지 않는다. 검사 수량이 늘어난 LOT은 여기서 입고하지 않는다. */
    async function applyInspectionQtyAdjustments(inspId, deltas) {
        const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId);
        if (!insp) return 0;
        const excess = (deltas || []).filter(function (d) { return d && d.delta < 0; });
        if (!excess.length) return 0;
        const nowStr = (UIUtils.now ? UIUtils.now() : new Date().toISOString().slice(0, 16).replace('T', ' '));
        let applied = 0;
        for (let i = 0; i < excess.length; i++) {
            const d = excess[i];
            const adjQty = Math.abs(Number(d.delta) || 0);
            if (adjQty <= 0) continue;
            await _addInventoryRecord({
                date: nowStr,
                type: '출고',
                carModel: insp.carModel || '',
                partName: insp.partName || '',
                color: insp.color || '',
                supplier: insp.supplierName || insp.supplier || '',
                lotNo: d.lotNo,
                lots: [{ lotNo: d.lotNo, qty: adjQty }],
                quantity: adjQty,
                unit: 'EA',
                source: '재고 수정 보정',
                resetReason: '수입검사 수정 — 합격수량 감소 반영',
                note: '수입검사 수정 LOT ' + d.lotNo + ' '
                    + UIUtils.formatNumber(d.warehouseQty) + ' → ' + UIUtils.formatNumber(d.inspQty),
                inspId: inspId,
                ..._actorFieldsForRecord('출고')
            });
            applied += 1;
        }
        return applied;
    }

    // ── 수입검사 품명 정정 → 사출 창고 동반 정정 ──────────────────────
    // 수입검사에서 품명을 잘못 골라 입고된 뒤 검사 품명을 고치면, 창고 입고 기록은 옛 품명으로
    // 남아 옛 품명 재고는 과다·새 품명 재고는 0 이 된다. 아래 두 함수로 창고를 함께 바로잡는다.
    //  1) 출고 이력이 없으면 → 입고 기록 자체의 품명/차종/컬러/사출처를 새 품명으로 정정
    //  2) 이미 일부 출고됐으면 → 출고 이력은 두고, 남은 수량만 「품명 대체」 전표 한 쌍
    //     (옛 품명 출고 − / 새 품명 입고 +, 같은 LOT)으로 옮긴다.

    /** 검사 1건의 창고 입고 기록과 LOT별 출고(소진) 수량을 계산한다. */
    function planInspectionPartNameChange(inspId, oldInfo) {
        const id = String(inspId || '').trim();
        const oldPart = String((oldInfo && oldInfo.partName) || '').trim();
        if (!id || !oldPart) return null;
        const inventory = Storage.getAll(STORE) || [];
        const inbounds = inventory.filter(function (d) {
            return d && d.type === '입고'
                && String(d.inspId || '') === id
                && String(d.partName || '').trim() === oldPart
                && !_isSiteReturnInbound(d)
                && !_isStockErrorResetRecord(d)
                && !_isStockBaselineRecord(d);
        });
        if (!inbounds.length) return null;
        const oldCar = String((oldInfo && oldInfo.carModel) || '').trim();
        const lots = {};
        inbounds.forEach(function (d) {
            _inboundLotList(d).forEach(function (l) {
                const n = String(l.lotNo || '').trim();
                if (!n) return;
                if (!lots[n]) lots[n] = { lotNo: n, inQty: 0, outQty: 0 };
                lots[n].inQty += Number(l.qty) || 0;
            });
        });
        inventory.forEach(function (o) {
            if (!o || o.type !== '출고') return;
            if (String(o.partName || '').trim() !== oldPart) return;
            if (oldCar && o.carModel && String(o.carModel).trim() !== oldCar) return;
            const outLots = (o.lots && o.lots.length) ? o.lots : (o.lotNo ? [{ lotNo: o.lotNo, qty: o.quantity }] : []);
            outLots.forEach(function (l) {
                const n = String(l.lotNo || '').trim();
                if (lots[n]) lots[n].outQty += Number(l.qty) || 0;
            });
        });
        const lotList = Object.keys(lots).map(function (n) {
            const r = lots[n];
            r.outQty = Math.min(r.inQty, r.outQty);
            r.remain = Math.max(0, r.inQty - r.outQty);
            return r;
        });
        return {
            inbounds: inbounds,
            lots: lotList,
            consumed: lotList.some(function (l) { return l.outQty > 0; }),
            totalIn: lotList.reduce(function (s, l) { return s + l.inQty; }, 0),
            totalRemain: lotList.reduce(function (s, l) { return s + l.remain; }, 0)
        };
    }

    /** plan 에 따라 창고를 새 품명으로 정정한다. 반환: { mode: 'rename'|'swap', count } */
    async function applyInspectionPartNameChange(inspId, oldInfo, plan) {
        const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId);
        if (!insp || !plan) return { mode: '', count: 0 };
        const allMats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const sameCarPart = allMats.filter(function (m) { return m.injPartName === insp.partName && m.carModel === insp.carModel; });
        const matMatch = sameCarPart.find(function (m) { return _splitMasterColors(m).some(function (mc) { return _colorsMatch(mc, insp.color || ''); }); })
            || (sameCarPart.length === 1 ? sameCarPart[0] : null);
        const newColor = _resolveMasterColor(insp.carModel, insp.partName, insp.color, allMats) || insp.color || '';
        const oldPart = String(oldInfo.partName || '');
        const nowStr = (UIUtils.now ? UIUtils.now() : new Date().toISOString().slice(0, 16).replace('T', ' '));
        const stamp = '[품명 정정 ' + nowStr + '] ' + oldPart + ' → ' + insp.partName;

        if (!plan.consumed) {
            for (let i = 0; i < plan.inbounds.length; i++) {
                const d = plan.inbounds[i];
                await Storage.update(STORE, d.id, {
                    partName: insp.partName || '',
                    carModel: insp.carModel || '',
                    color: newColor,
                    supplier: insp.supplierName || d.supplier || '',
                    injMaterialId: matMatch ? matMatch.id : d.injMaterialId,
                    partNameCorrectedFrom: oldPart,
                    note: (d.note ? d.note + ' / ' : '') + stamp
                });
            }
            return { mode: 'rename', count: plan.inbounds.length };
        }

        // 일부 출고됨 — 옛 입고는 검사 연결을 풀고(대체 완료 표시), 남은 수량만 한 쌍 전표로 옮긴다.
        for (let i = 0; i < plan.inbounds.length; i++) {
            const d = plan.inbounds[i];
            await Storage.update(STORE, d.id, {
                inspId: '',
                swappedInspId: String(inspId),
                partNameSwappedTo: insp.partName || '',
                note: (d.note ? d.note + ' / ' : '') + stamp + ' (잔량 품명 대체)'
            });
        }
        const moveLots = plan.lots.filter(function (l) { return l.remain > 0; })
            .map(function (l) { return { lotNo: l.lotNo, qty: l.remain }; });
        if (!moveLots.length) return { mode: 'swap', count: 0 };
        const qty = moveLots.reduce(function (s, l) { return s + l.qty; }, 0);
        const reason = '수입검사 품명 정정 — ' + oldPart + ' → ' + insp.partName;
        await _addInventoryRecord({
            date: nowStr,
            type: '출고',
            carModel: oldInfo.carModel || '',
            partName: oldPart,
            color: oldInfo.color || '',
            supplier: oldInfo.supplierName || '',
            lots: moveLots, lotNo: moveLots[0].lotNo, quantity: qty, unit: 'EA',
            source: '품명 대체',
            resetReason: reason,
            note: reason,
            swappedInspId: String(inspId),
            ..._actorFieldsForRecord('출고')
        });
        await _addInventoryRecord({
            date: nowStr,
            type: '입고',
            carModel: insp.carModel || '',
            partName: insp.partName || '',
            color: newColor,
            supplier: insp.supplierName || '',
            lots: moveLots, lotNo: moveLots[0].lotNo, quantity: qty, unit: 'EA',
            source: '품명 대체',
            note: reason,
            injMaterialId: matMatch ? matMatch.id : undefined,
            inspId: insp.id,
            inspDate: insp.date || undefined,
            partNameCorrectedFrom: oldPart,
            ..._actorFieldsForRecord('입고'),
            receivedAt: new Date().toISOString()
        });
        return { mode: 'swap', count: moveLots.length, qty: qty };
    }

    /** 수입검사와 연결된(inspId) 창고 입고인데 품명이 검사와 다른 건 — 검사 품명만 고쳐진 과거 데이터 */
    function findPartNameMismatches() {
        const insps = {};
        (Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || []).forEach(function (i) { insps[String(i.id)] = i; });
        const seen = {};
        const out = [];
        (Storage.getAll(STORE) || []).forEach(function (d) {
            if (!d || d.type !== '입고' || !d.inspId) return;
            if (_isSiteReturnInbound(d) || _isStockErrorResetRecord(d) || _isStockBaselineRecord(d)) return;
            const insp = insps[String(d.inspId)];
            if (!insp) return;
            const invPart = String(d.partName || '').trim();
            if (!invPart || invPart === String(insp.partName || '').trim()) return;
            const key = insp.id + '||' + invPart;
            if (seen[key]) return;
            seen[key] = true;
            const oldInfo = { partName: invPart, carModel: d.carModel || '', color: d.color || '', supplierName: d.supplier || '' };
            const plan = planInspectionPartNameChange(insp.id, oldInfo);
            if (plan) out.push({ insp: insp, oldInfo: oldInfo, plan: plan });
        });
        return out;
    }

    let _partMismatchCache = [];

    function openPartNameMismatchModal() {
        const list = findPartNameMismatches();
        if (!list.length) { UIUtils.toast('품명이 어긋난 창고 입고가 없습니다.', 'info'); renderOrphanInboundAudit(); return; }
        const esc = function (v) { return _escapeHtml(v == null ? '' : String(v)); };
        const rows = list.map(function (m, idx) {
            const p = m.plan;
            const lots = p.lots.map(function (l) {
                return esc(l.lotNo) + ' ' + UIUtils.formatNumber(l.inQty)
                    + (l.outQty ? ' <span style="color:#dc2626;">(출고 ' + UIUtils.formatNumber(l.outQty) + ')</span>' : '');
            }).join('<br>');
            return '<tr>' +
                '<td style="padding:6px 8px;white-space:nowrap;">' + esc(String(m.insp.date || '').slice(0, 16)) + '</td>' +
                '<td style="padding:6px 8px;">' + esc(m.oldInfo.partName) + '<br><span style="color:#2563eb;font-weight:700;">→ ' + esc(m.insp.partName) + '</span></td>' +
                '<td style="padding:6px 8px;font-family:monospace;font-size:0.78rem;white-space:nowrap;">' + lots + '</td>' +
                '<td style="padding:6px 8px;white-space:nowrap;">' + (p.consumed
                    ? '<span style="color:#b45309;font-weight:700;">품명 대체 ' + UIUtils.formatNumber(p.totalRemain) + 'EA</span>'
                    : '<span style="color:#059669;font-weight:700;">입고 품명 정정</span>') + '</td>' +
                '<td style="padding:6px 8px;"><button class="btn btn-sm btn-primary" onclick="InjectionWarehouseModule.fixPartNameMismatch(' + idx + ')">정정</button></td>' +
                '</tr>';
        }).join('');
        _partMismatchCache = list;
        UIUtils.showModal('수입검사 ↔ 창고 품명 불일치 정정',
            '<div style="padding:4px 0;">' +
                '<div style="padding:12px 14px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;margin-bottom:12px;font-size:0.84rem;line-height:1.65;">' +
                '수입검사 품명만 고쳐지고 창고 입고는 옛 품명으로 남은 건입니다. <strong>수입검사 품명이 맞는지 먼저 확인</strong>한 뒤 정정하세요.<br>' +
                '· 출고 이력 없음 → 입고 기록의 품명·차종·컬러를 검사 기준으로 정정 (LOT·입고일 유지)<br>' +
                '· 일부 출고됨 → 남은 수량만 「품명 대체」 전표(옛 품명 − / 새 품명 +)로 이동</div>' +
                '<table class="data-table compact" style="width:100%;border-collapse:collapse;font-size:0.82rem;">' +
                '<thead><tr style="background:var(--bg-secondary);">' +
                '<th style="padding:6px 8px;text-align:left;white-space:nowrap;">검사일</th>' +
                '<th style="padding:6px 8px;text-align:left;">창고 품명 → 검사 품명</th>' +
                '<th style="padding:6px 8px;text-align:left;white-space:nowrap;">LOT / 입고</th>' +
                '<th style="padding:6px 8px;text-align:left;white-space:nowrap;">처리</th>' +
                '<th style="padding:6px 8px;"></th>' +
                '</tr></thead><tbody>' + rows + '</tbody></table>' +
            '</div>',
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>' +
            (list.length > 1 ? '<button class="btn btn-primary" onclick="InjectionWarehouseModule.fixPartNameMismatch(-1)">전체 정정</button>' : ''),
            '760px'
        );
    }

    async function fixPartNameMismatch(idx) {
        const targets = idx < 0 ? _partMismatchCache.slice() : [_partMismatchCache[idx]].filter(Boolean);
        if (!targets.length) return;
        let renamed = 0, swapped = 0;
        for (let i = 0; i < targets.length; i++) {
            const m = targets[i];
            // 모달을 연 뒤 데이터가 바뀌었을 수 있으니 계획을 다시 계산
            const plan = planInspectionPartNameChange(m.insp.id, m.oldInfo);
            if (!plan) continue;
            const r = await applyInspectionPartNameChange(m.insp.id, m.oldInfo, plan);
            if (r.mode === 'rename') renamed++; else if (r.mode === 'swap') swapped++;
        }
        UIUtils.closeModal();
        UIUtils.toast('품명 정정 완료 — 입고 정정 ' + renamed + '건 · 품명 대체 ' + swapped + '건', 'success');
        try { loadData(); } catch (e) {}
        renderOrphanInboundAudit();
        if (findPartNameMismatches().length) openPartNameMismatchModal();
    }

    // ── 검사 이력 없는 입고 감사 ────────────────────────────────────
    // 수입검사 연동으로 만들어졌는데 정작 연결된 검사 기록이 없는 창고 입고를 찾아낸다.
    // (검사건 삭제 · 데이터 복원/초기화 등으로 검사만 사라진 경우 — 재고는 남아 실물과 어긋난다)
    function findOrphanInspectionInbounds() {
        const inventory = Storage.getAll(STORE) || [];
        const delLogs = (Storage.getAll(DB.STORES.INSPECTION_DELETE_LOGS) || [])
            .filter(function(l) { return String(l.type || '') === 'injection'; });

        // inspId 가 살아있는 건은 대량 스캔 전에 걸러낸다(_findLinkedInspectionId 의 LOT 폴백 탐색 비용 회피)
        const liveInspIds = new Set(
            (Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || []).map(function(i) { return String(i.id); })
        );

        return inventory.filter(function(d) {
            if (!d || d.type === '출고') return false;
            if (_isSiteReturnInbound(d)) return false;
            const fromInsp = /수입검사/.test(String(d.source || '')) || !!(d.inspDate || d.inspId);
            if (!fromInsp) return false;
            if (d.swappedInspId || d.partNameSwappedTo) return false;   // 품명 대체로 연결을 넘긴 옛 입고
            if (d.inspId && liveInspIds.has(String(d.inspId))) return false;
            return !_findLinkedInspectionId(d);
        }).map(function(d) {
            // 정상 삭제 절차를 거쳤다면 감사 로그에 원본이 남는다 — 원인 구분의 핵심 근거
            const log = delLogs.find(function(l) {
                if (d.inspId && String(l.originalId || '') === String(d.inspId)) return true;
                const od = l.originalData || {};
                if (String(od.partName || '') !== String(d.partName || '')) return false;
                const lots = (od.lots && od.lots.length) ? od.lots : (od.lotNo ? [{ lotNo: od.lotNo }] : []);
                const invLots = (d.lots && d.lots.length) ? d.lots : (d.lotNo ? [{ lotNo: d.lotNo }] : []);
                return lots.some(function(a) {
                    return invLots.some(function(b) { return String(a.lotNo || '') === String(b.lotNo || ''); });
                });
            }) || null;
            return { rec: d, log: log, qty: InvCalc.qtyOf(d), hasActor: !!String(d.receivedBy || '').trim() };
        }).sort(function(a, b) { return String(b.rec.date || '').localeCompare(String(a.rec.date || '')); });
    }

    /** 수입검사 기준 LOT별 합격수량 합계 (품명||LOT) — 초과 입고 판정의 기준선 */
    function _inspectionLotQtyMap() {
        const map = {};
        (Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || []).forEach(function(insp) {
            const lots = (insp.lots && insp.lots.length > 0)
                ? insp.lots
                : (insp.lotNo ? [{ lotNo: insp.lotNo, qty: insp.passQty }] : []);
            lots.forEach(function(l) {
                const lotNo = String(l.lotNo || '').trim();
                const qty = _lotNum(l.qty);
                if (!lotNo || qty <= 0) return;
                const k = _normKeyStr(insp.partName) + '||' + lotNo;
                map[k] = (map[k] || 0) + qty;
            });
        });
        return map;
    }

    /** 도장현장 반납 재입고 LOT별 합계 (품명||LOT) — 정당한 재입고분 */
    function _siteReturnQtyMap() {
        const map = {};
        (Storage.getAll(STORE) || []).forEach(function(d) {
            if (!_isSiteReturnInbound(d)) return;
            const lots = (d.lots && d.lots.length > 0)
                ? d.lots
                : (d.lotNo ? [{ lotNo: d.lotNo, qty: d.quantity }] : []);
            lots.forEach(function(l) {
                const lotNo = String(l.lotNo || '').trim();
                const qty = _lotNum(l.qty);
                if (!lotNo || qty <= 0) return;
                const k = _normKeyStr(d.partName) + '||' + lotNo;
                map[k] = (map[k] || 0) + qty;
            });
        });
        return map;
    }

    /** RST/DT 자동 생성 LOT·무표기는 실물 생산 LOT이 아니므로 수량 상한 검증 대상이 아니다 */
    function _isSyntheticLot(lotNo) {
        const v = String(lotNo == null ? '' : lotNo).trim();
        return !v || v === '무표기' || /^(RST|DT)/i.test(v);
    }

    /**
     * 한 LOT의 "정당하게 받은 수량" 상한.
     *  = 수입검사 입고량 + 도장현장 반납 재입고량.
     * 재고실사는 이 상한을 넘겨 LOT 수량을 올릴 수 없다 (수입검사에서 LOT·수량 확정 후 입고되므로).
     * hasBasis=false 면 근거가 없는 것(컷오버 이전 레거시 직접입고 등) — 상한을 강제하지 않는다.
     * 반납은 이미 출고한 재고의 재입고라 그것만으로는 근거가 되지 않는다 — 수입검사 기록이 있어야 한다.
     */
    let _authLotQtyCache = null;
    function _resetAuthLotQtyCache() { _authLotQtyCache = null; }
    function _authorizedLotQty(partName, lotNo) {
        if (!_authLotQtyCache) {
            _authLotQtyCache = { insp: _inspectionLotQtyMap(), ret: _siteReturnQtyMap() };
        }
        const key = _normKeyStr(partName) + '||' + String(lotNo == null ? '' : lotNo).trim();
        const inspQty = Number(_authLotQtyCache.insp[key]) || 0;
        const returnQty = Number(_authLotQtyCache.ret[key]) || 0;
        return {
            authorized: inspQty + returnQty,
            hasBasis: inspQty > 0,
            inspQty: inspQty,
            returnQty: returnQty
        };
    }

    /**
     * 현재고 확정(기준점) 레코드에 넣을 lots[] 을 계산한다.
     * confirmStockBaseline / _commitStockCount(관리자) 의 중복 로직을 통합한 공용 빌더.
     * 수입검사 근거가 있는 LOT의 수량이 허용 상한을 넘으면 상한으로 클램프하고 clampedLots 로 알린다
     * (재고실사 오입력이 그대로 기준점으로 굳는 것을 막는 2차 방어).
     */
    function _buildBaselineLots(carModel, partName, color) {
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const resolvedColor = _resolveMasterColor(carModel, partName, color, materials);
        const all = _filterProductRecords(carModel, partName, resolvedColor || color);
        const bal = InvCalc.lotBalances(_recordsForStockCalc(all));
        const clampedLots = [];
        const lots = (bal.lots || [])
            .filter(function (l) { return l.lotNo !== InvCalc.UNMATCHED && (Number(l.qty) || 0) > 0; })
            .map(function (l) {
                const lotNo = String(l.lotNo || '').trim() || '무표기';
                let qty = Number(l.qty) || 0;
                if (!_isSyntheticLot(lotNo)) {
                    const az = _authorizedLotQty(partName, lotNo);
                    if (az.hasBasis && qty > az.authorized) {
                        clampedLots.push({ lotNo: lotNo, from: qty, to: az.authorized });
                        qty = az.authorized;
                    }
                }
                return { lotNo: lotNo, qty: qty, date: l.date || '', supplier: l.supplier || '' };
            })
            .filter(function (l) { return l.qty > 0; });
        const total = lots.reduce(function (s, l) { return s + (Number(l.qty) || 0); }, 0);
        return {
            lots: lots,
            total: total,
            fullTotal: InvCalc.lotBalances(all).total,
            clampedLots: clampedLots,
            resolvedColor: resolvedColor || color || ''
        };
    }

    /** 생산현장으로 나간 출고인지 — 재고 보정·초기화는 제외 */
    function _isProductionOutbound(d) {
        if (!d || d.type !== '출고') return false;
        if (_isStockErrorResetRecord(d) || _isUnmatchedActionRecord(d) || _isStockBaselineRecord(d)) return false;
        const src = String(d.source || '').trim();
        const oType = String(d.outgoingType || '').trim();
        if (/재고 수정 보정|일괄 현재고 보정|재고 오류|현재고 확정/.test(src)) return false;
        return oType === '생산출고'
            || src === '사출 창고 생산출고'
            || src === '도장 작업 출고'
            || src === '도장 입고';
    }

    /** LOT별 생산출고 수량 합계 (품명||LOT) — 수동입고 후 바로 현장 출고한 건은 창고에 남은 초과가 아님 */
    function _productionOutQtyMap() {
        const map = {};
        (Storage.getAll(STORE) || []).forEach(function(d) {
            if (!_isProductionOutbound(d)) return;
            const lots = (d.lots && d.lots.length > 0)
                ? d.lots
                : (d.lotNo ? [{ lotNo: d.lotNo, qty: d.quantity }] : []);
            lots.forEach(function(l) {
                const lotNo = String(l.lotNo || '').trim();
                const qty = _lotNum(l.qty);
                if (!lotNo || qty <= 0) return;
                const k = _normKeyStr(d.partName) + '||' + lotNo;
                map[k] = (map[k] || 0) + qty;
            });
        });
        return map;
    }

    /**
     * 중복(이중) 입고 판정 — "같은 LOT이 2회 입고"는 중복이 아니다.
     * LOT번호는 생산일자 기준이라 한 LOT이 여러 번 나눠 들어오는 분할 입고가 정상이다.
     * 그래서 다음 두 가지 객관적 신호만 잡는다.
     *   ① 초과 입고 — (수입검사·수동 입고 − 생산출고) > 수입검사 합격수량
     *      도장현장 반납 입고는 출고분의 재입고이므로 합계에서 제외한다.
     *      수동입고 후 같은 LOT을 현장으로 출고한 수량도 창고에 남은 초과가 아니므로 뺀다.
     *      (검사 1000 · 현장 출고 500 · 반납 200 → 창고 700. 반납 200을 초과로 보면 안 된다)
     *   ② 완전 중복 — 같은 검사건(inspId)·같은 LOT·같은 수량이 2건 이상 (자동+수동 이중 등록)
     */
    function findDuplicateLotInbounds() {
        const inventory = (Storage.getAll(STORE) || []).filter(function(d) {
            return d && d.type === '입고'
                && !_isStockErrorResetRecord(d)
                && !_isUnmatchedActionRecord(d)
                && !_isStockBaselineRecord(d)
                && !_isSiteReturnInbound(d)
                && !_isStockCountAdjustmentRecord(d)
                && !_isQtyCorrectionRecord(d);
        });
        const inspQtyMap = _inspectionLotQtyMap();
        const shippedMap = _productionOutQtyMap();
        const groups = {};
        inventory.forEach(function(d) {
            const lots = (d.lots && d.lots.length > 0)
                ? d.lots
                : (d.lotNo ? [{ lotNo: d.lotNo, qty: d.quantity }] : []);
            lots.forEach(function(l) {
                const lotNo = String(l.lotNo || '').trim();
                const qty = _lotNum(l.qty);
                if (!lotNo || qty <= 0) return;
                const key = _normKeyStr(d.partName) + '||' + lotNo;
                (groups[key] = groups[key] || {
                    carModel: d.carModel || '', partName: d.partName || '',
                    color: d.color || '', lotNo: lotNo, entries: []
                }).entries.push({ rec: d, qty: qty });
            });
        });

        const out = [];
        Object.keys(groups).forEach(function(key) {
            const g = groups[key];
            if (g.entries.length < 2) return;
            g.entries.sort(function(a, b) {
                return String(a.rec.date || '').localeCompare(String(b.rec.date || ''));
            });
            g.totalQty = g.entries.reduce(function(s, e) { return s + e.qty; }, 0);
            g.inspQty = Number(inspQtyMap[key]) || 0;
            g.shippedQty = Number(shippedMap[key]) || 0;
            g.excess = g.inspQty > 0 ? Math.max(0, g.totalQty - g.shippedQty - g.inspQty) : 0;

            // ② 완전 중복 — 같은 검사건·같은 수량이 2건 이상
            const seen = {};
            g.exactDuplicates = [];
            g.entries.forEach(function(e) {
                const sig = String(e.rec.inspId || '') + '|' + e.qty;
                if (!e.rec.inspId) return;
                if (seen[sig]) g.exactDuplicates.push(e);
                else seen[sig] = e;
            });

            // 초과도 없고 완전 중복도 없으면 정상 분할 입고 — 경고하지 않는다
            if (g.excess <= 0 && g.exactDuplicates.length === 0) return;
            g.reasonKind = g.excess > 0 ? 'excess' : 'exact';
            // 초과분과 수량이 정확히 일치하는 기록이 있으면 그것이 삭제 후보
            g.suspect = null;
            if (g.excess > 0) {
                const matches = g.entries.filter(function(e) { return e.qty === g.excess; });
                if (matches.length) g.suspect = matches[matches.length - 1];
            } else if (g.exactDuplicates.length) {
                g.suspect = g.exactDuplicates[g.exactDuplicates.length - 1];
            }
            out.push(g);
        });

        return out.sort(function(a, b) {
            return (b.excess || 0) - (a.excess || 0) || b.totalQty - a.totalQty;
        });
    }

    /**
     * 현재고 확정(기준점)에 박힌 LOT 수량이 수입검사 입고량(허용 상한)을 넘는 경우를 찾는다.
     * findDuplicateLotInbounds() 가 재고실사 보정·기준점 레코드를 제외하기 때문에 생기는
     * 사각지대 — 재고실사에서 실사수량을 잘못 입력해 기준점이 부풀려진 케이스를 여기서 잡는다.
     */
    /** 품명+LOT 에 해당하는 수입검사를 찾아 수정 창을 연다 (여러 건이면 고르게 한다).
     *  재고실사 부풀림이 "실물이 실사 수량과 같음 = 수입검사 전표 수량 오류"인 경우,
     *  수입검사 LOT 수량·합격수량을 실제 수량으로 올리면 경고가 해소된다. */
    /** 재고실사로 이미 창고에 잡힌 LOT의 수입검사 수정 — 저장 시 그 LOT을 입고 정산 처리(입고 대기 제외) */
    function _editInspForStockCount(inspId, lotNo) {
        InjectionIncomingModule.edit(inspId);
        InjectionIncomingModule._settleLotOnSave = { inspId: inspId, lotNo: String(lotNo || '').trim() };
    }

    function openInspectionForLot(partName, lotNo) {
        const part = _normKeyStr(partName);
        const lot = String(lotNo || '').trim();
        const hits = (Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || []).filter(function (i) {
            if (_normKeyStr(i.partName) !== part) return false;
            const lots = (i.lots && i.lots.length) ? i.lots : (i.lotNo ? [{ lotNo: i.lotNo, qty: i.incomingQty }] : []);
            return lots.some(function (l) { return String(l.lotNo || '').trim() === lot; });
        }).sort(function (a, b) { return String(a.date || '').localeCompare(String(b.date || '')); });
        if (typeof InjectionIncomingModule === 'undefined' || typeof InjectionIncomingModule.edit !== 'function') {
            UIUtils.toast('수입검사 수정 기능을 불러올 수 없습니다.', 'error'); return;
        }
        if (!hits.length) {
            UIUtils.toast('품명 ' + partName + ' · LOT ' + lot + ' 수입검사 기록이 없습니다. 수입검사를 먼저 등록하세요.', 'warning');
            return;
        }
        const note = '<div style="padding:10px 12px;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;margin-bottom:10px;font-size:0.82rem;line-height:1.6;">' +
            '실물이 <strong>재고실사 수량과 같을 때</strong>만 수입검사 LOT 수량·합격수량을 실제 수량으로 올리세요.<br>' +
            '재고는 이미 재고실사로 창고에 잡혀 있으므로, 여기서 연 수정으로 저장하면 이 LOT은 <strong>입고 대기에 뜨지 않도록</strong> 자동 처리됩니다.</div>';
        if (hits.length === 1) {
            UIUtils.closeModal();
            _editInspForStockCount(hits[0].id, lot);
            UIUtils.toast('실물이 재고실사 수량과 같을 때만 수량을 올리세요. 저장하면 이 LOT은 입고 대기에 뜨지 않습니다.', 'info');
            return;
        }
        const rows = hits.map(function (i) {
            const l = ((i.lots && i.lots.length) ? i.lots : [{ lotNo: i.lotNo, qty: i.incomingQty }])
                .find(function (x) { return String(x.lotNo || '').trim() === lot; }) || {};
            return '<tr>' +
                '<td style="padding:6px 8px;white-space:nowrap;">' + _escapeHtml(String(i.date || '').slice(0, 16)) + '</td>' +
                '<td style="padding:6px 8px;">' + _escapeHtml(i.supplierName || '-') + '</td>' +
                '<td style="padding:6px 8px;text-align:right;white-space:nowrap;">' + UIUtils.formatNumber(Number(l.qty) || 0) + ' EA</td>' +
                '<td style="padding:6px 8px;"><button class="btn btn-sm btn-primary" onclick="UIUtils.closeAllModals();InjectionWarehouseModule._editInspForStockCount(\'' + i.id + '\',\'' + _escapeHtml(lot) + '\')">수정</button></td>' +
                '</tr>';
        }).join('');
        UIUtils.showModal('수입검사 선택 — ' + _escapeHtml(partName) + ' · LOT ' + _escapeHtml(lot),
            note + '<table class="data-table compact" style="width:100%;border-collapse:collapse;font-size:0.82rem;">' +
            '<thead><tr style="background:var(--bg-secondary);"><th style="padding:6px 8px;text-align:left;">검사일</th><th style="padding:6px 8px;text-align:left;">사출처</th>' +
            '<th style="padding:6px 8px;text-align:right;">LOT 수량</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>',
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>',
            '560px'
        );
    }

    function findBaselineInflatedLots() {
        _resetAuthLotQtyCache();
        const adjustMap = {}; // 품명||LOT → 재고실사 보정 순증(입고−출고)
        (Storage.getAll(STORE) || []).forEach(function(d) {
            if (!_isStockCountAdjustmentRecord(d)) return;
            const lots = (d.lots && d.lots.length > 0) ? d.lots : (d.lotNo ? [{ lotNo: d.lotNo, qty: d.quantity }] : []);
            lots.forEach(function(l) {
                const lotNo = String(l.lotNo || '').trim();
                const qty = _lotNum(l.qty);
                if (!lotNo || qty <= 0) return;
                const k = _normKeyStr(d.partName) + '||' + lotNo;
                adjustMap[k] = (adjustMap[k] || 0) + (d.type === '출고' ? -qty : qty);
            });
        });

        const stockMap = _calcStockMap();
        const out = [];
        Object.keys(stockMap).forEach(function(key) {
            const g = stockMap[key];
            const recs = _filterProductRecords(g.carModel, g.partName, g.color);
            const baseline = _findLatestStockBaseline(recs);
            if (!baseline || !Array.isArray(baseline.lots)) return;
            baseline.lots.forEach(function(l) {
                const lotNo = String(l.lotNo || '').trim();
                const qty = _lotNum(l.qty);
                if (!lotNo || qty <= 0 || _isSyntheticLot(lotNo)) return;
                const az = _authorizedLotQty(g.partName, lotNo);
                if (!az.hasBasis || qty <= az.authorized) return;
                const k = _normKeyStr(g.partName) + '||' + lotNo;
                out.push({
                    carModel: g.carModel, partName: g.partName, color: g.color || '', lotNo: lotNo,
                    baselineId: baseline.id,
                    baselineDate: String(InvCalc.normDate(baseline.date).stamp || baseline.date || ''),
                    baselineReason: String(baseline.baselineReason || baseline.note || '').trim(),
                    baselineQty: qty,
                    authorizedQty: az.authorized,
                    inspQty: az.inspQty,
                    returnQty: az.returnQty,
                    excess: qty - az.authorized,
                    auditInbound: Number(adjustMap[k]) || 0,
                    reasonKind: 'baseline_inflation'
                });
            });
        });
        return out.sort(function(a, b) { return b.excess - a.excess; });
    }

    /** 중복 입고 정리 모달 — 어느 기록을 지울지 고르게 한다 (관리자 전용) */
    function openDuplicateInboundModal() {
        const groups = findDuplicateLotInbounds();
        const inflated = findBaselineInflatedLots();
        if (!groups.length && !inflated.length) { UIUtils.toast('초과 입고·재고실사 부풀림 LOT이 없습니다.', 'info'); return; }
        const canDelete = _isAdminUser();

        const inflatedBlocks = inflated.map(function(x) {
            return `<div style="margin-top:14px;padding:10px 12px;border:1px solid rgba(220,38,38,.35);border-radius:8px;background:rgba(220,38,38,.04);">
                <div style="font-size:0.86rem;font-weight:700;">
                    ${_escapeHtml(x.carModel || '-')} · ${_escapeHtml(x.partName || '-')} · ${_escapeHtml(x.color || '-')}
                    <span style="font-family:monospace;margin-left:6px;">LOT ${_escapeHtml(x.lotNo)}</span>
                    <span style="margin-left:8px;font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:4px;background:#b4530912;border:1px solid #b4530944;color:#b45309;">재고실사 부풀림</span>
                </div>
                <div style="margin-top:4px;font-size:0.82rem;line-height:1.6;">
                    현재고 확정(${_escapeHtml(String(x.baselineDate).slice(0, 16))}) LOT 수량
                    <strong>${UIUtils.formatNumber(x.baselineQty)} EA</strong> 가
                    수입검사 입고 <strong>${UIUtils.formatNumber(x.authorizedQty)} EA</strong>
                    ${x.returnQty ? `(검사 ${UIUtils.formatNumber(x.inspQty)} + 반납 ${UIUtils.formatNumber(x.returnQty)}) ` : ''}
                    대비 <span style="color:var(--accent-red);font-weight:700;">${UIUtils.formatNumber(x.excess)} EA 초과</span>.
                    ${x.auditInbound > 0 ? `재고실사 보정 입고 순증 ${UIUtils.formatNumber(x.auditInbound)} EA.` : ''}
                    ${x.baselineReason ? `<div style="color:var(--text-muted);font-size:0.76rem;margin-top:2px;">사유: ${_escapeHtml(x.baselineReason)}</div>` : ''}
                </div>
                <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
                    <button class="btn btn-sm btn-primary"
                        onclick="InjectionWarehouseModule.openInspectionForLot('${_escapeHtml(x.partName)}','${_escapeHtml(x.lotNo)}')">수입검사 수량(${UIUtils.formatNumber(x.authorizedQty)}→${UIUtils.formatNumber(x.baselineQty)})으로 수정</button>
                    <button class="btn btn-sm btn-outline"
                        onclick="UIUtils.closeModal();InjectionWarehouseModule.showPartDetail('${_escapeHtml(x.carModel)}','${_escapeHtml(x.partName)}','${_escapeHtml(x.color || '')}')">입출고 이력 보기</button>
                </div>
                <div style="margin-top:5px;font-size:0.74rem;color:var(--text-muted);">
                    실물이 ${UIUtils.formatNumber(x.baselineQty)}개면 <strong>수입검사 수량 수정</strong>으로 올리세요 (창고 추가 입고 금지).
                    실물이 다르면 <strong>입출고 이력</strong>에서 원인이 된 <strong>재고실사 보정</strong> 입고를 확인하세요.
                </div>
            </div>`;
        }).join('');

        const blocks = groups.map(function(g) {
            const rows = g.entries.map(function(e) {
                const d = e.rec;
                const route = _invRoute(d);
                const who = _formatActorLabel(d.receivedBy || '') || '<span style="color:var(--accent-red);">미기록</span>';
                const isSuspect = g.suspect && g.suspect.rec.id === d.id && g.suspect.qty === e.qty;
                return `<tr${isSuspect ? ' style="background:rgba(220,38,38,.06);"' : ''}>
                    <td style="white-space:nowrap;font-size:0.8rem;">${_escapeHtml(String(InvCalc.normDate(d.date).stamp || d.date || '-'))}
                        ${isSuspect ? '<div style="font-size:0.68rem;color:var(--accent-red);font-weight:700;">삭제 후보</div>' : ''}</td>
                    <td style="white-space:nowrap;">
                        <span style="font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:4px;
                            border:1px solid ${route.color}44;background:${route.color}12;color:${route.color};">${route.label}</span>
                        <div style="font-size:0.68rem;color:var(--text-muted);">${_escapeHtml(String(d.source || '-'))}</div>
                    </td>
                    <td style="text-align:right;font-weight:700;white-space:nowrap;">${UIUtils.formatNumber(e.qty)}</td>
                    <td style="font-size:0.78rem;white-space:nowrap;">${who}</td>
                    <td style="text-align:center;white-space:nowrap;">
                        <button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.openIncomingTxView('${d.id}')">상세</button>
                        ${canDelete ? `<button class="btn btn-sm btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                            onclick="InjectionWarehouseModule.confirmDeleteDuplicateInbound('${d.id}')">이 기록 삭제</button>` : ''}
                    </td>
                </tr>`;
            }).join('');

            const reasonHtml = g.reasonKind === 'excess'
                ? `<span style="color:var(--accent-red);font-weight:700;">검사 합격 ${UIUtils.formatNumber(g.inspQty)} EA 대비
                     ${UIUtils.formatNumber(g.excess)} EA 초과</span>`
                : `<span style="color:#b45309;font-weight:700;">같은 검사건·같은 수량 ${g.exactDuplicates.length + 1}건 중복 등록</span>`;
            const shippedHtml = g.shippedQty
                ? ` · 생산출고 ${UIUtils.formatNumber(g.shippedQty)} EA`
                : '';
            return `<div style="margin-top:14px;padding:10px 12px;border:1px solid var(--border-color);border-radius:8px;">
                <div style="font-size:0.86rem;font-weight:700;">
                    ${_escapeHtml(g.carModel || '-')} · ${_escapeHtml(g.partName || '-')} · ${_escapeHtml(g.color || '-')}
                    <span style="font-family:monospace;margin-left:6px;">LOT ${_escapeHtml(g.lotNo)}</span>
                </div>
                <div style="margin-top:3px;font-size:0.8rem;">
                    입고 ${g.entries.length}회 · 합계 <strong>${UIUtils.formatNumber(g.totalQty)} EA</strong>${shippedHtml}
                    <span style="margin-left:8px;">${reasonHtml}</span>
                </div>
                <div class="data-table-wrapper" style="margin-top:6px;">
                    <table class="data-table compact" style="width:100%;">
                        <thead><tr>
                            <th>입고 일시</th><th>경로</th>
                            <th style="text-align:right;">수량</th><th>담당</th><th style="text-align:center;">작업</th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </div>`;
        }).join('');

        UIUtils.showModal('초과 입고 · 재고실사 부풀림 정리',
            `<div style="padding:4px 0;">
                <div style="padding:10px 12px;border-radius:8px;border:1px solid rgba(220,38,38,.3);
                            background:rgba(220,38,38,.06);font-size:0.84rem;line-height:1.6;">
                    <strong>수입검사 수량보다 많이 입고·확정</strong>됐거나, <strong>같은 검사건·같은 수량이 두 번 등록</strong>된 LOT입니다.
                    <div style="margin-top:6px;color:var(--text-muted);">
                        같은 LOT을 여러 번 나눠 받는 <strong>분할 입고는 정상</strong>이므로 목록에 뜨지 않습니다.
                        <strong>도장현장 반납</strong>은 출고분의 재입고라 비교하지 않습니다.
                        수동입고 후 <strong>생산출고로 이미 나간 수량</strong>도 창고에 남은 초과가 아니므로 뺍니다.
                        빨갛게 표시된 <strong>삭제 후보</strong>는 초과 수량과 정확히 일치하는 기록입니다 —
                        실물을 확인한 뒤 삭제하세요. 수입검사 기록은 변경되지 않습니다.
                    </div>
                </div>
                ${inflated.length ? `<div style="margin-top:12px;font-size:0.82rem;font-weight:700;color:var(--accent-red);">■ 재고실사·현재고 확정으로 부풀려진 LOT (${inflated.length}건)</div>${inflatedBlocks}` : ''}
                ${groups.length ? `<div style="margin-top:14px;font-size:0.82rem;font-weight:700;">■ 초과·중복 입고 LOT (${groups.length}건)</div>${blocks}` : ''}
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`,
            '900px'
        );
    }

    /** 중복 입고 기록 1건 삭제 — 이미 출고에 쓰였는지 확인하고 경고 */
    function confirmDeleteDuplicateInbound(recordId) {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning'); return; }
        const d = Storage.getById(STORE, recordId);
        if (!d) { UIUtils.toast('기록을 찾을 수 없습니다.', 'error'); return; }

        const qty = InvCalc.qtyOf(d);
        const lotText = (d.lots && d.lots.length)
            ? d.lots.map(function(l) { return l.lotNo; }).filter(Boolean).join(', ')
            : (d.lotNo || '무표기');
        const balance = _getLotBalancesForProduct(d.carModel, d.partName, d.color).balance;
        const after = (Number(balance.total) || 0) - qty;

        UIUtils.confirm(
            `${d.carModel || ''} ${d.partName || ''} (${d.color || '-'})\n` +
            `LOT ${lotText} · ${UIUtils.formatNumber(qty)} EA 입고 기록을 삭제합니다.\n\n` +
            `현재 재고 ${UIUtils.formatNumber(balance.total)} → 삭제 후 ${UIUtils.formatNumber(after)} EA\n` +
            (after < 0 ? '\n⚠ 삭제하면 재고가 마이너스가 됩니다. 이미 출고에 쓰인 입고일 수 있습니다.\n' : '') +
            `\n수입검사 기록은 그대로 유지됩니다. 계속하시겠습니까?`,
            async () => {
                try {
                    await Storage.remove(STORE, recordId);
                    UIUtils.toast('입고 기록을 삭제했습니다.', 'success');
                } catch (e) {
                    UIUtils.toast('삭제 실패: ' + (e && e.message ? e.message : e), 'error');
                    return;
                }
                UIUtils.closeModal();
                loadData();
                setTimeout(function() {
                    if (findDuplicateLotInbounds().length || findBaselineInflatedLots().length) openDuplicateInboundModal();
                }, 120);
            }
        );
    }

    // ── 과거 데이터 일괄 정리 (관리자 전용) ──────────────────────────
    // MES 안정화 이전 기간에 쌓인 중복/고아 기록을 한 번에 걷어내기 위한 도구.
    // 되돌릴 수 없으므로 (1) 대상 미리보기 (2) 사유 필수 (3) 삭제 전 JSON 백업 자동 저장을 강제한다.

    /**
     * 재고 보정 기록 — 미차감 반영(absorb)·미차감 리셋(clear)·재고 오류 초기화.
     * 실제 입출고가 아니라 과거 정합을 맞추려고 넣은 조정 기록이다.
     */
    function findAdjustmentRecords() {
        return (Storage.getAll(STORE) || []).filter(function(d) {
            return d && (_isUnmatchedActionRecord(d) || _isStockErrorResetRecord(d));
        }).sort(function(a, b) {
            return String(b.date || '').localeCompare(String(a.date || ''));
        });
    }

    /** 보정 기록 종류별 건수·수량 — 삭제 시 재고에 미치는 방향이 서로 다르다 */
    function _summarizeAdjustments(records) {
        const sum = { clear: 0, absorb: 0, reset: 0, resetQty: 0, total: records.length };
        records.forEach(function(d) {
            if (_isStockErrorResetRecord(d)) { sum.reset++; sum.resetQty += InvCalc.qtyOf(d); }
            else if (d.unmatchedAction === 'absorb') sum.absorb++;
            else if (d.unmatchedAction === 'clear') sum.clear++;
        });
        return sum;
    }

    function _productKeyOf(d) {
        return [_normKeyStr(d.carModel), _normKeyStr(d.partName), _normKeyStr(d.color)].join('||');
    }

    /**
     * 품목별 LOT 잔량 스냅샷 — 일괄 정리 전후를 비교해 재고를 원래대로 복구하기 위한 기준.
     * 입고 기록을 지우면 재고는 반드시 줄어든다. "현재 재고 변동 없음"을 지키려면
     * 삭제 후 차이만큼을 이월 기록으로 되돌려 놓는 수밖에 없다(산술적으로 불가피).
     */
    /** LOT별 수입검사일 — 삭제될 입고 기록에서 미리 거둬두고 이월 기록에 승계한다.
     *  후공정(도장 입고/작업 등)은 수입검사일을 자기 레코드에 저장하지 않고 매번 조회하므로,
     *  검사 기록과 창고 기록이 함께 사라지면 후공정 이력의 수입검사일이 '-'로 끊긴다. */
    function _collectLotInspDates(records) {
        const map = {};
        (records || []).forEach(function(d) {
            const rows = (d.lots && d.lots.length) ? d.lots : (d.lotNo ? [{ lotNo: d.lotNo }] : []);
            rows.forEach(function(l) {
                const lotNo = String(l.lotNo || '').trim();
                const inspDate = l.inspDate || d.inspDate;
                if (!lotNo || !inspDate) return;
                const k = _normKeyStr(d.partName) + '||' + lotNo;
                if (!map[k]) map[k] = inspDate;
            });
        });
        return map;
    }

    function _snapshotBalances(productKeys) {
        const snap = {};
        const all = Storage.getAll(STORE) || [];
        const byKey = {};
        all.forEach(function(d) {
            const k = _productKeyOf(d);
            (byKey[k] = byKey[k] || []).push(d);
        });
        productKeys.forEach(function(k) {
            const recs = byKey[k] || [];
            const res = StockDetailUI.lotBalancesFromRecords(recs, { positiveOnly: false });
            const lots = {};
            (res.lots || []).forEach(function(l) {
                if (l.lotNo === InvCalc.UNMATCHED) return;   // 미차감은 실물 LOT이 아니므로 이월 대상 아님
                lots[String(l.lotNo)] = Number(l.qty) || 0;
            });
            const ref = recs[0] || {};
            snap[k] = {
                carModel: ref.carModel || '', partName: ref.partName || '', color: ref.color || '',
                lots: lots, total: Number(res.balance.total) || 0
            };
        });
        return snap;
    }

    /** 스냅샷과 현재 상태의 LOT별 차이 → 이월 기록으로 메울 목록 */
    function _diffFromSnapshot(before) {
        const after = _snapshotBalances(Object.keys(before));
        const fixes = [];
        Object.keys(before).forEach(function(k) {
            const b = before[k];
            const a = after[k] || { lots: {}, total: 0 };
            const lotNos = new Set(Object.keys(b.lots).concat(Object.keys(a.lots)));
            const addLots = [];
            const subLots = [];
            lotNos.forEach(function(lotNo) {
                const diff = (Number(b.lots[lotNo]) || 0) - (Number(a.lots[lotNo]) || 0);
                if (diff > 0) addLots.push({ lotNo: lotNo, qty: diff });
                else if (diff < 0) subLots.push({ lotNo: lotNo, qty: -diff });
            });
            if (addLots.length || subLots.length) {
                fixes.push({
                    carModel: b.carModel, partName: b.partName, color: b.color,
                    addLots: addLots, subLots: subLots,
                    beforeTotal: b.total, afterTotal: a.total
                });
            }
        });
        return fixes;
    }

    /** 이월 기록 생성 — 정리 전 재고를 그대로 복원한다 */
    async function _applyCarryOverFixes(fixes, reason, actorFields, lotInspDates) {
        const inspMap = lotInspDates || {};
        let created = 0;
        for (const f of fixes) {
            const _inspOf = function(lotNo) {
                return inspMap[_normKeyStr(f.partName) + '||' + String(lotNo)] || '';
            };
            const base = {
                carModel: f.carModel, partName: f.partName, color: f.color,
                unit: 'EA',
                source: '과거 데이터 정리 — 재고 이월',
                cleanupCarryOver: true,
                cleanupReason: reason,
                cleanupAt: new Date().toISOString()
            };
            if (f.addLots.length) {
                try {
                    // LOT별 수입검사일을 승계 — 후공정 수입검사일 조회가 끊기지 않게 한다
                    const carriedLots = f.addLots.map(function(l) {
                        const insp = _inspOf(l.lotNo);
                        return insp ? { lotNo: l.lotNo, qty: l.qty, inspDate: insp }
                                    : { lotNo: l.lotNo, qty: l.qty };
                    });
                    const headInsp = carriedLots.map(function(l) { return l.inspDate; }).find(Boolean) || '';
                    await _addInventoryRecord(Object.assign({}, base, actorFields, {
                        date: InvCalc.stampFor(UIUtils.today()),
                        type: '입고',
                        lots: carriedLots,
                        lotNo: f.addLots[0].lotNo,
                        inspDate: headInsp || undefined,
                        quantity: f.addLots.reduce(function(s, l) { return s + l.qty; }, 0)
                    }));
                    created++;
                } catch (e) { console.warn('[cleanup] 이월 입고 실패:', f.partName, e); }
            }
            if (f.subLots.length) {
                try {
                    await _addInventoryRecord(Object.assign({}, base, {
                        date: InvCalc.stampFor(UIUtils.today()),
                        type: '출고',
                        outgoingBy: actorFields.receivedBy || '',
                        lots: f.subLots.map(function(l) { return { lotNo: l.lotNo, qty: l.qty }; }),
                        lotNo: f.subLots[0].lotNo,
                        quantity: f.subLots.reduce(function(s, l) { return s + l.qty; }, 0)
                    }));
                    created++;
                } catch (e) { console.warn('[cleanup] 이월 출고 실패:', f.partName, e); }
            }
        }
        return created;
    }

    /**
     * 자동 삭제 후보 — 초과분과 수량이 정확히 일치하는 기록 1건만 고른다.
     * "LOT당 1건만 남기고 나머지 삭제"는 절대 하면 안 된다. 한 LOT이 여러 번 나눠 들어오는
     * 분할 입고가 정상이라, 그렇게 지우면 멀쩡한 입고가 통째로 사라진다.
     * 초과분에 딱 맞는 기록이 없으면 자동 대상에서 빼고 사람이 판단하게 남긴다.
     */
    function _duplicateDeletionTargets(keepMode) {
        const targets = [];
        const skipped = [];
        findDuplicateLotInbounds().forEach(function(g) {
            let pick = null;
            if (g.reasonKind === 'excess') {
                // 초과 수량과 정확히 같은 기록만 후보. 여러 개면 keepMode로 어느 쪽을 지울지 결정
                const matches = g.entries.filter(function(e) { return e.qty === g.excess; });
                if (matches.length === 1) pick = matches[0];
                else if (matches.length > 1) {
                    if (keepMode === 'manual') {
                        pick = matches.filter(function(e) {
                            return !!e.rec.inspId || /수입검사/.test(String(e.rec.source || ''));
                        }).pop() || matches[matches.length - 1];
                    } else if (keepMode === 'insp') {
                        pick = matches.filter(function(e) {
                            return !e.rec.inspId && !/수입검사/.test(String(e.rec.source || ''));
                        }).pop() || matches[matches.length - 1];
                    } else {
                        pick = matches[matches.length - 1];   // 가장 이른 입고 유지 → 나중 것 삭제
                    }
                }
            } else if (g.exactDuplicates.length) {
                pick = g.exactDuplicates[g.exactDuplicates.length - 1];
            }

            if (!pick) {
                skipped.push({ lotNo: g.lotNo, partName: g.partName, excess: g.excess, totalQty: g.totalQty });
                return;
            }
            if (targets.some(function(t) { return t.rec.id === pick.rec.id; })) return;
            targets.push({ rec: pick.rec, qty: pick.qty, lotNo: g.lotNo, excess: g.excess });
        });
        targets.skipped = skipped;
        return targets;
    }

    function openBulkCleanupModal() {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 사용할 수 있습니다.', 'warning'); return; }

        const dupGroups = findDuplicateLotInbounds();
        const orphans = findOrphanInspectionInbounds();
        const hidden = _dismissedPending.slice();
        const hiddenPending = hidden.filter(function(d) {
            return _dismissedEntryStatus(d).kind === 'pending';
        }).length;

        const dupTargets = _duplicateDeletionTargets('earliest');
        const dupQty = dupTargets.reduce(function(s, t) { return s + (Number(t.qty) || 0); }, 0);
        const orphanQty = orphans.reduce(function(s, o) { return s + (Number(o.qty) || 0); }, 0);
        const adjRecords = findAdjustmentRecords();
        const adj = _summarizeAdjustments(adjRecords);
        const inflatedCount = findBaselineInflatedLots().length;

        if (!dupGroups.length && !orphans.length && !hidden.length && !adj.total) {
            UIUtils.toast('정리할 대상이 없습니다.', 'info');
            return;
        }

        UIUtils.showModal('과거 데이터 일괄 정리',
            `<div style="padding:4px 0;">
                <div style="padding:12px 14px;border-radius:8px;border:1px solid rgba(220,38,38,.35);
                            background:rgba(220,38,38,.07);font-size:0.85rem;line-height:1.6;">
                    <strong style="color:var(--accent-red);">삭제한 기록은 복구할 수 없습니다.</strong>
                    실행하면 삭제 대상 전체가 담긴 <strong>JSON 백업 파일이 먼저 다운로드</strong>된 뒤 삭제가 진행됩니다.
                    백업 파일은 반드시 보관하세요.
                </div>
                ${inflatedCount ? `<div style="padding:9px 12px;border-radius:8px;border:1px solid rgba(220,38,38,.3);background:rgba(220,38,38,.04);font-size:0.8rem;margin-top:8px;">
                    ⚠ <strong>재고실사 부풀림 LOT ${inflatedCount}건</strong> 은 이 일괄 정리 대상이 아닙니다 —
                    "초과 입고 · 재고실사 부풀림 LOT" 배너에서 각 LOT의 <strong>기준값을 직접 수정</strong>하세요.
                </div>` : ''}

                <label style="display:flex;gap:8px;align-items:flex-start;padding:10px 12px;margin-top:12px;
                              border:1px solid var(--border-color);border-radius:8px;cursor:pointer;">
                    <input type="checkbox" id="bulkCleanDup" ${dupTargets.length ? 'checked' : 'disabled'} style="margin-top:3px;">
                    <span style="flex:1;">
                        <strong>중복 입고 정리</strong>
                        <span style="color:var(--accent-red);font-weight:700;margin-left:6px;">${dupTargets.length}건 · ${UIUtils.formatNumber(dupQty)} EA</span>
                        <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
                            의심 LOT ${dupGroups.length}개 중 <strong>초과분과 수량이 정확히 일치하는 기록만</strong> 삭제합니다.
                            분할 입고, 도장현장 반납, 생산출고로 이미 나간 수량은 건드리지 않습니다.
                        </div>
                        <div style="margin-top:8px;font-size:0.8rem;">
                            남길 기록:
                            <label style="margin-left:6px;"><input type="radio" name="bulkKeepMode" value="earliest" checked
                                onchange="InjectionWarehouseModule._previewBulkCleanup()"> 가장 이른 입고 (권장)</label>
                            <label style="margin-left:10px;"><input type="radio" name="bulkKeepMode" value="manual"
                                onchange="InjectionWarehouseModule._previewBulkCleanup()"> 수동 입고</label>
                            <label style="margin-left:10px;"><input type="radio" name="bulkKeepMode" value="insp"
                                onchange="InjectionWarehouseModule._previewBulkCleanup()"> 수입검사 연동</label>
                        </div>
                        <div id="bulkDupPreview" style="margin-top:6px;font-size:0.78rem;color:var(--text-muted);"></div>
                    </span>
                </label>

                <label style="display:flex;gap:8px;align-items:flex-start;padding:10px 12px;margin-top:8px;
                              border:1px solid var(--border-color);border-radius:8px;cursor:pointer;">
                    <input type="checkbox" id="bulkCleanOrphan" ${orphans.length ? 'checked' : 'disabled'} style="margin-top:3px;">
                    <span style="flex:1;">
                        <strong>수입검사 이력 없는 입고 삭제</strong>
                        <span style="color:var(--accent-red);font-weight:700;margin-left:6px;">${orphans.length}건 · ${UIUtils.formatNumber(orphanQty)} EA</span>
                        <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
                            연결된 수입검사가 없는 창고 입고 기록을 전부 삭제합니다. <strong>재고가 그만큼 줄어듭니다.</strong>
                        </div>
                    </span>
                </label>

                <label style="display:flex;gap:8px;align-items:flex-start;padding:10px 12px;margin-top:8px;
                              border:1px solid var(--border-color);border-radius:8px;cursor:pointer;">
                    <input type="checkbox" id="bulkCleanHidden" ${hidden.length ? 'checked' : 'disabled'} style="margin-top:3px;">
                    <span style="flex:1;">
                        <strong>숨김 항목 전체 삭제</strong>
                        <span style="color:var(--accent-red);font-weight:700;margin-left:6px;">${hidden.length}건</span>
                        <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
                            숨김 기록을 모두 지웁니다. 창고 재고·수입검사 기록은 바뀌지 않습니다.
                            ${hiddenPending ? `<span style="color:#b45309;font-weight:700;">미입고 ${hiddenPending}건은 입고 대기 목록에 다시 나타납니다.</span>` : ''}
                        </div>
                    </span>
                </label>

                <label style="display:flex;gap:8px;align-items:flex-start;padding:10px 12px;margin-top:8px;
                              border:1px solid var(--border-color);border-radius:8px;cursor:pointer;">
                    <input type="checkbox" id="bulkCleanAdjust" ${adj.total ? 'checked' : 'disabled'} style="margin-top:3px;">
                    <span style="flex:1;">
                        <strong>보정 기록 삭제 (미차감 등)</strong>
                        <span style="color:var(--accent-red);font-weight:700;margin-left:6px;">${adj.total}건</span>
                        <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
                            미차감 리셋 ${adj.clear}건 · 미차감 반영 ${adj.absorb}건 · 재고 오류 초기화 ${adj.reset}건
                            (${UIUtils.formatNumber(adj.resetQty)} EA)
                        </div>
                    </span>
                </label>

                <div style="margin-top:12px;padding:11px 13px;border-radius:8px;border:1px solid rgba(5,150,105,.35);
                            background:rgba(5,150,105,.07);font-size:0.83rem;line-height:1.6;">
                    <label style="display:flex;gap:8px;align-items:flex-start;cursor:pointer;">
                        <input type="checkbox" id="bulkKeepStock" checked style="margin-top:3px;">
                        <span>
                            <strong style="color:#047857;">현재 재고 유지 (권장)</strong>
                            <div style="margin-top:3px;color:var(--text-secondary);">
                                정리 전 품목·LOT별 잔량을 기록해 두고, 삭제 후 차이를
                                <strong>「과거 데이터 정리 — 재고 이월」</strong> 기록으로 되돌립니다. 정리 후 재고 숫자가 지금과 똑같아집니다.
                                <div style="margin-top:4px;color:var(--text-muted);">
                                    ※ 입고 기록을 지우면 재고는 반드시 줄어듭니다. 재고를 지금 그대로 두려면
                                    이월 기록이 최소 1건은 남아야 합니다(산술적으로 불가피). 체크를 풀면 재고가 실제로 감소합니다.
                                </div>
                            </div>
                        </span>
                    </label>
                </div>

                <div class="form-group" style="margin-top:14px;">
                    <label class="form-label">정리 사유 <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="bulkCleanReason"
                        placeholder="예: MES 안정화 이전 기간 데이터 정리">
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn" style="background:#dc2626;color:#fff;"
                onclick="InjectionWarehouseModule._runBulkCleanup()">
                <span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;">download</span>
                백업 저장 후 삭제
             </button>`,
            '640px'
        );
        _previewBulkCleanup();
    }

    function _selectedKeepMode() {
        const el = document.querySelector('input[name="bulkKeepMode"]:checked');
        return el ? String(el.value || 'earliest') : 'earliest';
    }

    function _previewBulkCleanup() {
        const box = document.getElementById('bulkDupPreview');
        if (!box) return;
        const targets = _duplicateDeletionTargets(_selectedKeepMode());
        const qty = targets.reduce(function(s, t) { return s + (Number(t.qty) || 0); }, 0);
        const sample = targets.slice(0, 5).map(function(t) {
            return `LOT ${t.lotNo} · ${UIUtils.formatNumber(t.qty)} EA · ${String(t.rec.date || '').slice(0, 16)}`;
        }).join('<br>');
        const skipped = targets.skipped || [];
        box.innerHTML = `삭제 대상 <strong style="color:var(--accent-red);">${targets.length}건 · ${UIUtils.formatNumber(qty)} EA</strong>`
            + (sample ? `<div style="margin-top:4px;font-family:monospace;font-size:0.74rem;">${sample}${targets.length > 5 ? `<br>… 외 ${targets.length - 5}건` : ''}</div>` : '')
            + (skipped.length ? `<div style="margin-top:5px;color:#b45309;font-weight:700;">
                자동 판정 불가 ${skipped.length}건은 제외됨 — '중복 정리'에서 직접 확인하세요</div>` : '');
    }

    async function _runBulkCleanup() {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 사용할 수 있습니다.', 'warning'); return; }
        const reasonEl = document.getElementById('bulkCleanReason');
        const reason = reasonEl ? String(reasonEl.value || '').trim() : '';
        if (!reason) { UIUtils.toast('정리 사유를 입력하세요.', 'warning'); reasonEl && reasonEl.focus(); return; }

        const doDup = !!(document.getElementById('bulkCleanDup') || {}).checked;
        const doOrphan = !!(document.getElementById('bulkCleanOrphan') || {}).checked;
        const doHidden = !!(document.getElementById('bulkCleanHidden') || {}).checked;
        const doAdjust = !!(document.getElementById('bulkCleanAdjust') || {}).checked;
        const keepStock = !!(document.getElementById('bulkKeepStock') || {}).checked;
        if (!doDup && !doOrphan && !doHidden && !doAdjust) {
            UIUtils.toast('정리할 항목을 선택하세요.', 'warning'); return;
        }

        const keepMode = _selectedKeepMode();
        const dupTargets = doDup ? _duplicateDeletionTargets(keepMode) : [];
        const orphanTargets = doOrphan ? findOrphanInspectionInbounds() : [];
        const hiddenTargets = doHidden ? _dismissedPending.slice() : [];
        const adjustTargets = doAdjust ? findAdjustmentRecords() : [];

        // 같은 레코드가 중복·고아 양쪽에 걸릴 수 있으므로 id로 합친다
        const recIds = new Set();
        const deleteRecords = [];
        dupTargets.forEach(function(t) {
            if (recIds.has(t.rec.id)) return;
            recIds.add(t.rec.id); deleteRecords.push({ reasonKind: '중복입고', rec: t.rec });
        });
        orphanTargets.forEach(function(o) {
            if (recIds.has(o.rec.id)) return;
            recIds.add(o.rec.id); deleteRecords.push({ reasonKind: '검사이력없음', rec: o.rec });
        });
        adjustTargets.forEach(function(d) {
            if (recIds.has(d.id)) return;
            recIds.add(d.id); deleteRecords.push({ reasonKind: '보정기록', rec: d });
        });

        const totalQty = deleteRecords.reduce(function(s, r) { return s + InvCalc.qtyOf(r.rec); }, 0);
        const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
            ? AuthModule.getCurrentUser() : null;
        const who = (user && (user.displayName || user.username)) || '알 수 없음';

        UIUtils.confirm(
            `창고 기록 ${deleteRecords.length}건 (${UIUtils.formatNumber(totalQty)} EA)` +
            (hiddenTargets.length ? ` · 숨김 기록 ${hiddenTargets.length}건` : '') + `을 삭제합니다.\n\n` +
            (keepStock
                ? '삭제 후 "재고 이월" 기록으로 현재 재고를 그대로 복원합니다.\n'
                : '⚠ 재고 유지를 끄셨습니다. 삭제한 입고 수량만큼 재고가 실제로 줄어듭니다.\n') +
            `삭제 전 백업 JSON이 다운로드됩니다. 복구는 불가능합니다.\n계속하시겠습니까?`,
            async () => {
                // 1) 백업 먼저 — 저장에 실패하면 삭제도 하지 않는다
                try {
                    Storage.exportJSON({
                        exportedAt: new Date().toISOString(),
                        exportedBy: who,
                        reason: reason,
                        keepMode: keepMode,
                        keepStock: keepStock,
                        deletedInventoryRecords: deleteRecords.map(function(r) {
                            return { kind: r.reasonKind, record: r.rec };
                        }),
                        deletedDismissedEntries: hiddenTargets,
                        balancesBeforeCleanup: _snapshotBalances(
                            Array.from(new Set(deleteRecords.map(function(r) { return _productKeyOf(r.rec); })))
                        )
                    }, '사출창고_일괄정리_백업');
                } catch (e) {
                    UIUtils.toast('백업 파일 생성에 실패해 삭제를 중단했습니다.', 'error');
                    return;
                }

                // 2) 삭제 전 잔량 스냅샷 (재고 유지 옵션)
                const affectedKeys = Array.from(new Set(deleteRecords.map(function(r) {
                    return _productKeyOf(r.rec);
                })));
                const beforeSnap = keepStock ? _snapshotBalances(affectedKeys) : null;
                // 삭제될 기록에서 LOT별 수입검사일을 미리 거둬둔다 (이월 기록에 승계)
                const lotInspDates = _collectLotInspDates(deleteRecords.map(function(r) { return r.rec; }));

                let ok = 0, fail = 0;
                for (const r of deleteRecords) {
                    try { await Storage.remove(STORE, r.rec.id); ok++; }
                    catch (e) { fail++; console.warn('[bulkCleanup] 기록 삭제 실패:', r.rec.id, e); }
                }

                // 3) 재고 원복 — 삭제로 달라진 LOT 잔량만큼 이월 기록 생성
                let carried = 0;
                if (keepStock && beforeSnap) {
                    const fixes = _diffFromSnapshot(beforeSnap);
                    carried = await _applyCarryOverFixes(fixes, reason, _actorFieldsForRecord('입고'), lotInspDates);
                }

                if (hiddenTargets.length) {
                    try {
                        await _logDismissedRemoval(hiddenTargets, `[일괄정리] ${reason}`);
                        _dismissedPending = [];
                        await Storage.setConfigValue(DISMISSED_PENDING_KEY, _dismissedPending);
                    } catch (e) {
                        console.warn('[bulkCleanup] 숨김 항목 삭제 실패:', e);
                        fail++;
                    }
                }

                UIUtils.closeModal();
                UIUtils.toast(
                    `일괄 정리 완료 — 기록 ${ok}건 삭제` +
                    (hiddenTargets.length ? ` · 숨김 ${hiddenTargets.length}건 삭제` : '') +
                    (carried ? ` · 재고 이월 ${carried}건 생성 (재고 변동 없음)` : '') +
                    (fail ? ` · 실패 ${fail}건 (콘솔 확인)` : ''),
                    fail ? 'warning' : 'success');
                loadData();
            }
        );
    }

    // 사출품현황 상단 경고 배너 — 검사 이력 없는 입고가 있으면 숨기지 않고 항상 드러낸다
    function renderOrphanInboundAudit() {
        const card = document.getElementById('injOrphanInboundCard');
        if (!card) return;
        const orphans = findOrphanInspectionInbounds();
        const dupes = findDuplicateLotInbounds();
        const inflated = findBaselineInflatedLots();
        const anomalyCount = dupes.length + inflated.length;
        let dupeBanner = anomalyCount ? `
            <div class="card" style="margin-bottom:20px;border-left:3px solid var(--accent-red);background:rgba(239,68,68,.04);">
                <div class="card-header" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                    <h4 style="display:flex;align-items:center;gap:8px;margin:0;">
                        <span class="material-symbols-outlined" style="color:var(--accent-red);">content_copy</span>
                        초과 입고 · 재고실사 부풀림 LOT
                        <span style="font-size:0.78rem;background:var(--accent-red);color:#fff;padding:2px 8px;border-radius:12px;font-weight:600;">
                            ${anomalyCount}건</span>
                    </h4>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button class="btn btn-sm" style="background:#dc2626;color:#fff;border-color:#dc2626;"
                            onclick="InjectionWarehouseModule.openDuplicateInboundModal()">
                            <span class="material-symbols-outlined" style="font-size:1rem;">rule</span> 정합 점검·정리
                        </button>
                        ${_isAdminUser() ? `
                        <button class="btn btn-sm btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                            title="중복 입고·검사 이력 없는 입고·숨김 항목을 한 번에 정리합니다 (백업 후 삭제)."
                            onclick="InjectionWarehouseModule.openBulkCleanupModal()">
                            <span class="material-symbols-outlined" style="font-size:1rem;">cleaning_services</span> 과거 데이터 일괄 정리
                        </button>` : ''}
                    </div>
                </div>
                <div class="card-body" style="padding:10px 14px;font-size:0.82rem;color:var(--text-secondary);">
                    수입검사 수량보다 창고에 더 많이 남았거나(초과 입고), 재고실사·현재고 확정으로 LOT 수량이
                    수입검사 입고량을 넘게 확정된(${inflated.length}건) LOT입니다. 재고가 실물보다 많을 수 있습니다.
                    분할 입고, 도장현장 반납, 생산출고로 이미 나간 수량은 제외했습니다.
                </div>
            </div>` : '';

        const partMismatches = findPartNameMismatches();
        if (partMismatches.length) dupeBanner = `
            <div class="card" style="margin-bottom:20px;border-left:3px solid #f59e0b;background:rgba(245,158,11,.05);">
                <div class="card-header" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                    <h4 style="display:flex;align-items:center;gap:8px;margin:0;">
                        <span class="material-symbols-outlined" style="color:#f59e0b;">sync_problem</span>
                        수입검사 ↔ 창고 품명 불일치
                        <span style="font-size:0.78rem;background:#f59e0b;color:#fff;padding:2px 8px;border-radius:12px;font-weight:600;">${partMismatches.length}건</span>
                    </h4>
                    <button class="btn btn-sm btn-primary" onclick="InjectionWarehouseModule.openPartNameMismatchModal()">
                        <span class="material-symbols-outlined" style="font-size:16px;">build</span> 불일치 정정</button>
                </div>
            </div>` + dupeBanner;
        if (orphans.length === 0) { card.innerHTML = dupeBanner; return; }

        const totalQty = orphans.reduce(function(s, o) { return s + (Number(o.qty) || 0); }, 0);
        const noActor = orphans.filter(function(o) { return !o.hasActor; }).length;
        card.innerHTML = dupeBanner + `
            <div class="card" style="margin-bottom:20px;border-left:3px solid var(--accent-red);background:rgba(239,68,68,.04);">
                <div class="card-header" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                    <h4 style="display:flex;align-items:center;gap:8px;margin:0;">
                        <span class="material-symbols-outlined" style="color:var(--accent-red);">report</span>
                        수입검사 이력 없는 입고
                        <span style="font-size:0.78rem;background:var(--accent-red);color:#fff;padding:2px 8px;border-radius:12px;font-weight:600;">
                            ${orphans.length}건 · ${UIUtils.formatNumber(totalQty)} EA</span>
                    </h4>
                    <span style="font-size:0.75rem;color:var(--text-muted);display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        검사 기록 없이 재고로 잡힌 입고입니다. 실물을 확인하고 검사 이력 복원 또는 입고 취소로 정리하세요.
                        ${noActor ? `<strong style="color:var(--accent-red);">· 담당 미기록 ${noActor}건</strong>` : ''}
                        ${_isAdminUser() ? `
                        <button class="btn btn-sm btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                            onclick="InjectionWarehouseModule.openBulkCleanupModal()">
                            <span class="material-symbols-outlined" style="font-size:0.9rem;">cleaning_services</span> 과거 데이터 일괄 정리
                        </button>` : ''}
                    </span>
                </div>
                <div class="card-body" style="padding:0;">
                    <div class="data-table-wrapper" style="overflow-x:auto;">
                        <table class="data-table compact" style="width:100%;">
                            <thead>
                                <tr>
                                    <th style="white-space:nowrap;">창고 입고 일시</th>
                                    <th style="white-space:nowrap;">수입검사 일시</th>
                                    <th style="white-space:nowrap;">차종</th>
                                    <th style="white-space:nowrap;">품명</th>
                                    <th style="white-space:nowrap;">컬러</th>
                                    <th style="white-space:nowrap;">LOT번호</th>
                                    <th style="white-space:nowrap;text-align:right;">수량</th>
                                    <th style="white-space:nowrap;">담당</th>
                                    <th style="white-space:nowrap;">검사 기록 상태</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${orphans.map(function(o) {
                                    const d = o.rec;
                                    const lotText = (d.lots && d.lots.length)
                                        ? d.lots.map(function(l) { return l.lotNo; }).filter(Boolean).join(', ')
                                        : (d.lotNo || '무표기');
                                    const inspText = _inspDateTextFor(d) || '미등록';
                                    const who = _formatActorLabel(d.receivedBy || '');
                                    const status = o.log
                                        ? `<span style="color:#b45309;font-weight:600;">삭제됨</span>
                                           <div style="font-size:0.7rem;color:var(--text-muted);">
                                             ${_escapeHtml(String(o.log.deletedBy || '-'))} ·
                                             ${_escapeHtml(String(o.log.deletedAt || '').slice(0, 16).replace('T', ' '))}<br>
                                             사유: ${_escapeHtml(String(o.log.reason || '-'))}</div>`
                                        : `<span style="color:var(--accent-red);font-weight:700;">삭제 로그 없음</span>
                                           <div style="font-size:0.7rem;color:var(--text-muted);">정상 삭제 절차 밖에서 검사 기록이 사라짐</div>`;
                                    return `
                                    <tr>
                                        <td style="white-space:nowrap;font-size:0.82rem;">${_escapeHtml(String(InvCalc.normDate(d.date).stamp || d.date || '-'))}</td>
                                        <td style="white-space:nowrap;font-size:0.82rem;">${_escapeHtml(inspText)}</td>
                                        <td style="white-space:nowrap;">${_escapeHtml(String(d.carModel || '-'))}</td>
                                        <td style="white-space:nowrap;"><strong>${_escapeHtml(String(d.partName || '-'))}</strong></td>
                                        <td style="white-space:nowrap;">${_escapeHtml(String(d.color || '-'))}</td>
                                        <td style="font-family:monospace;font-size:0.8rem;">${_escapeHtml(lotText)}</td>
                                        <td style="text-align:right;font-weight:700;white-space:nowrap;">${UIUtils.formatNumber(o.qty)}</td>
                                        <td style="white-space:nowrap;${who ? '' : 'color:var(--accent-red);font-weight:700;'}">${who ? _escapeHtml(who) : '미기록'}</td>
                                        <td>${status}</td>
                                    </tr>`;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>`;
    }

    // 검사건은 지우고 창고 입고 기록은 남길 때 — 남는 기록에 "수입검사 삭제됨" 표식을 남긴다.
    // 표식이 없으면 입출고 이력에는 수입검사 입고만 보이고 검사 이력은 없는 상태가 되어
    // 원인을 추적할 수 없다(경로 배지는 이 값으로 삭제 사유·삭제자를 보여준다).
    async function markLinkedInventoryInspDeleted(ids, info) {
        const meta = info || {};
        for (const id of (ids || [])) {
            try {
                await Storage.update(STORE, id, {
                    inspDeletedAt: meta.deletedAt || new Date().toISOString(),
                    inspDeletedBy: meta.deletedBy || '',
                    inspDeleteReason: meta.reason || ''
                });
            } catch (e) { console.warn('[markLinkedInventoryInspDeleted] 실패:', id, e); }
        }
    }

    // linked 창고 입고 기록 삭제 — 위 함수로 확인된, 아직 소비되지 않은 레코드만 넘겨야 함
    async function removeLinkedInventoryRecords(ids) {
        for (const id of (ids || [])) {
            try { await Storage.remove(DB.STORES.INJECTION_INVENTORY, id); }
            catch (e) { console.warn('[removeLinkedInventoryRecords] 실패:', id, e); }
        }
    }

    // 콤마 포함 문자열 수량도 안전하게 숫자화 (InvCalc._num과 동일 규칙)
    function _lotNum(v) { return Number(String(v == null ? '' : v).replace(/,/g, '')) || 0; }

    // "이미 입고됨" 판정.
    // 1) 이 검사 ID로 연결된 입고 → 완료
    // 2) 이 검사일시(inspDate)가 찍힌 입고 → 예전 입고 경로(inspId 없이 날짜만 저장)
    // 3) 수량만 같은 입고(qtyonly)는 검사 ID가 없을 때만. 사내 생산입고와 LOT·수량이
    //    우연히 같으면 미입고 LOT이 대기에서 빠지는 사고(CHEVY 260815)가 난다.
    function _addInStockKeys(set, partName, lotNo, qty, inspId, inspDate) {
        if (!lotNo || qty <= 0) return;
        if (inspId)   set.add(`${partName}||${lotNo}||inspid:${inspId}`);
        if (inspDate) set.add(`${partName}||${lotNo}||insp:${inspDate}`);
        if (!inspId && !inspDate) set.add(`${partName}||${lotNo}||qtyonly:${qty}`);
    }

    function _lotInStock(set, partName, lotNo, qty, inspId, inspDate) {
        if (inspId && set.has(`${partName}||${lotNo}||inspid:${inspId}`)) return true;
        if (inspDate && set.has(`${partName}||${lotNo}||insp:${inspDate}`)) return true;
        if (inspId) return false;
        return set.has(`${partName}||${lotNo}||qtyonly:${_lotNum(qty)}`);
    }

    /** 검사(품명+LOT+차종)에 대해, 아직 이 검사와 연결되지 않은(inspId 없음) 기존 입고 기록을 찾는다.
     *  실물이 먼저 "직접 입고(수기 등록)"로 창고에 들어오고 수입검사가 나중에 등록된 경우,
     *  _lotInStock()의 qtyonly 매칭은 항상 insp.id가 있어 통과하지 못해(의도된 제한 — CHEVY 260815
     *  사고 참고) 대기 목록에 계속 남는다. 「입고」를 누르기 직전 여기서 한 번 더 확인해
     *  같은 실물이 두 번 재고로 잡히는 사고를 막는다. */
    function _findUnlinkedDirectInbound(carModel, partName, lotNo) {
        const part = String(partName || '').trim();
        const lot = String(lotNo || '').trim();
        if (!part || !lot) return null;
        const car = String(carModel || '').trim();
        const inventory = Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [];
        for (const i of inventory) {
            if (i.type !== '입고' || i.inspId) continue;
            if (String(i.partName || '').trim() !== part) continue;
            if (car && i.carModel && String(i.carModel).trim() !== car) continue;
            const lots = (i.lots && i.lots.length) ? i.lots : (i.lotNo ? [{ lotNo: i.lotNo, qty: i.quantity }] : []);
            const hit = lots.find(function(l) { return String(l.lotNo || '').trim() === lot; });
            if (hit) return { record: i, lotNo: hit.lotNo, qty: _lotNum(hit.qty) };
        }
        return null;
    }

    /** 전체입고/일괄입고처럼 확인 없이 한 번에 여러 LOT을 처리하는 경로용 —
     *  검사와 연결되지 않은 기존 입고와 충돌하는 LOT은 걸러내 별도로 반환한다.
     *  걸러진 LOT은 개별 「입고」 버튼(연결/별도입고 확인창)에서 사람이 직접 처리해야 한다. */
    function _splitConflictingPendingLots(insp, pendingLots) {
        const clean = [];
        const conflicts = [];
        (pendingLots || []).forEach(function(l) {
            const hit = _findUnlinkedDirectInbound(insp.carModel, insp.partName, l.lotNo);
            if (hit) conflicts.push({ lot: l, conflict: hit });
            else clean.push(l);
        });
        return { clean: clean, conflicts: conflicts };
    }

    // 현재 창고(INJECTION_INVENTORY)에 이미 입고된 LOT 판정 키 집합 (_addInStockKeys 규칙)
    // 도장현장 반납 입고도 넣는다. 검사 입고 없이 현장 출고됐다가 반납된 LOT을 대기 목록에
    // 남겨 두면 「입고」를 또 눌러 같은 실물이 두 번 재고로 잡힌다.
    function _buildInStockLotSet() {
        const inventory = Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [];
        const inStockSet = new Set();
        inventory.filter(function(i) {
            return i.type === '입고';
        }).forEach(i => {
            if (i.lots && i.lots.length > 0) {
                i.lots.forEach(function(lot) {
                    _addInStockKeys(inStockSet, i.partName, lot.lotNo, _lotNum(lot.qty), i.inspId, i.inspDate);
                });
            } else if (i.lotNo) {
                _addInStockKeys(inStockSet, i.partName, i.lotNo, _lotNum(i.quantity), i.inspId, i.inspDate);
            }
        });
        return inStockSet;
    }

    /**
     * 수동 입고하려는 LOT이 "수입검사 입고 대기" 항목인지 찾는다.
     * 대기 항목을 수동 입고로 처리하면 inspId·inspDate가 안 붙어 대기 목록에 그대로 남고,
     * 나중에 누가 '전체입고'를 누르면 같은 실물이 두 번 재고로 잡힌다(이중 입고).
     */
    function _findPendingInspectionsForLots(carModel, partName, lots) {
        const inspections = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];
        const inStockSet = _buildInStockLotSet();
        const dismissedSet = new Set(_dismissedPending.map(function(d) {
            return _dismissedPendingKey(d.inspId, d.lotNo);
        }));
        const wanted = new Set((lots || [])
            .map(function(l) { return String(l.lotNo || '').trim(); })
            .filter(Boolean));
        if (wanted.size === 0) return [];

        const part = String(partName || '').trim();
        const car = String(carModel || '').trim();
        const out = [];
        inspections.forEach(function(insp) {
            if (String(insp.partName || '').trim() !== part) return;
            // 차종은 검사건에 비어 있을 수 있어, 값이 있을 때만 비교한다
            if (car && insp.carModel && String(insp.carModel).trim() !== car) return;
            const pend = _pendingLotsForInspection(insp, inStockSet).filter(function(l) {
                return wanted.has(String(l.lotNo || '').trim()) &&
                    !dismissedSet.has(_dismissedPendingKey(insp.id, l.lotNo));
            });
            if (pend.length) out.push({ insp: insp, lots: pend });
        });
        return out;
    }

    // 수동 입고 저장 보류 컨텍스트 (대기 항목과 충돌해 사용자 선택을 기다리는 중)
    let _pendingManualInboundCtx = null;

    function _showManualInboundConflictModal() {
        const ctx = _pendingManualInboundCtx;
        if (!ctx) return;
        const single = ctx.matches.length === 1;
        const rows = ctx.matches.map(function(m) {
            const wait = _daysSince(m.insp.date);
            const lotText = m.lots.map(function(l) {
                return `${l.lotNo} · ${UIUtils.formatNumber(Number(l.qty) || 0)} EA`;
            }).join('<br>');
            return `<div style="padding:8px 10px;border:1px solid var(--border-color);border-radius:6px;margin-top:6px;">
                <div style="font-size:0.82rem;">
                    <strong>검사일 ${_escapeHtml(String(m.insp.date || '-').slice(0, 16))}</strong>
                    ${wait != null ? `<span style="margin-left:6px;color:${wait >= 3 ? '#b45309' : 'var(--text-muted)'};font-weight:${wait >= 3 ? '700' : '400'};">${wait}일 대기</span>` : ''}
                </div>
                <div style="margin-top:4px;font-family:monospace;font-size:0.8rem;">${lotText}</div>
            </div>`;
        }).join('');

        const manualQty = Number(ctx.data.quantity) || 0;
        const inspQty = ctx.matches.reduce(function(s, m) {
            return s + m.lots.reduce(function(s2, l) { return s2 + (Number(l.qty) || 0); }, 0);
        }, 0);
        const qtyDiff = manualQty !== inspQty;

        UIUtils.showModal('이 LOT은 수입검사 입고 대기 항목입니다',
            `<div style="padding:4px 0;">
                <div style="padding:12px 14px;border-radius:8px;border:1px solid rgba(220,38,38,.3);
                            background:rgba(220,38,38,.06);font-size:0.85rem;line-height:1.6;">
                    지금 입력하신 LOT은 이미 <strong>수입검사를 통과해 입고 대기 중</strong>입니다.
                    수입검사와 연결하지 않고 수동 입고로 저장하면 대기 목록에 그대로 남아,
                    나중에 누군가 <strong>전체입고</strong>를 누를 때 <strong style="color:var(--accent-red);">같은 실물이 두 번 재고로 잡힙니다.</strong>
                </div>
                ${rows}
                ${qtyDiff ? `
                <div style="margin-top:10px;padding:9px 12px;border-radius:8px;border:1px solid rgba(180,83,9,.35);
                            background:rgba(180,83,9,.07);font-size:0.81rem;line-height:1.5;">
                    <strong style="color:#b45309;">입력 수량 ${UIUtils.formatNumber(manualQty)} EA는 사용하지 않습니다.</strong>
                    수입검사 입고는 합격수량 <strong>${UIUtils.formatNumber(inspQty)} EA</strong>로만 등록됩니다.
                </div>` : ''}
                <div style="margin-top:12px;font-size:0.82rem;color:var(--text-secondary);">
                    ${single
                        ? '정상 절차는 <strong>수입검사에 연결해 입고</strong>입니다. 검사 이력·성적서와 재고가 이어집니다.'
                        : '여러 검사건이 걸려 있어 자동 연결할 수 없습니다. <strong>입고 대기 목록</strong>에서 검사건별로 처리하세요.'}
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="InjectionWarehouseModule._cancelManualInboundConflict()">취소</button>
             ${single
                ? `<button class="btn btn-primary" onclick="InjectionWarehouseModule._commitManualInbound(true)">수입검사에 연결해 입고</button>`
                : ''}
             <button class="btn btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                onclick="InjectionWarehouseModule._commitManualInbound(false)">연결 없이 수동 입고</button>`,
            '580px'
        );
    }

    function _cancelManualInboundConflict() {
        _pendingManualInboundCtx = null;
        UIUtils.closeModal();
    }

    /** 충돌 모달의 선택 확정 — linked=true면 검사건에 연결해 저장 */
    async function _commitManualInbound(linked) {
        const ctx = _pendingManualInboundCtx;
        if (!ctx) { UIUtils.toast('요청이 만료되었습니다. 다시 시도하세요.', 'error'); return; }
        _pendingManualInboundCtx = null;
        const data = ctx.data;
        // 모달은 스택 구조 — 충돌창을 먼저 닫아 아래의 입고 폼으로 돌아간 뒤,
        // _finalizeInventorySave 의 closeModal 이 그 폼까지 닫게 한다.
        UIUtils.closeModal();

        if (linked && ctx.matches.length === 1) {
            const insp = ctx.matches[0].insp;
            const pend = ctx.matches[0].lots || [];
            const forcedLots = pend.map(function(l) {
                return { lotNo: String(l.lotNo || '').trim(), qty: _lotNum(l.qty) };
            }).filter(function(l) { return l.lotNo && l.qty > 0; });
            if (!forcedLots.length) {
                UIUtils.toast('검사 합격수량을 찾을 수 없습니다.', 'error');
                return;
            }
            data.lots = forcedLots;
            data.lotNo = forcedLots[0].lotNo;
            data.quantity = forcedLots.reduce(function(s, l) { return s + l.qty; }, 0);
            data.inspId = insp.id;
            data.inspDate = insp.date || data.inspDate;
            data.source = data.source || '수입검사 연동 입고 (수동 등록)';
            data.inspLinkedManually = true;
        } else {
            // 연결 없이 저장한 건은 사후 추적이 되도록 표식을 남긴다
            data.pendingInspBypass = true;
            data.bypassedInspIds = ctx.matches.map(function(m) { return String(m.insp.id); });
        }

        await _finalizeInventorySave(data, { linkedToInspection: !!linked });
    }

    /** 관리자가 대기 목록에서 숨김 처리한 LOT 판정 집합 */
    function _buildDismissedPendingSet() {
        return new Set(_dismissedPending.map(function(d) {
            return _dismissedPendingKey(d.inspId, d.lotNo);
        }));
    }

    // 검사 1건의 미입고 LOT 목록(성적서 접수 여부 무관, qty>0, 아직 창고 미반영) 반환.
    // 숨김(dismissed) 제외는 반드시 여기서 한다 — 화면(renderInspStandby)에서만 걸러내면
    // 목록에는 안 보이는 항목이 '전체/일괄 입고'로는 그대로 입고돼 버린다(숨긴 LOT이 재고로 잡히는 사고).
    function _pendingLotsForInspection(insp, inStockSet, dismissedSet) {
        // 수량 보정 시점 이전 검사건은 입고 대상에서 제외 (이미 재고 정합 처리됨)
        if (_isBeforePendingCutover(insp.date)) return [];
        const dismissed = dismissedSet || _buildDismissedPendingSet();
        const sourceLots = (insp.lots && insp.lots.length > 0)
            ? insp.lots
            : (insp.lotNo ? [{ lotNo: insp.lotNo, qty: insp.passQty }] : []);
        return sourceLots.filter(l => {
            const qty = _lotNum(l.qty);
            if (qty <= 0) return false;
            if (l.inboundSettled) return false;
            if (dismissed.has(_dismissedPendingKey(insp.id, l.lotNo))) return false;
            return !_lotInStock(inStockSet, insp.partName, l.lotNo, qty, insp.id, insp.date);
        });
    }

    /** 검사건에서 숨김 처리된 LOT만 (숨김 때문에 입고 대상에서 빠졌음을 안내하기 위함) */
    function _dismissedLotsForInspection(insp, inStockSet) {
        if (_isBeforePendingCutover(insp.date)) return [];
        const dismissed = _buildDismissedPendingSet();
        const sourceLots = (insp.lots && insp.lots.length > 0)
            ? insp.lots
            : (insp.lotNo ? [{ lotNo: insp.lotNo, qty: insp.passQty }] : []);
        return sourceLots.filter(l => {
            const qty = _lotNum(l.qty);
            if (qty <= 0) return false;
            if (!dismissed.has(_dismissedPendingKey(insp.id, l.lotNo))) return false;
            return !_lotInStock(inStockSet, insp.partName, l.lotNo, qty, insp.id, insp.date);
        });
    }

    /**
     * 창고 입고일자 결정 — 기본은 검사일(= 실물이 들어와 검사받은 시점).
     * 처리일(버튼 누른 날)로 찍으면 실물 입고와 장부 입고가 벌어져, 그 사이 출고가
     * "입고 없이 나간 출고"가 되면서 미차감(과다출고)이 생긴다. 검사일이 비어 있을 때만 오늘로 폴백.
     */
    function _resolveInboundDate(preferred, insp) {
        const cand = String(preferred || '').trim() || String((insp && insp.date) || '').trim();
        const stamp = cand ? InvCalc.stampFor(cand) : '';
        return stamp || InvCalc.stampFor(UIUtils.today());
    }

    // 검사 1건의 미입고 LOT 전체를 사출 창고(INJECTION_INVENTORY) 입고 레코드 1건으로 반영
    async function _commitInspectionInbound(insp, pendingLots, allMats, dateOverride) {
        const totalQty = pendingLots.reduce((s, l) => s + (Number(l.qty) || 0), 0);
        // 차종+품명만으로 매칭하면 컬러가 다른 자재(마스터)와 잘못 연결되어 재고 집계 시
        // 서로 다른 컬러의 수량이 섞이는 오류가 생긴다. 컬러까지 일치하는 자재를 우선 사용하고,
        // 차종+품명 조합에 자재가 하나뿐일 때만(컬러 구분 없음) 컬러 무시 매칭으로 넘어간다.
        const _sameCarPart = (allMats || []).filter(m => m.injPartName === insp.partName && m.carModel === insp.carModel);
        const _matMatch = _sameCarPart.find(m => _splitMasterColors(m).some(mc => _colorsMatch(mc, insp.color || '')))
            || (_sameCarPart.length === 1 ? _sameCarPart[0] : null);
        let _resolvedColor = _resolveMasterColor(insp.carModel, insp.partName, insp.color, allMats);
        // 검사에 컬러가 없으면 빈 컬러 재고가 생기므로, 마스터 컬러가 하나뿐일 때만 그 컬러로 채우고
        // 여러 개면 입고하지 않고 검사 일지의 컬러부터 정하게 한다.
        if (_isInvalidColor(_resolvedColor) && _isInvalidColor(insp.color)) {
            const inferred = _inferColorFromMaster(insp.carModel, insp.partName, allMats);
            if (!inferred) {
                throw new Error(`${insp.carModel || '-'} / ${insp.partName || '-'} : 수입검사에 컬러가 없고 마스터 컬러가 여러 개(또는 없음)라 입고할 수 없습니다. 수입검사 일지에서 컬러를 먼저 입력하세요.`);
            }
            _resolvedColor = inferred;
        }

        // 같은 검사건 입고가 이미 있으면 LOT을 그 기록에 이어 붙인다.
        // (성적서 LOT 개별입고 후 전체입고 하면 이력이 두 줄로 갈라지던 것 방지)
        const existing = (Storage.getAll(STORE) || []).find(function (d) {
            return d && d.type === '입고'
                && String(d.inspId || '') === String(insp.id || '')
                && !_isSiteReturnInbound(d)
                && !_isStockErrorResetRecord(d)
                && !_isStockBaselineRecord(d);
        });
        if (existing && pendingLots.length) {
            const merged = _mergeInboundRecords([existing, {
                lots: pendingLots.map(function (l) { return { lotNo: l.lotNo, qty: Number(l.qty) || 0 }; }),
                quantity: totalQty,
                lotNo: pendingLots[0].lotNo || '',
                date: existing.date
            }]);
            await Storage.update(STORE, existing.id, {
                lots: merged.lots,
                lotNo: merged.lotNo,
                quantity: merged.quantity
            });
            return totalQty;
        }

        await _addInventoryRecord({
            date: _resolveInboundDate(dateOverride, insp),
            type: '입고',
            carModel: insp.carModel || '',
            partName: insp.partName || '',
            color: _resolvedColor || insp.color || '',
            supplier: insp.supplierName || '',
            lots: pendingLots.map(l => ({ lotNo: l.lotNo, qty: Number(l.qty) || 0 })),
            lotNo: pendingLots[0].lotNo || '',
            quantity: totalQty,
            unit: 'EA',
            source: '수입검사 합격수량 전체입고',
            injMaterialId: _matMatch ? _matMatch.id : undefined,
            inspId: insp.id || undefined,
            inspDate: insp.date || undefined,
            // 입고 처리한 담당(로그인 사용자)을 남긴다. 없으면 입출고 이력 '담당'이 '-'로 비어
            // 누가 승인·입고했는지 추적할 수 없다.
            ..._actorFieldsForRecord('입고'),
            receivedAt: new Date().toISOString()
        });
        return totalQty;
    }

    // 검사 1건에 남아있는 미입고 LOT을 전부 한 번에 창고 입고 처리 (성적서 접수 여부 무관, 합격수량 전체 반영)
    async function addAllFromInspection(inspId) {
        if (!_requireInboundActor('전체 입고')) return;
        const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId);
        if (!insp) { UIUtils.toast('검사 정보를 찾을 수 없습니다.', 'error'); return; }

        await _ensurePendingCutoverLoaded();
        await _ensureDismissedPendingLoaded();
        const inStockSet = _buildInStockLotSet();
        const allPendingLots = _pendingLotsForInspection(insp, inStockSet);
        if (allPendingLots.length === 0) {
            // 숨김 처리 때문에 대상이 없는 경우와 "이미 입고 완료"를 구분해서 알린다
            const hidden = _dismissedLotsForInspection(insp, inStockSet);
            UIUtils.toast(hidden.length
                ? `숨김 처리된 LOT ${hidden.length}건뿐입니다. 입고하려면 '숨김 항목'에서 먼저 복원하세요.`
                : '이미 모두 입고 처리되었습니다.', 'info');
            renderInspStandby();
            return;
        }

        const { clean: pendingLots, conflicts } = _splitConflictingPendingLots(insp, allPendingLots);
        if (pendingLots.length === 0) {
            UIUtils.toast(
                `이 검사건의 LOT ${conflicts.length}건은 이미 창고에 연결 안 된 입고 기록이 있어 전체입고에서 제외했습니다. ` +
                `개별 「입고」 버튼에서 연결 여부를 확인하세요.`, 'warning');
            renderInspStandby();
            return;
        }

        const totalQty = pendingLots.reduce((s, l) => s + (Number(l.qty) || 0), 0);
        const inspDay = String(insp.date || '').slice(0, 10);
        const inspTime = (String(insp.date || '').slice(10).match(/\d{2}:\d{2}/) || [''])[0];
        const waitDays = _daysSince(insp.date);

        UIUtils.showModal('수입검사 합격수량 전체 입고',
            `<div style="padding:4px 0;">
                <div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;font-size:0.86rem;line-height:1.6;">
                    <div><strong>${_escapeHtml(String(insp.carModel || ''))} ${_escapeHtml(String(insp.partName || ''))}</strong>
                        (${_escapeHtml(String(insp.color || '-'))})</div>
                    <div style="color:var(--text-muted);">미입고 LOT ${pendingLots.length}건 · 합계
                        <strong style="color:var(--accent-blue);">${UIUtils.formatNumber(totalQty)} EA</strong></div>
                </div>
                ${conflicts.length ? `
                <div style="margin-top:10px;padding:10px 12px;border-radius:8px;border:1px solid rgba(220,38,38,.3);
                            background:rgba(220,38,38,.06);font-size:0.82rem;line-height:1.55;">
                    <strong style="color:var(--accent-red);">LOT ${conflicts.length}건 제외됨</strong> —
                    연결 안 된 기존 입고 기록과 LOT이 같아 중복 위험이 있습니다. 개별 「입고」 버튼에서 처리하세요.
                </div>` : ''}
                ${waitDays != null && waitDays >= 3 ? `
                <div style="margin-top:10px;padding:10px 12px;border-radius:8px;border:1px solid rgba(180,83,9,.35);
                            background:rgba(180,83,9,.07);font-size:0.82rem;line-height:1.55;">
                    <strong style="color:#b45309;">검사 후 ${waitDays}일 경과</strong> — 처리일로 입고하면 그 사이 출고가
                    "입고 없이 나간 출고"가 되어 <strong>미차감(과다출고)</strong>이 생깁니다. 검사일 기준을 권장합니다.
                </div>` : ''}
                <div class="form-group" style="margin-top:14px;">
                    <label class="form-label">창고 입고일자
                        <span style="font-weight:400;font-size:0.76rem;color:var(--text-muted);">(기본: 검사일 — 실물이 들어온 시점)</span>
                    </label>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <input type="date" class="form-input" id="inspInboundDate" style="max-width:180px;" value="${_escapeHtml(inspDay)}">
                        <input type="time" class="form-input" id="inspInboundTime" style="max-width:130px;" value="${_escapeHtml(inspTime)}">
                        <button type="button" class="btn btn-sm btn-outline"
                            onclick="document.getElementById('inspInboundDate').value='${UIUtils.today()}';document.getElementById('inspInboundTime').value='';">
                            오늘로
                        </button>
                    </div>
                    <div style="margin-top:6px;font-size:0.76rem;color:var(--text-muted);">
                        실제 창고 입고일이 검사일과 다르면 여기서 바꿔 저장하세요.
                    </div>
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="InjectionWarehouseModule._confirmAddAllFromInspection('${inspId}')">입고 처리</button>`,
            '560px'
        );
    }

    // 위 모달의 확정 처리 — 입력된 입고일자로 반영
    async function _confirmAddAllFromInspection(inspId) {
        if (!_requireInboundActor('전체 입고')) return;
        const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId);
        if (!insp) { UIUtils.toast('검사 정보를 찾을 수 없습니다.', 'error'); return; }

        await _ensureDismissedPendingLoaded();
        const dayEl = document.getElementById('inspInboundDate');
        const timeEl = document.getElementById('inspInboundTime');
        const day = dayEl ? String(dayEl.value || '').trim() : '';
        if (!day) { UIUtils.toast('창고 입고일자를 입력하세요.', 'warning'); dayEl && dayEl.focus(); return; }
        const time = timeEl ? String(timeEl.value || '').trim() : '';
        const dateOverride = (day + ' ' + time).trim();

        const allPendingLots = _pendingLotsForInspection(insp, _buildInStockLotSet());
        if (allPendingLots.length === 0) {
            UIUtils.toast('이미 모두 입고 처리되었습니다.', 'info');
            UIUtils.closeModal();
            renderInspStandby();
            return;
        }
        const { clean: pendingLots, conflicts } = _splitConflictingPendingLots(insp, allPendingLots);
        if (pendingLots.length === 0) {
            UIUtils.closeModal();
            UIUtils.toast(
                `LOT ${conflicts.length}건 모두 연결 안 된 기존 입고 기록과 겹쳐 처리하지 않았습니다. ` +
                `개별 「입고」 버튼에서 연결 여부를 확인하세요.`, 'warning');
            renderInspStandby();
            return;
        }
        const totalQty = pendingLots.reduce((s, l) => s + (Number(l.qty) || 0), 0);

        const allMats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        try {
            await _commitInspectionInbound(insp, pendingLots, allMats, dateOverride);
        } catch (e) {
            UIUtils.toast(e && e.message ? e.message : '입고 처리에 실패했습니다.', 'error');
            return;
        }
        UIUtils.closeModal();
        UIUtils.toast(`${pendingLots.length}건 · ${UIUtils.formatNumber(totalQty)} EA 입고 처리 완료되었습니다.` +
            (conflicts.length ? ` (LOT ${conflicts.length}건은 중복 위험으로 제외)` : ''), 'success');
        renderInspStandby();
        if (typeof loadData === 'function') { try { loadData(); } catch (e) {} }
    }

    // 현재 대기 중인 모든 검사건의 미입고 LOT을 일괄 창고 입고 처리 (성적서 접수 여부 무관, 합격수량 전체 반영)
    async function addAllPendingInspections() {
        if (!_requireInboundActor('일괄 입고')) return;
        await _ensurePendingCutoverLoaded();
        await _ensureDismissedPendingLoaded();
        const inspections = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];
        const inStockSet = _buildInStockLotSet();
        const dismissedSet = _buildDismissedPendingSet();

        const rawGroups = inspections
            .map(insp => ({ insp, pendingLots: _pendingLotsForInspection(insp, inStockSet, dismissedSet) }))
            .filter(g => g.pendingLots.length > 0);

        if (rawGroups.length === 0) {
            UIUtils.toast('입고 대기 중인 항목이 없습니다.', 'info');
            renderInspStandby();
            return;
        }

        let conflictLotCount = 0;
        const groups = rawGroups
            .map(g => {
                const { clean, conflicts } = _splitConflictingPendingLots(g.insp, g.pendingLots);
                conflictLotCount += conflicts.length;
                return { insp: g.insp, pendingLots: clean };
            })
            .filter(g => g.pendingLots.length > 0);

        if (groups.length === 0) {
            UIUtils.toast(
                `대기 중인 LOT ${conflictLotCount}건 모두 연결 안 된 기존 입고 기록과 겹쳐 일괄 입고에서 제외했습니다. ` +
                `개별 「입고」 버튼에서 연결 여부를 확인하세요.`, 'warning');
            renderInspStandby();
            return;
        }

        const totalLots = groups.reduce((s, g) => s + g.pendingLots.length, 0);
        const totalQty = groups.reduce((s, g) => s + g.pendingLots.reduce((s2, l) => s2 + (Number(l.qty) || 0), 0), 0);

        const staleCount = groups.filter(g => (_daysSince(g.insp.date) || 0) >= 3).length;

        UIUtils.showModal('입고 대기 전체 일괄 입고',
            `<div style="padding:4px 0;">
                <div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;font-size:0.86rem;line-height:1.6;">
                    검사 <strong>${groups.length}건</strong> · 미입고 LOT <strong>${totalLots}건</strong> · 합계
                    <strong style="color:var(--accent-blue);">${UIUtils.formatNumber(totalQty)} EA</strong>
                    <div style="color:var(--text-muted);">성적서 접수 여부와 무관하게 합격수량 전체를 반영합니다.</div>
                </div>
                ${conflictLotCount ? `
                <div style="margin-top:10px;padding:10px 12px;border-radius:8px;border:1px solid rgba(220,38,38,.3);
                            background:rgba(220,38,38,.06);font-size:0.82rem;line-height:1.55;">
                    <strong style="color:var(--accent-red);">LOT ${conflictLotCount}건 제외됨</strong> —
                    연결 안 된 기존 입고 기록과 LOT이 같아 중복 위험이 있습니다. 개별 「입고」 버튼에서 처리하세요.
                </div>` : ''}
                ${staleCount ? `
                <div style="margin-top:10px;padding:10px 12px;border-radius:8px;border:1px solid rgba(180,83,9,.35);
                            background:rgba(180,83,9,.07);font-size:0.82rem;line-height:1.55;">
                    <strong style="color:#b45309;">검사 후 3일 이상 지난 건 ${staleCount}건</strong> — 오늘 날짜로 몰아 넣으면
                    그 사이 출고가 <strong>미차감(과다출고)</strong>으로 잡힙니다.
                </div>` : ''}
                <div class="form-group" style="margin-top:14px;">
                    <label class="form-label">창고 입고일자 기준</label>
                    <label style="display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid var(--border-color);
                                  border-radius:8px;cursor:pointer;font-size:0.85rem;">
                        <input type="radio" name="bulkInboundDateMode" value="insp" checked style="margin-top:3px;">
                        <span><strong>각 검사일 기준</strong> (권장)
                            <div style="color:var(--text-muted);font-size:0.78rem;">검사건마다 자기 검사일로 입고 — 실물 흐름과 일치</div></span>
                    </label>
                    <label style="display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid var(--border-color);
                                  border-radius:8px;cursor:pointer;font-size:0.85rem;margin-top:6px;">
                        <input type="radio" name="bulkInboundDateMode" value="fixed" style="margin-top:3px;">
                        <span><strong>지정일로 일괄</strong>
                            <div style="margin-top:4px;">
                                <input type="date" class="form-input" id="bulkInboundDate" style="max-width:180px;" value="${UIUtils.today()}">
                            </div></span>
                    </label>
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-danger" onclick="InjectionWarehouseModule._confirmAddAllPendingInspections()">일괄 입고 처리</button>`,
            '560px'
        );
    }

    // 위 모달의 확정 처리 — 선택한 입고일자 기준으로 일괄 반영
    async function _confirmAddAllPendingInspections() {
        if (!_requireInboundActor('일괄 입고')) return;
        const modeEl = document.querySelector('input[name="bulkInboundDateMode"]:checked');
        const mode = modeEl ? String(modeEl.value || 'insp') : 'insp';
        const fixedEl = document.getElementById('bulkInboundDate');
        const fixedDay = fixedEl ? String(fixedEl.value || '').trim() : '';
        if (mode === 'fixed' && !fixedDay) {
            UIUtils.toast('입고일자를 입력하세요.', 'warning');
            fixedEl && fixedEl.focus();
            return;
        }

        await _ensureDismissedPendingLoaded();
        const inspections = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];
        const inStockSet = _buildInStockLotSet();
        const dismissedSet = _buildDismissedPendingSet();
        const rawGroups = inspections
            .map(insp => ({ insp, pendingLots: _pendingLotsForInspection(insp, inStockSet, dismissedSet) }))
            .filter(g => g.pendingLots.length > 0);
        if (rawGroups.length === 0) {
            UIUtils.toast('입고 대기 중인 항목이 없습니다.', 'info');
            UIUtils.closeModal();
            renderInspStandby();
            return;
        }
        let conflictLotCount = 0;
        const groups = rawGroups
            .map(g => {
                const { clean, conflicts } = _splitConflictingPendingLots(g.insp, g.pendingLots);
                conflictLotCount += conflicts.length;
                return { insp: g.insp, pendingLots: clean };
            })
            .filter(g => g.pendingLots.length > 0);
        if (groups.length === 0) {
            UIUtils.closeModal();
            UIUtils.toast(
                `대기 중인 LOT ${conflictLotCount}건 모두 연결 안 된 기존 입고 기록과 겹쳐 처리하지 않았습니다. ` +
                `개별 「입고」 버튼에서 연결 여부를 확인하세요.`, 'warning');
            renderInspStandby();
            return;
        }
        const totalQty = groups.reduce((s, g) => s + g.pendingLots.reduce((s2, l) => s2 + (Number(l.qty) || 0), 0), 0);

        const allMats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        let failed = 0;
        const failedMsgs = [];
        for (const g of groups) {
            try { await _commitInspectionInbound(g.insp, g.pendingLots, allMats, mode === 'fixed' ? fixedDay : ''); }
            catch (e) { failed++; failedMsgs.push(e && e.message ? e.message : String(e)); console.warn('[addAllPendingInspections] 실패:', g.insp.id, e); }
        }
        UIUtils.closeModal();
        UIUtils.toast(failed
            ? `${groups.length - failed}건 처리 완료 · ${failed}건 실패: ${failedMsgs[0]}${failedMsgs.length > 1 ? ` 외 ${failedMsgs.length - 1}건` : ''}`
            : `${groups.length}건 · ${UIUtils.formatNumber(totalQty)} EA 일괄 입고 처리 완료되었습니다.` +
              (conflictLotCount ? ` (LOT ${conflictLotCount}건은 중복 위험으로 제외)` : ''),
            failed ? 'warning' : 'success');
        renderInspStandby();
        if (typeof loadData === 'function') { try { loadData(); } catch (e) {} }
    }

    // DEV 테스트 시드 검사 기록 판별 ([DEV] 표기 또는 LOT 260101 + 테스트 검사자)
    function _isTestInspection(insp) {
        const note = String(insp.note || '');
        if (note.indexOf('[DEV]') > -1) return true;
        const lotMatch = insp.lotNo === '260101' ||
            (Array.isArray(insp.lots) && insp.lots.some(function (l) { return l.lotNo === '260101'; }));
        return lotMatch && String(insp.inspector || '') === '테스트';
    }

    function _testInspections() {
        return (Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || []).filter(_isTestInspection);
    }

    // 테스트 시드 검사 데이터 일괄 삭제 (실제 검사 기록은 보존)
    function clearTestInspections() {
        const targets = _testInspections();
        if (!targets.length) {
            UIUtils.toast('삭제할 테스트 데이터가 없습니다.', 'info');
            return;
        }
        UIUtils.confirm(
            `[DEV] 테스트 시드 수입검사 ${targets.length}건을 삭제하시겠습니까?\n` +
            `(LOT 260101 등 테스트 데이터만 삭제되며, 실제 검사 기록은 보존됩니다.)`,
            async function () {
                let removed = 0;
                for (const insp of targets) {
                    try { await Storage.remove(DB.STORES.INJECTION_INSPECTIONS, insp.id); removed++; }
                    catch (e) { console.warn('[clearTestInspections] remove failed:', insp.id, e); }
                }
                UIUtils.toast(`테스트 데이터 ${removed}건을 삭제했습니다.`, 'success');
                renderInspStandby();
            }
        );
    }

    // 검사 기록으로부터 입고 모달 자동 채움
    function openAddFromInspection(inspId, lotNo) {
        const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, inspId);
        if (!insp) { UIUtils.toast('검사 정보를 찾을 수 없습니다.', 'error'); return; }

        var targetLot = null;
        if (lotNo && insp.lots && insp.lots.length > 0) {
            targetLot = insp.lots.find(function(l) { return l.lotNo === lotNo; });
        }
        var fillLotNo = targetLot ? targetLot.lotNo : (lotNo || insp.lotNo || '');
        var fillQty   = targetLot ? _lotNum(targetLot.qty) : _lotNum(insp.passQty);

        const conflict = _findUnlinkedDirectInbound(insp.carModel, insp.partName, fillLotNo);
        if (conflict) {
            _showInspInboundConflictModal(insp, fillLotNo, fillQty, conflict);
            return;
        }
        _openAddFromInspectionForm(insp, fillLotNo, fillQty);
    }

    // 검사 LOT-창고 직접입고 충돌 확인 대기 컨텍스트
    let _pendingInspInboundLinkCtx = null;

    /** 이 수입검사 LOT과 같은 품명·LOT의, 검사와 연결되지 않은 입고 기록이 이미 창고에
     *  있을 때 뜨는 확인창. 실물이 같다면 "연결"만 하고, 다른 실물(재입고 등)이면
     *  "별도로 입고"를 선택하게 한다 — _showManualInboundConflictModal의 반대 방향판. */
    function _showInspInboundConflictModal(insp, lotNo, qty, conflict) {
        _pendingInspInboundLinkCtx = { insp: insp, lotNo: lotNo, qty: qty, conflict: conflict };
        const rec = conflict.record;
        const who = _formatActorLabel(rec.receivedBy || '') || '미기록';
        UIUtils.showModal('이 LOT은 이미 창고에 입고된 것으로 보입니다',
            `<div style="padding:4px 0;">
                <div style="padding:12px 14px;border-radius:8px;border:1px solid rgba(220,38,38,.3);
                            background:rgba(220,38,38,.06);font-size:0.85rem;line-height:1.6;">
                    이 수입검사 LOT과 같은 품명·LOT번호의 <strong>수입검사와 연결되지 않은 입고 기록</strong>이
                    이미 창고에 있습니다. 그대로 입고 처리하면 <strong style="color:var(--accent-red);">같은 실물이 두 번 재고로 잡힐 수 있습니다.</strong>
                </div>
                <div style="margin-top:10px;padding:8px 10px;border:1px solid var(--border-color);border-radius:6px;">
                    <div style="font-size:0.82rem;">기존 입고 — ${_escapeHtml(String(rec.date || '-').slice(0, 16))}
                        <span style="color:var(--text-muted);">(${_escapeHtml(rec.source || rec.note || '직접 입고')} · ${_escapeHtml(who)})</span></div>
                    <div style="margin-top:4px;font-family:monospace;font-size:0.85rem;font-weight:700;">
                        ${_escapeHtml(conflict.lotNo)} · ${UIUtils.formatNumber(conflict.qty)} EA</div>
                </div>
                <div style="margin-top:12px;font-size:0.82rem;color:var(--text-secondary);">
                    실물이 같다면 <strong>기존 입고에 이 검사만 연결</strong>하세요(재고 추가 없음).
                    서로 다른 실물(재입고 등)이라면 <strong>별도로 입고</strong>를 선택하세요.
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="InjectionWarehouseModule._cancelInspInboundConflict()">취소</button>
             <button class="btn btn-primary" onclick="InjectionWarehouseModule._commitInspInboundLink()">기존 입고에 연결</button>
             <button class="btn btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                onclick="InjectionWarehouseModule._commitInspInboundSeparate()">그래도 별도로 입고</button>`,
            '580px'
        );
    }

    function _cancelInspInboundConflict() {
        _pendingInspInboundLinkCtx = null;
        UIUtils.closeModal();
    }

    /** 확인창의 "기존 입고에 연결" — 새 입고 기록을 만들지 않고, 기존 직접입고 기록에
     *  inspId/inspDate만 붙인다. 이후 _lotInStock()의 inspid 키가 매칭돼 대기 목록에서도 빠진다. */
    async function _commitInspInboundLink() {
        const ctx = _pendingInspInboundLinkCtx;
        if (!ctx) return;
        _pendingInspInboundLinkCtx = null;
        UIUtils.closeModal();
        try {
            await Storage.update(DB.STORES.INJECTION_INVENTORY, ctx.conflict.record.id, {
                inspId: ctx.insp.id,
                inspDate: ctx.insp.date || ''
            });
            UIUtils.toast('기존 입고 기록에 수입검사를 연결했습니다. 재고는 추가되지 않았습니다.', 'success');
            renderInspStandby();
            if (typeof loadData === 'function') { try { loadData(); } catch (e) {} }
        } catch (e) {
            console.error('[InjectionWarehouseModule] 검사-입고 연결 실패:', e);
            UIUtils.toast('연결 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    /** 확인창의 "그래도 별도로 입고" — 기존 입고 모달 흐름을 그대로 진행 */
    function _commitInspInboundSeparate() {
        const ctx = _pendingInspInboundLinkCtx;
        if (!ctx) return;
        _pendingInspInboundLinkCtx = null;
        UIUtils.closeModal();
        _openAddFromInspectionForm(ctx.insp, ctx.lotNo, ctx.qty);
    }

    function _openAddFromInspectionForm(insp, fillLotNo, fillQty) {
        _pendingInspDate = insp.date || '';
        // 수입검사 합격수량을 창고로 넘기는 연결 입고는 외주품도 정상 경로다.
        openAddModal('입고', { allowExternalInbound: true });
        _lockedInspInbound = { inspId: insp.id, lotNo: fillLotNo, qty: fillQty };
        setTimeout(() => {
            const carSel  = document.getElementById('addInvCarModel');
            const partSel = document.getElementById('addInvPart');
            const colorSel = document.getElementById('addInvColor');

            // 날짜/시간을 검사일 기준으로 세팅
            const dateParts = (_pendingInspDate || '').split(' ');
            const dateEl = document.getElementById('addInvDate');
            const timeEl = document.getElementById('addInvTime');
            if (dateEl && dateParts[0]) dateEl.value = dateParts[0];
            if (timeEl && dateParts[1]) timeEl.value = dateParts[1];

            if (carSel) {
                carSel.value = insp.carModel || '';
                InjectionWarehouseModule.onModalCarModelChange();
            }
            setTimeout(() => {
                if (partSel) {
                    partSel.value = insp.partName || '';
                    InjectionWarehouseModule.onModalPartChange();
                }
                setTimeout(() => {
                    if (colorSel && insp.color) colorSel.value = insp.color;
                    const container = document.getElementById('invLotRows');
                    if (!container) return;
                    container.innerHTML = '';
                    var row = document.createElement('div');
                    row.className = 'inv-lot-row';
                    row.style.cssText = 'display:grid; grid-template-columns:200px 1fr 34px; gap:8px; align-items:center; margin-bottom:8px; padding:8px 10px; border:1px solid rgba(37,99,235,0.18); border-radius:10px; background:#fff; box-shadow:0 1px 3px rgba(37,99,235,0.06);';
                    row.innerHTML = '<input type="text" class="form-input inv-lot-no" value="' + _escapeHtml(fillLotNo) + '" maxlength="6" readonly tabindex="-1" style="font-family:monospace; letter-spacing:1px; font-weight:800; font-size:1rem; background:var(--bg-secondary); cursor:not-allowed;">'
                        + '<input type="number" class="form-input inv-lot-qty" value="' + fillQty + '" readonly tabindex="-1" style="text-align:right; font-weight:800; font-size:1rem; color:var(--accent-blue); background:var(--bg-secondary); cursor:not-allowed;">'
                        + '<span></span>';
                    container.appendChild(row);
                    InjectionWarehouseModule.calcInvLotTotal();
                    _applyInspQtyLockToAddForm();
                }, 80);
            }, 80);
        }, 80);
    }

    function _applyInspQtyLockToAddForm() {
        if (!_lockedInspInbound) return;
        var wrap = document.getElementById('invLotRows');
        if (!wrap) return;
        wrap.querySelectorAll('.inv-lot-qty, .inv-lot-no').forEach(function(el) {
            el.readOnly = true;
            el.tabIndex = -1;
            el.style.background = 'var(--bg-secondary)';
            el.style.cursor = 'not-allowed';
        });
        wrap.querySelectorAll('.inv-lot-row button').forEach(function(b) { b.style.display = 'none'; });
        var addBtn = wrap.parentElement && wrap.parentElement.querySelector('button[onclick*="addInvLotRow"]');
        if (addBtn) addBtn.style.display = 'none';
        if (!document.getElementById('inspQtyLockNote')) {
            var note = document.createElement('div');
            note.id = 'inspQtyLockNote';
            note.style.cssText = 'margin:0 0 8px;padding:8px 12px;border-radius:8px;border:1px solid rgba(37,99,235,.3);background:rgba(37,99,235,.06);font-size:0.82rem;line-height:1.5;color:var(--text-secondary);';
            note.innerHTML = '<strong style="color:var(--accent-blue);">수입검사 합격수량</strong> — 수량은 변경할 수 없습니다.';
            wrap.parentElement.insertBefore(note, wrap);
        }
    }

    function openAddModal(type = '입고', options) {
        options = options || {};
        if (type !== '입고') _pendingInspDate = '';
        _lockedInspInbound = null;
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);
        const allowExternalInbound = type === '입고' && options.allowExternalInbound === true;

        // 출고 시: 재고 > 0 인 차종만 표시
        let uniqueCarModels;
        if (type === '출고') {
            const stockMap = _calcStockMap();
            const carsWithStock = new Set(
                Object.values(stockMap)
                    .filter(v => v.stock > 0)
                    .map(v => v.carModel)
            );
            uniqueCarModels = UIUtils.sortCarModels(
                materials.map(m => m.carModel).filter(c => carsWithStock.has(c)),
                materials
            );
        } else {
            const inboundMaterials = allowExternalInbound
                ? materials
                : materials.filter(m => _isInternalSupplier(m.supplier));
            uniqueCarModels = UIUtils.sortCarModels(inboundMaterials.map(m => m.carModel), inboundMaterials);
        }

        const colorClass = type === '출고' ? 'var(--accent-red)' : 'var(--accent-blue)';
        const titleIcon = type === '출고' ? 'do_not_disturb_on' : 'add_circle';

        UIUtils.showModal(`<span class="material-symbols-outlined" style="vertical-align:middle;color:${colorClass};">${titleIcon}</span> 사출 ${type} 등록`, `<div class="inj-inv-compact">
            ${type === '입고' ? `
            <div id="addInvInspWarn" data-warn-state="idle" style="margin-bottom:14px;padding:10px 14px;background:rgba(37,99,235,0.05);
                border:1px solid rgba(37,99,235,0.25);border-radius:8px;line-height:1.55;">
                <div style="display:flex;align-items:flex-start;gap:8px;">
                    <span class="material-symbols-outlined" id="addInvInspWarnIcon" style="color:#2563eb;font-size:20px;flex-shrink:0;margin-top:1px;">info</span>
                    <div id="addInvInspWarnBody" style="min-width:0;font-size:0.82rem;color:var(--text-secondary);line-height:1.55;">
                        <strong style="color:var(--text-primary);">사내 생산 입고는 정상 경로입니다.</strong>
                        외주 사출품은 수입검사 합격 후에만 창고 입고할 수 있습니다. 일반 입고에서는 사내 생산품만 선택할 수 있습니다.
                    </div>
                </div>
            </div>` : ''}
            <input type="hidden" id="addInvAllowExternalInbound" value="${allowExternalInbound ? '1' : '0'}">
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">${type}일시</label>
                    <div style="display:flex; gap:8px;">
                        <input type="date" class="form-input" id="addInvDate" value="${UIUtils.today()}">
                        <input type="time" class="form-input" id="addInvTime" value="${new Date().toTimeString().slice(0, 5)}">
                    </div>
                </div>
                <div class="form-group">
                    <label class="form-label">구분</label>
                    <input type="text" class="form-input" id="addInvType" value="${type}" readonly style="background:var(--bg-secondary);font-weight:700;color:${colorClass}; text-align:center;">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">차종</label>
                    <select class="form-select" id="addInvCarModel" onchange="InjectionWarehouseModule.onModalCarModelChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${uniqueCarModels.map(m => `<option value="${m}">${m}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">사출명</label>
                    <select class="form-select" id="addInvPart" onchange="InjectionWarehouseModule.onModalPartChange()">
                        <option value="">-- 차종 먼저 선택 --</option>
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">사출 컬러</label>
                    <select class="form-select" id="addInvColor" onchange="InjectionWarehouseModule.onModalColorChange()">
                        <option value="">-- 차종 먼저 선택 --</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">사출처</label>
                    <div id="addInvSupplierDisplay" style="padding:8px 12px; background:var(--bg-secondary); border:1px solid var(--border); border-radius:6px; color:var(--text-muted); font-size:0.92rem; min-height:38px; display:flex; align-items:center;">
                        <span style="color:var(--text-muted);font-size:0.85rem;">사출명 선택 시 자동 표시</span>
                    </div>
                    <input type="hidden" id="addInvSupplier">
                </div>
            </div>
            ${type === '출고' ? `
            <div class="form-row" id="outTypeRow">
                <div class="form-group" style="flex:none;">
                    <label class="form-label">출고 구분 <span style="color:var(--accent-red)">*</span></label>
                    <div style="display:flex;gap:16px;align-items:center;padding:8px 0;">
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                            <input type="radio" name="outgoingType" id="outTypeProduction" value="생산출고" checked
                                onchange="InjectionWarehouseModule.onOutTypeChange()">
                            <span style="font-weight:600;color:var(--accent-blue);">생산 출고</span>
                        </label>
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                            <input type="radio" name="outgoingType" id="outTypeReturn" value="반출"
                                onchange="InjectionWarehouseModule.onOutTypeChange()">
                            <span style="font-weight:600;color:var(--accent-orange,#f59e0b);">반출</span>
                        </label>
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                            <input type="radio" name="outgoingType" id="outTypeOutsourcing" value="외주처"
                                onchange="InjectionWarehouseModule.onOutTypeChange()">
                            <span style="font-weight:600;color:#0d9488;">외주처</span>
                        </label>
                    </div>
                </div>
                <div class="form-group" id="addInvPaintLineGroup">
                    <label class="form-label">도착 라인 <span style="color:var(--accent-red)">*</span></label>
                    <div style="display:flex;gap:28px;align-items:center;padding:8px 0;flex-wrap:wrap;">
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                            <input type="radio" name="addInvPaintLine" value="도장-A">
                            <span style="font-weight:700;color:#2563eb;">도장-A</span>
                        </label>
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                            <input type="radio" name="addInvPaintLine" value="도장-B">
                            <span style="font-weight:700;color:#ea580c;">도장-B</span>
                        </label>
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                            <input type="radio" name="addInvPaintLine" value="레이져">
                            <span style="font-weight:700;color:#7c3aed;">레이져 (도장 없이 직행)</span>
                        </label>
                    </div>
                    <div id="addInvPaintLineHint" style="font-size:0.75rem;color:var(--text-muted);">기초정보(제품 마스터) 기준으로 자동 선택됩니다.</div>
                </div>
            </div>
            <div id="returnReasonGroup" style="display:none; margin-bottom:12px;">
                <label class="form-label">반출 사유 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="returnReasonInput" placeholder="반출 사유를 입력하세요" style="width:100%; box-sizing:border-box;">
            </div>
            <div id="outsourcingGroup" style="display:none; margin-bottom:12px;">
                <label class="form-label">외주처 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="outsourcingNameInput" list="outsourcingPartnerDatalist"
                    placeholder="외주처를 선택하거나 입력하세요" style="width:100%; box-sizing:border-box;">
                <datalist id="outsourcingPartnerDatalist">
                    ${(typeof SalesOutsourcingModule !== 'undefined' ? SalesOutsourcingModule.getPartnerNames() : [])
                        .map(function(n) { return `<option value="${String(n).replace(/"/g, '&quot;')}"></option>`; }).join('')}
                </datalist>
            </div>` : ''}
            <div style="margin-bottom:16px;">

                ${type === '출고' ? `
                <div id="addInvStockArea" style="margin-bottom:10px; padding:10px 12px; background:var(--bg-secondary); border:1px solid var(--border); border-radius:8px;">
                    <div id="lotStockListContainer">
                        <label class="form-label" style="font-size:0.8rem; color:var(--text-secondary); margin-bottom:5px; display:block;">현재 보관중인 LOT (클릭 시 자동 입력)</label>
                        <div id="lotStockList" style="max-height:120px; overflow-y:auto; border:1px solid var(--border); border-radius:6px; background:white;">
                        </div>
                    </div>
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px; padding-top:8px; border-top:1px solid var(--border);">
                        <span style="font-size:0.85rem; color:var(--text-secondary); font-weight:600;">현재 가용 재고 합계</span>
                        <span id="addInvCurrentStock" style="font-size:1.1rem; font-weight:700; color:var(--accent-blue);">0 EA</span>
                    </div>
                </div>
                <div style="display:flex; gap:8px; align-items:center; margin-bottom:10px;
                            background:rgba(239,68,68,0.05); border:1px solid var(--accent-red);
                            border-radius:8px; padding:10px 12px;">
                    <span class="material-symbols-outlined" style="color:var(--accent-red); font-size:1.1rem;">auto_fix_high</span>
                    <span style="font-size:0.82rem; font-weight:600; white-space:nowrap; color:var(--text-secondary);">총 출고 수량</span>
                    <input type="number" id="fifoTotalQty" class="form-input" min="1" placeholder="수량 입력"
                        style="flex:1; max-width:120px; text-align:right;">
                    <span style="font-size:0.82rem; color:var(--text-muted);">EA</span>
                    <button type="button" class="btn btn-sm btn-danger"
                        onclick="InjectionWarehouseModule.autoFillFIFO()"
                        style="white-space:nowrap; display:flex; align-items:center; gap:4px;">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">playlist_add_check</span>
                        선입선출 로트 자동 입력
                    </button>
                </div>` : `
                <div id="addInvStockArea" style="display:none; margin-bottom:10px; padding:10px 12px; background:var(--bg-secondary); border:1px solid var(--border); border-radius:8px;">
                    <div id="lotStockListContainer">
                        <label class="form-label" style="font-size:0.8rem; color:var(--text-secondary); margin-bottom:5px; display:block;">현재 보관중인 LOT</label>
                        <div id="lotStockList" style="max-height:120px; overflow-y:auto; border:1px solid var(--border); border-radius:6px; background:white;"></div>
                    </div>
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px; padding-top:8px; border-top:1px solid var(--border);">
                        <span style="font-size:0.85rem; color:var(--text-secondary); font-weight:600;">현재 가용 재고 합계</span>
                        <span id="addInvCurrentStock" style="font-size:1.1rem; font-weight:700; color:var(--accent-blue);">0 EA</span>
                    </div>
                </div>`}

                <div style="background:var(--bg-secondary); border:1px solid var(--border); border-radius:8px; padding:10px 12px; margin-bottom:8px;">
                    <div style="display:grid; grid-template-columns:200px 1fr 34px; gap:8px; align-items:center; margin:0 0 6px; padding:0 10px; font-size:0.78rem; font-weight:700; color:var(--text-secondary);">
                        <span>사출LOT <span style="color:var(--accent-red);">*</span></span>
                        <span>수량 <span style="color:var(--accent-red);">*</span></span>
                        <span></span>
                    </div>
                    <div id="invLotRows"></div>
                    <button type="button" class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.addInvLotRow()" style="margin-top:4px; display:flex; align-items:center; gap:4px; font-size:0.8rem;">
                        <span class="material-symbols-outlined" style="font-size:0.95rem;">add</span> LOT 추가
                    </button>
                </div>
                <div style="display:flex; align-items:center; gap:10px; background:rgba(59,130,246,0.06); border:1px solid var(--accent-blue); border-radius:6px; padding:8px 14px;">
                    <span style="font-size:0.85rem; color:var(--text-secondary); font-weight:600;">총 ${type}수량</span>
                    <span id="invLotTotalQty" style="font-size:1.15rem; font-weight:700; color:var(--accent-blue);">0</span>
                    <span style="font-size:0.85rem; color:var(--text-muted);">EA</span>
                </div>
                <input type="hidden" id="addInvQty" value="0">
                <input type="hidden" id="addInvUnit" value="EA">
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="addInvSource" placeholder="기타 특이사항">
                </div>
                ${type === '입고' ? `
                <div class="form-group">
                    <label class="form-label">입고자 <span style="font-size:.78rem;color:var(--text-muted);font-weight:400;">(임의 입고)</span>${_injActorOrderBtnHtml('receiver')}</label>
                    <select class="form-select" id="addInvReceivedBy">
                        <option value="">-- 선택 --</option>
                        ${_buildProductionWorkerOptionHtml()}
                    </select>
                </div>` : `
                <div class="form-group">
                    <label class="form-label">출고자 <span style="color:var(--accent-red)">*</span>
                        <span style="font-size:.78rem;color:var(--text-muted);font-weight:400;">(물류 담당자)</span>${_injActorOrderBtnHtml('issuer')}</label>
                    <select class="form-select" id="addInvOutgoingBy">
                        <option value="">-- 출고자 선택 --</option>
                        ${_buildLogisticsWorkerOptionHtml()}
                    </select>
                </div>`}
            </div>
        </div>`, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn ${type === '출고' ? 'btn-danger' : 'btn-primary'}" onclick="InjectionWarehouseModule.saveNew()">확인</button>
        `, 'min(1180px, calc(100vw - 32px))');
        // 첫 LOT 행 초기화
        setTimeout(() => {
            if (!_lockedInspInbound) addInvLotRow();
            _prefillActorSelect(type);
        }, 100);
        // 관리자가 정한 입·출고자 순서를 불러와 드롭다운에 반영(로그인한 사용자가 기본 선택)
        _loadInjActorOrders().then(function() { _refillInjActorSelects(); });

        // 외주처 목록이 아직 로드 안 됐으면(외주처 관리 화면을 아직 안 연 경우) 비동기로 채워 넣는다.
        if (type === '출고' && typeof SalesOutsourcingModule !== 'undefined') {
            SalesOutsourcingModule.ensurePartnersLoaded().then(function() {
                const dl = document.getElementById('outsourcingPartnerDatalist');
                if (!dl) return;
                dl.innerHTML = SalesOutsourcingModule.getPartnerNames()
                    .map(function(n) { return `<option value="${String(n).replace(/"/g, '&quot;')}"></option>`; }).join('');
            });
        }
    }

    /**
     * 컬러 드롭다운 갱신 — 사출자재 마스터(INJECTION_MATERIALS)의 injColor 기준
     * @param {string} carModel  - 선택된 차종
     * @param {string} partName  - 선택된 사출명 (없으면 차종 전체 스캔)
     */
    function _updateColorOptions(carModel, partName) {
        const colorSel = document.getElementById('addInvColor');
        if (!colorSel) return;

        if (!carModel) {
            colorSel.innerHTML = '<option value="">-- 차종 먼저 선택 --</option>';
            return;
        }

        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];

        const allowExternalInbound = document.getElementById('addInvAllowExternalInbound')?.value === '1';
        const isInbound = (document.getElementById('addInvType')?.value || '') === '입고';
        const isAllowedInboundMaterial = m => !isInbound || allowExternalInbound || _isInternalSupplier(m.supplier);

        // 일반 입고에서는 사내 생산 자재만 컬러 후보로 사용한다.
        const targets = partName
            ? materials.filter(m => m.carModel === carModel && m.injPartName === partName && isAllowedInboundMaterial(m))
            : materials.filter(m => m.carModel === carModel && isAllowedInboundMaterial(m));

        // injColor 파싱: 쉼표/공백 구분자로 여러 색상이 들어올 수 있음
        const colorSet = new Set();
        targets.forEach(m => {
            if (m.injColor) {
                m.injColor.split(/[,，、\/]/).map(c => c.trim()).filter(Boolean)
                    .forEach(c => colorSet.add(c));
            }
        });

        const colors = [...colorSet].sort();

        if (colors.length === 0) {
            colorSel.innerHTML = '<option value="">-- 컬러 정보 없음 --</option>';
            return;
        }

        colorSel.innerHTML = '<option value="">-- 선택 --</option>' +
            colors.map(c => `<option value="${c}">${c}</option>`).join('');

        // 컬러가 1개뿐이면 자동 선택
        if (colors.length === 1) colorSel.value = colors[0];
    }

    // 선입선출(FIFO) 자동 LOT 입력
    function autoFillFIFO() {
        const totalQty = parseInt(document.getElementById('fifoTotalQty')?.value) || 0;
        if (totalQty <= 0) { UIUtils.toast('총 출고 수량을 입력해주세요.', 'warning'); return; }

        const carModel = document.getElementById('addInvCarModel')?.value || '';
        const partName = document.getElementById('addInvPart')?.value || '';
        const color    = document.getElementById('addInvColor')?.value || '';

        if (!carModel || !partName) { UIUtils.toast('차종과 품목을 먼저 선택해주세요.', 'warning'); return; }

        // LOT별 재고 — InvCalc(lots[] 우선) 단일 진실 공급원
        const { lots: fifoLots, balance } = _getLotBalancesForProduct(carModel, partName, color);

        if (fifoLots.length === 0) { UIUtils.toast('가용 재고가 없습니다.', 'error'); return; }

        const totalAvail = balance.total;
        if (totalQty > totalAvail) {
            UIUtils.toast(`재고 부족! 가용 재고: ${totalAvail.toLocaleString()} EA`, 'error');
            return;
        }

        // FIFO 배분 (입고일 오름차순)
        const fifoSorted = fifoLots.slice().sort(function(a, b) {
            return (a.date || '').localeCompare(b.date || '') || String(a.lotNo).localeCompare(String(b.lotNo));
        });
        let remaining = totalQty;
        const allocations = [];
        for (const lot of fifoSorted) {
            if (remaining <= 0) break;
            const allocQty = Math.min(remaining, lot.qty);
            allocations.push({ lot: lot.lotNo, qty: allocQty });
            remaining -= allocQty;
        }

        // LOT 행 초기화 후 자동 채우기
        const container = document.getElementById('invLotRows');
        if (!container) return;
        container.innerHTML = '';

        allocations.forEach(({ lot, qty }) => {
            addInvLotRow();
            const rows = container.querySelectorAll('.inv-lot-row');
            const lastRow = rows[rows.length - 1];
            const lotInput = lastRow.querySelector('.inv-lot-no');
            const qtyInput = lastRow.querySelector('.inv-lot-qty');
            if (lotInput) lotInput.value = lot === '무표기' ? '' : lot;
            if (qtyInput) { qtyInput.value = qty; }
        });

        calcInvLotTotal();
        checkAllInvFifoWarnings();
        UIUtils.toast(`선입선출 자동 입력 완료 (${allocations.length}개 LOT, 총 ${totalQty.toLocaleString()} EA)`, 'success');
    }

    // 재고 맵 계산 헬퍼 (차종||품목||컬러 → {stock}) — InvCalc + 출고(color 없음) 반영
    function _calcStockMap() {
        const data = Storage.getAll(STORE) || [];
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const keySet = {};

        function addKey(carModel, partName, color) {
            if (!partName) return;
            const k = `${carModel || ''}||${partName || ''}||${color || ''}`;
            if (!keySet[k]) keySet[k] = { carModel: carModel || '', partName: partName || '', color: color || '' };
        }

        data.forEach(function(d) {
            const carModel = _normKeyStr(d.carModel);
            const partName = _normKeyStr(d.partName);
            const colorRaw = _normKeyStr(d.color);
            const resolved = _resolveMasterColor(carModel, partName, colorRaw, materials);
            if (_isOrphanInventoryColor(carModel, partName, colorRaw || resolved, materials)) return;
            addKey(carModel, partName, resolved);
        });
        materials.forEach(function(m) { addKey(m.carModel, m.injPartName, m.injColor); });

        const m = {};
        Object.keys(keySet).forEach(function(key) {
            const g = keySet[key];
            const bal = InvCalc.lotBalances(_recordsForStockCalc(_filterProductRecords(g.carModel, g.partName, g.color)));
            m[key] = {
                carModel: g.carModel,
                partName: g.partName,
                color: g.color,
                stock: bal.total,
                unmatched: bal.unmatched || 0
            };
        });
        return m;
    }

    function onModalCarModelChange() {
        const carModel = document.getElementById('addInvCarModel').value;
        const partSelect = document.getElementById('addInvPart');

        partSelect.innerHTML = '<option value="">-- 사출명 선택 --</option>';
        _syncAddInvSupplierFromMaster();

        _updateColorOptions(carModel, '');   // 차종 전체 스캔 (사출명 미선택)
        const _typeForHide = document.getElementById('addInvType')?.value || '입고';
        if (_typeForHide !== '출고') document.getElementById('addInvStockArea').style.display = 'none';

        if (!carModel) return;

        const type = document.getElementById('addInvType')?.value || '입고';
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);
        const allowExternalInbound = document.getElementById('addInvAllowExternalInbound')?.value === '1';
        const filtered = materials.filter(m => m.carModel === carModel
            && (type === '출고' || allowExternalInbound || _isInternalSupplier(m.supplier)));

        let partNames;
        if (type === '출고') {
            // 출고 시: 해당 차종에서 재고 > 0 인 품목만
            const stockMap = _calcStockMap();
            const partsWithStock = new Set(
                Object.values(stockMap)
                    .filter(v => v.carModel === carModel && v.stock > 0)
                    .map(v => v.partName)
            );
            partNames = [...new Set(filtered.map(m => m.injPartName).filter(Boolean))]
                .filter(p => partsWithStock.has(p))
                .sort();
        } else {
            partNames = [...new Set(filtered.map(m => m.injPartName).filter(Boolean))].sort();
        }

        partSelect.innerHTML = '<option value="">-- 사출명 선택 --</option>' +
            partNames.map(p => `<option value="${p}">${p}</option>`).join('');
    }

    function onModalPartChange() {
        const carModel = document.getElementById('addInvCarModel').value;
        const partName = document.getElementById('addInvPart').value;
        const stockArea = document.getElementById('addInvStockArea');

        const _type2 = document.getElementById('addInvType')?.value || '입고';
        if (!carModel || !partName) {
            _syncAddInvSupplierFromMaster();
            if (_type2 !== '출고' && stockArea) stockArea.style.display = 'none';
            return;
        }

        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);
        const material = materials.find(m => m.carModel === carModel && m.injPartName === partName);

        // 단위 갱신
        const unitEl = document.getElementById('addInvUnit');
        if (unitEl && material && material.unit) unitEl.value = material.unit;

        // 사출자재 마스터 injColor 기준으로 컬러 옵션 갱신 (사출명 확정 후)
        _updateColorOptions(carModel, partName);

        _syncAddInvSupplierFromMaster();

        // 재고 계산 및 표시 (컬러 자동선택·수동선택 후)
        onModalColorChange();
    }

    function onLotItemSelect(lot, qty) {
        const container = document.getElementById('invLotRows');
        if (!container) return;
        const lotNo = lot === '무표기' ? '' : lot;

        // 이미 같은 LOT 행이 있으면 해당 행 포커스
        const existingRows = container.querySelectorAll('.inv-lot-row');
        for (const row of existingRows) {
            const lotInput = row.querySelector('.inv-lot-no');
            if (lotInput && lotInput.value === lotNo) {
                const qtyInput = row.querySelector('.inv-lot-qty');
                if (qtyInput) {
                    qtyInput.placeholder = `최대 ${qty.toLocaleString()}`;
                    qtyInput.focus();
                }
                UIUtils.toast(`LOT ${lot} 행에 수량을 입력하세요 (가용: ${qty.toLocaleString()} EA)`, 'info');
                return;
            }
        }

        // 빈 LOT 행이 있으면 채우기, 없으면 새 행 추가
        let filled = false;
        for (const row of existingRows) {
            const lotInput = row.querySelector('.inv-lot-no');
            const qtyInput = row.querySelector('.inv-lot-qty');
            if (lotInput && !lotInput.value.trim()) {
                lotInput.value = lotNo;
                if (qtyInput) {
                    qtyInput.placeholder = `최대 ${qty.toLocaleString()}`;
                    qtyInput.focus();
                }
                filled = true;
                break;
            }
        }
        if (!filled) {
            addInvLotRow();
            const rows = container.querySelectorAll('.inv-lot-row');
            const lastRow = rows[rows.length - 1];
            const lotInput = lastRow.querySelector('.inv-lot-no');
            const qtyInput = lastRow.querySelector('.inv-lot-qty');
            if (lotInput) lotInput.value = lotNo;
            if (qtyInput) {
                qtyInput.placeholder = `최대 ${qty.toLocaleString()}`;
                qtyInput.focus();
            }
        }
        UIUtils.toast(`LOT ${lot} 선택됨 (가용: ${qty.toLocaleString()} EA) — 수량을 입력하세요`, 'info');
        setTimeout(function() {
            const rows = container.querySelectorAll('.inv-lot-row');
            const targetRow = rows[rows.length - 1];
            if (targetRow) checkInvFifoWarning(targetRow);
        }, 50);
    }

    // 컬러 변경 → LOT 재고 목록 갱신 + 도착 라인 자동 선택
    function onModalColorChange() {
        const carModel = (document.getElementById('addInvCarModel') || {}).value || '';
        const partName = (document.getElementById('addInvPart') || {}).value || '';
        if (carModel && partName) updateLotStockList(carModel, partName);
        _syncAddInvSupplierFromMaster();
        _syncAddInvPaintLineFromMaster();
    }

    function _syncAddInvPaintLineFromMaster() {
        const type = (document.getElementById('addInvType') || {}).value || '';
        if (type !== '출고') return;
        const isReturn = !!(document.getElementById('outTypeReturn') || {}).checked;
        if (isReturn) return;
        const carModel = (document.getElementById('addInvCarModel') || {}).value || '';
        const partName = (document.getElementById('addInvPart') || {}).value || '';
        const color = (document.getElementById('addInvColor') || {}).value || '';
        if (!carModel || !partName) return;
        const inferred = _inferPaintLineFromMaster(carModel, partName, color);
        _applyPaintLineRadio('addInvPaintLine', inferred.line, 'addInvPaintLineHint');
    }

    // 출고 구분 변경 → 반출 사유 표시/숨김
    function onOutTypeChange() {
        const isReturn = document.getElementById('outTypeReturn')?.checked;
        const isOutsourcing = document.getElementById('outTypeOutsourcing')?.checked;
        const reasonGroup = document.getElementById('returnReasonGroup');
        const paintGroup = document.getElementById('addInvPaintLineGroup');
        const outsourcingGroup = document.getElementById('outsourcingGroup');
        if (reasonGroup) reasonGroup.style.display = isReturn ? '' : 'none';
        if (paintGroup) paintGroup.style.display = (isReturn || isOutsourcing) ? 'none' : '';
        if (outsourcingGroup) outsourcingGroup.style.display = isOutsourcing ? '' : 'none';
        if (!isReturn) {
            const reasonInput = document.getElementById('returnReasonInput');
            if (reasonInput) reasonInput.value = '';
        }
        if (!isOutsourcing) {
            const outsourcingInput = document.getElementById('outsourcingNameInput');
            if (outsourcingInput) outsourcingInput.value = '';
        }
        if (!isReturn && !isOutsourcing) {
            _syncAddInvPaintLineFromMaster();
        }
    }

    function _decorateInvModalStockArea() {
        const stockDisplay = document.getElementById('addInvCurrentStock');
        const lotRowsWrap = document.getElementById('invLotRows');
        if (stockDisplay) {
            stockDisplay.style.fontSize = '0.98rem';
            stockDisplay.style.fontWeight = '600';
            if (!stockDisplay.style.color || stockDisplay.style.color === 'var(--accent-blue)') {
                stockDisplay.style.color = 'var(--text-secondary)';
            }
        }
        if (lotRowsWrap && lotRowsWrap.parentElement) {
            lotRowsWrap.parentElement.style.background = 'rgba(37,99,235,0.04)';
            lotRowsWrap.parentElement.style.border = '1px solid rgba(37,99,235,0.24)';
            lotRowsWrap.parentElement.style.borderRadius = '10px';
        }
    }

    function updateLotStockList(carModel, partName) {
        const stockArea = document.getElementById('addInvStockArea');
        const stockDisplay = document.getElementById('addInvCurrentStock');
        const lotList = document.getElementById('lotStockList');
        const typeEl = document.getElementById('addInvType');
        const type = typeEl ? typeEl.value : '입고';
        const color = (document.getElementById('addInvColor') || {}).value || '';

        if (!color) {
            _decorateInvModalStockArea();
            if (stockDisplay) {
                stockDisplay.textContent = '—';
                stockDisplay.style.color = 'var(--text-muted)';
            }
            if (lotList) {
                lotList.innerHTML = '<div style="padding:10px; color:var(--text-muted); text-align:center; font-size:0.8rem;">사출 컬러를 선택하면 LOT 재고가 표시됩니다.</div>';
            }
            if (stockArea) stockArea.style.display = 'block';
            return;
        }

        const { balance, lots: displayLots } = _getLotBalancesForProduct(carModel, partName, color);
        const totalQty = balance.total;

        _decorateInvModalStockArea();

        if (stockDisplay) {
            stockDisplay.textContent = UIUtils.formatNumber(totalQty) + ' EA';
            stockDisplay.style.color = (type === '출고' && totalQty <= 0) ? 'var(--accent-red)' : 'var(--text-secondary)';
        }

        if (lotList) {
            let html = '';
            if (balance.unmatched > 0) {
                html += `<div style="padding:8px 12px;font-size:0.78rem;color:var(--accent-red);border-bottom:1px solid var(--border);">
                    ⚠ 과다 출고 ${UIUtils.formatNumber(balance.unmatched)} EA — LOT 합계와 총 재고가 다를 수 있습니다. 입출고 이력을 확인하세요.
                </div>`;
            }
            if (!displayLots.length) {
                html += '<div style="padding:10px; color:var(--text-muted); text-align:center; font-size:0.8rem;">기존 재고 기록이 없습니다.</div>';
            } else {
                const fifoOrdered = type === '출고'
                    ? displayLots.slice().sort(function(a, b) {
                        return (a.date || '').localeCompare(b.date || '') || String(a.lotNo).localeCompare(String(b.lotNo));
                    })
                    : displayLots;
                html += fifoOrdered.map(function(item, idx) {
                    const lotEsc = String(item.lotNo || '').replace(/'/g, "\\'");
                    const isSelectable = type === '출고';
                    const cursor = isSelectable ? 'cursor:pointer;' : 'cursor:default;';
                    const hover = isSelectable ? 'onmouseover="this.style.background=\'var(--bg-secondary)\'" onmouseout="this.style.background=\'white\'"' : '';
                    const click = isSelectable ? `onclick="InjectionWarehouseModule.onLotItemSelect('${lotEsc}', ${item.qty})"` : '';
                    const dateHint = item.date ? `<span style="font-size:0.72rem;color:var(--text-muted);margin-left:6px;">${item.date}</span>` : '';
                    const fifoBadge = (type === '출고' && idx === 0)
                        ? '<span style="font-size:0.65rem;background:#dcfce7;color:#15803d;border-radius:4px;padding:1px 5px;margin-left:6px;font-weight:700;">FIFO</span>'
                        : '';
                    return `
                        <div ${click} ${hover} style="display:flex; justify-content:space-between; align-items:center; padding:8px 12px; border-bottom:1px solid var(--border); ${cursor} font-size:0.82rem;">
                            <span style="font-weight:600;">LOT: ${item.lotNo}${fifoBadge}${dateHint}</span>
                            <span style="color:var(--accent-blue); font-weight:700;">${UIUtils.formatNumber(item.qty)} EA</span>
                        </div>`;
                }).join('');
            }
            lotList.innerHTML = html;
        }

        if (stockArea) stockArea.style.display = 'block';
    }

    function addInvLotRow() {
        if (_lockedInspInbound) {
            UIUtils.toast('수입검사 입고는 LOT·수량을 추가할 수 없습니다.', 'warning');
            return;
        }
        const container = document.getElementById('invLotRows');
        if (!container) return;
        _decorateInvModalStockArea();
        const div = document.createElement('div');
        div.className = 'inv-lot-row';
        div.style.cssText = 'display:grid; grid-template-columns:200px 1fr 34px; gap:8px; align-items:center; margin-bottom:8px; padding:8px 10px; border:1px solid rgba(37,99,235,0.18); border-radius:10px; background:#fff; box-shadow:0 1px 3px rgba(37,99,235,0.06);';
        div.innerHTML = '<input type="text" class="form-input inv-lot-no" placeholder="YYMMDD (필수)" maxlength="6" required'
            + ' style="font-family:monospace; letter-spacing:1px; font-weight:800; font-size:1rem; color:var(--text-primary); background:rgba(37,99,235,0.04);"'
            + ' oninput="this.value=this.value.replace(/[^0-9]/g,\'\'); this.style.borderColor=this.value?\'\':\'\' ; InjectionWarehouseModule.checkInvFifoWarning(this.closest(\'.inv-lot-row\'));">'
            + '<input type="number" class="form-input inv-lot-qty" min="1" placeholder="수량 (필수)" required'
            + ' style="text-align:right; font-weight:800; font-size:1rem; color:var(--accent-blue); background:rgba(37,99,235,0.04);"'
            + ' oninput="InjectionWarehouseModule.calcInvLotTotal()">'
            + '<button type="button" onclick="InjectionWarehouseModule.removeInvLotRow(this)"'
            + ' style="background:none;border:none;cursor:pointer;color:var(--accent-red);padding:4px;display:flex;align-items:center;justify-content:center;" title="행 삭제">'
            + '<span class="material-symbols-outlined" style="font-size:1.2rem;">remove_circle</span>'
            + '</button>'
            + '<div class="inv-fifo-warn" style="display:none;grid-column:1 / -1;margin-top:2px;padding:8px 10px;border-radius:8px;border:1px solid rgba(245,158,11,0.55);background:#fffbeb;font-size:0.78rem;color:#b45309;">'
            + '<div style="display:flex;align-items:flex-start;gap:6px;margin-bottom:6px;"><span class="material-symbols-outlined" style="font-size:16px;">warning</span>'
            + '<span class="inv-fifo-warn-msg"></span></div>'
            + '<div style="display:flex;align-items:center;gap:8px;"><label style="font-size:0.74rem;white-space:nowrap;font-weight:700;">미준수 사유 <span style="color:var(--accent-red);">*</span></label>'
            + _invFifoReasonSelectHtml()
            + '</div></div>';
        container.appendChild(div);
    }

    function _legacyAddInvLotRow() {
        if (_lockedInspInbound) return;
        const container = document.getElementById('invLotRows');
        if (!container) return;
        const div = document.createElement('div');
        div.className = 'inv-lot-row';
        div.style.cssText = 'display:grid; grid-template-columns:200px 1fr 34px; gap:8px; align-items:center; margin-bottom:6px;';
        div.innerHTML = '<input type="text" class="form-input inv-lot-no" placeholder="YYMMDD (필수)" maxlength="6" required'
            + ' style="font-family:monospace; letter-spacing:1px;"'
            + ' oninput="this.value=this.value.replace(/[^0-9]/g,\'\'); this.style.borderColor=this.value?\'\':\'\' ;">'
            + '<input type="number" class="form-input inv-lot-qty" min="1" placeholder="수량 (필수)" required'
            + ' style="text-align:right;"'
            + ' oninput="InjectionWarehouseModule.calcInvLotTotal()">'
            + '<button type="button" onclick="InjectionWarehouseModule.removeInvLotRow(this)"'
            + ' style="background:none;border:none;cursor:pointer;color:var(--accent-red);padding:4px;display:flex;align-items:center;justify-content:center;" title="행 삭제">'
            + '<span class="material-symbols-outlined" style="font-size:1.2rem;">remove_circle</span>'
            + '</button>';
        container.appendChild(div);
    }

    function removeInvLotRow(btn) {
        if (_lockedInspInbound) {
            UIUtils.toast('수입검사 입고는 LOT·수량을 변경할 수 없습니다.', 'warning');
            return;
        }
        const row = btn.closest('.inv-lot-row');
        if (!row) return;
        const container = document.getElementById('invLotRows');
        if (container && container.querySelectorAll('.inv-lot-row').length <= 1) {
            UIUtils.toast('최소 1개의 LOT 행이 필요합니다.', 'warning');
            return;
        }
        row.remove();
        calcInvLotTotal();
    }

    function calcInvLotTotal() {
        const qtyInputs = document.querySelectorAll('#invLotRows .inv-lot-qty');
        let total = 0;
        qtyInputs.forEach(function(inp) { total += (Number(inp.value) || 0); });
        const totalEl = document.getElementById('invLotTotalQty');
        if (totalEl) totalEl.textContent = UIUtils.formatNumber(total);
        const hiddenEl = document.getElementById('addInvQty');
        if (hiddenEl) hiddenEl.value = total;
        checkAllInvFifoWarnings();
    }

    function _escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, function(ch) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
        });
    }

    function _normalizeText(value) {
        return String(value ?? '').replace(/\u00a0/g, ' ').trim();
    }

    function _parseQty(value) {
        const text = _normalizeText(value);
        if (!text || text === '-' || text === '－') return 0;
        const cleaned = text.replace(/,/g, '').replace(/[^\d.-]/g, '');
        if (!cleaned || cleaned === '-' || cleaned === '.') return 0;
        const num = Number(cleaned);
        return Number.isFinite(num) ? num : 0;
    }

    function _isQtyCell(value) {
        const text = _normalizeText(value);
        if (!text || text === '-' || text === '－') return true;
        return /^-?[\d,]+(\.\d+)?$/.test(text);
    }

    function _splitClipboardRows(text) {
        return String(text || '')
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n')
            .split('\n')
            .map(line => line.split('\t').map(_normalizeText))
            .filter(row => row.some(Boolean));
    }

    function _parseBulkSimpleTable(rows) {
        if (!rows.length) return [];
        const header = rows[0].map(h => h.replace(/\s/g, '').toLowerCase());
        const aliases = {
            carModel: ['차종', '모델', 'carmodel'],
            partName: ['품명', '사출품명', '부품명', '자재명', 'partname'],
            color: ['컬러', '색상', 'color'],
            quantity: ['수량', '현재고', '재고', 'qty', 'quantity']
        };
        const findIdx = names => header.findIndex(h => names.some(n => h.includes(n.toLowerCase())));
        const idx = {
            carModel: findIdx(aliases.carModel),
            partName: findIdx(aliases.partName),
            color: findIdx(aliases.color),
            quantity: findIdx(aliases.quantity)
        };
        if (idx.partName < 0 || idx.quantity < 0) {
            return rows
                .filter(row => row.length >= 4)
                .map(row => ({
                    carModel: row[0] || '',
                    partName: row[1] || '',
                    color: row[2] || '',
                    quantity: _parseQty(row[3])
                }))
                .filter(r => r.carModel && r.partName && r.color);
        }

        return rows.slice(1).map(row => ({
            carModel: idx.carModel >= 0 ? row[idx.carModel] : '',
            partName: row[idx.partName] || '',
            color: idx.color >= 0 ? row[idx.color] : '',
            quantity: _parseQty(row[idx.quantity])
        })).filter(r => r.partName);
    }

    function _looksLikeWideHeader(rows, r, c) {
        const cell = _normalizeText(rows[r]?.[c]);
        if (!cell || _isQtyCell(cell)) return false;
        const right = _normalizeText(rows[r]?.[c + 1]);
        if (right && _isQtyCell(right)) return false;
        const headerRow = rows[r] || [];
        const colorHeaderCount = headerRow
            .slice(c + 1)
            .filter(v => {
                const text = _normalizeText(v);
                return text && !_isQtyCell(text);
            }).length;
        if (colorHeaderCount === 0) return false;
        const maxCol = Math.min((rows[r] || []).length - 1, c + 4);
        for (let rr = r + 1; rr < Math.min(rows.length, r + 12); rr++) {
            const part = _normalizeText(rows[rr]?.[c]);
            if (!part || _isQtyCell(part)) continue;
            for (let cc = c + 1; cc <= maxCol; cc++) {
                const qty = _normalizeText(rows[rr]?.[cc]);
                if (qty && _isQtyCell(qty)) return true;
            }
        }
        return false;
    }

    function _parseBulkWideLayout(rows) {
        const result = [];
        for (let r = 0; r < rows.length; r++) {
            const row = rows[r] || [];
            for (let c = 0; c < row.length; c++) {
                if (!_looksLikeWideHeader(rows, r, c)) continue;

                const carModel = _normalizeText(row[c]);
                let nextHeaderCol = row.length;
                for (let nc = c + 1; nc < row.length; nc++) {
                    if (_looksLikeWideHeader(rows, r, nc)) {
                        nextHeaderCol = nc;
                        break;
                    }
                }

                let nextHeaderRow = rows.length;
                for (let nr = r + 1; nr < rows.length; nr++) {
                    if (_looksLikeWideHeader(rows, nr, c)) {
                        nextHeaderRow = nr;
                        break;
                    }
                }

                const colorCols = [];
                for (let cc = c + 1; cc < nextHeaderCol; cc++) {
                    const color = _normalizeText(row[cc]);
                    let hasQty = false;
                    for (let rr = r + 1; rr < nextHeaderRow; rr++) {
                        const qtyText = _normalizeText(rows[rr]?.[cc]);
                        if (qtyText && _isQtyCell(qtyText)) {
                            hasQty = true;
                            break;
                        }
                    }
                    if (hasQty) colorCols.push({ col: cc, color });
                }
                if (!colorCols.length) continue;

                for (let rr = r + 1; rr < nextHeaderRow; rr++) {
                    if (_looksLikeWideHeader(rows, rr, c)) break;
                    const partName = _normalizeText(rows[rr]?.[c]);
                    if (!partName || _isQtyCell(partName)) continue;
                    colorCols.forEach(info => {
                        const rawQty = _normalizeText(rows[rr]?.[info.col]);
                        if (!rawQty) return;
                        result.push({
                            carModel,
                            partName,
                            color: info.color,
                            quantity: _parseQty(rawQty)
                        });
                    });
                }
            }
        }

        const merged = new Map();
        result.forEach(row => {
            if (!row.carModel || !row.partName) return;
            const key = `${row.carModel}||${row.partName}||${row.color || ''}`;
            merged.set(key, row);
        });
        return Array.from(merged.values());
    }

    function _parseBulkPasteText(text) {
        const rows = _splitClipboardRows(text);
        const simpleRows = _parseBulkSimpleTable(rows);
        const parsed = simpleRows.length ? simpleRows : _parseBulkWideLayout(rows);
        return parsed
            .map(r => ({
                carModel: _normalizeText(r.carModel),
                partName: _normalizeText(r.partName),
                color: _normalizeText(r.color),
                quantity: Math.max(0, Math.round(Number(r.quantity) || 0))
            }))
            .filter(r => r.carModel && r.partName);
    }

    function _filterProductRecords(carModel, partName, color) {
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const normColor = _resolveMasterColor(carModel, partName, color, materials);
        return (Storage.getAll(STORE) || []).filter(function(d) {
            if ((d.carModel || '') !== carModel) return false;
            if ((d.partName || '') !== partName) return false;
            if (!normColor) return true;
            const recColor = _resolveMasterColor(carModel, partName, d.color, materials);
            if (d.type === '출고') {
                return !recColor || _colorsMatch(recColor, normColor);
            }
            return _colorsMatch(recColor, normColor);
        });
    }

    function _getLotBalancesForProduct(carModel, partName, color) {
        const allRecords = _filterProductRecords(carModel, partName, color);
        const records = _recordsForStockCalc(allRecords);
        const result = StockDetailUI.lotBalancesFromRecords(records, { positiveOnly: true });
        // 출고 모달·상세 모달·FIFO 모두 동일 정렬(입고일 최신순)
        result.lots.sort(function(a, b) {
            return (b.date || '').localeCompare(a.date || '') || String(a.lotNo).localeCompare(String(b.lotNo));
        });
        return { balance: result.balance, lots: result.lots, records: records, allRecords: allRecords };
    }

    function _normInvLotNo(lotNo) {
        const s = String(lotNo || '').trim();
        return s || '무표기';
    }

    // ── 선입 역전(LOT 번호 기준) 판정 ───────────────────────────────
    // 사출 LOT은 YYMMDD 6자리라 문자열 비교가 곧 생산 순서다. 형식이 다르면 비교하지 않는다.
    function _isComparableLot(lotNo) { return /^\d{6}$/.test(String(lotNo || '').trim()); }

    function _fifoInversionBadge(newerLot, text, title) {
        return ' <span title="' + _escapeHtml(title) + '" style="display:inline-flex;align-items:center;gap:2px;font-size:0.65rem;' +
            'background:#fff7ed;color:#c2410c;border:1px solid #fb923c;border-radius:4px;padding:1px 5px;font-weight:800;white-space:nowrap;">' +
            '<span class="material-symbols-outlined" style="font-size:0.8rem;">swap_vert</span>' + _escapeHtml(text) + '</span>';
    }

    // 입고 대기 LOT가 창고에 이미 있는 더 최신 LOT보다 오래된 경우 → { newerLot } (없으면 null)
    function _pendingLotFifoInversion(row, cache) {
        if (!_isComparableLot(row.lotNo)) return null;
        const key = [row.carModel, row.partName, row.color || ''].join('|');
        if (!cache[key]) {
            let lots = [];
            try { lots = _getLotBalancesForProduct(row.carModel, row.partName, row.color).lots; } catch (e) { lots = []; }
            cache[key] = lots.filter(l => (Number(l.qty) || 0) > 0 && _isComparableLot(l.lotNo));
        }
        const lotNo = String(row.lotNo).trim();
        let newer = '';
        cache[key].forEach(l => {
            const ln = String(l.lotNo).trim();
            if (ln > lotNo && ln > newer) newer = ln;
        });
        return newer ? { newerLot: newer } : null;
    }

    function _getFifoOrderedLots(carModel, partName, color) {
        const { lots } = _getLotBalancesForProduct(carModel, partName, color);
        return lots.slice().sort(function(a, b) {
            return (a.date || '').localeCompare(b.date || '') || String(a.lotNo).localeCompare(String(b.lotNo));
        });
    }

    function _getPendingOutgoingByLot(carModel, partName, color, excludeKeys) {
        const map = {};
        (_injOutListupRows || []).forEach(function(r) {
            if (r.carModel !== carModel || r.partName !== partName || (r.color || '') !== (color || '')) return;
            if (excludeKeys && excludeKeys.has(r.key)) return;
            const lot = _normInvLotNo(r.lotNo);
            map[lot] = (map[lot] || 0) + (Number(r.qty) || 0);
        });
        return map;
    }

    function _getNextFifoLot(carModel, partName, color, excludeListupKeys) {
        const pending = _getPendingOutgoingByLot(carModel, partName, color, excludeListupKeys);
        const ordered = _getFifoOrderedLots(carModel, partName, color);
        for (let i = 0; i < ordered.length; i++) {
            const lot = _normInvLotNo(ordered[i].lotNo);
            const eff = Math.max(0, (Number(ordered[i].qty) || 0) - (pending[lot] || 0));
            if (eff > 0) return { lotNo: lot, qty: eff, date: ordered[i].date || '' };
        }
        return null;
    }

    function _analyzeFifoViolations(carModel, partName, color, allocations, excludeListupKeys) {
        const fifoOrdered = _getFifoOrderedLots(carModel, partName, color);
        if (!fifoOrdered.length) return { violated: false, violatingLots: [], message: '' };

        const listupPending = _getPendingOutgoingByLot(carModel, partName, color, excludeListupKeys);
        const stock = {};
        fifoOrdered.forEach(function(l) {
            stock[_normInvLotNo(l.lotNo)] = Number(l.qty) || 0;
        });
        Object.keys(listupPending).forEach(function(lot) {
            stock[lot] = Math.max(0, (stock[lot] || 0) - listupPending[lot]);
        });

        const allocMap = {};
        (allocations || []).forEach(function(a) {
            const k = _normInvLotNo(a.lotNo);
            allocMap[k] = (allocMap[k] || 0) + (Number(a.qty) || 0);
        });

        const violatingLots = [];
        let message = '';

        for (let i = 0; i < fifoOrdered.length; i++) {
            const k = _normInvLotNo(fifoOrdered[i].lotNo);
            const available = stock[k] || 0;
            const requested = allocMap[k] || 0;
            if (requested > available) {
                return {
                    violated: true,
                    violatingLots: [k],
                    oldestBlockingLot: k,
                    message: 'LOT ' + k + ' 가용 재고(' + UIUtils.formatNumber(available) + ' EA)를 초과했습니다.'
                };
            }
            const remainingAfterAlloc = available - requested;
            if (remainingAfterAlloc > 0) {
                for (let j = i + 1; j < fifoOrdered.length; j++) {
                    const newerK = _normInvLotNo(fifoOrdered[j].lotNo);
                    if ((allocMap[newerK] || 0) > 0) {
                        if (violatingLots.indexOf(newerK) < 0) violatingLots.push(newerK);
                        message = '선입선출 위반 — LOT ' + k + ' 재고(' + UIUtils.formatNumber(remainingAfterAlloc) + ' EA 잔량)가 먼저 소진되어야 합니다.';
                    }
                }
            }
        }

        return {
            violated: violatingLots.length > 0,
            violatingLots: violatingLots,
            oldestBlockingLot: violatingLots.length ? null : null,
            message: message
        };
    }

    function _invFifoReasonSelectHtml() {
        const options = [
            ['자재 불량', '자재 불량 (이전 LOT 사용 불가)'],
            ['자재수량 부족', '자재수량 부족 (이전 LOT 잔량 부족)'],
            ['색상 불일치', '색상 불일치'],
            ['긴급 생산', '긴급 생산 지시'],
            ['기타', '기타 (비고 입력)']
        ];
        return '<select class="form-select inv-fifo-reason" style="font-size:0.8rem;flex:1;border-color:rgba(245,158,11,0.7);background:#fffbeb;">' +
            '<option value="">-- 사유 선택 필수 --</option>' +
            options.map(function(pair) {
                return '<option value="' + _escapeHtml(pair[0]) + '">' + _escapeHtml(pair[1]) + '</option>';
            }).join('') +
            '</select>';
    }

    function _collectInvLotAllocations() {
        const allocations = [];
        document.querySelectorAll('#invLotRows .inv-lot-row').forEach(function(row) {
            const lotNo = ((row.querySelector('.inv-lot-no') || {}).value || '').trim();
            const qty = Number((row.querySelector('.inv-lot-qty') || {}).value) || 0;
            if (lotNo && qty > 0) allocations.push({ lotNo: lotNo, qty: qty });
        });
        return allocations;
    }

    function checkInvFifoWarning(row) {
        const type = (document.getElementById('addInvType') || {}).value;
        const warnEl = row ? row.querySelector('.inv-fifo-warn') : null;
        if (!warnEl || type !== '출고') {
            if (warnEl) warnEl.style.display = 'none';
            return false;
        }
        const msgEl = row.querySelector('.inv-fifo-warn-msg');
        const carModel = (document.getElementById('addInvCarModel') || {}).value || '';
        const partName = (document.getElementById('addInvPart') || {}).value || '';
        const color = (document.getElementById('addInvColor') || {}).value || '';
        const lotNo = ((row.querySelector('.inv-lot-no') || {}).value || '').trim();
        const qty = Number((row.querySelector('.inv-lot-qty') || {}).value) || 0;

        if (!carModel || !partName || !color || !lotNo || qty <= 0) {
            warnEl.style.display = 'none';
            return false;
        }

        const allocs = _collectInvLotAllocations();
        const analysis = _analyzeFifoViolations(carModel, partName, color, allocs, null);
        const lotKey = _normInvLotNo(lotNo);
        const isViolating = analysis.violated && analysis.violatingLots.indexOf(lotKey) >= 0;

        if (!isViolating) {
            warnEl.style.display = 'none';
            return false;
        }
        if (msgEl) msgEl.textContent = analysis.message || ('선입선출 위반 — 더 오래된 LOT를 먼저 출고해야 합니다.');
        warnEl.style.display = 'block';
        return true;
    }

    function checkAllInvFifoWarnings() {
        document.querySelectorAll('#invLotRows .inv-lot-row').forEach(function(row) {
            checkInvFifoWarning(row);
        });
    }

    function _getCurrentStockMap() {
        return _calcStockMap();
    }

    function _findInjectionMaterial(carModel, partName, color) {
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const resolved = _resolveMasterColor(carModel, partName, color, materials);
        return materials.find(m =>
            (m.carModel || '') === carModel &&
            (m.injPartName || '') === partName &&
            (!resolved || _splitMasterColors(m).some(mc => _colorsMatch(mc, resolved)))
        ) || materials.find(m =>
            (m.carModel || '') === carModel &&
            (m.injPartName || '') === partName &&
            !_splitMasterColors(m).length
        ) || null;
    }

    /** 사내 생산(사내·사내생산 등) 사출처인가 — 이 경우는 창고 직접 입고가 정상 경로 */
    function _isInternalSupplier(raw) {
        const s = String(raw || '').replace(/\s+/g, '').trim();
        if (!s || s === '-') return false;
        return s === '사내' || s.indexOf('사내') === 0;
    }

    function _updateInboundInspWarn() {
        const box = document.getElementById('addInvInspWarn');
        if (!box) return;
        const icon = document.getElementById('addInvInspWarnIcon');
        const body = document.getElementById('addInvInspWarnBody');
        const type = (document.getElementById('addInvType') || {}).value || '';
        if (type !== '입고') return;
        const car = (document.getElementById('addInvCarModel') || {}).value || '';
        const part = (document.getElementById('addInvPart') || {}).value || '';
        const color = (document.getElementById('addInvColor') || {}).value || '';
        const supplier = (document.getElementById('addInvSupplier') || {}).value || '';
        const needsInsp = !!(car && part && _requiresIncomingInspection(car, part, color, supplier));
        const isInternal = !!(car && part && !needsInsp && (_isInternalSupplier(supplier)
            || (function () {
                const mat = _findInjectionMaterial(car, part, color);
                return mat && _isInternalSupplier(mat.supplier);
            }())));
        if (needsInsp) {
            box.style.background = 'rgba(220,38,38,0.06)';
            box.style.borderColor = 'rgba(220,38,38,0.35)';
            if (icon) { icon.textContent = 'warning'; icon.style.color = '#dc2626'; }
            if (body) {
                body.innerHTML =
                    '<div style="font-size:0.84rem;font-weight:700;color:#dc2626;margin-bottom:4px;">외부 주처 사출품은 수입검사 후 입고가 정상입니다.</div>' +
                    '<div style="font-size:0.78rem;color:#991b1b;font-weight:600;">외주 사출품은 수입검사 합격수량으로 연결된 경우에만 입고할 수 있습니다. ' +
                    '일반 직접 입고는 차단되며, 수입검사 화면에서 합격 처리 후 「창고 입고」로 진행하세요.</div>';
            }
            return;
        }
        box.style.background = isInternal ? 'rgba(22,163,74,0.06)' : 'rgba(37,99,235,0.05)';
        box.style.borderColor = isInternal ? 'rgba(22,163,74,0.28)' : 'rgba(37,99,235,0.25)';
        if (icon) {
            icon.textContent = isInternal ? 'check_circle' : 'info';
            icon.style.color = isInternal ? '#16a34a' : '#2563eb';
        }
        if (body) {
            body.innerHTML = isInternal
                ? '<strong style="color:#15803d;">사내 생산 입고는 정상 경로입니다.</strong> 수입검사 없이 창고에 입고해도 됩니다.'
                : '<strong style="color:var(--text-primary);">사내 생산 입고는 정상 경로입니다.</strong> 외부 주처 사출품만 수입검사 후 창고 입고가 정상입니다. 사출처가 정해지면 안내가 바뀝니다.';
        }
    }

    function _syncAddInvSupplierFromMaster() {
        const carModel = (document.getElementById('addInvCarModel') || {}).value || '';
        const partName = (document.getElementById('addInvPart') || {}).value || '';
        const color = (document.getElementById('addInvColor') || {}).value || '';
        const supplierDisplay = document.getElementById('addInvSupplierDisplay');
        const supplierHidden = document.getElementById('addInvSupplier');
        if (!carModel || !partName) {
            if (supplierDisplay) supplierDisplay.innerHTML = '<span style="color:var(--text-muted);font-size:0.85rem;">사출명 선택 시 자동 표시</span>';
            if (supplierHidden) supplierHidden.value = '';
            _updateInboundInspWarn();
            return;
        }
        const material = _findInjectionMaterial(carModel, partName, color)
            || (Storage.getAll(DB.STORES.INJECTION_MATERIALS) || []).find(function (m) {
                return m.carModel === carModel && m.injPartName === partName;
            });
        const supplierText = (material && material.supplier) ? material.supplier : '-';
        if (supplierDisplay) {
            supplierDisplay.innerHTML = '<strong style="color:var(--text-primary);">' + supplierText + '</strong>';
        }
        if (supplierHidden) supplierHidden.value = supplierText;
        _updateInboundInspWarn();
    }

    /** 외부 주처 사출자재만 수입검사 대상 (사내 생산 입고는 정상 경로) */
    function _requiresIncomingInspection(carModel, partName, color, recordSupplier) {
        if (_isInternalSupplier(recordSupplier)) return false;
        const car = String(carModel || '').trim();
        const part = String(partName || '').trim();
        const col = String(color || '').trim();
        if (!car || !part) return false;
        const mat = _findInjectionMaterial(car, part, col);
        if (mat) {
            if (_isInternalSupplier(mat.supplier)) return false;
            if (String(mat.supplier || '').trim() && String(mat.supplier || '').trim() !== '-') return true;
        }
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        let candidates = materials.filter(function (m) {
            return String(m.carModel || '').trim() === car
                && String(m.injPartName || m.partName || '').trim() === part;
        });
        if (col) {
            const byColor = candidates.filter(function (m) {
                const mc = String(m.injColor || m.color || '').trim();
                return !mc || mc === col;
            });
            if (byColor.length) candidates = byColor;
        }
        if (!candidates.length) {
            const supplier = String(recordSupplier || '').trim();
            return supplier !== '' && supplier !== '-' && !_isInternalSupplier(supplier);
        }
        if (candidates.every(function (m) { return _isInternalSupplier(m.supplier); })) return false;
        if (candidates.every(function (m) {
            const s = String(m.supplier || '').trim();
            return s && s !== '-' && !_isInternalSupplier(s);
        })) return true;
        return false;
    }

    function _isProductMasterName(carModel, partName) {
        const target = (partName || '').trim();
        if (!target) return false;
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        return products.some(p => {
            const productName = ((p.partName || p.name || '') + '').trim();
            return productName === target && (!carModel || !p.carModel || p.carModel === carModel);
        });
    }

    function _isAdminUser() {
        if (typeof AuthModule === 'undefined' || !AuthModule.getCurrentUser) return false;
        const user = AuthModule.getCurrentUser();
        if (!user) return false;
        if (user.role === 'admin') return true;
        if (Array.isArray(user.roles) && user.roles.indexOf('admin') >= 0) return true;
        return false;
    }

    function _canManageStockData() {
        if (_isAdminUser()) return true;
        try {
            if (typeof AuthModule !== 'undefined' && typeof AuthModule.canWritePage === 'function') {
                return AuthModule.canWritePage('injection-warehouse');
            }
        } catch (e) { /* 무시 */ }
        return false;
    }

    /** DB에 BK 등 별칭 컬러 입출고가 있으면 타일에 별도 행으로 노출 */
    function _injectAliasOrphanTiles(mergedMap, materials, data) {
        const inv = data || Storage.getAll(STORE) || [];
        const mats = materials || Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const seen = new Set();

        inv.forEach(function(d) {
            if (!_isAliasOnlyMismatch(d, mats)) return;
            const carModel = _normKeyStr(d.carModel);
            const partName = _normKeyStr(d.partName);
            const color = _normKeyStr(d.color);
            if (!partName || !color) return;
            const key = `${carModel}||${partName}||${color}`;
            if (seen.has(key)) return;
            seen.add(key);

            const records = inv.filter(function(r) {
                return _normKeyStr(r.carModel) === carModel &&
                    _normKeyStr(r.partName) === partName &&
                    _normKeyStr(r.color) === color;
            });
            const mat = _findInjectionMaterial(carModel, partName, color);
            const bal = InvCalc.lotBalances(_recordsForStockCalc(records));
            mergedMap[key] = {
                carModel: carModel,
                partName: partName,
                color: color,
                stock: bal.total,
                unmatched: bal.unmatched || 0,
                price: Number(mat ? mat.unitPrice : 0) || 0,
                isAliasOrphan: true
            };
        });
    }

    // 사출 LOT 수량 보정 권한: "수량 보정"(adjust) 또는 입력(write) 보유자.
    // 물류작업자는 입력 없이 수량 보정만 갖는 경우가 많으므로 adjust를 우선 인정한다.
    function _canEditWarehouseLot() {
        try {
            if (_isAdminUser()) return true;
            if (typeof AuthModule !== 'undefined') {
                if (typeof AuthModule.canAdjustPage === 'function') {
                    if (AuthModule.canAdjustPage('injection-warehouse') ||
                        AuthModule.canAdjustPage('warehouse-overview')) return true;
                }
                if (typeof AuthModule.canWritePage === 'function') {
                    if (AuthModule.canWritePage('injection-warehouse')) return true;
                }
            }
        } catch (e) { /* 무시 */ }
        return false;
    }

    function _requireBulkAdmin(onPass) {
        if (_canManageStockData()) {
            onPass();
            return;
        }
        const user = typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser ? AuthModule.getCurrentUser() : null;
        if (!user && typeof AuthModule !== 'undefined' && AuthModule.showLoginModal) {
            AuthModule.showLoginModal(function() { _requireBulkAdmin(onPass); });
            return;
        }
        UIUtils.toast('사출 창고 입력 권한이 있는 사용자만 일괄 등록·수정할 수 있습니다.', 'warning');
    }

    function _canEditReservedPlan() {
        if (_isAdminUser()) return true;
        try {
            if (typeof AuthModule !== 'undefined' && typeof AuthModule.canWritePage === 'function') {
                return AuthModule.canWritePage('production-plan') || AuthModule.canWritePage('injection-warehouse');
            }
        } catch (e) { /* 무시 */ }
        return false;
    }

    function openBulkPasteModal() {
        _requireBulkAdmin(_showBulkPasteModal);
    }

    function _showBulkPasteModal() {
        window._injBulkRows = [];
        UIUtils.showModal('사출 창고 재고 일괄 등록/수정', `
            <div style="background:var(--bg-secondary);border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:0.84rem;line-height:1.7;">
                <div style="font-weight:700;margin-bottom:4px;">엑셀 표를 그대로 복사해 붙여넣으세요.</div>
                <div style="color:var(--text-secondary);">
                    권장 양식은 <strong>첫 줄: 차종 + 컬러</strong>, <strong>아래 줄: 품명 + 컬러별 현재고</strong>입니다.
                    빈 칸은 무시하고, <strong>-</strong>는 0 재고로 인식합니다.
                    단순 표는 <strong>차종, 품명, 컬러, 수량</strong> 헤더로 붙여넣으면 됩니다.
                </div>
                <div style="margin-top:8px;padding:8px 10px;background:var(--bg-primary);border:1px solid var(--border);border-radius:6px;font-family:Consolas,monospace;font-size:0.78rem;line-height:1.45;color:var(--text-secondary);">
                    GOLF-7&nbsp;&nbsp;&nbsp;&nbsp;WHITE&nbsp;&nbsp;&nbsp;&nbsp;GRAY<br>
                    DOOR KNOB&nbsp;&nbsp;6,600&nbsp;&nbsp;&nbsp;&nbsp;5,400<br>
                    REAR KNOB&nbsp;&nbsp;5,700&nbsp;&nbsp;&nbsp;&nbsp;6,000
                </div>
            </div>
            <textarea id="injBulkPasteText" class="form-textarea" rows="9"
                placeholder="엑셀 범위 선택 → Ctrl+C → 여기에 Ctrl+V"
                style="font-family:Consolas,monospace;font-size:0.82rem;resize:vertical;"
                oninput="InjectionWarehouseModule.handleBulkPasteInput()"></textarea>
            <div style="display:flex;gap:14px;align-items:center;margin:10px 0 12px;">
                <label style="display:flex;align-items:center;gap:7px;font-size:0.86rem;cursor:pointer;">
                    <input type="checkbox" id="injBulkCreateMaterial">
                    사출자재 마스터에 없는 품목 자동 생성
                </label>
                <span style="color:var(--text-muted);font-size:0.78rem;">제품명은 사출자재로 자동 생성되지 않습니다. 저장은 현재고가 목표 수량이 되도록 차이만 보정합니다.</span>
            </div>
            <div id="injBulkPreview"></div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" id="injBulkConfirmBtn" style="display:none;"
                onclick="InjectionWarehouseModule.confirmBulkPaste()">
                <span class="material-symbols-outlined">save</span> 일괄 반영
            </button>
        `, 'xl');
    }

    function handleBulkPasteInput() {
        const text = (document.getElementById('injBulkPasteText') || {}).value || '';
        const rows = _parseBulkPasteText(text);
        window._injBulkRows = rows;
        _renderBulkPreview();
    }

    function _renderBulkPreview() {
        const box = document.getElementById('injBulkPreview');
        const btn = document.getElementById('injBulkConfirmBtn');
        if (!box || !btn) return;

        const rows = window._injBulkRows || [];
        if (!rows.length) {
            box.innerHTML = '<div style="padding:14px;color:var(--text-muted);border:1px dashed var(--border);border-radius:8px;text-align:center;">인식된 재고 데이터가 없습니다.</div>';
            btn.style.display = 'none';
            return;
        }

        const currentMap = _getCurrentStockMap();
        let changed = 0;
        const tableRows = rows.map((r, idx) => {
            const key = `${r.carModel}||${r.partName}||${r.color || ''}`;
            const current = (currentMap[key] || {}).stock || 0;
            const diff = r.quantity - current;
            if (diff !== 0) changed++;
            const diffColor = diff > 0 ? 'var(--accent-green)' : diff < 0 ? 'var(--accent-red)' : 'var(--text-muted)';
            const diffLabel = diff > 0 ? `+${UIUtils.formatNumber(diff)}` : UIUtils.formatNumber(diff);
            return `
                <tr>
                    <td><input class="form-input inj-bulk-cell" value="${_escapeHtml(r.carModel)}" data-idx="${idx}" data-field="carModel"></td>
                    <td><input class="form-input inj-bulk-cell" value="${_escapeHtml(r.partName)}" data-idx="${idx}" data-field="partName"></td>
                    <td><input class="form-input inj-bulk-cell" value="${_escapeHtml(r.color)}" data-idx="${idx}" data-field="color"></td>
                    <td style="text-align:right;color:var(--text-muted);">${UIUtils.formatNumber(current)}</td>
                    <td><input type="number" min="0" class="form-input inj-bulk-cell" value="${r.quantity}" data-idx="${idx}" data-field="quantity" style="text-align:right;"></td>
                    <td style="text-align:right;font-weight:700;color:${diffColor};">${diffLabel}</td>
                    <td style="text-align:center;">
                        <button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.removeBulkPreviewRow(${idx})">제외</button>
                    </td>
                </tr>`;
        }).join('');

        box.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:0.85rem;">
                <span>인식 <strong>${rows.length}건</strong> / 보정 필요 <strong>${changed}건</strong></span>
                <span style="color:var(--text-muted);font-size:0.78rem;">미리보기 값은 바로 수정할 수 있습니다.</span>
            </div>
            <div class="data-table-wrapper" style="max-height:320px;overflow:auto;border:1px solid var(--border);border-radius:8px;">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th style="min-width:110px;">차종</th>
                            <th style="min-width:180px;">품명</th>
                            <th style="min-width:100px;">컬러</th>
                            <th style="text-align:right;">현재고</th>
                            <th style="min-width:110px;text-align:right;">목표수량</th>
                            <th style="text-align:right;">보정</th>
                            <th style="text-align:center;">작업</th>
                        </tr>
                    </thead>
                    <tbody>${tableRows}</tbody>
                </table>
            </div>`;
        box.querySelectorAll('.inj-bulk-cell').forEach(input => {
            input.addEventListener('input', function() {
                const idx = Number(this.dataset.idx);
                const field = this.dataset.field;
                if (!window._injBulkRows || !window._injBulkRows[idx]) return;
                window._injBulkRows[idx][field] = field === 'quantity'
                    ? Math.max(0, Math.round(Number(this.value) || 0))
                    : _normalizeText(this.value);
            });
            input.addEventListener('change', _renderBulkPreview);
        });
        btn.style.display = '';
    }

    function removeBulkPreviewRow(idx) {
        if (!window._injBulkRows) return;
        window._injBulkRows.splice(idx, 1);
        _renderBulkPreview();
    }

    async function confirmBulkPaste() {
        if (!_canManageStockData()) {
            UIUtils.toast('사출 창고 입력 권한이 있는 사용자만 일괄 등록·수정할 수 있습니다.', 'warning');
            return;
        }

        const rows = (window._injBulkRows || [])
            .map(r => ({
                carModel: _normalizeText(r.carModel),
                partName: _normalizeText(r.partName),
                color: _normalizeText(r.color),
                quantity: Math.max(0, Math.round(Number(r.quantity) || 0))
            }))
            .filter(r => r.carModel && r.partName);

        if (!rows.length) {
            UIUtils.toast('반영할 데이터가 없습니다.', 'warning');
            return;
        }

        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        rows.forEach(function(row) {
            row.color = _resolveMasterColor(row.carModel, row.partName, row.color, materials);
        });

        const createMissing = !!document.getElementById('injBulkCreateMaterial')?.checked;
        const productNameRows = rows.filter(row => !_findInjectionMaterial(row.carModel, row.partName, row.color) && _isProductMasterName(row.carModel, row.partName));
        if (productNameRows.length) {
            UIUtils.toast(`제품명으로 보이는 품목은 사출자재로 자동 생성할 수 없습니다: ${productNameRows.slice(0, 3).map(r => r.partName).join(', ')}`, 'error');
            return;
        }
        const currentMap = _getCurrentStockMap();
        const today = UIUtils.today ? UIUtils.today() : new Date().toISOString().slice(0, 10);
        const nowTime = new Date().toTimeString().slice(0, 5);
        // 'RST' 접두사 필수 — 순수 YYMMDD LOT은 같은 날짜의 진짜 생산 LOT과 형식이 겹쳐
        // (실사례: 260526/260615 배치가 무관한 수십 품목에 뒤섞이고, 이후 근거 레코드가 지워지면
        // 미차감(과다출고)만 영구히 남음) 반드시 구분되는 코드를 쓴다. RST\d+ 는 _isValidLotFormat()에서
        // 이미 "생산 LOT과 무관한 별도 용도"로 인정하는 형식이라 LOT 형식 오류로도 잡히지 않는다.
        const lotNo = 'RST' + today.slice(2).replace(/-/g, '') + nowTime.replace(':', '');
        let materialAdded = 0;
        let adjusted = 0;

        try {
            for (const row of rows) {
                let material = _findInjectionMaterial(row.carModel, row.partName, row.color);
                if (!material && createMissing) {
                    material = await Storage.add(DB.STORES.INJECTION_MATERIALS, {
                        carModel: row.carModel,
                        supplier: '',
                        injPartName: row.partName,
                        injColor: row.color,
                        unitPrice: 0,
                        unit: 'EA',
                        itemType: '사출품',
                        source: '사출 창고 재고 일괄 등록'
                    });
                    materialAdded++;
                }

                const key = `${row.carModel}||${row.partName}||${row.color || ''}`;
                const current = (currentMap[key] || {}).stock || 0;
                const diff = row.quantity - current;
                if (diff === 0) continue;

                await _addInventoryRecord({
                    date: `${today} ${nowTime}`,
                    type: diff > 0 ? '입고' : '출고',
                    carModel: row.carModel,
                    partName: row.partName,
                    color: row.color,
                    supplier: material ? (material.supplier || '') : '',
                    lots: [{ lotNo, qty: Math.abs(diff) }],
                    lotNo,
                    quantity: Math.abs(diff),
                    unit: 'EA',
                    source: `일괄 현재고 보정 (목표 ${row.quantity.toLocaleString()} EA)`,
                    injMaterialId: material ? material.id : undefined,
                    ..._actorFieldsForRecord(diff > 0 ? '입고' : '출고')
                });
                adjusted++;
            }

            UIUtils.closeModal();
            UIUtils.toast(`재고 보정 ${adjusted}건 완료${materialAdded ? ` / 사출자재 ${materialAdded}건 생성` : ''}`, 'success');
            loadData();
        } catch (e) {
            console.error('사출 창고 재고 일괄 반영 실패:', e);
            UIUtils.toast('일괄 반영 실패: ' + e.message, 'error');
        }
    }

    // ── 재고실사 (품목·LOT별 장부수량 vs 실사수량 일괄 대조 → 보정 + 현재고 확정) ──
    // "수량 보정"(LOT별)과 "현재고 확정"을 한 화면·한 흐름으로 묶은 도구.
    // 원본 입·출고 기록은 건드리지 않고 차이만큼 보정 레코드를 추가한 뒤,
    // 그 품목만 현재고 확정(기준점)까지 이어서 처리한다 — 두 안전장치(중복보정 감지는
    // 사유 필수 + 저장 전 검토 요약으로 대체) 원칙은 개별 LOT 보정 도구와 동일하다.
    /** 차종 정렬 순위 — 양산품(또는 구분 미지정) 차종이 먼저, A/S품만 있는 차종은 뒤로 */
    function _carModelSortRank(carModel) {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const types = new Set();
        products.filter(function (p) { return UIUtils.sameCarModel(p.carModel, carModel); }).forEach(function (p) { if (p.itemType) types.add(p.itemType); });
        materials.filter(function (m) { return UIUtils.sameCarModel(m.carModel, carModel); }).forEach(function (m) { if (m.itemType) types.add(m.itemType); });
        if (!types.size) return 0; // 구분 정보 없음 → 양산 그룹 취급
        // PRODUCTS.itemType은 'A/S품', INJECTION_MATERIALS.itemType은 'A/S'로 표기가 달라 정규화 후 비교한다
        const hasNonAs = [...types].some(function (t) { return _shortItemType(t) !== 'A/S'; });
        return hasNonAs ? 0 : 1; // 0=양산(또는 혼합), 1=A/S품 전용
    }

    // ── 수량 정정 입고 ──────────────────────────────────────────────
    // 포장 수량 오기(예: 박스 1,000×5 표기인데 실제 8,000)처럼 이미 입고·출고·생산까지 끝난 LOT의
    // 실제 수량이 나중에 더 많은 것으로 확인된 경우. 수입검사·기존 입고·출고 기록은 건드리지 않고
    // 오늘 날짜로 같은 LOT에 차이만큼 +입고를 한 건 추가한다. 수입검사와 연결하지 않으므로(inspId 없음)
    // "수입검사 없는 입고"·초과 입고 점검에는 걸리지 않고, 이력에는 '수량 정정 입고'로 표시된다.
    const QTY_CORRECTION_REASONS = ['포장 수량 오기', '카운터 오류', '검수 수량 착오', '기타'];

    function _isQtyCorrectionRecord(d) {
        return !!(d && (d.isQtyCorrection || /수량 정정 입고/.test(String(d.source || ''))));
    }

    /** 정정 대상이 될 수 있는 입고 LOT 목록 — 품목·LOT별 입고 합계(정정 입고 포함), 최근 입고순 */
    function _qtyCorrectionLotRows() {
        const map = {};
        (Storage.getAll(STORE) || []).forEach(function (d) {
            if (!d || d.type !== '입고') return;
            if (_isStockBaselineRecord(d) || _isStockErrorResetRecord(d) || _isUnmatchedActionRecord(d)) return;
            if (_isStockCountAdjustmentRecord(d) || _isSiteReturnInbound(d)) return;
            _inboundLotList(d).forEach(function (l) {
                if (!l.lotNo || l.lotNo === '무표기' || !(l.qty > 0)) return;
                const key = [d.carModel || '', d.partName || '', d.color || '', l.lotNo].join('||');
                const g = map[key] || (map[key] = {
                    carModel: d.carModel || '', partName: d.partName || '', color: d.color || '',
                    supplier: d.supplier || '', lotNo: l.lotNo, qty: 0, date: '', inspId: ''
                });
                g.qty += l.qty;
                const day = String(d.date || '').slice(0, 10);
                if (day > g.date) g.date = day;
                if (d.inspId && !g.inspId) g.inspId = String(d.inspId);
            });
        });
        return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) {
            return (b.date || '').localeCompare(a.date || '') || a.lotNo.localeCompare(b.lotNo);
        });
    }

    function openQtyCorrectionModal(prefill) {
        if (!_canEditWarehouseLot()) {
            UIUtils.toast('수량 보정 권한이 있는 사용자만 수량 정정 입고를 할 수 있습니다.', 'warning');
            return;
        }
        window._injQcRows = _qtyCorrectionLotRows();
        window._injQcPick = -1;
        const filterText = String((prefill && (prefill.lotNo || prefill.partName)) || '').trim();
        UIUtils.showModal('사출 수량 정정 입고', `
            <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.4);border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:0.82rem;line-height:1.6;">
                포장 수량이 잘못 기록되어 이미 출고·생산까지 끝난 LOT의 <strong>실제 수량이 더 많은 경우</strong>에 사용합니다.<br>
                수입검사·기존 입고/출고 기록은 그대로 두고, <strong>오늘 날짜로 차이만큼 +입고</strong>가 한 건 추가됩니다. 사유와 근거는 필수입니다.
            </div>
            <div class="form-group">
                <label class="form-label">정정할 LOT 검색 (차종·품명·컬러·LOT)</label>
                <input type="text" class="form-input" id="injQcFilter" value="${_escapeHtml(filterText)}"
                    placeholder="예: LOT 번호 일부" oninput="InjectionWarehouseModule._qcRenderList()">
            </div>
            <div id="injQcList" style="max-height:210px;overflow:auto;border:1px solid var(--border-color);border-radius:8px;margin-bottom:12px;"></div>
            <div id="injQcForm" style="display:none;">
                <div id="injQcPicked" style="font-size:0.84rem;margin-bottom:10px;padding:8px 10px;background:var(--bg-secondary);border-radius:6px;"></div>
                <div class="form-row">
                    <div class="form-group">
                        <label class="form-label">정정 후 실제 수량 (EA) <span style="color:var(--accent-red);">*</span></label>
                        <input type="number" min="1" class="form-input" id="injQcActual" oninput="InjectionWarehouseModule._qcUpdateDiff()">
                    </div>
                    <div class="form-group">
                        <label class="form-label">정정 입고 수량 (자동)</label>
                        <input type="text" class="form-input" id="injQcDiff" readonly
                            style="background:var(--bg-secondary);color:var(--accent-blue);font-weight:700;">
                    </div>
                </div>
                <div class="form-row">
                    <div class="form-group">
                        <label class="form-label">사유 <span style="color:var(--accent-red);">*</span></label>
                        <select class="form-select" id="injQcReason">
                            <option value="">-- 선택 --</option>
                            ${QTY_CORRECTION_REASONS.map(function (r) { return '<option value="' + r + '">' + r + '</option>'; }).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">근거 <span style="color:var(--accent-red);">*</span></label>
                        <input type="text" class="form-input" id="injQcEvidence" placeholder="예: 도장 후 카운트 8,000 (박스 1,000×5 표기)">
                    </div>
                </div>
            </div>`,
            `<button type="button" class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button type="button" class="btn btn-primary" id="injQcSaveBtn" onclick="InjectionWarehouseModule.saveQtyCorrection()">
                <span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;">add_task</span> 정정 입고</button>`,
            '640px');
        _qcRenderList();
    }

    function _qcRenderList() {
        const box = document.getElementById('injQcList');
        if (!box) return;
        const q = String((document.getElementById('injQcFilter') || {}).value || '').trim().toLowerCase();
        const rows = window._injQcRows || [];
        const shown = [];
        rows.forEach(function (r, i) {
            const hay = [r.carModel, r.partName, r.color, r.lotNo].join(' ').toLowerCase();
            if (!q || hay.indexOf(q) >= 0) shown.push(i);
        });
        const cap = shown.slice(0, 60);
        if (!cap.length) {
            box.innerHTML = '<div style="padding:12px;font-size:0.82rem;color:var(--text-muted);">조건에 맞는 입고 LOT이 없습니다.</div>';
            return;
        }
        const th = 'style="padding:4px 8px;font-size:0.72rem;color:var(--text-muted);text-align:left;white-space:nowrap;position:sticky;top:0;background:var(--bg-primary);"';
        const td = 'style="padding:4px 8px;font-size:0.8rem;white-space:nowrap;"';
        box.innerHTML = '<table style="border-collapse:collapse;width:100%;"><thead><tr>' +
            ['차종', '품명', '컬러', 'LOT', '입고일', '입고 합계'].map(function (h) { return '<th ' + th + '>' + h + '</th>'; }).join('') +
            '</tr></thead><tbody>' +
            cap.map(function (i) {
                const r = rows[i];
                const sel = i === window._injQcPick;
                return '<tr style="cursor:pointer;' + (sel ? 'background:rgba(37,99,235,0.12);' : '') + '" onclick="InjectionWarehouseModule._qcPick(' + i + ')">' +
                    '<td ' + td + '>' + _escapeHtml(r.carModel) + '</td><td ' + td + '>' + _escapeHtml(r.partName) + '</td>' +
                    '<td ' + td + '>' + _escapeHtml(r.color) + '</td><td ' + td + '><strong>' + _escapeHtml(r.lotNo) + '</strong></td>' +
                    '<td ' + td + '>' + _escapeHtml(r.date) + '</td><td ' + td + ' align="right">' + UIUtils.formatNumber(r.qty) + '</td></tr>';
            }).join('') + '</tbody></table>' +
            (shown.length > cap.length ? '<div style="padding:6px 10px;font-size:0.74rem;color:var(--text-muted);">상위 60건만 표시 — 검색어를 더 입력하세요 (' + shown.length + '건)</div>' : '');
    }

    function _qcPick(i) {
        const r = (window._injQcRows || [])[i];
        if (!r) return;
        window._injQcPick = i;
        _qcRenderList();
        const form = document.getElementById('injQcForm');
        if (form) form.style.display = 'block';
        const info = document.getElementById('injQcPicked');
        if (info) {
            info.innerHTML = '<strong>' + _escapeHtml(r.carModel) + ' / ' + _escapeHtml(r.partName) + ' / ' + _escapeHtml(r.color || '-') +
                '</strong> · LOT <strong>' + _escapeHtml(r.lotNo) + '</strong> · 현재 입고 합계 <strong>' + UIUtils.formatNumber(r.qty) + ' EA</strong>';
        }
        const actual = document.getElementById('injQcActual');
        if (actual) { actual.value = ''; actual.focus(); }
        _qcUpdateDiff();
    }

    function _qcUpdateDiff() {
        const r = (window._injQcRows || [])[window._injQcPick];
        const out = document.getElementById('injQcDiff');
        if (!r || !out) return;
        const actual = Number((document.getElementById('injQcActual') || {}).value) || 0;
        const diff = actual - r.qty;
        out.value = actual > 0 ? ((diff > 0 ? '+' : '') + UIUtils.formatNumber(diff) + ' EA') : '';
        out.style.color = diff > 0 ? 'var(--accent-blue)' : '#dc2626';
    }

    async function saveQtyCorrection() {
        const r = (window._injQcRows || [])[window._injQcPick];
        if (!r) { UIUtils.toast('정정할 LOT을 선택하세요.', 'warning'); return; }
        const actual = Math.round(Number((document.getElementById('injQcActual') || {}).value) || 0);
        const diff = actual - r.qty;
        const reason = String((document.getElementById('injQcReason') || {}).value || '').trim();
        const evidence = String((document.getElementById('injQcEvidence') || {}).value || '').trim();
        if (!(actual > 0)) { UIUtils.toast('정정 후 실제 수량을 입력하세요.', 'warning'); return; }
        if (diff <= 0) { UIUtils.toast('정정 후 수량이 현재 입고 합계(' + UIUtils.formatNumber(r.qty) + ' EA)보다 많아야 합니다.', 'warning'); return; }
        if (!reason) { UIUtils.toast('사유를 선택하세요.', 'warning'); return; }
        if (!evidence) { UIUtils.toast('근거를 입력하세요.', 'warning'); return; }
        const actor = _requireInboundActor('수량 정정 입고');
        if (!actor) return;
        const btn = document.getElementById('injQcSaveBtn');
        if (btn) btn.disabled = true;
        try {
            const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
            const material = materials.find(function (m) {
                return m && m.partName === r.partName && (!r.carModel || m.carModel === r.carModel);
            });
            await _addInventoryRecord({
                date: InvCalc.stampFor(UIUtils.today()),
                type: '입고',
                carModel: r.carModel,
                partName: r.partName,
                color: r.color,
                supplier: r.supplier,
                lotNo: r.lotNo,
                lots: [{ lotNo: r.lotNo, qty: diff }],
                quantity: diff,
                unit: 'EA',
                source: '수량 정정 입고',
                isQtyCorrection: true,
                qtyCorrectionReason: reason,
                qtyCorrectionEvidence: evidence,
                qtyCorrectionBefore: r.qty,
                qtyCorrectionAfter: actual,
                refInspId: r.inspId || undefined,
                resetReason: reason,
                note: '[수량 정정] ' + reason + ' · ' + UIUtils.formatNumber(r.qty) + ' → ' + UIUtils.formatNumber(actual) + ' EA · ' + evidence,
                injMaterialId: material ? material.id : undefined,
                ...actor,
                receivedAt: new Date().toISOString()
            });
            UIUtils.closeModal();
            UIUtils.toast('LOT ' + r.lotNo + ' 에 +' + UIUtils.formatNumber(diff) + ' EA 정정 입고했습니다. 이어서 생산출고 → 현장 입고 확인을 진행하세요.', 'success');
            loadData();
        } catch (e) {
            console.error('[InjectionWarehouse] 수량 정정 입고 실패:', e);
            UIUtils.toast('정정 입고 실패: ' + (e && e.message ? e.message : e), 'error');
            if (btn) btn.disabled = false;
        }
    }

    function openStockCountModal() {
        if (!_canEditWarehouseLot()) {
            UIUtils.toast('수량 보정 권한이 있는 사용자만 재고실사를 진행할 수 있습니다.', 'warning');
            return;
        }
        _resetAuthLotQtyCache();
        window._injCountAllRows = _buildStockCountRows();
        window._injCountRows = [];
        window._injCountCurrentCarModel = '';
        const carModels = [...new Set((window._injCountAllRows || []).map(function (g) { return g.carModel; }).filter(Boolean))]
            .sort(function (a, b) {
                return (_carModelSortRank(a) - _carModelSortRank(b)) || a.localeCompare(b, 'ko');
            });

        const _isAdminNow = _isAdminUser();
        UIUtils.showModal('사출 창고 재고실사', `
            <div style="background:var(--bg-secondary);border-radius:8px;padding:12px 14px;margin-bottom:12px;font-size:0.84rem;line-height:1.6;">
                <div style="font-weight:700;margin-bottom:4px;">차종을 먼저 선택한 뒤, 그 차종의 품목·LOT별로 실사한 실제 수량을 입력하세요.</div>
                <div style="color:var(--text-secondary);">
                    값을 바꾸지 않은 행은 그대로 유지됩니다(변경 없음). 저장하면 <strong>차이만큼 보정 기록</strong>이 남습니다.
                    ${_isAdminNow
                        ? `관리자 계정이라 저장 시 <strong>현재고 확정(기준점)</strong>까지 함께 처리됩니다.`
                        : `<strong>현재고 확정(기준점)은 관리자만</strong> 처리합니다 — 지금 저장하면 보정 기록만 남고, 관리자가 품목 상세에서 확인 후 별도로 확정합니다.`}
                    과거 입고·출고 이력은 삭제되지 않고 조회용으로 남습니다.
                </div>
            </div>
            <div style="display:flex;gap:10px;align-items:center;margin-bottom:10px;flex-wrap:wrap;">
                <select class="form-select" id="injCountCarModel" style="max-width:180px;" onchange="InjectionWarehouseModule.onStockCountCarModelChange()">
                    <option value="">차종 선택</option>
                    ${carModels.map(function (c) { return `<option value="${_escapeHtml(c)}">${_escapeHtml(c)}</option>`; }).join('')}
                </select>
                <input type="text" class="form-input" id="injCountSearch" placeholder="품명/컬러/LOT 검색" style="max-width:220px;" oninput="InjectionWarehouseModule.filterStockCountRows()">
                <span id="injCountSummary" style="font-size:0.82rem;color:var(--text-muted);margin-left:auto;">변경사항 없음</span>
            </div>
            <div id="injCountLastDateBar" style="display:none;font-size:0.8rem;color:var(--text-secondary);background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:6px;padding:5px 10px;margin-bottom:8px;">
                <span class="material-symbols-outlined" style="font-size:0.95rem;vertical-align:-3px;margin-right:3px;">event</span><span id="injCountLastDateText"></span>
            </div>
            <div class="data-table-wrapper" style="max-height:420px;overflow:auto;border:1px solid var(--border-color);border-radius:8px;">
                <table class="data-table compact" style="width:100%;font-size:0.82rem;">
                    <thead style="position:sticky;top:0;background:var(--bg-primary);z-index:1;">
                        <tr>
                            <th>차종</th><th>품명</th><th>컬러</th><th>사출 LOT</th>
                            <th style="text-align:right;">장부수량</th>
                            <th style="text-align:right;min-width:100px;">실사수량</th>
                            <th style="text-align:right;">차이</th>
                            <th style="text-align:right;white-space:nowrap;">수입검사 입고<br><span style="font-weight:400;color:var(--text-muted);font-size:0.7rem;">(허용 상한)</span></th>
                        </tr>
                    </thead>
                    <tbody id="injCountBody"></tbody>
                </table>
            </div>
            <div class="form-group" style="margin-top:12px;">
                <label class="form-label">실사 사유/메모 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="injCountReason" class="form-textarea" rows="2" placeholder="예: 2026년 8월 정기 재고실사"></textarea>
            </div>
            ${_buildAdjustNotifyHtml('injCount')}
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" style="background:#0f766e;border-color:#0f766e;" onclick="InjectionWarehouseModule.reviewStockCount()">
                <span class="material-symbols-outlined">fact_check</span> 검토 후 저장
            </button>
        `, 'xl');

        setTimeout(_renderStockCountBody, 30);
    }

    /** 차종 드롭다운 변경 — 입력 중인 미저장 값이 있으면 확인 후 전환 */
    function onStockCountCarModelChange() {
        const sel = document.getElementById('injCountCarModel');
        const newCarModel = sel ? sel.value : '';
        const prevCarModel = window._injCountCurrentCarModel || '';
        if (_hasUnsavedCountChanges()) {
            UIUtils.confirm(
                '입력 중인 실사수량이 아직 저장되지 않았습니다. 차종을 바꾸면 지금까지 입력한 내용이 사라집니다.\n계속할까요?',
                function () { _applyStockCountCarModel(newCarModel); },
                function () { if (sel) sel.value = prevCarModel; }
            );
            return;
        }
        _applyStockCountCarModel(newCarModel);
    }

    function _hasUnsavedCountChanges() {
        let changed = false;
        document.querySelectorAll('#injCountBody tr[data-row]').forEach(function (tr) {
            const book = Number(tr.dataset.book) || 0;
            const qtyInput = tr.querySelector('.inj-count-qty');
            const qty = Math.max(0, Math.round(Number(qtyInput ? qtyInput.value : 0) || 0));
            const isNew = tr.dataset.new === '1';
            if (isNew && qty <= 0) return;
            if (qty !== book) changed = true;
        });
        return changed;
    }

    function _applyStockCountCarModel(carModel) {
        window._injCountCurrentCarModel = carModel;
        window._injCountRows = carModel
            ? (window._injCountAllRows || []).filter(function (g) { return g.carModel === carModel; })
            : [];
        const searchEl = document.getElementById('injCountSearch');
        if (searchEl) searchEl.value = '';
        _renderCountLastDateBar(carModel);
        _renderStockCountBody();
    }

    /** 선택한 차종의 직전 재고실사일 — 이전 세션의 보정/현재고 확정 기록 중 가장 최근 날짜 */
    function _lastStockCountDate(carModel) {
        if (!carModel) return '';
        const rows = Storage.getAll(STORE) || [];
        let latest = '';
        rows.forEach(function (r) {
            if (r.carModel !== carModel) return;
            if (!r.isStockCountAdjustment && !r.isStockBaseline) return;
            const d = String(r.date || '').slice(0, 10);
            if (d && d > latest) latest = d;
        });
        return latest;
    }

    function _renderCountLastDateBar(carModel) {
        const bar = document.getElementById('injCountLastDateBar');
        const text = document.getElementById('injCountLastDateText');
        if (!bar || !text) return;
        if (!carModel) { bar.style.display = 'none'; return; }
        const lastDate = _lastStockCountDate(carModel);
        text.textContent = lastDate ? `직전 실사일: ${lastDate}` : '직전 실사 이력 없음';
        bar.style.display = 'block';
    }

    /** 재고실사 대상 행 구성 — 사출자재 마스터·원장에 등장하는 모든 품목(재고 0 포함)을 그룹핑 */
    function _buildStockCountRows() {
        const stockMap = _calcStockMap();
        return Object.values(stockMap)
            .filter(function (g) { return g.partName; })
            .sort(function (a, b) {
                return (a.carModel || '').localeCompare(b.carModel || '', 'ko')
                    || (a.partName || '').localeCompare(b.partName || '', 'ko')
                    || (a.color || '').localeCompare(b.color || '', 'ko');
            });
    }

    const _INJ_COUNT_TD = 'padding:2px 6px;line-height:1.25;';

    function _renderStockCountBody() {
        const body = document.getElementById('injCountBody');
        if (!body) return;
        const groups = window._injCountRows || [];

        if (!window._injCountCurrentCarModel) {
            body.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-muted);">차종을 선택하면 해당 차종의 품목이 표시됩니다.</td></tr>`;
            _updateCountSummary();
            return;
        }

        let html = '';
        groups.forEach(function (g) {
            const { lots } = _getLotBalancesForProduct(g.carModel, g.partName, g.color);
            const validLots = (lots || []).filter(function (l) {
                return l.lotNo !== InvCalc.UNMATCHED && (Number(l.qty) || 0) > 0;
            });
            const groupAttrs = `data-gcar="${_escapeHtml(g.carModel)}" data-gpart="${_escapeHtml(g.partName)}" data-gcolor="${_escapeHtml(g.color || '')}"`;
            const groupSearch = _escapeHtml((g.carModel + ' ' + g.partName + ' ' + (g.color || '')).toLowerCase());

            if (validLots.length) {
                validLots.forEach(function (l) {
                    html += _countRowHtml(g, { lotNo: l.lotNo, bookQty: Number(l.qty) || 0, date: l.date }, false);
                });
                if (validLots.length > 1) {
                    const bookTotal = validLots.reduce(function (s, l) { return s + (Number(l.qty) || 0); }, 0);
                    html += _subtotalRowHtml(g, bookTotal);
                }
            } else {
                html += `<tr class="inj-count-empty-row" ${groupAttrs} data-search="${groupSearch}" style="border-bottom:2px solid var(--border-color);">
                    <td style="${_INJ_COUNT_TD}">${_escapeHtml(g.carModel)}</td><td style="${_INJ_COUNT_TD}">${_escapeHtml(g.partName)}</td><td style="${_INJ_COUNT_TD}">${_escapeHtml(g.color || '-')}</td>
                    <td colspan="5" style="${_INJ_COUNT_TD}color:var(--text-muted);">재고 0 · 신규 LOT 은 수입검사(입고 대기)로 등록하세요</td>
                </tr>`;
            }
        });

        body.innerHTML = html || `<tr><td colspan="8" style="text-align:center;padding:20px;color:var(--text-muted);">대상 품목이 없습니다.</td></tr>`;
        _updateCountSummary();
    }

    function _countRowHtml(g, l, isNewRow) {
        const car = _escapeHtml(g.carModel), part = _escapeHtml(g.partName), color = _escapeHtml(g.color || '');
        const lotNo = l.lotNo || '';
        const searchKey = _escapeHtml((g.carModel + ' ' + g.partName + ' ' + (g.color || '') + ' ' + lotNo).toLowerCase());
        const bookQty = isNewRow ? 0 : (Number(l.bookQty) || 0);
        const lotCell = isNewRow
            ? `<input type="text" class="form-input inj-count-lot" maxlength="6" placeholder="YYMMDD" style="width:82px;padding:2px 6px;height:24px;font-family:monospace;">`
            : `${_escapeHtml(lotNo)}${l.date ? `<span style="font-size:0.68rem;color:var(--text-muted);margin-left:5px;">${_escapeHtml(String(l.date).slice(0, 10))}</span>` : ''}`;

        // 이 LOT이 수입검사·현장반납으로 정당하게 받은 상한. 실사수량은 이 값을 넘을 수 없다.
        const az = (!isNewRow && !_isSyntheticLot(lotNo)) ? _authorizedLotQty(g.partName, lotNo) : { authorized: 0, hasBasis: false };
        const authCell = az.hasBasis
            ? `<span style="font-family:monospace;">${UIUtils.formatNumber(az.authorized)}</span>`
            : `<span style="color:var(--text-muted);font-size:0.7rem;">상한 미확인</span>`;

        return `<tr data-row="1" data-car="${car}" data-part="${part}" data-color="${color}" data-lot="${_escapeHtml(lotNo)}"
                data-book="${bookQty}" data-new="${isNewRow ? 1 : 0}" data-search="${searchKey}"
                data-authorized="${az.authorized}" data-hasbasis="${az.hasBasis ? 1 : 0}">
            <td style="${_INJ_COUNT_TD}">${car}</td><td style="${_INJ_COUNT_TD}">${part}</td><td style="${_INJ_COUNT_TD}">${color || '-'}</td>
            <td style="${_INJ_COUNT_TD}">${lotCell}</td>
            <td style="${_INJ_COUNT_TD}text-align:right;">${isNewRow ? '0' : UIUtils.formatNumber(bookQty)}</td>
            <td style="${_INJ_COUNT_TD}text-align:right;">
                <input type="number" min="0" class="form-input inj-count-qty" value="${isNewRow ? '' : bookQty}" placeholder="0"
                    style="width:84px;height:24px;padding:2px 6px;text-align:right;" oninput="InjectionWarehouseModule._onCountQtyInput(this)">
                <div class="inj-count-lothint" style="font-size:0.66rem;color:var(--text-muted);margin-top:1px;text-align:right;"></div>
            </td>
            <td style="${_INJ_COUNT_TD}text-align:right;" class="inj-count-diff">${isNewRow ? '' : '0'}</td>
            <td style="${_INJ_COUNT_TD}text-align:right;">${authCell}</td>
        </tr>`;
    }

    /** 품목의 LOT이 2개 이상일 때 붙는 장부/실사 합계 행 — 실사수량 합계·차이 합계는 실시간 갱신 */
    function _subtotalRowHtml(g, bookTotal) {
        const car = _escapeHtml(g.carModel), part = _escapeHtml(g.partName), color = _escapeHtml(g.color || '');
        const groupSearch = _escapeHtml((g.carModel + ' ' + g.partName + ' ' + (g.color || '')).toLowerCase());
        return `<tr class="inj-count-subtotal" data-car="${car}" data-part="${part}" data-color="${color}" data-search="${groupSearch}"
                style="background:var(--bg-tertiary);border-top:1px solid var(--border-color);">
            <td colspan="4" style="${_INJ_COUNT_TD}text-align:right;color:var(--text-muted);">합계</td>
            <td style="${_INJ_COUNT_TD}text-align:right;font-weight:700;">${UIUtils.formatNumber(bookTotal)}</td>
            <td style="${_INJ_COUNT_TD}text-align:right;font-weight:700;" class="inj-count-subtotal-qty">${UIUtils.formatNumber(bookTotal)}</td>
            <td style="${_INJ_COUNT_TD}text-align:right;font-weight:700;" class="inj-count-subtotal-diff">0</td>
            <td style="${_INJ_COUNT_TD}"></td>
        </tr>`;
    }

    function _addCountLotRow(btn) {
        // 재고실사로는 신규 LOT을 만들 수 없다. LOT·수량은 수입검사에서 확정 후 입고된다.
        // (호출 지점은 제거됐고, 회귀 시 무해하게 실패하도록 가드만 남긴다.)
        UIUtils.toast('신규 LOT 은 수입검사(입고 대기)로 등록하세요. 재고실사는 기존 LOT 수량 보정 전용입니다.', 'warning');
        return;
        // eslint-disable-next-line no-unreachable
        const tr = btn.closest('tr');
        if (!tr) return;
        const g = { carModel: tr.dataset.gcar || '', partName: tr.dataset.gpart || '', color: tr.dataset.gcolor || '' };

        // 재고 0(안내) 행이 아직 남아있으면 새 행을 추가하지 않고 그 자리를 바로 입력 행으로 전환
        // — 차종/품명/컬러가 두 줄에 중복 표시되는 것을 막는다
        const body = document.getElementById('injCountBody');
        let emptyRow = null;
        if (body) {
            body.querySelectorAll('tr.inj-count-empty-row').forEach(function (r) {
                if (r.dataset.gcar === g.carModel && r.dataset.gpart === g.partName && r.dataset.gcolor === (g.color || '')) {
                    emptyRow = r;
                }
            });
        }
        if (emptyRow) {
            emptyRow.outerHTML = _countRowHtml(g, { lotNo: '', bookQty: 0 }, true);
        } else {
            tr.insertAdjacentHTML('beforebegin', _countRowHtml(g, { lotNo: '', bookQty: 0 }, true));
        }

        // LOT이 2개 이상이 됐는데 합계 행이 아직 없으면 새로 추가
        if (body) {
            let count = 0, bookSum = 0, hasSubtotal = false;
            body.querySelectorAll('tr').forEach(function (r) {
                const sameGroup = r.dataset.car === g.carModel && r.dataset.part === g.partName && r.dataset.color === (g.color || '');
                if (!sameGroup) return;
                if (r.classList.contains('inj-count-subtotal')) { hasSubtotal = true; return; }
                if (r.dataset.row) { count++; bookSum += Number(r.dataset.book) || 0; }
            });
            if (count >= 2 && !hasSubtotal) {
                tr.insertAdjacentHTML('beforebegin', _subtotalRowHtml(g, bookSum));
            }
        }
        _applyCountSearchFilter();
        _updateGroupSubtotal(g.carModel, g.partName, g.color || '');
    }

    function filterStockCountRows() {
        _applyCountSearchFilter();
    }

    function _applyCountSearchFilter() {
        const q = ((document.getElementById('injCountSearch') || {}).value || '').trim().toLowerCase();
        document.querySelectorAll('#injCountBody tr').forEach(function (tr) {
            const key = tr.dataset.search || '';
            tr.style.display = (!q || key.indexOf(q) >= 0) ? '' : 'none';
        });
    }

    /** LOT 여러 개인 품목의 합계 행(장부/실사/차이 합계)을 실시간으로 갱신 */
    function _updateGroupSubtotal(car, part, color) {
        const body = document.getElementById('injCountBody');
        if (!body) return;
        let subtotalRow = null, bookSum = 0, qtySum = 0;
        body.querySelectorAll('tr').forEach(function (r) {
            const sameGroup = r.dataset.car === car && r.dataset.part === part && r.dataset.color === color;
            if (!sameGroup) return;
            if (r.classList.contains('inj-count-subtotal')) { subtotalRow = r; return; }
            if (r.dataset.row) {
                bookSum += Number(r.dataset.book) || 0;
                const qi = r.querySelector('.inj-count-qty');
                qtySum += Math.max(0, Math.round(Number(qi ? qi.value : 0) || 0));
            }
        });
        if (!subtotalRow) return;
        const diffSum = qtySum - bookSum;
        const qtyCell = subtotalRow.querySelector('.inj-count-subtotal-qty');
        const diffCell = subtotalRow.querySelector('.inj-count-subtotal-diff');
        if (qtyCell) qtyCell.textContent = UIUtils.formatNumber(qtySum);
        if (diffCell) {
            diffCell.textContent = diffSum === 0 ? '0' : ((diffSum > 0 ? '+' : '') + UIUtils.formatNumber(diffSum));
            diffCell.style.color = diffSum > 0 ? 'var(--accent-green)' : (diffSum < 0 ? 'var(--accent-red)' : 'var(--text-muted)');
        }
    }

    function _onCountQtyInput(el) {
        const tr = el.closest('tr');
        if (!tr) return;
        const book = Number(tr.dataset.book) || 0;
        const val = Math.max(0, Math.round(Number(el.value) || 0));
        const diff = val - book;
        const diffCell = tr.querySelector('.inj-count-diff');
        if (diffCell) {
            diffCell.textContent = diff === 0 ? '0' : ((diff > 0 ? '+' : '') + UIUtils.formatNumber(diff));
            diffCell.style.color = diff > 0 ? 'var(--accent-green)' : (diff < 0 ? 'var(--accent-red)' : 'var(--text-muted)');
            diffCell.style.fontWeight = diff !== 0 ? '700' : '400';
        }

        // 수입검사 입고량(허용 상한) 초과 시 즉시 경고 표시
        const hasBasis = tr.dataset.hasbasis === '1';
        const authorized = Number(tr.dataset.authorized) || 0;
        const over = hasBasis && val > authorized;
        const hint = tr.querySelector('.inj-count-lothint');
        el.style.borderColor = over ? 'var(--accent-red)' : '';
        el.style.background = over ? 'rgba(220,38,38,0.06)' : '';
        if (over) {
            tr.dataset.invalid = '1';
            if (hint) { hint.textContent = `수입검사 입고 ${UIUtils.formatNumber(authorized)} 초과`; hint.style.color = 'var(--accent-red)'; }
        } else {
            delete tr.dataset.invalid;
            if (hint) hint.textContent = '';
        }

        _updateGroupSubtotal(tr.dataset.car, tr.dataset.part, tr.dataset.color);
        _updateCountSummary();
    }

    function _updateCountSummary() {
        const el = document.getElementById('injCountSummary');
        if (!el) return;
        let lotCount = 0, totalDiff = 0, overCount = 0;
        const productKeys = new Set();
        document.querySelectorAll('#injCountBody tr[data-row]').forEach(function (tr) {
            const book = Number(tr.dataset.book) || 0;
            const qtyInput = tr.querySelector('.inj-count-qty');
            const qty = Math.max(0, Math.round(Number(qtyInput ? qtyInput.value : 0) || 0));
            const isNew = tr.dataset.new === '1';
            if (isNew && qty <= 0) return;
            if (tr.dataset.invalid === '1') overCount++;
            const diff = qty - book;
            if (diff === 0) return;
            lotCount++;
            totalDiff += diff;
            productKeys.add(`${tr.dataset.car}||${tr.dataset.part}||${tr.dataset.color}`);
        });
        el.textContent = (lotCount
            ? `변경 예정: ${productKeys.size}개 품목 · ${lotCount}개 LOT · 순변화 ${totalDiff > 0 ? '+' : ''}${UIUtils.formatNumber(totalDiff)} EA`
            : '변경사항 없음')
            + (overCount ? ` · ⚠ 수입검사 초과 ${overCount}건 (저장 불가)` : '');
        el.style.color = overCount ? 'var(--accent-red)' : 'var(--text-muted)';
    }

    /** 검토 요약 확인 후 저장 — 실제 반영은 사용자가 요약을 확인하고 한 번 더 확정해야 진행된다 */
    function reviewStockCount() {
        if (!_canEditWarehouseLot()) {
            UIUtils.toast('수량 보정 권한이 있는 사용자만 재고실사를 저장할 수 있습니다.', 'warning');
            return;
        }
        const reasonEl = document.getElementById('injCountReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('실사 사유/메모를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        const body = document.getElementById('injCountBody');
        if (!body) return;
        _resetAuthLotQtyCache();
        const changes = [];
        const lotErrors = [];

        body.querySelectorAll('tr[data-row]').forEach(function (tr) {
            const carModel = tr.dataset.car || '';
            const partName = tr.dataset.part || '';
            const color = tr.dataset.color || '';
            const isNew = tr.dataset.new === '1';
            const bookQty = Number(tr.dataset.book) || 0;
            const qtyInput = tr.querySelector('.inj-count-qty');
            const countQty = Math.max(0, Math.round(Number(qtyInput ? qtyInput.value : 0) || 0));
            let lotNo = tr.dataset.lot || '';

            if (isNew) {
                // 재고실사로는 신규 LOT을 추가할 수 없다 — 수입검사에서 LOT·수량 확정 후 입고된다.
                if (countQty <= 0) return;
                lotErrors.push(`${partName}${color ? ' · ' + color : ''}: 신규 LOT 은 재고실사로 추가할 수 없습니다 — 수입검사(입고 대기)로 등록하세요.`);
                return;
            }

            const diff = countQty - bookQty;
            if (diff === 0) return;

            // 수입검사·현장반납으로 정당하게 받은 상한 초과 차단 (근거가 있을 때만)
            if (!_isSyntheticLot(lotNo)) {
                const az = _authorizedLotQty(partName, lotNo);
                if (az.hasBasis && countQty > az.authorized) {
                    lotErrors.push(
                        `${partName}${color ? ' · ' + color : ''} · LOT ${lotNo}: 실사수량 ${UIUtils.formatNumber(countQty)} > `
                        + `수입검사 입고 ${UIUtils.formatNumber(az.authorized)}. 재고실사로는 수입검사 수량을 초과할 수 없습니다. `
                        + `수량 오류면 수입검사 화면에서 수정하세요.`
                    );
                    return;
                }
            }

            changes.push({ carModel, partName, color, lotNo, bookQty, countQty, diff, isNew });
        });

        if (lotErrors.length) {
            UIUtils.showModal('재고실사 저장 불가',
                `<div style="font-size:0.86rem;line-height:1.7;">
                    <div style="margin-bottom:8px;color:var(--accent-red);font-weight:700;">다음 항목은 저장할 수 없습니다:</div>
                    <ul style="margin:0;padding-left:18px;">${lotErrors.map(function (e) { return '<li>' + _escapeHtml(e) + '</li>'; }).join('')}</ul>
                    <div style="margin-top:10px;color:var(--text-muted);">해당 값을 수정하거나 비운 뒤 다시 저장하세요.</div>
                </div>`,
                `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">확인</button>`);
            return;
        }
        if (!changes.length) {
            UIUtils.toast('변경된 수량이 없습니다.', 'info');
            return;
        }

        // 하향/소멸 경고 — 절반 이상 줄거나 0으로 소멸하는 LOT
        const dropWarn = changes.filter(function (c) {
            return c.bookQty > 0 && (c.countQty === 0 || (c.diff < 0 && Math.abs(c.diff) >= c.bookQty * 0.5));
        });

        const totalDiff = changes.reduce(function (s, c) { return s + c.diff; }, 0);
        const productKeys = new Set(changes.map(function (c) { return `${c.carModel}||${c.partName}||${c.color}`; }));
        const preview = changes.slice(0, 8).map(function (c) {
            return `${c.partName}${c.color ? (' · ' + c.color) : ''} · LOT ${c.lotNo}${c.isNew ? '(신규)' : ''} · `
                + `${UIUtils.formatNumber(c.bookQty)} → ${UIUtils.formatNumber(c.countQty)} (${c.diff > 0 ? '+' : ''}${UIUtils.formatNumber(c.diff)})`;
        }).join('\n');
        const more = changes.length > 8 ? `\n... 외 ${changes.length - 8}건` : '';

        const carModelLabel = changes[0] ? changes[0].carModel : '';
        const confirmTail = _isAdminUser()
            ? '저장하면 보정 기록을 남기고, 보정된 품목의 현재고를 새 기준점(현재고 확정)으로 저장합니다.'
            : '저장하면 보정 기록만 남습니다. 현재고 확정(기준점)은 관리자가 품목 상세에서 별도로 확인 후 진행합니다.';
        const dropBlock = dropWarn.length
            ? `\n\n⚠ 다음 LOT 은 절반 이상 감소하거나 0 으로 소멸합니다:\n`
              + dropWarn.slice(0, 8).map(function (c) {
                  return `  · ${c.partName}${c.color ? ' · ' + c.color : ''} LOT ${c.lotNo} : ${UIUtils.formatNumber(c.bookQty)} → ${UIUtils.formatNumber(c.countQty)}`;
              }).join('\n')
              + (dropWarn.length > 8 ? `\n  ... 외 ${dropWarn.length - 8}건` : '')
            : '';
        UIUtils.confirm(
            `[${carModelLabel}] ${productKeys.size}개 품목 · ${changes.length}개 LOT 보정 예정 (순변화 ${totalDiff > 0 ? '+' : ''}${UIUtils.formatNumber(totalDiff)} EA)\n\n${preview}${more}${dropBlock}\n\n`
            + `${confirmTail}\n계속할까요?`,
            function () { _commitStockCount(changes, reason); }
        );
    }

    async function _commitStockCount(changes, reason) {
        const isAdmin = _isAdminUser();
        const notifyEnabled = !!(document.getElementById('injCountNotifyEnable') || {}).checked;
        const notifyUserIds = Array.from(document.querySelectorAll('.injCount-notify-user:checked'))
            .map(function (el) { return String(el.value || '').trim(); })
            .filter(Boolean);

        // 품목별로 묶어서 순차 처리 — 보정 기록은 담당자든 관리자든 항상 즉시 반영한다.
        // 현재고 확정(기준점)은 관리자만 — 담당자가 저장하면 보정만 남고, 관리자가 품목 상세의
        // "현재고 확정"으로 별도 확인 후 마무리한다(입력·확정 역할 분리, 실수로 잘못된 실사수량이
        // 바로 기준점으로 얼어붙는 것을 막기 위함).
        const byProduct = {};
        const order = [];
        changes.forEach(function (c) {
            const key = `${c.carModel}||${c.partName}||${c.color}`;
            if (!byProduct[key]) {
                byProduct[key] = { carModel: c.carModel, partName: c.partName, color: c.color, items: [] };
                order.push(key);
            }
            byProduct[key].items.push(c);
        });

        const actor = _getResetActorFields();
        const sessionId = 'SC' + Date.now();
        let okProducts = 0, failProducts = 0, lotCount = 0, confirmedProducts = 0;
        const failedNames = [];

        for (const key of order) {
            const g = byProduct[key];
            try {
                const material = _findInjectionMaterial(g.carModel, g.partName, g.color);
                for (const c of g.items) {
                    const adjQty = Math.abs(c.diff);
                    await _addInventoryRecord({
                        date: InvCalc.stampFor(UIUtils.today()),
                        type: c.diff > 0 ? '입고' : '출고',
                        carModel: g.carModel,
                        partName: g.partName,
                        color: g.color || '',
                        supplier: material ? (material.supplier || '') : '',
                        lotNo: c.lotNo,
                        lots: [{ lotNo: c.lotNo, qty: adjQty }],
                        quantity: adjQty,
                        unit: 'EA',
                        source: '재고실사 보정',
                        isStockCountAdjustment: true,
                        stockCountSession: sessionId,
                        resetReason: reason,
                        note: `[재고실사] ${reason} · ${UIUtils.formatNumber(c.bookQty)} → ${UIUtils.formatNumber(c.countQty)} EA`,
                        injMaterialId: material ? material.id : undefined,
                        ..._actorFieldsForRecord(c.diff > 0 ? '입고' : '출고')
                    });
                    lotCount++;
                }

                // 현재고 확정(기준점)은 관리자만 — confirmStockBaseline과 동일한 방식(_buildBaselineLots 공용)
                let baselineQty = null, baselineLotCount = null, baselineClamped = [];
                if (isAdmin) {
                    const built = _buildBaselineLots(g.carModel, g.partName, g.color);
                    const lots = built.lots;
                    const total = built.total;
                    const fullTotal = built.fullTotal;
                    baselineClamped = built.clampedLots || [];
                    if (baselineClamped.length) {
                        console.warn('[재고실사] 기준점 LOT 수량이 수입검사 상한으로 자동 조정됨:', g.partName, baselineClamped);
                    }

                    await _addInventoryRecord({
                        date: InvCalc.stampFor(UIUtils.today()),
                        type: '기준재고',
                        carModel: g.carModel,
                        partName: g.partName,
                        color: g.color || '',
                        supplier: material ? (material.supplier || '') : '',
                        lots: lots,
                        lotNo: lots.length ? lots[0].lotNo : '',
                        quantity: total,
                        unit: 'EA',
                        source: '현재고 확정',
                        baselineAction: 'stock_baseline',
                        isStockBaseline: true,
                        baselineReason: `재고실사: ${reason}`,
                        stockCountSession: sessionId,
                        note: `[현재고 확정] 재고실사(${reason}) · ${UIUtils.formatNumber(total)} EA · LOT ${lots.length}개`,
                        injMaterialId: material ? material.id : undefined,
                        stockBeforeFullHistory: fullTotal,
                        stockAfterTarget: total,
                        ...actor
                    });
                    baselineQty = total;
                    baselineLotCount = lots.length;
                    confirmedProducts++;
                }

                await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                    id: Storage.generateId(),
                    type: 'injection_inventory_stock_count',
                    typeLabel: '사출 창고 재고실사 보정' + (isAdmin ? ' (현재고 확정 포함)' : ' (확정 대기)'),
                    deletedAt: actor.resetAt || new Date().toISOString(),
                    deletedBy: actor.resetBy || '',
                    reason: reason,
                    originalData: {
                        carModel: g.carModel, partName: g.partName, color: g.color || '',
                        items: g.items, baselineQty: baselineQty, lotCount: baselineLotCount,
                        sessionId: sessionId, confirmed: isAdmin,
                        clampedToInspection: baselineClamped
                    },
                    summary: `${g.carModel} / ${g.partName} ${g.color || ''} / 실사 보정 ${g.items.length}건`
                        + (isAdmin ? ` · 확정 ${UIUtils.formatNumber(baselineQty)} EA` : ' · 확정 대기(관리자 필요)')
                });

                okProducts++;
            } catch (e) {
                console.error('[재고실사] 보정 실패:', g, e);
                failProducts++;
                failedNames.push(`${g.partName}${g.color ? ' · ' + g.color : ''}`);
            }
        }

        if (notifyEnabled && notifyUserIds.length && typeof AuthModule !== 'undefined' && typeof AuthModule.sendInternalMessage === 'function') {
            try {
                notifyUserIds.forEach(function (userId) {
                    AuthModule.sendInternalMessage({
                        targetType: 'user',
                        targetId: userId,
                        title: '사출창고 재고실사 반영 알림',
                        body: `품목 ${okProducts}건 보정 완료${isAdmin ? ' (현재고 확정 포함)' : ' — 현재고 확정은 관리자 확인 필요'}`
                            + `${failProducts ? ` · 실패 ${failProducts}건` : ''}\n사유: ${reason}`,
                        category: 'injection-warehouse',
                        priority: 'high'
                    });
                });
            } catch (e) { console.warn('[InjectionWarehouseModule] 재고실사 알림 실패:', e); }
            if (typeof AuthModule.saveProdNotifyRecipients === 'function') {
                AuthModule.saveProdNotifyRecipients(notifyUserIds);
            }
        }

        UIUtils.closeModal();
        if (failProducts > 0) {
            UIUtils.toast(`재고실사 일부 실패 — 완료 ${okProducts}건 / 실패 ${failProducts}건 (${failedNames.slice(0, 3).join(', ')})`, 'warning');
        } else if (isAdmin) {
            UIUtils.toast(`재고실사 완료 — ${confirmedProducts}개 품목 · ${lotCount}개 LOT 보정 및 현재고 확정`, 'success');
        } else {
            UIUtils.toast(`재고실사 보정 저장 완료 — ${okProducts}개 품목 · ${lotCount}개 LOT. 현재고 확정은 관리자가 품목 상세에서 별도로 진행해야 합니다.`, 'success');
        }
        loadData();
    }

    function _yymmddLotError(value) {
        const val = String(value == null ? '' : value).trim();
        // RST 접두사(재고 오류 초기화가 _autoResetLot()로 자동 생성)는 실물 LOT이 아니므로
        // YYMMDD 형식·날짜 유효성 검사 대상이 아니다 — _isValidLotFormat()과 동일 기준.
        if (/^RST\d+$/i.test(val)) return null;
        if (!/^\d{6}$/.test(val)) return 'LOT번호는 YYMMDD 형식(6자리 숫자)으로 입력하세요.';
        const mm = parseInt(val.slice(2, 4), 10);
        const dd = parseInt(val.slice(4, 6), 10);
        const yyNum = parseInt(val.slice(0, 2), 10);
        const fullYear = yyNum >= 50 ? 1900 + yyNum : 2000 + yyNum;
        const inputDate = new Date(fullYear, mm - 1, dd);
        if (inputDate.getFullYear() !== fullYear || inputDate.getMonth() !== mm - 1 || inputDate.getDate() !== dd) {
            return '유효하지 않은 날짜입니다. YYMMDD 형식으로 입력하세요.';
        }
        const today = new Date();
        today.setHours(23, 59, 59, 999);
        if (inputDate > today) return '오늘 이후(미래)의 날짜는 LOT로 사용할 수 없습니다.';
        return null;
    }

    async function _applyStockErrorCorrection(carModel, partName, color, reason, targetQty, lotNo) {
        const target = Math.max(0, Math.round(Number(targetQty) || 0));
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const resolvedColor = _resolveMasterColor(carModel, partName, color, materials);
        const productItems = _recordsForStockCalc(_filterProductRecords(carModel, partName, resolvedColor));
        const balance = InvCalc.lotBalances(productItems);
        const current = balance.total;
        if (current >= 0) return { skipped: true, reason: 'not_negative' };

        const diff = target - current;
        if (diff === 0) return { skipped: true, reason: 'no_change' };

        const lotErr = _yymmddLotError(lotNo);
        if (lotErr) throw new Error(lotErr);
        const normalizedLot = String(lotNo).trim();

        const material = _findInjectionMaterial(carModel, partName, color);
        const resetActor = _getResetActorFields();
        const record = {
            date: InvCalc.stampFor(UIUtils.today()),
            type: '입고',
            carModel: carModel,
            partName: partName,
            color: resolvedColor || color || '',
            supplier: material ? (material.supplier || '') : '',
            lots: [{ lotNo: normalizedLot, qty: Math.abs(diff) }],
            lotNo: normalizedLot,
            quantity: Math.abs(diff),
            unit: 'EA',
            source: '재고 오류 초기화',
            resetAction: 'stock_error_reset',
            resetReason: reason || '',
            note: `[재고 오류 초기화] ${reason || '사유 미기재'} · ${UIUtils.formatNumber(current)} EA → ${UIUtils.formatNumber(target)} EA`,
            injMaterialId: material ? material.id : undefined,
            isStockErrorReset: true,
            stockBefore: current,
            stockAfterTarget: target,
            unmatchedBefore: balance.unmatched || 0,
            ...resetActor
        };
        const added = await _addInventoryRecord(record);

        await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
            id: Storage.generateId(),
            type: 'injection_inventory_reset',
            typeLabel: '사출 창고 재고 오류 초기화',
            deletedAt: resetActor.resetAt,
            deletedBy: resetActor.resetBy,
            reason: reason,
            originalId: added && added.id ? added.id : undefined,
            originalData: {
                carModel: carModel,
                partName: partName,
                color: color || '',
                beforeStock: current,
                targetStock: target,
                correctionQty: Math.abs(diff),
                correctionType: record.type,
                unmatchedBefore: balance.unmatched || 0,
                stockAfter: record.stockAfter,
                correctionRecord: record
            },
            summary: `${carModel} / ${partName} ${color || ''} / ${UIUtils.formatNumber(current)} → ${UIUtils.formatNumber(target)} EA`
        });

        return { skipped: false, before: current, after: target, correctionQty: Math.abs(diff) };
    }

    function openConfirmStockBaselineModal(carModelEnc, partNameEnc, colorEnc) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 현재고를 확정할 수 있습니다.', 'warning');
            return;
        }
        const carModel = decodeURIComponent(carModelEnc || '');
        const partName = decodeURIComponent(partNameEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const all = _filterProductRecords(carModel, partName, color);
        const calcRecs = _recordsForStockCalc(all);
        const bal = InvCalc.lotBalances(calcRecs);
        const lots = (bal.lots || [])
            .filter(function (l) { return l.lotNo !== InvCalc.UNMATCHED && (Number(l.qty) || 0) > 0; })
            .slice()
            .sort(function (a, b) {
                return String(a.date || '').localeCompare(String(b.date || ''))
                    || String(a.lotNo).localeCompare(String(b.lotNo));
            });
        const total = lots.reduce(function (s, l) { return s + (Number(l.qty) || 0); }, 0);
        const existing = _findLatestStockBaseline(all);
        const lotRows = lots.length
            ? lots.map(function (l) {
                return `<tr>
                    <td style="white-space:nowrap;">${_escapeHtml(String(l.date || '-').slice(0, 16))}</td>
                    <td style="font-family:monospace;">${_escapeHtml(l.lotNo)}</td>
                    <td style="text-align:right;font-weight:700;">${UIUtils.formatNumber(l.qty)}</td>
                </tr>`;
            }).join('')
            : `<tr><td colspan="3" style="text-align:center;color:var(--text-muted);padding:12px;">잔량 LOT 없음 (재고 0 EA로 확정)</td></tr>`;

        UIUtils.showModal('현재고 확정', `
            <div style="background:rgba(15,118,110,0.06);border:1px solid rgba(15,118,110,0.25);border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:0.86rem;line-height:1.6;">
                <div><strong>${_escapeHtml(carModel)}</strong> / <strong>${_escapeHtml(partName)}</strong>${color ? ` / <strong>${_escapeHtml(color)}</strong>` : ''}</div>
                <div style="margin-top:6px;">확정 재고: <strong style="color:#0f766e;">${UIUtils.formatNumber(total)} EA</strong>
                    · LOT ${lots.length}개</div>
                <div style="color:var(--text-secondary);margin-top:6px;">
                    지금 잔량 LOT을 재고 계산 <strong>기준점</strong>으로 저장합니다.
                    <strong>과거 입고·출고 이력은 삭제되지 않으며</strong> 입고이력/출고이력 탭에도 그대로 남습니다.
                    이후 재고·출고 가능 LOT는 이 기준점 이후 이동만으로 계산됩니다.
                </div>
                ${existing ? `<div style="margin-top:8px;color:#b45309;">이미 기준점이 있습니다(${_escapeHtml(InvCalc.recordStamp(existing) || String(existing.date || ''))}). 새로 확정하면 그 이후부터 다시 계산합니다.</div>` : ''}
            </div>
            <div style="max-height:220px;overflow:auto;margin-bottom:12px;border:1px solid var(--border-color);border-radius:8px;">
                <table class="data-table compact" style="width:100%;font-size:0.82rem;">
                    <thead><tr>
                        <th>입고일</th><th>LOT</th><th style="text-align:right;">잔량</th>
                    </tr></thead>
                    <tbody>${lotRows}</tbody>
                </table>
            </div>
            <div class="form-group">
                <label class="form-label">확정 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="injStockBaselineReason" class="form-textarea" rows="3"
                    placeholder="예: 실사 재고 대조 완료 · 과거 이력은 조회용으로만 유지"></textarea>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" style="background:#0f766e;border-color:#0f766e;"
                onclick="InjectionWarehouseModule.confirmStockBaseline('${carModelEnc}','${partNameEnc}','${colorEnc}')">
                확정 저장
            </button>
        `, 'md');

        setTimeout(function () {
            const el = document.getElementById('injStockBaselineReason');
            if (el) el.focus();
        }, 100);
    }

    async function confirmStockBaseline(carModelEnc, partNameEnc, colorEnc) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 현재고를 확정할 수 있습니다.', 'warning');
            return;
        }
        const reasonEl = document.getElementById('injStockBaselineReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('확정 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        const carModel = decodeURIComponent(carModelEnc || '');
        const partName = decodeURIComponent(partNameEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        _resetAuthLotQtyCache();
        const built = _buildBaselineLots(carModel, partName, color);
        const lots = built.lots;
        const total = built.total;
        const resolvedColor = built.resolvedColor;
        const fullTotal = built.fullTotal;

        if (built.clampedLots && built.clampedLots.length) {
            const lines = built.clampedLots.map(function (c) {
                return `  · LOT ${c.lotNo} : ${UIUtils.formatNumber(c.from)} → ${UIUtils.formatNumber(c.to)}`;
            }).join('\n');
            UIUtils.confirm(
                `다음 LOT 은 수입검사 허용 수량을 초과해, 허용 수량으로 조정되어 확정됩니다:\n\n${lines}\n\n`
                + `(재고실사 오입력 등으로 부풀려진 값을 바로잡습니다.) 계속할까요?`,
                function () { _writeStockBaseline(carModel, partName, color, resolvedColor, lots, total, fullTotal, reason); }
            );
            return;
        }
        _writeStockBaseline(carModel, partName, color, resolvedColor, lots, total, fullTotal, reason);
    }

    async function _writeStockBaseline(carModel, partName, color, resolvedColor, lots, total, fullTotal, reason) {
        const material = _findInjectionMaterial(carModel, partName, color);
        const actor = _getResetActorFields();

        const record = {
            date: InvCalc.stampFor(UIUtils.today()),
            type: '기준재고',
            carModel: carModel,
            partName: partName,
            color: resolvedColor || color || '',
            supplier: material ? (material.supplier || '') : '',
            lots: lots,
            // 여러 LOT이면 대표 lotNo는 첫 LOT. 'MULTI'는 YYMMDD가 아니라 대시보드가
            // 형식 오류로 잡는다. 실제 LOT 목록은 lots[]가 진실이다.
            lotNo: lots.length ? lots[0].lotNo : '',
            quantity: total,
            unit: 'EA',
            source: '현재고 확정',
            baselineAction: 'stock_baseline',
            isStockBaseline: true,
            baselineReason: reason,
            note: `[현재고 확정] ${reason} · ${UIUtils.formatNumber(total)} EA · LOT ${lots.length}개`,
            injMaterialId: material ? material.id : undefined,
            stockBeforeFullHistory: fullTotal,
            stockAfterTarget: total,
            ...actor
        };

        try {
            await _addInventoryRecord(record);
            await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                id: Storage.generateId(),
                type: 'injection_inventory_baseline',
                typeLabel: '사출 창고 현재고 확정',
                deletedAt: actor.resetAt || new Date().toISOString(),
                deletedBy: actor.resetBy || '',
                reason: reason,
                originalData: {
                    carModel: carModel,
                    partName: partName,
                    color: color || '',
                    baselineQty: total,
                    lotCount: lots.length,
                    lots: lots,
                    fullHistoryTotal: fullTotal
                },
                summary: `${carModel} / ${partName} ${color || ''} / 확정 ${UIUtils.formatNumber(total)} EA`
            });
            UIUtils.closeModal();
            UIUtils.toast(`현재고 확정 완료 · ${UIUtils.formatNumber(total)} EA`, 'success');
            loadData();
            setTimeout(function () {
                showPartDetail(carModel, partName, color);
            }, 80);
        } catch (e) {
            console.error('[InjectionWarehouse] stock baseline failed:', e);
            UIUtils.toast('현재고 확정에 실패했습니다: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    // 잘못 확정된 "현재고 확정"(기준점)을 되돌릴 방법이 없어 실수가 그대로 굳어지는 문제가
    // 있었다 — 관리자에 한해 LOT 잔량/사유 수정과 삭제를 제공한다.
    function openEditBaselineModal(id) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 현재고 확정을 수정할 수 있습니다.', 'warning');
            return;
        }
        const d = Storage.getById(STORE, id);
        if (!d || !_isStockBaselineRecord(d)) {
            UIUtils.toast('현재고 확정 기록을 찾을 수 없습니다.', 'error');
            return;
        }
        const lots = (Array.isArray(d.lots) && d.lots.length)
            ? d.lots
            : (d.lotNo ? [{ lotNo: d.lotNo, qty: d.quantity || 0 }] : []);
        const total0 = lots.reduce(function (s, l) { return s + (Number(l.qty) || 0); }, 0);
        const lotRows = lots.length
            ? lots.map(function (l, idx) {
                return `<tr>
                    <td style="font-family:monospace;">${_escapeHtml(String(l.lotNo || '무표기'))}</td>
                    <td style="text-align:right;">
                        <input type="number" class="form-input editBaselineLotQty" data-idx="${idx}"
                            value="${Number(l.qty) || 0}" min="0" style="width:110px;text-align:right;"
                            oninput="InjectionWarehouseModule.calcEditBaselineTotal()">
                    </td>
                </tr>`;
            }).join('')
            : `<tr><td colspan="2" style="text-align:center;color:var(--text-muted);padding:12px;">LOT 없음</td></tr>`;

        UIUtils.showModal('현재고 확정 수정', `
            <div style="background:rgba(15,118,110,0.06);border:1px solid rgba(15,118,110,0.25);border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:0.86rem;line-height:1.6;">
                <div><strong>${_escapeHtml(d.carModel)}</strong> / <strong>${_escapeHtml(d.partName)}</strong>${d.color ? ` / <strong>${_escapeHtml(d.color)}</strong>` : ''}</div>
                <div style="color:var(--text-secondary);margin-top:6px;">확정 일시: ${_escapeHtml(InvCalc.recordStamp(d) || String(d.date || '-'))}</div>
                <div style="color:#b45309;margin-top:6px;">⚠ 이 기준점 이후 재고는 이 값을 시작점으로 계산됩니다. 잘못 수정하면 이후 이력의 재고 수치가 모두 바뀝니다.</div>
            </div>
            <div style="max-height:220px;overflow:auto;margin-bottom:12px;border:1px solid var(--border-color);border-radius:8px;">
                <table class="data-table compact" style="width:100%;font-size:0.82rem;">
                    <thead><tr><th>LOT</th><th style="text-align:right;">잔량</th></tr></thead>
                    <tbody id="editBaselineLotBody">${lotRows}</tbody>
                </table>
            </div>
            <div style="text-align:right;font-weight:700;margin-bottom:12px;">
                합계: <span id="editBaselineTotal">${UIUtils.formatNumber(total0)}</span> EA
            </div>
            <div class="form-group">
                <label class="form-label">수정 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="editBaselineReason" class="form-textarea" rows="3"
                    placeholder="예: 확정 시 LOT 잔량 오기 정정">${_escapeHtml(d.baselineReason || '')}</textarea>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" style="background:#0f766e;border-color:#0f766e;"
                onclick="InjectionWarehouseModule.saveEditBaseline('${id}')">수정 저장</button>
        `, 'md');

        setTimeout(function () {
            const el = document.getElementById('editBaselineReason');
            if (el) el.focus();
        }, 100);
    }

    function calcEditBaselineTotal() {
        const inputs = document.querySelectorAll('.editBaselineLotQty');
        let total = 0;
        inputs.forEach(function (i) { total += Number(i.value) || 0; });
        const el = document.getElementById('editBaselineTotal');
        if (el) el.textContent = UIUtils.formatNumber(total);
    }

    async function saveEditBaseline(id) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 현재고 확정을 수정할 수 있습니다.', 'warning');
            return;
        }
        const d = Storage.getById(STORE, id);
        if (!d || !_isStockBaselineRecord(d)) {
            UIUtils.toast('현재고 확정 기록을 찾을 수 없습니다.', 'error');
            return;
        }
        const reasonEl = document.getElementById('editBaselineReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('수정 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        const origLots = (Array.isArray(d.lots) && d.lots.length)
            ? d.lots
            : (d.lotNo ? [{ lotNo: d.lotNo, qty: d.quantity || 0 }] : []);
        const qtyInputs = document.querySelectorAll('.editBaselineLotQty');
        const lots = origLots.map(function (l, idx) {
            const input = qtyInputs[idx];
            const qty = input ? (Math.max(0, Number(input.value) || 0)) : (Number(l.qty) || 0);
            return { ...l, qty: qty };
        }).filter(function (l) { return (Number(l.qty) || 0) > 0; });

        // 수입검사 입고량(허용 상한)을 넘는 LOT 수량은 저장할 수 없다
        _resetAuthLotQtyCache();
        const overLots = lots.filter(function (l) {
            if (_isSyntheticLot(l.lotNo)) return false;
            const az = _authorizedLotQty(d.partName, l.lotNo);
            return az.hasBasis && (Number(l.qty) || 0) > az.authorized;
        });
        if (overLots.length) {
            const lines = overLots.map(function (l) {
                const az = _authorizedLotQty(d.partName, l.lotNo);
                return `LOT ${l.lotNo}: ${UIUtils.formatNumber(l.qty)} > 수입검사 입고 ${UIUtils.formatNumber(az.authorized)}`;
            }).join(' / ');
            UIUtils.toast('수입검사 입고량을 초과하는 LOT 수량은 확정할 수 없습니다 — ' + lines, 'warning');
            return;
        }

        const total = lots.reduce(function (s, l) { return s + (Number(l.qty) || 0); }, 0);
        const actor = _getResetActorFields();
        const before = { lots: d.lots, quantity: d.quantity, baselineReason: d.baselineReason };

        const updates = {
            lots: lots,
            lotNo: lots.length ? lots[0].lotNo : '',
            quantity: total,
            baselineReason: reason,
            note: `[현재고 확정 수정] ${reason} · ${UIUtils.formatNumber(total)} EA · LOT ${lots.length}개`,
            stockAfterTarget: total
        };

        try {
            await Storage.update(STORE, id, updates);
            await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                id: Storage.generateId(),
                type: 'injection_inventory_baseline_edit',
                typeLabel: '사출 창고 현재고 확정 수정',
                deletedAt: actor.resetAt || new Date().toISOString(),
                deletedBy: actor.resetBy || '',
                reason: reason,
                originalData: {
                    carModel: d.carModel, partName: d.partName, color: d.color || '',
                    before: before, after: { lots: lots, quantity: total }
                },
                summary: `${d.carModel} / ${d.partName} ${d.color || ''} / 확정 수정 → ${UIUtils.formatNumber(total)} EA`
            });
            UIUtils.closeModal();
            UIUtils.toast('현재고 확정이 수정되었습니다.', 'success');
            loadData();
            setTimeout(function () {
                showPartDetail(d.carModel, d.partName, d.color);
            }, 80);
        } catch (e) {
            console.error('[InjectionWarehouse] baseline edit failed:', e);
            UIUtils.toast('수정 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    async function deleteBaselineRecord(id) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning');
            return;
        }
        const d = Storage.getById(STORE, id);
        if (!d || !_isStockBaselineRecord(d)) {
            UIUtils.toast('현재고 확정 기록을 찾을 수 없습니다.', 'error');
            return;
        }
        const carModel = d.carModel, partName = d.partName, color = d.color;
        UIUtils.confirm(
            '이 현재고 확정(기준점)을 삭제하시겠습니까? 삭제하면 이 시점 이후 재고는 그 이전 이력부터 다시 계산됩니다.',
            async () => {
                await Storage.remove(STORE, id);
                UIUtils.toast('삭제되었습니다.', 'success');
                loadData();
                setTimeout(function () {
                    showPartDetail(carModel, partName, color);
                }, 80);
            }
        );
    }

    /** 일반 입출고 이력 행 삭제 — 중복 등록(예: 반납 입고 이중 처리) 등을 관리자가 직접 정리할 때 사용.
     *  잔량은 남은 이력에서 다시 계산되므로 별도 보정 없이 기록만 지운다. */
    async function deleteInventoryRecord(id) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning');
            return;
        }
        const d = Storage.getById(STORE, id);
        if (!d) {
            UIUtils.toast('이력 기록을 찾을 수 없습니다.', 'error');
            return;
        }
        const carModel = d.carModel, partName = d.partName, color = d.color;
        const lotTxt = (d.lots && d.lots.length)
            ? d.lots.map(function (l) { return l.lotNo; }).filter(Boolean).join(', ')
            : (d.lotNo || '-');
        UIUtils.confirm(
            (String(d.type || '') === '출고' ? '출고' : '입고') + ' 이력 ' + UIUtils.formatNumber(d.quantity || 0) +
            ' EA(LOT ' + lotTxt + ')를 삭제하시겠습니까? 삭제 후 재고는 남은 이력 기준으로 다시 계산됩니다.',
            async () => {
                await Storage.remove(STORE, id);
                UIUtils.toast('삭제되었습니다.', 'success');
                loadData();
                setTimeout(function () {
                    showPartDetail(carModel, partName, color);
                }, 80);
            }
        );
    }

    function openResetStockErrorModal(carModelEnc, partNameEnc, colorEnc, currentStock) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 재고 오류를 초기화할 수 있습니다.', 'warning');
            return;
        }
        const carModel = decodeURIComponent(carModelEnc || '');
        const partName = decodeURIComponent(partNameEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const stock = Number(currentStock) || 0;
        if (stock >= 0) {
            UIUtils.toast('마이너스 재고가 아닙니다.', 'info');
            return;
        }

        UIUtils.showModal('재고 오류 초기화', `
            <div style="background:rgba(220,38,38,0.06);border:1px solid rgba(220,38,38,0.2);border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:0.86rem;line-height:1.6;">
                <div><strong>${_escapeHtml(carModel)}</strong> / <strong>${_escapeHtml(partName)}</strong>${color ? ` / <strong>${_escapeHtml(color)}</strong>` : ''}</div>
                <div style="margin-top:6px;">현재 재고: <strong style="color:var(--accent-red);">${UIUtils.formatNumber(stock)} EA</strong></div>
                <div style="color:var(--text-secondary);margin-top:6px;">보정 입고를 등록해 재고를 <strong>0 EA</strong>로 맞춥니다. LOT는 시스템이 자동으로 부여하며, 기존 입출고 기록은 삭제하지 않습니다.</div>
            </div>
            <div class="form-group">
                <label class="form-label">초기화 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="injStockResetReason" class="form-textarea" rows="3" placeholder="오류 원인 및 초기화 사유를 입력하세요"></textarea>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" style="background:#dc2626;border-color:#dc2626;"
                onclick="InjectionWarehouseModule.confirmResetStockError('${carModelEnc}','${partNameEnc}','${colorEnc}')">
                초기화 실행
            </button>
        `, 'md');

        setTimeout(function() {
            const el = document.getElementById('injStockResetReason');
            if (el) el.focus();
        }, 100);
    }

    function openUnmatchedActionModal(carModelEnc, partNameEnc, colorEnc, action, unmatchedQty, stockQty, physicalLotSum) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 미차감을 처리할 수 있습니다.', 'warning');
            return;
        }
        const isAbsorb = action === 'absorb';
        if (!isAbsorb && action !== 'clear') {
            UIUtils.toast('잘못된 처리 유형입니다.', 'error');
            return;
        }
        const carModel = decodeURIComponent(carModelEnc || '');
        const partName = decodeURIComponent(partNameEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const unmatched = Math.max(0, Number(unmatchedQty) || 0);
        const stock = Number(stockQty) || 0;
        const lotSum = Number(physicalLotSum) || 0;
        if (unmatched <= 0) {
            UIUtils.toast('처리할 미차감이 없습니다.', 'info');
            return;
        }
        if (isAbsorb && lotSum < unmatched) {
            UIUtils.toast(
                `보유 LOT(${_fmtStockQty(lotSum)} EA)보다 미차감(${_fmtStockQty(unmatched)} EA)이 커서 반영할 수 없습니다. 리셋을 사용하세요.`,
                'warning'
            );
            return;
        }
        const title = isAbsorb ? '미차감 반영' : '미차감 리셋';
        const accent = isAbsorb ? '#b45309' : '#0369a1';
        const resultStock = isAbsorb ? 0 : stock;
        const explain = isAbsorb
            ? `보유 LOT에서 미차감 ${UIUtils.formatNumber(unmatched)} EA를 FIFO로 차감합니다.<br>
               · 표시 재고: ${UIUtils.formatNumber(stock)} → <strong>${UIUtils.formatNumber(resultStock)}</strong> EA로 감소<br>
               · LOT 잔량 합계: ${UIUtils.formatNumber(lotSum)} → <strong>${UIUtils.formatNumber(resultStock)}</strong> EA<br>
               · 실물이 실제로 그만큼 부족했던 경우(과다 출고가 맞을 때) 선택하세요.`
            : `미차감 ${UIUtils.formatNumber(unmatched)} EA만 <strong>0</strong>으로 만듭니다.<br>
               · 표시 재고: <strong>${UIUtils.formatNumber(stock)}</strong> EA 그대로 유지<br>
               · LOT 수량은 변경하지 않습니다.<br>
               · 과거 출고 기록 자체가 착오였다고 판단될 때(실물은 부족하지 않을 때) 사용합니다.`;

        UIUtils.showModal(title, `
            <div style="background:${accent}12;border:1px solid ${accent}44;border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:0.86rem;line-height:1.65;">
                <div><strong>${_escapeHtml(carModel)}</strong> / <strong>${_escapeHtml(partName)}</strong>${color ? ` / <strong>${_escapeHtml(color)}</strong>` : ''}</div>
                <div style="margin-top:8px;">${explain}</div>
                <div style="margin-top:10px;padding:8px 10px;border-radius:6px;background:var(--bg-primary);font-size:0.8rem;">
                    처리 후 예상 재고: <strong style="color:${accent};">${UIUtils.formatNumber(resultStock)} EA</strong>
                    · 미차감 <strong>0</strong>
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">처리 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="injUnmatchedActionReason" class="form-textarea" rows="3"
                    placeholder="${isAbsorb ? '예: 과거 중복 출고 확인 — LOT에서 미차감분 반영' : '예: 과거 출고 오류로 판단 — 미차감만 리셋'}"></textarea>
            </div>
        `, `
            <button class="btn btn-secondary"
                onclick="UIUtils.closeModal();setTimeout(function(){InjectionWarehouseModule.showPartDetail(decodeURIComponent('${carModelEnc}'),decodeURIComponent('${partNameEnc}'),decodeURIComponent('${colorEnc}'));},80);">
                취소
            </button>
            <button class="btn btn-primary" style="background:${accent};border-color:${accent};"
                onclick="InjectionWarehouseModule.confirmUnmatchedAction('${carModelEnc}','${partNameEnc}','${colorEnc}','${action}')">
                ${isAbsorb ? '반영 실행' : '리셋 실행'}
            </button>
        `, 'md');

        setTimeout(function() {
            const el = document.getElementById('injUnmatchedActionReason');
            if (el) el.focus();
        }, 100);
    }

    async function confirmUnmatchedAction(carModelEnc, partNameEnc, colorEnc, action) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 미차감을 처리할 수 있습니다.', 'warning');
            return;
        }
        const isAbsorb = action === 'absorb';
        if (!isAbsorb && action !== 'clear') {
            UIUtils.toast('잘못된 처리 유형입니다.', 'error');
            return;
        }
        const reasonEl = document.getElementById('injUnmatchedActionReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('처리 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        const carModel = decodeURIComponent(carModelEnc || '');
        const partName = decodeURIComponent(partNameEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const records = _filterProductRecords(carModel, partName, color);
        const balance = InvCalc.lotBalances(records);
        const unmatched = balance.unmatched || 0;
        if (unmatched <= 0) {
            UIUtils.toast('처리할 미차감이 없습니다.', 'info');
            return;
        }

        const stockBefore = balance.total;
        const physicalLotSum = (balance.lots || [])
            .filter(function(l) { return l.lotNo !== InvCalc.UNMATCHED && (Number(l.qty) || 0) > 0; })
            .reduce(function(s, l) { return s + (Number(l.qty) || 0); }, 0);
        const stockAfterTarget = isAbsorb ? 0 : stockBefore;
        const actor = _getResetActorFields();
        const nowStr = (UIUtils.now ? UIUtils.now() : new Date().toISOString().slice(0, 16).replace('T', ' '));
        const label = isAbsorb ? '미차감 반영' : '미차감 리셋';
        const noteQtyText = isAbsorb
            ? `재고 ${UIUtils.formatNumber(stockBefore)} → ${UIUtils.formatNumber(stockAfterTarget)} EA로 감소`
            : `재고 ${UIUtils.formatNumber(stockBefore)} EA 유지`;

        try {
            await _addInventoryRecord({
                date: nowStr,
                type: '보정',
                carModel: carModel,
                partName: partName,
                color: color || '',
                quantity: unmatched,
                unit: 'EA',
                lots: [],
                lotNo: '',
                source: label,
                unmatchedAction: action,
                resetReason: reason,
                note: `[${label}] ${reason} · 미차감 ${UIUtils.formatNumber(unmatched)} EA → 0 · ${noteQtyText}`,
                unmatchedBefore: unmatched,
                stockBefore: stockBefore,
                stockAfterTarget: stockAfterTarget,
                ...actor
            });

            await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                id: Storage.generateId(),
                type: isAbsorb ? 'injection_unmatched_absorb' : 'injection_unmatched_clear',
                typeLabel: '사출 창고 ' + label,
                deletedAt: actor.resetAt,
                deletedBy: actor.resetBy,
                reason: reason,
                originalData: {
                    carModel: carModel,
                    partName: partName,
                    color: color || '',
                    unmatchedBefore: unmatched,
                    stockBefore: stockBefore,
                    stockAfterTarget: stockAfterTarget,
                    action: action
                },
                summary: `${carModel} / ${partName} ${color || ''} / ${label} ${UIUtils.formatNumber(unmatched)} EA`
            });

            UIUtils.closeModal();
            UIUtils.toast(
                isAbsorb
                    ? `${label} 완료 — 미차감 0 · 재고 ${_fmtStockQty(stockBefore)} → ${_fmtStockQty(stockAfterTarget)} EA로 감소`
                    : `${label} 완료 — 미차감 0 · 재고 ${_fmtStockQty(stockBefore)} EA 유지`,
                'success'
            );
            loadData();
            showPartDetail(carModel, partName, color);
        } catch (e) {
            console.error(label + ' 실패:', e);
            UIUtils.toast(label + ' 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    async function fixCorruptedQtyFields(carModelEnc, partNameEnc, colorEnc) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 수량 필드를 보정할 수 있습니다.', 'warning');
            return;
        }
        const carModel = decodeURIComponent(carModelEnc || '');
        const partName = decodeURIComponent(partNameEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const records = _filterProductRecords(carModel, partName, color);
        const corrupted = records.filter(function(r) { return InvCalc.isQtyCorrupted(r); });
        if (!corrupted.length) {
            UIUtils.toast('보정할 수량 필드 불일치가 없습니다.', 'info');
            return;
        }

        const lines = corrupted.slice(0, 5).map(function(r) {
            const lotSum = InvCalc.qtyOf(r);
            const declared = Number(r.quantity) || 0;
            return `· ${(r.date || '-')} ${(r.type || '')} LOT합 ${lotSum} / quantity ${declared}`;
        }).join('\n');
        const more = corrupted.length > 5 ? `\n… 외 ${corrupted.length - 5}건` : '';

        UIUtils.confirm(
            `수량 필드(quantity)가 LOT 합계와 다른 ${corrupted.length}건을 LOT 합계로 맞춥니다.\n` +
            `재고 계산은 이미 LOT 기준이라 표시 재고는 변하지 않고, 경고만 사라집니다.\n\n${lines}${more}`,
            async function() {
                try {
                    let fixed = 0;
                    for (let i = 0; i < corrupted.length; i++) {
                        const rec = corrupted[i];
                        const lotSum = InvCalc.qtyOf(rec);
                        await Storage.update(STORE, rec.id, { quantity: lotSum });
                        fixed += 1;
                    }
                    UIUtils.toast(`수량 필드 ${fixed}건을 LOT 합계에 맞췄습니다.`, 'success');
                    loadData();
                    showPartDetail(carModel, partName, color);
                } catch (e) {
                    console.error('수량 필드 보정 실패:', e);
                    UIUtils.toast('보정 실패: ' + (e && e.message ? e.message : e), 'error');
                }
            }
        );
    }

    // 재고 오류 초기화(보정 입고)에 자동으로 붙일 LOT — 사용자가 실물 없는 LOT 번호를
    // 직접 입력·검증할 필요가 없도록 시스템이 부여한다.
    // 'RST' 접두사 필수: 순수 YYMMDD(예: '260526')를 쓰면 같은 날짜에 생산된 진짜 LOT번호와
    // 형식이 완전히 같아져 재고 계산기(InvCalc)·입고 중복판정이 서로 다른 두 항목을 같은
    // LOT으로 오인한다(실사례: 일괄 현재고 보정이 이 방식으로 LOT을 만들어 무관한 품목 수십 건이
    // 뒤섞이고, 원본 입고가 삭제되면 미차감(과다출고)만 영구히 남는 문제가 발생함).
    // RST\d+ 형식은 _isValidLotFormat()에서 이미 "생산 LOT과 무관한 별도 용도"로 인정하는 규칙이라
    // LOT 형식 오류로도 잡히지 않는다.
    function _autoResetLot() {
        const today = UIUtils.today ? UIUtils.today() : new Date().toISOString().slice(0, 10);
        const nowTime = new Date().toTimeString().slice(0, 5).replace(':', '');
        return 'RST' + today.slice(2).replace(/-/g, '') + nowTime;
    }

    async function confirmResetStockError(carModelEnc, partNameEnc, colorEnc) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 재고 오류를 초기화할 수 있습니다.', 'warning');
            return;
        }
        const lotNo = _autoResetLot();
        const reasonEl = document.getElementById('injStockResetReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('초기화 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        const carModel = decodeURIComponent(carModelEnc || '');
        const partName = decodeURIComponent(partNameEnc || '');
        const color = decodeURIComponent(colorEnc || '');

        try {
            const result = await _applyStockErrorCorrection(carModel, partName, color, reason, 0, lotNo);
            if (result.skipped) {
                UIUtils.toast(
                    result.reason === 'not_negative' ? '이미 마이너스 재고가 아닙니다.' : '변경할 내용이 없습니다.',
                    'info'
                );
                return;
            }
            UIUtils.closeModal();
            UIUtils.toast(`재고 오류 초기화 완료 (${UIUtils.formatNumber(result.before)} → 0 EA, LOT ${lotNo})`, 'success');
            loadData();
        } catch (e) {
            console.error('재고 오류 초기화 실패:', e);
            UIUtils.toast('초기화 실패: ' + e.message, 'error');
        }
    }

    function openBulkResetStockErrorsModal() {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 재고 오류를 초기화할 수 있습니다.', 'warning');
            return;
        }

        const currentMap = _getCurrentStockMap();
        const items = Object.entries(currentMap)
            .filter(function(entry) { return (Number(entry[1] && entry[1].stock) || 0) < 0; })
            .map(function(entry) {
                const parts = entry[0].split('||');
                return {
                    carModel: parts[0] || '',
                    partName: parts[1] || '',
                    color: parts[2] || '',
                    stock: Number(entry[1] && entry[1].stock) || 0
                };
            })
            .sort(function(a, b) { return a.stock - b.stock; });

        if (!items.length) {
            UIUtils.toast('마이너스 재고 품목이 없습니다.', 'info');
            return;
        }

        window._injStockResetItems = items;
        UIUtils.showModal('재고 오류 일괄 초기화', `
            <div style="background:rgba(220,38,38,0.06);border:1px solid rgba(220,38,38,0.2);border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:0.86rem;line-height:1.6;">
                <div style="font-weight:700;margin-bottom:4px;">마이너스 재고 <span id="injBulkStockResetCount">${items.length}</span>건을 0 EA로 보정합니다.</div>
                <div style="color:var(--text-secondary);">각 품목에 보정 입고가 등록되며, 기존 입출고 기록은 삭제하지 않습니다. LOT는 시스템이 자동으로 부여합니다.</div>
            </div>
            <div class="form-group">
                <label class="form-label">초기화 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="injBulkStockResetReason" class="form-textarea" rows="3" placeholder="일괄 초기화 사유를 입력하세요"></textarea>
            </div>
            <div class="data-table-wrapper" style="max-height:320px;overflow:auto;border:1px solid var(--border);border-radius:8px;">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>차종</th>
                            <th>품명</th>
                            <th>컬러</th>
                            <th style="text-align:right;">현재고</th>
                            <th style="text-align:right;">초기화 후</th>
                            <th style="text-align:center;">작업</th>
                        </tr>
                    </thead>
                    <tbody id="injBulkStockResetBody"></tbody>
                </table>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" id="injBulkStockResetConfirmBtn" style="background:#dc2626;border-color:#dc2626;"
                onclick="InjectionWarehouseModule.confirmBulkResetStockErrors()">
                ${items.length}건 일괄 초기화
            </button>
        `, 'xl');

        _renderBulkResetPreviewTable();

        setTimeout(function() {
            const el = document.getElementById('injBulkStockResetReason');
            if (el) el.focus();
        }, 100);
    }

    function _renderBulkResetPreviewTable() {
        const items = window._injStockResetItems || [];
        const tbody = document.getElementById('injBulkStockResetBody');
        if (!tbody) return;
        if (!items.length) {
            UIUtils.closeModal();
            window._injStockResetItems = null;
            UIUtils.toast('초기화 대상이 없습니다.', 'info');
            return;
        }
        const countEl = document.getElementById('injBulkStockResetCount');
        if (countEl) countEl.textContent = String(items.length);
        const confirmBtn = document.getElementById('injBulkStockResetConfirmBtn');
        if (confirmBtn) confirmBtn.textContent = `${items.length}건 일괄 초기화`;

        tbody.innerHTML = items.map(function(item, idx) {
            return `
                <tr>
                    <td>${_escapeHtml(item.carModel)}</td>
                    <td>${_escapeHtml(item.partName)}</td>
                    <td>${_escapeHtml(item.color || '-')}</td>
                    <td style="text-align:right;font-weight:700;color:var(--accent-red);">${UIUtils.formatNumber(item.stock)} EA</td>
                    <td style="text-align:right;color:var(--accent-green);font-weight:700;">0 EA</td>
                    <td style="text-align:center;">
                        <button class="btn btn-sm btn-outline" onclick="InjectionWarehouseModule.removeBulkResetPreviewRow(${idx})">제외</button>
                    </td>
                </tr>`;
        }).join('');
    }

    function removeBulkResetPreviewRow(idx) {
        if (!window._injStockResetItems) return;
        window._injStockResetItems.splice(idx, 1);
        _renderBulkResetPreviewTable();
    }

    async function confirmBulkResetStockErrors() {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 재고 오류를 초기화할 수 있습니다.', 'warning');
            return;
        }
        const lotNo = _autoResetLot();
        const reasonEl = document.getElementById('injBulkStockResetReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('초기화 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        const items = (window._injStockResetItems || []).slice();
        if (!items.length) {
            UIUtils.toast('초기화 대상이 없습니다.', 'warning');
            return;
        }

        try {
            let done = 0;
            let skipped = 0;
            for (const item of items) {
                const result = await _applyStockErrorCorrection(item.carModel, item.partName, item.color, reason, 0, lotNo);
                if (result.skipped) skipped++;
                else done++;
            }
            UIUtils.closeModal();
            window._injStockResetItems = null;
            UIUtils.toast(`재고 오류 일괄 초기화 완료 (${done}건${skipped ? `, 제외 ${skipped}건` : ''}, LOT ${lotNo})`, 'success');
            loadData();
        } catch (e) {
            console.error('재고 오류 일괄 초기화 실패:', e);
            UIUtils.toast('일괄 초기화 실패: ' + e.message, 'error');
        }
    }

    async function saveNew() {
        const dateVal = document.getElementById('addInvDate').value;
        const timeVal = document.getElementById('addInvTime').value;

        // LOT 목록 수집 + 필수 입력 검사 (사출LOT·수량 모두 필수)
        const lotRows = document.querySelectorAll('#invLotRows .inv-lot-row');
        const lots = [];
        let lotValid = true;
        let firstInvalid = null;
        let errMsg = '';
        lotRows.forEach(function(row) {
            const lotInput = row.querySelector('.inv-lot-no');
            const qtyInput = row.querySelector('.inv-lot-qty');
            const lotNo = (lotInput ? lotInput.value : '').trim();
            const qty = Number(qtyInput ? qtyInput.value : 0) || 0;

            if (lotInput) lotInput.style.borderColor = '';
            if (qtyInput) qtyInput.style.borderColor = '';

            if (!lotNo) {
                if (lotInput) {
                    lotInput.style.borderColor = 'var(--accent-red)';
                    if (!firstInvalid) firstInvalid = lotInput;
                }
                lotValid = false;
                if (!errMsg) errMsg = '사출LOT는 필수 입력 항목입니다.';
                return;
            }
            const lotErr = _yymmddLotError(lotNo);
            if (lotErr) {
                if (lotInput) {
                    lotInput.style.borderColor = 'var(--accent-red)';
                    if (!firstInvalid) firstInvalid = lotInput;
                }
                lotValid = false;
                if (!errMsg) errMsg = lotErr;
                return;
            }
            if (qty <= 0) {
                if (qtyInput) {
                    qtyInput.style.borderColor = 'var(--accent-red)';
                    if (!firstInvalid) firstInvalid = qtyInput;
                }
                lotValid = false;
                if (!errMsg) errMsg = '수량은 필수 입력 항목입니다. 1 이상 입력하세요.';
                return;
            }
            const warnEl = row.querySelector('.inv-fifo-warn');
            const isFifoViolated = warnEl && warnEl.style.display !== 'none';
            const fifoReason = isFifoViolated
                ? ((row.querySelector('.inv-fifo-reason') || {}).value || '').trim()
                : '';
            lots.push({ lotNo: lotNo, qty: qty, fifoReason: fifoReason || undefined });
        });

        if (!lotValid) {
            if (firstInvalid) firstInvalid.focus();
            UIUtils.toast(errMsg || '사출LOT와 수량은 필수 입력 항목입니다.', 'error');
            return;
        }

        if (lots.length === 0) {
            UIUtils.toast('사출LOT와 수량을 입력하세요.', 'warning');
            return;
        }

        const totalQty = lots.reduce(function(s, l) { return s + l.qty; }, 0);

        const _invCarModel = document.getElementById('addInvCarModel').value;
        const _invPartName = document.getElementById('addInvPart').value;
        const _invColor = (document.getElementById('addInvColor') || {}).value || '';

        // v19: injMaterialId — injection_materials에서 carModel+injPartName(+컬러)으로 ID 조회
        // 컬러까지 일치하는 자재를 우선 사용 — 컬러 무시 매칭은 서로 다른 컬러의 자재와 잘못
        // 연결되어(예: GRAY 거래가 WHITE 자재로 연결) 재고 집계 시 수량이 섞이는 오류로 이어진다.
        var _allMats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        var _sameCarPart = _allMats.filter(function(m) {
            return m.injPartName === _invPartName && m.carModel === _invCarModel;
        });
        var _matMatch = _sameCarPart.find(function(m) {
            return _splitMasterColors(m).some(function(mc) { return _colorsMatch(mc, _invColor); });
        }) || (_sameCarPart.length === 1 ? _sameCarPart[0] : null);
        var _injMaterialId = _matMatch ? _matMatch.id : '';
        const _resolvedInvColor = _resolveMasterColor(_invCarModel, _invPartName, _invColor, _allMats);

        const _type = document.getElementById('addInvType').value;
        const actorId = _getCurrentActorId();

        // 출고 구분 (생산출고 / 반출 / 외주처)
        let _outgoingType = '';
        let _returnReason = '';
        let _outsourcingName = '';
        let _outgoingBy = '';
        let _paintLine = '';
        // 입고자는 출고자와 동일하게 필수 — 담당 없이 재고가 늘어나면 누가 넣었는지 추적할 수 없다
        let _receivedBy = '';
        if (_type === '입고') {
            _receivedBy = (((document.getElementById('addInvReceivedBy') || {}).value || '').trim()) || actorId;
            if (!_receivedBy) {
                UIUtils.toast('입고자를 선택하세요.', 'warning');
                document.getElementById('addInvReceivedBy')?.focus();
                return;
            }
        }
        if (_type === '출고') {
            const outTypeEl = document.querySelector('input[name="outgoingType"]:checked');
            _outgoingType = outTypeEl ? outTypeEl.value : '생산출고';
            _outgoingBy = ((document.getElementById('addInvOutgoingBy') || {}).value || '').trim();
            if (!_outgoingBy) {
                UIUtils.toast('출고자를 선택하세요.', 'warning');
                document.getElementById('addInvOutgoingBy')?.focus();
                return;
            }
            if (!_isValidOutgoingActor(_outgoingBy)) {
                UIUtils.toast('출고자는 물류 담당자(물류작업자)만 선택할 수 있습니다.', 'warning');
                document.getElementById('addInvOutgoingBy')?.focus();
                return;
            }
            if (_outgoingType === '반출') {
                _returnReason = ((document.getElementById('returnReasonInput') || {}).value || '').trim();
                if (!_returnReason) {
                    UIUtils.toast('반출 사유를 입력하세요.', 'warning');
                    document.getElementById('returnReasonInput')?.focus();
                    return;
                }
            } else if (_outgoingType === '외주처') {
                _outsourcingName = ((document.getElementById('outsourcingNameInput') || {}).value || '').trim();
                if (!_outsourcingName) {
                    UIUtils.toast('외주처를 입력하세요.', 'warning');
                    document.getElementById('outsourcingNameInput')?.focus();
                    return;
                }
            } else {
                const lineEl = document.querySelector('input[name="addInvPaintLine"]:checked');
                _paintLine = lineEl ? String(lineEl.value || '').trim() : '';
                if (_paintLine !== '도장-A' && _paintLine !== '도장-B' && _paintLine !== '레이져') {
                    _paintLine = _inferPaintLineFromMaster(_invCarModel, _invPartName, _resolvedInvColor || _invColor).line;
                }
            }
        }

        const data = {
            date: `${dateVal} ${timeVal}`.trim(),
            type: _type,
            outgoingType: _outgoingType || undefined,   // 생산출고 / 반출 / 외주처
            returnReason: _returnReason || undefined,    // 반출 사유
            outsourcingName: _outsourcingName || undefined,   // 외주처명
            carModel: _invCarModel,
            partName: _invPartName,
            color: _resolvedInvColor || _invColor,
            supplier: (document.getElementById('addInvSupplier') || {}).value || '',
            lots: lots,
            lotNo: lots.length > 0 ? lots[0].lotNo : '',
            quantity: totalQty,
            unit: (document.getElementById('addInvUnit') || { value: 'EA', textContent: 'EA' }).value || 'EA',
            source: _type === '출고' && _outgoingType === '생산출고'
                ? '사출 창고 생산출고'
                : (((document.getElementById('addInvSource') || {}).value || '').trim() || undefined),
            injMaterialId: _injMaterialId || undefined,  // v19
            inspDate: _pendingInspDate || undefined,
            receivedBy: _type === '입고' ? _receivedBy : undefined,
            outgoingBy: _type === '출고' ? _outgoingBy : undefined,
            paintLine: _paintLine || undefined,
            line: _paintLine || undefined
        };

        // 사출 창고의 일반 직접 입고는 사내 생산품만 허용한다.
        // 외주품은 수입검사 합격수량으로 연결된 입고(_lockedInspInbound)만 허용한다.
        if (data.type === '입고' && !_lockedInspInbound && !_isInternalSupplier(data.supplier)) {
            UIUtils.toast('외주 사출품은 수입검사 합격 후에만 창고 입고할 수 있습니다. 사내 생산품만 직접 입고하세요.', 'error');
            return;
        }

        if (_lockedInspInbound && data.type === '입고') {
            const lock = _lockedInspInbound;
            const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, lock.inspId);
            let lotNo = String(lock.lotNo || '').trim();
            let qty = _lotNum(lock.qty);
            if (insp) {
                const lot = (insp.lots || []).find(function(l) {
                    return String(l.lotNo || '').trim() === lotNo;
                });
                if (lot) qty = _lotNum(lot.qty);
                else if (!lotNo) {
                    lotNo = String(insp.lotNo || '').trim();
                    qty = _lotNum(insp.passQty);
                }
                data.inspDate = insp.date || data.inspDate;
            }
            if (!lotNo || qty <= 0) {
                UIUtils.toast('수입검사 합격수량을 확인할 수 없습니다.', 'error');
                return;
            }
            data.inspId = lock.inspId;
            data.lots = [{ lotNo: lotNo, qty: qty }];
            data.lotNo = lotNo;
            data.quantity = qty;
            const note = (((document.getElementById('addInvSource') || {}).value || '').trim());
            data.source = '수입검사 합격수량 전체입고';
            if (note) data.note = note;
        }
        _pendingInspDate = '';

        if (!data.carModel || !data.partName) {
            UIUtils.toast('차종과 품명을 선택하세요.', 'warning');
            return;
        }

        if (data.quantity <= 0) {
            UIUtils.toast('수량을 입력하세요.', 'warning');
            return;
        }

        // 출고 시 재고 체크 — InvCalc LOT 잔량 기준
        if (data.type === '출고') {
            const { balance, lots: availableLots } = _getLotBalancesForProduct(data.carModel, data.partName, data.color);
            if (data.quantity > balance.total) {
                UIUtils.toast(`가용 재고(${UIUtils.formatNumber(balance.total)} EA)를 초과할 수 없습니다.`, 'danger');
                return;
            }
            const lotAvailMap = {};
            availableLots.forEach(function(l) { lotAvailMap[l.lotNo] = l.qty; });
            for (const lot of lots) {
                const avail = lotAvailMap[lot.lotNo] || 0;
                if (lot.qty > avail) {
                    UIUtils.toast(`LOT ${lot.lotNo} 가용 재고(${UIUtils.formatNumber(avail)} EA)를 초과할 수 없습니다.`, 'danger');
                    return;
                }
            }

            const fifoAnalysis = _analyzeFifoViolations(data.carModel, data.partName, data.color, lots, null);
            if (fifoAnalysis.violated) {
                const missingReason = lots.some(function(lot) {
                    return fifoAnalysis.violatingLots.indexOf(_normInvLotNo(lot.lotNo)) >= 0 && !lot.fifoReason;
                });
                if (missingReason) {
                    UIUtils.toast(fifoAnalysis.message || '선입선출 미준수 사유를 선택해 주세요.', 'warning');
                    const reasonEl = document.querySelector('#invLotRows .inv-fifo-reason');
                    if (reasonEl) reasonEl.focus();
                    return;
                }
            }
            const topFifoReason = lots.map(function(l) { return l.fifoReason; }).find(Boolean);
            if (topFifoReason) data.fifoReason = topFifoReason;
        }
        if (data.quantity <= 0) {
            UIUtils.toast('유효한 수량을 입력하세요.', 'warning');
            return;
        }

        // 수동 입고가 "수입검사 입고 대기" 항목을 우회하는지 확인 — 이중 입고의 주 원인.
        // 대기 항목과 겹치면 저장을 멈추고 연결 여부를 사용자가 고르게 한다.
        if (data.type === '입고' && !data.inspId && !_isSiteReturnInbound(data)) {
            await _ensurePendingCutoverLoaded();
            await _ensureDismissedPendingLoaded();
            const matches = _findPendingInspectionsForLots(data.carModel, data.partName, lots);
            if (matches.length > 0) {
                _pendingManualInboundCtx = { data: data, matches: matches };
                _showManualInboundConflictModal();
                return;
            }
        }

        if (data.type === '출고') {
            const bomWarning = _planBomMismatchWarning([data]);
            if (bomWarning && typeof window !== 'undefined' && typeof window.confirm === 'function'
                && !window.confirm(bomWarning)) return;
        }

        await _finalizeInventorySave(data, {});
    }

    /** 입출고 레코드 저장 확정 + 사후 통보 (수동 저장·충돌 해결 양쪽에서 공통 사용) */
    async function _finalizeInventorySave(data, opts) {
        opts = opts || {};
        if (data.type === '입고') {
            const baselineWarning = _baselineWarningFor(data.carModel, data.partName, data.color, String(data.date || '').slice(0, 10));
            if (baselineWarning) {
                const proceed = await new Promise(function (resolve) {
                    UIUtils.confirm(baselineWarning, function () { resolve(true); }, function () { resolve(false); });
                });
                if (!proceed) return;
            }
        }
        const savedRec = await _addInventoryRecord(data);
        _lockedInspInbound = null;

        if (data.type === '출고' && data.outgoingType === '외주처'
            && typeof SalesOutsourcingModule !== 'undefined' && SalesOutsourcingModule.addLedger) {
            await SalesOutsourcingModule.addLedger({
                date: data.date, type: '출고', category: '사출자재',
                partner: data.outsourcingName,
                carModel: data.carModel, partName: data.partName, color: data.color || '',
                lotNo: (data.lots || []).map(function (l) { return l.lotNo; }).filter(Boolean).join(', ') || data.lotNo || '',
                qty: data.quantity, unit: data.unit || 'EA', note: data.note || '',
                refStore: STORE, refId: (savedRec && savedRec.id) || '',
                processedBy: _outgoingActorLabel(data) || ''
            });
        }

        if (data.type === '출고' && data.outgoingType === '생산출고'
            && typeof PaintingInputModule !== 'undefined'
            && typeof PaintingInputModule.notifyTodaySiteInbound === 'function') {
            PaintingInputModule.notifyTodaySiteInbound([data]);
        }
        if (data.type === '출고' && data.outgoingType === '생산출고') {
            _notifyLaserInboundFromOutgoing([data]);
        }

        // 사출 창고 '사출입고' 버튼 = 수입검사 우회 임의입고 → 외부 공급 건만 수입검사 담당에 통보
        if (data.type === '입고' && !data.inspDate && !data.inspId
            && !/수입검사/.test(String(data.source || ''))
            && !_isSiteReturnInbound(data)
            && _requiresIncomingInspection(data.carModel, data.partName, data.color, data.supplier)) {
            _notifyInspectorsOfDirectInbound(data);
        }
        // 대기 항목을 연결 없이 수동 입고한 경우 — 이중 입고 위험이 남으므로 반드시 통보
        // (사내 생산 입고는 수입검사 대상이 아니므로 제외)
        if (data.pendingInspBypass
            && _requiresIncomingInspection(data.carModel, data.partName, data.color, data.supplier)) {
            _notifyPendingInspectionBypass(data);
        }

        UIUtils.closeModal();
        UIUtils.toast(
            opts.linkedToInspection
                ? '수입검사에 연결해 입고 처리했습니다. (대기 목록에서 제외됨)'
                : `${data.type} 등록이 완료되었습니다.`,
            'success');
        loadData();
    }

    /** 입고 대기 항목을 연결 없이 수동 입고한 건 — 품질·생산관리자에게 이중 입고 위험 통보 */
    function _notifyPendingInspectionBypass(data) {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return;
        try {
            const lotText = Array.isArray(data.lots) && data.lots.length
                ? data.lots.map(function(l) { return (l.lotNo || '-') + ' ' + UIUtils.formatNumber(l.qty) + ' EA'; }).join(', ')
                : ((data.lotNo || '-') + ' ' + UIUtils.formatNumber(data.quantity) + ' EA');
            AuthModule.sendInternalMessage({
                targetType: 'role',
                targetIds: ['quality_manager', 'prod_manager'],
                title: '사출 창고 — 입고 대기 항목을 수동 입고 (이중 입고 위험)',
                body: [
                    '수입검사 입고 대기 중인 LOT이 수입검사와 연결되지 않은 채 수동 입고되었습니다.',
                    '해당 LOT이 대기 목록에 그대로 남아 있어, 전체입고 시 같은 실물이 두 번 재고로 잡힐 수 있습니다.',
                    '',
                    '입고일시: ' + (data.date || '-'),
                    '차종: ' + (data.carModel || '-'),
                    '품명: ' + (data.partName || '-'),
                    '컬러: ' + (data.color || '-'),
                    'LOT: ' + lotText,
                    '입고자: ' + (_formatActorLabel(data.receivedBy) || '-')
                ].join('\n'),
                category: 'injection-warehouse',
                priority: 'high'
            });
        } catch (e) {
            console.warn('[InjectionWarehouseModule] 대기 우회 통보 실패:', e);
        }
    }

    /** 수입검사 없이 창고 직접 입고된 경우 — 품질관리자·물류작업자(수입검사 담당)에게 쪽지 */
    function _notifyInspectorsOfDirectInbound(data) {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return;
        try {
            const lotText = Array.isArray(data.lots) && data.lots.length
                ? data.lots.map(function(l) {
                    return (l.lotNo || '-') + ' ' + UIUtils.formatNumber(l.qty) + ' EA';
                }).join(', ')
                : ((data.lotNo || '-') + ' ' + UIUtils.formatNumber(data.quantity) + ' EA');
            const ok = AuthModule.sendInternalMessage({
                targetType: 'role',
                targetIds: ['quality_manager', 'logistics_worker'],
                title: '사출 창고 임의입고 — 수입검사 미실시 통보',
                body: [
                    '수입검사를 거치지 않고 사출 창고에 직접 입고되었습니다.',
                    '수입검사 절차 확인 및 후속 조치가 필요합니다.',
                    '',
                    '입고일시: ' + (data.date || '-'),
                    '차종: ' + (data.carModel || '-'),
                    '사출명: ' + (data.partName || '-'),
                    '컬러: ' + (data.color || '-'),
                    '사출처: ' + (data.supplier || '-'),
                    'LOT/수량: ' + lotText,
                    '총수량: ' + UIUtils.formatNumber(data.quantity) + ' EA',
                    '입고자: ' + (_formatActorLabel(data.receivedBy) || '-'),
                    data.source ? ('비고: ' + data.source) : ''
                ].filter(Boolean).join('\n'),
                category: 'injection-direct-inbound',
                priority: 'high'
            });
            if (ok) {
                UIUtils.toast('수입검사 담당자에게 임의입고 통보를 보냈습니다.', 'info');
            }
        } catch (e) {
            console.warn('[InjectionWarehouse] 수입검사 통보 실패:', e);
        }
    }

    function remove(id) {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning'); return; }
        UIUtils.confirm('이 재고 기록을 삭제하시겠습니까? (삭제 시 실제 재고량에 직접 반영됩니다.)', async () => {
            await Storage.remove(STORE, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            loadData();
        });
    }

    /** 출고 이력 "보기" — 클릭 즉시 수정 화면으로 들어가던 것을, 입고 이력과 동일하게
     *  먼저 상세를 보여주고 그 안의 [수정] 버튼을 눌러야 편집 화면으로 넘어가게 한다. */
    function openOutgoingTxView(id) {
        const d = Storage.getById(STORE, id);
        if (!d) { UIUtils.toast('기록을 찾을 수 없습니다.', 'error'); return; }

        const inspCtx = _buildInspDateContext();
        const inspDateHtml = _formatInspDateCell(d, false, inspCtx.inspDateMap, inspCtx.inboundInspMap);
        const workLineMap = _buildPaintWorkLineMap();
        const paintLine = _resolveOutgoingPaintLine(d, workLineMap, _buildPaintLineFromInputMap());
        const outgoingActor = _outgoingActorLabel(d);
        const lotTotal = Array.isArray(d.lots) && d.lots.length
            ? d.lots.reduce(function (s, l) { return s + (Number(l.qty) || 0); }, 0)
            : (Number(d.quantity) || 0);

        const row = (label, val) => `
            <div style="display:flex;gap:8px;padding:6px 0;border-bottom:1px solid var(--border-color);">
                <span style="min-width:96px;font-size:0.82rem;color:var(--text-muted);flex-shrink:0;">${label}</span>
                <span style="font-size:0.88rem;color:var(--text-primary);word-break:break-word;">${val}</span>
            </div>`;

        const adminDel = _isAdminUser()
            ? `<button class="btn btn-outline" style="color:#dc2626;border-color:#fca5a5;"
                    onclick="UIUtils.closeModal();InjectionWarehouseModule.remove('${id}')">삭제</button>`
            : '';

        UIUtils.showModal(
            '<span class="material-symbols-outlined" style="vertical-align:middle;color:var(--accent-red);">outbox</span> 출고 이력 상세',
            `<div style="background:var(--bg-secondary);border-radius:10px;padding:12px 14px;">
                ${row('출고일시', _escapeHtml((d.date || '-') + (d.time ? ' ' + d.time : '')))}
                ${row('차종', _escapeHtml(d.carModel || '-'))}
                ${row('품명', '<strong>' + _escapeHtml(d.partName || '-') + '</strong>')}
                ${row('컬러', _escapeHtml(d.color || '-'))}
                ${row('LOT별 수량', _lotBreakdownHtml(d))}
                ${row('합계 수량', UIUtils.formatNumber(lotTotal) + ' EA')}
                ${paintLine ? row('출고 구분', _escapeHtml(paintLine)) : ''}
                ${d.returnReason ? row('반출 사유', _escapeHtml(d.returnReason)) : ''}
                ${row('수입검사일', inspDateHtml)}
                ${row('출고자', _escapeHtml(outgoingActor || '미등록'))}
                ${row('비고', _escapeHtml(d.note || d.source || '-'))}
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
             <button class="btn btn-primary" onclick="UIUtils.closeModal();InjectionWarehouseModule.openEditModal('${id}')">수정</button>
             ${adminDel}`,
            'min(720px, calc(100vw - 32px))'
        );
    }

    function openEditModal(id) {
        const d = Storage.getById(STORE, id);
        if (!d) { UIUtils.toast('기록을 찾을 수 없습니다.', 'error'); return; }
        const typeColor = d.type === '출고' ? 'var(--accent-red)' : 'var(--accent-blue)';
        const inspCtx = _buildInspDateContext();
        const inspDateHtml = _formatInspDateCell(d, d.type !== '출고', inspCtx.inspDateMap, inspCtx.inboundInspMap);
        const workLineMap = _buildPaintWorkLineMap();
        const paintLine = _resolveOutgoingPaintLine(d, workLineMap, _buildPaintLineFromInputMap());
        const outgoingActor = _outgoingActorLabel(d);
        const hasMultiLot = Array.isArray(d.lots) && d.lots.length > 1;
        const qtyLocked = _isInspectionQtyLockedRecord(d);
        const qtyLockAttr = qtyLocked ? ' readonly tabindex="-1" style="text-align:right;font-weight:700;background:var(--bg-secondary);cursor:not-allowed;"' : ' style="text-align:right;font-weight:700;"';
        const qtyFieldHtml = hasMultiLot
            ? `<div class="form-group">
                <label class="form-label">LOT별 수량 (EA) <span style="color:var(--accent-red)">*</span></label>
                <div id="editInvLotRows" style="background:var(--bg-secondary);border-radius:8px;padding:8px 10px;">
                    ${d.lots.map(function (l, i) {
                        return `<div style="display:grid;grid-template-columns:1.2fr 1fr;gap:8px;align-items:center;margin-bottom:5px;">
                            <span style="font-family:monospace;font-size:0.86rem;">${_escapeHtml(l.lotNo || '-')}</span>
                            <input type="number" class="form-input edit-inv-lot-qty" data-lot="${_escapeHtml(l.lotNo || '')}"
                                value="${Number(l.qty) || 0}" min="0"${qtyLocked ? qtyLockAttr : ' style="text-align:right;font-weight:700;" oninput="InjectionWarehouseModule._updateEditInvLotTotal()"'}>
                        </div>`;
                    }).join('')}
                </div>
                <div style="margin-top:6px;font-size:0.82rem;color:var(--text-secondary);text-align:right;">
                    합계 <strong id="editInvLotTotal" style="color:var(--text-primary);">${UIUtils.formatNumber(d.quantity || 0)}</strong> EA
                </div>
               </div>`
            : `<div class="form-group">
                <label class="form-label">수량 (EA) <span style="color:var(--accent-red)">*</span></label>
                <input type="number" class="form-input" id="editInvQty" value="${d.quantity || 0}" min="1"
                    ${qtyLocked ? 'readonly tabindex="-1" style="font-size:1.1rem;font-weight:700;text-align:right;background:var(--bg-secondary);cursor:not-allowed;"' : 'style="font-size:1.1rem;font-weight:700;text-align:right;"'}>
               </div>`;
        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;color:${typeColor};margin-right:4px;">edit</span> 입출고 이력 수정`,
            `<div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;margin-bottom:14px;font-size:0.85rem;">
                <div style="display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start;">
                    <span><strong>일자:</strong> ${d.date || '-'} ${d.time || ''}</span>
                    <span><strong>구분:</strong> <span style="color:${typeColor};font-weight:700;">${d.type || '-'}</span></span>
                    <span><strong>차종:</strong> ${d.carModel || '-'}</span>
                    <span><strong>품명:</strong> ${d.partName || '-'}</span>
                    <span><strong>컬러:</strong> ${d.color || '-'}</span>
                    <span><strong>LOT:</strong> ${_lotBreakdownHtml(d)}</span>
                    ${d.type === '출고' && paintLine ? `<span><strong>출고구분:</strong> ${paintLine}</span>` : ''}
                    ${d.type === '출고' ? `<span><strong>출고자:</strong> ${outgoingActor || '미등록'}</span>` : ''}
                    <span><strong>수입검사일:</strong> ${inspDateHtml}
                        ${(d.type === '입고' && !_findLinkedInspectionId(d)) ? `
                        <button type="button" class="btn btn-sm btn-outline" style="padding:1px 8px;font-size:0.72rem;margin-left:4px;"
                            onclick="InjectionWarehouseModule.openLinkInspectionModal('${id}')">
                            <span class="material-symbols-outlined" style="font-size:12px;vertical-align:middle;">link</span> 수입검사 연결
                        </button>` : ''}
                    </span>
                </div>
            </div>
            ${qtyLocked ? `<div style="margin-bottom:12px;padding:8px 12px;border-radius:8px;border:1px solid rgba(37,99,235,.3);background:rgba(37,99,235,.06);font-size:0.82rem;color:var(--text-secondary);">수입검사 입고 기록입니다. <strong>수량은 변경할 수 없습니다.</strong></div>` : ''}
            <div class="form-row">
                ${qtyFieldHtml}
                ${d.type === '출고' ? `
                <div class="form-group">
                    <label class="form-label">출고 구분</label>
                    <input type="text" class="form-input" value="${paintLine || d.outgoingType || '생산출고'}" readonly
                        style="background:var(--bg-secondary);">
                </div>` : ''}
            </div>
            ${d.returnReason ? `
            <div class="form-group">
                <label class="form-label">반출 사유</label>
                <input type="text" class="form-input" id="editReturnReason" value="${d.returnReason || ''}">
            </div>` : ''}
            <div class="form-group">
                <label class="form-label">비고</label>
                <input type="text" class="form-input" id="editInvNote" value="${d.note || ''}" placeholder="특이사항">
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="InjectionWarehouseModule.saveEdit('${id}')">저장</button>`,
            'min(1180px, calc(100vw - 32px))'
        );
    }

    /** LOT별 수량 입력을 고칠 때마다 합계를 즉시 다시 계산해 보여준다 */
    function _updateEditInvLotTotal() {
        const total = Array.prototype.reduce.call(
            document.querySelectorAll('#editInvLotRows .edit-inv-lot-qty'),
            function (s, el) { return s + (Number(el.value) || 0); },
            0
        );
        const label = document.getElementById('editInvLotTotal');
        if (label) label.textContent = UIUtils.formatNumber(total);
    }

    async function saveEdit(id) {
        const lotInputs = document.querySelectorAll('#editInvLotRows .edit-inv-lot-qty');
        const note        = (document.getElementById('editInvNote') || {}).value || '';
        const returnReason = (document.getElementById('editReturnReason') || {}).value || undefined;
        const updates = { note };
        if (returnReason !== undefined) updates.returnReason = returnReason;

        const orig = Storage.getById(STORE, id);
        if (orig && _isInspectionQtyLockedRecord(orig)) {
            await Storage.update(STORE, id, updates);
            UIUtils.closeModal();
            UIUtils.toast('비고만 수정되었습니다. 수입검사 입고 수량은 변경되지 않습니다.', 'success');
            loadData();
            return;
        }

        if (lotInputs.length) {
            // LOT별 수량 편집 — lots[] 각 항목과 합계(quantity)를 함께 갱신해야
            // "총량만 바뀌고 LOT별 내역은 예전 그대로"인 불일치가 안 생긴다.
            const lots = [];
            lotInputs.forEach(function (el) {
                const q = Number(el.value) || 0;
                if (q <= 0) return;
                lots.push({ lotNo: el.getAttribute('data-lot') || '', qty: q });
            });
            if (!lots.length) { UIUtils.toast('LOT별 수량을 입력하세요.', 'warning'); return; }
            const total = lots.reduce(function (s, l) { return s + l.qty; }, 0);
            updates.lots = lots;
            updates.lotNo = lots[0].lotNo;
            updates.quantity = total;
        } else {
            const qtyEl = document.getElementById('editInvQty');
            const qty = Number((qtyEl || {}).value) || 0;
            if (!qty) { UIUtils.toast('수량을 입력하세요.', 'warning'); if (qtyEl) qtyEl.focus(); return; }
            updates.quantity = qty;
            // InvCalc는 lots[]가 있으면 quantity를 무시하고 lots[]를 진실로 삼는다 — LOT이
            // 1건뿐이라도 lots[]가 있는 레코드면 그 항목의 qty도 같이 맞춰야, 여기서 고친
            // 수량이 실제 재고 계산에 반영된다(quantity만 바꾸면 화면 숫자만 바뀐 것처럼 보이고
            // 잔량 계산은 예전 값을 그대로 씀).
            if (orig && Array.isArray(orig.lots) && orig.lots.length === 1) {
                updates.lots = [{ lotNo: orig.lots[0].lotNo, qty: qty }];
            }
        }

        await Storage.update(STORE, id, updates);
        UIUtils.closeModal();
        UIUtils.toast('수정되었습니다.', 'success');
        loadData();
    }

    function exportData() {
        const data = Storage.getAll(STORE);
        if (!data.length) {
            UIUtils.toast('데이터가 없습니다.', 'warning');
            return;
        }
        const headers = ['일자', '차종', '사출명', '컬러', '사출처', 'LOT번호', '단위', '수량', '유형', '비고'];
        const rows = data.map(d => [
            d.date || '',
            d.carModel || '',
            d.partName || '',
            d.color || '',
            d.supplier || '',
            d.lotNo || '',
            d.unit || 'EA',
            d.quantity || 0,
            d.type || '입고',
            d.source || ''
        ]);
        Storage.exportToCSV(headers, rows, '사출창고_입출고현황');
        UIUtils.toast('CSV 데이터 내보내기 성공', 'success');
    }

    function onLotInput(input, msgId) {
        // 숫자만 허용
        const val = input.value.replace(/\D/g, '').slice(0, 6);
        input.value = val;

        const msg = document.getElementById(msgId);
        if (!msg) return;

        if (val.length === 0) {
            msg.innerHTML = '';
            input.style.borderColor = '';
            return;
        }

        if (val.length < 6) {
            msg.innerHTML = `<span style="color:var(--accent-red);">⚠ ${6 - val.length}자리 더 입력하세요 (현재 ${val.length}/6)</span>`;
            input.style.borderColor = 'var(--accent-red)';
            return;
        }

        // 6자리 도달 — 날짜 유효성 확인 (YYMMDD)
        const mm = parseInt(val.slice(2, 4), 10);
        const dd = parseInt(val.slice(4, 6), 10);
        const yyStr = val.slice(0, 2);
        const yyNum = parseInt(yyStr, 10);

        const fullYear = yyNum >= 50 ? 1900 + yyNum : 2000 + yyNum;
        const inputDate = new Date(fullYear, mm - 1, dd);

        if (inputDate.getFullYear() !== fullYear || inputDate.getMonth() !== mm - 1 || inputDate.getDate() !== dd) {
            msg.innerHTML = `<span style="color:var(--accent-red);">⚠ 유효하지 않은 날짜입니다 (월: ${mm}, 일: ${dd})</span>`;
            input.style.borderColor = 'var(--accent-red)';
            return;
        }

        const today = new Date();
        today.setHours(23, 59, 59, 999);

        if (inputDate > today) {
            msg.innerHTML = `<span style="color:var(--accent-red);">⚠ 오늘 이후(미래)의 날짜입니다</span>`;
            input.style.borderColor = 'var(--accent-red)';
            return;
        }

        msg.innerHTML = `<span style="color:var(--accent-green);">✓ ${fullYear}년 ${String(mm).padStart(2, '0')}월 ${String(dd).padStart(2, '0')}일</span>`;
        input.style.borderColor = 'var(--accent-green)';
    }

    /* ================================================================
       컬러 유효성 헬퍼 + 데이터 정리 모달
    ================================================================ */

    /**
     * 잘못된 컬러값 판별
     * - 빈값 / "-" → 미설정
     * - 숫자만으로 구성된 문자열 (예: "46645") → LOT번호 오입력
     */
    function _isInvalidColor(color) {
        const c = (color || '').trim();
        if (!c || c === '-') return true;           // 빈값·대시
        if (/^\d[\d,.\s]*$/.test(c)) return true;  // 숫자(쉼표·점 포함) — LOT번호 오입력
        return false;
    }

    /** 컬러 별칭·오입력 레코드 확인 및 통합/삭제 모달 */
    function openColorCleanupModal() {
        const data      = Storage.getAll(STORE) || [];
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];

        const aliasRecords = data.filter(function(d) { return _isAliasOnlyMismatch(d, materials); });
        const badRecords = data.filter(function(d) {
            if (_isInvalidColor(d.color)) return true;
            return !_recordMatchesMaster(d, materials);
        });
        // 도장현장 반납 입고 처리에서 컬러 없이 확정된 건(과거 버그) — 그냥 삭제하면 수량이
        // 그대로 사라지므로, 반납 대기 상태로 되돌려 물류담당자가 컬러를 채워 다시 처리하게 한다.
        const badReturnRecords = badRecords.filter(function(d) {
            return d.source === '도장현장 반납' && d.refReturnId;
        });

        if (aliasRecords.length === 0 && badRecords.length === 0) {
            UIUtils.showToast('정리할 컬러 데이터가 없습니다.', 'success');
            return;
        }

        function buildSummary(records, includeTarget) {
            const summary = {};
            records.forEach(function(d) {
                const resolved = includeTarget
                    ? _resolveMasterColor(d.carModel, d.partName, d.color, materials)
                    : '';
                const key = `${d.carModel||'-'}||${d.partName||'-'}||${d.color||'(빈값)'}`;
                if (!summary[key]) {
                    summary[key] = {
                        carModel: d.carModel || '-',
                        partName: d.partName || '-',
                        color: d.color || '(빈값)',
                        target: resolved,
                        count: 0
                    };
                }
                summary[key].count++;
            });
            return Object.values(summary)
                .sort(function(a, b) {
                    return a.carModel.localeCompare(b.carModel) || a.partName.localeCompare(b.partName);
                });
        }

        const aliasRows = buildSummary(aliasRecords, true).map(function(s) {
            return `
                <tr>
                    <td style="padding:4px 8px;font-size:0.82rem;">${s.carModel}</td>
                    <td style="padding:4px 8px;font-size:0.82rem;font-weight:600;">${s.partName}</td>
                    <td style="padding:4px 8px;font-size:0.82rem;">
                        <code style="background:#fee2e2;padding:1px 6px;border-radius:3px;">${s.color}</code>
                        <span style="color:var(--text-muted);margin:0 4px;">→</span>
                        <code style="background:#dcfce7;padding:1px 6px;border-radius:3px;">${s.target}</code>
                    </td>
                    <td style="padding:4px 8px;font-size:0.82rem;text-align:right;color:var(--text-muted);">${s.count}건</td>
                </tr>`;
        }).join('');

        const badRows = buildSummary(badRecords, false).map(function(s) {
            return `
                <tr>
                    <td style="padding:4px 8px;font-size:0.82rem;">${s.carModel}</td>
                    <td style="padding:4px 8px;font-size:0.82rem;font-weight:600;">${s.partName}</td>
                    <td style="padding:4px 8px;font-size:0.82rem;color:var(--accent-red);">
                        <code style="background:#fee2e2;padding:1px 6px;border-radius:3px;">${s.color}</code>
                    </td>
                    <td style="padding:4px 8px;font-size:0.82rem;text-align:right;color:var(--text-muted);">${s.count}건</td>
                </tr>`;
        }).join('');

        const footerBtns = ['<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>'];
        if (aliasRecords.length) {
            footerBtns.push(`
                <button class="btn btn-primary" onclick="InjectionWarehouseModule.migrateColorAliasRecords()">
                    <span class="material-symbols-outlined" style="font-size:1rem;">merge</span>
                    별칭 통합 (${aliasRecords.length}건)
                </button>
                <button class="btn btn-outline" style="border-color:#dc2626;color:#dc2626;"
                    onclick="InjectionWarehouseModule.deleteAliasColorRecords()">
                    <span class="material-symbols-outlined" style="font-size:1rem;">delete</span>
                    별칭 삭제 (${aliasRecords.length}건)
                </button>`);
        }
        if (badReturnRecords.length) {
            footerBtns.push(`
                <button class="btn btn-primary" onclick="InjectionWarehouseModule.revertSiteReturnBadRecords()">
                    <span class="material-symbols-outlined" style="font-size:1rem;">undo</span>
                    반납 대기로 되돌리기 (${badReturnRecords.length}건)
                </button>`);
        }
        if (badRecords.length) {
            footerBtns.push(`
                <button class="btn btn-danger" onclick="InjectionWarehouseModule.deleteInvalidColorRecords()">
                    <span class="material-symbols-outlined" style="font-size:1rem;">delete_sweep</span>
                    잘못된 레코드 삭제 (${badRecords.length}건)
                </button>`);
        }

        UIUtils.showModal('사출 창고 컬러 데이터 정리', `
            <div style="font-size:0.82rem;color:var(--text-secondary);margin-bottom:14px;line-height:1.5;">
                마스터에 <strong>BLACK</strong>만 등록되어 있어도 입출고 이력에 <strong>BK</strong> 등 별칭이 있으면 재고가 두 줄로 나뉩니다.
                별칭 통합은 이력의 컬러를 마스터 표기로 바꿉니다. (BK → BLACK 등)
            </div>
            ${aliasRecords.length ? `
            <div style="margin-bottom:16px;">
                <div style="font-size:0.8rem;font-weight:700;color:#b45309;margin-bottom:8px;display:flex;align-items:center;gap:6px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;">palette</span>
                    별칭 불일치 — 마스터로 통합 가능 (${aliasRecords.length}건)
                </div>
                <div style="max-height:260px;overflow-y:auto;border:1px solid #fed7aa;border-radius:6px;background:#fffbeb;">
                    <table class="data-table" style="font-size:0.82rem;">
                        <thead><tr><th>차종</th><th>사출품명</th><th>현재 → 통합</th><th style="text-align:right;">건수</th></tr></thead>
                        <tbody>${aliasRows}</tbody>
                    </table>
                </div>
            </div>` : ''}
            ${badRecords.length ? `
            <div>
                <div style="font-size:0.8rem;font-weight:700;color:var(--accent-red);margin-bottom:8px;display:flex;align-items:center;gap:6px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;">delete_sweep</span>
                    삭제 대상 — 마스터 미등록·오입력 (${badRecords.length}건)
                </div>
                <div style="max-height:260px;overflow-y:auto;border:1px solid #fca5a5;border-radius:6px;background:#fff5f5;">
                    <table class="data-table" style="font-size:0.82rem;">
                        <thead><tr><th>차종</th><th>사출품명</th><th>컬러(문제)</th><th style="text-align:right;">건수</th></tr></thead>
                        <tbody>${badRows}</tbody>
                    </table>
                </div>
                <div style="margin-top:8px;padding:8px 10px;background:#fff7ed;border:1px solid #fed7aa;
                            border-radius:6px;font-size:0.78rem;color:#92400e;">
                    ⚠ 삭제하면 해당 입출고 이력이 영구 제거됩니다.
                    ${badReturnRecords.length ? ' 이 중 도장현장 반납 입고 건(' + badReturnRecords.length + '건)은 삭제 대신 "반납 대기로 되돌리기"를 쓰면 수량을 잃지 않고 컬러를 채워 다시 처리할 수 있습니다.' : ''}
                </div>
            </div>` : ''}
        `, footerBtns.join(''), 'min(900px, calc(100vw - 32px))');
    }

    /** 별칭 컬러(BK 등) 입출고 이력 일괄 삭제 — 마스터에 없는 유령 품목 제거 */
    async function deleteAliasColorRecords() {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 실행할 수 있습니다.', 'warning');
            return;
        }
        const data = Storage.getAll(STORE) || [];
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const targets = data.filter(function(d) { return _isAliasOnlyMismatch(d, materials); });
        if (!targets.length) {
            UIUtils.showToast('삭제할 별칭 레코드가 없습니다.', 'info');
            UIUtils.closeModal();
            return;
        }
        try {
            for (const rec of targets) {
                await Storage.remove(STORE, rec.id);
            }
            UIUtils.closeModal();
            UIUtils.showToast(`별칭 컬러 입출고 ${targets.length}건을 삭제했습니다.`, 'success');
            loadData();
        } catch (e) {
            UIUtils.showToast('삭제 중 오류: ' + e.message, 'error');
        }
    }

    /** 특정 품목·컬러(예: IL·BK) 입출고 이력 삭제 */
    function deleteProductColorRecords(carModel, partName, color) {
        if (!_canManageStockData()) {
            UIUtils.toast('사출창고 편집 권한이 필요합니다.', 'warning');
            return;
        }
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const data = Storage.getAll(STORE) || [];
        const decodedCar = decodeURIComponent(carModel || '');
        const decodedPart = decodeURIComponent(partName || '');
        const decodedColor = decodeURIComponent(color || '');
        const targets = data.filter(function(d) {
            if (_normKeyStr(d.carModel) !== _normKeyStr(decodedCar)) return false;
            if (_normKeyStr(d.partName) !== _normKeyStr(decodedPart)) return false;
            return _colorAliasKey(d.color) === _colorAliasKey(decodedColor) &&
                _isAliasOnlyMismatch(d, materials);
        });
        if (!targets.length) {
            UIUtils.toast('삭제할 별칭 입출고 이력이 없습니다.', 'info');
            return;
        }
        const masterColor = _resolveMasterColor(decodedCar, decodedPart, decodedColor, materials);
        UIUtils.confirm(
            `${decodedCar} · ${decodedPart} · ${decodedColor}\n` +
            `마스터에 없는 별칭 컬러 입출고 ${targets.length}건을 삭제합니다.\n` +
            (masterColor ? `(마스터 컬러: ${masterColor} — 해당 이력은 유지됩니다)` : ''),
            async function() {
                try {
                    for (const rec of targets) {
                        await Storage.remove(STORE, rec.id);
                    }
                    UIUtils.showToast(`${decodedPart} · ${decodedColor} 이력 ${targets.length}건 삭제 완료`, 'success');
                    loadData();
                } catch (e) {
                    UIUtils.showToast('삭제 중 오류: ' + e.message, 'error');
                }
            }
        );
    }

    /** 별칭 컬러(BK 등)를 마스터 표기(BLACK 등)로 일괄 통합 */
    async function migrateColorAliasRecords() {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 실행할 수 있습니다.', 'warning');
            return;
        }
        const data = Storage.getAll(STORE) || [];
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const targets = data.filter(function(d) { return _isAliasOnlyMismatch(d, materials); });
        if (!targets.length) {
            UIUtils.showToast('통합할 별칭 레코드가 없습니다.', 'info');
            UIUtils.closeModal();
            return;
        }
        try {
            let count = 0;
            for (const rec of targets) {
                const resolved = _resolveMasterColor(rec.carModel, rec.partName, rec.color, materials);
                if (!resolved || _normKeyStr(rec.color) === _normKeyStr(resolved)) continue;
                await Storage.update(STORE, rec.id, Object.assign({}, rec, { color: resolved }));
                count++;
            }
            UIUtils.closeModal();
            UIUtils.showToast(`컬러 별칭 ${count}건을 마스터 표기로 통합했습니다.`, 'success');
            loadData();
        } catch (e) {
            UIUtils.showToast('통합 중 오류: ' + e.message, 'error');
        }
    }

    /** 컬러 없이 확정된 도장현장 반납 입고를 되돌린다 — 이 창고 입고 레코드를 지우고,
     *  연결된 반납 건(PAINTING_INPUT_INVENTORY)을 다시 "반납 대기"로 되돌려 물류담당자가
     *  실물 컬러를 채워 재확인할 수 있게 한다(수량을 잃지 않는 삭제 대안). */
    async function revertSiteReturnBadRecords() {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 실행할 수 있습니다.', 'warning');
            return;
        }
        const data      = Storage.getAll(STORE) || [];
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const targets = data.filter(function(d) {
            const bad = _isInvalidColor(d.color) || !_recordMatchesMaster(d, materials);
            return bad && d.source === '도장현장 반납' && d.refReturnId;
        });
        if (!targets.length) {
            UIUtils.showToast('되돌릴 반납 입고 건이 없습니다.', 'info');
            UIUtils.closeModal();
            return;
        }
        try {
            for (const rec of targets) {
                await Storage.remove(STORE, rec.id);
                if (typeof PaintingInputModule !== 'undefined' && PaintingInputModule.revertSiteReturn) {
                    await PaintingInputModule.revertSiteReturn(rec.refReturnId);
                }
            }
            UIUtils.closeModal();
            UIUtils.showToast(`${targets.length}건을 반납 대기로 되돌렸습니다. 도장 작업 화면 또는 이 페이지의 "도장현장 반납 입고 확인 대기"에서 컬러를 채워 다시 입고 처리하세요.`, 'success');
            loadData();
        } catch (e) {
            UIUtils.showToast('되돌리는 중 오류가 발생했습니다: ' + e.message, 'error');
        }
    }

    /** 잘못된 컬러 레코드 일괄 삭제 */
    async function deleteInvalidColorRecords() {
        const data      = Storage.getAll(STORE) || [];
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];

        const badRecords = data.filter(function(d) {
            if (_isInvalidColor(d.color)) return true;
            return !_recordMatchesMaster(d, materials);
        });

        if (badRecords.length === 0) {
            UIUtils.showToast('삭제할 레코드가 없습니다.', 'info');
            UIUtils.closeModal();
            return;
        }

        try {
            for (const rec of badRecords) {
                await Storage.remove(STORE, rec.id);
            }
            UIUtils.closeModal();
            UIUtils.showToast(`${badRecords.length}건의 잘못된 레코드를 삭제했습니다.`, 'success');
            loadData();
        } catch (e) {
            UIUtils.showToast('삭제 중 오류가 발생했습니다: ' + e.message, 'error');
        }
    }

    function showStockModal() {
        const data = Storage.getAll(STORE) || [];
        const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);

        // 차종+품명+컬러 기준 InvCalc 집계
        const groups = {};
        data.forEach(function(d) {
            const carModel = _normKeyStr(d.carModel) || '-';
            const partName = _normKeyStr(d.partName) || '-';
            const color = _resolveMasterColor(carModel, partName, d.color, materials) || '-';
            const key = `${carModel}_${partName}_${color}`;
            if (!groups[key]) groups[key] = { carModel, partName, color, records: [] };
            groups[key].records.push(d);
        });
        const stockMap = {};
        Object.keys(groups).forEach(function(key) {
            const g = groups[key];
            const mat = materials.find(function(m) {
                return _normKeyStr(m.carModel) === g.carModel && _normKeyStr(m.injPartName) === g.partName;
            });
            const balance = InvCalc.lotBalances(_recordsForStockCalc(g.records));
            const lotSet = new Set();
            balance.lots.forEach(function(l) {
                if (l.lotNo !== InvCalc.UNMATCHED && l.qty > 0) lotSet.add(l.lotNo);
            });
            stockMap[key] = {
                carModel: g.carModel,
                partName: g.partName,
                color: g.color,
                supplier: '-',
                unit: 'EA',
                price: Number(mat ? mat.unitPrice : 0) || 0,
                qty: balance.total,
                lots: lotSet
            };
        });
        materials.forEach(mat => {
            if (!mat.carModel || !mat.injPartName) return;
            const carModel = _normKeyStr(mat.carModel) || '-';
            const partName = _normKeyStr(mat.injPartName) || '-';
            const color = _normKeyStr(mat.injColor) || '-';
            const key = `${carModel}_${partName}_${color}`;
            if (!stockMap[key]) {
                stockMap[key] = {
                    carModel,
                    partName,
                    color:    color,
                    supplier: '-',
                    unit:     'EA',
                    price:    Number(mat.unitPrice) || 0,
                    qty:      0,
                    lots:     new Set()
                };
            }
        });

        const rows = Object.values(stockMap).map(r => ({
            ...r,
            lots: Array.from(r.lots).sort()
        })).sort((a, b) => a.carModel.localeCompare(b.carModel) || a.partName.localeCompare(b.partName) || a.color.localeCompare(b.color));

        const carModels = UIUtils.sortCarModels(rows.map(r => r.carModel).filter(c => c !== '-'));

        const tableRows = rows.length === 0 ?
            `<tr><td colspan="6" style="text-align:center;padding:30px;color:var(--text-muted);">재고 데이터가 없습니다.</td></tr>` :
            // 표시 단계에서는 '-'(미설정) 컬러도 노출하고, 숫자형 컬러(LOT 오입력)만 제외
            rows.filter(r => r.qty >= 0 && !_isDisplayInvalidColor(r.color)).map(r => {
                const qtyColor = r.qty === 0 ? 'var(--accent-red)' : 'var(--accent-blue)';
                const lotBadges = r.lots.length > 0 ?
                    r.lots.map(l => `<span class="lot-badge-sm">${l}</span>`).join('') :
                    '<span style="color:var(--text-muted)">-</span>';
                return `
                    <tr data-car-model="${r.carModel}">
                        <td>${r.carModel}</td>
                        <td><strong>${r.partName}</strong></td>
                        <td>${r.color !== '-' ? `<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:0.8rem;background:var(--bg-secondary);border:1px solid var(--border);">${r.color}</span>` : '-'}</td>
                        <td style="text-align:right;">${UIUtils.formatNumber(r.price)}</td>
                        <td style="text-align:right;font-weight:700;color:${qtyColor};">
                            ${UIUtils.formatNumber(r.qty)}<span style="font-size:0.8rem;font-weight:400;color:var(--text-muted);margin-left:3px;">${r.unit}</span>
                        </td>
                        <td><div style="display:flex; flex-wrap:wrap; gap:4px;">${lotBadges}</div></td>
                    </tr>`;
            }).join('');

        UIUtils.showModal('사출 자재 현재 재고 현황', `
            <style>
                .lot-badge-sm {
                    display:inline-block;
                    background:var(--bg-primary);
                    border:1px solid var(--border);
                    border-radius:4px;
                    padding:1px 6px;
                    font-size:0.75rem;
                    color:var(--text-secondary);
                }
            </style>
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">
                <span class="material-symbols-outlined" style="color:var(--accent-blue);">filter_alt</span>
                <select class="form-select" id="injStockCarFilter" style="max-width:200px;"
                        onchange="InjectionWarehouseModule.filterStock()">
                    <option value="">전체 차종</option>
                    ${carModels.map(c => `<option value="${c}">${_displayCarModel(c)}</option>`).join('')}
                </select>
                <span style="font-size:0.82rem;color:var(--text-muted);">총 ${rows.length}개 품목</span>
            </div>
            <div class="data-table-wrapper">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>차종</th>
                            <th>사출명</th>
                            <th>컬러</th>
                            <th style="text-align:right;">단가</th>
                            <th style="text-align:right;">현재고</th>
                            <th>LOT 목록</th>
                        </tr>
                    </thead>
                    <tbody id="injStockTableBody">${tableRows}</tbody>
                </table>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
        `, 'lg');
    }

    function filterStock() {
        const carModel = document.getElementById('injStockCarFilter').value;
        const rows = document.querySelectorAll('#injStockTableBody tr[data-car-model]');
        rows.forEach(row => {
            row.style.display = (!carModel || row.dataset.carModel === carModel) ? '' : 'none';
        });
    }

    // ── 예약 집계 상세 팝업 ──────────────────────────────────────────
    // 사출 창고 목록의 뱃지 클릭 시 호출 — 당일 계획 / 현장 입고 필요 분리 표시
    function showReserveDetailPopup(event, encPart, encModel, encColor) {
        event.stopPropagation();

        const partName = decodeURIComponent(encPart);
        const carModel = decodeURIComponent(encModel);
        const color    = decodeURIComponent(encColor);

        // 기존 팝업이 같은 뱃지를 다시 클릭한 경우 닫기 (토글)
        const oldPopup = document.getElementById('injReserveDetailPopup');
        if (oldPopup) {
            oldPopup.remove();
            if (oldPopup.dataset.key === `${partName}|${carModel}|${color}`) return;
        }

        const detail = (typeof ProductionPlanModule !== 'undefined' && ProductionPlanModule._getInjReserveDetail)
            ? ProductionPlanModule._getInjReserveDetail(partName, carModel, color)
            : { pendingPlans: [], inProgressPlans: [], pendingTotal: 0, inProgressTotal: 0 };

        const { pendingPlans, inProgressPlans, pendingTotal, inProgressTotal } = detail;
        const acked = _getSiteInboundAckedQty(carModel, partName, color);
        const rawSiteNeed = (Number(pendingTotal) || 0) + (Number(inProgressTotal) || 0);
        const displaySiteNeed = Math.max(0, rawSiteNeed - Math.min(acked, rawSiteNeed));
        const isAdmin = _isAdminUser();
        const canEditPlan = _canEditReservedPlan();

        function _adminButtons(p) {
            if (!canEditPlan && !isAdmin) return '';
            const editBtn = canEditPlan ? `
                    <button type="button" title="수량 수정"
                        onclick="event.stopPropagation();InjectionWarehouseModule.editReservedPlan('${p.id}', ${Number(p.planQty) || 0})"
                        style="border:none;background:none;cursor:pointer;padding:1px;color:var(--accent-blue);display:flex;">
                        <span class="material-symbols-outlined" style="font-size:14px;">edit</span>
                    </button>` : '';
            const deleteBtn = isAdmin ? `
                    <button type="button" title="삭제"
                        onclick="event.stopPropagation();InjectionWarehouseModule.removeReservedPlan('${p.id}')"
                        style="border:none;background:none;cursor:pointer;padding:1px;color:var(--accent-red);display:flex;">
                        <span class="material-symbols-outlined" style="font-size:14px;">delete</span>
                    </button>` : '';
            return `<span style="display:flex;gap:2px;margin-left:2px;flex-shrink:0;">${editBtn}${deleteBtn}</span>`;
        }

        // 계획 목록 행 생성 (대기·현장입고필요 공통 — 클릭 시 도장 실적입력으로 이동)
        function _clickableRows(plans, bgColor, accentColor) {
            if (!plans.length) return `<div style="font-size:0.75rem;color:var(--text-muted);padding:4px 0;">해당 없음</div>`;
            const accent = accentColor || '#ea580c';
            return plans.map(p => `
                <div data-plan-date="${p.date || ''}" data-plan-id="${p.id || ''}"
                     style="display:flex;gap:6px;align-items:center;font-size:0.75rem;padding:4px 6px;
                            border-bottom:1px solid var(--border-color);cursor:pointer;border-radius:4px;
                            transition:background 0.15s;"
                     onmouseover="this.style.background='${bgColor}'"
                     onmouseout="this.style.background=''"
                     onclick="InjectionWarehouseModule._goToPlan(this)"
                     title="클릭하면 도장 실적입력으로 이동합니다">
                    <span class="material-symbols-outlined" style="font-size:13px;color:${accent};flex-shrink:0;">edit_note</span>
                    <span style="color:var(--text-muted);min-width:78px;flex-shrink:0;">${p.date || '-'}</span>
                    <span style="flex:1;color:var(--text-secondary);">${p.line || '-'}</span>
                    <span style="font-weight:700;white-space:nowrap;">${UIUtils.formatNumber(p.planQty)} 개</span>
                    <span style="font-size:0.68rem;background:${bgColor};border-radius:3px;padding:0 4px;white-space:nowrap;">${p.status}</span>
                    ${_adminButtons(p)}
                </div>`).join('');
        }

        const popup = document.createElement('div');
        popup.id = 'injReserveDetailPopup';
        popup.dataset.key = `${partName}|${carModel}|${color}`;
        popup.style.cssText = [
            'position:fixed','z-index:9999',
            'background:var(--bg-primary,#fff)',
            'border:1.5px solid var(--border-color)',
            'border-radius:10px',
            'box-shadow:0 8px 28px rgba(0,0,0,0.2)',
            'padding:14px 16px',
            'min-width:250px','max-width:340px',
            'font-family:inherit'
        ].join(';');

        popup.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
                <span style="font-weight:700;font-size:0.9rem;display:flex;align-items:center;gap:5px;">
                    <span class="material-symbols-outlined" style="font-size:17px;color:var(--accent-blue);">event_note</span>
                    예약 집계 상세
                </span>
                <span style="font-size:0.75rem;color:var(--text-muted);background:var(--bg-secondary);
                             padding:2px 7px;border-radius:10px;">${partName} ${color || ''}</span>
            </div>

            <!-- 요약 카드 -->
            <div style="background:var(--bg-secondary);border-radius:7px;padding:10px 12px;margin-bottom:10px;">
                <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;">
                    <span style="font-size:0.83rem;color:var(--text-secondary);">대기 계획</span>
                    <span style="font-weight:700;color:var(--accent-blue);font-size:0.92rem;">${UIUtils.formatNumber(pendingTotal)} 개</span>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;">
                    <span style="font-size:0.83rem;color:var(--text-secondary);">진행 계획 (실적 전)</span>
                    <span style="font-weight:700;color:${inProgressTotal > 0 ? '#ea580c' : 'var(--text-muted)'};font-size:0.92rem;">${UIUtils.formatNumber(inProgressTotal)} 개</span>
                </div>
                ${acked > 0 ? `
                <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;">
                    <span style="font-size:0.78rem;color:var(--text-muted);">부족 에러 처리분</span>
                    <span style="font-size:0.78rem;color:var(--text-muted);">-${UIUtils.formatNumber(Math.min(acked, rawSiteNeed))} 개</span>
                </div>` : ''}
                <div style="display:flex;justify-content:space-between;align-items:center;
                            padding:6px 0 2px;margin-top:4px;border-top:1.5px solid var(--border-color);">
                    <span style="font-size:0.85rem;font-weight:600;">현장 입고 필요</span>
                    <span style="font-weight:800;color:var(--accent-red);font-size:0.98rem;">${UIUtils.formatNumber(displaySiteNeed)} 개</span>
                </div>
            </div>

            <!-- 대기 계획 목록 -->
            ${pendingPlans.length > 0 ? `
            <div style="margin-bottom:8px;">
                <div style="font-size:0.76rem;font-weight:600;color:var(--accent-blue);
                            margin-bottom:4px;display:flex;align-items:center;gap:4px;">
                    <span class="material-symbols-outlined" style="font-size:14px;">schedule</span>
                    대기 계획 (${pendingPlans.length}건)
                </div>
                <div style="max-height:90px;overflow-y:auto;">
                    ${_clickableRows(pendingPlans, 'rgba(37,99,235,0.10)', '#2563eb')}
                </div>
            </div>` : ''}

            <!-- 진행 계획 (실적 전) 목록 -->
            ${inProgressPlans.length > 0 ? `
            <div>
                <div style="font-size:0.76rem;font-weight:600;color:#ea580c;
                            margin-bottom:4px;display:flex;align-items:center;gap:4px;">
                    <span class="material-symbols-outlined" style="font-size:14px;">play_circle</span>
                    진행 계획 · 실적 전 (${inProgressPlans.length}건)
                </div>
                <div style="max-height:90px;overflow-y:auto;">
                    ${_clickableRows(inProgressPlans, 'rgba(234,88,12,0.12)', '#ea580c')}
                </div>
            </div>` : ''}

            <div style="margin-top:8px;text-align:center;font-size:0.68rem;color:var(--text-muted);">
                합계가 현장 입고 필요량입니다. 계획 행 클릭 → 도장 실적입력
            </div>`;

        // 위치 지정 (화면 경계 보정)
        document.body.appendChild(popup);
        const rect = event.currentTarget.getBoundingClientRect();
        const pw = popup.offsetWidth, ph = popup.offsetHeight;
        let left = rect.left;
        let top  = rect.bottom + 6;
        if (left + pw > window.innerWidth  - 10) left = window.innerWidth  - pw - 10;
        if (left < 10) left = 10;
        if (top  + ph > window.innerHeight - 10) top  = rect.top - ph - 6;
        if (top  < 10) top  = 10;
        popup.style.left = left + 'px';
        popup.style.top  = top  + 'px';

        // 외부 클릭 시 닫기 (팝업 내부 클릭은 닫지 않음)
        const _close = (e) => {
            if (!popup.contains(e.target)) { popup.remove(); document.removeEventListener('click', _close); }
        };
        setTimeout(() => document.addEventListener('click', _close), 10);
    }

    // 예약/현장 입고 필요 행 클릭 → 도장 실적입력 페이지로 이동
    function _goToPlan(rowEl) {
        const planId = rowEl && rowEl.dataset ? rowEl.dataset.planId : '';
        const date = rowEl && rowEl.dataset ? rowEl.dataset.planDate : '';
        const popup = document.getElementById('injReserveDetailPopup');
        if (popup) popup.remove();

        if (planId && typeof PaintingWorkModule !== 'undefined' && typeof PaintingWorkModule.goToWorkFromPlan === 'function') {
            PaintingWorkModule.goToWorkFromPlan(planId);
            return;
        }

        // 폴백: 생산계획 페이지의 해당 날짜로 이동
        if (typeof Router !== 'undefined') {
            Router.navigate('production-plan');
            if (date && typeof ProductionPlanModule !== 'undefined' && ProductionPlanModule.selectDate) {
                setTimeout(() => ProductionPlanModule.selectDate(date), 300);
            }
        }
    }

    // ── 예약(생산계획) 수량 수정/삭제 — 관리자 전용 ──────────────────
    function editReservedPlan(id, currentQty) {
        if (!_canEditReservedPlan()) {
            UIUtils.toast('생산계획 또는 사출 창고 입력 권한이 있는 사용자만 예약 수량을 수정할 수 있습니다.', 'warning');
            return;
        }
        UIUtils.showModal('예약 수량 수정', `
            <div class="form-group">
                <label class="form-label">계획 수량</label>
                <input type="number" class="form-input" id="reservePlanQtyInput" value="${Number(currentQty) || 0}" min="0">
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="InjectionWarehouseModule._saveReservedPlanQty('${id}')">저장</button>
        `);
    }

    async function _saveReservedPlanQty(id) {
        const qty = Number(document.getElementById('reservePlanQtyInput')?.value) || 0;
        if (qty <= 0) {
            UIUtils.toast('수량을 입력하세요.', 'warning');
            return;
        }
        try {
            await Storage.update(DB.STORES.PRODUCTION_PLANS, id, { planQty: qty });
            UIUtils.closeModal();
            const popup = document.getElementById('injReserveDetailPopup');
            if (popup) popup.remove();
            UIUtils.toast('예약 수량이 수정되었습니다.', 'success');
            loadData();
        } catch (e) {
            UIUtils.toast('수정 실패: ' + e.message, 'error');
        }
    }

    function removeReservedPlan(id) {
        if (!_isAdminUser()) {
            UIUtils.toast('예약 삭제는 관리자만 가능합니다.', 'warning');
            return;
        }
        UIUtils.confirm('해당 예약(생산계획)을 삭제하시겠습니까?\n삭제 후에는 되돌릴 수 없습니다.', async () => {
            try {
                await Storage.remove(DB.STORES.PRODUCTION_PLANS, id, { reason: '사출 예약 삭제', source: '사출 창고 예약' });
                const popup = document.getElementById('injReserveDetailPopup');
                if (popup) popup.remove();
                UIUtils.toast('삭제되었습니다.', 'success');
                loadData();
            } catch (e) {
                UIUtils.toast('삭제 실패: ' + e.message, 'error');
            }
        });
    }

    return {
        render,
        _switchTab,
        loadData,
        renderInspStandby,
        clearTestInspections,
        renderCarTiles,
        filterTransactions,
        onTxCarChange,
        jumpToTxHistory,
        openConfirmStockBaselineModal,
        confirmStockBaseline,
        openEditBaselineModal,
        calcEditBaselineTotal,
        saveEditBaseline,
        deleteBaselineRecord,
        deleteInventoryRecord,
        openResetStockErrorModal,
        confirmResetStockError,
        openUnmatchedActionModal,
        confirmUnmatchedAction,
        openLinkedPaintWork,
        openManualIncomingHistory,
        fixCorruptedQtyFields,
        openBulkResetStockErrorsModal,
        removeBulkResetPreviewRow,
        confirmBulkResetStockErrors,
        showPartDetail,
        getLotBalances: function (carModel, partName, color) {
            const r = _getLotBalancesForProduct(carModel || '', partName || '', color || '');
            return { balance: r.balance, lots: r.lots };
        },
        openLotRenameModal,
        saveLotRename,
        openLotEditModal,
        saveLotEdit,
        openDeleteLotModal,
        confirmDeleteLot,
        _openAddModalForPart,
        openAddModal,
        openAddFromInspection,
        addAllFromInspection,
        _confirmAddAllFromInspection,
        addAllPendingInspections,
        _confirmAddAllPendingInspections,
        dismissPendingLot,
        openBulkDeletePendingModal,
        confirmBulkDeletePending,
        openDismissedPendingModal,
        restoreDismissedPendingLot,
        getLinkedInventoryForInspection,
        diffLinkedInboundVsInspection,
        applyInspectionQtyAdjustments,
        planInspectionPartNameChange,
        applyInspectionPartNameChange,
        findPartNameMismatches,
        openInspectionForLot,
        _editInspForStockCount,
        openPartNameMismatchModal,
        fixPartNameMismatch,
        removeLinkedInventoryRecords,
        markLinkedInventoryInspDeleted,
        findOrphanInspectionInbounds,
        renderOrphanInboundAudit,
        findDuplicateLotInbounds,
        findBaselineInflatedLots,
        openDuplicateInboundModal,
        confirmDeleteDuplicateInbound,
        openBulkCleanupModal,
        _previewBulkCleanup,
        _runBulkCleanup,
        findAdjustmentRecords,
        getPendingInboundRows,
        _commitManualInbound,
        _cancelManualInboundConflict,
        _commitInspInboundLink,
        _commitInspInboundSeparate,
        _cancelInspInboundConflict,
        removeDismissedPendingLot,
        _confirmRemoveDismissedPendingLot,
        cleanupDismissedPending,
        onModalCarModelChange,
        onModalPartChange,
        onModalColorChange,
        onOutTypeChange,
        updateLotStockList,
        onLotItemSelect,
        autoFillFIFO,
        checkInvFifoWarning,
        checkAllInvFifoWarnings,
        addInvLotRow,
        removeInvLotRow,
        calcInvLotTotal,
        openBulkPasteModal,
        handleBulkPasteInput,
        removeBulkPreviewRow,
        confirmBulkPaste,
        openStockCountModal,
        openQtyCorrectionModal,
        _qcRenderList,
        _qcPick,
        _qcUpdateDiff,
        saveQtyCorrection,
        onStockCountCarModelChange,
        filterStockCountRows,
        _addCountLotRow,
        _onCountQtyInput,
        reviewStockCount,
        saveNew,
        remove,
        openIncomingTxView,
        openOutgoingTxView,
        openLinkedInspection,
        openLinkInspectionModal,
        _confirmLinkInspection,
        goRegisterInspectionFor,
        openEditModal,
        saveEdit,
        _updateEditInvLotTotal,
        exportData,
        onLotInput,
        showStockModal,
        openColorCleanupModal,
        migrateColorAliasRecords,
        deleteAliasColorRecords,
        deleteProductColorRecords,
        deleteInvalidColorRecords,
        revertSiteReturnBadRecords,
        filterStock,
        showReserveDetailPopup,
        openSiteInboundShortageResolve,
        confirmSiteInboundShortageResolve,
        cancelSiteInboundShortagePlan,
        openActorOrderEditor,
        moveActorOrder,
        saveActorOrder,
        openReworkUsageConfirm,
        toggleReworkUsageQty,
        confirmReworkUsage,
        openReworkDispatchFromShortage,
        toggleSiteInboundShortageNotify,
        ackReworkUsageFromWork,
        isReworkSourcedPart: _isReworkSourcedPart,
        _goToPlan,
        editReservedPlan,
        _saveReservedPlanQty,
        removeReservedPlan,
        renderOutgoingListup,
        renderSiteReturns,
        isReworkSiteReturn: _isReworkSiteReturn,
        openConfirmSiteReturnModal,
        confirmSiteReturn,
        cancelSiteReturn,
        repairMisroutedReturn,
        openOutgoingListupItemModal,
        _onOutItemTypeChange,
        saveOutgoingListupItem,
        openBulkOutgoingListupModal,
        _onBulkOutTypeChange,
        saveBulkOutgoingListup,
        removeOutgoingListupRow,
        setOutgoingListupSelected,
        toggleOutgoingListupAll,
        confirmOutgoingListup
    };
})();
