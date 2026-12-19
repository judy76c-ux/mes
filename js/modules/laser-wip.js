/**
 * 재공품 현황 (통합)
 * - 탭 1: 레이져 대기품 현황  (도장 완료 → 레이져 공정 대기)
 * - 탭 2: 레이져 후 재공품 현황 (레이져 완료 → 도장-B 대기)
 * - 탭 3: 레이져 잔량 현황   (포장단위 미달 잔량, 레이져 공정 제품)
 */

var LaserWipModule = (function() {
    const STORE_LASER = DB.STORES.LASER_WORK_LOG;
    const STORE_PAINT = DB.STORES.PAINTING_WORK;
    const AFTER_WIP_HISTORY_RESET_KEY = 'laser_after_wip_history_resets_v1';
    const RESIDUAL_HISTORY_RESET_KEY = 'laser_residual_history_resets_v1';
    const AFTER_WIP_UNMATCHED_KEY = 'laser_after_wip_unmatched_actions_v1';
    const RESIDUAL_UNMATCHED_KEY = 'laser_residual_unmatched_actions_v1';

    let _activeTab = 'standby'; // 'standby' | 'after-laser' | 'after-laser-residual'
    let _afterWipHistoryResets = [];
    let _afterWipHistoryResetsLoaded = false;
    let _residualHistoryResets = [];
    let _residualHistoryResetsLoaded = false;
    let _afterWipUnmatchedActions = [];
    let _afterWipUnmatchedLoaded = false;
    let _residualUnmatchedActions = [];
    let _residualUnmatchedLoaded = false;
    let _alFilterCar = '';
    let _alFilterPart = '';
    let _resFilterCar = '';
    let _resFilterPart = '';
    let _resIncludeAs = true;   // A/S품 포장 잔량도 기본으로 보여준다(A/S 창고에 따로 잔량 화면이 없음)
    let _alFlowStart = '';
    let _alFlowEnd = '';
    let _resFlowStart = '';
    let _resFlowEnd = '';
    let _stocktakeHistWin = null;

    function _flowDefaultStart() {
        return (typeof UIUtils !== 'undefined' && UIUtils.monthAgo) ? UIUtils.monthAgo() : '';
    }

    function _flowDefaultEnd() {
        return (typeof UIUtils !== 'undefined' && UIUtils.today) ? UIUtils.today() : '';
    }

    function _ensureFlowDates(scope) {
        if (scope === 'residual') {
            if (!_resFlowStart) _resFlowStart = _flowDefaultStart();
            if (!_resFlowEnd) _resFlowEnd = _flowDefaultEnd();
            return { start: _resFlowStart, end: _resFlowEnd };
        }
        if (!_alFlowStart) _alFlowStart = _flowDefaultStart();
        if (!_alFlowEnd) _alFlowEnd = _flowDefaultEnd();
        return { start: _alFlowStart, end: _alFlowEnd };
    }

    function _flowDateKey(dateVal) {
        const s = String(dateVal || '').trim();
        if (!s) return '';
        const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
        return m ? m[1] : s.slice(0, 10);
    }

    function _inFlowDateRange(dateVal, start, end) {
        const d = _flowDateKey(dateVal);
        if (!d) return !(start || end);
        if (start && d < start) return false;
        if (end && d > end) return false;
        return true;
    }

    function _flowDateBarHtml(scope) {
        const startId = scope === 'residual' ? 'resFlowStart' : 'alFlowStart';
        const dates = _ensureFlowDates(scope);
        const endId = scope === 'residual' ? 'resFlowEnd' : 'alFlowEnd';
        const monthBtn = scope === 'residual'
            ? `<button type="button" class="btn btn-sm btn-outline" style="height:32px;white-space:nowrap;"
                    onclick="LaserWipModule.resetFlowDatesToMonth('${scope}')">최근 1개월</button>`
            : '';
        return `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span style="font-size:0.75rem;color:var(--text-muted);white-space:nowrap;">조회기간</span>
            <input type="date" class="form-input" id="${startId}" value="${_esc(dates.start)}"
                style="width:auto;min-width:138px;height:32px;"
                onkeydown="if(event.key==='Enter')LaserWipModule.applyFlowDateFilter('${scope}')">
            <span style="color:var(--text-muted);">~</span>
            <input type="date" class="form-input" id="${endId}" value="${_esc(dates.end)}"
                style="width:auto;min-width:138px;height:32px;"
                onkeydown="if(event.key==='Enter')LaserWipModule.applyFlowDateFilter('${scope}')">
            <button type="button" class="btn btn-sm btn-outline" style="height:32px;white-space:nowrap;"
                onclick="LaserWipModule.applyFlowDateFilter('${scope}')">
                <span class="material-symbols-outlined" style="font-size:1rem;">search</span> 조회
            </button>
            ${monthBtn}
        </div>`;
    }

    function _readFlowDatesFromDom(scope) {
        const startId = scope === 'residual' ? 'resFlowStart' : 'alFlowStart';
        const endId = scope === 'residual' ? 'resFlowEnd' : 'alFlowEnd';
        const sEl = document.getElementById(startId);
        const eEl = document.getElementById(endId);
        const start = sEl ? String(sEl.value || '').slice(0, 10) : '';
        const end = eEl ? String(eEl.value || '').slice(0, 10) : '';
        if (scope === 'residual') {
            _resFlowStart = start || _flowDefaultStart();
            _resFlowEnd = end || _flowDefaultEnd();
            return { start: _resFlowStart, end: _resFlowEnd };
        }
        _alFlowStart = start || _flowDefaultStart();
        _alFlowEnd = end || _flowDefaultEnd();
        return { start: _alFlowStart, end: _alFlowEnd };
    }

    function _flowFilterOpts(scope) {
        const dates = document.getElementById(scope === 'residual' ? 'resFlowStart' : 'alFlowStart')
            ? _readFlowDatesFromDom(scope)
            : _ensureFlowDates(scope);
        if (scope === 'residual') {
            return { car: _resFilterCar, part: _resFilterPart, start: dates.start, end: dates.end };
        }
        return { car: _alFilterCar, part: _alFilterPart, start: dates.start, end: dates.end };
    }

    function applyFlowDateFilter(scope) {
        const dates = _readFlowDatesFromDom(scope);
        if (dates.start && dates.end && dates.start > dates.end) {
            UIUtils.toast('시작일이 종료일보다 늦습니다.', 'warning');
            return;
        }
        if (scope === 'residual') {
            const flowEl = document.getElementById('resFlowBody');
            if (flowEl) flowEl.innerHTML = _residualFlowHistHtml(_flowFilterOpts('residual'));
            return;
        }
        const flowEl = document.getElementById('alFlowBody');
        if (flowEl) flowEl.innerHTML = _afterLaserFlowHistHtml(_flowFilterOpts('after'));
    }

    function resetFlowDatesToMonth(scope) {
        const start = _flowDefaultStart();
        const end = _flowDefaultEnd();
        if (scope === 'residual') {
            _resFlowStart = start;
            _resFlowEnd = end;
        } else {
            _alFlowStart = start;
            _alFlowEnd = end;
        }
        const startId = scope === 'residual' ? 'resFlowStart' : 'alFlowStart';
        const endId = scope === 'residual' ? 'resFlowEnd' : 'alFlowEnd';
        const sEl = document.getElementById(startId);
        const eEl = document.getElementById(endId);
        if (sEl) sEl.value = start;
        if (eEl) eEl.value = end;
        applyFlowDateFilter(scope);
    }

    function _matchCarPartFilter(row, carFilter, partFilter) {
        if (!row) return false;
        if (carFilter && String(row.carModel || '') !== carFilter) return false;
        const needle = String(partFilter || '').trim().toLowerCase();
        if (needle) {
            const hay = [row.partName || '', row.color || '', row.carModel || ''].join(' ').toLowerCase();
            if (hay.indexOf(needle) < 0) return false;
        }
        return true;
    }

    function _isAsResidualRow(row) {
        if (!row) return false;
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const car = String(row.carModel || '').trim();
        const part = String(row.partName || '').trim();
        const color = String(row.color || '').trim();
        const exact = products.find(function(p) {
            return String(p.carModel || '').trim() === car
                && String(p.partName || '').trim() === part
                && (!color || String(p.color || '').trim() === color);
        });
        const product = exact || products.find(function(p) {
            return String(p.carModel || '').trim() === car
                && String(p.partName || '').trim() === part;
        });
        return ItemType.isAs(product && product.itemType);
    }

    function _matchResidualType(row) {
        return _resIncludeAs || !_isAsResidualRow(row);
    }

    function _wipListFilterBarHtml(scope, cars, filteredCount, totalCount, carVal, partVal, includeAs) {
        const carId = scope === 'residual' ? 'resFilterCar' : 'alFilterCar';
        const partId = scope === 'residual' ? 'resFilterPart' : 'alFilterPart';
        const countId = scope === 'residual' ? 'resFilterCount' : 'alFilterCount';
        const label = scope === 'residual' ? '잔량' : '재고';
        return `
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 12px;margin:0 0 14px;
                        background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:8px;">
                <strong style="font-size:0.78rem;color:var(--text-secondary);white-space:nowrap;">
                    <span class="material-symbols-outlined" style="font-size:1rem;vertical-align:-3px;">filter_alt</span>
                    차종·품목 검색
                </strong>
                <select id="${carId}" class="form-select" style="width:auto;min-width:120px;height:34px;"
                    onchange="LaserWipModule.applyListFilter('${scope}')">
                    <option value="">전체 차종</option>
                    ${(cars || []).map(function(c) {
                        return `<option value="${_esc(c)}"${c === carVal ? ' selected' : ''}>${_esc(c)}</option>`;
                    }).join('')}
                </select>
                <input id="${partId}" class="form-input" type="search" style="width:auto;min-width:160px;height:34px;"
                    placeholder="품명·컬러 검색" value="${_esc(partVal || '')}"
                    oninput="LaserWipModule.applyListFilter('${scope}')">
                ${scope === 'residual' ? `<label style="display:inline-flex;align-items:center;gap:4px;height:34px;font-size:0.76rem;color:var(--text-secondary);white-space:nowrap;cursor:pointer;">
                    <input id="resIncludeAs" type="checkbox" ${includeAs ? 'checked' : ''}
                        onchange="LaserWipModule.applyListFilter('residual')"> A/S품 포함
                </label>` : ''}
                <button type="button" class="btn btn-sm btn-outline" style="height:34px;"
                    onclick="LaserWipModule.clearListFilter('${scope}')">초기화</button>
                <span id="${countId}" style="font-size:0.72rem;color:var(--text-muted);margin-left:auto;white-space:nowrap;">
                    ${label} ${filteredCount}/${totalCount}종
                    ${(carVal || partVal || !includeAs) ? ' · 필터 적용 중' : ''}
                </span>
            </div>`;
    }

    function applyListFilter(scope) {
        if (scope === 'residual') {
            const carEl = document.getElementById('resFilterCar');
            const partEl = document.getElementById('resFilterPart');
            const asEl = document.getElementById('resIncludeAs');
            _resFilterCar = carEl ? String(carEl.value || '') : '';
            _resFilterPart = partEl ? String(partEl.value || '') : '';
            _resIncludeAs = !!(asEl && asEl.checked);
            _refreshResidualListViews();
            return;
        }
        const carEl = document.getElementById('alFilterCar');
        const partEl = document.getElementById('alFilterPart');
        _alFilterCar = carEl ? String(carEl.value || '') : '';
        _alFilterPart = partEl ? String(partEl.value || '') : '';
        _refreshAfterLaserListViews();
    }

    function clearListFilter(scope) {
        if (scope === 'residual') {
            _resFilterCar = '';
            _resFilterPart = '';
            _resIncludeAs = true;
            const el = document.getElementById('wipTabContent');
            if (el && _activeTab === 'after-laser-residual') _renderAfterLaserResidualTab(el);
            return;
        }
        _alFilterCar = '';
        _alFilterPart = '';
        const el = document.getElementById('wipTabContent');
        if (el && _activeTab === 'after-laser') _renderAfterLaserTab(el);
    }

    function _isAdmin() {
        try {
            if (typeof AuthModule !== 'undefined' && typeof AuthModule.isAdminUser === 'function') {
                return !!AuthModule.isAdminUser();
            }
            const u = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? AuthModule.getCurrentUser() : null;
            const roles = Array.isArray(u && u.roles) ? u.roles : [u && u.role];
            return roles.some(role => String(role || '') === 'admin');
        } catch (e) { return false; }
    }

    function _canEditWip() {
        try {
            if (_isAdmin()) return true;
            return typeof AuthModule !== 'undefined' &&
                typeof AuthModule.canWritePage === 'function' &&
                AuthModule.canWritePage('laser-wip');
        } catch (e) { /* 무시 */ }
        return false;
    }

    // 수량 보정 / 이력만 리셋 — "입력"(수동입고·출고 등록)과 별개인 "수정/보정" 3단계 권한.
    // 관리/설정 > 역할별 접근 권한의 "수정/보정" 체크(레이저 작업 그룹)로 조절한다.
    function _canAdjustWip() {
        try {
            if (_isAdmin()) return true;
            return typeof AuthModule !== 'undefined' &&
                typeof AuthModule.canAdjustPage === 'function' &&
                AuthModule.canAdjustPage('laser-wip');
        } catch (e) { /* 무시 */ }
        return false;
    }

    // 잔량 수기 입/출고 기록에 남길 작성자 이름
    function _currentUserName() {
        try {
            const u = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? AuthModule.getCurrentUser() : null;
            return (u && (u.displayName || u.username)) || '';
        } catch (e) { /* 무시 */ }
        return '';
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
                    ${typeof AuthModule !== 'undefined' && AuthModule.slackChannelOptionHtml ? AuthModule.slackChannelOptionHtml(prefix + '-notify-user') : ''}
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
                    category: opts.category || 'laser-wip',
                    priority: opts.priority || 'high'
                });
            });
            if (typeof AuthModule.saveProdNotifyRecipients === 'function') {
                AuthModule.saveProdNotifyRecipients(userIds);
            }
        } catch (e) {
            console.warn('[LaserWipModule] 생산관리자 통보 실패:', e);
        }
    }

    // onclick 인자용 — URI 인코딩은 1회만. 따옴표만 이스케이프한다.
    function _jsArg(value) {
        return String(value == null ? '' : value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    }

    function _parseProductKey(keyEnc) {
        let s = String(keyEnc || '');
        for (let i = 0; i < 3; i++) {
            try {
                const d = decodeURIComponent(s);
                if (d === s) break;
                s = d;
            } catch (e) { break; }
        }
        const parts = s.split('||');
        return {
            carModel: (parts[0] || '').trim(),
            partName: (parts[1] || '').trim(),
            color: (parts[2] || '').trim()
        };
    }

    function _productKeyRaw(carModel, partName, color) {
        return `${carModel || ''}||${partName || ''}||${color || ''}`;
    }

    // 제품 마스터 품명 수정이 재고 화면에 바로 보이도록, productId가 있으면 현재 마스터 이름으로 맞춘다.
    // productId가 없어도 같은 차종·컬러에서 옛 품명이 현재 품명의 접두어로 유일하게 남으면(예: 일흥 접미사) 따라간다.
    function _productMasterIndex() {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const byId = {};
        products.forEach(function(p) {
            if (p && p.id) byId[String(p.id)] = p;
        });
        return { products: products, byId: byId };
    }

    function _withMasterIdentity(w, index) {
        if (!w || !index) return w;
        const byId = index.byId || {};
        const products = index.products || [];
        let prod = w.productId ? byId[String(w.productId)] : null;
        if (!prod) {
            const car = String(w.carModel || '').trim();
            const part = String(w.partName || '').trim();
            const color = String(w.color || '').trim();
            prod = products.find(function(p) {
                return String(p.carModel || '').trim() === car
                    && String(p.partName || '').trim() === part
                    && (!color || String(p.color || '').trim() === color);
            }) || null;
            if (!prod && part) {
                const hits = products.filter(function(p) {
                    if (String(p.carModel || '').trim() !== car) return false;
                    if (color && String(p.color || '').trim() !== color) return false;
                    const pn = String(p.partName || '').trim();
                    return pn.length > part.length && pn.indexOf(part) === 0;
                });
                if (hits.length === 1) prod = hits[0];
            }
        }
        if (!prod) return w;
        const partName = String(prod.partName || '').trim();
        const carModel = String(prod.carModel || '').trim();
        const color = String(prod.color || '').trim();
        const samePart = !partName || partName === String(w.partName || '').trim();
        const sameCar = !carModel || carModel === String(w.carModel || '').trim();
        const sameColor = !color || color === String(w.color || '').trim();
        if (samePart && sameCar && sameColor) return w;
        return Object.assign({}, w, {
            carModel: carModel || w.carModel,
            partName: partName || w.partName,
            color: color || w.color,
            productId: prod.id || w.productId
        });
    }

    function _getLaserWorks() {
        const index = _productMasterIndex();
        const raw = Storage.getAll(STORE_LASER);
        return (raw || []).map(function(w) {
            return _withMasterIdentity(w, index);
        });
    }

    // 외관검사를 거친 레이져 작업일지 id 집합.
    // 레이져 포장 잔량의 증가·감소는 "외관검사에서 양품을 포장"하는 시점에만 발생한다.
    // (작업일지만 등록되고 아직 검사 전인 건은 포장이 이뤄지지 않았으므로 잔량에 영향 없음)
    function _inspectedLaserWorkIds() {
        const set = new Set();
        (Storage.getAll(DB.STORES.LASER_INSPECTIONS) || []).forEach(function(i) {
            if (i && i.workLogId) set.add(String(i.workLogId));
        });
        return set;
    }

    function _laserWorkInspected(w, inspectedIdSet) {
        if (!w) return false;
        // 검사 동기화(_syncWorkLogFromInspection)가 남긴 필드가 하나라도 있으면 검사 완료로 본다.
        if (w.inspectionGoodQty != null || w.shippingEligibleQty != null
            || w.laserResidualQty != null || w.prevResidualQty != null) return true;
        if (w.inspectionStatus === 'completed' || w.inspectionStatus === 'partial') return true;
        if (inspectedIdSet && w.id && inspectedIdSet.has(String(w.id))) return true;
        return false;
    }

    /**
     * 잔량 이벤트의 "발생 시각" — 외관검사(포장)를 저장한 시각.
     *
     * 잔량은 외관검사에서 포장할 때만 증감하는데, 예전엔 그 이벤트를 작업일지 등록 시각으로 재생·표시했다.
     * 작업일지는 검사보다 몇 시간~며칠 먼저 등록되므로, 그 사이에 저장된 재고 실사·수기 입출고와 순서가 뒤바뀐다.
     *   (예: 09:25 작업일지 등록 → 16:12 재고 실사(80) → 16:13 검사 저장(잔량 502 발생)
     *    재생 순서가 09:25 검사 → 16:12 실사라 실사가 검사 결과를 덮어써 재고가 80 이 된다. 실제는 502)
     * 검사 저장 시각이 없는 옛 기록은 작업일지 등록 시각으로 되돌린다.
     */
    // 컷오버: 이 시각 이후 저장된 검사부터 "검사 저장 시각"으로 재생한다.
    //   그 이전 검사는 옛 방식(작업일지 등록 시각) 그대로 둔다 — 이미 재고 실사·수기 보정으로 현장 수량을 맞춰 둔
    //   과거 이력을 소급해 다시 정렬하면 LOT 배분이 틀어져 이중 계상(미차감)이 생긴다.
    const RESIDUAL_POSTING_CUTOVER = '2026-10-08T07:45:00.000Z';

    let _postMapMemo = null;
    function _inspectionPostingMap() {
        const src = Storage.getAll(DB.STORES.LASER_INSPECTIONS) || [];
        // 같은 배열(캐시)이고 건수가 그대로면 이전 결과 재사용 — 이력 한 번 그릴 때 수백 번 호출된다.
        if (_postMapMemo && _postMapMemo.src === src && _postMapMemo.len === src.length) return _postMapMemo.map;
        const map = {};
        src.forEach(function(i) {
            if (!i || !i.workLogId || !i.createdAt) return;
            if (String(i.createdAt) < RESIDUAL_POSTING_CUTOVER) return;
            const k = String(i.workLogId);
            if (!map[k] || String(i.createdAt) < map[k]) map[k] = String(i.createdAt);
        });
        _postMapMemo = { src: src, len: src.length, map: map };
        return map;
    }

    function _isoLocalDay(iso) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso || '').slice(0, 10);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    function _isoLocalStamp(iso) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return _isoLocalDay(iso) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }

    /** 작업일지의 잔량 발생 시각 { createdAt(ISO), date(로컬 YYYY-MM-DD) } */
    function _workPosting(w, postMap) {
        const at = (w && w.id && postMap && postMap[String(w.id)]) || '';
        if (at) return { createdAt: at, date: _isoLocalDay(at), fromInspection: true };
        return { createdAt: (w && (w.createdAt || w.id)) || '', date: (w && w.date) || '', fromInspection: false };
    }

    /** 외관검사 포장출고(수기출고 레코드)의 발생 시각 — 원본 작업일지의 검사 저장 시각 */
    function _packOutPosting(w, postMap) {
        if (w && w.isInspectionResidualOut && w.sourceWorkLogId) {
            const at = postMap && postMap[String(w.sourceWorkLogId)];
            if (at) return { createdAt: at, date: _isoLocalDay(at), fromInspection: true };
        }
        return { createdAt: (w && (w.createdAt || w.id)) || '', date: (w && w.date) || '', fromInspection: false };
    }

    function _getPaintWorks() {
        const index = _productMasterIndex();
        const raw = Storage.getAll(STORE_PAINT);
        return (raw || []).map(function(w) {
            return _withMasterIdentity(w, index);
        });
    }

    function _productKey(carModel, partName, color) {
        return encodeURIComponent(_productKeyRaw(carModel, partName, color));
    }

    function _sumOpeningLotsQty(openingLots) {
        return (Array.isArray(openingLots) ? openingLots : []).reduce(function(sum, lot) {
            return sum + Math.max(0, Number(lot && lot.qty) || 0);
        }, 0);
    }

    // 이력 리셋 스냅샷: openingStock(제품합)과 openingLots(LOT표)가 어긋난 기존 데이터를 보정한다.
    // (예: openingStock=0 인데 openingLots에 525가 남아 LOT표만 부풀던 문제)
    function _syncAfterWipResetOpeningStock(rows) {
        let dirty = false;
        const synced = (Array.isArray(rows) ? rows : []).map(function(row) {
            if (!row) return row;
            const lots = Array.isArray(row.openingLots) ? row.openingLots : [];
            if (!lots.length) return row;
            const lotSum = _sumOpeningLotsQty(lots);
            if (Math.abs((Number(row.openingStock) || 0) - lotSum) < 0.001) return row;
            dirty = true;
            return Object.assign({}, row, { openingStock: lotSum });
        });
        return { rows: synced, dirty: dirty };
    }

    async function _ensureAfterWipHistoryResetsLoaded(forceReload) {
        if (_afterWipHistoryResetsLoaded && !forceReload) return _afterWipHistoryResets;
        const rows = await Storage.getConfigValue(AFTER_WIP_HISTORY_RESET_KEY);
        const synced = _syncAfterWipResetOpeningStock(Array.isArray(rows) ? rows : []);
        _afterWipHistoryResets = synced.rows;
        _afterWipHistoryResetsLoaded = true;
        if (synced.dirty) {
            try { await _saveAfterWipHistoryResets(); } catch (e) { /* 보정 저장 실패 시에도 메모리 보정은 유지 */ }
        }
        return _afterWipHistoryResets;
    }

    async function _saveAfterWipHistoryResets() {
        await Storage.setConfigValue(AFTER_WIP_HISTORY_RESET_KEY, _afterWipHistoryResets);
    }

    async function _ensureResidualHistoryResetsLoaded(forceReload) {
        if (_residualHistoryResetsLoaded && !forceReload) return _residualHistoryResets;
        const rows = await Storage.getConfigValue(RESIDUAL_HISTORY_RESET_KEY);
        _residualHistoryResets = Array.isArray(rows) ? rows : [];
        _residualHistoryResetsLoaded = true;
        return _residualHistoryResets;
    }

    async function _saveResidualHistoryResets() {
        await Storage.setConfigValue(RESIDUAL_HISTORY_RESET_KEY, _residualHistoryResets);
    }

    async function _ensureAfterWipUnmatchedLoaded(forceReload) {
        if (_afterWipUnmatchedLoaded && !forceReload) return _afterWipUnmatchedActions;
        const rows = await Storage.getConfigValue(AFTER_WIP_UNMATCHED_KEY);
        _afterWipUnmatchedActions = Array.isArray(rows) ? rows : [];
        _afterWipUnmatchedLoaded = true;
        return _afterWipUnmatchedActions;
    }

    async function _saveAfterWipUnmatched() {
        await Storage.setConfigValue(AFTER_WIP_UNMATCHED_KEY, _afterWipUnmatchedActions);
    }

    async function _ensureResidualUnmatchedLoaded(forceReload) {
        if (_residualUnmatchedLoaded && !forceReload) return _residualUnmatchedActions;
        const rows = await Storage.getConfigValue(RESIDUAL_UNMATCHED_KEY);
        _residualUnmatchedActions = Array.isArray(rows) ? rows : [];
        _residualUnmatchedLoaded = true;
        return _residualUnmatchedActions;
    }

    async function _saveResidualUnmatched() {
        await Storage.setConfigValue(RESIDUAL_UNMATCHED_KEY, _residualUnmatchedActions);
    }

    function _unmatchedActionsForProduct(list, carModel, partName, color) {
        const key = _productKeyRaw(carModel, partName, color);
        return (list || []).filter(function(r) {
            if (!r) return false;
            if (r.key && r.key === key) return true;
            return _productKeyRaw(r.carModel, r.partName, r.color) === key;
        }).slice().sort(function(a, b) {
            return _eventStamp(a.date || a.createdAt).localeCompare(_eventStamp(b.date || b.createdAt));
        });
    }

    function _fmtWipStockQty(n) {
        const v = Math.round((Number(n) || 0) * 1000) / 1000;
        if (!v) return '0';
        return (typeof UIUtils !== 'undefined' && UIUtils.formatNumber) ? UIUtils.formatNumber(v) : String(v);
    }

    function _buildUnmatchedBannerHtml(opts) {
        opts = opts || {};
        const unmatchedQty = Math.max(0, Number(opts.unmatchedQty) || 0);
        if (unmatchedQty <= 0.001) return '';
        const physicalLotSum = Math.max(0, Number(opts.physicalLotSum) || 0);
        const stock = Number(opts.stock) || 0;
        const historySectionId = opts.historySectionId || '';
        const scope = opts.scope === 'residual' ? 'residual' : 'after';
        const isAdmin = _isAdmin();
        return `
            <div style="margin-bottom:14px;padding:12px 14px;border-radius:8px;
                        border:1px solid rgba(239,68,68,.35);background:rgba(239,68,68,.07);
                        font-size:0.82rem;line-height:1.55;">
                <div style="display:flex;align-items:flex-start;gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-red);flex-shrink:0;">error</span>
                    <div style="flex:1;">
                        <strong style="color:var(--accent-red);">미차감(과다출고)이 남아 있습니다.</strong>
                        <div style="margin-top:8px;padding:10px 12px;border-radius:6px;background:var(--bg-primary);border:1px solid var(--border-color);">
                            <div style="display:flex;flex-wrap:wrap;gap:12px 18px;font-size:0.8rem;">
                                <span>LOT 잔량 합계 <strong>${_fmtWipStockQty(physicalLotSum)}</strong></span>
                                <span>미차감(과다출고) <strong style="color:var(--accent-red);">−${_fmtWipStockQty(unmatchedQty)}</strong></span>
                                <span>표시 재고 <strong style="color:var(--accent-blue);">${_fmtWipStockQty(stock)}</strong></span>
                            </div>
                            <div style="margin-top:8px;color:var(--text-secondary);">
                                과거 출고가 보유 LOT보다 많아 생긴 미차감입니다. 이후 입고로 자동 상쇄되지 않으니,
                                <strong>이력을 확인</strong>한 뒤 <strong>반영</strong>할지 <strong>리셋</strong>할지 선택하세요.
                            </div>
                            <ul style="margin:8px 0 0;padding-left:18px;color:var(--text-secondary);">
                                <li><strong>반영</strong> — 현재 보유 LOT을 과다출고로 처리 → 표시 재고 <strong>${_fmtWipStockQty(stock)}</strong> → <strong>0</strong>으로 줄어듭니다 (실물이 실제로 부족했던 경우)</li>
                                <li><strong>리셋</strong> — 미차감만 0 · 표시 재고 <strong>${_fmtWipStockQty(stock)}</strong> 그대로 유지 (과거 출고 기록 자체가 착오였던 경우)</li>
                                <li><strong>이력 확인</strong> — 원인 출고를 먼저 확인</li>
                            </ul>
                            <div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px;">
                                <button type="button" class="btn btn-sm btn-outline"
                                    onclick="document.getElementById('${historySectionId}')&&document.getElementById('${historySectionId}').scrollIntoView({behavior:'smooth',block:'start'})">
                                    <span class="material-symbols-outlined" style="font-size:0.9rem;">history</span> 이력 확인
                                </button>
                                ${isAdmin ? `
                                <button type="button" class="btn btn-sm" style="background:#b45309;color:#fff;border-color:#b45309;"
                                    onclick="LaserWipModule.openUnmatchedActionModal('${scope}','${opts.carModelEnc}','${opts.partNameEnc}','${opts.colorEnc}','absorb',${unmatchedQty},${stock},${physicalLotSum})">
                                    <span class="material-symbols-outlined" style="font-size:0.9rem;">playlist_add_check</span> 반영 (재고 0)
                                </button>
                                <button type="button" class="btn btn-sm" style="background:#0369a1;color:#fff;border-color:#0369a1;"
                                    onclick="LaserWipModule.openUnmatchedActionModal('${scope}','${opts.carModelEnc}','${opts.partNameEnc}','${opts.colorEnc}','clear',${unmatchedQty},${stock},${physicalLotSum})">
                                    <span class="material-symbols-outlined" style="font-size:0.9rem;">restart_alt</span> 리셋 (재고 ${_fmtWipStockQty(stock)} 유지)
                                </button>` : `
                                <span style="font-size:0.75rem;color:var(--text-muted);align-self:center;">반영·리셋은 관리자만 실행할 수 있습니다.</span>`}
                            </div>
                        </div>
                    </div>
                </div>
            </div>`;
    }

    function _eventStamp(value) {
        return String(value || '')
            .trim()
            .replace(' ', 'T')
            .replace(/(\d{4}-\d{2}-\d{2})T?(\d{2}:\d{2})?(:\d{2})?.*$/, function(_, d, hm, sec) {
                return d + 'T' + (hm || '00:00') + (sec || ':00');
            });
    }

    // dateValue는 시각 없는 'YYYY-MM-DD'로 저장되는 경우가 많아 00:00:00으로 취급된다.
    // 같은 날짜에 이력 리셋이 일어나면 그 날 입력된 보정/수기입출고가 전부 리셋 이전으로
    // 오판되어 반영되지 않는 문제가 있어, dateValue와 createdAt이 같은 날이면
    // createdAt의 정밀 시각으로 순서를 가린다.
    function _isBeforeHistoryReset(dateValue, resetAt, createdAtValue) {
        if (!resetAt) return false;
        const resetStamp = _eventStamp(resetAt);
        if (!dateValue) return _eventStamp(createdAtValue || '') < resetStamp;
        const dateStamp = _eventStamp(dateValue);
        if (createdAtValue) {
            const createdStamp = _eventStamp(createdAtValue);
            if (createdStamp.slice(0, 10) === dateStamp.slice(0, 10)) {
                return createdStamp < resetStamp;
            }
        }
        return dateStamp < resetStamp;
    }

    /** 외관검사 포장출고(검사 저장 시 별도 생성, createdAt이 작업일지보다 늦음)는
     *  원본 작업일지의 "잔량 발생"보다 먼저 오도록 작업일지 기준 '_a_pack' 키로 정렬한다. */
    function _manualOutSeq(w, suffix) {
        if (w && w.isInspectionResidualOut && w.sourceWorkLogId) {
            const post = _packOutPosting(w, _inspectionPostingMap());
            if (post.fromInspection) return post.createdAt + '_a_pack' + suffix;
            const work = Storage.getById(STORE_LASER, w.sourceWorkLogId);
            if (work) return String(work.createdAt || work.id || '') + '_a_pack' + suffix;
        }
        return String((w && (w.createdAt || w.id)) || '') + suffix;
    }

    /** 이력 표 시각 표시용 — 외관검사 포장출고는 원본 작업일지 등록 시각으로 보여 "발생"과 같은 검사임을 맞춘다 */
    function _manualOutDisplayAt(w) {
        if (w && w.isInspectionResidualOut && w.sourceWorkLogId) {
            const post = _packOutPosting(w, _inspectionPostingMap());
            if (post.fromInspection) return post.createdAt;
            const work = Storage.getById(STORE_LASER, w.sourceWorkLogId);
            if (work && work.createdAt) return work.createdAt;
        }
        return '';
    }

    /** 이력/LOT 재생 공통 정렬 — 같은 날은 date 문자열 길이 함정(YYYY-MM-DD < YYYY-MM-DD HH:mm)을 피하고 createdAt/_seq로 순서를 가른다 */
    function _compareEventOccurrence(a, b) {
        const aDay = String((a && a.date) || '').slice(0, 10);
        const bDay = String((b && b.date) || '').slice(0, 10);
        if (aDay !== bDay) return aDay.localeCompare(bDay);
        // 같은 날: 재고 실사는 그때까지 있던 입출고를 반영한 뒤 맞춘다.
        // 실사보다 나중에 저장된 이벤트(잔량 발생·LOT 지정 등)는 실사 뒤에 두어 덮이지 않게 한다.
        const aSeq = String((a && (a._seq || a.createdAt || a.date)) || '');
        const bSeq = String((b && (b._seq || b.createdAt || b.date)) || '');
        const aIsSt = !!(a && a.type === 'stocktake_set');
        const bIsSt = !!(b && b.type === 'stocktake_set');
        if (aIsSt !== bIsSt) {
            if (aIsSt) return (bSeq && aSeq && bSeq > aSeq) ? -1 : 1;
            return (aSeq && bSeq && aSeq > bSeq) ? 1 : -1;
        }
        return aSeq.localeCompare(bSeq);
    }

    function _stocktakeCountedQty(w) {
        if (!w) return 0;
        if (w.stocktakeCountedQty != null && w.stocktakeCountedQty !== '') {
            return Math.max(0, Math.round(Number(w.stocktakeCountedQty) || 0));
        }
        const cut = Math.max(0, Math.round(Number(w.quantity) || 0));
        const book = w.stocktakeBookQty != null
            ? Math.max(0, Math.round(Number(w.stocktakeBookQty) || 0))
            : 0;
        return Math.max(0, book - cut);
    }

    // 재고 실사 기록의 LOT별 실사 수량 요약 (없으면 빈 문자열)
    function _stocktakeLotSummary(w) {
        if (!w || !Array.isArray(w.stocktakeLots) || !w.stocktakeLots.length) {
            const un = Math.round(Number(w && w.stocktakeUnassignedCounted) || 0);
            return un > 0 ? ('LOT 미지정 ' + UIUtils.formatNumber(un)) : '';
        }
        const parts = w.stocktakeLots.map(function(l) {
            return _normalizePaintLot((l && l.paintLot) || '') + '/' + _normalizeInjLot((l && l.injLot) || '')
                + ' ' + UIUtils.formatNumber(Math.round(Number(l && l.qty) || 0));
        });
        const un = Math.round(Number(w.stocktakeUnassignedCounted) || 0);
        if (un > 0) parts.push('미지정 ' + UIUtils.formatNumber(un));
        return parts.join(' · ');
    }

    function _latestResidualStocktake(carModel, partName, color) {
        const list = (_getLaserWorks()).filter(function(w) {
            if (!w || !w.isResidualStocktake || w.isResidualAuditOnly) return false;
            if ((w.carModel || '') !== carModel || (w.partName || '') !== partName) return false;
            return !color || (w.color || '') === color;
        });
        if (!list.length) return null;
        // 가장 최근 실사일. 같은 날 여러 건이면 "장부수량이 가장 큰" 건이 진짜 실사다.
        // (작은 장부 = 이미 조정된 값을 다시 센 오입력 — 예: 1739→17 직후 17→0)
        return list.slice().sort(function(a, b) {
            const dayA = String((a && a.date) || '').slice(0, 10);
            const dayB = String((b && b.date) || '').slice(0, 10);
            if (dayA !== dayB) return dayA < dayB ? -1 : 1;
            const bookA = Number(a && a.stocktakeBookQty) || 0;
            const bookB = Number(b && b.stocktakeBookQty) || 0;
            if (bookA !== bookB) return bookA - bookB;
            return String((a && (a.createdAt || a.id)) || '').localeCompare(String((b && (b.createdAt || b.id)) || ''));
        }).pop() || null;
    }

    // 실사 이후에 잔량을 바꾸는 작업·입출고가 있으면, 실사 수량을 그대로 쓰지 않는다.
    function _hasResidualMovementAfter(carModel, partName, color, stocktake) {
        if (!stocktake) return false;
        const stEv = {
            date: stocktake.date || '',
            createdAt: stocktake.createdAt || stocktake.id || '',
            type: 'stocktake_set'
        };
        const _mvPostMap = _inspectionPostingMap();
        return (_getLaserWorks()).some(function(w) {
            if (!w || w === stocktake || String(w.id || '') === String(stocktake.id || '')) return false;
            if (w.isResidualAuditOnly || w.isResidualStocktake) return false;
            if ((w.carModel || '') !== carModel || (w.partName || '') !== partName) return false;
            if (color && (w.color || '') !== color) return false;
            const related = !!(w.isResidualManualIn || w.isResidualManualOut || w.isResidualLotAdjust
                || w.isInspectionResidualOut
                || (!w.isManualOut && !w.isResidualManualIn && !w.isResidualManualOut));
            if (!related) return false;
            const mp = w.isInspectionResidualOut ? _packOutPosting(w, _mvPostMap) : _workPosting(w, _mvPostMap);
            return _compareEventOccurrence({
                date: mp.date || '',
                createdAt: mp.createdAt || w.createdAt || w.id || ''
            }, stEv) > 0;
        });
    }

    function _getAfterWipHistoryReset(carModel, partName, color) {
        const canon = _resolveWipColorKey(carModel, partName, color);
        const keys = new Set([
            _productKeyRaw(carModel, partName, color),
            _productKeyRaw(carModel, partName, canon)
        ]);
        return (_afterWipHistoryResets || []).find(function(r) {
            if (!r) return false;
            const rk = (r && r.key) || _productKeyRaw(r.carModel, r.partName, r.color);
            if (keys.has(rk)) return true;
            const rCanon = _resolveWipColorKey(r.carModel, r.partName, r.color);
            return keys.has(_productKeyRaw(r.carModel, r.partName, rCanon));
        }) || null;
    }

    function _wipColorMatches(carModel, partName, recordColor, targetColor) {
        if (!targetColor) return true;
        return _resolveWipColorKey(carModel, partName, recordColor)
            === _resolveWipColorKey(carModel, partName, targetColor);
    }

    function _getResidualHistoryReset(carModel, partName, color) {
        // 레이져 후 재공과 동일하게 컬러 표기 차이(제품/도장)를 흡수한다.
        const canon = (typeof _resolveWipColorKey === 'function')
            ? _resolveWipColorKey(carModel, partName, color)
            : String(color || '').trim();
        const keys = new Set([
            _productKeyRaw(carModel, partName, color),
            _productKeyRaw(carModel, partName, canon)
        ]);
        return (_residualHistoryResets || []).find(function(r) {
            if (!r) return false;
            const rk = (r && r.key) || _productKeyRaw(r.carModel, r.partName, r.color);
            if (keys.has(rk)) return true;
            const rCanon = (typeof _resolveWipColorKey === 'function')
                ? _resolveWipColorKey(r.carModel, r.partName, r.color)
                : String(r.color || '').trim();
            return keys.has(_productKeyRaw(r.carModel, r.partName, rCanon));
        }) || null;
    }

    // 상세 모달 상단 액션 버튼 — 품명과 분리된 전체 폭 행으로 항상 보이게
    function _detailActionBarHtml(buttonsHtml) {
        if (!buttonsHtml) return '';
        return `<div style="display:flex;flex-wrap:wrap;gap:6px;margin:0 0 14px;align-items:center;">
            ${buttonsHtml}
        </div>`;
    }

    function _escapeHtml(s) {
        return String(s ?? '').replace(/[&<>"']/g, function(ch) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
        });
    }

    function _decodeArg(value) {
        let s = String(value || '');
        for (let i = 0; i < 2; i++) {
            try {
                const d = decodeURIComponent(s);
                if (d === s) break;
                s = d;
            } catch (e) { break; }
        }
        return s;
    }

    function _isCorruptedLaserIdentity(w) {
        const cm = String(w && w.carModel || '');
        const pn = String(w && w.partName || '');
        if (!cm) return false;
        if (cm.indexOf('%7C%7C') >= 0) return true;
        if (cm.indexOf('||') >= 0 && !pn) return true;
        if ((cm.indexOf('%20') >= 0 || cm.indexOf('%5B') >= 0 || cm.indexOf('%5D') >= 0) && !pn) return true;
        return false;
    }

    async function _repairCorruptedLaserWorkRecords() {
        const all = _getLaserWorks();
        let repaired = 0;
        for (let i = 0; i < all.length; i++) {
            const w = all[i];
            if (!_isCorruptedLaserIdentity(w)) continue;
            const parsed = _parseProductKey(w.carModel);
            if (!parsed.carModel || !parsed.partName) continue;
            if (parsed.carModel === w.carModel && parsed.partName === w.partName && (parsed.color || '') === (w.color || '')) continue;
            try {
                await Storage.update(STORE_LASER, w.id, {
                    carModel: parsed.carModel,
                    partName: parsed.partName,
                    color: parsed.color || w.color || ''
                });
                repaired++;
            } catch (e) {
                console.warn('[LaserWip] repair failed:', w.id, e);
            }
        }
        if (repaired > 0) {
            console.info('[LaserWip] repaired corrupted laser work records:', repaired);
        }
        return repaired;
    }

    function _validateProductIdentity(carModel, partName, color) {
        if (!carModel || !partName) return false;
        if (carModel.indexOf('%7C') >= 0 || carModel.indexOf('||') >= 0) return false;
        if (partName.indexOf('%7C') >= 0 || partName.indexOf('||') >= 0) return false;
        return true;
    }

    // 제품 마스터에 등록된 컬러만 허용 (BK vs BK+CLEAR 같은 고아 버킷 방지)
    function _masterColorsFor(carModel, partName) {
        const car = String(carModel || '').trim();
        const part = String(partName || '').trim();
        if (!car || !part) return [];
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        return [...new Set(products
            .filter(function(p) {
                return String(p.carModel || '').trim() === car && String(p.partName || '').trim() === part;
            })
            .map(function(p) { return String(p.color || '').trim(); })
            .filter(Boolean))]
            .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });
    }

    function _assertMasterColor(carModel, partName, color) {
        const colors = _masterColorsFor(carModel, partName);
        if (!colors.length) {
            return { ok: false, colors: colors, message: '제품 마스터에 해당 차종·품명이 없습니다.' };
        }
        const c = String(color || '').trim();
        if (!c) {
            return { ok: false, colors: colors, message: '컬러를 선택해 주세요. (제품 마스터 값만 가능)' };
        }
        if (colors.indexOf(c) < 0) {
            return {
                ok: false,
                colors: colors,
                message: '컬러는 제품 마스터에 등록된 값만 사용할 수 있습니다: ' + colors.join(', ')
            };
        }
        return { ok: true, colors: colors, color: c };
    }

    function _isResidualOnlyRecord(w) {
        if (!w) return false;
        return !!(w.isResidualManualIn || w.isResidualManualOut || w.isResidualLotAdjust || w.isResidualAuditOnly);
    }

    function _colorSelectOptionsHtml(colors, selected) {
        const sel = String(selected || '').trim();
        return '<option value="">-- 컬러 선택 --</option>' +
            (colors || []).map(function(c) {
                return `<option value="${_esc(c)}"${c === sel ? ' selected' : ''}>${_esc(c)}</option>`;
            }).join('');
    }

    // 도장 LOT(YYMMDD) / 사출 LOT 문자열 정규화 — 보정 저장·집계 키 일치용
    function _normalizePaintLot(value) {
        const raw = String(value == null ? '' : value).trim();
        if (!raw || raw === '-') return '-';
        const s = raw.replace(/-/g, '');
        if (/^\d{6}$/.test(s)) return s;
        if (/^\d{8}$/.test(s)) return s.slice(2, 8);
        if (s.length > 8) return s.slice(2, 8);
        return s || raw;
    }

    // 요약 카드용 도장 LOT 표시 (중복 제거 · 오름차순)
    function _paintLotSummaryText(values) {
        const list = [...new Set((values || []).map(function(v) {
            return _normalizePaintLot(v);
        }).filter(function(v) { return v && v !== '-'; }))].sort();
        return list.length ? list.join(', ') : '-';
    }

    function _isUnassignedPaintLot(paintLot) {
        const p = String(paintLot == null ? '' : paintLot).trim();
        return !p || p === '-' || p === 'LOT 미지정';
    }

    function _isUnassignedInjLot(lotNo) {
        const l = String(lotNo == null ? '' : lotNo).trim();
        return !l || l === '-' || l === '(미확인)' || l === '수기 잔량입고';
    }

    // 페이지 상단 LOT 미지정 경고 배너
    // items: [{ carModel, partName, color, qty, onClick }]
    function _unassignedLotWarnHtml(items, opts) {
        const list = (items || []).filter(function(i) { return (Number(i.qty) || 0) > 0; });
        if (!list.length) return '';
        const accent = (opts && opts.accent) || 'var(--accent-orange,#f59e0b)';
        const hint = (opts && opts.hint) || '품목 상세에서 LOT 지정·보정으로 도장/사출 LOT를 등록하세요.';
        const title = (opts && opts.title) || 'LOT 미지정 경고';
        const bg = (opts && opts.bg) || 'rgba(245,158,11,0.10)';
        const border = (opts && opts.border) || 'rgba(245,158,11,0.38)';
        const totalQty = list.reduce(function(s, i) { return s + (Number(i.qty) || 0); }, 0);
        const preview = list.slice(0, 6).map(function(i) {
            const label = [i.carModel, i.partName, i.color && i.color !== '-' ? i.color : '']
                .filter(Boolean).join(' · ');
            const qtyTxt = UIUtils.formatNumber(i.qty) + ' EA';
            if (i.onClick) {
                return `<button type="button" onclick="${i.onClick}"
                    style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px dashed rgba(245,158,11,0.55);
                           border-radius:999px;background:rgba(255,255,255,0.7);cursor:pointer;font-size:0.74rem;
                           color:var(--text-primary);font-family:inherit;white-space:nowrap;">
                    ${_esc(label)} <strong style="color:${accent};">${qtyTxt}</strong>
                </button>`;
            }
            return `<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px dashed rgba(245,158,11,0.55);
                           border-radius:999px;background:rgba(255,255,255,0.7);font-size:0.74rem;white-space:nowrap;">
                    ${_esc(label)} <strong style="color:${accent};">${qtyTxt}</strong>
                </span>`;
        }).join('');
        const more = list.length > 6
            ? `<span style="font-size:0.74rem;color:var(--text-muted);">+${list.length - 6}종</span>`
            : '';
        return `
        <div style="margin-bottom:14px;padding:12px 14px;background:${bg};
                    border:1px solid ${border};border-radius:8px;line-height:1.45;">
            <div style="display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="font-size:1.15rem;color:${accent};flex-shrink:0;margin-top:1px;">warning</span>
                <div style="flex:1;min-width:200px;">
                    <div style="font-size:0.88rem;font-weight:700;color:${accent};">
                        ${_esc(title)}
                        <span style="font-weight:600;color:var(--text-secondary);margin-left:6px;">
                            ${list.length}종 · ${UIUtils.formatNumber(totalQty)} EA
                        </span>
                    </div>
                    <div style="font-size:0.76rem;color:var(--text-secondary);margin-top:3px;">${_esc(hint)}</div>
                    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;align-items:center;">
                        ${preview}${more}
                    </div>
                </div>
            </div>
        </div>`;
    }

    function _normalizeInjLot(value) {
        const s = String(value == null ? '' : value).trim();
        if (!s || s === '-') return '-';
        return s.split(',').map(function(p) { return p.trim(); }).filter(Boolean).join(', ');
    }

    // ── 사출 LOT / 도장 작업LOT 입력 형식 검증 (YYMMDD 6자리, 미래 날짜 금지) ──
    // YYMMDD 값이 오늘보다 미래인지 확인
    function _isFutureLotDate(value) {
        const v = String(value == null ? '' : value).trim();
        if (!/^\d{6}$/.test(v)) return false;
        const dateStr = '20' + v.substring(0, 2) + '-' + v.substring(2, 4) + '-' + v.substring(4, 6);
        const today = new Date().toISOString().slice(0, 10);
        return dateStr > today;
    }

    // 저장 시 사용 — 구체적인 사유를 담은 오류 메시지 반환(유효하면 null)
    function _lotValidationMessage(value) {
        const v = String(value == null ? '' : value).trim();
        if (v.length !== 6 || !/^\d{6}$/.test(v)) return 'YYMMDD 형식(6자리 숫자)으로 입력해 주세요.';
        const mm = parseInt(v.substring(2, 4), 10);
        const dd = parseInt(v.substring(4, 6), 10);
        if (mm < 1 || mm > 12) return '월(MM)은 01~12 범위여야 합니다.';
        if (dd < 1 || dd > 31) return '일(DD)은 01~31 범위여야 합니다.';
        if (_isFutureLotDate(v)) return '미래 날짜는 입력할 수 없습니다.';
        return null;
    }

    // 입력 중(oninput): 숫자만 남기고 6자리로 제한
    function _validateLotFormat(input) {
        if (!input) return;
        input.value = input.value.replace(/[^0-9]/g, '');
        if (input.value.length > 6) input.value = input.value.substring(0, 6);
    }

    // 포커스 아웃(onblur): 형식 검증 — YYMMDD, 월 01~12, 일 01~31, 미래 날짜 금지
    function _checkLotFormat(input) {
        if (!input) return;
        const value = input.value.trim();
        if (!value) return; // 빈 값은 저장 시점에 별도로 필수 검증
        if (value.length !== 6) {
            UIUtils.toast('LOT은 YYMMDD 형식으로 6자리여야 합니다.', 'warning');
            input.focus();
            return;
        }
        const mm = parseInt(value.substring(2, 4), 10);
        const dd = parseInt(value.substring(4, 6), 10);
        if (mm < 1 || mm > 12) {
            UIUtils.toast('월(MM)은 01~12 범위여야 합니다.', 'warning');
            input.focus();
            return;
        }
        if (dd < 1 || dd > 31) {
            UIUtils.toast('일(DD)은 01~31 범위여야 합니다.', 'warning');
            input.focus();
            return;
        }
        if (_isFutureLotDate(value)) {
            UIUtils.toast('미래 날짜는 입력할 수 없습니다.', 'warning');
            input.focus();
        }
    }

    function _residualLotKey(paintLot, injLot) {
        return _normalizePaintLot(paintLot) + '|' + _normalizeInjLot(injLot);
    }

    function _workResidualLotKeys(w) {
        const paintLots = Array.isArray(w.paintLots) && w.paintLots.length ? w.paintLots : [];
        const paintLot = paintLots.length && paintLots[0] && paintLots[0].paintDate
            ? _normalizePaintLot(paintLots[0].paintDate)
            : _normalizePaintLot(w.paintDate || w.date || '');
        const injLots = paintLots.length
            ? paintLots.map(function(l) { return _normalizeInjLot(l && l.lotNo || ''); }).filter(function(v) { return v && v !== '-'; })
            : [_normalizeInjLot(w.paintLot || w.lotNo || '')].filter(function(v) { return v && v !== '-'; });
        const injStr = injLots.length ? injLots.join(', ') : '-';
        return [_residualLotKey(paintLot, injStr)];
    }

    /**
     * 작업(외관검사 포장)이 남긴 새 잔량.
     * 저장된 laserResidualQty 가 있으면 0 이라도 그 값을 쓴다 — 예전엔 `값 || 대체계산` 이라
     * 잔량 0(기존 잔량을 써서 박스를 딱 채운 경우)이 "값 없음"으로 취급돼, 기존 잔량 사용분을
     * 빼지 않은 대체계산(양품 % 박스단위)으로 잔량이 다시 생겼다(차감 → 같은 수량 재입고).
     * 대체계산도 기존 잔량 사용분을 포함한다: (양품 + 사용한 기존 잔량) − 포장수량.
     */
    function _workNewResidualQty(w, goodQty, packUnit) {
        const saved = w ? w.laserResidualQty : undefined;
        if (saved !== undefined && saved !== null && saved !== '' && Number.isFinite(Number(saved))) {
            return Math.max(0, Number(saved));
        }
        const prevUsed = Math.max(0, Number(w && w.prevResidualQty) || 0);
        const packed = Math.max(0, Number(w && (w.shippingEligibleQty || w.packQty)) || 0);
        const available = (Number(goodQty) || 0) + prevUsed;
        if (packed > 0) return Math.max(0, available - packed);
        return packUnit > 0 ? Math.max(0, available - Math.floor(available / packUnit) * packUnit) : 0;
    }

    function _findResidualLotSourceWorks(carModel, partName, color, paintLot, injLot) {
        const targetKey = _residualLotKey(paintLot, injLot);
        return (_getLaserWorks()).filter(function(w) {
            if ((w.carModel || '') !== carModel || (w.partName || '') !== partName) return false;
            if (color && (w.color || '') !== color) return false;
            if (w.isManualOut || w.isResidualManualIn || w.isResidualManualOut) return false;
            const goodQty = Number(w.inspectionGoodQty) || Number(w.completedQty) || Number(w.quantity) || 0;
            const packUnit = Number(w.packUnit) || 0;
            const resQty = _workNewResidualQty(w, goodQty, packUnit);
            if (resQty <= 0) return false;
            return _workResidualLotKeys(w).some(function(k) { return k === targetKey; });
        });
    }

    function _getResidualLotQtyFromDetail(detail, paintLot, injLot) {
        const key = _residualLotKey(paintLot, injLot);
        const row = (detail && detail.lots || []).find(function(l) {
            return _residualLotKey(l.paintLot, l.injLot) === key;
        });
        return row ? Math.max(0, Number(row.qty) || 0) : 0;
    }

    async function _neutralizePriorLotAdjustRecords(carModel, partName, color, paintLot, injLot) {
        const targetKey = _residualLotKey(paintLot, injLot);
        const items = _getLaserWorks();
        for (let i = 0; i < items.length; i++) {
            const w = items[i];
            if ((w.carModel || '') !== carModel || (w.partName || '') !== partName) continue;
            if (color && (w.color || '') !== color) continue;
            if (!w.isResidualLotAdjust || w.isResidualAuditOnly) continue;
            if (_residualLotKey(w.residualPaintLot, w.lotNo) !== targetKey) continue;
            await Storage.update(STORE_LASER, w.id, { isResidualAuditOnly: true });
        }
    }

    // 수기 입/출고 모달을 열 때 팝업에서 넘어온 품목을 드롭다운에 자동 선택한다.
    // 제품 목록(잔량 대상)에 없는 품목이면 조용히 무시되고 수동 선택으로 진행 가능.
    function _applyPrefillSelects(prefill, carId, partId, colorId, onCarChange, onPartChange) {
        if (!prefill) return;
        setTimeout(function() {
            const carEl = document.getElementById(carId);
            if (carEl && prefill.carModel) {
                carEl.value = prefill.carModel;
                if (typeof onCarChange === 'function') { try { onCarChange(); } catch (e) {} }
            }
            setTimeout(function() {
                const partEl = document.getElementById(partId);
                if (partEl && prefill.partName) {
                    partEl.value = prefill.partName;
                    if (typeof onPartChange === 'function') { try { onPartChange(); } catch (e) {} }
                }
                setTimeout(function() {
                    const colEl = document.getElementById(colorId);
                    if (colEl && prefill.color) colEl.value = prefill.color;
                }, 0);
            }, 0);
        }, 0);
    }

    // 재공/잔량 상세 팝업의 '수량 수정'(절대 수량 지정) — 관리자·레이져운영자만
    function openAdjustAfterLaserModal(keyEnc) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        _closeDetailPopup();
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        const r = (_calcWip()).find(x => x.carModel === carModel && x.partName === partName && (x.color || '') === color);
        const currentQty = r ? Math.max(0, Number(r.wip) || 0) : 0;
        const today = new Date().toISOString().slice(0, 10);

        UIUtils.showModal('레이져 후 재공품 수량 수정', `
            <div style="background:rgba(139,92,246,0.06);border:1px solid rgba(139,92,246,0.15);border-radius:8px;padding:12px 14px;margin-bottom:14px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                    <strong>${_esc(carModel)}</strong> / ${_esc(partName)}${color ? ' / ' + _esc(color) : ''}
                </div>
                <div style="font-size:0.82rem;color:var(--text-secondary);margin-top:4px;">
                    현재 재공품 <strong style="color:var(--accent-purple,#7c3aed);">${UIUtils.formatNumber(currentQty)} EA</strong>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수정 기준일</label>
                    <input type="date" class="form-input" id="lwAdjAfterDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">수정 후 수량 (EA)</label>
                    <input type="number" class="form-input" id="lwAdjAfterQty" value="${currentQty}" min="0" placeholder="0">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">비고</label>
                <input type="text" class="form-input" id="lwAdjAfterNote" placeholder="수량 수정">
            </div>
            <div style="font-size:0.78rem;color:var(--text-muted);">
                입력한 수량과 현재 재고의 차이만큼 수동입고/출고로 반영됩니다.
            </div>
            ${_buildAdjustNotifyHtml('lwAdjAfter')}
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveAdjustAfterLaserModal('${_jsArg(keyEnc || '')}')">저장</button>
        `, 'md');
    }

    async function saveAdjustAfterLaserModal(keyEnc) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        if (!_validateProductIdentity(carModel, partName, color)) { UIUtils.toast('품목 정보가 올바르지 않습니다.', 'warning'); return; }

        const r = (_calcWip()).find(x => x.carModel === carModel && x.partName === partName && (x.color || '') === color);
        const currentQty = r ? Math.max(0, Number(r.wip) || 0) : 0;
        const targetQty = Math.max(0, parseInt((document.getElementById('lwAdjAfterQty') || {}).value || '0', 10) || 0);
        const date = (document.getElementById('lwAdjAfterDate') || {}).value || new Date().toISOString().slice(0, 10);
        const note = ((document.getElementById('lwAdjAfterNote') || {}).value || '').trim() || '수량 수정';
        const diff = targetQty - currentQty;

        if (diff === 0) {
            UIUtils.closeModal();
            UIUtils.toast('변경된 수량이 없습니다.', 'info');
            return;
        }

        if (diff > 0) {
            await Storage.add(STORE_LASER, {
                date, carModel, partName, color, quantity: diff, machine: '', note,
                isManual: true, author: _currentUserName()
            });
        } else {
            await Storage.add(STORE_LASER, {
                date, carModel, partName, color, quantity: Math.abs(diff), machine: '', note,
                isManual: true, isManualOut: true, author: _currentUserName()
            });
        }

        _sendAdjustNotify('lwAdjAfter', {
            title: '레이저 후 재공품 수량 보정 알림',
            body: [
                `차종: ${carModel}`,
                `품명: ${partName}`,
                `컬러: ${color || '-'}`,
                `수량: ${UIUtils.formatNumber(currentQty)} → ${UIUtils.formatNumber(targetQty)} EA`,
                `사유: ${note}`,
                `처리자: ${_currentUserName() || '-'}`
            ].join('\n')
        });

        UIUtils.closeModal();
        UIUtils.toast(`재공품 수량이 ${UIUtils.formatNumber(currentQty)} → ${UIUtils.formatNumber(targetQty)} EA로 수정되었습니다.`, 'success');
        refresh();
    }

    function openAdjustResidualModal(keyEnc) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        _closeDetailPopup();
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        const r = _calcLaserResidualWip().find(x => x.carModel === carModel && x.partName === partName && (x.color || '') === color);
        const currentQty = r ? Math.max(0, Number(r.residualQty) || 0) : 0;
        const packUnit = r ? Number(r.packUnit) || 0 : 0;
        const today = new Date().toISOString().slice(0, 10);

        UIUtils.showModal('레이져 잔량 수량 수정', `
            <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.18);border-radius:8px;padding:12px 14px;margin-bottom:14px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                    <strong>${_esc(carModel)}</strong> / ${_esc(partName)}${color ? ' / ' + _esc(color) : ''}
                </div>
                <div style="font-size:0.82rem;color:var(--text-secondary);margin-top:4px;">
                    현재 잔량 <strong style="color:var(--accent-orange,#f59e0b);">${UIUtils.formatNumber(currentQty)} EA</strong>
                    ${packUnit ? `<span style="margin-left:8px;color:var(--text-muted);">포장단위 ${UIUtils.formatNumber(packUnit)}</span>` : ''}
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수정 기준일</label>
                    <input type="date" class="form-input" id="lwAdjResDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">수정 후 잔량 (EA)</label>
                    <input type="number" class="form-input" id="lwAdjResQty" value="${currentQty}" min="0" placeholder="0">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">비고</label>
                <input type="text" class="form-input" id="lwAdjResNote" placeholder="수량 수정">
            </div>
            <div style="font-size:0.78rem;color:var(--text-muted);">
                입력한 잔량과 현재 잔량의 차이만큼 수동입고/출고로 반영됩니다.
            </div>
            ${_buildAdjustNotifyHtml('lwAdjRes')}
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveAdjustResidualModal('${_jsArg(keyEnc || '')}')">저장</button>
        `, 'md');
    }

    async function saveAdjustResidualModal(keyEnc) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        if (!_validateProductIdentity(carModel, partName, color)) { UIUtils.toast('품목 정보가 올바르지 않습니다.', 'warning'); return; }

        const r = _calcLaserResidualWip().find(x => x.carModel === carModel && x.partName === partName && (x.color || '') === color);
        const currentQty = r ? Math.max(0, Number(r.residualQty) || 0) : 0;
        const packUnit = r ? Number(r.packUnit) || 0 : 0;
        const targetQty = Math.max(0, parseInt((document.getElementById('lwAdjResQty') || {}).value || '0', 10) || 0);
        const date = (document.getElementById('lwAdjResDate') || {}).value || new Date().toISOString().slice(0, 10);
        const note = ((document.getElementById('lwAdjResNote') || {}).value || '').trim() || '수량 수정';
        const diff = targetQty - currentQty;

        if (diff === 0) {
            UIUtils.closeModal();
            UIUtils.toast('변경된 수량이 없습니다.', 'info');
            return;
        }

        if (diff > 0) {
            await Storage.add(STORE_LASER, {
                date, carModel, partName, color, quantity: diff, note, packUnit,
                isManual: true, isResidualManualIn: true, author: _currentUserName()
            });
        } else {
            await Storage.add(STORE_LASER, {
                date, carModel, partName, color, quantity: Math.abs(diff), note, packUnit,
                isManual: true, isResidualManualOut: true, author: _currentUserName()
            });
        }

        _sendAdjustNotify('lwAdjRes', {
            title: '레이저 잔량 수량 보정 알림',
            body: [
                `차종: ${carModel}`,
                `품명: ${partName}`,
                `컬러: ${color || '-'}`,
                `잔량: ${UIUtils.formatNumber(currentQty)} → ${UIUtils.formatNumber(targetQty)} EA`,
                `사유: ${note}`,
                `처리자: ${_currentUserName() || '-'}`
            ].join('\n')
        });

        UIUtils.closeModal();
        UIUtils.toast(`잔량이 ${UIUtils.formatNumber(currentQty)} → ${UIUtils.formatNumber(targetQty)} EA로 수정되었습니다.`, 'success');
        refresh();
    }

    // 재공/잔량 상세 팝업의 '수량 수정'(수동입고/출고) 진입 — 관리자·레이져운영자만
    function adjustAfterLaserFromPopup(keyEnc, mode) {
        if (!_canEditWip()) { UIUtils.toast('관리자·레이져운영자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        _closeDetailPopup();
        const prefill = _parseProductKey(keyEnc);
        if (mode === 'out') openAfterLaserOut(prefill); else openAfterLaserInput(prefill);
    }
    function adjustResidualFromPopup(keyEnc, mode) {
        if (!_canEditWip()) { UIUtils.toast('관리자·레이져운영자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        _closeDetailPopup();
        const prefill = _parseProductKey(keyEnc);
        if (mode === 'out') openResidualOut(prefill); else openResidualInput(prefill);
    }

    const TABS = [
        { id: 'standby',     label: '레이져 대기품 현황',    icon: 'hourglass_top' },
        { id: 'after-laser', label: '레이져 후 재공품 현황', icon: 'bolt' },
        { id: 'after-laser-residual', label: '레이져 포장 잔량 현황', icon: 'inventory_2' }
    ];
    const TAB_STATE_KEY = 'mes_laser_wip_tab';

    function _saveActiveTab() {
        try { sessionStorage.setItem(TAB_STATE_KEY, _activeTab); } catch (e) { /* 무시 */ }
    }

    function _restoreActiveTab() {
        try {
            const saved = sessionStorage.getItem(TAB_STATE_KEY);
            if (saved && TABS.some(function(t) { return t.id === saved; })) {
                _activeTab = saved;
            }
        } catch (e) { /* 무시 */ }
    }

    function _actionBtn(label, icon, onclick, color) {
        const col = color || 'var(--text-primary)';
        return `<button type="button" onclick="${onclick}"
            style="display:flex;align-items:center;gap:5px;padding:6px 13px;border:1px solid var(--border-color);
                   border-radius:7px;background:#fff;cursor:pointer;font-size:0.84rem;color:${col};
                   font-family:inherit;white-space:nowrap;transition:background 0.15s;"
            onmouseover="this.style.background='var(--bg-secondary)'"
            onmouseout="this.style.background='#fff'">
            <span class="material-symbols-outlined" style="font-size:16px;color:${col};">${icon}</span>${label}
        </button>`;
    }

    function _tabNav() {
        // 재공품 현황 레이아웃 → 상단 LaserProcessUI 메뉴로 이동
        // 수동입고/수동출고 → 숨김 (수량 보정·상세에서 처리)
        return '';
    }
    function render(container) {
        _restoreActiveTab();
        const activePageId = _activeTab === 'standby' ? 'laser-wip-standby'
            : (_activeTab === 'after-laser' ? 'laser-wip-after' : 'laser-wip-residual');
        container.innerHTML = `
        <div class="fade-in-up">
            ${LaserProcessUI.renderSection(activePageId)}
            <div id="wipTabNav">${_tabNav()}</div>
            <div id="wipTabContent"></div>
        </div>`;
        _repairCorruptedLaserWorkRecords().finally(function() {
            Promise.all([
                _ensureAfterWipHistoryResetsLoaded(),
                _ensureResidualHistoryResetsLoaded(),
                _ensureAfterWipUnmatchedLoaded(),
                _ensureResidualUnmatchedLoaded()
            ]).finally(function() {
                _renderTabContent();
            });
        });
    }

    // ── 탭 전환 ──────────────────────────────────────────────────────────
    function switchTab(tab) {
        _activeTab = tab;
        _saveActiveTab();
        const container = document.getElementById('contentArea');
        if (container) { render(container); return; }
        const navEl = document.getElementById('wipTabNav');
        if (navEl) navEl.innerHTML = _tabNav();
        _renderTabContent();
    }

    function openTab(tab) {
        _activeTab = TABS.some(t => t.id === tab) ? tab : 'standby';
        _saveActiveTab();
        if (typeof Router !== 'undefined' && Router.navigate) {
            Router.navigate('laser-wip');
            return;
        }
        const navEl = document.getElementById('wipTabNav');
        if (navEl) navEl.innerHTML = _tabNav();
        _renderTabContent();
    }

    // ── 탭 컨텐츠 렌더 ───────────────────────────────────────────────────
    function _renderTabContent() {
        const el = document.getElementById('wipTabContent');
        if (!el) return;
        if (_activeTab === 'standby') {
            _renderStandbyTab(el);
        } else if (_activeTab === 'after-laser') {
            _renderAfterLaserTab(el);
        } else {
            _renderAfterLaserResidualTab(el);
        }
    }

    // ── 탭 1: 레이져 대기품 현황 ─────────────────────────────────────────
    function _renderStandbyTab(el) {
        el.innerHTML = `
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:16px;padding:10px 14px;
                        background:rgba(245,158,11,0.07);border-left:3px solid var(--accent-orange);border-radius:0 8px 8px 0;">
                <span class="material-symbols-outlined" style="font-size:1.2rem;color:var(--accent-orange);">hourglass_top</span>
                <div>
                    <div style="font-size:0.92rem;font-weight:700;color:var(--accent-orange);">레이져 대기품 현황</div>
                    <div style="font-size:0.76rem;color:var(--text-muted);">도장 완료 후 레이져 공정 대기 재공품</div>
                </div>
            </div>
            <div id="lsbContentWrapper"></div>`;

        const wrapper = document.getElementById('lsbContentWrapper');
        if (wrapper && typeof LaserStandbyModule !== 'undefined') {
            LaserStandbyModule.renderContentOnly(wrapper);
        }
    }

    // ── 탭 2: 레이져 후 재공품 현황 ──────────────────────────────────────
    function _afterLaserInventoryHtml(rows) {
        const carGroups = {};
        (rows || []).forEach(r => {
            const car = r.carModel || '차종 미지정';
            if (!carGroups[car]) carGroups[car] = [];
            carGroups[car].push(r);
        });

        const carCards = Object.entries(carGroups)
            .sort(([a],[b]) => a.localeCompare(b, 'ko'))
            .map(([carModel, items]) => {
                const carWip = items.reduce((s,r) => s + (r.wip > 0 ? r.wip : 0), 0);
                const itemRows = items
                    .sort((a,b) => (a.partName||'').localeCompare(b.partName||'', 'ko'))
                    .map(r => {
                        const wipColor   = r.wip > 0 ? 'var(--accent-green)' : (r.wip < 0 ? 'var(--accent-red)' : 'var(--text-muted)');
                        const displayQty = Math.max(0, Number(r.wip) || 0);
                        const excessQty  = r.wip < 0 ? Math.abs(Number(r.wip) || 0) : 0;
                        const statusText = r.wip > 0 ? '도장 투입 대기'
                            : (excessQty > 0 ? `오류(초과 ${excessQty.toLocaleString('ko-KR')})` : '소진');
                        const encKey = _productKey(r.carModel, r.partName, r.color || '');
                        const paintLotText = r.paintLotSummary || '-';
                        const um = Math.max(0, Number(r.unmatched) || 0);
                        const unmatchedBadge = um > 0.001
                            ? `<span title="과다 출고(미차감) ${_fmtWipStockQty(um)} EA" style="margin-left:4px;font-size:0.64rem;font-weight:700;color:var(--accent-red);background:rgba(239,68,68,.10);border:1px solid rgba(239,68,68,.35);border-radius:4px;padding:0 4px;white-space:nowrap;">⚠ 미차감 ${_fmtWipStockQty(um)}</span>`
                            : '';
                        return `<tr style="border-bottom:1px solid var(--border-color);cursor:pointer;"
                                    onclick="LaserWipModule.showWipDetail('${encKey}', event)"
                                    onmouseover="this.style.background='rgba(139,92,246,0.06)'"
                                    onmouseout="this.style.background=''">
                            <td style="padding:5px 8px;font-size:0.8rem;font-weight:600;line-height:1.28;white-space:normal;word-break:break-word;min-width:140px;max-width:200px;">
                                <span style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;" title="${_esc(r.partName)}">${_esc(r.partName)}</span>${unmatchedBadge}
                            </td>
                            <td style="padding:5px 6px;font-size:0.75rem;color:var(--text-muted);white-space:nowrap;">${_wipColorDisplayHtml(r.carModel, r.partName, r.color || '')}</td>
                            <td style="padding:5px 6px;font-family:monospace;font-size:0.72rem;color:var(--accent-green);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:96px;" title="${_esc(paintLotText)}">${_esc(paintLotText)}</td>
                            <td style="padding:5px 8px;text-align:right;white-space:nowrap;">
                                <span style="font-size:0.9rem;font-weight:800;color:${wipColor};">${displayQty.toLocaleString('ko-KR')}</span>
                                <span style="font-size:0.68rem;color:var(--text-muted);margin-left:1px;">EA</span>
                            </td>
                            <td style="padding:5px 8px;font-size:0.7rem;color:${wipColor};white-space:nowrap;">${statusText}
                                ${um > 0.001 ? `<button type="button" class="btn btn-sm btn-outline" style="margin-left:6px;padding:2px 6px;font-size:0.66rem;color:var(--accent-red);border-color:rgba(220,38,38,.4);"
                                    onclick="event.stopPropagation();LaserWipModule.showWipDetail('${encKey}', event)">
                                    <span class="material-symbols-outlined" style="font-size:0.78rem;vertical-align:-2px;">history</span> 미차감 이력
                                </button>` : ''}
                                <span class="material-symbols-outlined" style="font-size:11px;vertical-align:middle;opacity:0.5;margin-left:2px;">open_in_new</span>
                            </td>
                        </tr>`;
                    }).join('');
                return `
                <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;break-inside:avoid;margin-bottom:10px;">
                    <div style="background:var(--accent-purple,#7c3aed);color:#fff;padding:7px 10px;
                                display:flex;align-items:center;justify-content:space-between;">
                        <span style="font-weight:700;font-size:0.85rem;display:flex;align-items:center;gap:5px;">
                            <span class="material-symbols-outlined" style="font-size:0.95rem;">directions_car</span>
                            ${_esc(carModel)}
                            <span style="font-size:0.7rem;font-weight:400;opacity:0.85;">${items.length}종</span>
                        </span>
                        <div style="font-size:0.75rem;">재공 <strong>${UIUtils.formatNumber(carWip)}</strong> EA</div>
                    </div>
                    <table style="width:max-content;min-width:100%;border-collapse:collapse;background:var(--bg-primary);table-layout:auto;">
                        <thead>
                            <tr style="background:var(--bg-secondary);">
                                <th style="padding:4px 8px;text-align:left;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);">품명</th>
                                <th style="padding:4px 6px;text-align:left;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">컬러</th>
                                <th style="padding:4px 6px;text-align:left;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">도장 LOT</th>
                                <th style="padding:4px 8px;text-align:right;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">재공품</th>
                                <th style="padding:4px 8px;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">상태</th>
                            </tr>
                        </thead>
                        <tbody>${itemRows || '<tr><td colspan="5" style="padding:12px 8px;text-align:center;font-size:0.8rem;color:var(--text-muted);">내역 없음</td></tr>'}</tbody>
                    </table>
                </div>`;
            }).join('');

        return carCards
            ? `<div style="column-count:2;column-gap:10px;">${carCards}</div>`
            : `<div style="text-align:center;padding:40px;color:var(--text-muted);">
                <span class="material-symbols-outlined" style="font-size:2.5rem;display:block;opacity:0.3;margin-bottom:8px;">check_circle</span>
                ${(_alFilterCar || _alFilterPart) ? '검색 조건에 맞는 재공품이 없습니다.' : '현재 레이져 후 재공품이 없습니다.'}
               </div>`;
    }

    function _refreshAfterLaserListViews() {
        const rows = _calcWip();
        const filtered = rows.filter(function(r) {
            return _matchCarPartFilter(r, _alFilterCar, _alFilterPart);
        });
        const countEl = document.getElementById('alFilterCount');
        if (countEl) {
            countEl.textContent = '재고 ' + filtered.length + '/' + rows.length + '종'
                + ((_alFilterCar || _alFilterPart) ? ' · 필터 적용 중' : '');
        }
        const invEl = document.getElementById('alInvBody');
        if (invEl) invEl.innerHTML = _afterLaserInventoryHtml(filtered);
        const flowEl = document.getElementById('alFlowBody');
        if (flowEl) flowEl.innerHTML = _afterLaserFlowHistHtml(_flowFilterOpts('after'));
    }

    function _renderAfterLaserTab(el) {
        const rows       = _calcWip();
        const unmatchedRows = rows.filter(function(r) { return (Number(r.unmatched) || 0) > 0.001; });
        const totalLaser = rows.reduce((s,r) => s + r.laserQty, 0);
        const totalPaint = rows.reduce((s,r) => s + r.paintBQty, 0);
        const totalWip   = rows.reduce((s,r) => s + (r.wip > 0 ? r.wip : 0), 0);
        const waitCount  = rows.filter(r => r.wip > 0).length;
        const filtered   = rows.filter(function(r) {
            return _matchCarPartFilter(r, _alFilterCar, _alFilterPart);
        });
        const cars = [...new Set(rows.map(function(r) { return r.carModel; }).filter(Boolean))]
            .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });
        const unassignedWarn = _unassignedLotWarnHtml(
            rows.filter(function(r) { return (Number(r.unassignedQty) || 0) > 0; })
                .map(function(r) {
                    const encKey = _productKey(r.carModel, r.partName, r.color || '');
                    return {
                        carModel: r.carModel,
                        partName: r.partName,
                        color: r.color,
                        qty: r.unassignedQty,
                        onClick: "LaserWipModule.showWipDetail('" + encKey + "')"
                    };
                }),
            {
                accent: 'var(--accent-orange,#f59e0b)',
                hint: '도장/사출 LOT가 없는 재공 재고가 있습니다. 품목 상세에서 LOT 보정·수동입출고로 등록하세요.'
            }
        );

        el.innerHTML = `
            ${unassignedWarn}
            <div class="stat-cards" style="margin-bottom:16px;">
                <div class="stat-card purple">
                    <div class="stat-card-value">${UIUtils.formatNumber(totalLaser)}</div>
                    <div class="stat-card-label">검사 양품 (EA)</div>
                </div>
                <div class="stat-card blue">
                    <div class="stat-card-value">${UIUtils.formatNumber(totalPaint)}</div>
                    <div class="stat-card-label">도장 투입 (EA)</div>
                </div>
                <div class="stat-card green">
                    <div class="stat-card-value">${UIUtils.formatNumber(totalWip)}</div>
                    <div class="stat-card-label">현재 재공품 (EA)</div>
                </div>
                <div class="stat-card">
                    <div class="stat-card-value">${waitCount}</div>
                    <div class="stat-card-label">대기 품종 수</div>
                </div>
            </div>
            ${_wipListFilterBarHtml('after', cars, filtered.length, rows.length, _alFilterCar, _alFilterPart)}
            <div class="card" style="margin-bottom:20px;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">inventory_2</span> 재공 재고 현황</h4>
                    <div style="display:flex;align-items:center;gap:10px;">
                        <span style="font-size:0.75rem;color:var(--text-muted);">레이져 완료 − 도장 투입 = 재공품 (레이져→도장 공정 제품만)</span>
                        ${_isAdmin() && unmatchedRows.length ? `<button class="btn btn-sm" style="font-size:0.76rem;white-space:nowrap;background:#0369a1;color:#fff;border-color:#0369a1;"
                            onclick="LaserWipModule.openBulkUnmatchedReset('after')">
                            <span class="material-symbols-outlined" style="font-size:0.95rem;">restart_alt</span> 전체 리셋 (${unmatchedRows.length}종)
                        </button>` : ''}
                    </div>
                </div>
                <div class="card-body" id="alInvBody" style="padding:16px;display:flex;flex-direction:column;gap:14px;">
                    ${_afterLaserInventoryHtml(filtered)}
                </div>
            </div>
            <div class="card">
                <div class="card-header" style="flex-wrap:wrap;gap:8px;align-items:center;">
                    <h4><span class="material-symbols-outlined">table_rows</span> 입출고 현황</h4>
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-left:auto;">
                        <span style="font-size:0.75rem;color:var(--text-muted);">입고(레이져 완료) · 출고(도장 투입)</span>
                        ${_flowDateBarHtml('after')}
                    </div>
                </div>
                <div class="card-body" id="alFlowBody" style="padding:0;">
                    ${_afterLaserFlowHistHtml(_flowFilterOpts('after'))}
                </div>
            </div>
            ${_canEditWip() ? `
            <div class="card" style="margin-top:20px;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">edit_note</span> 수기 입출고 내역 관리
                        <span style="font-size:0.78rem;color:var(--text-muted);font-weight:400;">(관리자·레이져운영자 전용)</span>
                    </h4>
                    ${_actionBtn('신규 등록', 'add', "LaserWipModule.openAfterLaserInput()", 'var(--accent-green)')}
                </div>
                <div class="card-body" style="padding:0;">
                    ${_manualEntriesTableHtml()}
                </div>
            </div>` : ''}`;
    }

    // ── 레이져 후 재공품 수기 입출고 내역 관리 (관리자 전용) ──────────────
    function _afterLaserManualEntries() {
        return (_getLaserWorks())
            .filter(w => w.isManual && !w.isResidualManualIn && !w.isResidualManualOut)
            .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    }

    function _manualEntriesTableHtml() {
        const entries = _afterLaserManualEntries();
        if (!entries.length) {
            return `<div style="text-align:center;padding:24px;color:var(--text-muted);">등록된 수기 입출고 내역이 없습니다.</div>`;
        }
        return `
        <div class="data-table-wrapper">
            <table class="data-table" style="font-size:0.83rem;">
                <thead><tr>
                    <th>날짜</th><th>구분</th><th>차종</th><th>품명</th><th>컬러</th>
                    <th style="text-align:right;">수량(EA)</th><th>비고</th><th>관리</th>
                </tr></thead>
                <tbody>
                    ${entries.map(w => {
                        const isOut = !!w.isManualOut;
                        const badge = isOut
                            ? `<span style="color:var(--accent-red);font-weight:700;">출고</span>`
                            : `<span style="color:var(--accent-green);font-weight:700;">입고</span>`;
                        return `<tr>
                            <td style="white-space:nowrap;">${_esc(w.date || '-')}</td>
                            <td>${badge}</td>
                            <td>${_esc(w.carModel || '-')}</td>
                            <td>${_esc(w.partName || '-')}</td>
                            <td>${_esc(w.color || '-')}</td>
                            <td style="text-align:right;">${UIUtils.formatNumber(w.quantity || 0)}</td>
                            <td style="font-size:0.8rem;color:var(--text-muted);">${_esc(w.note || '-')}</td>
                            <td style="white-space:nowrap;">
                                <button class="btn btn-sm btn-outline" onclick="LaserWipModule.openEditManualEntry('${w.id}')">수정</button>
                                ${_isAdmin() ? `<button class="btn btn-sm btn-danger" onclick="LaserWipModule.removeManualEntry('${w.id}')">삭제</button>` : ''}
                            </td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>`;
    }

    function openEditManualEntry(id) {
        if (!_canEditWip()) {
            UIUtils.toast('레이져 후 재공품 입력 권한이 있는 사용자만 수정할 수 있습니다.', 'warning');
            return;
        }
        const entry = (_getLaserWorks()).find(w => w.id === id);
        if (!entry) { UIUtils.toast('내역을 찾을 수 없습니다.', 'warning'); return; }
        const isOut = !!entry.isManualOut;
        const products = _getPaintBProducts();
        const carModels = [...new Set(products.map(p => p.carModel).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const carModel = entry.carModel || '';
        const partName = entry.partName || '';
        const color = entry.color || '';
        const partNames = [...new Set(products
            .filter(p => !carModel || p.carModel === carModel)
            .map(p => p.partName).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        if (partName && partNames.indexOf(partName) < 0) partNames.push(partName);
        const colors = _masterColorsFor(carModel, partName);
        if (color && colors.indexOf(color) < 0) colors.push(color);
        const paintLot = _normalizePaintLot(entry.paintDate || entry.paintLot || '') || '';
        const injLot = String(entry.lotNo || entry.paintLot || '').trim();

        UIUtils.showModal(`레이져 후 재공품 수기 ${isOut ? '출고' : '입고'} 수정`, `
            <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px;">컬러는 제품 마스터에 등록된 값만 선택할 수 있습니다.</div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">날짜</label>
                    <input type="date" class="form-input" id="lwEditDate" value="${_esc(entry.date || '')}">
                </div>
                <div class="form-group">
                    <label class="form-label">차종 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="lwEditCarModel" onchange="LaserWipModule.onEditManualCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(m => `<option value="${_esc(m)}"${m === carModel ? ' selected' : ''}>${_esc(m)}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">품명 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="lwEditPartName" onchange="LaserWipModule.onEditManualPartChange()">
                        <option value="">-- 품명 선택 --</option>
                        ${partNames.map(n => `<option value="${_esc(n)}"${n === partName ? ' selected' : ''}>${_esc(n)}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">컬러 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="lwEditColor">
                        ${_colorSelectOptionsHtml(colors, color)}
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수량 (EA)</label>
                    <input type="number" class="form-input" id="lwEditQty" min="1" value="${_esc(entry.quantity || 0)}">
                </div>
                <div class="form-group">
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="lwEditNote" value="${_esc(entry.note || '')}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">도장 LOT (YYMMDD)</label>
                    <input type="text" class="form-input" id="lwEditPaintLot" value="${_esc(paintLot === '-' ? '' : paintLot)}" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div class="form-group">
                    <label class="form-label">사출 LOT (YYMMDD)</label>
                    <input type="text" class="form-input" id="lwEditInjLot" value="${_esc(injLot)}" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveEditManualEntry('${id}')">저장</button>
        `, 'lg');
    }

    function onEditManualCarChange() {
        const carModel = (document.getElementById('lwEditCarModel') || {}).value || '';
        const products = _getPaintBProducts().filter(p => !carModel || p.carModel === carModel);
        const partNames = [...new Set(products.map(p => p.partName).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const partEl = document.getElementById('lwEditPartName');
        if (partEl) {
            partEl.innerHTML = '<option value="">-- 품명 선택 --</option>' +
                partNames.map(n => `<option value="${_esc(n)}">${_esc(n)}</option>`).join('');
        }
        const colorEl = document.getElementById('lwEditColor');
        if (colorEl) colorEl.innerHTML = '<option value="">-- 컬러 선택 --</option>';
    }

    function onEditManualPartChange() {
        const carModel = (document.getElementById('lwEditCarModel') || {}).value || '';
        const partName = (document.getElementById('lwEditPartName') || {}).value || '';
        const colorEl = document.getElementById('lwEditColor');
        if (colorEl) colorEl.innerHTML = _colorSelectOptionsHtml(_masterColorsFor(carModel, partName), '');
    }

    async function saveEditManualEntry(id) {
        if (!_canEditWip()) return;
        const date     = (document.getElementById('lwEditDate')     || {}).value || '';
        const carModel = (document.getElementById('lwEditCarModel') || {}).value.trim() || '';
        const partName = (document.getElementById('lwEditPartName') || {}).value.trim() || '';
        const color    = (document.getElementById('lwEditColor')    || {}).value.trim() || '';
        const quantity = parseInt((document.getElementById('lwEditQty') || {}).value || '0', 10);
        const note     = (document.getElementById('lwEditNote')     || {}).value.trim() || '';
        const paintDate = ((document.getElementById('lwEditPaintLot') || {}).value || '').trim();
        const lotNo = ((document.getElementById('lwEditInjLot') || {}).value || '').trim();

        if (!date || !carModel || !partName || !quantity || quantity <= 0) {
            UIUtils.toast('날짜, 차종, 품명, 수량(1 이상)은 필수입니다.', 'warning');
            return;
        }
        const colorCheck = _assertMasterColor(carModel, partName, color);
        if (!colorCheck.ok) {
            UIUtils.toast(colorCheck.message, 'warning');
            return;
        }
        if (paintDate) {
            const err = _lotValidationMessage(paintDate);
            if (err) { UIUtils.toast('도장 LOT: ' + err, 'warning'); return; }
        }
        if (lotNo) {
            const err = _lotValidationMessage(lotNo);
            if (err) { UIUtils.toast('사출 LOT: ' + err, 'warning'); return; }
        }

        await Storage.update(STORE_LASER, id, {
            date, carModel, partName, color: colorCheck.color, quantity, note,
            paintDate: paintDate || '',
            lotNo: lotNo || '',
            paintLot: lotNo || paintDate || ''
        });
        UIUtils.closeModal();
        UIUtils.toast('수기 내역이 수정되었습니다.', 'success');
        refresh();
    }

    function removeManualEntry(id) {
        if (!_isAdmin()) { UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning'); return; }
        UIUtils.confirm('이 수기 등록 내역을 삭제하시겠습니까?', async () => {
            await Storage.remove(STORE_LASER, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            refresh();
        });
    }

    function _summaryCard(label, value, icon, color) {
        return `
        <div style="background:var(--bg-card);border:1px solid var(--border-color);border-radius:10px;padding:14px 16px;">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                <span class="material-symbols-outlined" style="font-size:1.1rem;color:${color};">${icon}</span>
                <span style="font-size:0.78rem;color:var(--text-secondary);font-weight:500;">${label}</span>
            </div>
            <div style="font-size:1.4rem;font-weight:700;color:${color};">${UIUtils.formatNumber(value)}
                <span style="font-size:0.8rem;font-weight:400;color:var(--text-muted);">EA</span>
            </div>
        </div>`;
    }

    function _renderAfterLaserResidualTab(el) {
        _ensureFlowDates('residual');
        const rows          = _calcLaserResidualWip();
        const displayRows   = rows.filter(_matchResidualType);
        const unmatchedRows = displayRows.filter(function(r) { return (Number(r.unmatched) || 0) > 0.001; });
        const inStockRows   = displayRows.filter(function(r) { return (Number(r.residualQty) || 0) > 0; });
        const totalResidual = inStockRows.reduce((s,r) => s + r.residualQty, 0);
        const totalGood     = displayRows.reduce((s,r) => s + r.goodQty, 0);
        const totalShip     = displayRows.reduce((s,r) => s + r.fullBoxQty, 0);
        const filtered      = displayRows.filter(function(r) {
            return _matchCarPartFilter(r, _resFilterCar, _resFilterPart);
        });
        const cars = [...new Set(displayRows.map(function(r) { return r.carModel; }).filter(Boolean))]
            .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });
        const unassignedWarn = _unassignedLotWarnHtml(
            displayRows.filter(function(r) { return (Number(r.unassignedQty) || 0) > 0; })
                .map(function(r) {
                    const encKey = _productKey(r.carModel, r.partName, r.color || '');
                    return {
                        carModel: r.carModel,
                        partName: r.partName,
                        color: r.color,
                        qty: r.unassignedQty,
                        onClick: "LaserWipModule.showResidualDetail('" + encKey + "')"
                    };
                }),
            {
                accent: 'var(--accent-orange,#f59e0b)',
                hint: '도장/사출 LOT가 없는 잔량이 있습니다. 품목 상세의 「LOT 지정」으로 등록하세요.'
            }
        );

        el.innerHTML = `
            ${unassignedWarn}
            <div class="stat-cards" style="margin-bottom:16px;">
                <div class="stat-card orange">
                    <div class="stat-card-value">${UIUtils.formatNumber(totalResidual)}</div>
                    <div class="stat-card-label">총 재고 (EA)</div>
                </div>
                <div class="stat-card">
                    <div class="stat-card-value">${inStockRows.length}</div>
                    <div class="stat-card-label">잔량 품목 수</div>
                </div>
                <div class="stat-card green">
                    <div class="stat-card-value">${UIUtils.formatNumber(totalShip)}</div>
                    <div class="stat-card-label">출하가능 (EA)</div>
                </div>
                <div class="stat-card blue">
                    <div class="stat-card-value">${UIUtils.formatNumber(totalGood)}</div>
                    <div class="stat-card-label">총 양품 (EA)</div>
                </div>
            </div>
            ${_wipListFilterBarHtml('residual', cars, filtered.length, displayRows.length, _resFilterCar, _resFilterPart, _resIncludeAs)}
            <div class="card" style="margin-bottom:20px;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">inventory_2</span> 잔량 재고 현황</h4>
                    <div style="display:flex;align-items:center;gap:10px;">
                        <span style="font-size:0.75rem;color:var(--text-muted);">포장단위 미달 잔량 · 재고 0(소진) 품목 포함</span>
                        ${_isAdmin() && unmatchedRows.length ? `<button class="btn btn-sm" style="font-size:0.76rem;white-space:nowrap;background:#0369a1;color:#fff;border-color:#0369a1;"
                            onclick="LaserWipModule.openBulkUnmatchedReset('residual')">
                            <span class="material-symbols-outlined" style="font-size:0.95rem;">restart_alt</span> 전체 리셋 (${unmatchedRows.length}종)
                        </button>` : ''}
                        ${_canAdjustWip() && inStockRows.length ? `<button class="btn btn-sm btn-outline" style="font-size:0.76rem;white-space:nowrap;"
                            onclick="LaserWipModule.openResidualBulkCleanup()">
                            <span class="material-symbols-outlined" style="font-size:0.95rem;">fact_check</span> 재고 실사
                        </button>` : ''}
                        <button class="btn btn-sm btn-outline" style="font-size:0.76rem;white-space:nowrap;"
                            onclick="LaserWipModule.openResidualStocktakeHistWindow()">
                            <span class="material-symbols-outlined" style="font-size:0.95rem;">open_in_new</span> 실사 이력
                        </button>
                    </div>
                </div>
                <div class="card-body" id="resInvBody" style="padding:16px;display:flex;flex-direction:column;gap:14px;">
                    ${_residualInventoryHtml(filtered)}
                </div>
            </div>
            <div class="card">
                <div class="card-header" style="flex-wrap:wrap;gap:8px;align-items:center;">
                    <h4><span class="material-symbols-outlined">table_rows</span> 입출고 현황</h4>
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-left:auto;">
                        <span style="font-size:0.75rem;color:var(--text-muted);">최근 1개월 · 입고(잔량 발생·수동입고) · 출고(외관검사 포장출고·수동출고)</span>
                        ${_flowDateBarHtml('residual')}
                    </div>
                </div>
                <div class="card-body" id="resFlowBody" style="padding:0;">
                    ${_residualFlowHistHtml({ car: _resFilterCar, part: _resFilterPart, start: _resFlowStart, end: _resFlowEnd })}
                </div>
            </div>
            ${_canEditWip() ? `
            <div class="card" style="margin-top:20px;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">edit_note</span> 잔량 수기 입출고 내역 관리
                        <span style="font-size:0.78rem;color:var(--text-muted);font-weight:400;">(관리자·레이져운영자 전용)</span>
                    </h4>
                    ${_actionBtn('신규 등록', 'add', "LaserWipModule.openResidualInput()", 'var(--accent-green)')}
                </div>
                <div class="card-body" style="padding:0;">
                    ${_residualManualEntriesTableHtml()}
                </div>
            </div>` : ''}`;
    }

    function _residualInventoryHtml(rows) {
        const carGroups = {};
        (rows || []).forEach(r => {
            const car = r.carModel || '차종 미지정';
            if (!carGroups[car]) carGroups[car] = [];
            carGroups[car].push(r);
        });

        const carCards = Object.entries(carGroups)
            .sort(([a],[b]) => a.localeCompare(b, 'ko'))
            .map(([carModel, items]) => {
                const carResidual = items.reduce((s,r) => s + r.residualQty, 0);
                const itemRows = items
                    .sort((a,b) => (a.partName||'').localeCompare(b.partName||'', 'ko'))
                    .map(r => {
                        const encKey = _productKey(r.carModel, r.partName, r.color || '');
                        const paintLotText = r.paintLotSummary || '-';
                        const qty = Math.max(0, Number(r.residualQty) || 0);
                        const qtyColor = qty > 0 ? 'var(--accent-orange,#f59e0b)' : 'var(--text-muted)';
                        const um = Math.max(0, Number(r.unmatched) || 0);
                        const unmatchedBadge = um > 0.001
                            ? `<span title="과다 출고(미차감) ${_fmtWipStockQty(um)} EA" style="margin-left:4px;font-size:0.64rem;font-weight:700;color:var(--accent-red);background:rgba(239,68,68,.10);border:1px solid rgba(239,68,68,.35);border-radius:4px;padding:0 4px;white-space:nowrap;">⚠ 미차감 ${_fmtWipStockQty(um)}</span>`
                            : '';
                        return `
                    <tr style="border-bottom:1px solid var(--border-color);cursor:pointer;${qty <= 0 ? 'opacity:0.78;' : ''}"
                        onclick="LaserWipModule.showResidualDetail('${encKey}', event)"
                        onmouseover="this.style.background='rgba(245,158,11,0.07)'"
                        onmouseout="this.style.background=''">
                        <td style="padding:5px 8px;font-size:0.8rem;font-weight:600;line-height:1.28;white-space:normal;word-break:break-word;min-width:140px;max-width:200px;">
                            <span style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;" title="${_esc(r.partName)}">${_esc(r.partName)}</span>${unmatchedBadge}
                        </td>
                        <td style="padding:5px 6px;font-size:0.75rem;color:var(--text-muted);white-space:nowrap;">${r.color && r.color !== '-' ? _esc(r.color) : ''}</td>
                        <td style="padding:5px 6px;font-family:monospace;font-size:0.72rem;color:var(--accent-green);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:96px;" title="${_esc(paintLotText)}">${_esc(paintLotText)}</td>
                        <td style="padding:5px 8px;text-align:right;white-space:nowrap;">
                            <span style="font-size:0.9rem;font-weight:800;color:${qtyColor};">${UIUtils.formatNumber(qty)}</span>
                            <span style="font-size:0.68rem;color:var(--text-muted);margin-left:1px;">EA</span>
                        </td>
                        <td style="padding:5px 8px;font-size:0.75rem;color:var(--text-muted);white-space:nowrap;">${r.packUnit ? UIUtils.formatNumber(r.packUnit) : '-'}
                            ${um > 0.001 ? `<button type="button" class="btn btn-sm btn-outline" style="margin-left:6px;padding:2px 6px;font-size:0.66rem;color:var(--accent-red);border-color:rgba(220,38,38,.4);"
                                onclick="event.stopPropagation();LaserWipModule.showResidualDetail('${encKey}', event)">
                                <span class="material-symbols-outlined" style="font-size:0.78rem;vertical-align:-2px;">history</span> 미차감 이력
                            </button>` : ''}
                            <span class="material-symbols-outlined" style="font-size:11px;vertical-align:middle;opacity:0.5;margin-left:2px;">open_in_new</span>
                        </td>
                    </tr>`;
                    }).join('');
                return `
                <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;break-inside:avoid;margin-bottom:10px;">
                    <div style="background:var(--accent-orange,#f59e0b);color:#fff;padding:7px 10px;
                                display:flex;align-items:center;justify-content:space-between;">
                        <span style="font-weight:700;font-size:0.85rem;display:flex;align-items:center;gap:5px;">
                            <span class="material-symbols-outlined" style="font-size:0.95rem;">directions_car</span>
                            ${_esc(carModel)}
                            <span style="font-size:0.7rem;font-weight:400;opacity:0.85;">${items.length}종</span>
                        </span>
                        <div style="font-size:0.75rem;">잔량 <strong>${UIUtils.formatNumber(carResidual)}</strong> EA</div>
                    </div>
                    <table style="width:max-content;min-width:100%;border-collapse:collapse;background:var(--bg-primary);table-layout:auto;">
                        <thead>
                            <tr style="background:var(--bg-secondary);">
                                <th style="padding:4px 8px;text-align:left;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);">품명</th>
                                <th style="padding:4px 6px;text-align:left;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">컬러</th>
                                <th style="padding:4px 6px;text-align:left;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">도장 LOT</th>
                                <th style="padding:4px 8px;text-align:right;font-size:0.68rem;color:var(--accent-orange,#f59e0b);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">잔량</th>
                                <th style="padding:4px 8px;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">포장단위</th>
                            </tr>
                        </thead>
                        <tbody>${itemRows || '<tr><td colspan="5" style="padding:12px 8px;text-align:center;font-size:0.8rem;color:var(--text-muted);">내역 없음</td></tr>'}</tbody>
                    </table>
                </div>`;
            }).join('');

        return carCards
            ? `<div style="column-count:2;column-gap:10px;">${carCards}</div>`
            : `<div style="text-align:center;padding:40px;color:var(--text-muted);">
                <span class="material-symbols-outlined" style="font-size:2.5rem;display:block;opacity:0.3;margin-bottom:8px;">check_circle</span>
                ${(_resFilterCar || _resFilterPart) ? '검색 조건에 맞는 품목이 없습니다.' : '잔량 이력이 있는 품목이 없습니다.'}
               </div>`;
    }

    function _refreshResidualListViews() {
        const rows = _calcLaserResidualWip().filter(_matchResidualType);
        const filtered = rows.filter(function(r) {
            return _matchCarPartFilter(r, _resFilterCar, _resFilterPart);
        });
        const countEl = document.getElementById('resFilterCount');
        if (countEl) {
            countEl.textContent = '잔량 ' + filtered.length + '/' + rows.length + '종'
                + ((_resFilterCar || _resFilterPart || !_resIncludeAs) ? ' · 필터 적용 중' : '');
        }
        const invEl = document.getElementById('resInvBody');
        if (invEl) invEl.innerHTML = _residualInventoryHtml(filtered);
        const flowEl = document.getElementById('resFlowBody');
        if (flowEl) flowEl.innerHTML = _residualFlowHistHtml(_flowFilterOpts('residual'));
        _syncResidualStocktakeHistWindow();
    }

    function _residualStocktakeEntries() {
        return (_getLaserWorks())
            .filter(function(w) { return !!(w && w.isResidualStocktake); })
            .sort(function(a, b) {
                const da = String(b.date || '').localeCompare(String(a.date || ''));
                if (da) return da;
                return String(b.createdAt || b.id || '').localeCompare(String(a.createdAt || a.id || ''));
            });
    }

    /** 실사 일시 — date 에 시각이 없으면(날짜만 저장) 등록 시각(createdAt)에서 시:분을 가져온다 */
    function _stocktakeStamp(w) {
        const raw = String(w.date || '').trim();
        const day = raw.slice(0, 10);
        const m = raw.match(/(\d{2}:\d{2})/);
        if (m && m[1] !== '00:00') return day + ' ' + m[1];
        const t = w.createdAt ? new Date(w.createdAt) : null;
        if (t && !isNaN(t.getTime())) {
            const hh = String(t.getHours()).padStart(2, '0');
            const mm = String(t.getMinutes()).padStart(2, '0');
            return day + ' ' + hh + ':' + mm;
        }
        return day || '-';
    }

    function _residualStocktakeHistHtml(filter) {
        filter = filter || {};
        const popup = !!filter.popup;
        const entries = _residualStocktakeEntries().filter(function(w) {
            return _matchResidualType(w)
                && _matchCarPartFilter(w, filter.car || '', filter.part || '');
        });
        if (!entries.length) {
            return `<div style="text-align:center;padding:28px;color:var(--text-muted,#64748b);font-size:0.84rem;">
                ${filter.car || filter.part ? '검색 조건에 맞는 재고 실사 이력이 없습니다.' : '재고 실사 이력이 없습니다.'}
            </div>`;
        }
        const canDel = _isAdmin();
        const rows = entries.map(function(w) {
            const book = w.stocktakeBookQty != null ? Math.round(Number(w.stocktakeBookQty) || 0) : null;
            const counted = w.stocktakeCountedQty != null ? Math.round(Number(w.stocktakeCountedQty) || 0) : null;
            const cut = Math.round(Number(w.quantity) || 0);
            const isIncr = !!w.isResidualManualIn;
            const encKey = _productKey(w.carModel || '', w.partName || '', w.color || '');
            const safeId = String(w.id || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            const detailFn = popup
                ? `lwStDetail('${encKey}')`
                : `LaserWipModule.showResidualDetail('${encKey}')`;
            const deleteFn = popup
                ? `lwStDelete('${safeId}')`
                : `LaserWipModule.removeResidualManualEntry('${safeId}')`;
            return `<tr data-search="${_esc((w.date || '') + ' ' + (w.carModel || '') + ' ' + (w.partName || '') + ' ' + (w.color || '') + ' ' + (w.note || '') + ' ' + (w.author || '') + ' ' + _stocktakeLotSummary(w))}">
                <td style="white-space:nowrap;padding:8px 10px;">${_esc(_stocktakeStamp(w))}</td>
                <td style="white-space:nowrap;padding:8px 10px;"><strong>${_esc(w.carModel || '-')}</strong></td>
                <td style="white-space:nowrap;padding:8px 10px;">${_esc(w.partName || '-')}</td>
                <td style="white-space:nowrap;padding:8px 10px;">${_esc(w.color && w.color !== '-' ? w.color : '-')}</td>
                <td style="padding:8px 10px;font-size:0.78rem;color:var(--text-secondary,#475569);max-width:320px;white-space:normal;">${_esc(_stocktakeLotSummary(w) || '-')}</td>
                <td style="text-align:right;white-space:nowrap;padding:8px 10px;">${book != null ? UIUtils.formatNumber(book) : '-'}</td>
                <td style="text-align:right;white-space:nowrap;padding:8px 10px;font-weight:700;color:var(--accent-orange,#f59e0b);">${counted != null ? UIUtils.formatNumber(counted) : '-'}</td>
                <td style="text-align:right;white-space:nowrap;padding:8px 10px;font-weight:700;color:${isIncr ? 'var(--accent-green,#16a34a)' : 'var(--accent-red)'};">${cut ? (isIncr ? '+' : '−') + UIUtils.formatNumber(cut) : '-'}</td>
                <td style="white-space:nowrap;padding:8px 10px;font-size:0.8rem;color:var(--text-muted,#64748b);">${_esc(w.note || '-')}</td>
                <td style="white-space:nowrap;padding:8px 10px;font-size:0.8rem;color:var(--text-secondary,#475569);">${_esc(w.author || '-')}</td>
                <td style="white-space:nowrap;padding:8px 10px;">
                    <button type="button" class="btn btn-sm btn-outline" onclick="event.stopPropagation();${detailFn}">품목</button>
                    ${canDel ? `<button type="button" class="btn btn-sm btn-danger" onclick="event.stopPropagation();${deleteFn}">삭제</button>` : ''}
                </td>
            </tr>`;
        }).join('');
        return `
        <div class="data-table-wrapper" style="overflow-x:auto;">
            <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;font-size:0.84rem;">
                <thead>
                    <tr>
                        <th style="white-space:nowrap;padding:8px 10px;">실사일</th>
                        <th style="white-space:nowrap;padding:8px 10px;">차종</th>
                        <th style="white-space:nowrap;padding:8px 10px;">품명</th>
                        <th style="white-space:nowrap;padding:8px 10px;">컬러</th>
                        <th style="white-space:nowrap;padding:8px 10px;">LOT별 실사</th>
                        <th style="text-align:right;white-space:nowrap;padding:8px 10px;">장부</th>
                        <th style="text-align:right;white-space:nowrap;padding:8px 10px;">실사</th>
                        <th style="text-align:right;white-space:nowrap;padding:8px 10px;">조정</th>
                        <th style="white-space:nowrap;padding:8px 10px;">비고</th>
                        <th style="white-space:nowrap;padding:8px 10px;">작성자</th>
                        <th style="white-space:nowrap;padding:8px 10px;">관리</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        <div style="padding:8px 12px;font-size:0.75rem;color:var(--text-muted,#64748b);">${entries.length}건 · 최신순</div>`;
    }

    function _residualStocktakeHistWindowHtml() {
        const cssHref = (function() {
            const link = document.querySelector('link[rel="stylesheet"][href*="style.css"]');
            return link && link.href ? link.href : 'css/style.css';
        })();
        const iconHref = 'https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@24,400,0,0&display=swap';
        const tableHtml = _residualStocktakeHistHtml({ popup: true });
        const count = _residualStocktakeEntries().length;
        return `<!DOCTYPE html>
<html lang="ko"><head>
<meta charset="UTF-8">
<title>레이져 잔량 재고 실사 이력</title>
<link rel="stylesheet" href="${_esc(iconHref)}">
<link rel="stylesheet" href="${_esc(cssHref)}">
<style>
  body{margin:0;padding:16px 18px 24px;background:var(--bg-primary,#f1f5f9);color:var(--text-primary,#0f172a);
    font-family:Inter,'Malgun Gothic',sans-serif;}
  .lw-st-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;}
  .lw-st-head h1{margin:0;font-size:1.15rem;display:flex;align-items:center;gap:8px;}
  .lw-st-head p{margin:4px 0 0;font-size:0.8rem;color:var(--text-muted,#64748b);}
  .lw-st-search{min-width:220px;}
  .card{background:var(--bg-secondary,#fff);border:1px solid var(--border-color,#e2e8f0);border-radius:10px;}
</style>
</head><body>
  <div class="lw-st-head">
    <div>
      <h1><span class="material-symbols-outlined">fact_check</span> 재고 실사 이력</h1>
      <p>현장 카운트·미출고 보정 내역 · 삭제 시 잔량이 복원됩니다 · ${count}건</p>
    </div>
    <div style="display:flex;align-items:center;gap:8px;">
      <input type="search" id="lwStFilter" class="form-input lw-st-search" placeholder="차종·품명·컬러 검색"
        oninput="lwStFilterRows(this.value)">
      <button type="button" class="btn btn-outline btn-sm" onclick="window.print()">인쇄</button>
    </div>
  </div>
  <div class="card" id="lwStBody">${tableHtml}</div>
<script>
function lwStOpener(){
  try{
    return (window.opener && !window.opener.closed && window.opener.LaserWipModule)
      ? window.opener.LaserWipModule : null;
  }catch(e){ return null; }
}
function lwStDetail(key){
  var m = lwStOpener();
  if(!m || !m.showResidualDetail){ alert('원본 MES 창이 닫혀 있습니다.'); return; }
  m.showResidualDetail(key);
  try{ window.opener.focus(); }catch(e){}
}
function lwStDelete(id){
  var m = lwStOpener();
  if(!m || !m.removeResidualManualEntry){ alert('원본 MES 창이 닫혀 있습니다.'); return; }
  m.removeResidualManualEntry(id);
}
function lwStFilterRows(q){
  q = String(q||'').toLowerCase().trim();
  var rows = document.querySelectorAll('#lwStBody tbody tr');
  var shown = 0;
  for(var i=0;i<rows.length;i++){
    var hay = (rows[i].getAttribute('data-search')||rows[i].textContent||'').toLowerCase();
    var ok = !q || hay.indexOf(q)>=0;
    rows[i].style.display = ok ? '' : 'none';
    if(ok) shown++;
  }
}
<\/script>
</body></html>`;
    }

    function _syncResidualStocktakeHistWindow() {
        if (!_stocktakeHistWin || _stocktakeHistWin.closed) return;
        try {
            _stocktakeHistWin.document.open();
            _stocktakeHistWin.document.write(_residualStocktakeHistWindowHtml());
            _stocktakeHistWin.document.close();
        } catch (e) { /* ignore */ }
    }

    function openResidualStocktakeHistWindow() {
        const html = _residualStocktakeHistWindowHtml();
        if (_stocktakeHistWin && !_stocktakeHistWin.closed) {
            try {
                _stocktakeHistWin.document.open();
                _stocktakeHistWin.document.write(html);
                _stocktakeHistWin.document.close();
                _stocktakeHistWin.focus();
                return;
            } catch (e) {
                _stocktakeHistWin = null;
            }
        }
        const win = window.open('', 'lwResidualStocktakeHist', 'width=1280,height=820,scrollbars=yes,resizable=yes');
        if (!win) {
            UIUtils.toast('팝업이 차단되었습니다. 브라우저에서 팝업을 허용해 주세요.', 'warning');
            return;
        }
        _stocktakeHistWin = win;
        win.document.write(html);
        win.document.close();
        win.focus();
    }

    function scrollToResidualStocktakeHist() {
        openResidualStocktakeHistWindow();
    }

    // ── 레이져 잔량 수기 입출고 내역 관리 (관리자 전용) ────────────────
    function _residualManualEntries() {
        return (_getLaserWorks())
            .filter(w => w.isResidualManualIn || w.isResidualManualOut)
            .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    }

    function _residualManualEntriesTableHtml() {
        const entries = _residualManualEntries();
        if (!entries.length) {
            return `<div style="text-align:center;padding:24px;color:var(--text-muted);">등록된 수기 입출고 내역이 없습니다.</div>`;
        }
        return `
        <div class="data-table-wrapper">
            <table class="data-table" style="font-size:0.83rem;">
                <thead><tr>
                    <th>날짜</th><th>구분</th><th>차종</th><th>품명</th><th>컬러</th>
                    <th style="text-align:right;">수량(EA)</th><th>비고</th><th>작성자</th><th>관리</th>
                </tr></thead>
                <tbody>
                    ${entries.map(w => {
                        const isOut = !!w.isResidualManualOut;
                        const badge = w.isResidualStocktake
                            ? `<span style="color:#0369a1;font-weight:700;">재고 실사</span>`
                            : (w.isInspectionResidualOut
                            ? `<span style="color:#7c3aed;font-weight:700;">포장출고</span>`
                            : (isOut
                                ? `<span style="color:var(--accent-red);font-weight:700;">출고</span>`
                                : `<span style="color:var(--accent-green);font-weight:700;">입고</span>`));
                        return `<tr>
                            <td style="white-space:nowrap;">${_esc(w.date || '-')}</td>
                            <td>${badge}</td>
                            <td>${_esc(w.carModel || '-')}</td>
                            <td>${_esc(w.partName || '-')}</td>
                            <td>${_esc(w.color || '-')}</td>
                            <td style="text-align:right;">${UIUtils.formatNumber(w.quantity || 0)}</td>
                            <td style="font-size:0.8rem;color:var(--text-muted);">${_esc(w.note || '-')}</td>
                            <td style="font-size:0.8rem;color:var(--text-secondary);">${_esc(w.author || '-')}</td>
                            <td style="white-space:nowrap;">
                                <button class="btn btn-sm btn-outline" onclick="LaserWipModule.openEditResidualManualEntry('${w.id}')">수정</button>
                                ${_isAdmin() ? `<button class="btn btn-sm btn-danger" onclick="LaserWipModule.removeResidualManualEntry('${w.id}')">삭제</button>` : ''}
                            </td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>`;
    }

    function openEditResidualManualEntry(id) {
        if (!_canEditWip()) {
            UIUtils.toast('레이져 후 재공품 입력 권한이 있는 사용자만 수정할 수 있습니다.', 'warning');
            return;
        }
        const entry = (_getLaserWorks()).find(w => w.id === id);
        if (!entry) { UIUtils.toast('내역을 찾을 수 없습니다.', 'warning'); return; }
        const isOut = !!entry.isResidualManualOut;
        const isLotAdj = !!entry.isResidualLotAdjust;
        const products = _getResidualProducts();
        const carModels = [...new Set(products.map(p => p.carModel).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const carModel = entry.carModel || '';
        const partName = entry.partName || '';
        const color = entry.color || '';
        const partNames = [...new Set(products
            .filter(p => !carModel || p.carModel === carModel)
            .map(p => p.partName).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        if (partName && partNames.indexOf(partName) < 0) partNames.push(partName);
        const colors = _masterColorsFor(carModel, partName);
        if (color && colors.indexOf(color) < 0) colors.push(color);
        const paintLot = _normalizePaintLot(entry.residualPaintLot || entry.paintDate || '') || '';
        const injLot = String(entry.lotNo || '').trim();
        const qtyVal = isLotAdj && entry.residualLotAbsoluteQty != null
            ? Math.max(0, Number(entry.residualLotAbsoluteQty) || 0)
            : (entry.quantity || 0);
        const modalTitle = isLotAdj
            ? '레이져 잔량 LOT 보정 수정'
            : (`레이져 잔량 수기 ${isOut ? '출고' : '입고'} 수정`);

        UIUtils.showModal(modalTitle, `
            <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px;">컬러는 제품 마스터에 등록된 값만 선택할 수 있습니다.${isLotAdj ? ' LOT 보정은 수정 후 잔량(절대값)을 입력합니다.' : ''}</div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">날짜</label>
                    <input type="date" class="form-input" id="lwResEditDate" value="${_esc(entry.date || '')}">
                </div>
                <div class="form-group">
                    <label class="form-label">차종 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="lwResEditCarModel" onchange="LaserWipModule.onEditResidualCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(m => `<option value="${_esc(m)}"${m === carModel ? ' selected' : ''}>${_esc(m)}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">품명 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="lwResEditPartName" onchange="LaserWipModule.onEditResidualPartChange()">
                        <option value="">-- 품명 선택 --</option>
                        ${partNames.map(n => `<option value="${_esc(n)}"${n === partName ? ' selected' : ''}>${_esc(n)}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">컬러 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="lwResEditColor">
                        ${_colorSelectOptionsHtml(colors, color)}
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">${isLotAdj ? '수정 후 잔량 (EA)' : '수량 (EA)'}</label>
                    <input type="number" class="form-input" id="lwResEditQty" min="${isLotAdj ? '0' : '1'}" value="${_esc(qtyVal)}">
                </div>
                <div class="form-group">
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="lwResEditNote" value="${_esc(entry.note || '')}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">도장 LOT (YYMMDD)</label>
                    <input type="text" class="form-input" id="lwResEditPaintLot" value="${_esc(paintLot === '-' ? '' : paintLot)}" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div class="form-group">
                    <label class="form-label">사출 LOT (YYMMDD)</label>
                    <input type="text" class="form-input" id="lwResEditInjLot" value="${_esc(injLot)}" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveEditResidualManualEntry('${id}')">저장</button>
        `, 'lg');
    }

    function onEditResidualCarChange() {
        const carModel = (document.getElementById('lwResEditCarModel') || {}).value || '';
        const products = _getResidualProducts().filter(p => !carModel || p.carModel === carModel);
        const partNames = [...new Set(products.map(p => p.partName).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const partEl = document.getElementById('lwResEditPartName');
        if (partEl) {
            partEl.innerHTML = '<option value="">-- 품명 선택 --</option>' +
                partNames.map(n => `<option value="${_esc(n)}">${_esc(n)}</option>`).join('');
        }
        const colorEl = document.getElementById('lwResEditColor');
        if (colorEl) colorEl.innerHTML = '<option value="">-- 컬러 선택 --</option>';
    }

    function onEditResidualPartChange() {
        const carModel = (document.getElementById('lwResEditCarModel') || {}).value || '';
        const partName = (document.getElementById('lwResEditPartName') || {}).value || '';
        const colorEl = document.getElementById('lwResEditColor');
        if (colorEl) colorEl.innerHTML = _colorSelectOptionsHtml(_masterColorsFor(carModel, partName), '');
    }

    async function saveEditResidualManualEntry(id) {
        if (!_canEditWip()) return;
        const date     = (document.getElementById('lwResEditDate')     || {}).value || '';
        const carModel = (document.getElementById('lwResEditCarModel') || {}).value.trim() || '';
        const partName = (document.getElementById('lwResEditPartName') || {}).value.trim() || '';
        const color    = (document.getElementById('lwResEditColor')    || {}).value.trim() || '';
        const quantity = parseInt((document.getElementById('lwResEditQty') || {}).value || '0', 10);
        const note     = (document.getElementById('lwResEditNote')     || {}).value.trim() || '';
        const paintDate = ((document.getElementById('lwResEditPaintLot') || {}).value || '').trim();
        const lotNo = ((document.getElementById('lwResEditInjLot') || {}).value || '').trim();

        if (!date || !carModel || !partName) {
            UIUtils.toast('날짜, 차종, 품명은 필수입니다.', 'warning');
            return;
        }
        const entry = (_getLaserWorks()).find(w => w.id === id);
        const isLotAdj = !!(entry && entry.isResidualLotAdjust);
        if (isLotAdj) {
            if (isNaN(quantity) || quantity < 0) {
                UIUtils.toast('수정 후 잔량(0 이상)을 입력해 주세요.', 'warning');
                return;
            }
        } else if (!quantity || quantity <= 0) {
            UIUtils.toast('수량(1 이상)은 필수입니다.', 'warning');
            return;
        }
        const colorCheck = _assertMasterColor(carModel, partName, color);
        if (!colorCheck.ok) {
            UIUtils.toast(colorCheck.message, 'warning');
            return;
        }
        if (paintDate) {
            const err = _lotValidationMessage(paintDate);
            if (err) { UIUtils.toast('도장 LOT: ' + err, 'warning'); return; }
        }
        if (lotNo) {
            const err = _lotValidationMessage(lotNo);
            if (err) { UIUtils.toast('사출 LOT: ' + err, 'warning'); return; }
        }

        const updates = {
            date, carModel, partName, color: colorCheck.color, quantity, note,
            paintDate: paintDate || '',
            residualPaintLot: paintDate || '',
            lotNo: lotNo || ''
        };
        if (isLotAdj) {
            updates.residualLotAbsoluteQty = quantity;
            // LOT 보정은 절대 잔량이므로 입/출고 방향 플래그는 기존 유지, 델타 quantity는 절대값과 맞춤
            updates.quantity = quantity;
        }

        await Storage.update(STORE_LASER, id, updates);
        UIUtils.closeModal();
        UIUtils.toast('수기 내역이 수정되었습니다.', 'success');
        refresh();
    }

    // 레이져 작업일지 컬러/품명 오입력 교정 (제품 마스터 컬러만)
    function openEditLaserWorkIdentity(id) {
        if (!_canEditWip()) {
            UIUtils.toast('레이져 후 재공품 입력 권한이 있는 사용자만 수정할 수 있습니다.', 'warning');
            return;
        }
        const entry = (_getLaserWorks()).find(w => w.id === id);
        if (!entry) { UIUtils.toast('내역을 찾을 수 없습니다.', 'warning'); return; }
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const carModels = [...new Set(products.map(p => p.carModel).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const carModel = entry.carModel || '';
        const partName = entry.partName || '';
        const color = entry.color || '';
        const partNames = [...new Set(products
            .filter(p => !carModel || p.carModel === carModel)
            .map(p => p.partName).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        if (partName && partNames.indexOf(partName) < 0) partNames.push(partName);
        const colors = _masterColorsFor(carModel, partName);
        if (color && colors.indexOf(color) < 0) colors.push(color);

        UIUtils.showModal('레이져 작업 품목·컬러 수정', `
            <div style="font-size:0.8rem;color:var(--text-secondary);margin-bottom:12px;line-height:1.5;">
                작업일지의 차종·품명·컬러를 제품 마스터 기준으로 교정합니다.
                <strong>컬러는 마스터에 있는 값만</strong> 선택할 수 있습니다. (예: BK → BK+CLEAR)
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">차종</label>
                    <select class="form-select" id="lwIdEditCar" onchange="LaserWipModule.onEditLaserIdCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(m => `<option value="${_esc(m)}"${m === carModel ? ' selected' : ''}>${_esc(m)}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">품명</label>
                    <select class="form-select" id="lwIdEditPart" onchange="LaserWipModule.onEditLaserIdPartChange()">
                        <option value="">-- 품명 선택 --</option>
                        ${partNames.map(n => `<option value="${_esc(n)}"${n === partName ? ' selected' : ''}>${_esc(n)}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">컬러 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="lwIdEditColor">
                        ${_colorSelectOptionsHtml(colors, color)}
                    </select>
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">작업수량 (참고)</label>
                <input type="number" class="form-input" id="lwIdEditQty" min="1" value="${_esc(entry.quantity || 0)}">
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveEditLaserWorkIdentity('${id}')">저장</button>
        `, 'md');
    }

    function onEditLaserIdCarChange() {
        const carModel = (document.getElementById('lwIdEditCar') || {}).value || '';
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const partNames = [...new Set(products.filter(p => !carModel || p.carModel === carModel).map(p => p.partName).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const partEl = document.getElementById('lwIdEditPart');
        if (partEl) {
            partEl.innerHTML = '<option value="">-- 품명 선택 --</option>' +
                partNames.map(n => `<option value="${_esc(n)}">${_esc(n)}</option>`).join('');
        }
        const colorEl = document.getElementById('lwIdEditColor');
        if (colorEl) colorEl.innerHTML = '<option value="">-- 컬러 선택 --</option>';
    }

    function onEditLaserIdPartChange() {
        const carModel = (document.getElementById('lwIdEditCar') || {}).value || '';
        const partName = (document.getElementById('lwIdEditPart') || {}).value || '';
        const colorEl = document.getElementById('lwIdEditColor');
        if (colorEl) colorEl.innerHTML = _colorSelectOptionsHtml(_masterColorsFor(carModel, partName), '');
    }

    async function saveEditLaserWorkIdentity(id) {
        if (!_canEditWip()) return;
        const carModel = (document.getElementById('lwIdEditCar') || {}).value.trim() || '';
        const partName = (document.getElementById('lwIdEditPart') || {}).value.trim() || '';
        const color = (document.getElementById('lwIdEditColor') || {}).value.trim() || '';
        const quantity = parseInt((document.getElementById('lwIdEditQty') || {}).value || '0', 10);
        if (!carModel || !partName) {
            UIUtils.toast('차종·품명을 선택해 주세요.', 'warning');
            return;
        }
        const colorCheck = _assertMasterColor(carModel, partName, color);
        if (!colorCheck.ok) {
            UIUtils.toast(colorCheck.message, 'warning');
            return;
        }
        if (!quantity || quantity <= 0) {
            UIUtils.toast('수량을 확인해 주세요.', 'warning');
            return;
        }
        await Storage.update(STORE_LASER, id, { carModel, partName, color: colorCheck.color, quantity });
        UIUtils.closeModal();
        UIUtils.toast('레이져 작업 품목·컬러가 수정되었습니다.', 'success');
        refresh();
    }

    function removeResidualManualEntry(id) {
        if (!_isAdmin()) { UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning'); return; }
        const entry = (_getLaserWorks()).find(w => w.id === id);
        const msg = entry && entry.isResidualStocktake
            ? '이 재고 실사 이력을 삭제하시겠습니까? 삭제하면 해당 조정 수량만큼 잔량이 복원됩니다.'
            : '이 수기 등록 내역을 삭제하시겠습니까?';
        UIUtils.confirm(msg, async () => {
            await Storage.remove(STORE_LASER, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            refresh();
        });
    }

    // 표시 잔량 = 실물 LOT 잔량 합만 쓴다(+ 미지정 잔량). 미차감(unmatched/writeOff)은 여기서
    // 다시 빼지 않는다 — 과거 한 번의 과다출고가 이후 정상 입고분까지 영구히 깎아먹는 문제를
    // 막기 위함. 미차감은 별도로 배지·경고로만 추적한다.
    /**
     * 잔량 상세 이력의 "기존/현재 수량"과 행 순서 — 엔진(_calcResidualLotDetail)이 이벤트마다 기록한
     * 합계(steps)를 그대로 쓴다.
     * 예전엔 표시용 이력을 따로 만들어 LOT 키별로 다시 재생해, 현재 잔량(엔진)과 이력의 수량이 어긋났다.
     * 이제는 같은 재생 결과에서 나오므로 이력 맨 위 "현재 수량" = 현재 잔량이고, 위아래 행이 끊김 없이 이어진다.
     */
    function _residualItemGroup(item) {
        if (!item) return { key: '', kinds: null };
        if (item.isHistoryReset || item.routeLabel === '이력 리셋') return { key: '__reset__', kinds: null };
        if (item.editKind === 'wip_unmatched') return { key: String(item.sourceId || '') + '|unmatched', kinds: ['unmatched'] };
        if (item.editKind === 'laser_work') {
            const k = item.routeLabel === '잔량 발생' ? 'res' : 'pack';
            return { key: String(item.sourceId || '') + '|' + k, kinds: [k] };
        }
        if (item.routeLabel === '미지정 출고 배분') return { key: String(item.sourceId || '') + '|fifo', kinds: ['pack', 'manual'] };
        return { key: String(item.sourceId || '') + '|rec', kinds: ['manual', 'stocktake', 'absolute'] };
    }

    function _assignResidualStepTotals(items, detail) {
        const steps = (detail && detail.steps) || [];
        const byGroup = {};
        steps.forEach(function(st) {
            if (!st.sourceId) return;
            (byGroup[st.sourceId] = byGroup[st.sourceId] || []).push(st);
        });
        const ordered = items.slice().sort(_compareEventOccurrence);
        const groups = {};
        ordered.forEach(function(it) {
            const g = _residualItemGroup(it);
            it._grp = g;
            (groups[g.key] = groups[g.key] || []).push(it);
        });
        const signed = function(it) { return it.isOut ? -(Number(it.qty) || 0) : (Number(it.qty) || 0); };
        const done = {};
        // 1) 같은 원본 기록에서 나온 행 묶음에 엔진 합계와 재생 순번(_ord)을 배정
        ordered.forEach(function(it) {
            const g = it._grp;
            if (done[g.key]) return;
            done[g.key] = true;
            const rows = groups[g.key];
            if (g.kinds && g.key.slice(-5) === '|fifo') {
                // '미지정 출고 배분' 행 = 같은 이벤트(포장출고/수기출고)의 LOT별 배분 내역.
                // 이벤트 본 행이 이미 있으면 상세 행으로만 보여 주고(기존/현재 없음) 합계 흐름에는 넣지 않는다.
                const sidf = String(rows[0].sourceId || '');
                const primary = groups[sidf + '|pack'] || groups[sidf + '|rec'];
                if (primary && primary.length) {
                    rows.forEach(function(r) { r.pcDetail = true; r._detailOf = primary[0]; });
                    return;
                }
            }
            if (g.key === '__reset__') {
                let run = 0;
                rows.forEach(function(r) {
                    r._ord = -0.5;
                    r.pcBefore = run; run = run + (Number(r.qty) || 0); r.pcAfter = run;
                });
                return;
            }
            const sid = String(rows[0].sourceId || '');
            const S = (byGroup[sid] || []).filter(function(st) { return g.kinds.indexOf(st.kind) >= 0; });
            if (!S.length) return;   // 엔진이 반영하지 않은 기록(무효 실사·이력 리셋 이전 등) — 아래에서 직전 합계를 이어 받는다
            if (S.length === rows.length) {
                rows.forEach(function(r, i) { r._ord = S[i].idx; r.pcBefore = S[i].before; r.pcAfter = S[i].after; });
                return;
            }
            let run = S[0].before;
            rows.forEach(function(r, i) {
                r._ord = S[Math.min(i, S.length - 1)].idx + (i >= S.length ? 0.001 * i : 0);
                r.pcBefore = run;
                const last = i === rows.length - 1;
                run = last ? S[S.length - 1].after : Math.max(0, run + signed(r));
                r.pcAfter = run;
            });
        });
        // 상세 행은 본 행 바로 앞(오름차순)에 둔다 → 최신순 표에서는 본 행 바로 아래에 붙는다
        ordered.forEach(function(r) {
            if (r.pcDetail && r._detailOf && r._detailOf._ord != null) r._ord = r._detailOf._ord - 0.0005;
        });
        // 2) 엔진 순서에 없는 행(무효 실사 등)은 직전 행 바로 뒤에 두고 합계를 이어 받는다
        let lastAfter = Number(detail && detail.openingTotal) || 0;
        let lastOrd = -0.4;
        ordered.forEach(function(r) {
            if (r.pcDetail) return;
            if (r._ord != null) {
                if (r._grp.key !== '__reset__') lastOrd = r._ord;
                lastAfter = r.pcAfter;
                return;
            }
            lastOrd += 0.0001;
            r._ord = lastOrd;
            r.pcBefore = lastAfter;
            r.pcAfter = lastAfter;
        });
        ordered.forEach(function(it) { delete it._grp; delete it._detailOf; });
    }

    function _residualQtyFromLotDetail(detail) {
        const lotSum = (detail.lots || []).reduce(function(s, l) {
            return s + Math.max(0, Number(l.qty) || 0);
        }, 0);
        // LOT 미지정 양수 잔량만 총량에 포함 (FIFO 후 남은 음수 미지정은 실재고가 아님)
        const unassigned = Math.max(0, Number(detail.manualAdj) || 0);
        return Math.max(0, Math.round(lotSum + unassigned));
    }

    function _calcLaserResidualWip() {
        const laserWorks = _getLaserWorks();
        const residualMap = {};

        function ensureRow(w) {
            const key = `${w.carModel || ''}||${w.partName || ''}||${w.color || ''}`;
            if (!residualMap[key]) {
                residualMap[key] = {
                    carModel: w.carModel || '',
                    partName: w.partName || '',
                    color: w.color || '',
                    laserDates: [],
                    paintDates: [],
                    injectionLots: [],
                    goodQty: 0,
                    fullBoxQty: 0,
                    packUnit: 0,
                    residualQty: 0
                };
            }
            return residualMap[key];
        }

        // 메타(양품/출하가능/일자)는 작업 실적에서 수집
        laserWorks
            .filter(w => !w.isManualOut && !w.isResidualManualIn && !w.isResidualManualOut)
            .forEach(w => {
                const packUnit = _num(w.packUnit);
                const goodQty = _num(w.inspectionGoodQty) || _num(w.completedQty) || _num(w.quantity);
                const fullBoxQty = _num(w.shippingEligibleQty) || (packUnit > 0 ? Math.floor(goodQty / packUnit) * packUnit : goodQty);
                const paintLots = Array.isArray(w.paintLots) ? w.paintLots : [];
                const row = ensureRow(w);
                row.laserDates.push(_dateTime(w.date || '', w.startTime || w.endTime || ''));
                (paintLots.length ? paintLots.map(l => l && l.paintDate) : [w.paintDate || '']).forEach(v => row.paintDates.push(v));
                (paintLots.length ? paintLots.map(l => l && l.lotNo) : [w.paintLot || w.lotNo || '']).forEach(v => row.injectionLots.push(v));
                row.goodQty += goodQty;
                row.fullBoxQty += fullBoxQty;
                row.packUnit = row.packUnit || packUnit;
            });

        // 수기/LOT보정만 있는 품목도 집계 대상에 포함
        laserWorks
            .filter(w => w.isResidualManualIn || w.isResidualManualOut || w.isResidualLotAdjust)
            .forEach(w => {
                if (w.isResidualAuditOnly) return;
                const row = ensureRow(w);
                row.packUnit = row.packUnit || _num(w.packUnit);
                row.laserDates.push(_dateTime(w.date || '', w.startTime || w.endTime || ''));
                if (w.paintDate) row.paintDates.push(w.paintDate);
                if (w.residualPaintLot) row.paintDates.push(w.residualPaintLot);
                if (w.lotNo) row.injectionLots.push(w.lotNo);
            });

        // 제품 마스터에 등록된 레이져 공정 품목은 작업 원장이 없어도 목록에 포함한다.
        // 작업 전 품목은 잔량 0으로 시작하되, 이후 실사·수기입고가 등록되면 같은 키로
        // 기존 원장과 합쳐져 정상적으로 잔량을 계산한다.
        _getResidualProducts().forEach(function(p) {
            if (!_hasLaserProcess(p)) return;
            const row = ensureRow(p);
            row.packUnit = row.packUnit || _num(p.packUnit || p.packingUnit || p.packageUnit || p.packQty || p.packingQty);
        });

        // ★ 현재 잔량 = 현재 보관 LOT 합계 (단일 원천)
        // 과거처럼 품목 단위 델타 누적과 LOT 절대보정 로직이 달라 42 vs 164 불일치가 나지 않도록 한다.
        return Object.values(residualMap)
            // 레이져 다음 공정이 도장-B인 제품(T1XX LENS/PARK 등)은 포장 없이 재공품으로
            // 넘어가므로 레이져 잔량이 발생할 수 없다. 컬러 명칭 변경 등으로 남은 잔재는 표시하지 않는다.
            .filter(r => !_isResidualExemptProduct(r.carModel, r.partName))
            .map(r => {
              try {
                const detail = _calcResidualLotDetail(r.carModel, r.partName, r.color);
                const paintLotLabels = [];
                let unassignedQty = Math.max(0, Number(detail.manualAdj) || 0);
                (detail.lots || []).forEach(function(l) {
                    if ((Number(l.qty) || 0) <= 0) return;
                    const pl = _normalizePaintLot(l.paintLot);
                    if (pl && pl !== '-') paintLotLabels.push(pl);
                    else unassignedQty += Math.max(0, Number(l.qty) || 0);
                });
                if (unassignedQty > 0) paintLotLabels.push('LOT 미지정');
                let residualQty = _residualQtyFromLotDetail(detail);
                // 최근 재고 실사가 있고 그 이후 실물 이동이 없으면 실사 수량이 곧 현재 잔량이다.
                // (원장 재생 결과가 이력 리셋·컬러 키 불일치 등으로 어긋나도 실사 수량을 신뢰한다)
                const lastSt = _latestResidualStocktake(r.carModel, r.partName, r.color);
                if (lastSt && !_hasResidualMovementAfter(r.carModel, r.partName, r.color, lastSt)) {
                    const counted = _stocktakeCountedQty(lastSt);
                    if (residualQty !== counted) {
                        const lotTagged = paintLotLabels.filter(function(p) { return p !== 'LOT 미지정'; }).length > 0;
                        residualQty = counted;
                        if (!lotTagged) {
                            // LOT 정보가 전혀 없을 때만 전량 미지정으로 처리
                            unassignedQty = counted;
                            paintLotLabels.length = 0;
                            if (counted > 0) paintLotLabels.push('LOT 미지정');
                        } else if (counted > 0 && unassignedQty > 0 && paintLotLabels.indexOf('LOT 미지정') < 0) {
                            paintLotLabels.push('LOT 미지정');
                        }
                    }
                }
                return Object.assign({}, r, {
                    residualQty: residualQty,
                    residualLotCount: (detail.lots || []).length + ((Number(detail.manualAdj) || 0) > 0 ? 1 : 0),
                    paintLotSummary: _paintLotSummaryText(paintLotLabels),
                    unassignedQty: unassignedQty,
                    unmatched: Math.max(0, Number(detail.unmatched) || 0)
                });
              } catch (err) {
                // 한 품목 계산 실패가 잔량 현황 전체를 비우지 않도록 한다.
                console.error('[레이져 포장 잔량] 계산 실패:', r.carModel, r.partName, r.color, err);
                // 실사 수량이라도 있으면 살려서 표시한다.
                let fallbackQty = 0;
                try {
                    const st = _latestResidualStocktake(r.carModel, r.partName, r.color);
                    if (st) fallbackQty = _stocktakeCountedQty(st);
                } catch (e2) {}
                return Object.assign({}, r, {
                    residualQty: fallbackQty,
                    residualLotCount: 0,
                    paintLotSummary: fallbackQty > 0 ? 'LOT 미지정' : '-',
                    unassignedQty: fallbackQty,
                    unmatched: 0,
                    _calcError: true
                });
              }
            })
            .sort((a, b) => {
                const d = String(b.laserDates[0] || '').localeCompare(String(a.laserDates[0] || ''));
                if (d !== 0) return d;
                const cm = (a.carModel || '').localeCompare(b.carModel || '');
                return cm !== 0 ? cm : (a.partName || '').localeCompare(b.partName || '');
            });
    }

    function openResidualInput(prefill) {
        const products = _getResidualProducts();
        const carModels = [...new Set(products.map(p => p.carModel).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const today = new Date().toISOString().slice(0, 10);
        const fg = (flex) => `class="form-group" style="flex:${flex};margin-bottom:0;min-width:0;"`;

        UIUtils.showModal('레이져 잔량 수동입고', `
            <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.18);border-radius:8px;padding:10px 14px;margin-bottom:12px;font-size:0.82rem;color:var(--text-secondary);">
                포장단위 미달 잔량을 수동으로 추가 등록합니다.
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:10px 10px;align-items:flex-end;">
                <div ${fg('0 1 148px')}>
                    <label class="form-label">날짜</label>
                    <input type="date" class="form-input" id="lwResidualInDate" value="${today}">
                </div>
                <div ${fg('1 1 88px')}>
                    <label class="form-label">차종</label>
                    <select class="form-select" id="lwResidualInCarModel" onchange="LaserWipModule.onResidualInCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(m => `<option value="${m}">${m}</option>`).join('')}
                    </select>
                </div>
                <div ${fg('1.6 1 140px')}>
                    <label class="form-label">품명</label>
                    <select class="form-select" id="lwResidualInPartName" onchange="LaserWipModule.onResidualInPartChange()">
                        <option value="">-- 품명 선택 --</option>
                    </select>
                </div>
                <div ${fg('1.2 1 110px')}>
                    <label class="form-label">컬러</label>
                    <select class="form-select" id="lwResidualInColor">
                        <option value="">-- 컬러 선택 --</option>
                    </select>
                </div>
                <div ${fg('0 1 108px')}>
                    <label class="form-label">사출 LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwResidualInInjectionLot" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div ${fg('0 1 120px')}>
                    <label class="form-label">도장 작업LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwResidualInPaintDate" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div ${fg('0 1 118px')}>
                    <label class="form-label">잔량 수량 (EA) <span style="color:var(--accent-red);">*</span></label>
                    <input type="number" class="form-input" id="lwResidualInQty" min="1" placeholder="0">
                </div>
                <div ${fg('2 1 160px')}>
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="lwResidualInNote" placeholder="수기 잔량입고">
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveResidualInput()">등록</button>
        `, 'min(720px, calc(100vw - 32px))');
        _applyPrefillSelects(prefill, 'lwResidualInCarModel', 'lwResidualInPartName', 'lwResidualInColor', onResidualInCarChange, onResidualInPartChange);
    }

    function onResidualInCarChange() {
        const carModel = (document.getElementById('lwResidualInCarModel') || {}).value || '';
        const products = _getResidualProducts().filter(p => !carModel || p.carModel === carModel);
        const partNames = [...new Set(products.map(p => p.partName).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const partSel = document.getElementById('lwResidualInPartName');
        if (partSel) partSel.innerHTML = '<option value="">-- 품명 선택 --</option>' + partNames.map(n => `<option value="${n}">${n}</option>`).join('');
        const colorSel = document.getElementById('lwResidualInColor');
        if (colorSel) colorSel.innerHTML = '<option value="">-- 컬러 선택 --</option>';

        // LOT 필드 초기화
        const injLotEl = document.getElementById('lwResidualInInjectionLot');
        const paintDateEl = document.getElementById('lwResidualInPaintDate');
        if (injLotEl) injLotEl.value = '';
        if (paintDateEl) paintDateEl.value = '';
    }

    function onResidualInPartChange() {
        const carModel = (document.getElementById('lwResidualInCarModel') || {}).value || '';
        const partName = (document.getElementById('lwResidualInPartName') || {}).value || '';
        const products = _getResidualProducts().filter(p => (!carModel || p.carModel === carModel) && (!partName || p.partName === partName));
        const colors = [...new Set(products.map(p => p.color).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const colorSel = document.getElementById('lwResidualInColor');
        if (colorSel) colorSel.innerHTML = '<option value="">-- 컬러 선택 --</option>' + colors.map(c => `<option value="${c}">${c}</option>`).join('');

        // 선택한 제품의 기존 작업 실적이 있으면 참고용으로 최근 LOT 1건만 자동 채워준다(직접 수정 가능).
        // 필드가 YYMMDD 단일 입력으로 필수화되어 여러 값을 콤마로 채우지 않는다.
        // 실적이 없어도(도장 생산과 무관하게) 사용자가 직접 입력할 수 있어야 하므로 비워둔다.
        const r = _calcLaserResidualWip().find(x => x.carModel === carModel && x.partName === partName);
        const injLotEl = document.getElementById('lwResidualInInjectionLot');
        const paintDateEl = document.getElementById('lwResidualInPaintDate');
        const injLots = r ? (Array.isArray(r.injectionLots) ? r.injectionLots : []).filter(Boolean) : [];
        const paintDates = r ? (Array.isArray(r.paintDates) ? r.paintDates : []).filter(Boolean) : [];
        if (injLotEl) injLotEl.value = injLots.length > 0 ? _normalizePaintLot(injLots[injLots.length - 1]).replace('-', '') : '';
        if (paintDateEl) paintDateEl.value = paintDates.length > 0 ? _normalizePaintLot(paintDates[paintDates.length - 1]).replace('-', '') : '';
    }

    async function saveResidualInput() {
        const date = (document.getElementById('lwResidualInDate') || {}).value || '';
        const carModel = (document.getElementById('lwResidualInCarModel') || {}).value || '';
        const partName = (document.getElementById('lwResidualInPartName') || {}).value || '';
        const color = (document.getElementById('lwResidualInColor') || {}).value || '';
        const quantity = parseInt((document.getElementById('lwResidualInQty') || {}).value || '0', 10);
        const note = ((document.getElementById('lwResidualInNote') || {}).value || '').trim() || '수기 잔량입고';
        const injectionLot = ((document.getElementById('lwResidualInInjectionLot') || {}).value || '').trim();
        const paintDate = ((document.getElementById('lwResidualInPaintDate') || {}).value || '').trim();
        const prod = _getResidualProducts().find(p => p.carModel === carModel && p.partName === partName && (!color || p.color === color))
            || _getResidualProducts().find(p => p.carModel === carModel && p.partName === partName);
        const packUnit = prod ? _num(prod.packUnit || prod.packingUnit || prod.packageUnit || prod.packQty || prod.packingQty) : 0;

        if (!date || !carModel || !partName || !quantity || quantity <= 0) {
            UIUtils.toast('날짜, 차종, 품명, 잔량 수량(1 이상)은 필수입니다.', 'warning');
            return;
        }
        const colorCheck = _assertMasterColor(carModel, partName, color);
        if (!colorCheck.ok) {
            UIUtils.toast(colorCheck.message, 'warning');
            return;
        }
        // ✓ 사출 LOT, 도장 작업LOT은 도장 생산 실적과 무관하게 직접 입력 가능하되 필수값이며 YYMMDD 형식이어야 한다.
        if (!injectionLot) {
            UIUtils.toast('사출 LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwResidualInInjectionLot')?.focus();
            return;
        }
        const injLotErr = _lotValidationMessage(injectionLot);
        if (injLotErr) {
            UIUtils.toast('사출 LOT: ' + injLotErr, 'warning');
            document.getElementById('lwResidualInInjectionLot')?.focus();
            return;
        }
        if (!paintDate) {
            UIUtils.toast('도장 작업LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwResidualInPaintDate')?.focus();
            return;
        }
        const paintLotErr = _lotValidationMessage(paintDate);
        if (paintLotErr) {
            UIUtils.toast('도장 작업LOT: ' + paintLotErr, 'warning');
            document.getElementById('lwResidualInPaintDate')?.focus();
            return;
        }

        const record = {
            date, carModel, partName, color: colorCheck.color, quantity, note, packUnit,
            productId: prod && prod.id ? prod.id : '',
            isManual: true, isResidualManualIn: true,
            lotNo: injectionLot, paintDate,
            residualPaintLot: paintDate,
            author: _currentUserName()
        };

        try {
            await Storage.add(STORE_LASER, record);
        } catch (e) {
            console.error('레이져 잔량 수동입고 실패:', e);
            UIUtils.toast('저장 중 오류가 발생했습니다: ' + (e && e.message ? e.message : '알 수 없는 오류'), 'error');
            return;
        }
        UIUtils.closeModal();
        UIUtils.toast(`레이져 잔량 수동입고 완료 — ${partName} ${quantity}EA`, 'success');
        refresh();
    }

    function _residualStockLots(carModel, partName, color) {
        const detail = _calcResidualLotDetail(carModel || '', partName || '', color || '');
        return (detail.lots || [])
            .filter(function(l) { return (Number(l.qty) || 0) > 0.001; })
            .map(function(l) {
                return {
                    paintLot: _normalizePaintLot(l.paintLot || ''),
                    injLot: _normalizeInjLot(l.injLot || ''),
                    qty: Math.round(Number(l.qty) || 0)
                };
            })
            .filter(function(l) { return l.paintLot && l.injLot && l.paintLot !== '-' && l.injLot !== '-'; })
            .sort(function(a, b) {
                const qd = (b.qty || 0) - (a.qty || 0);
                if (qd !== 0) return qd;
                return String(a.paintLot).localeCompare(String(b.paintLot))
                    || String(a.injLot).localeCompare(String(b.injLot));
            });
    }

    function _applyResidualOutLotPick() {
        const pick = document.getElementById('lwResidualOutLotPick');
        const injLotEl = document.getElementById('lwResidualOutInjectionLot');
        const paintDateEl = document.getElementById('lwResidualOutPaintDate');
        const info = document.getElementById('lwResidualOutStockInfo');
        if (!pick || !pick.value) return;
        const parts = String(pick.value).split('|');
        const paintLot = _normalizePaintLot(parts[0] || '');
        const injLot = _normalizeInjLot(parts.slice(1).join('|') || '');
        if (paintDateEl) paintDateEl.value = paintLot;
        if (injLotEl) injLotEl.value = injLot;
        const opt = pick.options[pick.selectedIndex];
        const lotQty = opt ? (Number(opt.getAttribute('data-qty')) || 0) : 0;
        const totalHtml = (info && info.getAttribute('data-total-html')) || '';
        if (info && totalHtml) {
            info.innerHTML = totalHtml
                + (lotQty > 0
                    ? ` · 선택 LOT 잔량 <strong style="color:var(--accent-orange);">${UIUtils.formatNumber(lotQty)} EA</strong>`
                    : '');
        }
    }

    function _refreshResidualOutLotUi() {
        const carModel = (document.getElementById('lwResidualOutCarModel') || {}).value || '';
        const partName = (document.getElementById('lwResidualOutPartName') || {}).value || '';
        const color = (document.getElementById('lwResidualOutColor') || {}).value || '';
        const pick = document.getElementById('lwResidualOutLotPick');
        const info = document.getElementById('lwResidualOutStockInfo');
        const injLotEl = document.getElementById('lwResidualOutInjectionLot');
        const paintDateEl = document.getElementById('lwResidualOutPaintDate');
        if (!carModel || !partName) {
            if (pick) pick.innerHTML = '<option value="">-- 품목 선택 후 LOT 표시 --</option>';
            if (info) { info.textContent = ''; info.removeAttribute('data-total-html'); }
            if (injLotEl) injLotEl.value = '';
            if (paintDateEl) paintDateEl.value = '';
            return;
        }

        const lots = _residualStockLots(carModel, partName, color);
        const totalQty = lots.reduce(function(s, l) { return s + (l.qty || 0); }, 0);
        if (pick) {
            pick.innerHTML = lots.length
                ? '<option value="">-- 현재 보관 LOT 선택 --</option>' + lots.map(function(l) {
                    const val = String(l.paintLot) + '|' + String(l.injLot);
                    return `<option value="${_esc(val)}" data-qty="${l.qty}">${_esc(l.paintLot)} / ${_esc(l.injLot)} (${UIUtils.formatNumber(l.qty)} EA)</option>`;
                }).join('')
                : '<option value="">-- 출고 가능한 보관 LOT 없음 --</option>';
        }
        const lotListHtml = lots.length
            ? `<div style="margin-top:6px;font-size:0.78rem;color:var(--text-secondary);">현재 보관 LOT: ${
                lots.map(function(l) {
                    return `<span style="font-family:monospace;">${_esc(l.paintLot)}/${_esc(l.injLot)}</span>(${UIUtils.formatNumber(l.qty)})`;
                }).join(' · ')
            }</div>`
            : `<div style="margin-top:6px;font-size:0.78rem;color:var(--accent-red);">출고 가능한 현재 보관 LOT가 없습니다.</div>`;
        const totalHtml = `현재 잔량 재고 <strong style="color:var(--accent-orange);">${UIUtils.formatNumber(totalQty)} EA</strong>${lotListHtml}`;
        if (info) {
            info.innerHTML = totalHtml;
            info.setAttribute('data-total-html', totalHtml);
        }
        if (lots.length > 0) {
            if (pick) pick.value = String(lots[0].paintLot) + '|' + String(lots[0].injLot);
            _applyResidualOutLotPick();
        } else {
            if (injLotEl) injLotEl.value = '';
            if (paintDateEl) paintDateEl.value = '';
        }
    }

    function openResidualOut(prefill) {
        const rows = _calcLaserResidualWip().filter(r => r.residualQty > 0);
        const carModels = [...new Set(rows.map(r => r.carModel).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const today = new Date().toISOString().slice(0, 10);

        UIUtils.showModal('레이져 잔량 수동출고', `
            <div style="background:rgba(239,68,68,0.06);border:1px solid rgba(239,68,68,0.18);border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:0.82rem;color:var(--accent-red);">
                잔량 재고를 <strong>현재 보관 LOT</strong> 기준으로 출고합니다. 잔량이 0인 과거 LOT에서는 출고할 수 없습니다.
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">날짜</label>
                    <input type="date" class="form-input" id="lwResidualOutDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">차종</label>
                    <select class="form-select" id="lwResidualOutCarModel" onchange="LaserWipModule.onResidualOutCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(m => `<option value="${m}">${m}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">품명</label>
                    <select class="form-select" id="lwResidualOutPartName" onchange="LaserWipModule.onResidualOutPartChange()">
                        <option value="">-- 품명 선택 --</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">컬러</label>
                    <select class="form-select" id="lwResidualOutColor" onchange="LaserWipModule.onResidualOutColorChange()">
                        <option value="">-- 컬러 선택 --</option>
                    </select>
                </div>
            </div>
            <div class="form-group" style="margin-bottom:12px;">
                <label class="form-label">출고 LOT (현재 보관) <span style="color:var(--accent-red);">*</span></label>
                <select class="form-select" id="lwResidualOutLotPick" onchange="LaserWipModule.onResidualOutLotPick()">
                    <option value="">-- 품목 선택 후 LOT 표시 --</option>
                </select>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">사출 LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwResidualOutInjectionLot" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div class="form-group">
                    <label class="form-label">도장 작업LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwResidualOutPaintDate" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">출고 수량 (EA) <span style="color:var(--accent-red);">*</span></label>
                    <input type="number" class="form-input" id="lwResidualOutQty" min="1" placeholder="0">
                </div>
                <div class="form-group">
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="lwResidualOutNote" placeholder="수기 잔량출고">
                </div>
            </div>
            <div id="lwResidualOutStockInfo" style="font-size:0.82rem;color:var(--text-muted);margin-top:4px;"></div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" style="background:var(--accent-red);border-color:var(--accent-red);" onclick="LaserWipModule.saveResidualOut()">출고 등록</button>
        `, 'lg');
        _applyPrefillSelects(prefill, 'lwResidualOutCarModel', 'lwResidualOutPartName', 'lwResidualOutColor', onResidualOutCarChange, onResidualOutPartChange);
        if (prefill && prefill.color) {
            setTimeout(function() { onResidualOutColorChange(); }, 30);
        }
    }

    function onResidualOutCarChange() {
        const carModel = (document.getElementById('lwResidualOutCarModel') || {}).value || '';
        const rows = _calcLaserResidualWip().filter(r => r.residualQty > 0 && (!carModel || r.carModel === carModel));
        const partNames = [...new Set(rows.map(r => r.partName).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const partSel = document.getElementById('lwResidualOutPartName');
        if (partSel) partSel.innerHTML = '<option value="">-- 품명 선택 --</option>' + partNames.map(n => `<option value="${n}">${n}</option>`).join('');
        const colorSel = document.getElementById('lwResidualOutColor');
        if (colorSel) colorSel.innerHTML = '<option value="">-- 컬러 선택 --</option>';
        _refreshResidualOutLotUi();
    }

    function onResidualOutPartChange() {
        const carModel = (document.getElementById('lwResidualOutCarModel') || {}).value || '';
        const partName = (document.getElementById('lwResidualOutPartName') || {}).value || '';
        const rows = _calcLaserResidualWip().filter(r => r.residualQty > 0 && (!carModel || r.carModel === carModel) && (!partName || r.partName === partName));
        const colors = [...new Set(rows.map(r => r.color).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const colorSel = document.getElementById('lwResidualOutColor');
        if (colorSel) {
            colorSel.innerHTML = '<option value="">-- 컬러 선택 --</option>' + colors.map(c => `<option value="${c}">${c}</option>`).join('');
            if (colors.length === 1) colorSel.value = colors[0];
        }
        _refreshResidualOutLotUi();
    }

    function onResidualOutColorChange() {
        _refreshResidualOutLotUi();
    }

    function onResidualOutLotPick() {
        _applyResidualOutLotPick();
    }

    async function saveResidualOut() {
        const date = (document.getElementById('lwResidualOutDate') || {}).value || '';
        const carModel = (document.getElementById('lwResidualOutCarModel') || {}).value || '';
        const partName = (document.getElementById('lwResidualOutPartName') || {}).value || '';
        const color = (document.getElementById('lwResidualOutColor') || {}).value || '';
        const quantity = parseInt((document.getElementById('lwResidualOutQty') || {}).value || '0', 10);
        const note = ((document.getElementById('lwResidualOutNote') || {}).value || '').trim() || '수기 잔량출고';
        const injectionLot = _normalizeInjLot(((document.getElementById('lwResidualOutInjectionLot') || {}).value || '').trim());
        const paintDate = _normalizePaintLot(((document.getElementById('lwResidualOutPaintDate') || {}).value || '').trim());

        if (!date || !carModel || !partName || !quantity || quantity <= 0) {
            UIUtils.toast('날짜, 차종, 품명, 출고 수량(1 이상)은 필수입니다.', 'warning');
            return;
        }
        const colorCheckOut = _assertMasterColor(carModel, partName, color);
        if (!colorCheckOut.ok) {
            UIUtils.toast(colorCheckOut.message, 'warning');
            return;
        }
        if (!injectionLot) {
            UIUtils.toast('사출 LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwResidualOutInjectionLot')?.focus();
            return;
        }
        const injLotErr = _lotValidationMessage(injectionLot);
        if (injLotErr) {
            UIUtils.toast('사출 LOT: ' + injLotErr, 'warning');
            document.getElementById('lwResidualOutInjectionLot')?.focus();
            return;
        }
        if (!paintDate) {
            UIUtils.toast('도장 작업LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwResidualOutPaintDate')?.focus();
            return;
        }
        const paintLotErr = _lotValidationMessage(paintDate);
        if (paintLotErr) {
            UIUtils.toast('도장 작업LOT: ' + paintLotErr, 'warning');
            document.getElementById('lwResidualOutPaintDate')?.focus();
            return;
        }

        const lotDetail = _calcResidualLotDetail(carModel, partName, colorCheckOut.color);
        const lotQty = _getResidualLotQtyFromDetail(lotDetail, paintDate, injectionLot);
        const residualQty = _residualQtyFromLotDetail(lotDetail);
        if (lotQty <= 0) {
            UIUtils.toast(`선택한 LOT(${paintDate}/${injectionLot})은 현재 보관 잔량이 없습니다. 현재 보관 LOT에서 선택해 주세요.`, 'warning');
            document.getElementById('lwResidualOutLotPick')?.focus();
            return;
        }
        if (quantity > lotQty) {
            UIUtils.toast(`출고 수량(${UIUtils.formatNumber(quantity)})이 선택 LOT 잔량(${UIUtils.formatNumber(lotQty)})을 초과합니다.`, 'warning');
            return;
        }
        if (quantity > residualQty) {
            UIUtils.toast(`출고 수량(${UIUtils.formatNumber(quantity)})이 현재 잔량(${UIUtils.formatNumber(residualQty)})을 초과합니다.`, 'warning');
            return;
        }

        const residual = _calcLaserResidualWip().find(r => r.carModel === carModel && r.partName === partName && (!colorCheckOut.color || r.color === colorCheckOut.color));
        const record = {
            date, carModel, partName, color: colorCheckOut.color, quantity, note,
            packUnit: residual ? residual.packUnit : 0,
            isManual: true, isResidualManualOut: true,
            lotNo: injectionLot, paintDate,
            residualPaintLot: paintDate,
            author: _currentUserName()
        };

        try {
            await Storage.add(STORE_LASER, record);
        } catch (e) {
            console.error('레이져 잔량 수동출고 실패:', e);
            UIUtils.toast('저장 중 오류가 발생했습니다: ' + (e && e.message ? e.message : '알 수 없는 오류'), 'error');
            return;
        }
        UIUtils.closeModal();
        UIUtils.toast(`레이져 잔량 수동출고 완료 — ${partName} ${quantity}EA (${paintDate}/${injectionLot})`, 'success');
        refresh();
    }

    function _findInspectionResidualOut(inspectionId) {
        if (!inspectionId) return null;
        const all = _getLaserWorks();
        for (let i = 0; i < all.length; i++) {
            const w = all[i];
            if (w && w.isInspectionResidualOut && String(w.sourceInspectionId || '') === String(inspectionId)) return w;
        }
        return null;
    }

    async function _upsertInspectionResidualOut(opts) {
        const inspectionId = String(opts.inspectionId || '').trim();
        const qty = Math.max(0, Math.floor(Number(opts.qty) || 0));
        if (!inspectionId) return null;
        const existing = _findInspectionResidualOut(inspectionId);
        if (qty <= 0) {
            if (existing && existing.id) {
                await Storage.remove(STORE_LASER, existing.id);
            }
            return null;
        }
        const residualLots = _planResidualOutAllocation(
            opts.carModel || '',
            opts.partName || '',
            opts.color || '',
            qty,
            existing && existing.id ? [existing.id] : []
        );
        const assignedLots = residualLots.filter(function(l) { return l && !l.unassigned; });
        const record = {
            date: opts.date || UIUtils.today(),
            carModel: opts.carModel || '',
            partName: opts.partName || '',
            color: opts.color || '',
            quantity: qty,
            note: opts.note || '외관검사 포장 사용',
            isManual: true,
            isResidualManualOut: true,
            isInspectionResidualOut: true,
            sourceInspectionId: inspectionId,
            sourceWorkLogId: opts.workLogId || '',
            residualLots: residualLots,
            residualPaintLot: assignedLots.length === 1 ? assignedLots[0].paintLot : '',
            lotNo: assignedLots.length === 1 ? assignedLots[0].injLot : '',
            author: _currentUserName(),
            machine: opts.machine || ''
        };
        if (existing && existing.id) {
            await Storage.update(STORE_LASER, existing.id, Object.assign({}, existing, record));
            return existing.id;
        }
        const added = await Storage.add(STORE_LASER, record);
        return added && added.id ? added.id : null;
    }

    /** 외관검사에서 잔량을 가져다 쓴 수량만큼 레이져 잔량 출고 이력을 맞춘다. */
    async function syncInspectionResidualOut(opts) {
        opts = opts || {};
        const inspectionId = String(opts.inspectionId || '').trim();
        const workLogId = String(opts.workLogId || '').trim();
        if (!inspectionId && !workLogId) return null;

        // 작업일지 prevResidualQty 장부 차감을 먼저 끄고, 검사별 출고 기록으로 대체한다.
        // (출고 기록보다 플래그를 나중에 켜면 잠깐 이중 차감이 생긴다)
        if (workLogId) {
            const work = Storage.getById(STORE_LASER, workLogId);
            if (work && !work.residualPackOutRecorded) {
                await Storage.update(STORE_LASER, workLogId, Object.assign({}, work, { residualPackOutRecorded: true }));
            }
            const insps = (Storage.getAll(DB.STORES.LASER_INSPECTIONS) || []).filter(function(i) {
                return i && String(i.workLogId || '') === workLogId;
            });
            const seen = {};
            for (let i = 0; i < insps.length; i++) {
                const insp = insps[i];
                if (!insp || !insp.id) continue;
                seen[String(insp.id)] = true;
                const isCurrent = inspectionId && String(insp.id) === inspectionId;
                await _upsertInspectionResidualOut({
                    inspectionId: insp.id,
                    workLogId: workLogId,
                    carModel: insp.carModel || opts.carModel || '',
                    partName: insp.partName || opts.partName || '',
                    color: insp.color || opts.color || '',
                    qty: isCurrent ? (Number(opts.qty) || 0) : (Number(insp.prevResidualQty) || 0),
                    date: isCurrent ? (opts.date || insp.date || '') : (insp.date || ''),
                    note: isCurrent ? (opts.note || '외관검사 포장 사용') : '외관검사 포장 사용',
                    machine: opts.machine || ''
                });
            }
            if (inspectionId && !seen[inspectionId]) {
                await _upsertInspectionResidualOut(opts);
            }
            return true;
        }

        await _upsertInspectionResidualOut(opts);
        return true;
    }

    // ── 상세 모달 공통 ───────────────────────────────────────────────────
    function _closeDetailPopup() {
        UIUtils.closeModal();
        const el = document.getElementById('lwDetailPopup');
        if (el) el.remove();
    }

    function _wipRouteLink(item) {
        if (!item || item.isHistoryReset || item.routeLabel === '이력 리셋') return null;
        const sid = String(item.sourceId || '').trim();
        if (!sid) return null;
        const label = String(item.routeLabel || '').trim();
        const idEnc = encodeURIComponent(sid);
        // 잔량 수동(수기/보정/작업출고 표기) — sourceId는 잔량 수동 기록
        if (item.editKind === 'residual_manual') {
            return {
                title: '잔량 이력 수정',
                onclick: `UIUtils.closeModal();setTimeout(function(){LaserWipModule.openEditResidualManualEntry('${_jsArg(sid)}');},80);`
            };
        }
        if (label === '도장-B 출고' || item.editKind === 'paint_work') {
            return {
                title: '도장 작업 실적으로 이동',
                onclick: `LaserWipModule.openHistRouteLink('paint','${idEnc}')`
            };
        }
        if (label === '레이져 입고' || label === '잔량 발생' || item.editKind === 'laser_work') {
            return {
                title: '레이져 작업일지로 이동',
                onclick: `LaserWipModule.openHistRouteLink('laser','${idEnc}')`
            };
        }
        if (label === '수동 입고' || label === '수동 출고' || item.editKind === 'after_manual') {
            // 후재공 LOT 보정도 after_manual
            return {
                title: label === 'LOT 보정' ? 'LOT 보정 이력 수정' : '수동 입출고 이력 수정',
                onclick: `UIUtils.closeModal();setTimeout(function(){LaserWipModule.openEditManualEntry('${_jsArg(sid)}');},80);`
            };
        }
        if (label === 'LOT 보정') {
            return {
                title: 'LOT 보정 이력 수정',
                onclick: `UIUtils.closeModal();setTimeout(function(){LaserWipModule.openEditManualEntry('${_jsArg(sid)}');},80);`
            };
        }
        return null;
    }

    function openHistRouteLink(kind, sourceIdEnc) {
        const sourceId = decodeURIComponent(sourceIdEnc || '');
        if (!sourceId) {
            UIUtils.toast('연결된 원본을 찾을 수 없습니다.', 'warning');
            return;
        }
        UIUtils.closeModal();
        setTimeout(function() {
            if (kind === 'paint') {
                const work = Storage.getById(DB.STORES.PAINTING_WORK, sourceId);
                if (!work) {
                    UIUtils.toast('도장 작업 실적을 찾을 수 없습니다.', 'warning');
                    return;
                }
                const line = String(work.line || '');
                const pageId = /도장[-\s]?B|\(B\)|B\s*라인|^B$/i.test(line) ? 'painting-work-b' : 'painting-work-a';
                if (typeof Router !== 'undefined') Router.navigate(pageId);
                setTimeout(function() {
                    if (typeof PaintingWorkModule !== 'undefined' && PaintingWorkModule.openWorkViewPage) {
                        PaintingWorkModule.openWorkViewPage(sourceId);
                    }
                }, 300);
                return;
            }
            if (kind === 'laser') {
                if (typeof Router !== 'undefined') Router.navigate('laser-work');
                setTimeout(function() {
                    if (typeof LaserWorkModule !== 'undefined' && LaserWorkModule.edit) {
                        LaserWorkModule.edit(sourceId);
                    } else {
                        UIUtils.toast('레이져 작업 모듈을 불러올 수 없습니다.', 'error');
                    }
                }, 300);
            }
        }, 80);
    }

    function _wipHistorySection(histItems, opts) {
        opts = opts || {};
        const productLevelQty = !!opts.productLevelQty;
        const canEdit = _canEditWip();
        return StockDetailUI.buildSimpleHistorySection(histItems, {
            floorZero: opts.floorZero !== false,
            splitLots: opts.splitLots !== false,
            showActions: canEdit,
            routeLinkFn: function(item) {
                return _wipRouteLink(item);
            },
            actionHtmlFn: canEdit ? function(item) {
                // 이력 리셋 스냅샷만 제외. 리셋 이전 기록도 입력 실수 교정 가능
                if (!item || !item.sourceId || item.isHistoryReset || item.routeLabel === '이력 리셋') return '';
                if (item.editKind === 'after_manual') {
                    return `<button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;"
                        onclick="event.stopPropagation();UIUtils.closeModal();setTimeout(function(){LaserWipModule.openEditManualEntry('${_jsArg(item.sourceId)}');},80);">수정</button>`;
                }
                if (item.editKind === 'residual_manual') {
                    return `<button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;"
                        onclick="event.stopPropagation();UIUtils.closeModal();setTimeout(function(){LaserWipModule.openEditResidualManualEntry('${_jsArg(item.sourceId)}');},80);">수정</button>`;
                }
                if (item.editKind === 'laser_work') {
                    return `<button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;"
                        onclick="event.stopPropagation();UIUtils.closeModal();setTimeout(function(){LaserWipModule.openEditLaserWorkIdentity('${_jsArg(item.sourceId)}');},80);">수정</button>`;
                }
                if (item.editKind === 'wip_unmatched') {
                    // 미차감 반영/리셋은 만들 때와 같은 권한(관리자)으로만 고치거나 지울 수 있다.
                    if (!_isAdmin()) return '';
                    const scope = item.unmatchedScope || 'after';
                    const editBtn = `<button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;"
                        onclick="event.stopPropagation();UIUtils.closeModal();setTimeout(function(){LaserWipModule.openUnmatchedActionEdit('${scope}','${_jsArg(item.sourceId)}');},80);">수정</button>`;
                    const deleteBtn = `<button class="btn btn-sm btn-danger" style="font-size:0.72rem;padding:2px 8px;margin-left:4px;"
                        onclick="event.stopPropagation();UIUtils.closeModal();setTimeout(function(){LaserWipModule.deleteUnmatchedAction('${scope}','${_jsArg(item.sourceId)}');},80);">삭제</button>`;
                    return editBtn + deleteBtn;
                }
                return '';
            } : null,
            perLotKey: productLevelQty ? null : function(item) {
                if (item.lotKey) return item.lotKey;
                const paint = item.paintLot || '';
                const inj = item.injLot || item.lot || '';
                if (paint || inj) return String(paint) + '|' + String(inj);
                return '__ALL__';
            },
            getAbsoluteAfter: function(item) {
                if (item && item.absoluteAfter != null && (item.routeLabel === '이력 리셋' || item.isHistoryReset)) {
                    return item.absoluteAfter;
                }
                if (productLevelQty) return null;
                return item.absoluteAfter != null ? item.absoluteAfter : null;
            }
        });
    }

    function _openAfterLaserOutForPart(carModel, partName, color) {
        UIUtils.closeModal();
        setTimeout(function() { openAfterLaserOut({ carModel: carModel, partName: partName, color: color }); }, 80);
    }

    function _openAfterLaserInForPart(carModel, partName, color) {
        UIUtils.closeModal();
        setTimeout(function() { openAfterLaserInput({ carModel: carModel, partName: partName, color: color }); }, 80);
    }

    function _openResidualOutForPart(carModel, partName, color) {
        UIUtils.closeModal();
        setTimeout(function() { openResidualOut({ carModel: carModel, partName: partName, color: color }); }, 80);
    }

    function _openResidualInForPart(carModel, partName, color) {
        UIUtils.closeModal();
        setTimeout(function() { openResidualInput({ carModel: carModel, partName: partName, color: color }); }, 80);
    }

    // 잔량 이력 호기: 기록 자체 > 동일 LOT 레이져 작업일지 > 외관검사일지→작업일지
    function _resolveResidualMachine(carModel, partName, color, paintLot, injLot, date, seedMachine) {
        if (seedMachine) return String(seedMachine).trim();
        const paint = _normalizePaintLot(paintLot || '');
        const inj = _normalizeInjLot(injLot || '');
        const day = String(date || '').slice(0, 10);
        let fallback = '';

        function lotMatches(work) {
            const lots = Array.isArray(work.paintLots) ? work.paintLots : [];
            const workPaint = lots.length
                ? lots.map(function(l) { return _normalizePaintLot(l && l.paintDate || ''); })
                : [_normalizePaintLot(work.paintDate || work.residualPaintLot || '')];
            const workInj = lots.length
                ? lots.map(function(l) { return _normalizeInjLot(l && l.lotNo || ''); })
                : [_normalizeInjLot(work.paintLot || work.lotNo || '')];
            const paintOk = !paint || paint === '-' || workPaint.indexOf(paint) >= 0;
            const injOk = !inj || inj === '-' || workInj.indexOf(inj) >= 0;
            return paintOk && injOk;
        }

        function productMatches(row) {
            if ((row.carModel || '') !== carModel || (row.partName || '') !== partName) return false;
            if (color && (row.color || '') !== color) return false;
            return true;
        }

        const works = _getLaserWorks();
        for (let i = 0; i < works.length; i++) {
            const w = works[i];
            if (!w || w.isManual || w.isResidualManualIn || w.isResidualManualOut || w.isResidualLotAdjust) continue;
            if (!productMatches(w) || !w.machine) continue;
            if (!lotMatches(w)) continue;
            if (day && String(w.date || '').slice(0, 10) === day) return String(w.machine).trim();
            if (!fallback) fallback = String(w.machine).trim();
        }

        const insps = Storage.getAll(DB.STORES.LASER_INSPECTIONS) || [];
        for (let j = 0; j < insps.length; j++) {
            const insp = insps[j];
            if (!insp || !insp.workLogId || !productMatches(insp)) continue;
            const work = Storage.getById(STORE_LASER, insp.workLogId);
            if (!work || !work.machine) continue;
            if (paint && paint !== '-' && !lotMatches(work)) continue;
            if (inj && inj !== '-' && !lotMatches(work)) continue;
            const inspDay = String(insp.date || work.date || '').slice(0, 10);
            if (day && inspDay === day) return String(work.machine).trim();
            if (!fallback) fallback = String(work.machine).trim();
        }

        return fallback;
    }

    function _normalizedResidualLots(w) {
        const raw = w && Array.isArray(w.residualLots) ? w.residualLots : null;
        if (!raw || !raw.length) return null;
        const lots = [];
        raw.forEach(function(l) {
            const qty = Math.max(0, Math.floor(Number(l && l.qty) || 0));
            if (qty <= 0) return;
            if (l.unassigned || !l.paintLot || !l.injLot || l.paintLot === 'LOT 미지정') {
                lots.push({ unassigned: true, paintLot: '', injLot: '', qty: qty });
            } else {
                lots.push({
                    unassigned: false,
                    paintLot: _normalizePaintLot(l.paintLot),
                    injLot: _normalizeInjLot(l.injLot),
                    qty: qty
                });
            }
        });
        return lots.length ? lots : null;
    }

    function _planResidualOutAllocation(carModel, partName, color, qty, excludeIds) {
        qty = Math.max(0, Math.floor(Number(qty) || 0));
        if (qty <= 0) return [];
        const detail = _calcResidualLotDetail(carModel, partName, color, { excludeIds: excludeIds || [] });
        let remaining = qty;
        const lots = [];
        const fromUnassigned = Math.min(Math.max(0, Number(detail.manualAdj) || 0), remaining);
        if (fromUnassigned > 0) {
            lots.push({ unassigned: true, paintLot: '', injLot: '', qty: fromUnassigned });
            remaining -= fromUnassigned;
        }
        (detail.lots || []).slice().sort(function(a, b) {
            return String(a.paintLot || '').localeCompare(String(b.paintLot || '')) ||
                String(a.injLot || '').localeCompare(String(b.injLot || ''));
        }).forEach(function(lot) {
            if (remaining <= 0) return;
            const available = Math.max(0, Number(lot.qty) || 0);
            const used = Math.min(available, remaining);
            if (used > 0) {
                lots.push({
                    unassigned: false,
                    paintLot: lot.paintLot,
                    injLot: lot.injLot,
                    qty: used
                });
                remaining -= used;
            }
        });
        if (remaining > 0) {
            lots.push({ unassigned: true, paintLot: '', injLot: '', qty: remaining });
        }
        return lots;
    }

    function _calcResidualLotDetail(carModel, partName, color, opts) {
        // 레이져 → 도장-B 재공품은 포장 공정이 없어 레이져 잔량이 존재할 수 없다.
        // packUnit이 설정돼 있거나 컬러 명칭 변경 잔재가 있어도 잔량을 계산하지 않는다(재발 방지).
        opts = opts || {};
        if (_isResidualExemptProduct(carModel, partName)) {
            return { lots: [], manualAdj: 0, fifoTrace: [], unmatched: 0, unmatchedWriteOff: 0, steps: [], openingTotal: 0 };
        }
        const excludeSet = {};
        (opts.excludeIds || []).forEach(function(id) {
            if (id) excludeSet[String(id)] = true;
        });
        const laserAllWorks = (_getLaserWorks()).filter(function(w) {
            if (!w) return false;
            if (w.id && excludeSet[String(w.id)]) return false;
            return (w.carModel || '') === carModel && (w.partName || '') === partName && (!color || (w.color || '') === color);
        });

        const lotMap = {};
        var manualAdj = 0;
        const events = [];
        const _inspectedWorkIds = _inspectedLaserWorkIds();
        const _postMap = _inspectionPostingMap();
        const histReset = _getResidualHistoryReset(carModel, partName, color);
        const resetAt = histReset && histReset.historyOnly ? (histReset.historyResetAt || '') : '';
        const useSnapshot = !!(resetAt && Array.isArray(histReset.openingLots));

        function ensureLot(key, paintLot, injLot) {
            if (!lotMap[key]) lotMap[key] = { paintLot: paintLot, injLot: injLot, qty: 0 };
            return lotMap[key];
        }

        // 이력만 리셋 후: 리셋 시점 LOT 스냅샷을 기준으로 두고, 이후 이벤트만 반영한다.
        // (숨김만 하면 과거 원본이 다시 LOT 합계에 섞이는 문제가 난다)
        if (useSnapshot) {
            histReset.openingLots.forEach(function(l) {
                const qty = Math.max(0, Number(l && l.qty) || 0);
                if (qty <= 0) return;
                const paintLot = String((l && l.paintLot) || '').trim();
                const injLot = String((l && l.injLot) || '').trim();
                if (!paintLot || paintLot === 'LOT 미지정' || !injLot || injLot === '수기 잔량입고') {
                    manualAdj += qty;
                    return;
                }
                const key = _residualLotKey(paintLot, injLot);
                ensureLot(key, _normalizePaintLot(paintLot), _normalizeInjLot(injLot)).qty = qty;
            });
            const _openNow = Object.values(lotMap).reduce(function(sum, l) { return sum + Math.max(0, Number(l.qty) || 0); }, 0) + Math.max(0, manualAdj);
            const _openStock = Math.max(0, Number(histReset.openingStock) || 0);
            if (_openStock > _openNow) manualAdj += (_openStock - _openNow);
        }

        // ① 레이저 작업 잔량 발생
        laserAllWorks.filter(function(w) {
            return !w.isManualOut && !w.isResidualManualIn && !w.isResidualManualOut;
        }).forEach(function(w) {
            const post = _workPosting(w, _postMap);
            if (useSnapshot && _isBeforeHistoryReset(post.date, resetAt, post.createdAt)) return;
            // ★ 외관검사를 거치지 않은 작업일지는 아직 포장 전이므로 잔량 증감 없음.
            //   (잔량은 외관검사에서 양품을 포장하는 시점에만 발생/소진된다)
            if (!_laserWorkInspected(w, _inspectedWorkIds)) return;
            const goodQty = Number(w.inspectionGoodQty) || Number(w.completedQty) || Number(w.quantity) || 0;
            const packUnit = Number(w.packUnit) || 0;
            const packedQty = Math.max(0, Number(w.shippingEligibleQty) || Number(w.packQty) || 0);
            const prevUsed = Math.max(0, Number(w.prevResidualQty) || 0);

            // ★ 이번 작업이 포장을 하나도 안 했으면(양품 < 포장단위) 기존 잔량은 소진되지 않는다.
            //   prevResidualQty/laserResidualQty 가 잘못 저장돼 있어도(유령 소진 → 미차감 누적)
            //   여기서 self-consistent 하게 처리한다: 기존 잔량 유지 + 이번 양품만 잔량으로 적립.
            let resQty, consumePrev;
            if (packedQty <= 0) {
                resQty = goodQty;
                consumePrev = 0;
            } else {
                resQty = _workNewResidualQty(w, goodQty, packUnit);
                consumePrev = prevUsed;
            }

            // 포장 시 소진한 "기존 잔량"을 옛 LOT 잔량에서 먼저 빼준다. (consume 이벤트를 delta 보다
            // 먼저 push해 같은 시각 동률일 때도 "옛 LOT 소진 → 새 LOT 적립" 순서로 재생되게 한다)
            if (consumePrev > 0 && !w.residualPackOutRecorded) {
                events.push({
                    date: post.date,
                    createdAt: post.createdAt,
                    _seq: String(post.createdAt) + '_a_pack',
                    type: 'unassigned',
                    kind: 'pack',
                    qty: -consumePrev,
                    sourceId: w.id || '',
                    author: w.author || ''
                });
            }
            if (resQty <= 0) return;
            _workResidualLotKeys(w).forEach(function(key) {
                const pipeIdx = key.indexOf('|');
                const paintLot = pipeIdx >= 0 ? key.slice(0, pipeIdx) : key;
                const injLot = pipeIdx >= 0 ? key.slice(pipeIdx + 1) : '-';
                events.push({
                    date: post.date,
                    createdAt: post.createdAt,
                    _seq: String(post.createdAt) + '_b_res',
                    type: 'delta',
                    kind: 'res',
                    sourceId: w.id || '',
                    key: key,
                    paintLot: paintLot,
                    injLot: injLot,
                    qty: resQty
                });
            });
        });

        // 재고 실사: 같은 날 여러 건이면 "장부수량이 가장 큰" 건만 유효로 본다.
        // (작은 장부 = 이미 조정된 값을 다시 센 오입력. 예: 1739→17 저장 후 17→0 을 또 저장하면
        //  17→0 이 최신이라 품목이 잔량 현황에서 사라진다)
        const _stByDay = {};
        laserAllWorks.forEach(function(w) {
            if (!w || !w.isResidualStocktake || w.isResidualAuditOnly) return;
            const d = String(w.date || '').slice(0, 10);
            const cur = _stByDay[d];
            if (!cur) { _stByDay[d] = w; return; }
            const nextAssign = !!w.isResidualLotAssign;
            const curAssign = !!cur.isResidualLotAssign;
            if (nextAssign !== curAssign) {
                if (nextAssign) _stByDay[d] = w;
                return;
            }
            const nextBook = Number(w.stocktakeBookQty) || 0;
            const curBook = Number(cur.stocktakeBookQty) || 0;
            if (!nextAssign && nextBook !== curBook) {
                if (nextBook > curBook) _stByDay[d] = w;
                return;
            }
            if (String(w.createdAt || w.id || '') >= String(cur.createdAt || cur.id || '')) _stByDay[d] = w;
        });
        const _validStIds = new Set(Object.keys(_stByDay).map(function(d) { return String(_stByDay[d].id || ''); }));

        // ② 수기 입출고 / LOT 절대 보정
        laserAllWorks.filter(function(w) {
            return w.isResidualManualIn || w.isResidualManualOut;
        }).forEach(function(w) {
            if (w.isResidualAuditOnly) return;
            const _mp = _packOutPosting(w, _postMap);
            if (useSnapshot && _isBeforeHistoryReset(_mp.date, resetAt, _mp.createdAt)) return;
            const qty = Number(w.quantity) || 0;
            const absQty = w.residualLotAbsoluteQty;
            const rawPaintLot = w.residualPaintLot || w.paintDate || '';
            const rawInjLot = w.lotNo || '';
            const paintLot = rawPaintLot ? _normalizePaintLot(rawPaintLot) : '';
            const injLot = rawInjLot ? _normalizeInjLot(rawInjLot) : '';
            if (w.isResidualStocktake) {
                if (!_validStIds.has(String(w.id || ''))) return; // 같은 날 더 큰 장부 실사가 있으면 무시
                events.push({ sourceId: w.id || '', kind: 'manual',
                    date: _mp.date,
                    createdAt: w.createdAt || w.id || '',
                    type: 'stocktake_set', kind: 'stocktake',
                    qty: _stocktakeCountedQty(w),
                    stocktakeLots: Array.isArray(w.stocktakeLots) ? w.stocktakeLots : null,
                    sourceId: w.id || '',
                    author: w.author || '',
                    skipFifoTrace: true
                });
                return;
            }
            if (absQty != null && w.isResidualLotAdjust && paintLot && injLot) {
                events.push({ sourceId: w.id || '', kind: 'manual',
                    date: _mp.date,
                    createdAt: w.createdAt || w.id || '',
                    type: 'absolute', kind: 'absolute',
                    key: _residualLotKey(paintLot, injLot),
                    paintLot: paintLot,
                    injLot: injLot,
                    qty: Math.max(0, Number(absQty) || 0)
                });
                return;
            }
            const plannedLots = _normalizedResidualLots(w);
            if (plannedLots) {
                const sign = w.isResidualManualIn ? 1 : -1;
                plannedLots.forEach(function(lot, idx) {
                    if (lot.unassigned) {
                        events.push({ sourceId: w.id || '', kind: 'manual',
                            date: _mp.date,
                            createdAt: w.createdAt || w.id || '',
                            _seq: _manualOutSeq(w, '_lot' + idx),
                            type: 'unassigned',
                            qty: sign * lot.qty,
                            sourceId: w.id || '',
                            author: w.author || '',
                            skipFifoTrace: true,
                            poolOnly: true
                        });
                    } else {
                        events.push({ sourceId: w.id || '', kind: 'manual',
                            date: _mp.date,
                            createdAt: w.createdAt || w.id || '',
                            _seq: _manualOutSeq(w, '_lot' + idx),
                            type: 'delta',
                            key: _residualLotKey(lot.paintLot, lot.injLot),
                            paintLot: lot.paintLot,
                            injLot: lot.injLot,
                            qty: sign * lot.qty
                        });
                    }
                });
            } else if (paintLot && injLot) {
                events.push({ sourceId: w.id || '', kind: 'manual',
                    date: _mp.date,
                    createdAt: w.createdAt || w.id || '',
                    _seq: _manualOutSeq(w, ''),
                    type: 'delta',
                    key: _residualLotKey(paintLot, injLot),
                    paintLot: paintLot,
                    injLot: injLot,
                    qty: w.isResidualManualIn ? qty : -qty
                });
            } else {
                events.push({ sourceId: w.id || '', kind: 'manual',
                    date: _mp.date,
                    createdAt: w.createdAt || w.id || '',
                    _seq: _manualOutSeq(w, ''),
                    type: 'unassigned',
                    qty: w.isResidualManualIn ? qty : -qty,
                    sourceId: w.id || '',
                    author: w.author || ''
                });
            }
        });

        // ③ 미차감 반영/리셋 — "처리한 시점"의 이벤트로 스트림에 넣는다.
        //    (예전엔 재생이 다 끝난 뒤 일괄 적용해, 처리일 이후 새로 생긴 잔량까지 깎아버렸다)
        _unmatchedActionsForProduct(_residualUnmatchedActions, carModel, partName, color).forEach(function(act) {
            if (useSnapshot && _isBeforeHistoryReset(act.date, resetAt, act.createdAt)) return;
            events.push({
                date: act.date || '',
                createdAt: act.createdAt || act.id || '',
                type: 'unmatched_action',
                kind: 'unmatched',
                sourceId: act.id || '',
                action: act.unmatchedAction,
                declared: Math.max(0, Number(act.quantity) || 0),
                author: act.author || '',
                skipFifoTrace: true
            });
        });

        events.sort(_compareEventOccurrence);

        // LOT 미지정 출고를 그 시점까지 쌓인 LOT에서 FIFO로 차감한다.
        // 어느 LOT에서 얼마나 빠졌는지 fifoTrace에 남겨서, 이력표에도 실제 배분 내역을 보여줄 수 있게 한다.
        const fifoTrace = [];
        let unmatched = 0;
        let unmatchedWriteOff = 0;
        function fifoDeductFromLots(amount, sourceEvent, trackUnmatched) {
            let remaining = amount;
            Object.values(lotMap)
                .sort(function(a, b) {
                    return String(a.paintLot || '').localeCompare(String(b.paintLot || '')) ||
                        String(a.injLot || '').localeCompare(String(b.injLot || ''));
                })
                .forEach(function(lot) {
                    if (remaining <= 0) return;
                    const available = Math.max(0, Number(lot.qty) || 0);
                    const used = Math.min(available, remaining);
                    if (used > 0) {
                        lot.qty -= used;
                        remaining -= used;
                        if (!sourceEvent || !sourceEvent.skipFifoTrace) {
                            fifoTrace.push({
                                date: sourceEvent.date || '',
                                createdAt: sourceEvent.createdAt || '',
                                seq: sourceEvent._seq || '',
                                sourceId: sourceEvent.sourceId || '',
                                author: sourceEvent.author || '',
                                paintLot: lot.paintLot,
                                injLot: lot.injLot,
                                key: String(lot.paintLot) + '|' + String(lot.injLot),
                                qty: used
                            });
                        }
                    }
                });
            if (trackUnmatched && remaining > 0) unmatched += remaining;
            return remaining;
        }

        // 키로 지정된 LOT 재고가 모자랄 때 부족분 처리: 다른 LOT(FIFO) → 미지정 풀 순으로 차감, 그래도 남으면 미차감
        function deductShortfall(amount, sourceEvent) {
            let rem = fifoDeductFromLots(amount, sourceEvent || { skipFifoTrace: true }, false);
            if (rem > 0 && manualAdj > 0) {
                const fromPool = Math.min(manualAdj, rem);
                manualAdj -= fromPool;
                rem -= fromPool;
            }
            if (rem > 0) unmatched += rem;
        }

        function currentResidualTotal() {
            return Object.values(lotMap).reduce(function(s, l) {
                return s + Math.max(0, Number(l.qty) || 0);
            }, 0) + Math.max(0, manualAdj);
        }

        // 실사 수량 = 그 시점의 실물 잔량. 재생 결과와 무관하게 그 시점 총 잔량을 target 으로 확정한다.
        //  ① 보유 LOT을 target 까지 FIFO로 줄이고
        //  ② 남은 차이는 미지정(manualAdj)으로 맞춘다. 기존 음수 채무(미차감 등)는 실사 수량이 우선하므로 버린다.
        // (예전 구현은 currentResidualTotal 의 Math.max(0,manualAdj) 클램프 때문에 음수 채무가 있으면
        //  manualAdj 가 음수로 남았다가 뒤의 `manualAdj<0→0` 에서 통째로 0이 돼 실사 수량이 사라졌다)
        function _lotSumOnly() {
            return Object.values(lotMap).reduce(function(s, l) {
                return s + Math.max(0, Number(l.qty) || 0);
            }, 0);
        }
        function applyStocktakeSet(target, sourceEvent) {
            target = Math.max(0, Math.round(Number(target) || 0));
            var stl = sourceEvent && Array.isArray(sourceEvent.stocktakeLots) ? sourceEvent.stocktakeLots : null;
            if (stl && stl.length) {
                // 실사 시점에 확정한 LOT별 실사 수량으로 덮어쓴다 (LOT 정보 보존).
                //  - 목록에 있는 LOT: 그 수량으로 세팅
                //  - 목록에 없는 보유 LOT: 0 (실사에서 확인 안 됨)
                //  - 남은 차이(target - LOT합)는 미지정으로
                var wanted = {};
                stl.forEach(function(l) {
                    var pl = _normalizePaintLot((l && l.paintLot) || '');
                    var il = _normalizeInjLot((l && l.injLot) || '');
                    if (!pl || pl === '-' || !il || il === '-') return;
                    wanted[_residualLotKey(pl, il)] = Math.max(0, Math.round(Number(l && l.qty) || 0));
                });
                var assigned = 0;
                Object.keys(lotMap).forEach(function(k) {
                    if (Object.prototype.hasOwnProperty.call(wanted, k)) {
                        lotMap[k].qty = wanted[k];
                        assigned += wanted[k];
                        delete wanted[k];
                    } else {
                        lotMap[k].qty = 0;
                    }
                });
                Object.keys(wanted).forEach(function(k) {
                    var pipeIdx = k.indexOf('|');
                    ensureLot(k, pipeIdx >= 0 ? k.slice(0, pipeIdx) : k, pipeIdx >= 0 ? k.slice(pipeIdx + 1) : '-').qty = wanted[k];
                    assigned += wanted[k];
                });
                manualAdj = Math.max(0, target - assigned);
                return;
            }
            var lotSum = _lotSumOnly();
            if (lotSum > target) {
                fifoDeductFromLots(lotSum - target, sourceEvent || { skipFifoTrace: true }, false);
                lotSum = _lotSumOnly();
            }
            manualAdj = Math.max(0, target - lotSum);
        }

        // ★ 이벤트를 시간순으로 재생하면서 그 시점에 처리한다. 미지정 출고를 전부 쌓았다가
        //   맨 마지막에 "최종" LOT 상태에서 한 번에 FIFO 차감하면, 과거 미지정 출고가 그 이후에
        //   새로 생긴(당시엔 존재하지도 않았던) LOT에서 잘못 빠져나가는 오류가 생긴다.
        //   (예: 7/13 미지정 출고가 7/20에 새로 생긴 LOT의 잔량을 갉아먹는 문제)
        const steps = [];
        const openingTotal = currentResidualTotal();
        events.forEach(function(e) {
            const _before = currentResidualTotal();
            (function() {
            if (e.type === 'stocktake_set') {
                applyStocktakeSet(e.qty, e);
                unmatched = 0;
                return;
            }
            if (e.type === 'unassigned') {
                if (e.qty >= 0) {
                    manualAdj += e.qty;
                } else {
                    let remainingOut = Math.abs(e.qty);
                    const fromPool = Math.min(manualAdj, remainingOut);
                    manualAdj -= fromPool;
                    remainingOut -= fromPool;
                    if (remainingOut > 0) fifoDeductFromLots(remainingOut, e, true);
                }
                return;
            }
            if (e.type === 'unmatched_action') {
                // 이 시점까지 쌓인 미차감(unmatched)에만 적용한다.
                const amount = e.declared > 0 ? Math.min(e.declared, unmatched) : unmatched;
                if (amount <= 0) { unmatched = 0; return; }
                if (e.action === 'absorb') {
                    const before = _lotSumOnly() + Math.max(0, manualAdj);
                    let remain = amount;
                    const fromPool = Math.min(Math.max(0, manualAdj), remain);
                    manualAdj -= fromPool;
                    remain -= fromPool;
                    if (remain > 0) fifoDeductFromLots(remain, e, false);
                    const after = _lotSumOnly() + Math.max(0, manualAdj);
                    unmatched = Math.max(0, unmatched - Math.max(0, before - after));
                } else if (e.action === 'clear') {
                    unmatched = Math.max(0, unmatched - amount);
                    unmatchedWriteOff += amount;
                }
                return;
            }
            const row = ensureLot(e.key, e.paintLot, e.injLot);
            if (e.type === 'absolute') {
                row.qty = Math.max(0, Number(e.qty) || 0);
            } else {
                row.qty += Number(e.qty) || 0;
                if (row.qty < 0) {
                    const _short = Math.abs(row.qty);
                    row.qty = 0;
                    deductShortfall(_short, e);
                }
            }
            })();
            steps.push({
                idx: steps.length,
                sourceId: e.sourceId || '',
                kind: e.kind || '',
                seq: String(e._seq || e.createdAt || ''),
                before: _before,
                after: currentResidualTotal()
            });
        });

        if (manualAdj < 0) manualAdj = 0;

        const lots = Object.values(lotMap)
            .map(function(l) { return { paintLot: l.paintLot, injLot: l.injLot, qty: Math.round(l.qty) }; })
            .filter(function(l) { return l.qty > 0; })
            .sort(function(a, b) {
                return String(a.paintLot || '').localeCompare(String(b.paintLot || '')) ||
                    String(a.injLot || '').localeCompare(String(b.injLot || ''));
            });

        return {
            lots: lots,
            manualAdj: manualAdj,
            fifoTrace: fifoTrace,
            unmatched: Math.round(unmatched * 1000) / 1000,
            unmatchedWriteOff: Math.round(unmatchedWriteOff * 1000) / 1000,
            steps: steps,
            openingTotal: openingTotal
        };
    }

    // 레이저 대기 수량 보정(LaserStandbyModule)과 동일한 UX: 총수량 + LOT별 재고 배분(추가/삭제 가능)을 한 화면에서 고친다.
    function _residualAdjustLotRowHtml(lot) {
        lot = lot || {};
        const paintLot = String(lot.paintLot || '').trim();
        const injLot = String(lot.injLot || '').trim();
        const qty = Math.max(0, Number(lot.qty) || 0);
        return `
            <div class="lw-adj-res-lot-row" style="display:grid;grid-template-columns:1fr 1fr 140px 34px;gap:8px;align-items:end;margin-bottom:8px;">
                <div class="form-group" style="margin:0;">
                    <label class="form-label">도장 LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input lw-adj-res-paint-lot" value="${_esc(paintLot)}"
                        placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">사출 LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input lw-adj-res-inj-lot" value="${_esc(injLot)}"
                        placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">LOT 수량</label>
                    <input type="number" class="form-input lw-adj-res-lot-qty" value="${qty || ''}" min="0" placeholder="0"
                        oninput="LaserWipModule.onAdjustResAllLotQtyInput()">
                </div>
                <button type="button" class="btn btn-sm btn-danger" style="height:38px;padding:0;"
                    title="LOT 행 삭제" onclick="LaserWipModule.removeAdjustResAllLotRow(this)">−</button>
            </div>`;
    }

    function addAdjustResAllLotRow() {
        const container = document.getElementById('lwAdjResAllLotRows');
        if (!container) return;
        container.insertAdjacentHTML('beforeend', _residualAdjustLotRowHtml({}));
        onAdjustResAllLotQtyInput();
    }

    // LOT 행이 1개뿐일 때는 배분 방식이 하나로 정해져 있으므로(총수량 = 그 LOT 수량),
    // "수정 후 총수량" 입력에 맞춰 그 LOT 수량도 실시간으로 따라가게 한다.
    function onAdjustResAllTotalQtyInput(value) {
        const container = document.getElementById('lwAdjResAllLotRows');
        if (!container) return;
        const rows = container.querySelectorAll('.lw-adj-res-lot-row');
        if (rows.length !== 1) return;
        const qtyInput = rows[0].querySelector('.lw-adj-res-lot-qty');
        if (qtyInput) qtyInput.value = value;
    }

    // 반대 방향: LOT별 수량을 고치면(추가/삭제 포함) "수정 후 총수량"이 그 합계를 따라가게 한다.
    function onAdjustResAllLotQtyInput() {
        const container = document.getElementById('lwAdjResAllLotRows');
        const totalInput = document.getElementById('lwAdjResAllQty');
        if (!container || !totalInput) return;
        const sum = Array.from(container.querySelectorAll('.lw-adj-res-lot-qty'))
            .reduce(function(s, input) { return s + Math.max(0, parseInt(input.value || '0', 10) || 0); }, 0);
        totalInput.value = sum;
    }

    function removeAdjustResAllLotRow(button) {
        const container = document.getElementById('lwAdjResAllLotRows');
        const row = button && button.closest ? button.closest('.lw-adj-res-lot-row') : null;
        if (!container || !row) return;
        const rows = container.querySelectorAll('.lw-adj-res-lot-row');
        if (rows.length <= 1) {
            row.querySelectorAll('input').forEach(function(input) { input.value = ''; });
            onAdjustResAllLotQtyInput();
            return;
        }
        row.remove();
        onAdjustResAllLotQtyInput();
    }

    function _readAdjustResAllLotRows() {
        return Array.from(document.querySelectorAll('#lwAdjResAllLotRows .lw-adj-res-lot-row'))
            .map(function(row) {
                return {
                    paintLot: String((row.querySelector('.lw-adj-res-paint-lot') || {}).value || '').trim(),
                    injLot: String((row.querySelector('.lw-adj-res-inj-lot') || {}).value || '').trim(),
                    qty: Math.max(0, parseInt((row.querySelector('.lw-adj-res-lot-qty') || {}).value || '0', 10) || 0)
                };
            })
            .filter(function(lot) { return lot.paintLot || lot.injLot || lot.qty > 0; });
    }

    function openAdjustResidualSingleLotModal(keyEnc, paintLotEnc, injLotEnc, currentQty) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        const paintLot = _decodeArg(paintLotEnc);
        const injLot = _decodeArg(injLotEnc);
        const curQty = Math.max(0, Number(currentQty) || 0);
        const today = new Date().toISOString().slice(0, 10);

        UIUtils.showModal('레이져 잔량 LOT 보정', `
            <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.18);border-radius:8px;padding:12px 14px;margin-bottom:14px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                    <strong>${_esc(carModel)}</strong> / ${_esc(partName)}${color ? ' / ' + _esc(color) : ''}
                </div>
                <div style="font-size:0.82rem;margin-top:6px;">
                    도장 LOT <strong style="font-family:monospace;color:var(--accent-green);">${_esc(paintLot || '-')}</strong>
                    · 사출 LOT <strong style="font-family:monospace;">${_esc(injLot || '-')}</strong>
                </div>
                <div style="font-size:0.82rem;color:var(--text-secondary);margin-top:4px;">
                    현재 수량 <strong style="color:var(--accent-orange,#f59e0b);">${UIUtils.formatNumber(curQty)} EA</strong>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수정 기준일</label>
                    <input type="date" class="form-input" id="lwAdjResLotDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">수정 후 수량 (EA)</label>
                    <input type="number" class="form-input" id="lwAdjResLotQty" value="${curQty}" min="0" placeholder="0">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">비고</label>
                <input type="text" class="form-input" id="lwAdjResLotNote" placeholder="LOT 보정">
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveAdjustResidualSingleLotModal('${_jsArg(keyEnc || '')}','${_jsArg(paintLotEnc || '')}','${_jsArg(injLotEnc || '')}',${curQty})">저장</button>
        `, 'md');
    }

    async function saveAdjustResidualSingleLotModal(keyEnc, paintLotEnc, injLotEnc, currentQty) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        if (!_validateProductIdentity(carModel, partName, color)) {
            UIUtils.toast('품목 정보가 올바르지 않습니다. 목록에서 다시 시도해 주세요.', 'error');
            return;
        }
        const paintLot = _normalizePaintLot(_decodeArg(paintLotEnc));
        const injLot = _normalizeInjLot(_decodeArg(injLotEnc));
        if (!paintLot || paintLot === '-' || !injLot || injLot === '-') {
            UIUtils.toast('도장/사출 LOT 정보가 올바르지 않습니다.', 'warning');
            return;
        }
        const curQty = Math.max(0, Number(currentQty) || 0);
        const targetQty = Math.max(0, parseInt((document.getElementById('lwAdjResLotQty') || {}).value || '0', 10) || 0);
        const date = (document.getElementById('lwAdjResLotDate') || {}).value || new Date().toISOString().slice(0, 10);
        const note = ((document.getElementById('lwAdjResLotNote') || {}).value || '').trim()
            || (`LOT ${paintLot}/${injLot} 보정`);
        const diff = targetQty - curQty;

        if (diff === 0) {
            UIUtils.closeModal();
            UIUtils.toast('변경된 수량이 없습니다.', 'info');
            return;
        }

        const prod = _getResidualProducts().find(function(p) {
            return p.carModel === carModel && p.partName === partName && (!color || p.color === color);
        });
        const packUnit = prod ? _num(prod.packUnit || prod.packingUnit || prod.packageUnit || prod.packQty || prod.packingQty) : 0;

        try {
            await _neutralizePriorLotAdjustRecords(carModel, partName, color, paintLot, injLot);
            await Storage.add(STORE_LASER, {
                date,
                carModel,
                partName,
                color,
                lotNo: injLot,
                residualPaintLot: paintLot,
                paintDate: paintLot,
                note,
                packUnit,
                isManual: true,
                isResidualLotAdjust: true,
                residualLotAbsoluteQty: targetQty,
                quantity: Math.abs(diff) || targetQty,
                isResidualManualIn: diff >= 0,
                isResidualManualOut: diff < 0,
                author: _currentUserName()
            });
        } catch (err) {
            console.error('[LaserWip] saveAdjustResidualSingleLotModal failed:', err);
            UIUtils.toast('LOT 보정 저장에 실패했습니다.', 'error');
            return;
        }

        UIUtils.closeModal();
        UIUtils.toast(`LOT ${paintLot}/${injLot} 수량이 ${UIUtils.formatNumber(curQty)} → ${UIUtils.formatNumber(targetQty)} EA로 수정되었습니다.`, 'success');
        refresh();
        setTimeout(function() { showResidualDetail(_productKey(carModel, partName, color)); }, 80);
    }

    function openAdjustResidualLotModal(keyEnc) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        const { lots, manualAdj } = _calcResidualLotDetail(carModel, partName, color);
        const initialLots = lots.length > 0
            ? lots.map(function(l) { return { paintLot: l.paintLot, injLot: l.injLot, qty: l.qty }; })
            : [{ paintLot: '', injLot: '', qty: 0 }];
        const totalQty = initialLots.reduce(function(s, l) { return s + (Number(l.qty) || 0); }, 0);
        const today = new Date().toISOString().slice(0, 10);
        const unassignedNote = manualAdj > 0
            ? `<div style="font-size:0.76rem;color:var(--accent-orange,#f59e0b);margin-top:8px;">LOT 미지정 잔량 ${UIUtils.formatNumber(manualAdj)} EA는 이 보정에 포함되지 않습니다. LOT 표의 'LOT 지정' 버튼으로 별도 처리하세요.</div>`
            : '';

        UIUtils.showModal('레이져 잔량 보정', `
            <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.18);border-radius:8px;padding:12px 14px;margin-bottom:14px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                    <strong>${_esc(carModel)}</strong> / ${_esc(partName)}${color ? ' / ' + _esc(color) : ''}
                </div>
                <div style="font-size:0.82rem;color:var(--text-secondary);margin-top:4px;">
                    현재 잔량 <strong style="color:var(--accent-orange,#f59e0b);">${UIUtils.formatNumber(totalQty)} EA</strong>
                </div>
                <div style="font-size:0.78rem;color:var(--text-muted);margin-top:8px;line-height:1.45;">
                    수량 보정은 <strong>현재 실사 수량</strong>을 기준으로 LOT별 잔량을 맞춥니다.
                    과거 이력(음수 포함)과 무관하게 입력한 값으로 현재 수량이 덮어씌워집니다.
                </div>
                ${unassignedNote}
            </div>
            <div class="form-row" style="margin-bottom:12px;">
                <div class="form-group">
                    <label class="form-label">수정 기준일</label>
                    <input type="date" class="form-input" id="lwAdjResAllDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">수정 후 총수량 (EA)</label>
                    <input type="number" class="form-input" id="lwAdjResAllQty" value="${totalQty}" min="0" placeholder="0"
                        oninput="LaserWipModule.onAdjustResAllTotalQtyInput(this.value)">
                </div>
            </div>
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:12px;margin-bottom:12px;">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                    <div>
                        <strong style="font-size:0.85rem;">LOT별 재고 배분</strong>
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">도장·사출 LOT는 YYMMDD(6자리) 필수 · LOT 수량 합계 = 총수량</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-outline" onclick="LaserWipModule.addAdjustResAllLotRow()">
                        <span class="material-symbols-outlined" style="font-size:1rem;">add</span> LOT 추가
                    </button>
                </div>
                <div id="lwAdjResAllLotRows">${initialLots.map(_residualAdjustLotRowHtml).join('')}</div>
            </div>
            <div class="form-group">
                <label class="form-label">비고</label>
                <input type="text" class="form-input" id="lwAdjResAllNote" placeholder="LOT 보정">
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveAdjustResidualLotModal('${_jsArg(keyEnc || '')}')">저장</button>
        `, 'lg');
    }

    async function saveAdjustResidualLotModal(keyEnc) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        if (!_validateProductIdentity(carModel, partName, color)) {
            UIUtils.toast('품목 정보가 올바르지 않습니다. 목록에서 다시 시도해 주세요.', 'error');
            return;
        }

        const rows = _readAdjustResAllLotRows();
        const totalQty = Math.max(0, parseInt((document.getElementById('lwAdjResAllQty') || {}).value || '0', 10) || 0);
        const date = (document.getElementById('lwAdjResAllDate') || {}).value || new Date().toISOString().slice(0, 10);
        const noteInput = ((document.getElementById('lwAdjResAllNote') || {}).value || '').trim();

        // LOT이 1개뿐이면 배분 방식이 유일하므로(총수량 = 그 LOT 수량) 저장 시점에 자동으로 맞춰준다.
        if (rows.length === 1 && totalQty > 0) {
            rows[0].qty = totalQty;
        }

        const invalidRow = rows.find(function(row) { return !row.paintLot || !row.injLot || row.qty <= 0; });
        if (!rows.length || invalidRow) {
            UIUtils.toast('각 LOT 행의 도장 LOT, 사출 LOT, LOT 수량을 모두 입력해 주세요.', 'warning');
            return;
        }

        const formatError = rows.reduce(function(err, row) {
            if (err) return err;
            const paintErr = _lotValidationMessage(row.paintLot);
            if (paintErr) return '도장 LOT: ' + paintErr;
            const injErr = _lotValidationMessage(row.injLot);
            if (injErr) return '사출 LOT: ' + injErr;
            return null;
        }, null);
        if (formatError) {
            UIUtils.toast(formatError, 'warning');
            return;
        }

        const rowSum = rows.reduce(function(s, row) { return s + row.qty; }, 0);
        if (Math.abs(rowSum - totalQty) > 0.001) {
            UIUtils.toast(
                `LOT 수량 합계(${UIUtils.formatNumber(rowSum)} EA)와 수정 후 총수량(${UIUtils.formatNumber(totalQty)} EA)이 일치하지 않습니다.`,
                'warning'
            );
            return;
        }

        const seenKeys = {};
        for (let i = 0; i < rows.length; i++) {
            const dupKey = _residualLotKey(_normalizePaintLot(rows[i].paintLot), _normalizeInjLot(rows[i].injLot));
            if (seenKeys[dupKey]) {
                UIUtils.toast('같은 LOT(도장+사출)이 두 번 입력되었습니다. 한 행으로 합쳐 주세요.', 'warning');
                return;
            }
            seenKeys[dupKey] = true;
        }

        const detail = _calcResidualLotDetail(carModel, partName, color);
        const currentLots = {};
        (detail.lots || []).forEach(function(l) {
            currentLots[_residualLotKey(l.paintLot, l.injLot)] = Math.max(0, Number(l.qty) || 0);
        });

        const submittedKeys = {};
        const changes = [];
        rows.forEach(function(row) {
            const paintLot = _normalizePaintLot(row.paintLot);
            const injLot = _normalizeInjLot(row.injLot);
            const key = _residualLotKey(paintLot, injLot);
            submittedKeys[key] = true;
            const curQty = currentLots[key] || 0;
            if (row.qty !== curQty) {
                changes.push({ paintLot, injLot, targetQty: row.qty, curQty });
            }
        });
        // 화면에서 지운 기존 LOT은 더 이상 보유하지 않는다는 뜻이므로 0으로 보정한다.
        Object.keys(currentLots).forEach(function(key) {
            if (submittedKeys[key] || currentLots[key] <= 0) return;
            const pipeIdx = key.indexOf('|');
            changes.push({
                paintLot: pipeIdx >= 0 ? key.slice(0, pipeIdx) : key,
                injLot: pipeIdx >= 0 ? key.slice(pipeIdx + 1) : '-',
                targetQty: 0,
                curQty: currentLots[key]
            });
        });

        if (!changes.length) {
            UIUtils.closeModal();
            UIUtils.toast('변경된 수량이 없습니다.', 'info');
            return;
        }

        const prod = _getResidualProducts().find(function(p) { return p.carModel === carModel && p.partName === partName && (!color || p.color === color); });
        const packUnit = prod ? _num(prod.packUnit || prod.packingUnit || prod.packageUnit || prod.packQty || prod.packingQty) : 0;
        const note = noteInput || 'LOT 보정';
        const author = _currentUserName();

        try {
            for (let i = 0; i < changes.length; i++) {
                const ch = changes[i];
                const diff = ch.targetQty - ch.curQty;
                // 이전 LOT 절대보정은 감사처리 후, 이번 보정만 실재고로 반영
                await _neutralizePriorLotAdjustRecords(carModel, partName, color, ch.paintLot, ch.injLot);
                // ★ 원천 작업의 laserResidualQty를 직접 고치지 않는다.
                //    (고치면 과거 수기 출고가 남은 채 기준량만 커져 LOT 합과 총잔량이 다시 어긋남)
                //    residualLotAbsoluteQty로 “현재 실사 수량”을 덮어쓰는 것이 수량 보정의 의미이다.
                await Storage.add(STORE_LASER, {
                    date,
                    carModel,
                    partName,
                    color,
                    lotNo: ch.injLot,
                    residualPaintLot: ch.paintLot,
                    note,
                    packUnit,
                    isManual: true,
                    isResidualLotAdjust: true,
                    residualLotAbsoluteQty: ch.targetQty,
                    quantity: Math.abs(diff) || ch.targetQty,
                    isResidualManualIn: diff >= 0,
                    isResidualManualOut: diff < 0,
                    author
                });
            }
        } catch (err) {
            console.error('[LaserWip] saveAdjustResidualLotModal failed:', err);
            UIUtils.toast('LOT 보정 저장에 실패했습니다.', 'error');
            return;
        }

        UIUtils.closeModal();
        UIUtils.toast(`잔량이 LOT ${changes.length}건 보정되었습니다. (총 ${UIUtils.formatNumber(rowSum)} EA)`, 'success');
        refresh();
        setTimeout(function() { showResidualDetail(_productKey(carModel, partName, color)); }, 80);
    }

    // LOT 정보 없이 남아있는 레거시 수기 잔량(LOT 미지정)을 찾는다.
    // _calcResidualLotDetail의 manualAdj 판별 조건과 동일해야 화면과 실제 대상이 어긋나지 않는다.
    function _findUnassignedResidualRecords(carModel, partName, color) {
        return (_getLaserWorks()).filter(function(w) {
            if ((w.carModel || '') !== carModel || (w.partName || '') !== partName) return false;
            if (color && (w.color || '') !== color) return false;
            if (!(w.isResidualManualIn || w.isResidualManualOut)) return false;
            if (w.residualLotAbsoluteQty != null) return false;
            if (w.isResidualAuditOnly) return false;
            const rawPaintLot = w.residualPaintLot || w.paintDate || '';
            const rawInjLot = w.lotNo || '';
            return !(rawPaintLot && rawInjLot);
        });
    }

    function _isUnassignedOpeningLot(lot) {
        if (!lot) return true;
        const paintLot = String(lot.paintLot || lot.paintDate || '').trim();
        const injLot = String(lot.injLot || lot.lotNo || '').trim();
        return _isUnassignedPaintLot(paintLot) || _isUnassignedInjLot(injLot);
    }

    // 이력 리셋 스냅샷에 남아 있는 'LOT 미지정'을 지정 LOT로 옮긴다.
    async function _convertUnassignedInResidualReset(carModel, partName, color, paintLot, injLot, assignQty) {
        await _ensureResidualHistoryResetsLoaded();
        const reset = _getResidualHistoryReset(carModel, partName, color);
        if (!reset || !Array.isArray(reset.openingLots) || !reset.openingLots.length) {
            return { converted: 0, changed: false };
        }

        let remaining = Math.max(0, Number(assignQty) || 0);
        let converted = 0;
        const nextLots = [];
        reset.openingLots.forEach(function(lot) {
            const qty = Math.max(0, Number(lot && lot.qty) || 0);
            if (qty <= 0) return;
            if (!_isUnassignedOpeningLot(lot) || remaining <= 0) {
                nextLots.push(Object.assign({}, lot, { qty: qty }));
                return;
            }
            const take = Math.min(qty, remaining);
            converted += take;
            remaining -= take;
            const left = qty - take;
            if (left > 0) {
                nextLots.push(Object.assign({}, lot, { qty: left }));
            }
        });

        if (converted <= 0) return { converted: 0, changed: false };

        const paintNorm = _normalizePaintLot(paintLot);
        const injNorm = _normalizeInjLot(injLot);
        let merged = false;
        nextLots.forEach(function(lot) {
            if (merged) return;
            if (_normalizePaintLot(lot.paintLot || lot.paintDate || '') === paintNorm
                && _normalizeInjLot(lot.injLot || lot.lotNo || '') === injNorm) {
                lot.qty = Math.max(0, Number(lot.qty) || 0) + converted;
                lot.paintLot = paintNorm;
                lot.injLot = injNorm;
                merged = true;
            }
        });
        if (!merged) {
            nextLots.push({ paintLot: paintNorm, injLot: injNorm, qty: converted });
        }

        const lotSum = nextLots.reduce(function(sum, lot) {
            return sum + Math.max(0, Number(lot.qty) || 0);
        }, 0);
        const key = (reset.key) || _productKeyRaw(carModel, partName, color);
        _residualHistoryResets = (_residualHistoryResets || []).map(function(row) {
            const rk = (row && row.key) || _productKeyRaw(row && row.carModel, row && row.partName, row && row.color);
            if (rk !== key) return row;
            return Object.assign({}, row, {
                openingLots: nextLots,
                openingStock: lotSum,
                updatedAt: new Date().toISOString()
            });
        });
        await _saveResidualHistoryResets();
        return { converted: converted, changed: true };
    }

    // 잔량이 LOT 없이(미지정) 남아있을 때 도장/사출 LOT을 새로 지정해서 정상 LOT 표로 편입시킨다.
    function openAssignResidualLotModal(keyEnc, currentQty) {
        if (!_canEditWip()) { UIUtils.toast('관리자·레이져운영자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        const detail = _calcResidualLotDetail(carModel, partName, color);
        const liveUnassigned = Math.max(0, Number(detail.manualAdj) || 0);
        const curQty = liveUnassigned > 0 ? liveUnassigned : Math.max(0, Number(currentQty) || 0);
        if (curQty <= 0) {
            UIUtils.toast('지정할 LOT 미지정 잔량이 없습니다.', 'info');
            return;
        }
        const today = (typeof UIUtils !== 'undefined' && UIUtils.today) ? UIUtils.today() : new Date().toISOString().slice(0, 10);

        // 이 품목의 이전 입·출고 LOT 이력 — 미지정 잔량이 어느 LOT인지 추정하는 근거로 보여준다.
        let flowHtml = '';
        try {
            const flow = _buildResidualFlowRows();
            const sameProd = function(r) {
                return (r.carModel || '') === carModel && (r.partName || '') === partName
                    && (!color || (r.color || '') === color || (r.color || '') === '-');
            };
            const merged = (flow.incomingRows || []).filter(sameProd).map(function(r) { return Object.assign({ io: '입고' }, r); })
                .concat((flow.outgoingRows || []).filter(sameProd).map(function(r) { return Object.assign({ io: '출고' }, r); }))
                .sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); })
                .slice(0, 15);
            if (merged.length) {
                const rws = merged.map(function(r) {
                    const inj = String(r.injLot || '-');
                    const pnt = String(r.paintLot || '-');
                    const firstInj = (inj.match(/\d{6}/) || [''])[0];
                    const firstPnt = (pnt.match(/\d{6}/) || [''])[0];
                    const clickable = firstInj || firstPnt;
                    return `<tr style="border-bottom:1px solid var(--border-color);${clickable ? 'cursor:pointer;' : ''}"
                            ${clickable ? `onclick="LaserWipModule._fillAssignLot('${firstInj}','${firstPnt}')" onmouseover="this.style.background='rgba(37,99,235,0.06)'" onmouseout="this.style.background=''"` : ''}>
                        <td style="padding:5px 8px;white-space:nowrap;">${_esc(r.date || '-')}</td>
                        <td style="padding:5px 8px;white-space:nowrap;color:${r.io === '입고' ? 'var(--accent-green)' : 'var(--accent-blue)'};font-weight:600;">${r.io}</td>
                        <td style="padding:5px 8px;white-space:nowrap;font-family:monospace;color:var(--accent-green);">${_esc(pnt)}</td>
                        <td style="padding:5px 8px;white-space:nowrap;font-family:monospace;">${_esc(inj)}</td>
                        <td style="padding:5px 8px;text-align:right;white-space:nowrap;">${UIUtils.formatNumber(r.qty || 0)}</td>
                        <td style="padding:5px 8px;white-space:nowrap;font-size:0.72rem;color:var(--text-muted);">${_esc(r.route || '')}</td>
                    </tr>`;
                }).join('');
                flowHtml = `
                    <div style="margin-bottom:12px;">
                        <div style="font-size:0.78rem;font-weight:700;color:var(--text-secondary);margin-bottom:4px;">이전 입·출고 LOT 이력 <span style="font-weight:400;color:var(--text-muted);">— 행을 누르면 도장/사출 LOT이 입력됩니다</span></div>
                        <div style="max-height:180px;overflow:auto;border:1px solid var(--border-color);border-radius:8px;">
                            <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
                                <thead><tr style="background:var(--bg-secondary);position:sticky;top:0;">
                                    <th style="padding:5px 8px;text-align:left;white-space:nowrap;">일자</th>
                                    <th style="padding:5px 8px;text-align:left;">구분</th>
                                    <th style="padding:5px 8px;text-align:left;">도장 LOT</th>
                                    <th style="padding:5px 8px;text-align:left;">사출 LOT</th>
                                    <th style="padding:5px 8px;text-align:right;">수량</th>
                                    <th style="padding:5px 8px;text-align:left;">경로</th>
                                </tr></thead>
                                <tbody>${rws}</tbody>
                            </table>
                        </div>
                    </div>`;
            }
        } catch (e) { flowHtml = ''; }

        // 상세 모달 위에 스택으로 띄운다(자식 오버레이는 가려져 클릭이 안 되는 경우가 있음).
        try {
            UIUtils.showModal('레이져 잔량 LOT 지정', `
            <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.18);border-radius:8px;padding:12px 14px;margin-bottom:14px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                    <strong>${_esc(carModel)}</strong> / ${_esc(partName)}${color ? ' / ' + _esc(color) : ''}
                </div>
                <div style="font-size:0.82rem;color:var(--text-secondary);margin-top:4px;">
                    LOT 미지정 잔량 <strong style="color:var(--accent-orange,#f59e0b);">${UIUtils.formatNumber(curQty)} EA</strong>
                </div>
            </div>
            <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px;">
                도장/사출 LOT이 없어 '미지정'으로 표시된 잔량입니다. LOT을 지정하면 정상 LOT 표로 이동합니다.
                ${(_getResidualHistoryReset(carModel, partName, color) ? '<br>이력 리셋 스냅샷의 미지정도 함께 전환됩니다.' : '')}
            </div>
            ${flowHtml}
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">사출 LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwAssignResInjLot" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div class="form-group">
                    <label class="form-label">도장 작업LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwAssignResPaintLot" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수정 기준일</label>
                    <input type="date" class="form-input" id="lwAssignResDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">지정 수량 (EA)</label>
                    <input type="number" class="form-input" id="lwAssignResQty" value="${curQty}" min="1" max="${curQty}" placeholder="0">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">비고</label>
                <input type="text" class="form-input" id="lwAssignResNote" placeholder="LOT 지정">
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveAssignResidualLotModal('${_jsArg(keyEnc || '')}',${curQty})">저장</button>
        `, 'sm');
        } catch (err) {
            console.error('[LaserWip] openAssignResidualLotModal failed:', err);
            UIUtils.toast('LOT 지정 창을 열 수 없습니다.', 'error');
        }
    }

    // 이전 입출고 LOT 이력 행 클릭 → 도장/사출 LOT 입력칸 자동 채움
    function _fillAssignLot(injLot, paintLot) {
        const inj = document.getElementById('lwAssignResInjLot');
        const pnt = document.getElementById('lwAssignResPaintLot');
        if (inj && injLot) { inj.value = injLot; try { _validateLotFormat(inj); } catch (e) {} }
        if (pnt && paintLot) { pnt.value = paintLot; try { _validateLotFormat(pnt); } catch (e) {} }
        if (inj && !inj.value && pnt) pnt.focus();
    }

    async function saveAssignResidualLotModal(keyEnc, currentQty) {
        if (!_canEditWip()) { UIUtils.toast('관리자·레이져운영자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        if (!_validateProductIdentity(carModel, partName, color)) {
            UIUtils.toast('품목 정보가 올바르지 않습니다.', 'warning');
            return;
        }

        const injLot = ((document.getElementById('lwAssignResInjLot') || {}).value || '').trim();
        const paintLot = ((document.getElementById('lwAssignResPaintLot') || {}).value || '').trim();
        if (!injLot) {
            UIUtils.toast('사출 LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwAssignResInjLot')?.focus();
            return;
        }
        const injLotErr = _lotValidationMessage(injLot);
        if (injLotErr) {
            UIUtils.toast('사출 LOT: ' + injLotErr, 'warning');
            document.getElementById('lwAssignResInjLot')?.focus();
            return;
        }
        if (!paintLot) {
            UIUtils.toast('도장 작업LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwAssignResPaintLot')?.focus();
            return;
        }
        const paintLotErr = _lotValidationMessage(paintLot);
        if (paintLotErr) {
            UIUtils.toast('도장 작업LOT: ' + paintLotErr, 'warning');
            document.getElementById('lwAssignResPaintLot')?.focus();
            return;
        }

        const date = (document.getElementById('lwAssignResDate') || {}).value || new Date().toISOString().slice(0, 10);

        // 현재 잔량 상태(LOT별 + 미지정)를 그대로 스냅샷으로 잡고, 지정 수량만큼만
        // "미지정 → 지정 LOT" 로 옮긴 재고 실사 레코드 1건을 남긴다.
        // 총 잔량은 변하지 않으며, 엔진이 가장 신뢰하는 "최신 실사" 경로를 타므로
        // 이후 재고정 로직이 지정 결과를 덮어쓰지 않는다.
        const detail = _calcResidualLotDetail(carModel, partName, color);
        const curLots = (detail.lots || [])
            .map(function (l) {
                return {
                    paintLot: _normalizePaintLot(l.paintLot),
                    injLot: _normalizeInjLot(l.injLot),
                    qty: Math.max(0, Math.round(Number(l.qty) || 0))
                };
            })
            .filter(function (l) { return l.qty > 0; });
        const unassignedNow = Math.max(0, Math.round(Number(detail.manualAdj) || 0));

        let targetQty = Math.max(0, parseInt((document.getElementById('lwAssignResQty') || {}).value || '0', 10) || 0);
        if (targetQty <= 0) {
            UIUtils.toast('지정 수량을 입력해 주세요.', 'warning');
            return;
        }
        if (unassignedNow <= 0) {
            UIUtils.toast('지정할 LOT 미지정 잔량이 없습니다.', 'info');
            return;
        }
        if (targetQty > unassignedNow) targetQty = unassignedNow;

        const nPaint = _normalizePaintLot(paintLot);
        const nInj = _normalizeInjLot(injLot);
        const key = _residualLotKey(nPaint, nInj);
        const merged = curLots.slice();
        const hit = merged.find(function (l) { return _residualLotKey(l.paintLot, l.injLot) === key; });
        if (hit) hit.qty += targetQty;
        else merged.push({ paintLot: nPaint, injLot: nInj, qty: targetQty });
        const remainUnassigned = Math.max(0, unassignedNow - targetQty);
        const countedTotal = merged.reduce(function (s, l) { return s + l.qty; }, 0) + remainUnassigned;

        const note = ((document.getElementById('lwAssignResNote') || {}).value || '').trim()
            || ('LOT 지정 ' + paintLot + '/' + injLot);
        const prod = _getResidualProducts().find(function (p) {
            return p.carModel === carModel && p.partName === partName && (!color || p.color === color);
        });
        const packUnit = prod ? _num(prod.packUnit || prod.packingUnit || prod.packageUnit || prod.packQty || prod.packingQty) : 0;

        try {
            // 같은 날 기존 재고 실사 스냅샷은 감사용으로 내려 최신 지정이 유효 실사가 되게 한다
            // (재고 실사 저장 로직과 동일한 처리).
            const sameDayStale = (_getLaserWorks()).filter(function (w) {
                return w && w.isResidualStocktake && !w.isResidualAuditOnly
                    && (w.carModel || '') === carModel && (w.partName || '') === partName
                    && (!color || (w.color || '') === color)
                    && String(w.date || '').slice(0, 10) === String(date).slice(0, 10);
            });
            for (let i = 0; i < sameDayStale.length; i++) {
                await Storage.update(STORE_LASER, sameDayStale[i].id, { isResidualAuditOnly: true });
            }

            await Storage.add(STORE_LASER, {
                date: date,
                carModel: carModel, partName: partName, color: color,
                note: note,
                packUnit: packUnit,
                isManual: true,
                quantity: 0,
                isResidualManualIn: true,
                isResidualStocktake: true,
                isResidualLotAssign: true,
                stocktakeCountedQty: countedTotal,
                stocktakeBookQty: countedTotal,
                stocktakeLots: merged.map(function (l) {
                    return { paintLot: l.paintLot, injLot: l.injLot, qty: l.qty };
                }),
                stocktakeUnassignedCounted: remainUnassigned,
                author: _currentUserName()
            });
        } catch (err) {
            console.error('[LaserWip] saveAssignResidualLotModal failed:', err);
            UIUtils.toast('LOT 지정 저장에 실패했습니다.', 'error');
            return;
        }

        UIUtils.closeAllModals();
        if (remainUnassigned > 0) {
            UIUtils.toast(`LOT ${paintLot}/${injLot} 지정 완료. 미지정 잔량 ${UIUtils.formatNumber(remainUnassigned)} EA가 남아 있습니다.`, 'warning');
        } else {
            UIUtils.toast(`LOT 미지정 ${UIUtils.formatNumber(targetQty)} EA → ${paintLot}/${injLot} 지정 완료`, 'success');
        }
        refresh();
        setTimeout(function() { showResidualDetail(_productKey(carModel, partName, color)); }, 80);
    }

    // LOT 지정 없이 LOT 미지정 잔량 자체를 삭제(수기 출고 처리)한다.
    function confirmDeleteUnassignedResidual(keyEnc, qty) {
        if (!_canEditWip()) { UIUtils.toast('관리자·레이져운영자만 삭제할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        const amount = Math.max(0, Number(qty) || 0);
        if (amount <= 0) return;
        UIUtils.confirm(
            `LOT 미지정 잔량 ${UIUtils.formatNumber(amount)} EA를 삭제하시겠습니까? 입출고 이력에 삭제 기록이 남으며 되돌릴 수 없습니다.`,
            async () => {
                await _deleteUnassignedResidual(carModel, partName, color, amount);
            }
        );
    }

    async function _deleteUnassignedResidual(carModel, partName, color, amount) {
        const detail = _calcResidualLotDetail(carModel, partName, color);
        const liveUnassigned = Math.max(0, Number(detail.manualAdj) || 0);
        const targetQty = liveUnassigned > 0 ? Math.min(amount, liveUnassigned) : amount;
        if (targetQty <= 0) {
            UIUtils.toast('삭제할 LOT 미지정 잔량이 없습니다.', 'info');
            return;
        }
        const prod = _getResidualProducts().find(function(p) {
            return p.carModel === carModel && p.partName === partName && (!color || p.color === color);
        });
        const packUnit = prod ? _num(prod.packUnit || prod.packingUnit || prod.packageUnit || prod.packQty || prod.packingQty) : 0;
        try {
            await Storage.add(STORE_LASER, {
                date: new Date().toISOString().slice(0, 10),
                carModel, partName, color,
                note: 'LOT 미지정 잔량 삭제',
                packUnit, isManual: true,
                quantity: targetQty,
                isResidualManualOut: true,
                author: _currentUserName()
            });
        } catch (err) {
            console.error('[LaserWip] _deleteUnassignedResidual failed:', err);
            UIUtils.toast('삭제에 실패했습니다.', 'error');
            return;
        }
        UIUtils.toast(`LOT 미지정 잔량 ${UIUtils.formatNumber(targetQty)} EA를 삭제했습니다.`, 'success');
        refresh();
        setTimeout(function() { showResidualDetail(_productKey(carModel, partName, color)); }, 80);
    }

    function openAdjustAfterLaserLotModal(keyEnc, paintLotEnc, lotNoEnc, currentQty) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        const paintLot = _decodeArg(paintLotEnc);
        const lotNo = _decodeArg(lotNoEnc);
        const curQty = Math.max(0, Number(currentQty) || 0);
        const today = new Date().toISOString().slice(0, 10);

        UIUtils.showModal('레이져 후 재공품 LOT 보정', `
            <div style="background:rgba(139,92,246,0.06);border:1px solid rgba(139,92,246,0.15);border-radius:8px;padding:12px 14px;margin-bottom:14px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                    <strong>${_esc(carModel)}</strong> / ${_esc(partName)}${color ? ' / ' + _esc(color) : ''}
                </div>
                <div style="font-size:0.82rem;margin-top:6px;">
                    도장 LOT <strong style="font-family:monospace;color:var(--accent-green);">${_esc(paintLot || '-')}</strong>
                    · 사출 LOT <strong style="font-family:monospace;">${_esc(lotNo)}</strong>
                </div>
                <div style="font-size:0.82rem;color:var(--text-secondary);margin-top:4px;">
                    현재 수량 <strong style="color:var(--accent-purple,#7c3aed);">${UIUtils.formatNumber(curQty)} EA</strong>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수정 기준일</label>
                    <input type="date" class="form-input" id="lwAdjWipLotDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">수정 후 수량 (EA)</label>
                    <input type="number" class="form-input" id="lwAdjWipLotQty" value="${curQty}" min="0" placeholder="0">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">비고</label>
                <input type="text" class="form-input" id="lwAdjWipLotNote" placeholder="LOT 보정">
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveAdjustAfterLaserLotModal('${_jsArg(keyEnc || '')}','${_jsArg(paintLotEnc || '')}','${_jsArg(lotNoEnc || '')}',${curQty})">저장</button>
        `, 'md');
    }

    async function saveAdjustAfterLaserLotModal(keyEnc, paintLotEnc, lotNoEnc, currentQty) {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 수량을 수정할 수 있습니다.', 'warning'); return; }
        const { carModel, partName, color } = _parseProductKey(keyEnc);
        const paintLot = _decodeArg(paintLotEnc);
        const lotNo = _decodeArg(lotNoEnc);
        const curQty = Math.max(0, Number(currentQty) || 0);
        const targetQty = Math.max(0, parseInt((document.getElementById('lwAdjWipLotQty') || {}).value || '0', 10) || 0);
        const date = (document.getElementById('lwAdjWipLotDate') || {}).value || new Date().toISOString().slice(0, 10);
        const note = ((document.getElementById('lwAdjWipLotNote') || {}).value || '').trim() || `LOT ${paintLot || '-'}/${lotNo} 보정`;
        const diff = targetQty - curQty;

        if (diff === 0) {
            UIUtils.closeModal();
            UIUtils.toast('변경된 수량이 없습니다.', 'info');
            return;
        }

        if (!_validateProductIdentity(carModel, partName, color)) {
            UIUtils.toast('품목 정보가 올바르지 않습니다. 목록에서 다시 시도해 주세요.', 'error');
            return;
        }

        const paintLots = paintLot ? [{ paintDate: paintLot, lotNo: lotNo, qty: Math.abs(diff) }] : [];
        const base = {
            date, carModel, partName, color, lotNo: lotNo, paintLot: paintLot || '',
            paintLots: paintLots, machine: '', note, isManual: true, isWipLotAdjust: true,
            author: _currentUserName()
        };

        if (diff > 0) {
            await Storage.add(STORE_LASER, Object.assign({}, base, { quantity: diff }));
        } else {
            await Storage.add(STORE_LASER, Object.assign({}, base, { quantity: Math.abs(diff), isManualOut: true }));
        }

        UIUtils.closeModal();
        UIUtils.toast(`LOT ${lotNo} 수량이 ${UIUtils.formatNumber(curQty)} → ${UIUtils.formatNumber(targetQty)} EA로 수정되었습니다.`, 'success');
        refresh();
        setTimeout(function() { showWipDetail(_productKey(carModel, partName, color)); }, 80);
    }

    // ── 레이져 후 재공품 LOT별 잔량 계산 ────────────────────────────────
    // 제품 재공·이력표와 동일 이벤트(_buildAfterWipHistItems)를 시간순 재생한다.
    // 출고는 지정 LOT 우선 후 FIFO — 키 불일치로 음수 LOT가 숨고 보관 LOT만 부풀는 것을 막는다.
    function _calcWipLotDetail(carModel, partName, color, opts) {
        opts = opts || {};
        const ignoreHistoryReset = !!opts.ignoreHistoryReset;
        const histReset = ignoreHistoryReset ? null : _getAfterWipHistoryReset(carModel, partName, color);
        const resetAt = histReset && histReset.historyOnly ? (histReset.historyResetAt || '') : '';
        const useSnapshot = !!resetAt;

        const histItems = _buildAfterWipHistItems(carModel, partName, color);
        const wipMap = {};
        let unmatched = 0;
        let unmatchedWriteOff = 0;

        // ★ 버그 원인: 기존엔 사출LOT 번호만으로 잔량을 묶었다(wipMap[사출LOT]). 같은 사출LOT이
        // 서로 다른 도장 생산 배치(도장LOT)에 걸쳐 여러 번 입고되면 — 예: 260526이 07-27에
        // 도장LOT 260723으로 일부, 08-07에 도장LOT 260807로 나머지가 입고 — "처음 붙은 도장LOT
        // 라벨이 계속 유지"됐다(`!wipMap[key].paintLot && paintLot`은 라벨이 비어 있을 때만
        // 갱신). 그래서 07-27 출고로 260723 몫이 실제로는 0으로 다 빠졌는데도, 08-07에 새로
        // 들어온 5,220개가 옛 라벨(260723) 밑에 계속 표시됐다 — 정작 화면엔 260807이 진짜
        // 공급원인데도.
        // 고친 방식: 잔량을 "사출LOT + 도장LOT" 조합으로 따로 묶는다. 각 도장 배치의 몫을
        // 독립적으로 추적하므로, 옛 배치가 소진되면 그 조합은 자연히 잔량 0으로 빠지고
        // (표시 시 balance>0만 보여주므로 목록에서 사라짐), 새 배치는 자기 라벨 그대로 남는다.
        function _bucketKey(lotNo, paintLot) {
            return String(lotNo || '').trim() + '||' + String(paintLot || '').trim();
        }

        function _ensureLot(lotNo, paintLot) {
            const injKey = String(lotNo || '').trim() || '-';
            const key = _bucketKey(injKey, paintLot);
            if (!wipMap[key]) wipMap[key] = { lotNo: injKey, paintLot: paintLot || '', balance: 0 };
            return wipMap[key];
        }

        // 이 사출LOT을 쓰는 모든 도장LOT 버킷 — 입고 순서(=이벤트 처리 순서, 즉 object 삽입
        // 순서)를 그대로 FIFO로 쓴다. 배열 순서를 보존해야 "오래된 배치부터 먼저 빠진다"가
        // 성립하므로 알파벳 정렬하지 않는다.
        function _bucketsForInj(lotNo) {
            const injKey = String(lotNo || '').trim() || '-';
            return Object.keys(wipMap).filter(function(k) { return wipMap[k].lotNo === injKey; });
        }

        // 이 도장LOT에 속한 버킷들(사출LOT은 무엇이든) — 여러 사출LOT을 한 출고 건에 묶어서
        // "260526,260528" 처럼 콤마 문자열로만 기록된 옛/단순 이력(사출LOT별로 안 쪼개진 경우)
        // 대응용. 이때도 "어느 도장LOT에서 나갔는지"는 알고 있으므로, 최소한 그 도장LOT의
        // 버킷들 안에서만 빠지게 한다 — 이게 없으면 알파벳 순으로 무관한 도장LOT까지 갉아먹는다.
        function _bucketsForPaint(paintLot) {
            const pl = String(paintLot || '').trim();
            if (!pl) return [];
            return Object.keys(wipMap).filter(function(k) { return wipMap[k].paintLot === pl; });
        }

        function _drainLots(preferredLotNo, qty, paintLot, trackUnmatched) {
            let remain = Math.max(0, Number(qty) || 0);
            if (remain <= 0) return 0;
            const pref = String(preferredLotNo || '').trim();
            if (pref && pref !== '-') {
                // ① 이 출고가 어느 도장LOT에서 나갔는지 알면(paintLot 지정) 그 조합만 정확히 뺀다
                const exactKey = paintLot ? _bucketKey(pref, paintLot) : '';
                if (exactKey && wipMap[exactKey]) {
                    const avail = Math.max(0, wipMap[exactKey].balance);
                    const take = Math.min(avail, remain);
                    wipMap[exactKey].balance = Math.max(0, wipMap[exactKey].balance - take);
                    remain -= take;
                }
                // ② 정확히 못 뺐거나(다른 도장LOT 표기·미표기) 남았으면, 이 사출LOT의 나머지
                //    도장LOT 버킷에서 오래된 것부터 FIFO로 뺀다 — 특정 배치를 지목 못 하는
                //    출고라도 최소한 다른 사출LOT을 잘못 갉아먹지는 않는다.
                if (remain > 0) {
                    _bucketsForInj(pref).forEach(function(k) {
                        if (remain <= 0 || k === exactKey) return;
                        const avail = Math.max(0, wipMap[k].balance);
                        if (avail <= 0) return;
                        const take = Math.min(avail, remain);
                        wipMap[k].balance = Math.max(0, wipMap[k].balance - take);
                        remain -= take;
                    });
                }
            }
            // ②.5 사출LOT을 특정 못하는 콤마-결합 출고(예: "260526,260528" 하나로만 기록된
            //     레거시 이력)라도, "이 출고가 어느 도장LOT에서 나갔는지"는 안다. 그 도장LOT의
            //     버킷들 안에서만 빼서, 최소한 다른 도장 배치(예: 나중에 들어온 260807)를
            //     잘못 갉아먹는 사고는 막는다 — 이 버그의 실제 재현 케이스가 이 경로였다.
            if (remain > 0 && paintLot) {
                _bucketsForPaint(paintLot).forEach(function(k) {
                    if (remain <= 0) return;
                    const avail = Math.max(0, wipMap[k].balance);
                    if (avail <= 0) return;
                    const take = Math.min(avail, remain);
                    wipMap[k].balance = Math.max(0, wipMap[k].balance - take);
                    remain -= take;
                });
            }
            if (remain > 0) {
                Object.keys(wipMap).sort(function(a, b) { return String(a).localeCompare(String(b)); }).forEach(function(k) {
                    if (remain <= 0 || k === pref) return;
                    const avail = Math.max(0, wipMap[k].balance);
                    if (avail <= 0) return;
                    const take = Math.min(avail, remain);
                    wipMap[k].balance = Math.max(0, wipMap[k].balance - take);
                    remain -= take;
                });
            }
            // 후공정이 보유 재고보다 많이 빼간 잔여는 미차감(부채)으로 남긴다
            if (trackUnmatched !== false && remain > 0) unmatched += remain;
            return remain;
        }

        function _lotAllocationsOf(h) {
            if (h && Array.isArray(h.lotAllocations) && h.lotAllocations.length) {
                return h.lotAllocations;
            }
            const inj = String((h && (h.injLot || h.lot)) || '').trim() || '-';
            const paint = String((h && h.paintLot) || '').trim();
            const paintNorm = paint && paint !== '-' ? _normalizePaintLot(paint) : '';
            // 이력 표시용으로 여러 LOT가 콤마 결합된 경우 → 수량 전체를 FIFO
            if (inj.indexOf(',') >= 0) {
                return [{ injLot: '', paintLot: paintNorm === '-' ? '' : paintNorm, qty: Number(h.qty) || 0, fifo: true }];
            }
            return [{
                injLot: inj,
                paintLot: paintNorm === '-' ? '' : paintNorm,
                qty: Number(h && h.qty) || 0
            }];
        }

        if (useSnapshot) {
            (Array.isArray(histReset.openingLots) ? histReset.openingLots : []).forEach(function(l) {
                const qty = Math.max(0, Number(l && l.qty) || 0);
                if (qty <= 0) return;
                const lotNo = String((l && (l.lotNo || l.injLot)) || '').trim() || '-';
                const paintLot = _normalizePaintLot((l && l.paintLot) || '');
                _ensureLot(lotNo, paintLot === '-' ? '' : paintLot).balance = qty;
            });
            const openingStock = Number(histReset.openingStock != null ? histReset.openingStock : 0) || 0;
            const seeded = Object.values(wipMap).reduce(function(s, l) { return s + Math.max(0, Number(l.balance) || 0); }, 0);
            if (openingStock > seeded) {
                _ensureLot('__UNASSIGNED__', '').balance += (openingStock - seeded);
            }
        }

        const events = histItems.slice();
        _unmatchedActionsForProduct(_afterWipUnmatchedActions, carModel, partName, color).forEach(function(act) {
            events.push({
                date: act.date || '',
                createdAt: act.createdAt || act.id || '',
                sourceId: act.id || '',
                isUnmatchedAction: true,
                unmatchedAction: act.unmatchedAction,
                unmatchedDeclared: Math.max(0, Number(act.quantity) || 0),
                qty: 0,
                isOut: false
            });
        });
        events.sort(_compareEventOccurrence);

        events.forEach(function(h) {
            if (useSnapshot && _isBeforeHistoryReset(h.date, resetAt, h.createdAt)) return;
            if (h.isUnmatchedAction) {
                const declared = Math.max(0, Number(h.unmatchedDeclared) || 0);
                const amount = declared > 0 ? Math.min(declared, unmatched) : unmatched;
                if (amount <= 0) { unmatched = 0; return; }
                if (h.unmatchedAction === 'absorb') {
                    const before = Object.values(wipMap).reduce(function(s, l) {
                        return s + Math.max(0, Number(l.balance) || 0);
                    }, 0);
                    _drainLots('', amount, '', false);
                    const after = Object.values(wipMap).reduce(function(s, l) {
                        return s + Math.max(0, Number(l.balance) || 0);
                    }, 0);
                    unmatched = Math.max(0, unmatched - Math.max(0, before - after));
                } else if (h.unmatchedAction === 'clear') {
                    unmatched = Math.max(0, unmatched - amount);
                    unmatchedWriteOff += amount;
                }
                return;
            }
            const allocs = _lotAllocationsOf(h);
            allocs.forEach(function(a) {
                const qty = Math.max(0, Number(a.qty) || 0);
                if (qty <= 0) return;
                const paintLot = a.paintLot || '';
                const injLot = String(a.injLot || '').trim();
                if (h.isOut) {
                    if (a.fifo || !injLot || injLot === '-') _drainLots('', qty, paintLot);
                    else _drainLots(injLot, qty, paintLot);
                } else {
                    _ensureLot(injLot && injLot !== '-' ? injLot : '__UNASSIGNED__', paintLot).balance += qty;
                }
            });
        });

        Object.keys(wipMap).forEach(function(k) {
            wipMap[k].balance = Math.max(0, Number(wipMap[k].balance) || 0);
        });

        const rows = Object.values(wipMap)
            .map(function(l) { return { lotNo: l.lotNo, paintLot: l.paintLot || '', balance: Math.round(l.balance) }; })
            .filter(function(l) { return (Number(l.balance) || 0) > 0; })
            .sort(function(a, b) { return String(a.lotNo || '').localeCompare(String(b.lotNo || '')); });
        rows.unmatched = Math.round(unmatched * 1000) / 1000;
        rows.unmatchedWriteOff = Math.round(unmatchedWriteOff * 1000) / 1000;
        return rows;
    }

    // 표시 재공 = 실물 LOT 잔량 합만 쓴다. 미차감(unmatched/writeOff)은 여기서 다시 빼지 않고
    // 별도 배지·경고로만 추적한다(사출/도료/제품창고·레이져 대기와 동일 규칙 — inventory-calc.js 참고).
    function _wipQtyFromLotRows(lotRows) {
        return (lotRows || []).reduce(function(s, l) {
            return s + Math.max(0, Number(l && l.balance) || 0);
        }, 0);
    }

    // 레이져 후 재공에서 도장-B로 이동한 수량은 도장 "완료수량"이 아니라
    // 실제 투입수량이다. 완료수량은 공정 손실/불량을 제외한 결과값이므로 재공 출고량으로
    // 사용하면 투입 LOT 합계와 달라진다(예: 7,800 투입 / 7,752 완료 → 48 EA 불일치).
    // 현장입고 리워크 LOT은 레이져 재공을 거치지 않으므로 재공 차감에서 제외한다.
    function _isSiteReworkPaintLot(lot) {
        if (!lot) return false;
        if (lot.lotSource === 'site_rework') return true;
        return String(lot.optionKey || '').indexOf('rework:') === 0;
    }

    function _paintingWipConsumptionQty(work) {
        if (!work) return 0;
        const lots = Array.isArray(work.lots) ? work.lots : [];
        const reworkQty = lots.reduce(function(sum, lot) {
            if (!_isSiteReworkPaintLot(lot)) return sum;
            return sum + Math.max(0, Number(lot && lot.qty) || 0);
        }, 0);
        const wipLotQty = lots.reduce(function(sum, lot) {
            if (_isSiteReworkPaintLot(lot)) return sum;
            return sum + Math.max(0, Number(lot && lot.qty) || 0);
        }, 0);
        if (lots.length && (wipLotQty > 0 || reworkQty > 0)) return wipLotQty;
        const inputQty = Math.max(0, Number(work.inputQty) || 0);
        if (inputQty > 0) return Math.max(0, inputQty - reworkQty);
        if (wipLotQty > 0) return wipLotQty;
        return Math.max(0, Number(work.productionQty) || 0);
    }

    function _normalizeWipLotAllocations(allocations, totalQty) {
        const total = Math.max(0, Number(totalQty) || 0);
        const rows = (allocations || []).filter(function(row) {
            return Math.max(0, Number(row && row.qty) || 0) > 0;
        }).map(function(row) {
            return Object.assign({}, row, { qty: Math.max(0, Number(row.qty) || 0) });
        });
        const sourceTotal = rows.reduce(function(sum, row) { return sum + row.qty; }, 0);
        if (total <= 0 || sourceTotal <= 0) return [];
        if (Math.abs(sourceTotal - total) < 0.001) return rows;
        if (sourceTotal < total) {
            rows.push({ injLot: '', paintLot: '', qty: total - sourceTotal, fifo: true });
            return rows;
        }

        // 레거시 데이터에서 LOT 합계가 투입수량보다 큰 경우에도 총 차감량은
        // 반드시 투입수량과 같도록 비례 축소한다.
        let allocated = 0;
        return rows.map(function(row, index) {
            const qty = index === rows.length - 1
                ? Math.max(0, total - allocated)
                : Math.max(0, Math.floor((row.qty / sourceTotal) * total));
            allocated += qty;
            return Object.assign({}, row, { qty: qty });
        }).filter(function(row) { return row.qty > 0; });
    }

    function _wipHistLotsFromLaser(w) {
        let paintLot = '-';
        let injLot = '-';
        if (Array.isArray(w.paintLots) && w.paintLots.length > 0) {
            paintLot = [...new Set(w.paintLots.map(function(pl) {
                return pl && pl.paintDate ? _normalizePaintLot(pl.paintDate) : '';
            }).filter(function(v) { return v && v !== '-'; }))].join(', ') || '-';
            injLot = [...new Set(w.paintLots.map(function(pl) {
                return String((pl && pl.lotNo) || '').trim();
            }).filter(Boolean))].join(', ') || '-';
        } else if (w.isWipLotAdjust || w.isManual) {
            paintLot = _normalizePaintLot(w.paintDate || w.paintLot || '') || '-';
            injLot = String(w.lotNo || '').trim() || '-';
        } else {
            paintLot = _normalizePaintLot(w.paintDate || '') || '-';
            injLot = String(w.paintLot || w.lotNo || '').trim() || '-';
        }
        return { paintLot: paintLot || '-', injLot: injLot || '-' };
    }

    // 상세 이력·현재 재공이 동일한 누적 로직을 쓰도록 입출고 이력 행을 구성한다.
    function _buildAfterWipHistItems(carModel, partName, color) {
        const laserInsps = Storage.getAll(DB.STORES.LASER_INSPECTIONS) || [];
        const inspGoodMap = {};
        laserInsps.forEach(function(i) {
            if (i.workLogId) {
                const g = Math.max(0, (Number(i.inspQty) || 0) - (Number(i.failQty) || 0));
                inspGoodMap[i.workLogId] = (inspGoodMap[i.workLogId] || 0) + g;
            }
        });
        const drainMap = _buildAfterLaserDrainMap();
        const drainLine = drainMap[`${carModel}||${partName}`];
        const laserWorks = (_getLaserWorks()).filter(function(w) {
            if (_isResidualOnlyRecord(w)) return false;
            return (w.carModel || '') === carModel && (w.partName || '') === partName
                && _wipColorMatches(carModel, partName, w.color, color) && !w.isManualOut;
        });
        const paintWorks = (_getPaintWorks()).filter(function(w) {
            if ((w.carModel || '') !== carModel || (w.partName || '') !== partName) return false;
            if (!_wipColorMatches(carModel, partName, w.color, color)) return false;
            return !drainLine || (w.line || '').trim() === drainLine;
        });

        const histItems = [];
        laserWorks.forEach(function(w) {
            const goodQty = (w.id && (w.id in inspGoodMap)) ? inspGoodMap[w.id] : (Number(w.quantity) || 0);
            const lots = _wipHistLotsFromLaser(w);
            const isAdj = !!w.isWipLotAdjust;
            const isManualIn = !!w.isManual && !isAdj;
            const workQty = Number(w.quantity) || 0;
            const effGood = goodQty > 0 ? goodQty : workQty;
            let lotAllocations = [];
            if (Array.isArray(w.paintLots) && w.paintLots.length > 0) {
                const injLots = [];
                w.paintLots.forEach(function(pl) {
                    if (!pl) return;
                    let lotNo = String(pl.lotNo || '').trim();
                    if (!lotNo && pl.paintDate) lotNo = _normalizePaintLot(pl.paintDate);
                    if (lotNo && lotNo !== '-') injLots.push({ lotNo: lotNo, qty: Number(pl.qty) || 0, paintDate: pl.paintDate });
                });
                const totalLotQty = injLots.reduce(function(s, l) { return s + l.qty; }, 0);
                const paintLot0 = injLots[0] && injLots[0].paintDate
                    ? _normalizePaintLot(injLots[0].paintDate)
                    : (lots.paintLot !== '-' ? lots.paintLot : '');
                if (injLots.length) {
                    injLots.forEach(function(lj) {
                        const wipQty = totalLotQty > 0 ? (effGood * lj.qty / totalLotQty) : (effGood / injLots.length);
                        if (wipQty <= 0) return;
                        lotAllocations.push({
                            injLot: lj.lotNo,
                            paintLot: paintLot0 === '-' ? '' : paintLot0,
                            qty: wipQty
                        });
                    });
                }
            }
            if (!lotAllocations.length && effGood > 0) {
                lotAllocations = [{
                    injLot: lots.injLot !== '-' ? lots.injLot : '',
                    paintLot: lots.paintLot !== '-' ? lots.paintLot : '',
                    qty: effGood,
                    fifo: lots.injLot === '-' || !lots.injLot
                }];
            }
            const allocQty = lotAllocations.reduce(function(s, a) { return s + (Number(a.qty) || 0); }, 0);
            histItems.push({
                date: w.date || '-',
                isOut: false,
                routeLabel: isAdj ? 'LOT 보정' : (isManualIn ? '수동 입고' : '레이져 입고'),
                routeColor: isAdj ? '#2563eb' : (isManualIn ? '#0891b2' : '#7c3aed'),
                routeDetail: w.machine || (isAdj || isManualIn ? (w.note || '수동 조정') : '레이저 작업'),
                lot: lots.injLot,
                paintLot: lots.paintLot,
                injLot: lots.injLot,
                qty: allocQty > 0 ? allocQty : effGood,
                lotAllocations: lotAllocations,
                note: w.note || w.machine || '-',
                author: w.author || w.operator || '-',
                sourceId: w.id || '',
                createdAt: w.createdAt || '',
                _seq: w.createdAt || w.id || '',
                editKind: isAdj || isManualIn ? 'after_manual' : 'laser_work'
            });
        });
        (_getLaserWorks()).filter(function(w) {
            if (_isResidualOnlyRecord(w)) return false;
            return (w.carModel || '') === carModel && (w.partName || '') === partName
                && _wipColorMatches(carModel, partName, w.color, color) && !!w.isManualOut;
        }).forEach(function(w) {
            const lots = _wipHistLotsFromLaser(w);
            const isAdj = !!w.isWipLotAdjust;
            const qty = Number(w.quantity) || 0;
            histItems.push({
                date: w.date || '-',
                isOut: true,
                routeLabel: isAdj ? 'LOT 보정' : '수동 출고',
                routeColor: isAdj ? '#2563eb' : '#dc2626',
                routeDetail: w.note || '수동 차감',
                lot: lots.injLot,
                paintLot: lots.paintLot,
                injLot: lots.injLot,
                qty: qty,
                lotAllocations: [{
                    injLot: lots.injLot !== '-' ? lots.injLot : '',
                    paintLot: lots.paintLot !== '-' ? lots.paintLot : '',
                    qty: qty
                }],
                note: w.note || '',
                author: w.author || '-',
                sourceId: w.id || '',
                createdAt: w.createdAt || '',
                _seq: w.createdAt || w.id || '',
                editKind: 'after_manual'
            });
        });

        // 사출 LOT → 도장 LOT 매핑 (도장 작업 lots에 paintDate가 없는 레거시 출고 보강용)
        const paintByInj = {};
        function rememberPaintLot(injLot, paintLot) {
            const inj = String(injLot || '').trim();
            const paint = _normalizePaintLot(paintLot || '');
            if (!inj || inj === '-' || !paint || paint === '-') return;
            if (!paintByInj[inj]) paintByInj[inj] = paint;
        }
        histItems.forEach(function(h) {
            (h.lotAllocations || []).forEach(function(a) {
                rememberPaintLot(a.injLot, a.paintLot);
            });
            if (h.injLot && String(h.injLot).indexOf(',') < 0) {
                rememberPaintLot(h.injLot, h.paintLot);
            }
        });
        const histResetForMap = _getAfterWipHistoryReset(carModel, partName, color);
        (histResetForMap && Array.isArray(histResetForMap.openingLots) ? histResetForMap.openingLots : []).forEach(function(l) {
            rememberPaintLot(l && (l.lotNo || l.injLot), l && (l.paintLot || l.paintDate));
        });

        paintWorks.forEach(function(w) {
            const qty = _paintingWipConsumptionQty(w);
            if (qty <= 0) return;
            let lotAllocations = [];
            if (Array.isArray(w.lots) && w.lots.length) {
                w.lots.forEach(function(l) {
                    if (_isSiteReworkPaintLot(l)) return;
                    const lqty = Number(l && l.qty) || 0;
                    if (lqty <= 0) return;
                    const inj = String((l && l.lotNo) || '').trim() || '';
                    const rawPaint = (l && (l.paintDate || l.paintLot)) || '';
                    let pl = rawPaint ? _normalizePaintLot(rawPaint) : '';
                    if ((!pl || pl === '-') && inj && paintByInj[inj]) pl = paintByInj[inj];
                    lotAllocations.push({
                        injLot: inj,
                        paintLot: pl === '-' ? '' : pl,
                        qty: lqty
                    });
                });
            } else {
                const inj = String(w.lotNo || '').trim() || '';
                lotAllocations = [{
                    injLot: inj,
                    paintLot: (inj && paintByInj[inj]) || '',
                    qty: qty,
                    fifo: !inj
                }];
            }
            lotAllocations = _normalizeWipLotAllocations(lotAllocations, qty).map(function(a) {
                if (a.paintLot) return a;
                const mapped = a.injLot && paintByInj[a.injLot] ? paintByInj[a.injLot] : '';
                return mapped ? Object.assign({}, a, { paintLot: mapped }) : a;
            });
            const paintLot = [...new Set(lotAllocations.map(function(a) {
                return String(a.paintLot || '').trim();
            }).filter(Boolean))].join(', ') || '-';
            const injLot = [...new Set(lotAllocations.map(function(a) {
                return String(a.injLot || '').trim();
            }).filter(Boolean))].join(', ') || (w.lotNo || '-');
            histItems.push({
                date: w.date || '-',
                isOut: true,
                routeLabel: '도장-B 출고',
                routeColor: '#2563eb',
                routeDetail: w.line || '도장-B 투입',
                lot: injLot || '-',
                paintLot: paintLot,
                injLot: injLot || '-',
                qty: qty,
                lotAllocations: lotAllocations,
                note: w.note || '',
                author: w.author || w.operator || w.worker || '-',
                sourceId: w.id || '',
                editKind: 'paint_work',
                createdAt: w.createdAt || '',
                _seq: w.createdAt || w.id || ''
            });
        });

        // 미차감 반영/리셋: 재고 잔량 계산에는 이미 반영되지만(_calcWipLotDetail),
        // 이력에 안 남으면 "언제 왜 재공이 줄었는지" 추적이 안 된다. qty=0으로 넣어
        // 델타 재생값이 흐트러지지 않게 하고, "보정" 행으로 별도 표시한다.
        _unmatchedActionsForProduct(_afterWipUnmatchedActions, carModel, partName, color).forEach(function(act) {
            const isAbsorb = act.unmatchedAction === 'absorb';
            const label = isAbsorb ? '미차감 반영' : '미차감 리셋';
            histItems.push({
                date: act.date || String(act.createdAt || '').replace('T', ' ').slice(0, 16),
                isOut: false,
                qty: 0,
                routeLabel: label,
                routeColor: isAbsorb ? '#b45309' : '#0369a1',
                routeDetail: act.reason ? (label + ': ' + act.reason) : label,
                lot: '-', paintLot: '-', injLot: '-',
                note: act.note || (act.reason ? (label + ': ' + act.reason) : label),
                author: act.author || '-',
                sourceId: act.id || '',
                sourceType: isAbsorb ? 'unmatched_absorb' : 'unmatched_clear',
                editKind: 'wip_unmatched',
                unmatchedScope: 'after',
                isAdjustOnly: true,
                unmatchedHandled: Math.max(0, Number(act.quantity) || 0),
                createdAt: act.createdAt || '',
                _seq: act.createdAt || act.date || ''
            });
        });
        return histItems;
    }

    function _prepareAfterWipDisplayHist(histItems, histReset) {
        let displayHist = histItems.slice();
        if (!histReset || !histReset.historyResetAt) return displayHist;
        displayHist = histItems.map(function(h) {
            if (_isBeforeHistoryReset(h.date, histReset.historyResetAt, h.createdAt)) {
                return Object.assign({}, h, { beforeReset: true });
            }
            return h;
        });
        const openingLots = Array.isArray(histReset.openingLots) ? histReset.openingLots : [];
        // LOT표와 동일 원천: openingLots 합계를 리셋 시점 잔량으로 쓴다.
        const openingStock = openingLots.length
            ? _sumOpeningLotsQty(openingLots)
            : (Number(histReset.openingStock != null ? histReset.openingStock : 0) || 0);
        const paintLots = [...new Set(openingLots.map(function(l) { return String((l && (l.paintLot || l.paintDate)) || '').trim(); }).filter(function(v) { return v && v !== '-'; }))];
        const injLots = [...new Set(openingLots.map(function(l) { return String((l && (l.lotNo || l.injLot)) || '').trim(); }).filter(function(v) { return v && v !== '-'; }))];
        const lotNote = openingLots.length
            ? openingLots.map(function(l) {
                const paint = String((l && (l.paintLot || l.paintDate)) || '-').trim() || '-';
                const inj = String((l && (l.lotNo || l.injLot)) || '-').trim() || '-';
                const qty = Math.max(0, Number(l && l.qty) || 0);
                return paint + '/' + inj + '=' + qty;
            }).join(', ')
            : '이력 리셋 시점 잔량';
        displayHist.push({
            date: histReset.historyResetAt,
            isOut: false,
            routeLabel: '이력 리셋',
            routeColor: '#2563eb',
            routeDetail: histReset.note || '리셋 시점 잔량',
            lot: injLots.join(', ') || '-',
            paintLot: paintLots.join(', ') || '-',
            injLot: injLots.join(', ') || '-',
            qty: openingStock,
            absoluteAfter: openingStock,
            isHistoryReset: true,
            note: lotNote,
            author: histReset.author || '-'
        });
        return displayHist;
    }

    function _findCalcWipRow(carModel, partName, color) {
        const colorKey = _resolveWipColorKey(carModel, partName, color);
        return (_calcWip()).find(function(x) {
            return x.carModel === carModel && x.partName === partName
                && _resolveWipColorKey(x.carModel, x.partName, x.color) === colorKey;
        }) || null;
    }

    function _historyPaintLotFilterHtml(scope, lotGroups) {
        const groups = Object.values(lotGroups || {}).filter(function(group) {
            return group && group.paintLot && group.paintLot !== '-' && group.paintLot !== 'LOT 미지정';
        });
        if (!groups.length) return '';
        const sectionId = scope === 'residual' ? 'lwResidualInvHistorySection' : 'lwAfterInvHistorySection';
        const buttons = groups.map(function(group) {
            const lot = String(group.paintLot || '');
            const qty = Number(group.total != null ? group.total : group.totalQty) || 0;
            return `<button type="button" class="btn btn-sm btn-outline lw-history-lot-filter"
                        data-history-section="${sectionId}" data-filter-lot="${encodeURIComponent(lot)}"
                        onclick="LaserWipModule.filterHistoryByPaintLot('${sectionId}','${encodeURIComponent(lot)}')"
                        style="font-size:0.74rem;padding:3px 9px;white-space:nowrap;">
                        ${StockDetailUI.renderLotChips(lot, 'paint')}
                        <strong style="margin-left:3px;">${UIUtils.formatNumber(qty)} EA</strong>
                    </button>`;
        }).join('');
        return `
            <div style="margin:16px 0 6px;padding:9px 11px;border-radius:8px;background:var(--bg-secondary);
                        border:1px solid var(--border-color);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong style="font-size:0.78rem;margin-right:2px;">도장 LOT 이력 보기</strong>
                <button type="button" class="btn btn-sm btn-primary lw-history-lot-filter"
                    data-history-section="${sectionId}" data-filter-lot=""
                    onclick="LaserWipModule.filterHistoryByPaintLot('${sectionId}','')"
                    style="font-size:0.74rem;padding:3px 9px;white-space:nowrap;">전체 이력</button>
                ${buttons}
                <span id="${sectionId}FilterLabel" style="font-size:0.72rem;color:var(--text-muted);margin-left:auto;">전체 LOT 표시 중</span>
            </div>`;
    }

    function filterHistoryByPaintLot(sectionId, encodedPaintLot) {
        const section = document.getElementById(sectionId);
        if (!section) return;
        const selected = encodedPaintLot ? decodeURIComponent(encodedPaintLot) : '';
        const rows = section.querySelectorAll('tbody tr[data-paint-lots]');
        let visible = 0;
        rows.forEach(function(row) {
            let raw = '';
            try { raw = decodeURIComponent(row.getAttribute('data-paint-lots') || ''); } catch (e) { raw = ''; }
            const lots = raw.split(/[,\s]+/).map(function(v) { return v.trim(); }).filter(Boolean);
            const show = !selected || lots.indexOf(selected) >= 0;
            row.style.display = show ? '' : 'none';
            if (show) visible += 1;
        });

        document.querySelectorAll(`.lw-history-lot-filter[data-history-section="${sectionId}"]`).forEach(function(button) {
            const active = (button.getAttribute('data-filter-lot') || '') === (encodedPaintLot || '');
            button.classList.toggle('btn-primary', active);
            button.classList.toggle('btn-outline', !active);
        });
        const label = document.getElementById(sectionId + 'FilterLabel');
        if (label) {
            label.textContent = selected
                ? `${selected} 이력 ${visible}건 표시 중`
                : `전체 이력 ${visible}건 표시 중`;
        }
    }

    // ── 레이져 후 재공품 상세 모달 ────────────────────────────────────────
    async function showWipDetail(keyEnc, evt) {
        if (evt) evt.stopPropagation();
        await _ensureAfterWipHistoryResetsLoaded();
        await _ensureAfterWipUnmatchedLoaded();

        const { carModel, partName, color } = _parseProductKey(keyEnc);

        const r = _findCalcWipRow(carModel, partName, color);
        if (!r) return;

        const histReset = _getAfterWipHistoryReset(carModel, partName, color);
        const histItems = _buildAfterWipHistItems(carModel, partName, color);
        const displayHist = _prepareAfterWipDisplayHist(histItems, histReset);
        displayHist.sort(function(a, b) { return String(b.date).localeCompare(String(a.date)); });

        const lotRows = _calcWipLotDetail(carModel, partName, color);
        const visibleLots = lotRows.filter(function(l) { return l.balance > 0; });
        // 현재 재공 = 현재 보관 LOT 합 − 미차감 (단일 원천). 이력표 현재수량과도 동일 이벤트 기준.
        const physicalLotSum = visibleLots.reduce(function(s, l) { return s + Math.max(0, Number(l.balance) || 0); }, 0);
        const unmatchedQty = Math.max(0, Number(lotRows.unmatched) || 0);
        const displayWip = _wipQtyFromLotRows(lotRows);
        const fmtStock = function(n) {
            const num = Math.max(0, Number(n) || 0);
            return num.toLocaleString('ko-KR');
        };
        const _emJs = encodeURIComponent(carModel || '');
        const _epJs = encodeURIComponent(partName || '');
        const _ecJs = encodeURIComponent(color || '');
        const unmatchedBanner = _buildUnmatchedBannerHtml({
            scope: 'after',
            unmatchedQty: unmatchedQty,
            physicalLotSum: physicalLotSum,
            stock: displayWip,
            carModelEnc: _emJs,
            partNameEnc: _epJs,
            colorEnc: _ecJs,
            historySectionId: 'lwAfterInvHistorySection'
        });

        const _cmJs = String(carModel || '').replace(/'/g, "\\'");
        const _pnJs = String(partName || '').replace(/'/g, "\\'");
        const _clJs = String(color || '').replace(/'/g, "\\'");
        const _keyJs = _productKey(carModel, partName, color);
        const canEdit = _canEditWip();

        const wipLotGroups = {};
        visibleLots.forEach(function(l) {
            const paintLot = (_normalizePaintLot(l.paintLot) !== '-' ? _normalizePaintLot(l.paintLot) : (l.paintLot || '-')) || '-';
            if (!wipLotGroups[paintLot]) wipLotGroups[paintLot] = { paintLot: paintLot, lots: [], total: 0 };
            wipLotGroups[paintLot].lots.push(Object.assign({}, l, { paintLot: paintLot }));
            wipLotGroups[paintLot].total += Number(l.balance) || 0;
        });
        const lotRowsHtml = Object.values(wipLotGroups).sort(function(a, b) {
            return String(a.paintLot).localeCompare(String(b.paintLot));
        }).map(function(group) {
            // 이력표와 같은 색 규칙 — 같은 사출 LOT은 어디서든 같은 음영으로 보인다.
            const lotTags = group.lots.map(function(l) {
                return `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:999px;font-family:monospace;font-size:0.76rem;font-weight:700;${StockDetailUI.lotChipStyle(l.lotNo, 'inj')}">
                    ${_esc(l.lotNo)} <strong>(${UIUtils.formatNumber(l.balance)})</strong>
                </span>`;
            }).join('');
            const actionHtml = canEdit
                ? group.lots.map(function(l) {
                    const _plJs = encodeURIComponent(l.paintLot || '');
                    const _lnJs = encodeURIComponent(l.lotNo || '');
                    const label = group.lots.length > 1 ? `${_esc(l.lotNo)} 보정` : '수량 보정';
                    return `<button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;white-space:nowrap;"
                        onclick="UIUtils.closeModal();setTimeout(()=>LaserWipModule.openAdjustAfterLaserLotModal('${_jsArg(_keyJs)}','${_plJs}','${_lnJs}',${Number(l.balance) || 0}),80);">
                        ${label}
                    </button>`;
                }).join('')
                : '';
            return `<tr>
                <td style="white-space:nowrap;">${StockDetailUI.renderLotChips(group.paintLot, 'paint')}</td>
                <td><div style="display:flex;flex-wrap:wrap;gap:4px;">${lotTags}</div></td>
                <td style="text-align:right;color:var(--accent-purple,#7c3aed);font-weight:600;">${UIUtils.formatNumber(group.total)}</td>
                ${canEdit ? `<td style="text-align:center;"><div style="display:flex;gap:4px;justify-content:center;flex-wrap:wrap;">${actionHtml}</div></td>` : ''}
            </tr>`;
        }).join('');

        const historySection = _wipHistorySection(displayHist, { splitLots: true, productLevelQty: true, floorZero: true });
        UIUtils.showModal(
            `⚡ ${carModel} · ${partName}${color && color !== '-' ? ' · ' + color : ''}`,
            `
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;padding:10px 14px;
                        background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;flex-wrap:wrap;">
                <span><strong>${_esc(carModel)}</strong></span>
                <span style="color:var(--text-muted);">·</span>
                <span><strong>${_esc(partName)}</strong></span>
                ${color && color !== '-' ? `<span style="color:var(--text-muted);">·</span><span>${_esc(color)}</span>` : ''}
            </div>
            ${_detailActionBarHtml(canEdit || _isAdmin() ? `
                ${canEdit ? `
                <button class="btn btn-sm btn-outline" style="font-size:0.78rem;"
                    onclick="UIUtils.closeModal();setTimeout(()=>LaserWipModule.openAdjustAfterLaserModal('${_jsArg(_keyJs)}'),80);">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;">edit</span> 재공 보정
                </button>` : ''}
            ` : '')}
            ${unmatchedBanner}
            <div style="margin-bottom:16px;display:flex;gap:16px;flex-wrap:wrap;">
                <div style="background:var(--bg-secondary);padding:12px 20px;border-radius:8px;text-align:center;">
                    <div style="font-size:1.4rem;font-weight:700;color:var(--accent-purple,#7c3aed);">${fmtStock(displayWip)}</div>
                    <div style="font-size:0.8rem;color:var(--text-muted);">현재 재공 재고 (EA)</div>
                </div>
                <div style="background:var(--bg-secondary);padding:12px 20px;border-radius:8px;text-align:center;">
                    <div style="font-size:1.4rem;font-weight:700;color:var(--accent-green);">${fmtStock(r.laserQty)}</div>
                    <div style="font-size:0.8rem;color:var(--text-muted);">입고 합계 (EA)</div>
                </div>
                <div style="background:var(--bg-secondary);padding:12px 20px;border-radius:8px;text-align:center;">
                    <div style="font-size:1.4rem;font-weight:700;color:var(--accent-red);">${fmtStock(r.paintBQty)}</div>
                    <div style="font-size:0.8rem;color:var(--text-muted);">출고 합계 (EA)</div>
                </div>
                <div style="background:var(--bg-secondary);padding:12px 20px;border-radius:8px;text-align:center;">
                    <div style="font-size:1.4rem;font-weight:700;">${Object.keys(wipLotGroups).length}</div>
                    <div style="font-size:0.8rem;color:var(--text-muted);">보유 LOT 수</div>
                </div>
            </div>
            ${StockDetailUI.buildLotTableSection({
                headers: canEdit ? ['도장 LOT', '사출 LOT', '현재 수량', ''] : ['도장 LOT', '사출 LOT', '현재 수량'],
                colSpan: canEdit ? 4 : 3,
                rowsHtml: lotRowsHtml
            })}
            ${_historyPaintLotFilterHtml('after', wipLotGroups)}
            <div id="lwAfterInvHistorySection">${historySection}</div>
            `,
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>',
            'lg'
        );
    }

    // ── 레이져 잔량 상세 모달 ─────────────────────────────────────────────
    async function showResidualDetail(keyEnc, evt) {
        if (evt) evt.stopPropagation();
        await _ensureResidualHistoryResetsLoaded();
        await _ensureResidualUnmatchedLoaded();

        const { carModel, partName, color } = _parseProductKey(keyEnc);

        const r = _calcLaserResidualWip().find(function(x) { return x.carModel === carModel && x.partName === partName && (x.color || '') === color; });
        if (!r) return;

        const histReset = _getResidualHistoryReset(carModel, partName, color);

        const laserAllWorks = (_getLaserWorks()).filter(function(w) {
            return (w.carModel || '') === carModel && (w.partName || '') === partName && (!color || (w.color || '') === color);
        });

        const detail = _calcResidualLotDetail(carModel, partName, color);
        const lotEntries = detail.lots || [];
        const manualAdj = detail.manualAdj || 0;
        const fifoTrace = detail.fifoTrace || [];
        const unmatchedQty = Math.max(0, Number(detail.unmatched) || 0);
        // LOT가 없는 과거 수기 이력도 현재 보관 LOT 표에서 숨기지 않는다.
        // 실제 LOT로 추정하지 않고 "LOT 미지정"으로 명확히 분리한다.
        const displayLotEntries = lotEntries.slice();
        if (manualAdj > 0) {
            displayLotEntries.push({
                paintLot: 'LOT 미지정',
                injLot: '수기 잔량입고',
                qty: manualAdj,
                isUnassigned: true
            });
        }
        const physicalLotSum = displayLotEntries.reduce(function(s, e) { return s + Math.max(0, Number(e.qty) || 0); }, 0);
        // 헤더 현재 잔량 = 보관 LOT 합 − 미차감
        const residualQtyDisplay = _residualQtyFromLotDetail(detail);
        const _emJs = encodeURIComponent(carModel || '');
        const _epJs = encodeURIComponent(partName || '');
        const _ecJs = encodeURIComponent(color || '');
        const unmatchedBanner = _buildUnmatchedBannerHtml({
            scope: 'residual',
            unmatchedQty: unmatchedQty,
            physicalLotSum: physicalLotSum,
            stock: residualQtyDisplay,
            carModelEnc: _emJs,
            partNameEnc: _epJs,
            colorEnc: _ecJs,
            historySectionId: 'lwResidualInvHistorySection'
        });

        const histItems = [];
        const _histInspectedIds = _inspectedLaserWorkIds();
        const _histPostMap = _inspectionPostingMap();
        laserAllWorks.filter(function(w) { return !w.isManualOut && !w.isResidualManualIn && !w.isResidualManualOut; }).forEach(function(w) {
            // 외관검사 전 작업일지는 포장 잔량 이력에 나타나지 않는다.
            if (!_laserWorkInspected(w, _histInspectedIds)) return;
            const goodQty = Number(w.inspectionGoodQty) || Number(w.completedQty) || Number(w.quantity) || 0;
            const packUnit = Number(w.packUnit) || 0;
            const residualQty = _workNewResidualQty(w, goodQty, packUnit);
            const lotKeys = _workResidualLotKeys(w);
            const firstKey = lotKeys[0] || '';
            const pipeIdx = firstKey.indexOf('|');
            const paintLot = pipeIdx >= 0 ? firstKey.slice(0, pipeIdx) : (w.paintDate || '-');
            const injLot = pipeIdx >= 0 ? firstKey.slice(pipeIdx + 1) : (w.lotNo || '-');
            const machine = _resolveResidualMachine(carModel, partName, color, paintLot, injLot, w.date, w.machine);
            const prevUsed = Math.max(0, Number(w.prevResidualQty) || 0);
            const _hp = _workPosting(w, _histPostMap);
            if (prevUsed > 0 && !w.residualPackOutRecorded) {
                histItems.push({
                    date: _hp.date || w.date || '-',
                    isOut: true,
                    routeLabel: '외관검사 포장출고',
                    routeColor: '#7c3aed',
                    routeDetail: machine || '잔량 사용',
                    lot: injLot || '-',
                    paintLot: paintLot || '-',
                    injLot: injLot || '-',
                    lotKey: firstKey || ('__PACKOUT__|' + (w.id || '')),
                    qty: prevUsed,
                    author: w.author || w.operator || '-',
                    note: '잔량 사용',
                    // 같은 작업일지에서는 "기존 잔량 소진(포장출고)" → "새 잔량 발생" 순서 (_calcResidualLotDetail 재생과 동일)
                    _seq: String(_hp.createdAt) + '_a_pack',
                    createdAt: _hp.createdAt || '',
                    sourceId: w.id || '',
                    editKind: 'laser_work'
                });
            }
            if (residualQty <= 0) return;
            histItems.push({
                date: _hp.date || w.date || '-',
                isOut: false,
                routeLabel: '잔량 발생',
                routeColor: '#f59e0b',
                routeDetail: machine || w.machine || '레이져 작업',
                lot: injLot || '-',
                paintLot: paintLot || '-',
                injLot: injLot || '-',
                lotKey: firstKey || ('__RES__|' + (w.id || '')),
                qty: residualQty,
                author: w.author || w.operator || [w.worker1, w.worker2, w.worker3].filter(Boolean).join(', ') || '-',
                note: w.note || '',
                _seq: String(_hp.createdAt) + '_b_res',
                createdAt: _hp.createdAt || '',
                sourceId: w.id || '',
                editKind: 'laser_work'
            });
        });
        const pendingLegacyPackOuts = [];
        laserAllWorks.filter(function(w) {
            return (w.isResidualManualIn || w.isResidualManualOut) && !w.isResidualAuditOnly;
        }).forEach(function(w) {
            const qty = Number(w.quantity) || 0;
            const isIn = w.isResidualManualIn;
            const isLotAdjust = !!w.isResidualLotAdjust;
            const paintLot = _normalizePaintLot(w.residualPaintLot || w.paintDate || '') || '-';
            const injLot = _normalizeInjLot(w.lotNo || '') || '-';
            const lotKey = (paintLot !== '-' && injLot !== '-') ? _residualLotKey(paintLot, injLot) : ('__MANUAL__|' + (w.id || ''));
            const absQty = w.residualLotAbsoluteQty;
            const machine = _resolveResidualMachine(carModel, partName, color, paintLot, injLot, w.date, w.machine);
            if (w.isInspectionResidualOut) {
                const planned = _normalizedResidualLots(w);
                if (planned) {
                    planned.forEach(function(lot, idx) {
                        const lotPaint = lot.unassigned ? 'LOT 미지정' : lot.paintLot;
                        const lotInj = lot.unassigned ? '-' : lot.injLot;
                        const _pp = _packOutPosting(w, _histPostMap);
                        histItems.push({
                            date: _pp.date || w.date || '-',
                            isOut: true,
                            routeLabel: '외관검사 포장출고',
                            routeColor: '#7c3aed',
                            routeDetail: machine || w.note || '외관검사 포장 사용',
                            lot: lotInj,
                            paintLot: lotPaint,
                            injLot: lotInj,
                            lotKey: lot.unassigned
                                ? ('__MANUAL__|' + (w.id || '') + '|' + idx)
                                : _residualLotKey(lot.paintLot, lot.injLot),
                            qty: lot.qty,
                            author: w.author || '-',
                            note: w.note || '',
                            _seq: _manualOutSeq(w, '_lot' + idx),
                            createdAt: _pp.createdAt || '',
                            displayAt: _manualOutDisplayAt(w),
                            sourceId: w.id || '',
                            editKind: 'residual_manual'
                        });
                    });
                    return;
                }
                pendingLegacyPackOuts.push(w);
                return;
            }
            let routeLabel;
            let routeColor;
            let routeDetail;
            if (w.isResidualStocktake) {
                routeLabel = '재고 실사';
                routeColor = '#0369a1';
                const stLotTxt = _stocktakeLotSummary(w);
                routeDetail = (stLotTxt ? stLotTxt + ' — ' : '')
                    + (w.note
                        || ('실사 ' + UIUtils.formatNumber(Number(w.stocktakeCountedQty) || 0)
                            + ' / 장부 ' + UIUtils.formatNumber(Number(w.stocktakeBookQty) || 0)));
            } else if (isLotAdjust) {
                routeLabel = 'LOT 보정';
                routeColor = '#2563eb';
                routeDetail = machine
                    || ((paintLot !== '-' ? paintLot + ' / ' : '') + (injLot !== '-' ? injLot : ''))
                    || (w.note || '');
            } else if (isIn) {
                routeLabel = '수기 입고';
                routeColor = '#16a34a';
                routeDetail = machine || w.note || '잔량 수기 입고';
            } else {
                routeLabel = '레이져 작업출고';
                routeColor = '#7c3aed';
                routeDetail = machine || w.note || '레이져 작업';
            }
            histItems.push({
                date: w.date || '-',
                isOut: !isIn,
                routeLabel: routeLabel,
                routeColor: routeColor,
                routeDetail: routeDetail,
                lot: injLot,
                paintLot: paintLot,
                injLot: injLot,
                lotKey: lotKey,
                qty: qty,
                absoluteAfter: (isLotAdjust && absQty != null)
                    ? Math.max(0, Number(absQty) || 0)
                    : (w.isResidualStocktake && w.stocktakeCountedQty != null
                        ? Math.max(0, Math.round(Number(w.stocktakeCountedQty) || 0))
                        : null),
                author: w.author || '-',
                note: w.note || '',
                _seq: w.isResidualStocktake
                    ? String(w.createdAt || w.id || '') + '_stocktake'
                    : (w.createdAt || w.id || ''),
                createdAt: w.createdAt || '',
                sourceId: w.id || '',
                editKind: 'residual_manual'
            });
        });

        // 포장출고(레거시 LOT 미기록)는 FIFO 배분을 외관검사 포장출고 행으로 보여 주고
        // "미지정 출고 배분" 추가 행은 만들지 않는다. (1155 사용 후 -303/-7이 따로 생기는 혼동 방지)
        const legacyPackOutById = {};
        pendingLegacyPackOuts.forEach(function(w) { legacyPackOutById[String(w.id || '')] = w; });
        const foldedPackOutQty = {};
        (fifoTrace || []).forEach(function(t) {
            const src = legacyPackOutById[String(t.sourceId || '')];
            if (src) {
                foldedPackOutQty[String(src.id)] = (foldedPackOutQty[String(src.id)] || 0) + (Number(t.qty) || 0);
                const machine = _resolveResidualMachine(carModel, partName, color, t.paintLot, t.injLot, t.date, src.machine);
                histItems.push({
                    date: t.date || src.date || '-',
                    isOut: true,
                    routeLabel: '외관검사 포장출고',
                    routeColor: '#7c3aed',
                    routeDetail: machine || src.note || '외관검사 포장 사용',
                    lot: t.injLot,
                    paintLot: t.paintLot,
                    injLot: t.injLot,
                    lotKey: t.key,
                    qty: t.qty,
                    author: t.author || src.author || '-',
                    note: src.note || '외관검사 포장 사용',
                    _seq: (t.seq || t.createdAt || t.date || '') + '_fifo',
                    createdAt: t.createdAt || src.createdAt || '',
                    displayAt: _manualOutDisplayAt(src),
                    sourceId: src.id || '',
                    editKind: 'residual_manual'
                });
                return;
            }
            histItems.push({
                date: t.date || '-',
                isOut: true,
                routeLabel: '미지정 출고 배분',
                routeColor: '#dc2626',
                routeDetail: 'LOT 미지정 출고 자동 배분',
                lot: t.injLot,
                paintLot: t.paintLot,
                injLot: t.injLot,
                lotKey: t.key,
                qty: t.qty,
                author: t.author || '-',
                note: '미지정 출고가 이 LOT에서 자동 차감됨',
                _seq: (t.createdAt || t.date || '') + '_fifo',
                createdAt: t.createdAt || '',
                sourceId: t.sourceId || '',
                editKind: null
            });
        });
        pendingLegacyPackOuts.forEach(function(w) {
            const used = foldedPackOutQty[String(w.id || '')] || 0;
            const remainder = used > 0 ? Math.max(0, (Number(w.quantity) || 0) - used) : (Number(w.quantity) || 0);
            if (remainder <= 0) return;
            const machine = _resolveResidualMachine(carModel, partName, color, '', '', w.date, w.machine);
            histItems.push({
                date: w.date || '-',
                isOut: true,
                routeLabel: '외관검사 포장출고',
                routeColor: '#7c3aed',
                routeDetail: machine || w.note || '외관검사 포장 사용',
                lot: '-',
                paintLot: 'LOT 미지정',
                injLot: '-',
                lotKey: '__MANUAL__|' + (w.id || ''),
                qty: remainder,
                author: w.author || '-',
                note: w.note || '',
                _seq: _manualOutSeq(w, '_packout'),
                createdAt: w.createdAt || '',
                displayAt: _manualOutDisplayAt(w),
                sourceId: w.id || '',
                editKind: 'residual_manual'
            });
        });

        // 미차감 반영/리셋: LOT 잔량 계산(_calcResidualLotDetail)에는 이미 반영되지만
        // 이력에 안 남으면 추적이 안 된다. qty=0 "보정" 행으로 남긴다.
        _unmatchedActionsForProduct(_residualUnmatchedActions, carModel, partName, color).forEach(function(act) {
            const isAbsorb = act.unmatchedAction === 'absorb';
            const label = isAbsorb ? '미차감 반영' : '미차감 리셋';
            histItems.push({
                date: act.date || String(act.createdAt || '').replace('T', ' ').slice(0, 16),
                isOut: false,
                qty: 0,
                routeLabel: label,
                routeColor: isAbsorb ? '#b45309' : '#0369a1',
                routeDetail: act.reason ? (label + ': ' + act.reason) : label,
                lot: '-', paintLot: '-', injLot: '-',
                lotKey: '__UNMATCHED__|' + (act.id || ''),
                note: act.note || (act.reason ? (label + ': ' + act.reason) : label),
                author: act.author || '-',
                sourceId: act.id || '',
                sourceType: isAbsorb ? 'unmatched_absorb' : 'unmatched_clear',
                editKind: 'wip_unmatched',
                unmatchedScope: 'residual',
                isAdjustOnly: true,
                unmatchedHandled: Math.max(0, Number(act.quantity) || 0),
                createdAt: act.createdAt || '',
                _seq: act.createdAt || act.date || ''
            });
        });
        histItems.sort(function(a, b) { return String(b.date).localeCompare(String(a.date)); });

        // 이력만 리셋: 리셋 이전 이력은 기록으로 유지(재고·LOT 재생에는 미반영), 스냅샷 기준행 추가
        let displayHist = histItems.slice();
        if (histReset && histReset.historyResetAt) {
            displayHist = histItems.map(function(h) {
                if (_isBeforeHistoryReset(h.date, histReset.historyResetAt, h.createdAt)) {
                    return Object.assign({}, h, { beforeReset: true });
                }
                return h;
            });
            const openingLots = Array.isArray(histReset.openingLots) ? histReset.openingLots : [];
            if (openingLots.length) {
                openingLots.forEach(function(l) {
                    const qty = Math.max(0, Number(l && l.qty) || 0);
                    if (qty <= 0) return;
                    const paintLot = String((l && l.paintLot) || '-');
                    const injLot = String((l && l.injLot) || '-');
                    displayHist.push({
                        date: histReset.historyResetAt,
                        isOut: false,
                        routeLabel: '이력 리셋',
                        routeColor: '#2563eb',
                        routeDetail: histReset.note || '리셋 시점 LOT 잔량',
                        lot: injLot,
                        paintLot: paintLot,
                        injLot: injLot,
                        lotKey: _residualLotKey(paintLot, injLot),
                        qty: qty,
                        absoluteAfter: qty,
                        isHistoryReset: true,
                        note: '이력 리셋 시점 잔량',
                        author: histReset.author || '-',
                        _seq: histReset.historyResetAt,
                        createdAt: histReset.historyResetAt
                    });
                });
            } else {
                const openingStock = Number(histReset.openingStock != null ? histReset.openingStock : 0) || 0;
                displayHist.push({
                    date: histReset.historyResetAt,
                    isOut: false,
                    routeLabel: '이력 리셋',
                    routeColor: '#2563eb',
                    routeDetail: histReset.note || '리셋 시점 잔량',
                    lot: '-',
                    paintLot: '-',
                    injLot: '-',
                    lotKey: '__RESET__|ALL',
                    qty: openingStock,
                    absoluteAfter: openingStock,
                    isHistoryReset: true,
                    note: '이력 리셋 시점 잔량',
                    author: histReset.author || '-',
                    _seq: histReset.historyResetAt,
                    createdAt: histReset.historyResetAt
                });
            }
        }
        _assignResidualStepTotals(displayHist, detail);
        try {
            // 안전장치: 이력 맨 위 "현재 수량"과 헤더의 현재 잔량이 어긋나면 콘솔에 남긴다(재발 감지용)
            const _lastShown = displayHist.filter(function(h) { return !h.pcDetail && !h.beforeReset && h._ord != null; })
                .sort(function(a, b) { return a._ord - b._ord; }).pop();
            if (_lastShown && Number(_lastShown.pcAfter) !== Number(residualQtyDisplay)) {
                console.warn('[레이져 잔량] 이력 마지막 현재 수량(' + _lastShown.pcAfter + ')과 현재 잔량(' + residualQtyDisplay + ')이 다릅니다:', carModel, partName, color);
            }
        } catch (_e) { /* 표시 전용 검사 */ }
        displayHist.sort(function(a, b) {
            return (a._ord != null && b._ord != null && a._ord !== b._ord) ? (a._ord - b._ord) : _compareEventOccurrence(a, b);
        }).reverse();

        const _cmJs = String(carModel || '').replace(/'/g, "\\'");
        const _pnJs = String(partName || '').replace(/'/g, "\\'");
        const _clJs = String(color || '').replace(/'/g, "\\'");
        const _keyJs = _productKey(carModel, partName, color);
        const canEdit = _canEditWip();

        // 동일 도장 LOT는 한 행으로 묶고, 사출 LOT별 수량을 함께 표시한다. (레이져 후 재공과 동일 UX)
        const residualLotGroups = {};
        displayLotEntries.forEach(function(e) {
            const paintLot = e.paintLot || '-';
            if (!residualLotGroups[paintLot]) residualLotGroups[paintLot] = { paintLot: paintLot, lots: [], total: 0 };
            residualLotGroups[paintLot].lots.push(e);
            residualLotGroups[paintLot].total += Number(e.qty) || 0;
        });
        const lotRowsHtml = Object.values(residualLotGroups).sort(function(a, b) {
            return String(a.paintLot).localeCompare(String(b.paintLot));
        }).map(function(group) {
            const lotTags = group.lots.map(function(e) {
                if (e.isUnassigned) {
                    return `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border:1px dashed var(--accent-orange,#f59e0b);border-radius:999px;font-size:0.76rem;color:var(--text-muted);">
                        LOT 미지정 <strong style="color:var(--accent-orange,#f59e0b);">(${UIUtils.formatNumber(e.qty)})</strong>
                    </span>`;
                }
                return `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:999px;font-family:monospace;font-size:0.76rem;font-weight:700;${StockDetailUI.lotChipStyle(e.injLot, 'inj')}">
                    ${_esc(e.injLot)} <strong>(${UIUtils.formatNumber(e.qty)})</strong>
                </span>`;
            }).join('');
            const actionHtml = !canEdit ? '' : group.lots.map(function(e) {
                if (e.isUnassigned) {
                    return `<button type="button" class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;white-space:nowrap;"
                        onclick="event.stopPropagation();LaserWipModule.openAssignResidualLotModal('${_jsArg(_keyJs)}',${Number(e.qty) || 0});">
                        LOT 지정
                    </button>
                    <button class="btn btn-sm btn-danger" style="font-size:0.72rem;padding:2px 8px;white-space:nowrap;"
                        onclick="LaserWipModule.confirmDeleteUnassignedResidual('${_jsArg(_keyJs)}',${Number(e.qty) || 0});">
                        삭제
                    </button>`;
                }
                const _plJs = encodeURIComponent(e.paintLot || '');
                const _injJs = encodeURIComponent(e.injLot || '');
                const label = group.lots.filter(function(x) { return !x.isUnassigned; }).length > 1
                    ? `${_esc(e.injLot)} 보정`
                    : '수량 보정';
                return `<button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;white-space:nowrap;"
                    onclick="UIUtils.closeModal();setTimeout(function(){LaserWipModule.openAdjustResidualSingleLotModal('${_jsArg(_keyJs)}','${_plJs}','${_injJs}',${Number(e.qty) || 0});},80);">
                    ${label}
                </button>`;
            }).join('');
            return `<tr>
                <td style="white-space:nowrap;">${group.paintLot === 'LOT 미지정'
                    ? `<span style="font-size:0.76rem;color:var(--text-muted);">LOT 미지정</span>`
                    : StockDetailUI.renderLotChips(group.paintLot, 'paint')}</td>
                <td><div style="display:flex;flex-wrap:wrap;gap:4px;">${lotTags}</div></td>
                <td style="text-align:right;color:var(--accent-orange,#f59e0b);font-weight:600;">${UIUtils.formatNumber(group.total)}</td>
                ${canEdit ? `<td style="text-align:center;"><div style="display:flex;gap:4px;justify-content:center;flex-wrap:wrap;">${actionHtml}</div></td>` : ''}
            </tr>`;
        }).join('');

        // LOT별(도장+사출) 기존±입출고=현재 — 품목 합계 재생은 복수 도장 LOT에서 혼동을 일으킴
        const historySection = _wipHistorySection(displayHist, { splitLots: true, productLevelQty: true, floorZero: true });
        UIUtils.showModal(
            `📦 ${carModel} · ${partName}${color && color !== '-' ? ' · ' + color : ''}`,
            `
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;padding:10px 14px;
                        background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;flex-wrap:wrap;">
                <span><strong>${_esc(carModel)}</strong></span>
                <span style="color:var(--text-muted);">·</span>
                <span><strong>${_esc(partName)}</strong></span>
                ${color && color !== '-' ? `<span style="color:var(--text-muted);">·</span><span>${_esc(color)}</span>` : ''}
            </div>
            ${_detailActionBarHtml(canEdit || _isAdmin() ? `
                ${canEdit ? `
                <button class="btn btn-sm btn-primary" style="font-size:0.78rem;"
                    onclick="LaserWipModule._openResidualInForPart('${_cmJs}','${_pnJs}','${_clJs}');">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;">login</span> 입고
                </button>
                <button class="btn btn-sm btn-danger" style="font-size:0.78rem;"
                    onclick="LaserWipModule._openResidualOutForPart('${_cmJs}','${_pnJs}','${_clJs}');">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;">logout</span> 출고
                </button>` : ''}
            ` : '')}
            ${unmatchedBanner}
            <div style="margin-bottom:16px;display:flex;gap:16px;flex-wrap:wrap;align-items:stretch;">
                <div style="background:var(--bg-secondary);padding:12px 16px;border-radius:8px;text-align:center;display:flex;align-items:center;gap:12px;">
                    <div>
                        <div style="font-size:1.4rem;font-weight:700;color:var(--accent-orange,#f59e0b);">${UIUtils.formatNumber(residualQtyDisplay)}</div>
                        <div style="font-size:0.8rem;color:var(--text-muted);">현재 잔량 (EA)</div>
                    </div>
                    ${canEdit ? `<button class="btn btn-sm btn-outline" style="font-size:0.78rem;white-space:nowrap;"
                        onclick="UIUtils.closeModal();setTimeout(()=>LaserWipModule.openAdjustResidualLotModal('${_jsArg(_keyJs)}'),80);">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">tune</span> 수량 보정
                    </button>` : ''}
                </div>
                <div style="background:var(--bg-secondary);padding:12px 20px;border-radius:8px;text-align:center;">
                    <div style="font-size:1.4rem;font-weight:700;color:var(--accent-green);">${UIUtils.formatNumber(r.fullBoxQty)}</div>
                    <div style="font-size:0.8rem;color:var(--text-muted);">출하가능 (EA)</div>
                </div>
                <div style="background:var(--bg-secondary);padding:12px 20px;border-radius:8px;text-align:center;">
                    <div style="font-size:1.4rem;font-weight:700;">${r.packUnit ? UIUtils.formatNumber(r.packUnit) : '-'}</div>
                    <div style="font-size:0.8rem;color:var(--text-muted);">포장단위 (EA)</div>
                </div>
                <div style="background:var(--bg-secondary);padding:12px 20px;border-radius:8px;text-align:center;">
                    <div style="font-size:1.4rem;font-weight:700;">${Object.keys(residualLotGroups).length}</div>
                    <div style="font-size:0.8rem;color:var(--text-muted);">LOT 항목 수</div>
                </div>
            </div>
            ${StockDetailUI.buildLotTableSection({
                title: '현재 보관 LOT',
                headers: canEdit ? ['도장 LOT', '사출 LOT', '현재 수량', ''] : ['도장 LOT', '사출 LOT', '현재 수량'],
                colSpan: canEdit ? 4 : 3,
                qtyColIndex: 2,
                totalQty: residualQtyDisplay,
                totalLabel: '보관 합계',
                totalColor: 'var(--accent-orange,#f59e0b)',
                emptyText: 'LOT 정보가 없습니다.',
                rowsHtml: lotRowsHtml
            })}
            ${_historyPaintLotFilterHtml('residual', residualLotGroups)}
            <div id="lwResidualInvHistorySection">${historySection}</div>
            `,
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>',
            'lg'
        );
    }

function _num(value) {
        return Number(String(value == null ? '' : value).replace(/,/g, '')) || 0;
    }

    function _laserResidualRow(r) {
        const encKey = _productKey(r.carModel || '', r.partName || '', r.color || '');
        return `<tr style="border-bottom:1px solid var(--border-color);cursor:pointer;"
                    onclick="LaserWipModule.showResidualDetail('${encKey}', event)"
                    onmouseover="this.style.background='rgba(245,158,11,0.07)'"
                    onmouseout="this.style.background=''">
            <td style="padding:10px 14px;font-weight:600;">${_esc(r.carModel || '-')}</td>
            <td style="padding:10px 14px;">${_esc(r.partName || '-')}</td>
            <td style="padding:10px 14px;">${r.color ? `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:10px;background:var(--bg-secondary);font-size:0.82rem;">${_esc(r.color)}</span>` : '-'}</td>
            <td style="padding:10px 14px;">${_listCell(r.laserDates)}</td>
            <td style="padding:10px 14px;">${_listCell(r.paintDates)}</td>
            <td style="padding:10px 14px;">${_listCell(r.injectionLots)}</td>
            <td style="padding:10px 14px;text-align:right;font-weight:600;">${UIUtils.formatNumber(r.goodQty)}</td>
            <td style="padding:10px 14px;text-align:right;font-weight:600;color:var(--accent-green);">${UIUtils.formatNumber(r.fullBoxQty)}</td>
            <td style="padding:10px 14px;text-align:right;">${r.packUnit ? UIUtils.formatNumber(r.packUnit) : '-'}</td>
            <td style="padding:10px 14px;text-align:right;font-size:1rem;font-weight:800;color:var(--accent-orange);">${UIUtils.formatNumber(r.residualQty)}</td>
            <td style="padding:10px 14px;text-align:center;">
                <span style="display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:12px;font-size:0.75rem;font-weight:700;background:rgba(245,158,11,0.12);color:var(--accent-orange);">
                    <span class="material-symbols-outlined" style="font-size:0.85rem;">move_to_inbox</span> 잔량입고
                </span>
            </td>
            <td style="padding:10px 14px;color:var(--text-muted);">-</td>
        </tr>`;
    }

    // 잔량 상세 내역에 표시할 개별 수동 입고/출고 이력 행 (작성자 포함)
    function _manualResidualHistoryRow(w) {
        const isOut = !!w.isResidualManualOut;
        const qty = _num(w.quantity);
        const badge = isOut
            ? `<span style="display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:12px;font-size:0.75rem;font-weight:700;background:rgba(124,58,237,0.12);color:#7c3aed;">
                  <span class="material-symbols-outlined" style="font-size:0.85rem;">outbox</span> 레이져 작업출고
               </span>`
            : `<span style="display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:12px;font-size:0.75rem;font-weight:700;background:rgba(59,130,246,0.12);color:var(--accent-blue,#2563eb);">
                  <span class="material-symbols-outlined" style="font-size:0.85rem;">move_to_inbox</span> 수동입고
               </span>`;
        const machine = _resolveResidualMachine(
            w.carModel || '', w.partName || '', w.color || '',
            w.residualPaintLot || w.paintDate || '', w.lotNo || '', w.date || '', w.machine || ''
        );
        return `<tr style="border-bottom:1px solid var(--border-color);background:rgba(59,130,246,0.03);">
            <td style="padding:10px 14px;font-weight:600;">${_esc(w.carModel || '-')}</td>
            <td style="padding:10px 14px;">${_esc(w.partName || '-')}</td>
            <td style="padding:10px 14px;">${w.color ? `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:10px;background:var(--bg-secondary);font-size:0.82rem;">${_esc(w.color)}</span>` : '-'}</td>
            <td style="padding:10px 14px;">${_esc(w.date || '-')}</td>
            <td style="padding:10px 14px;">${_esc(w.paintDate || '-')}</td>
            <td style="padding:10px 14px;">${_esc(w.lotNo || '-')}</td>
            <td style="padding:10px 14px;text-align:right;color:var(--text-muted);">-</td>
            <td style="padding:10px 14px;text-align:right;color:var(--text-muted);">-</td>
            <td style="padding:10px 14px;text-align:right;">${w.packUnit ? UIUtils.formatNumber(w.packUnit) : '-'}</td>
            <td style="padding:10px 14px;text-align:right;font-weight:800;color:${isOut ? 'var(--accent-red)' : 'var(--accent-blue,#2563eb)'};">${isOut ? '-' : '+'}${UIUtils.formatNumber(qty)}</td>
            <td style="padding:10px 14px;text-align:center;">${badge}${machine ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">${_esc(machine)}</div>` : ''}</td>
            <td style="padding:10px 14px;font-size:0.8rem;color:var(--text-secondary);">${_esc(w.author || '-')}</td>
        </tr>`;
    }

    function _esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function _dateTime(dateValue, timeValue) {
        const date = String(dateValue || '').trim();
        const time = String(timeValue || '').trim();
        if (!date && !time) return '';
        const dateMatch = date.match(/\d{4}-\d{2}-\d{2}/);
        const timeMatch = (date.match(/[ T](\d{2}:\d{2})/) || time.match(/(\d{2}:\d{2})/));
        return [dateMatch ? dateMatch[0] : date, timeMatch ? timeMatch[1] : ''].filter(Boolean).join(' ');
    }

    function _uniqueList(values) {
        return [...new Set((values || []).map(v => String(v || '').trim()).filter(Boolean))];
    }

    function _listCell(values) {
        const list = _uniqueList(values);
        if (!list.length) return '<span style="color:var(--text-muted);">-</span>';
        return `<div style="display:flex;flex-direction:column;gap:3px;align-items:flex-start;">
            ${list.slice(0, 3).map(v => `<span style="font-size:0.74rem;color:var(--text-secondary);white-space:nowrap;">${_esc(v)}</span>`).join('')}
            ${list.length > 3 ? `<span style="font-size:0.7rem;color:var(--text-muted);">+${list.length - 3}</span>` : ''}
        </div>`;
    }

    function _paintLotYymmdd(value) {
        return _normalizePaintLot(value);
    }

    function _lotsFromPaintWork(w) {
        if (Array.isArray(w.lots) && w.lots.length > 0) {
            const paintLots = [...new Set(w.lots.map(function(l) {
                if (_isSiteReworkPaintLot(l)) return '';
                return _paintLotYymmdd((l && (l.paintDate || l.paintLot)) || w.date || '');
            }).filter(function(v) { return v && v !== '-'; }))];
            const injLots = [...new Set(w.lots.map(function(l) {
                if (_isSiteReworkPaintLot(l)) return '';
                return String((l && l.lotNo) || '').trim();
            }).filter(Boolean))];
            return {
                paintLot: paintLots.join(', ') || _paintLotYymmdd(w.date || ''),
                injLot: injLots.join(', ') || (w.lotNo || '-')
            };
        }
        return {
            paintLot: _paintLotYymmdd(w.date || ''),
            injLot: String(w.lotNo || '').trim() || '-'
        };
    }

    function _lotsFromLaserWork(w) {
        if (Array.isArray(w.paintLots) && w.paintLots.length > 0) {
            const paintLots = [...new Set(w.paintLots.map(function(l) {
                return _paintLotYymmdd((l && (l.paintDate || l.paintLot)) || w.paintDate || w.date || '');
            }).filter(function(v) { return v && v !== '-'; }))];
            const injLots = [...new Set(w.paintLots.map(function(l) {
                return String((l && l.lotNo) || '').trim();
            }).filter(Boolean))];
            return {
                paintLot: paintLots.join(', ') || _paintLotYymmdd(w.paintDate || w.date || ''),
                injLot: injLots.join(', ') || String(w.paintLot || w.lotNo || '').trim() || '-'
            };
        }
        return {
            paintLot: _paintLotYymmdd(w.paintDate || w.residualPaintLot || w.date || ''),
            injLot: String(w.paintLot || w.lotNo || '').trim() || '-'
        };
    }

    function _buildAfterLaserFlowRows() {
        const laserWorks = _getLaserWorks();
        const laserInsps = Storage.getAll(DB.STORES.LASER_INSPECTIONS) || [];
        const paintWorks = _getPaintWorks();
        const drainMap = _buildAfterLaserDrainMap();

        const inspGoodMap = {};
        laserInsps.forEach(function(insp) {
            if (!insp.workLogId) return;
            const good = Math.max(0, (Number(insp.inspQty) || 0) - (Number(insp.failQty) || 0));
            inspGoodMap[insp.workLogId] = (inspGoodMap[insp.workLogId] || 0) + good;
        });

        let incomingRows = [];
        let outgoingRows = [];

        laserWorks.forEach(function(w) {
            if (_isResidualOnlyRecord(w)) return;
            const prodKey = `${w.carModel || ''}||${w.partName || ''}`;
            if (!drainMap[prodKey]) return;
            const lots = _lotsFromLaserWork(w);
            const date = _dateTime(w.date || '', w.endTime || w.startTime || '') || (w.date || '-');
            const base = {
                carModel: w.carModel || '-',
                partName: w.partName || '-',
                color: w.color || '-',
                date: date,
                paintLot: lots.paintLot,
                injLot: lots.injLot,
                // 이 재공품을 소진하는 도장 라인(레이져→도장-B 등) — 라인별 화면에서 걸러 쓰도록 표시
                drainLine: drainMap[prodKey],
                key: _productKey(w.carModel || '', w.partName || '', w.color || '')
            };
            if (w.isManualOut) {
                const qty = Number(w.quantity) || 0;
                if (qty <= 0) return;
                outgoingRows.push(Object.assign({}, base, {
                    qty: qty,
                    route: w.isWipLotAdjust ? 'LOT 보정' : '수동 출고',
                    note: w.note || w.machine || ''
                }));
                return;
            }
            const qty = (w.id && (w.id in inspGoodMap)) ? inspGoodMap[w.id] : (Number(w.quantity) || 0);
            if (qty <= 0) return;
            incomingRows.push(Object.assign({}, base, {
                qty: qty,
                route: w.isWipLotAdjust ? 'LOT 보정' : (w.isManual ? '수동 입고' : '레이져 완료'),
                note: w.machine || w.note || ''
            }));
        });

        paintWorks.forEach(function(w) {
            const prodKey = `${w.carModel || ''}||${w.partName || ''}`;
            const drainLine = drainMap[prodKey];
            if (!drainLine) return;
            if ((w.line || '').trim() !== drainLine) return;
            const qty = _paintingWipConsumptionQty(w);
            if (qty <= 0) return;
            const lots = _lotsFromPaintWork(w);
            outgoingRows.push({
                carModel: w.carModel || '-',
                partName: w.partName || '-',
                color: w.color || '-',
                date: _dateTime(w.date || '', w.endTime || w.startTime || '') || (w.date || '-'),
                qty: qty,
                paintLot: lots.paintLot,
                injLot: lots.injLot,
                route: '도장 투입',
                note: w.line || w.note || '',
                drainLine: drainLine,
                key: _productKey(w.carModel || '', w.partName || '', w.color || '')
            });
        });

        incomingRows = incomingRows.map(function(row) {
            const reset = _getAfterWipHistoryReset(row.carModel, row.partName, row.color);
            if (reset && _isBeforeHistoryReset(row.date, reset.historyResetAt)) {
                return Object.assign({}, row, { beforeReset: true });
            }
            return row;
        });
        outgoingRows = outgoingRows.map(function(row) {
            const reset = _getAfterWipHistoryReset(row.carModel, row.partName, row.color);
            if (reset && _isBeforeHistoryReset(row.date, reset.historyResetAt)) {
                return Object.assign({}, row, { beforeReset: true });
            }
            return row;
        });
        incomingRows.sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
        outgoingRows.sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
        return { incomingRows: incomingRows, outgoingRows: outgoingRows };
    }

    function _afterLaserFlowHistHtml(filter) {
        filter = filter || {};
        let { incomingRows, outgoingRows } = _buildAfterLaserFlowRows();
        incomingRows = (incomingRows || []).filter(function(r) {
            return _matchCarPartFilter(r, filter.car || '', filter.part || '')
                && _inFlowDateRange(r.date, filter.start, filter.end);
        });
        outgoingRows = (outgoingRows || []).filter(function(r) {
            return _matchCarPartFilter(r, filter.car || '', filter.part || '')
                && _inFlowDateRange(r.date, filter.start, filter.end);
        });
        const emptyRow = function(label, colSpan) {
            return `<tr><td colspan="${colSpan}" style="text-align:center;color:var(--text-muted);padding:18px;font-size:0.84rem;">${label}</td></tr>`;
        };
        // 입고/출고 표 — 글자수 맞춤 (품명·컬러 공백/깨짐 방지). fixed+% col 사용 금지
        const ioColgroup = '';
        const ioTableStyle = 'font-size:0.85rem;width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;';
        const thNowrap = 'white-space:nowrap;padding:8px 10px;';
        const rowHtml = function(r, kind) {
            const qtyColor = kind === 'in' ? 'var(--accent-green)' : 'var(--accent-blue)';
            const border = kind === 'in' ? 'var(--accent-green)' : 'var(--accent-blue)';
            const encKey = r.key || _productKey(r.carModel, r.partName, r.color || '');
            const routeLabel = r.beforeReset ? ((r.route || '-') + ' · 리셋 이전') : (r.route || '-');
            const rowOpacity = r.beforeReset ? 'opacity:0.72;' : '';
            const noteText = (r.note || '') + (r.beforeReset ? ' (리셋 이전 기록)' : '');
            return `<tr style="border-left:3px solid ${border};cursor:pointer;${rowOpacity}"
                        onclick="LaserWipModule.showWipDetail('${encKey}', event)"
                        onmouseover="this.style.background='rgba(139,92,246,0.06)'"
                        onmouseout="this.style.background=''">
                <td style="white-space:nowrap;padding:8px 10px;">${_esc(r.date || '-')}</td>
                <td style="white-space:nowrap;padding:8px 10px;"><strong>${_esc(r.carModel || '-')}</strong></td>
                <td style="white-space:nowrap;padding:8px 10px;">${_esc(r.partName || '-')}</td>
                <td style="white-space:nowrap;padding:8px 10px;">${_esc(r.color && r.color !== '-' ? r.color : '-')}</td>
                <td style="text-align:right;color:${qtyColor};font-weight:700;white-space:nowrap;padding:8px 10px;">${UIUtils.formatNumber(r.qty || 0)}</td>
                <td style="font-family:monospace;font-size:0.8rem;color:var(--accent-green);white-space:nowrap;padding:8px 10px;">${_esc(r.paintLot || '-')}</td>
                <td style="font-family:monospace;font-size:0.8rem;white-space:nowrap;padding:8px 10px;">${_esc(r.injLot || '-')}</td>
                <td style="font-size:0.78rem;color:var(--text-secondary);white-space:nowrap;padding:8px 10px;" title="${_esc(routeLabel)}">${_esc(routeLabel)}</td>
                <td style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;padding:8px 10px;" title="${_esc(noteText)}">${_esc(r.note || '')}${r.beforeReset ? ' <span style="color:#94a3b8;">(리셋 이전 기록)</span>' : ''}</td>
            </tr>`;
        };

        if (!incomingRows.length && !outgoingRows.length) {
            const ranged = !!(filter.start || filter.end);
            return `<p style="color:var(--text-muted);font-size:0.88rem;padding:24px;text-align:center;">
                ${(filter.car || filter.part || ranged) ? '검색 조건에 맞는 입출고 이력이 없습니다.' : '레이져 후 도장 공정이 있는 제품의 입출고 이력이 없습니다.'}
            </p>`;
        }

        const incomingBody = incomingRows.length
            ? incomingRows.map(function(r) { return rowHtml(r, 'in'); }).join('')
            : emptyRow('입고 내역이 없습니다.', 9);
        const outgoingBody = outgoingRows.length
            ? outgoingRows.map(function(r) { return rowHtml(r, 'out'); }).join('')
            : emptyRow('출고 내역이 없습니다.', 9);

        return `
            <div style="display:flex;flex-direction:column;gap:18px;padding:16px;">
                <div>
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                        <h4 style="margin:0;display:flex;align-items:center;gap:6px;font-size:0.95rem;">
                            <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-green);">input</span>
                            입고현황
                            <span style="font-size:0.75rem;color:var(--text-muted);font-weight:500;">(레이져 완료 · 수동입고)</span>
                        </h4>
                        <span style="font-size:0.75rem;color:var(--text-muted);">${incomingRows.length}건</span>
                    </div>
                    <div class="data-table-wrapper" style="overflow-x:auto;">
                        <table class="data-table" style="${ioTableStyle}">
                            ${ioColgroup}
                            <thead>
                                <tr>
                                    <th style="${thNowrap}">입고일</th>
                                    <th style="${thNowrap}">차종</th>
                                    <th style="${thNowrap}">품명</th>
                                    <th style="${thNowrap}">컬러</th>
                                    <th style="text-align:right;${thNowrap}">입고수량</th>
                                    <th style="${thNowrap}">도장 LOT</th>
                                    <th style="${thNowrap}">사출 LOT</th>
                                    <th style="${thNowrap}">경로</th>
                                    <th style="${thNowrap}">비고</th>
                                </tr>
                            </thead>
                            <tbody>${incomingBody}</tbody>
                        </table>
                    </div>
                </div>
                <div>
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                        <h4 style="margin:0;display:flex;align-items:center;gap:6px;font-size:0.95rem;">
                            <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-blue);">output</span>
                            출고현황
                            <span style="font-size:0.75rem;color:var(--text-muted);font-weight:500;">(외관검사 포장출고 · 수동출고)</span>
                        </h4>
                        <span style="font-size:0.75rem;color:var(--text-muted);">${outgoingRows.length}건</span>
                    </div>
                    <div class="data-table-wrapper" style="overflow-x:auto;">
                        <table class="data-table" style="${ioTableStyle}">
                            ${ioColgroup}
                            <thead>
                                <tr>
                                    <th style="${thNowrap}">출고일</th>
                                    <th style="${thNowrap}">차종</th>
                                    <th style="${thNowrap}">품명</th>
                                    <th style="${thNowrap}">컬러</th>
                                    <th style="text-align:right;${thNowrap}">출고수량</th>
                                    <th style="${thNowrap}">도장 LOT</th>
                                    <th style="${thNowrap}">사출 LOT</th>
                                    <th style="${thNowrap}">경로</th>
                                    <th style="${thNowrap}">비고</th>
                                </tr>
                            </thead>
                            <tbody>${outgoingBody}</tbody>
                        </table>
                    </div>
                </div>
            </div>`;
    }

    function _buildResidualFlowRows() {
        const laserWorks = _getLaserWorks();
        const _flowInspectedIds = _inspectedLaserWorkIds();
        const _flowPostMap = _inspectionPostingMap();
        let incomingRows = [];
        let outgoingRows = [];

        laserWorks.forEach(function(w) {
            if (!w || w.isResidualAuditOnly) return;
            const lots = _lotsFromLaserWork(w);
            const date = _dateTime(w.date || '', w.endTime || w.startTime || '') || (w.date || '-');
            const paintLot = w.residualPaintLot
                ? _normalizePaintLot(w.residualPaintLot)
                : lots.paintLot;
            const injLot = w.lotNo ? String(w.lotNo).trim() : lots.injLot;
            const base = {
                carModel: w.carModel || '-',
                partName: w.partName || '-',
                color: w.color || '-',
                date: date,
                paintLot: paintLot || '-',
                injLot: injLot || '-',
                key: _productKey(w.carModel || '', w.partName || '', w.color || ''),
                author: w.author || ''
            };

            if (w.isResidualManualOut) {
                const qty = Number(w.quantity) || 0;
                if (qty <= 0) return;
                if (w.isInspectionResidualOut) {
                    const pp = _packOutPosting(w, _flowPostMap);
                    if (pp.fromInspection) base.date = _isoLocalStamp(pp.createdAt) || base.date;
                }
                const planned = w.isInspectionResidualOut ? _normalizedResidualLots(w) : null;
                const route = w.isInspectionResidualOut ? '외관검사 포장출고'
                    : (w.isResidualStocktake ? '재고 실사'
                    : (w.isResidualLotAdjust ? 'LOT 보정' : '수동 출고'));
                const note = (w.isResidualStocktake && _stocktakeLotSummary(w))
                    ? (_stocktakeLotSummary(w) + (w.note ? ' · ' + w.note : ''))
                    : (w.note || w.machine || w.author || '');
                if (planned && planned.length) {
                    planned.forEach(function(lot) {
                        outgoingRows.push(Object.assign({}, base, {
                            qty: lot.qty,
                            paintLot: lot.unassigned ? 'LOT 미지정' : lot.paintLot,
                            injLot: lot.unassigned ? '-' : lot.injLot,
                            route: route,
                            note: note
                        }));
                    });
                    return;
                }
                outgoingRows.push(Object.assign({}, base, {
                    qty: qty,
                    route: route,
                    note: note
                }));
                return;
            }
            if (w.isResidualManualIn) {
                const qty = Number(w.quantity) || 0;
                if (qty <= 0) return;
                incomingRows.push(Object.assign({}, base, {
                    qty: qty,
                    route: w.isResidualStocktake ? '재고 실사' : (w.isResidualLotAdjust ? 'LOT 보정' : '수동 입고'),
                    note: (w.isResidualStocktake && _stocktakeLotSummary(w))
                        ? (_stocktakeLotSummary(w) + (w.note ? ' · ' + w.note : ''))
                        : (w.note || w.machine || w.author || '')
                }));
                return;
            }

            // 재공(후) 수기·일반 수동출고는 잔량 입출고에 포함하지 않음
            if (w.isManualOut || w.isManual) return;

            // 외관검사 전 작업일지는 아직 포장 전이므로 잔량 입출고에 포함하지 않는다.
            if (!_laserWorkInspected(w, _flowInspectedIds)) return;

            const goodQty = Number(w.inspectionGoodQty) || Number(w.completedQty) || Number(w.quantity) || 0;
            const packUnit = Number(w.packUnit) || 0;
            const resQty = _workNewResidualQty(w, goodQty, packUnit);
            const prevUsed = Math.max(0, Number(w.prevResidualQty) || 0);
            const wp = _workPosting(w, _flowPostMap);
            if (wp.fromInspection) base.date = _isoLocalStamp(wp.createdAt) || base.date;
            if (prevUsed > 0 && !w.residualPackOutRecorded) {
                outgoingRows.push(Object.assign({}, base, {
                    qty: prevUsed,
                    route: '외관검사 포장출고',
                    note: '잔량 사용'
                }));
            }
            if (resQty <= 0) return;
            incomingRows.push(Object.assign({}, base, {
                qty: resQty,
                route: '잔량 발생',
                note: w.machine || w.note || ''
            }));
        });

        incomingRows = incomingRows.map(function(row) {
            const reset = _getResidualHistoryReset(row.carModel, row.partName, row.color);
            if (reset && _isBeforeHistoryReset(row.date, reset.historyResetAt)) {
                return Object.assign({}, row, { beforeReset: true });
            }
            return row;
        });
        outgoingRows = outgoingRows.map(function(row) {
            const reset = _getResidualHistoryReset(row.carModel, row.partName, row.color);
            if (reset && _isBeforeHistoryReset(row.date, reset.historyResetAt)) {
                return Object.assign({}, row, { beforeReset: true });
            }
            return row;
        });
        incomingRows.sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
        outgoingRows.sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
        return { incomingRows: incomingRows, outgoingRows: outgoingRows };
    }

    function _residualFlowHistHtml(filter) {
        filter = filter || {};
        if (!filter.start) filter.start = _flowDefaultStart();
        if (!filter.end) filter.end = _flowDefaultEnd();
        let { incomingRows, outgoingRows } = _buildResidualFlowRows();
        incomingRows = (incomingRows || []).filter(function(r) {
            return _matchResidualType(r)
                && _matchCarPartFilter(r, filter.car || '', filter.part || '')
                && _inFlowDateRange(r.date, filter.start, filter.end);
        });
        outgoingRows = (outgoingRows || []).filter(function(r) {
            return _matchResidualType(r)
                && _matchCarPartFilter(r, filter.car || '', filter.part || '')
                && _inFlowDateRange(r.date, filter.start, filter.end);
        });
        const emptyRow = function(label, colSpan) {
            return `<tr><td colspan="${colSpan}" style="text-align:center;color:var(--text-muted);padding:18px;font-size:0.84rem;">${label}</td></tr>`;
        };
        const ioTableStyle = 'font-size:0.85rem;width:max-content;table-layout:auto;border-collapse:collapse;';
        const thNowrap = 'white-space:nowrap;padding:8px 10px;';
        const periodLabel = (filter.start || filter.end)
            ? `${_esc(filter.start || '')} ~ ${_esc(filter.end || '')}`
            : '';
        const rowHtml = function(r, kind) {
            const qtyColor = kind === 'in' ? 'var(--accent-orange,#f59e0b)' : 'var(--accent-blue)';
            const border = kind === 'in' ? 'var(--accent-orange,#f59e0b)' : 'var(--accent-blue)';
            const encKey = r.key || _productKey(r.carModel, r.partName, r.color || '');
            const routeLabel = r.beforeReset ? ((r.route || '-') + ' · 리셋 이전') : (r.route || '-');
            const rowOpacity = r.beforeReset ? 'opacity:0.72;' : '';
            const noteText = (r.note || '') + (r.beforeReset ? ' (리셋 이전 기록)' : '');
            return `<tr style="border-left:3px solid ${border};cursor:pointer;${rowOpacity}"
                        onclick="LaserWipModule.showResidualDetail('${encKey}', event)"
                        onmouseover="this.style.background='rgba(245,158,11,0.07)'"
                        onmouseout="this.style.background=''">
                <td style="white-space:nowrap;padding:8px 10px;">${_esc(r.date || '-')}</td>
                <td style="white-space:nowrap;padding:8px 10px;"><strong>${_esc(r.carModel || '-')}</strong></td>
                <td style="white-space:nowrap;padding:8px 10px;">${_esc(r.partName || '-')}</td>
                <td style="white-space:nowrap;padding:8px 10px;">${_esc(r.color && r.color !== '-' ? r.color : '-')}</td>
                <td style="text-align:right;color:${qtyColor};font-weight:700;white-space:nowrap;padding:8px 10px;">${UIUtils.formatNumber(r.qty || 0)}</td>
                <td style="font-family:monospace;font-size:0.8rem;color:var(--accent-green);white-space:nowrap;padding:8px 10px;">${_esc(r.paintLot || '-')}</td>
                <td style="font-family:monospace;font-size:0.8rem;white-space:nowrap;padding:8px 10px;">${_esc(r.injLot || '-')}</td>
                <td style="font-size:0.78rem;color:var(--text-secondary);white-space:nowrap;padding:8px 10px;" title="${_esc(routeLabel)}">${_esc(routeLabel)}</td>
                <td style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;padding:8px 10px;" title="${_esc(noteText)}">${_esc(r.note || '')}${r.beforeReset ? ' <span style="color:#94a3b8;">(리셋 이전 기록)</span>' : ''}</td>
            </tr>`;
        };

        if (!incomingRows.length && !outgoingRows.length) {
            return `<p style="color:var(--text-muted);font-size:0.88rem;padding:24px;text-align:center;">
                ${periodLabel ? periodLabel + ' 구간에 잔량 입출고 이력이 없습니다.' : '레이져 잔량 입출고 이력이 없습니다.'}
            </p>`;
        }

        const incomingBody = incomingRows.length
            ? incomingRows.map(function(r) { return rowHtml(r, 'in'); }).join('')
            : emptyRow('입고 내역이 없습니다.', 9);
        const outgoingBody = outgoingRows.length
            ? outgoingRows.map(function(r) { return rowHtml(r, 'out'); }).join('')
            : emptyRow('출고 내역이 없습니다.', 9);

        return `
            <div style="display:flex;flex-direction:column;gap:18px;padding:16px;">
                <div>
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
                        <h4 style="margin:0;display:flex;align-items:center;gap:6px;font-size:0.95rem;">
                            <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-orange,#f59e0b);">input</span>
                            입고현황
                            <span style="font-size:0.75rem;color:var(--text-muted);font-weight:500;">(잔량 발생 · 수동입고)</span>
                        </h4>
                        <span style="font-size:0.75rem;color:var(--text-muted);white-space:nowrap;">${periodLabel} · ${incomingRows.length}건</span>
                    </div>
                    <div class="data-table-wrapper" style="overflow-x:auto;">
                        <table class="data-table data-table--content" style="${ioTableStyle}">
                            <thead>
                                <tr>
                                    <th style="${thNowrap}">입고일</th>
                                    <th style="${thNowrap}">차종</th>
                                    <th style="${thNowrap}">품명</th>
                                    <th style="${thNowrap}">컬러</th>
                                    <th style="text-align:right;${thNowrap}">입고수량</th>
                                    <th style="${thNowrap}">도장 LOT</th>
                                    <th style="${thNowrap}">사출 LOT</th>
                                    <th style="${thNowrap}">경로</th>
                                    <th style="${thNowrap}">비고</th>
                                </tr>
                            </thead>
                            <tbody>${incomingBody}</tbody>
                        </table>
                    </div>
                </div>
                <div>
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
                        <h4 style="margin:0;display:flex;align-items:center;gap:6px;font-size:0.95rem;">
                            <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-blue);">output</span>
                            출고현황
                            <span style="font-size:0.75rem;color:var(--text-muted);font-weight:500;">(외관검사 포장출고 · 수동출고 · LOT 보정)</span>
                        </h4>
                        <span style="font-size:0.75rem;color:var(--text-muted);white-space:nowrap;">${periodLabel} · ${outgoingRows.length}건</span>
                    </div>
                    <div class="data-table-wrapper" style="overflow-x:auto;">
                        <table class="data-table data-table--content" style="${ioTableStyle}">
                            <thead>
                                <tr>
                                    <th style="${thNowrap}">출고일</th>
                                    <th style="${thNowrap}">차종</th>
                                    <th style="${thNowrap}">품명</th>
                                    <th style="${thNowrap}">컬러</th>
                                    <th style="text-align:right;${thNowrap}">출고수량</th>
                                    <th style="${thNowrap}">도장 LOT</th>
                                    <th style="${thNowrap}">사출 LOT</th>
                                    <th style="${thNowrap}">경로</th>
                                    <th style="${thNowrap}">비고</th>
                                </tr>
                            </thead>
                            <tbody>${outgoingBody}</tbody>
                        </table>
                    </div>
                </div>
            </div>`;
    }

    function _afterLaserRow(r) {
        const wip = r.wip;
        const displayWip = Math.max(0, Number(wip) || 0);
        const excessWip = wip < 0 ? Math.abs(Number(wip) || 0) : 0;
        const wipColor = wip > 0 ? 'var(--accent-green)' : (wip < 0 ? 'var(--accent-red)' : 'var(--text-muted)');
        let statusBadge;
        if (wip > 0) {
            statusBadge = `<span style="display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:12px;font-size:0.75rem;font-weight:600;background:rgba(34,197,94,0.12);color:var(--accent-green);">
                <span class="material-symbols-outlined" style="font-size:0.85rem;">hourglass_empty</span> 도장 투입 대기
            </span>`;
        } else if (excessWip > 0) {
            statusBadge = `<span style="display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:12px;font-size:0.75rem;font-weight:600;background:rgba(239,68,68,0.12);color:var(--accent-red);">
                <span class="material-symbols-outlined" style="font-size:0.85rem;">error</span> 출고 초과 ${excessWip.toLocaleString('ko-KR')}
            </span>`;
        } else {
            statusBadge = `<span style="display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:12px;font-size:0.75rem;font-weight:600;background:var(--bg-secondary);color:var(--text-muted);">
                <span class="material-symbols-outlined" style="font-size:0.85rem;">check_circle</span> 소진완료
            </span>`;
        }
        const rowBg = wip > 0 ? '' : (wip < 0 ? 'background:rgba(239,68,68,0.04);' : 'background:var(--bg-secondary);opacity:0.7;');
        const encKey = _productKey(r.carModel || '', r.partName || '', r.color || '');
        return `<tr style="border-bottom:1px solid var(--border-color);${rowBg}cursor:pointer;"
                    onclick="LaserWipModule.showWipDetail('${encKey}', event)"
                    onmouseover="this.style.background='rgba(139,92,246,0.07)'"
                    onmouseout="this.style.background='${wip > 0 ? '' : (wip < 0 ? 'rgba(239,68,68,0.04)' : 'var(--bg-secondary)')}'">
            <td style="padding:10px 14px;font-weight:600;">${r.carModel || '-'}</td>
            <td style="padding:10px 14px;">${r.partName || '-'}</td>
            <td style="padding:10px 14px;">
                ${r.color ? `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:10px;background:var(--bg-secondary);font-size:0.82rem;">${r.color}</span>` : '-'}
            </td>
            <td style="padding:10px 14px;">${_listCell(r.laserDates)}</td>
            <td style="padding:10px 14px;">${_listCell(r.paintDates)}</td>
            <td style="padding:10px 14px;">${_listCell(r.injectionLots)}</td>
            <td style="padding:10px 14px;text-align:right;font-weight:600;color:var(--accent-purple);">${UIUtils.formatNumber(r.laserQty)}</td>
            <td style="padding:10px 14px;text-align:right;font-weight:600;color:var(--accent-blue);">${UIUtils.formatNumber(r.paintBQty)}</td>
            <td style="padding:10px 14px;text-align:right;font-size:1rem;font-weight:700;color:${wipColor};">${displayWip.toLocaleString('ko-KR')}</td>
            <td style="padding:10px 14px;text-align:center;">${statusBadge}</td>
        </tr>`;
    }

    // ── 공정명 정규화 ────────────────────────────────────────────────────
    function _normProc(v) {
        const s = (v || '').trim();
        if (/^도장.?A$/i.test(s)) return '도장-A';
        if (/^도장.?B$/i.test(s)) return '도장-B';
        if (/^레이[져저]$/i.test(s)) return '레이져';
        return s;
    }

    function _productProcessSeq(p) {
        return ['process1', 'process2', 'process3', 'process4']
            .map(k => _normProc(p[k] || ''))
            .filter(Boolean);
    }

    function _hasLaserProcess(p) {
        return _productProcessSeq(p).includes('레이져');
    }

    function _getProcessAfterLaser(p) {
        const seq = _productProcessSeq(p);
        const idx = seq.findIndex(v => v === '레이져');
        if (idx < 0 || idx === seq.length - 1) return '';
        return seq[idx + 1];
    }

    // 레이져 후 재공품(도장-B 투입 대기): T1xx LENS / T1xx PARK / P702 Lens 등
    function _isAfterLaserWipProduct(p) {
        return _getProcessAfterLaser(p) === '도장-B';
    }

    // 차종+품명 기준으로 "레이져 → 도장-B 재공품"인지 판정.
    // 이런 제품은 포장 공정이 없어 레이져 잔량이 존재할 수 없다(잔량 현황·검사 포장 카드에서 제외).
    function _isResidualExemptProduct(carModel, partName) {
        const list = _findProductsForPart(carModel, partName);
        return list.length > 0 && list.some(_isAfterLaserWipProduct);
    }

    // 도장-A(BK) → 레이저 → 도장-B(CLEAR) 제품: 공정별 컬러(BK/CLEAR)를 제품 마스터 color(BK+CLEAR)로 통합 집계
    function _findProductsForPart(carModel, partName) {
        const car = String(carModel || '').trim();
        const part = String(partName || '').trim();
        return (Storage.getAll(DB.STORES.PRODUCTS) || []).filter(function(p) {
            return String(p.carModel || '').trim() === car && String(p.partName || '').trim() === part;
        });
    }

    function _isDualCoatLaserProduct(prod) {
        if (!prod) return false;
        const seq = _productProcessSeq(prod);
        // 레이저 앞뒤에 도장 공정이 모두 있으면 2도 제품이다.
        // 도장-A → 레이저 → 도장-B 뿐 아니라 도장-B → 레이저 → 도장-B(예: P702 PRND Lens)도 포함한다.
        const iL = seq.indexOf('도장-A') >= 0 || seq.indexOf('도장-B') >= 0 ? seq.indexOf('레이져') : -1;
        if (iL < 0) return false;
        const isPaint = function(v) { return v === '도장-A' || v === '도장-B'; };
        return seq.slice(0, iL).some(isPaint) && seq.slice(iL + 1).some(isPaint);
    }

    function _resolveWipColorKey(carModel, partName, recordColor) {
        const rc = String(recordColor || '').trim();
        const products = _findProductsForPart(carModel, partName);
        if (!products.length) return rc;

        const byExact = products.find(function(p) { return String(p.color || '').trim() === rc; });
        const dual = products.find(_isDualCoatLaserProduct);
        const prod = byExact || dual || products[0];

        if (_isDualCoatLaserProduct(prod) && prod.color) {
            // 2도(도장-A → 레이저 → 도장-B) 제품: 레이저 공정까지는 1도 컬러(BK)로만 관리한다.
            // CLEAR는 도장-B 작업 이후 완제품에서 마스터 컬러(BK+CLEAR)로 합쳐진다.
            const master = String(prod.color).trim();
            const stageColor = master.indexOf('+') >= 0 ? master.split('+')[0].trim() : master;
            // 같은 품명에 1도 컬러만 가진 별도 제품(예: 단독 BK)이 있으면 섞이지 않게 마스터 컬러를 유지한다.
            const clash = !!stageColor && products.some(function(p) {
                return p !== prod && !_isDualCoatLaserProduct(p) && String(p.color || '').trim() === stageColor;
            });
            const canonical = (stageColor && !clash) ? stageColor : master;
            const aliases = new Set([master, canonical]);
            master.split('+').forEach(function(t) { t = t.trim(); if (t && !clash) aliases.add(t); });
            if (prod.paintColorA) aliases.add(String(prod.paintColorA).trim());
            if (prod.paintColorB) aliases.add(String(prod.paintColorB).trim());
            if (!rc || aliases.has(rc)) return canonical;
        }
        return rc || String(prod.color || '').trim();
    }

    function _wipColorDisplayHtml(carModel, partName, canonicalColor) {
        const cc = String(canonicalColor || '').trim();
        const products = _findProductsForPart(carModel, partName);
        const prod = products.find(function(p) { return String(p.color || '').trim() === cc; })
            || products.find(_isDualCoatLaserProduct) || products[0];
        if (!prod || !_isDualCoatLaserProduct(prod)) {
            return cc ? _esc(cc) : '';
        }
        const a = String(prod.paintColorA || '').trim();
        const b = String(prod.paintColorB || '').trim();
        const main = _esc(cc || prod.color || '-');
        if (a && b && a !== b) {
            return `${main}<div style="font-size:0.62rem;color:var(--text-muted);margin-top:1px;white-space:nowrap;">A:${_esc(a)} · B:${_esc(b)}</div>`;
        }
        return main;
    }

    // 레이져 잔량 대상: 제조공정에 레이져가 포함된 전체 제품
    // T1xx LENS/PARK처럼 다음 공정이 도장-B인 제품도 실제 레이져 잔량이 발생하므로 포함한다.
    function _getResidualProducts() {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const residualKeys = new Set();

        // 기존 잔량·수기조정 이력이 있는 제품은 제품 마스터의 공정 설정이 바뀌거나
        // 일시적으로 비어도 등록 목록에서 갑자기 사라지지 않게 유지한다.
        (_getLaserWorks()).forEach(function(w) {
            const packUnit = _num(w.packUnit);
            const goodQty = _num(w.inspectionGoodQty) || _num(w.completedQty) || _num(w.quantity);
            const hasCalculatedResidual = packUnit > 0 && goodQty % packUnit > 0;
            if (!w.isResidualManualIn && !w.isResidualManualOut &&
                !w.isResidualLotAdjust && !_num(w.laserResidualQty) && !hasCalculatedResidual) return;
            residualKeys.add(`${w.carModel || ''}||${w.partName || ''}||${w.color || ''}`);
        });

        return products.filter(function(p) {
            // 레이져 → 도장-B 재공품은 포장이 없어 레이져 잔량 대상에서 제외한다.
            if (_isAfterLaserWipProduct(p)) return false;
            if (_hasLaserProcess(p)) return true;
            return residualKeys.has(`${p.carModel || ''}||${p.partName || ''}||${p.color || ''}`);
        });
    }

    // ── 레이져 직후 공정이 도장(A/B)인 제품 맵 구성 ─────────────────────
    // 반환: { 'carModel||partName': '도장-A' | '도장-B' }
    function _buildAfterLaserDrainMap() {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const map = {};
        products.forEach(p => {
            const seq = ['process1','process2','process3','process4']
                .map(k => _normProc(p[k] || '')).filter(Boolean);
            const idxLaser = seq.findIndex(v => v === '레이져');
            if (idxLaser < 0 || idxLaser === seq.length - 1) return;
            const next = seq[idxLaser + 1];
            if (next === '도장-A' || next === '도장-B') {
                map[`${p.carModel||''}||${p.partName||''}`] = next;
            }
        });
        return map;
    }

    // ── 레이져 후 WIP 계산 ────────────────────────────────────────────────
    // laserQty / paintBQty = 전체 이력 합계(기록 유지).
    // wip(현재 재공) = 이력만 리셋이 있으면 스냅샷+이후 입출고, 없으면 laserQty-paintBQty.
    function _calcWip(opts) {
        opts = opts || {};
        const ignoreHistoryReset = !!opts.ignoreHistoryReset;
        const laserWorks = _getLaserWorks();
        const laserInsps = Storage.getAll(DB.STORES.LASER_INSPECTIONS) || [];
        const paintWorks = _getPaintWorks();
        const drainMap   = _buildAfterLaserDrainMap();

        // workLogId → 검사 양품수 (inspQty - failQty)
        const inspGoodMap = {};
        laserInsps.forEach(function(insp) {
            if (!insp.workLogId) return;
            const good = Math.max(0, (Number(insp.inspQty) || 0) - (Number(insp.failQty) || 0));
            inspGoodMap[insp.workLogId] = (inspGoodMap[insp.workLogId] || 0) + good;
        });

        const laserMap = {};

        function _wipBucketKey(carModel, partName, recordColor) {
            const canon = _resolveWipColorKey(carModel, partName, recordColor);
            return `${carModel || ''}||${partName || ''}||${canon}`;
        }

        laserWorks.forEach(w => {
            // 레이져 잔량 수기/보정 기록은 후재공 집계에 넣지 않는다 (잔량 탭 전용)
            if (_isResidualOnlyRecord(w)) return;
            const prodKey = `${w.carModel||''}||${w.partName||''}`;
            if (!drainMap[prodKey]) return; // 레이져→도장 구조 아닌 제품 제외
            const canonColor = _resolveWipColorKey(w.carModel, w.partName, w.color);
            const key = _wipBucketKey(w.carModel, w.partName, w.color);
            if (!laserMap[key]) laserMap[key] = {
                carModel: w.carModel||'', partName: w.partName||'', color: canonColor,
                laserQty: 0, paintBQty: 0, drainLine: drainMap[prodKey],
                laserDates: [], paintDates: [], injectionLots: []
            };
            if (w.isManualOut) {
                laserMap[key].paintBQty += Number(w.quantity) || 0;
            } else {
                // 검사 양품수 우선 사용, 검사 기록 없으면 작업수량 fallback
                const goodQty = (w.id && (w.id in inspGoodMap))
                    ? inspGoodMap[w.id]
                    : Number(w.quantity) || 0;
                laserMap[key].laserQty += goodQty;
                laserMap[key].laserDates.push(_dateTime(w.date || '', w.startTime || w.endTime || ''));
                if (Array.isArray(w.paintLots) && w.paintLots.length > 0) {
                    w.paintLots.forEach(lot => {
                        laserMap[key].paintDates.push(lot && lot.paintDate ? lot.paintDate : '');
                        laserMap[key].injectionLots.push(lot && lot.lotNo ? lot.lotNo : '');
                    });
                } else {
                    laserMap[key].paintDates.push(w.paintDate || '');
                    laserMap[key].injectionLots.push(w.paintLot || w.lotNo || '');
                }
            }
        });

        paintWorks.forEach(w => {
            const prodKey   = `${w.carModel||''}||${w.partName||''}`;
            const drainLine = drainMap[prodKey];
            if (!drainLine) return;
            if ((w.line||'').trim() !== drainLine) return; // 해당 제품의 drain 공정과 일치하는 것만
            const key = _wipBucketKey(w.carModel, w.partName, w.color);
            if (!laserMap[key]) return;
            laserMap[key].paintBQty += _paintingWipConsumptionQty(w);
        });

        return Object.values(laserMap)
            .map(r => {
                const rawWip = r.laserQty - r.paintBQty;
                const histReset = ignoreHistoryReset
                    ? null
                    : _getAfterWipHistoryReset(r.carModel, r.partName, r.color || '');
                const historyResetApplied = !!(histReset && histReset.historyOnly && histReset.historyResetAt);
                // 현재 재공 = 보관 LOT 합 (이력 이벤트 FIFO 재생). 상세 상단·LOT 표와 동일.
                const lotRowsAll = _calcWipLotDetail(r.carModel, r.partName, r.color || '', opts);
                let wip = _wipQtyFromLotRows(lotRowsAll);
                let paintLotSummary = '-';
                let unassignedQty = 0;
                if (wip > 0) {
                    const lotRows = lotRowsAll.filter(function(l) { return (Number(l.balance) || 0) > 0; });
                    const labels = [];
                    lotRows.forEach(function(l) {
                        if (_isUnassignedPaintLot(l.paintLot) || _isUnassignedInjLot(l.lotNo)) {
                            unassignedQty += Math.max(0, Number(l.balance) || 0);
                        } else {
                            labels.push(l.paintLot);
                        }
                    });
                    // LOT 행이 없으면 재공 전량을 미지정으로 본다
                    if (!lotRows.length) unassignedQty = Math.max(0, wip);
                    paintLotSummary = unassignedQty > 0 && !labels.length
                        ? 'LOT 미지정'
                        : _paintLotSummaryText(labels.concat(unassignedQty > 0 ? ['LOT 미지정'] : []));
                }
                if (paintLotSummary === '-' && !historyResetApplied) {
                    paintLotSummary = _paintLotSummaryText(r.paintDates || []);
                }
                return Object.assign({}, r, {
                    wip: wip,
                    rawWip: rawWip,
                    historyResetApplied: historyResetApplied,
                    paintLotSummary: paintLotSummary,
                    unassignedQty: unassignedQty,
                    unmatched: Math.max(0, Number(lotRowsAll.unmatched) || 0)
                });
            })
            .filter(r => r.laserQty > 0)
            .sort((a, b) => {
                const cm = (a.carModel||'').localeCompare(b.carModel||'');
                return cm !== 0 ? cm : (a.partName||'').localeCompare(b.partName||'');
            });
    }

    // ── 외부 공개 API ─────────────────────────────────────────────────────

    /**
     * 차종+품명+컬러 기준 레이져 후 재공 재고 조회
     * production-plan.js 도장-B 모달에서 호출용
     */
    function getWipStock(carModel, partName, color, precalcRows) {
        // color가 있으면 해당 컬러만, 없으면 차종+품명 합산
        // precalcRows: 여러 품목을 한 번에 조회할 때 _calcWip() 결과를 재사용 (반복 재계산 방지)
        return (Array.isArray(precalcRows) ? precalcRows : _calcWip())
            .filter(r => {
                const cmOk = !carModel || r.carModel === carModel;
                const pnOk = !partName || r.partName === partName;
                const clOk = !color || _wipColorMatches(r.carModel, r.partName, r.color, color);
                return cmOk && pnOk && clOk;
            })
            .reduce((s, r) => s + Math.max(0, r.wip), 0);
    }

    /**
     * 레이져 후 재공 LOT 잔량 (도장 LOT / 사출 LOT / 수량)
     * 생산계획 도장-B 모달 LOT 구분 표시용
     */
    function getWipLotDetail(carModel, partName, color) {
        const rows = _calcWip().filter(function(r) {
            const cmOk = !carModel || r.carModel === carModel;
            const pnOk = !partName || r.partName === partName;
            const clOk = !color || _wipColorMatches(r.carModel, r.partName, r.color, color);
            return cmOk && pnOk && clOk && (Number(r.wip) || 0) > 0;
        });
        const lots = [];
        rows.forEach(function(r) {
            _calcWipLotDetail(r.carModel, r.partName, r.color || '').forEach(function(l) {
                const bal = Math.max(0, Number(l.balance) || 0);
                if (bal <= 0) return;
                lots.push({
                    carModel: r.carModel || '',
                    partName: r.partName || '',
                    color: r.color || '',
                    paintLot: l.paintLot || '-',
                    lotNo: l.lotNo || '-',
                    balance: bal
                });
            });
        });
        return lots.sort(function(a, b) {
            return String(a.paintLot).localeCompare(String(b.paintLot))
                || String(a.lotNo).localeCompare(String(b.lotNo));
        });
    }

    function refresh() {
        _repairCorruptedLaserWorkRecords().then(function(repaired) {
            return Promise.all([
                _ensureAfterWipHistoryResetsLoaded(true),
                _ensureResidualHistoryResetsLoaded(true),
                _ensureAfterWipUnmatchedLoaded(true),
                _ensureResidualUnmatchedLoaded(true)
            ]).then(function() {
                _renderTabContent();
                _syncResidualStocktakeHistWindow();
                if (repaired > 0) {
                    UIUtils.toast('손상된 레이저 기록 ' + repaired + '건을 자동 복구했습니다.', 'success');
                } else {
                    UIUtils.toast('재공품 현황을 새로고침했습니다.', 'info');
                }
            });
        });
    }

    function openManualInput() {
        if (!_canEditWip()) {
            UIUtils.toast('관리자·레이져운영자만 레이져 대기품 수량을 수정할 수 있습니다.', 'warning');
            return;
        }
        if (typeof LaserStandbyModule === 'undefined' || typeof LaserStandbyModule.openStandbyInModal !== 'function') {
            UIUtils.toast('레이져 대기품 수동입고 화면을 열 수 없습니다.', 'warning');
            return;
        }
        LaserStandbyModule.openStandbyInModal();
    }

    // ── 레이져 후 재공품 수기 등록 ──────────────────────────────────────

    function _getPaintBProducts() {
        return (Storage.getAll(DB.STORES.PRODUCTS) || []).filter(p => {
            const next = _getProcessAfterLaser(p);
            return next === '도장-A' || next === '도장-B';
        });
    }

    function openAfterLaserInput(prefill) {
        const products  = _getPaintBProducts();
        const carModels = [...new Set(products.map(p => p.carModel).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const today     = new Date().toISOString().slice(0, 10);
        const fg = (flex) => `class="form-group" style="flex:${flex};margin-bottom:0;min-width:0;"`;

        UIUtils.showModal('레이져 후 재공품 수기 등록', `
            <div style="background:rgba(139,92,246,0.06);border:1px solid rgba(139,92,246,0.15);border-radius:8px;padding:10px 14px;margin-bottom:12px;font-size:0.82rem;color:var(--text-secondary);">
                <span class="material-symbols-outlined" style="font-size:0.85rem;vertical-align:middle;">info</span>
                레이져 완료 수량을 수기로 등록합니다. 도장-B 공정이 있는 제품만 선택 가능합니다.
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:10px 10px;align-items:flex-end;">
                <div ${fg('0 1 148px')}>
                    <label class="form-label">날짜</label>
                    <input type="date" class="form-input" id="lwAfterDate" value="${today}">
                </div>
                <div ${fg('1 1 88px')}>
                    <label class="form-label">차종</label>
                    <select class="form-select" id="lwAfterCarModel" onchange="LaserWipModule.onAfterCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(m => `<option value="${m}">${m}</option>`).join('')}
                    </select>
                </div>
                <div ${fg('1.6 1 140px')}>
                    <label class="form-label">품명</label>
                    <select class="form-select" id="lwAfterPartName" onchange="LaserWipModule.onAfterPartChange()">
                        <option value="">-- 품명 선택 --</option>
                    </select>
                </div>
                <div ${fg('1.2 1 110px')}>
                    <label class="form-label">컬러</label>
                    <select class="form-select" id="lwAfterColor">
                        <option value="">-- 컬러 선택 --</option>
                    </select>
                </div>
                <div ${fg('0 1 108px')}>
                    <label class="form-label">사출 LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwAfterInjectionLot" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div ${fg('0 1 120px')}>
                    <label class="form-label">도장 작업LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwAfterPaintDate" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div ${fg('0 1 118px')}>
                    <label class="form-label">수량 (EA) <span style="color:var(--accent-red);">*</span></label>
                    <input type="number" class="form-input" id="lwAfterQty" min="1" placeholder="0">
                </div>
                <div ${fg('2 1 160px')}>
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="lwAfterNote" placeholder="수기등록">
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveAfterLaserInput()">등록</button>
        `, 'min(720px, calc(100vw - 32px))');
        _applyPrefillSelects(prefill, 'lwAfterCarModel', 'lwAfterPartName', 'lwAfterColor', onAfterCarChange, onAfterPartChange);
    }

    function onAfterCarChange() {
        const carModel  = (document.getElementById('lwAfterCarModel')  || {}).value || '';
        const products  = _getPaintBProducts().filter(p => !carModel || p.carModel === carModel);
        const partNames = [...new Set(products.map(p => p.partName).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const sel = document.getElementById('lwAfterPartName');
        if (sel) sel.innerHTML = '<option value="">-- 품명 선택 --</option>' + partNames.map(n => `<option value="${n}">${n}</option>`).join('');
        const colSel = document.getElementById('lwAfterColor');
        if (colSel) colSel.innerHTML = '<option value="">-- 컬러 선택 --</option>';

        // LOT 필드 초기화
        const injLotEl = document.getElementById('lwAfterInjectionLot');
        const paintDateEl = document.getElementById('lwAfterPaintDate');
        if (injLotEl) injLotEl.value = '';
        if (paintDateEl) paintDateEl.value = '';
    }

    function onAfterPartChange() {
        const carModel = (document.getElementById('lwAfterCarModel')  || {}).value || '';
        const partName = (document.getElementById('lwAfterPartName') || {}).value || '';
        const products = _getPaintBProducts().filter(p =>
            (!carModel || p.carModel === carModel) && (!partName || p.partName === partName)
        );
        const colors = [...new Set(products.map(p => p.color).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const sel = document.getElementById('lwAfterColor');
        if (sel) sel.innerHTML = '<option value="">-- 컬러 선택 --</option>' + colors.map(c => `<option value="${c}">${c}</option>`).join('');

        // 기존 작업 실적이 있으면 참고용으로 최근 LOT 1건만 자동 채워준다(직접 수정 가능).
        // 필드가 YYMMDD 단일 입력으로 필수화되어 여러 값을 콤마로 채우지 않는다.
        // 실적이 없어도 도장 생산과 무관하게 사용자가 직접 입력할 수 있어야 하므로 비워둔다.
        const wip = _calcWip().find(r => r.carModel === carModel && r.partName === partName);
        const injLotEl = document.getElementById('lwAfterInjectionLot');
        const paintDateEl = document.getElementById('lwAfterPaintDate');
        const injLots = wip ? (Array.isArray(wip.injectionLots) ? wip.injectionLots : []).filter(Boolean) : [];
        const paintDates = wip ? (Array.isArray(wip.paintDates) ? wip.paintDates : []).filter(Boolean) : [];
        if (injLotEl) injLotEl.value = injLots.length > 0 ? _normalizePaintLot(injLots[injLots.length - 1]).replace('-', '') : '';
        if (paintDateEl) paintDateEl.value = paintDates.length > 0 ? _normalizePaintLot(paintDates[paintDates.length - 1]).replace('-', '') : '';
    }

    async function saveAfterLaserInput() {
        const date     = (document.getElementById('lwAfterDate')     || {}).value || '';
        const carModel = (document.getElementById('lwAfterCarModel') || {}).value || '';
        const partName = (document.getElementById('lwAfterPartName') || {}).value || '';
        const color    = (document.getElementById('lwAfterColor')    || {}).value || '';
        const quantity = parseInt((document.getElementById('lwAfterQty')  || {}).value || '0', 10);
        const note     = ((document.getElementById('lwAfterNote') || {}).value || '').trim() || '수기등록';
        const injectionLot = ((document.getElementById('lwAfterInjectionLot') || {}).value || '').trim();
        const paintDate = ((document.getElementById('lwAfterPaintDate') || {}).value || '').trim();

        if (!date || !carModel || !partName || !quantity || quantity <= 0) {
            UIUtils.toast('날짜, 차종, 품명, 수량(1 이상)은 필수입니다.', 'warning');
            return;
        }
        const colorCheck = _assertMasterColor(carModel, partName, color);
        if (!colorCheck.ok) {
            UIUtils.toast(colorCheck.message, 'warning');
            return;
        }
        // ✓ 사출 LOT, 도장 작업LOT은 도장 생산 실적과 무관하게 직접 입력 가능하되 필수값이며 YYMMDD 형식이어야 한다.
        if (!injectionLot) {
            UIUtils.toast('사출 LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwAfterInjectionLot')?.focus();
            return;
        }
        const injLotErr = _lotValidationMessage(injectionLot);
        if (injLotErr) {
            UIUtils.toast('사출 LOT: ' + injLotErr, 'warning');
            document.getElementById('lwAfterInjectionLot')?.focus();
            return;
        }
        if (!paintDate) {
            UIUtils.toast('도장 작업LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwAfterPaintDate')?.focus();
            return;
        }
        const paintLotErr = _lotValidationMessage(paintDate);
        if (paintLotErr) {
            UIUtils.toast('도장 작업LOT: ' + paintLotErr, 'warning');
            document.getElementById('lwAfterPaintDate')?.focus();
            return;
        }

        const record = { date, carModel, partName, color: colorCheck.color, quantity, machine: '', note, isManual: true, lotNo: injectionLot, paintDate: _normalizePaintLot(paintDate) === '-' ? paintDate : _normalizePaintLot(paintDate), author: _currentUserName() };

        try {
            await Storage.add(STORE_LASER, record);
        } catch (e) {
            console.error('레이져 후 재공품 수기 등록 실패:', e);
            UIUtils.toast('저장 중 오류가 발생했습니다: ' + (e && e.message ? e.message : '알 수 없는 오류'), 'error');
            return;
        }
        UIUtils.closeModal();
        UIUtils.toast(`레이져 후 재공품 수기 등록 완료 — ${partName} ${quantity}EA`, 'success');
        refresh();
    }

    // ── 레이져 후 재공품 출고 ───────────────────────────────────────────

    function openAfterLaserOut(prefill) {
        const rows      = _calcWip().filter(r => r.wip > 0);
        const carModels = [...new Set(rows.map(r => r.carModel).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const today     = new Date().toISOString().slice(0, 10);

        UIUtils.showModal('레이져 후 재공품 출고', `
            <div style="background:rgba(239,68,68,0.06);border:1px solid rgba(239,68,68,0.18);border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:0.82rem;color:var(--accent-red);display:flex;gap:6px;">
                <span class="material-symbols-outlined" style="font-size:1rem;flex-shrink:0;">arrow_upward</span>
                레이져 완료 재공품을 도장-B 투입 전에 수동으로 출고 처리합니다.
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">날짜</label>
                    <input type="date" class="form-input" id="lwOutDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">차종</label>
                    <select class="form-select" id="lwOutCarModel" onchange="LaserWipModule.onOutCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(m => `<option value="${m}">${m}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">품명</label>
                    <select class="form-select" id="lwOutPartName" onchange="LaserWipModule.onOutPartChange()">
                        <option value="">-- 품명 선택 --</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">컬러</label>
                    <select class="form-select" id="lwOutColor">
                        <option value="">-- 컬러 선택 --</option>
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">사출 LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwOutInjectionLot" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
                <div class="form-group">
                    <label class="form-label">도장 작업LOT <span style="color:var(--accent-red);">*</span></label>
                    <input type="text" class="form-input" id="lwOutPaintDate" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserWipModule._validateLotFormat(this)" onblur="LaserWipModule._checkLotFormat(this)">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">출고 수량 (EA) <span style="color:var(--accent-red);">*</span></label>
                    <input type="number" class="form-input" id="lwOutQty" min="1" placeholder="0">
                </div>
                <div class="form-group">
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="lwOutNote" placeholder="수기 출고">
                </div>
            </div>
            <div id="lwOutStockInfo" style="font-size:0.82rem;color:var(--text-muted);margin-top:4px;"></div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" style="background:var(--accent-red);border-color:var(--accent-red);"
                onclick="LaserWipModule.saveAfterLaserOut()">출고 등록</button>
        `, 'lg');
        _applyPrefillSelects(prefill, 'lwOutCarModel', 'lwOutPartName', 'lwOutColor', onOutCarChange, onOutPartChange);
    }

    function onOutCarChange() {
        const carModel = (document.getElementById('lwOutCarModel') || {}).value || '';
        const rows     = _calcWip().filter(r => r.wip > 0 && (!carModel || r.carModel === carModel));
        const partNames = [...new Set(rows.map(r => r.partName).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const sel = document.getElementById('lwOutPartName');
        if (sel) sel.innerHTML = '<option value="">-- 품명 선택 --</option>' + partNames.map(n => `<option value="${n}">${n}</option>`).join('');
        const colSel = document.getElementById('lwOutColor');
        if (colSel) colSel.innerHTML = '<option value="">-- 컬러 선택 --</option>';
        const info = document.getElementById('lwOutStockInfo');
        if (info) info.textContent = '';

        // LOT 필드 초기화
        const injLotEl = document.getElementById('lwOutInjectionLot');
        const paintDateEl = document.getElementById('lwOutPaintDate');
        if (injLotEl) injLotEl.value = '';
        if (paintDateEl) paintDateEl.value = '';
    }

    function onOutPartChange() {
        const carModel = (document.getElementById('lwOutCarModel') || {}).value || '';
        const partName = (document.getElementById('lwOutPartName') || {}).value || '';
        const rows     = _calcWip().filter(r => r.wip > 0 && (!carModel || r.carModel === carModel) && (!partName || r.partName === partName));
        const colors   = [...new Set(rows.map(r => r.color).filter(Boolean))].sort((a,b) => String(a).localeCompare(String(b), 'ko'));
        const sel = document.getElementById('lwOutColor');
        if (sel) sel.innerHTML = '<option value="">-- 컬러 선택 --</option>' + colors.map(c => `<option value="${c}">${c}</option>`).join('');
        const match = rows.find(r => r.partName === partName);
        const info  = document.getElementById('lwOutStockInfo');
        if (info && match) info.innerHTML = `현재 재공품: <strong style="color:var(--accent-purple);">${UIUtils.formatNumber(match.wip)} EA</strong>`;

        // 기존 작업 실적이 있으면 참고용으로 최근 LOT 1건만 자동 채워준다(직접 수정 가능).
        // 필드가 YYMMDD 단일 입력으로 필수화되어 여러 값을 콤마로 채우지 않는다.
        // 실적이 없어도 도장 생산과 무관하게 사용자가 직접 입력할 수 있어야 하므로 비워둔다.
        const wip = _calcWip().find(r => r.carModel === carModel && r.partName === partName);
        const injLotEl = document.getElementById('lwOutInjectionLot');
        const paintDateEl = document.getElementById('lwOutPaintDate');
        const injLots = wip ? (Array.isArray(wip.injectionLots) ? wip.injectionLots : []).filter(Boolean) : [];
        const paintDates = wip ? (Array.isArray(wip.paintDates) ? wip.paintDates : []).filter(Boolean) : [];
        if (injLotEl) injLotEl.value = injLots.length > 0 ? _normalizePaintLot(injLots[injLots.length - 1]).replace('-', '') : '';
        if (paintDateEl) paintDateEl.value = paintDates.length > 0 ? _normalizePaintLot(paintDates[paintDates.length - 1]).replace('-', '') : '';
    }

    async function saveAfterLaserOut() {
        const date     = (document.getElementById('lwOutDate')     || {}).value || '';
        const carModel = (document.getElementById('lwOutCarModel') || {}).value || '';
        const partName = (document.getElementById('lwOutPartName') || {}).value || '';
        const color    = (document.getElementById('lwOutColor')    || {}).value || '';
        const quantity = parseInt((document.getElementById('lwOutQty')  || {}).value || '0', 10);
        const note     = ((document.getElementById('lwOutNote') || {}).value || '').trim() || '수기 출고';
        const injectionLot = ((document.getElementById('lwOutInjectionLot') || {}).value || '').trim();
        const paintDate = ((document.getElementById('lwOutPaintDate') || {}).value || '').trim();

        if (!date || !carModel || !partName || !quantity || quantity <= 0) {
            UIUtils.toast('날짜, 차종, 품명, 수량(1 이상)은 필수입니다.', 'warning');
            return;
        }
        const colorCheckOut2 = _assertMasterColor(carModel, partName, color);
        if (!colorCheckOut2.ok) {
            UIUtils.toast(colorCheckOut2.message, 'warning');
            return;
        }
        // ✓ 사출 LOT, 도장 작업LOT은 도장 생산 실적과 무관하게 직접 입력 가능하되 필수값이며 YYMMDD 형식이어야 한다.
        if (!injectionLot) {
            UIUtils.toast('사출 LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwOutInjectionLot')?.focus();
            return;
        }
        const injLotErr = _lotValidationMessage(injectionLot);
        if (injLotErr) {
            UIUtils.toast('사출 LOT: ' + injLotErr, 'warning');
            document.getElementById('lwOutInjectionLot')?.focus();
            return;
        }
        if (!paintDate) {
            UIUtils.toast('도장 작업LOT을 입력해 주세요.', 'warning');
            document.getElementById('lwOutPaintDate')?.focus();
            return;
        }
        const paintLotErr = _lotValidationMessage(paintDate);
        if (paintLotErr) {
            UIUtils.toast('도장 작업LOT: ' + paintLotErr, 'warning');
            document.getElementById('lwOutPaintDate')?.focus();
            return;
        }
        const wip = _calcWip().find(r => r.carModel === carModel && r.partName === partName && (!colorCheckOut2.color || r.color === colorCheckOut2.color));
        if (wip && quantity > wip.wip) {
            UIUtils.toast(`출고 수량(${quantity})이 현재 재공품(${wip.wip})을 초과합니다.`, 'warning');
            return;
        }

        const paintDateNorm = _normalizePaintLot(paintDate);
        const record = { date, carModel, partName, color: colorCheckOut2.color, quantity, machine: '', note, isManual: true, isManualOut: true, lotNo: injectionLot, paintDate: paintDateNorm === '-' ? paintDate : paintDateNorm, author: _currentUserName() };

        try {
            await Storage.add(STORE_LASER, record);
        } catch (e) {
            console.error('레이져 후 재공품 수기 출고 실패:', e);
            UIUtils.toast('저장 중 오류가 발생했습니다: ' + (e && e.message ? e.message : '알 수 없는 오류'), 'error');
            return;
        }
        UIUtils.closeModal();
        UIUtils.toast(`레이져 후 재공품 출고 완료 — ${partName} ${quantity}EA`, 'success');
        refresh();
    }

    function init(container) {
        render(container);
    }

    function _activeTabId() { return _activeTab; }

    // 레이져 후 다음 공정이 도장(A/B)인 제품 여부 — laser.js에서 출하대기 유입 차단용
    function isAfterLaserDrainProduct(carModel, partName) {
        return !!_buildAfterLaserDrainMap()[`${carModel||''}||${partName||''}`];
    }

    function getResidualQty(carModel, partName, color, precalcRows) {
        const rows = Array.isArray(precalcRows) ? precalcRows : _calcLaserResidualWip();
        const car = String(carModel || '').trim();
        const part = String(partName || '').trim();
        const clr = String(color || '').trim();
        // 1) 차종+품명+컬러 정확 매칭
        let match = rows.find(r =>
            String(r.carModel || '').trim() === car &&
            String(r.partName || '').trim() === part &&
            String(r.color || '').trim() === clr
        );
        // 2) 컬러 없으면 차종+품명 합산
        if (!match && !clr) {
            const same = rows.filter(r =>
                String(r.carModel || '').trim() === car &&
                String(r.partName || '').trim() === part
            );
            if (same.length) {
                return same.reduce((s, r) => s + (Number(r.residualQty) || 0), 0);
            }
        }
        // 3) 컬러 불일치 시 차종+품명 폴백 (도장 컬러 vs 제품 컬러 표기 차이)
        if (!match) {
            const same = rows.filter(r =>
                String(r.carModel || '').trim() === car &&
                String(r.partName || '').trim() === part
            );
            if (same.length === 1) match = same[0];
            else if (same.length > 1 && clr) {
                // 정규화 컬러로 재시도
                const canon = _resolveWipColorKey(car, part, clr);
                match = same.find(r => String(r.color || '').trim() === clr)
                    || same.find(r => _resolveWipColorKey(r.carModel, r.partName, r.color) === canon)
                    || null;
            }
        }
        return match ? Math.max(0, Number(match.residualQty) || 0) : 0;
    }

    /** 검사 폼 등: 이력 리셋 로드 후 최신 레이져잔량 반환 */
    async function getResidualQtyAsync(carModel, partName, color) {
        await _ensureResidualHistoryResetsLoaded();
        return getResidualQty(carModel, partName, color);
    }

    function isResidualHistoryResetsLoaded() {
        return !!_residualHistoryResetsLoaded;
    }

    async function ensureResidualReady() {
        await _ensureResidualUnmatchedLoaded();
        return _ensureResidualHistoryResetsLoaded();
    }

    function openUnmatchedActionModal(scope, carModelEnc, partNameEnc, colorEnc, action, unmatchedQty, stockQty, physicalLotSum) {
        if (!_isAdmin()) {
            UIUtils.toast('관리자만 미차감을 처리할 수 있습니다.', 'warning');
            return;
        }
        const isAbsorb = action === 'absorb';
        if (!isAbsorb && action !== 'clear') {
            UIUtils.toast('잘못된 처리 유형입니다.', 'error');
            return;
        }
        if (scope !== 'after' && scope !== 'residual') {
            UIUtils.toast('잘못된 대상입니다.', 'error');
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
                `보유 LOT(${_fmtWipStockQty(lotSum)} EA)보다 미차감(${_fmtWipStockQty(unmatched)} EA)이 커서 반영할 수 없습니다. 리셋을 사용하세요.`,
                'warning'
            );
            return;
        }
        const title = isAbsorb ? '미차감 반영' : '미차감 리셋';
        const accent = isAbsorb ? '#b45309' : '#0369a1';
        const resultStock = isAbsorb ? 0 : stock;
        const scopeLabel = scope === 'residual' ? '레이져 잔량' : '레이져 후 재공';
        const explain = isAbsorb
            ? `보유 LOT에서 미차감 ${UIUtils.formatNumber(unmatched)} EA를 FIFO로 차감합니다.<br>
               · 표시 재고: ${UIUtils.formatNumber(stock)} → <strong>${UIUtils.formatNumber(resultStock)}</strong> EA로 감소<br>
               · LOT 잔량 합계: ${UIUtils.formatNumber(lotSum)} → <strong>${UIUtils.formatNumber(resultStock)}</strong> EA`
            : `미차감 ${UIUtils.formatNumber(unmatched)} EA만 <strong>0</strong>으로 만듭니다.<br>
               · 표시 재고: <strong>${UIUtils.formatNumber(stock)}</strong> EA 그대로 유지<br>
               · 과거 출고 기록 자체가 착오였다고 판단될 때 사용합니다.`;

        UIUtils.showModal(title + ` (${scopeLabel})`, `
            <div style="background:${accent}12;border:1px solid ${accent}44;border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:0.86rem;line-height:1.65;">
                <div><strong>${_escapeHtml(carModel)}</strong> / <strong>${_escapeHtml(partName)}</strong>${color && color !== '-' ? ` / <strong>${_escapeHtml(color)}</strong>` : ''}</div>
                <div style="margin-top:8px;">${explain}</div>
                <div style="margin-top:10px;padding:8px 10px;border-radius:6px;background:var(--bg-primary);font-size:0.8rem;">
                    처리 후 예상 재고: <strong style="color:${accent};">${UIUtils.formatNumber(resultStock)} EA</strong>
                    · 미차감 <strong>0</strong>
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">처리 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="lwUnmatchedActionReason" class="form-textarea" rows="3"
                    placeholder="${isAbsorb ? '예: 과거 중복 출고 확인 — LOT에서 미차감분 반영' : '예: 과거 출고 오류로 판단 — 미차감만 리셋'}"></textarea>
            </div>
        `, `
            <button class="btn btn-secondary"
                onclick="UIUtils.closeModal();setTimeout(function(){LaserWipModule.${scope === 'residual' ? 'showResidualDetail' : 'showWipDetail'}('${_jsArg(_productKey(carModel, partName, color))}');},80);">
                취소
            </button>
            <button class="btn btn-primary" style="background:${accent};border-color:${accent};"
                onclick="LaserWipModule.confirmUnmatchedAction('${scope}','${carModelEnc}','${partNameEnc}','${colorEnc}','${action}')">
                ${isAbsorb ? '반영 실행' : '리셋 실행'}
            </button>
        `, 'md');

        setTimeout(function() {
            const el = document.getElementById('lwUnmatchedActionReason');
            if (el) el.focus();
        }, 100);
    }

    async function confirmUnmatchedAction(scope, carModelEnc, partNameEnc, colorEnc, action) {
        if (!_isAdmin()) {
            UIUtils.toast('관리자만 미차감을 처리할 수 있습니다.', 'warning');
            return;
        }
        const isAbsorb = action === 'absorb';
        if (!isAbsorb && action !== 'clear') {
            UIUtils.toast('잘못된 처리 유형입니다.', 'error');
            return;
        }
        if (scope !== 'after' && scope !== 'residual') {
            UIUtils.toast('잘못된 대상입니다.', 'error');
            return;
        }
        const reasonEl = document.getElementById('lwUnmatchedActionReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('처리 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        const carModel = decodeURIComponent(carModelEnc || '');
        const partName = decodeURIComponent(partNameEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const key = _productKeyRaw(carModel, partName, color);

        let unmatched = 0;
        let stockBefore = 0;
        let physicalLotSum = 0;

        if (scope === 'after') {
            await _ensureAfterWipUnmatchedLoaded();
            const lots = _calcWipLotDetail(carModel, partName, color);
            unmatched = Math.max(0, Number(lots.unmatched) || 0);
            physicalLotSum = (lots || []).reduce(function(s, l) {
                return s + Math.max(0, Number(l.balance) || 0);
            }, 0);
            stockBefore = _wipQtyFromLotRows(lots);
        } else {
            await _ensureResidualUnmatchedLoaded();
            const detail = _calcResidualLotDetail(carModel, partName, color);
            unmatched = Math.max(0, Number(detail.unmatched) || 0);
            physicalLotSum = (detail.lots || []).reduce(function(s, l) {
                return s + Math.max(0, Number(l.qty) || 0);
            }, 0) + Math.max(0, Number(detail.manualAdj) || 0);
            stockBefore = _residualQtyFromLotDetail(detail);
        }

        if (unmatched <= 0) {
            UIUtils.toast('처리할 미차감이 없습니다.', 'info');
            return;
        }
        const stockAfterTarget = isAbsorb ? 0 : stockBefore;
        const label = isAbsorb ? '미차감 반영' : '미차감 리셋';
        const noteQtyText = isAbsorb
            ? `재고 ${UIUtils.formatNumber(stockBefore)} → ${UIUtils.formatNumber(stockAfterTarget)} EA로 감소`
            : `재고 ${UIUtils.formatNumber(stockBefore)} EA 유지`;
        const nowStr = (UIUtils.now ? UIUtils.now() : new Date().toISOString().slice(0, 16).replace('T', ' '));
        const author = _currentUserName();
        const record = {
            id: Storage.generateId(),
            key: key,
            carModel: carModel,
            partName: partName,
            color: color || '',
            unmatchedAction: action,
            quantity: unmatched,
            unmatchedBefore: unmatched,
            stockBefore: stockBefore,
            stockAfterTarget: stockAfterTarget,
            reason: reason,
            note: `[${label}] ${reason} · 미차감 ${UIUtils.formatNumber(unmatched)} EA → 0 · ${noteQtyText}`,
            date: nowStr,
            createdAt: new Date().toISOString(),
            author: author
        };

        try {
            if (scope === 'after') {
                _afterWipUnmatchedActions.push(record);
                await _saveAfterWipUnmatched();
            } else {
                _residualUnmatchedActions.push(record);
                await _saveResidualUnmatched();
            }

            if (typeof Storage !== 'undefined' && DB.STORES && DB.STORES.INSPECTION_DELETE_LOGS) {
                await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                    id: Storage.generateId(),
                    type: scope === 'after'
                        ? (isAbsorb ? 'laser_after_wip_unmatched_absorb' : 'laser_after_wip_unmatched_clear')
                        : (isAbsorb ? 'laser_residual_unmatched_absorb' : 'laser_residual_unmatched_clear'),
                    typeLabel: (scope === 'after' ? '레이져 후 재공 ' : '레이져 잔량 ') + label,
                    deletedAt: record.createdAt,
                    deletedBy: author,
                    reason: reason,
                    originalData: {
                        carModel: carModel,
                        partName: partName,
                        color: color || '',
                        unmatchedBefore: unmatched,
                        stockBefore: stockBefore,
                        stockAfterTarget: stockAfterTarget,
                        action: action,
                        scope: scope
                    },
                    summary: `${carModel} / ${partName} ${color || ''} / ${label} ${UIUtils.formatNumber(unmatched)} EA`
                });
            }

            UIUtils.closeModal();
            UIUtils.toast(
                isAbsorb
                    ? `${label} 완료 — 미차감 0 · 재고 ${_fmtWipStockQty(stockBefore)} → ${_fmtWipStockQty(stockAfterTarget)} EA로 감소`
                    : `${label} 완료 — 미차감 0 · 재고 ${_fmtWipStockQty(stockBefore)} EA 유지`,
                'success'
            );
            refresh();
            setTimeout(function() {
                if (scope === 'residual') showResidualDetail(_productKey(carModel, partName, color));
                else showWipDetail(_productKey(carModel, partName, color));
            }, 120);
        } catch (e) {
            console.error(label + ' 실패:', e);
            UIUtils.toast(label + ' 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    // 현재 탭의 모든 미차감 품목을 한 번에 리셋한다. 재고는 유지하고 미차감만 0으로 만든다.
    function openBulkUnmatchedReset(scope) {
        if (!_isAdmin()) {
            UIUtils.toast('관리자만 전체 리셋을 실행할 수 있습니다.', 'warning');
            return;
        }
        if (scope !== 'after' && scope !== 'residual') {
            UIUtils.toast('잘못된 대상입니다.', 'error');
            return;
        }
        const rows = scope === 'residual' ? _calcLaserResidualWip() : _calcWip();
        const targets = rows.filter(function(r) { return (Number(r.unmatched) || 0) > 0.001; });
        const totalQty = targets.reduce(function(s, r) { return s + (Number(r.unmatched) || 0); }, 0);
        if (!targets.length) {
            UIUtils.toast('리셋할 미차감 품목이 없습니다.', 'info');
            return;
        }
        const label = scope === 'residual' ? '레이져 잔량' : '레이져 후 재공';
        UIUtils.showModal('미차감 전체 리셋', `
            <div style="background:rgba(3,105,161,.08);border:1px solid rgba(3,105,161,.25);border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:.86rem;line-height:1.6;">
                <strong>${label} ${targets.length}종 · ${_fmtWipStockQty(totalQty)} EA</strong>의 미차감을 한 번에 0으로 만듭니다.<br>
                현재 재고와 입출고 이력은 삭제하지 않으며, 품목별 표시 재고도 그대로 유지됩니다.
            </div>
            <div class="form-group">
                <label class="form-label">전체 리셋 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea id="lwBulkUnmatchedReason" class="form-textarea" rows="3" placeholder="예: 과거 출고 이력 일괄 확인 결과, 미차감만 일괄 리셋"></textarea>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" style="background:#0369a1;border-color:#0369a1;" onclick="LaserWipModule.confirmBulkUnmatchedReset('${scope}')">
                <span class="material-symbols-outlined" style="font-size:.95rem;vertical-align:-2px;">restart_alt</span> 전체 리셋 실행
            </button>
        `, 'md');
        setTimeout(function() {
            const el = document.getElementById('lwBulkUnmatchedReason');
            if (el) el.focus();
        }, 100);
    }

    async function confirmBulkUnmatchedReset(scope) {
        if (!_isAdmin()) {
            UIUtils.toast('관리자만 전체 리셋을 실행할 수 있습니다.', 'warning');
            return;
        }
        const reasonEl = document.getElementById('lwBulkUnmatchedReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('전체 리셋 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }
        await _ensureUnmatchedListLoaded(scope, true);
        const rows = scope === 'residual' ? _calcLaserResidualWip() : _calcWip();
        const targets = rows.filter(function(r) { return (Number(r.unmatched) || 0) > 0.001; });
        if (!targets.length) {
            UIUtils.closeModal();
            UIUtils.toast('리셋할 미차감 품목이 없습니다.', 'info');
            return;
        }

        const list = _unmatchedActionListFor(scope);
        const backup = list.slice();
        const author = _currentUserName();
        const createdAt = new Date().toISOString();
        const nowStr = UIUtils.now ? UIUtils.now() : createdAt.slice(0, 16).replace('T', ' ');
        const records = targets.map(function(row) {
            const carModel = row.carModel || '';
            const partName = row.partName || '';
            const color = row.color || '';
            const unmatched = Math.max(0, Number(row.unmatched) || 0);
            const detail = scope === 'residual'
                ? _calcResidualLotDetail(carModel, partName, color)
                : _calcWipLotDetail(carModel, partName, color);
            const stockBefore = scope === 'residual'
                ? _residualQtyFromLotDetail(detail)
                : _wipQtyFromLotRows(detail);
            return {
                id: Storage.generateId(),
                key: _productKeyRaw(carModel, partName, color),
                carModel: carModel,
                partName: partName,
                color: color,
                unmatchedAction: 'clear',
                quantity: unmatched,
                unmatchedBefore: unmatched,
                stockBefore: stockBefore,
                stockAfterTarget: stockBefore,
                reason: reason,
                note: `[미차감 전체 리셋] ${reason} · 미차감 ${UIUtils.formatNumber(unmatched)} EA → 0 · 재고 ${UIUtils.formatNumber(stockBefore)} EA 유지`,
                date: nowStr,
                createdAt: createdAt,
                author: author,
                bulkReset: true
            };
        });

        try {
            list.push.apply(list, records);
            await _saveUnmatchedList(scope);
            if (typeof Storage !== 'undefined' && DB.STORES && DB.STORES.INSPECTION_DELETE_LOGS) {
                Promise.all(records.map(function(record) {
                    return Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                        id: Storage.generateId(),
                        type: scope === 'residual' ? 'laser_residual_unmatched_clear_bulk' : 'laser_after_wip_unmatched_clear_bulk',
                        typeLabel: (scope === 'residual' ? '레이져 잔량 ' : '레이져 후 재공 ') + '미차감 전체 리셋',
                        deletedAt: record.createdAt,
                        deletedBy: author,
                        reason: reason,
                        originalData: record,
                        summary: `${record.carModel} / ${record.partName} ${record.color || ''} / 미차감 전체 리셋 ${UIUtils.formatNumber(record.quantity)} EA`
                    });
                })).catch(function(e) { console.warn('[LaserWipModule] 전체 리셋 이력 로그 저장 실패:', e); });
            }
            UIUtils.closeModal();
            UIUtils.toast(`전체 리셋 완료 — ${records.length}종 · 미차감 ${_fmtWipStockQty(records.reduce(function(s, r) { return s + r.quantity; }, 0))} EA`, 'success');
            refresh();
        } catch (e) {
            list.splice(0, list.length, ...backup);
            console.error('[LaserWipModule] 미차감 전체 리셋 실패:', e);
            UIUtils.toast('전체 리셋 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    function _unmatchedActionListFor(scope) {
        return scope === 'residual' ? _residualUnmatchedActions : _afterWipUnmatchedActions;
    }

    async function _ensureUnmatchedListLoaded(scope, forceReload) {
        return scope === 'residual'
            ? _ensureResidualUnmatchedLoaded(forceReload)
            : _ensureAfterWipUnmatchedLoaded(forceReload);
    }

    async function _saveUnmatchedList(scope) {
        return scope === 'residual' ? _saveResidualUnmatched() : _saveAfterWipUnmatched();
    }

    function _findUnmatchedAction(scope, id) {
        const target = String(id || '');
        return (_unmatchedActionListFor(scope) || []).find(function(r) { return r && String(r.id || '') === target; }) || null;
    }

    function _reopenUnmatchedDetail(scope, carModel, partName, color) {
        setTimeout(function() {
            if (scope === 'residual') showResidualDetail(_productKey(carModel, partName, color));
            else showWipDetail(_productKey(carModel, partName, color));
        }, 120);
    }

    /** 미차감 반영/리셋 이력 수정 — 유형·수량·사유만 고친다(처리 시각은 재고 순서를 바꾸므로 고정). */
    async function openUnmatchedActionEdit(scope, idEnc) {
        if (!_isAdmin()) {
            UIUtils.toast('관리자만 미차감 처리 내역을 수정할 수 있습니다.', 'warning');
            return;
        }
        await _ensureUnmatchedListLoaded(scope, true);
        const id = decodeURIComponent(idEnc || '');
        const act = _findUnmatchedAction(scope, id);
        if (!act) {
            UIUtils.toast('미차감 처리 내역을 찾을 수 없습니다.', 'warning');
            return;
        }
        const isAbsorb = act.unmatchedAction === 'absorb';
        const idJs = encodeURIComponent(id);
        const scopeLabel = scope === 'residual' ? '레이져 잔량' : '레이져 후 재공';

        UIUtils.showModal('미차감 처리 내역 수정' + ` (${scopeLabel})`, `
            <div style="margin-bottom:12px;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;font-size:0.84rem;">
                <strong>${_esc(act.carModel || '')}</strong> · <strong>${_esc(act.partName || '')}</strong>${act.color ? ' · ' + _esc(act.color) : ''}
                <span style="margin-left:8px;color:var(--text-muted);font-size:0.78rem;">처리 일시 ${_esc(act.date || '')} · ${_esc(act.author || '-')}</span>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">처리 유형</label>
                    <select class="form-select" id="lwUmEditAction">
                        <option value="absorb"${isAbsorb ? ' selected' : ''}>반영 — LOT에서 차감 (재고 감소)</option>
                        <option value="clear"${!isAbsorb ? ' selected' : ''}>리셋 — 미차감만 0 (재고 유지)</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">처리 수량 (EA)</label>
                    <input type="number" class="form-input" id="lwUmEditQty" min="0" step="1" value="${Number(act.quantity) || 0}">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">처리 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea class="form-input" id="lwUmEditReason" rows="3">${_esc(act.reason || '')}</textarea>
            </div>
            <div style="font-size:0.78rem;color:var(--text-secondary);line-height:1.55;background:rgba(180,83,9,.07);
                        border:1px solid rgba(180,83,9,.3);border-radius:6px;padding:9px 12px;">
                저장하면 이 시점 이후의 LOT 잔량·미차감이 다시 계산됩니다.
                처리 일시는 재고 계산 순서를 바꾸므로 수정할 수 없습니다 — 시각이 잘못됐으면 삭제 후 다시 처리하세요.
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-danger" onclick="LaserWipModule.deleteUnmatchedAction('${scope}','${idJs}')">삭제</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveUnmatchedActionEdit('${scope}','${idJs}')">저장</button>
        `, 'md');
    }

    async function saveUnmatchedActionEdit(scope, idEnc) {
        if (!_isAdmin()) {
            UIUtils.toast('관리자만 미차감 처리 내역을 수정할 수 있습니다.', 'warning');
            return;
        }
        const id = decodeURIComponent(idEnc || '');
        const actionEl = document.getElementById('lwUmEditAction');
        const qtyEl = document.getElementById('lwUmEditQty');
        const reasonEl = document.getElementById('lwUmEditReason');
        const action = actionEl ? actionEl.value : '';
        if (action !== 'absorb' && action !== 'clear') {
            UIUtils.toast('처리 유형을 선택해주세요.', 'warning');
            return;
        }
        const quantity = Math.max(0, Number(qtyEl ? qtyEl.value : 0) || 0);
        if (!(quantity > 0)) {
            UIUtils.toast('처리 수량은 0보다 커야 합니다.', 'warning');
            if (qtyEl) qtyEl.focus();
            return;
        }
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('처리 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        await _ensureUnmatchedListLoaded(scope, true);
        const list = _unmatchedActionListFor(scope);
        const idx = (list || []).findIndex(function(r) { return r && String(r.id || '') === String(id); });
        if (idx < 0) {
            UIUtils.toast('미차감 처리 내역을 찾을 수 없습니다.', 'warning');
            return;
        }
        const prev = list[idx];
        const label = action === 'absorb' ? '미차감 반영' : '미차감 리셋';

        try {
            list[idx] = Object.assign({}, prev, {
                unmatchedAction: action,
                quantity: quantity,
                reason: reason,
                note: `[${label}] ${reason} · 미차감 ${UIUtils.formatNumber(quantity)} EA 처리`,
                updatedAt: new Date().toISOString(),
                updatedBy: _currentUserName()
            });
            await _saveUnmatchedList(scope);
            UIUtils.closeModal();
            UIUtils.toast(`${label} 내역을 수정했습니다.`, 'success');
            refresh();
            _reopenUnmatchedDetail(scope, prev.carModel, prev.partName, prev.color);
        } catch (e) {
            list[idx] = prev;
            console.error('[LaserWipModule] 미차감 처리 수정 실패:', e);
            UIUtils.toast('수정 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    async function deleteUnmatchedAction(scope, idEnc) {
        if (!_isAdmin()) {
            UIUtils.toast('관리자만 미차감 처리 내역을 삭제할 수 있습니다.', 'warning');
            return;
        }
        await _ensureUnmatchedListLoaded(scope, true);
        const id = decodeURIComponent(idEnc || '');
        const act = _findUnmatchedAction(scope, id);
        if (!act) {
            UIUtils.toast('미차감 처리 내역을 찾을 수 없습니다.', 'warning');
            return;
        }
        const isAbsorb = act.unmatchedAction === 'absorb';
        const label = isAbsorb ? '미차감 반영' : '미차감 리셋';
        const qty = Number(act.quantity) || 0;

        UIUtils.confirm(
            `${label} 내역을 삭제하시겠습니까?\n\n` +
            `처리 수량 ${UIUtils.formatNumber(qty)} EA · ${act.date || ''}\n` +
            (isAbsorb
                ? 'LOT에서 차감했던 수량이 되돌아오고, 미차감이 다시 나타납니다.'
                : '지웠던 미차감이 다시 나타납니다.'),
            async () => {
                const list = _unmatchedActionListFor(scope);
                const backup = (list || []).slice();
                try {
                    const filtered = (list || []).filter(function(r) { return !r || String(r.id || '') !== String(id); });
                    if (scope === 'residual') _residualUnmatchedActions = filtered;
                    else _afterWipUnmatchedActions = filtered;
                    await _saveUnmatchedList(scope);

                    if (typeof Storage !== 'undefined' && DB.STORES && DB.STORES.INSPECTION_DELETE_LOGS) {
                        await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                            id: Storage.generateId(),
                            type: scope === 'after'
                                ? (isAbsorb ? 'laser_after_wip_unmatched_absorb_delete' : 'laser_after_wip_unmatched_clear_delete')
                                : (isAbsorb ? 'laser_residual_unmatched_absorb_delete' : 'laser_residual_unmatched_clear_delete'),
                            typeLabel: (scope === 'after' ? '레이져 후 재공 ' : '레이져 잔량 ') + label + ' 삭제',
                            deletedAt: new Date().toISOString(),
                            deletedBy: _currentUserName(),
                            reason: act.reason || '',
                            originalData: act,
                            summary: `${act.carModel || ''} / ${act.partName || ''} ${act.color || ''} / ${label} ${UIUtils.formatNumber(qty)} EA 삭제`
                        });
                    }

                    UIUtils.closeModal();
                    UIUtils.toast(`${label} 내역을 삭제했습니다 — 미차감이 복원됩니다.`, 'success');
                    refresh();
                    _reopenUnmatchedDetail(scope, act.carModel, act.partName, act.color);
                } catch (e) {
                    if (scope === 'residual') _residualUnmatchedActions = backup;
                    else _afterWipUnmatchedActions = backup;
                    console.error('[LaserWipModule] 미차감 처리 삭제 실패:', e);
                    UIUtils.toast('삭제 실패: ' + (e && e.message ? e.message : e), 'error');
                }
            }
        );
    }

    // ── 레이져 잔량 재고 실사 ────────────────────────────────────────────
    // 품목별로 "실사 수량"(실제 창고 수량, 기본 0)을 입력하면, 장부 잔량과의 차이를
    // 실적(작업·LOT)과 무관한 단일 "재고 실사 조정" 출고로 반영한다.
    // 각 건은 잔량 상세의 '재고 실사' 이력으로 남아 개별 수정·삭제로 되돌릴 수 있다.
    function openResidualBulkCleanup() {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 사용할 수 있습니다.', 'warning'); return; }
        const wipRows = _calcLaserResidualWip().filter(function(r) { return (Number(r.residualQty) || 0) > 0; });
        const _seenKey = new Set(wipRows.map(function(r) { return _productKey(r.carModel, r.partName, r.color || ''); }));
        // 장부 잔량 0 인 품목도 실사 대상에 포함한다(실물이 있는데 장부가 0인 경우 +로 입력).
        const zeroRows = _getResidualProducts()
            .filter(function(p) { return !_isResidualExemptProduct(p.carModel, p.partName); })
            .filter(function(p) { return !_seenKey.has(_productKey(p.carModel || '', p.partName || '', p.color || '')); })
            .map(function(p) {
                return {
                    carModel: p.carModel || '', partName: p.partName || '', color: p.color || '',
                    residualQty: 0,
                    packUnit: _num(p.packUnit || p.packingUnit || p.packageUnit || p.packQty || p.packingQty) || 0
                };
            });
        const rows = wipRows.concat(zeroRows).sort(function(a, b) {
            return String(a.carModel || '').localeCompare(String(b.carModel || ''), 'ko')
                || String(a.partName || '').localeCompare(String(b.partName || ''), 'ko')
                || String(a.color || '').localeCompare(String(b.color || ''), 'ko');
        });
        if (!rows.length) { UIUtils.toast('실사할 품목이 없습니다.', 'info'); return; }
        const today = new Date().toISOString().slice(0, 10);
        const totalNow = rows.reduce(function(s, r) { return s + (Number(r.residualQty) || 0); }, 0);
        const cars = [...new Set(rows.map(function(r) { return r.carModel || ''; }).filter(Boolean))]
            .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });

        // 품목을 보유 LOT 단위로 펼친다. LOT별로 장부 잔량 / 실사 수량을 따로 입력해
        // 실사 후에도 어느 LOT에 얼마가 남았는지가 유지되게 한다.
        let _lineSeq = 0;
        const bodyRows = rows.map(function(r, pi) {
            let detail = null;
            try { detail = _calcResidualLotDetail(r.carModel, r.partName, r.color); }
            catch (e) { detail = null; }
            const cur = Math.round(Number(r.residualQty) || 0);
            const lotLines = [];
            let lotSum = 0;
            if (detail && Array.isArray(detail.lots)) {
                detail.lots.forEach(function(l) {
                    const q = Math.round(Number(l.qty) || 0);
                    if (q <= 0) return;
                    const pl = _normalizePaintLot(l.paintLot || '');
                    const il = _normalizeInjLot(l.injLot || '');
                    if (!pl || pl === '-' || !il || il === '-') return;
                    lotLines.push({ kind: 'lot', paintLot: pl, injLot: il, book: q });
                    lotSum += q;
                });
            }
            let unassigned = detail ? Math.max(0, Math.round(Number(detail.manualAdj) || 0)) : 0;
            // 목록의 장부 잔량(cur)과 LOT 상세 합계가 어긋나면 미지정으로 흡수
            if (lotLines.length) {
                const diff = cur - (lotSum + unassigned);
                if (diff !== 0) unassigned = Math.max(0, unassigned + diff);
            }
            const lines = lotLines.slice();
            if (!lines.length) {
                lines.push({ kind: 'legacy', paintLot: '', injLot: '', book: cur });
            } else if (unassigned > 0) {
                lines.push({ kind: 'unassigned', paintLot: '', injLot: '', book: unassigned });
            }
            const cm = _esc(r.carModel || '-');
            const pn = _esc(r.partName || '-');
            const cl = _esc(r.color || '-');
            return lines.map(function(ln, li) {
                const seq = _lineSeq++;
                const first = li === 0;
                const lotLabel = ln.kind === 'lot'
                    ? `<span style="font-variant-numeric:tabular-nums;">${_esc(ln.paintLot)}</span>`
                    : (ln.kind === 'unassigned' ? '<span style="color:var(--text-muted);">LOT 미지정</span>' : '<span style="color:var(--text-muted);">-</span>');
                const injLabel = ln.kind === 'lot'
                    ? `<span style="font-variant-numeric:tabular-nums;">${_esc(ln.injLot)}</span>`
                    : '<span style="color:var(--text-muted);">-</span>';
                return `<tr data-row="1" data-seq="${seq}" data-pi="${pi}" data-line="${li}"
                        data-kind="${ln.kind}" data-cur="${ln.book}" data-pack="${Number(r.packUnit) || 0}"
                        data-cm="${_esc(r.carModel || '')}" data-pn="${_esc(r.partName || '')}" data-cl="${_esc(r.color || '')}"
                        data-pl="${_esc(ln.paintLot)}" data-il="${_esc(ln.injLot)}"
                        style="${first ? '' : 'background:rgba(148,163,184,0.05);'}">
                    <td style="text-align:center;"><input type="checkbox" id="lwBulkChk${seq}" checked></td>
                    <td style="white-space:nowrap;${first ? '' : 'color:var(--text-muted);'}">${first ? cm : ''}</td>
                    <td style="${first ? '' : 'color:var(--text-muted);'}">${first ? pn : `<span style="padding-left:12px;">↳</span>`}</td>
                    <td style="white-space:nowrap;${first ? '' : 'color:var(--text-muted);'}">${first ? cl : ''}</td>
                    <td style="white-space:nowrap;">${lotLabel}</td>
                    <td style="white-space:nowrap;">${injLabel}</td>
                    <td style="text-align:right;color:var(--accent-orange,#f59e0b);font-weight:600;font-variant-numeric:tabular-nums;">${UIUtils.formatNumber(ln.book)}</td>
                    <td style="text-align:right;">
                        <input type="number" id="lwBulkTgt${seq}" value="${ln.book}" min="0"
                            style="width:84px;text-align:right;" class="form-input">
                    </td>
                </tr>`;
            }).join('');
        }).join('');

        UIUtils.showModal('레이져 포장 잔량 재고 실사', `
            <div style="background:rgba(37,99,235,0.06);border:1px solid rgba(37,99,235,0.18);border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:0.82rem;color:var(--text-secondary);line-height:1.5;">
                품목의 보유 <strong>LOT별</strong>로 <strong>실사 수량</strong>(실제 창고 수량)을 입력하세요. 기본값은 <strong>현재 장부 잔량</strong>입니다. 틀린 LOT만 고치면 됩니다.<br>
                장부와의 차이는 작업·검사와 무관한 <strong>'재고 실사 조정'</strong>으로만 반영되며, <strong>검사 대기 목록에는 올라가지 않습니다.</strong>
                실사 후에도 <strong>LOT 구분은 그대로 유지</strong>됩니다. <strong>장부보다 많거나 적어도 모두 반영</strong>됩니다(장부 0인 품목도 실물 수량을 입력하세요). LOT이 없는 잔량은 반영 후 품목 상세의 「LOT 지정」에서 지정하세요.
            </div>
            <div class="form-row" style="margin-bottom:12px;">
                <div class="form-group">
                    <label class="form-label">실사 기준일</label>
                    <input type="date" class="form-input" id="lwBulkResetDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">차종 필터</label>
                    <select class="form-select" id="lwBulkFilterCar" onchange="LaserWipModule.filterResidualBulkCleanup()">
                        <option value="">전체 차종</option>
                        ${cars.map(function(c) { return `<option value="${_esc(c)}">${_esc(c)}</option>`; }).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="lwBulkResetNote" placeholder="재고 실사 조정">
                </div>
            </div>
            <div style="max-height:46vh;overflow:auto;border:1px solid var(--border-color);border-radius:8px;">
                <table class="data-table" style="margin:0;font-size:0.82rem;">
                    <thead><tr>
                        <th style="width:36px;text-align:center;"><input type="checkbox" id="lwBulkChkAll" checked onclick="LaserWipModule.toggleAllResidualBulk(this)"></th>
                        <th>차종</th><th>품명</th><th>컬러</th>
                        <th>도장 LOT</th><th>사출 LOT</th>
                        <th style="text-align:right;">장부 잔량</th>
                        <th style="text-align:right;">실사 수량</th>
                    </tr></thead>
                    <tbody id="lwBulkResetRows">${bodyRows}</tbody>
                </table>
            </div>
            <div style="margin-top:10px;font-size:0.8rem;color:var(--text-muted);">
                대상 <span id="lwBulkCount">${rows.length}</span>개 품목 · 장부 잔량 합계 <strong id="lwBulkSum" style="color:var(--accent-orange,#f59e0b);">${UIUtils.formatNumber(totalNow)}</strong> EA
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWipModule.saveResidualBulkCleanup()">재고 실사 반영</button>
        `, 'lg');
    }

    function filterResidualBulkCleanup() {
        const car = (document.getElementById('lwBulkFilterCar') || {}).value || '';
        const trs = document.querySelectorAll('#lwBulkResetRows tr[data-row]');
        const shownPi = {};
        let sum = 0;
        trs.forEach(function(tr) {
            const match = !car || (tr.getAttribute('data-cm') || '') === car;
            tr.style.display = match ? '' : 'none';
            if (match) { shownPi[tr.getAttribute('data-pi')] = true; sum += Math.round(Number(tr.getAttribute('data-cur')) || 0); }
        });
        const cntEl = document.getElementById('lwBulkCount');
        if (cntEl) cntEl.textContent = String(Object.keys(shownPi).length);
        const sumEl = document.getElementById('lwBulkSum');
        if (sumEl) sumEl.textContent = UIUtils.formatNumber(sum);
        const allEl = document.getElementById('lwBulkChkAll');
        if (allEl) allEl.checked = true;
        toggleAllResidualBulk(allEl);
    }

    function toggleAllResidualBulk(src) {
        const on = !!(src && src.checked);
        document.querySelectorAll('#lwBulkResetRows tr[data-row]').forEach(function(tr) {
            if (tr.style.display === 'none') return;
            const cb = tr.querySelector('input[type=checkbox]');
            if (cb) cb.checked = on;
        });
    }

    async function saveResidualBulkCleanup() {
        if (!_canAdjustWip()) { UIUtils.toast('수정 권한이 있는 사용자만 사용할 수 있습니다.', 'warning'); return; }
        const date = (document.getElementById('lwBulkResetDate') || {}).value || new Date().toISOString().slice(0, 10);
        const note = ((document.getElementById('lwBulkResetNote') || {}).value || '').trim() || '재고 실사 조정';
        const author = _currentUserName();

        const trs = Array.prototype.slice.call(document.querySelectorAll('#lwBulkResetRows tr[data-row]'));
        // 품목(data-pi)별로 LOT 라인을 모은다
        const byProd = {};
        trs.forEach(function(tr) {
            if (tr.style.display === 'none') return;
            const pi = tr.getAttribute('data-pi');
            const seq = tr.getAttribute('data-seq');
            const chk = document.getElementById('lwBulkChk' + seq);
            const book = Math.round(Number(tr.getAttribute('data-cur')) || 0);
            const inputVal = Math.round(Number((document.getElementById('lwBulkTgt' + seq) || {}).value) || 0);
            // 체크 해제된 라인은 변경 없음(장부값 유지)
            const counted = (chk && chk.checked) ? inputVal : book;
            if (!byProd[pi]) {
                byProd[pi] = {
                    carModel: tr.getAttribute('data-cm') || '',
                    partName: tr.getAttribute('data-pn') || '',
                    color: tr.getAttribute('data-cl') || '',
                    packUnit: Number(tr.getAttribute('data-pack')) || 0,
                    book: 0, counted: 0, invalid: false,
                    stocktakeLots: [], unassignedCounted: 0
                };
            }
            const p = byProd[pi];
            p.book += book;
            if (counted < 0) { p.invalid = true; return; }
            p.counted += counted;
            const pl = tr.getAttribute('data-pl') || '';
            const il = tr.getAttribute('data-il') || '';
            if (pl && il) p.stocktakeLots.push({ paintLot: pl, injLot: il, qty: counted });
            else p.unassignedCounted += counted;
        });

        const targets = [];
        let skipped = 0;
        Object.keys(byProd).forEach(function(pi) {
            const p = byProd[pi];
            if (p.invalid) { skipped++; return; }
            if (p.counted === p.book) return; // 변경 없음
            targets.push(p);
        });

        if (!targets.length) {
            UIUtils.toast(skipped ? '반영할 품목이 없습니다. (잘못된 입력 제외)' : '변경된 값이 없습니다.', 'info');
            return;
        }

        let plusTot = 0, minusTot = 0;
        targets.forEach(function(t) {
            const d = t.counted - t.book;
            if (d > 0) plusTot += d; else minusTot += -d;
        });
        const msg = `${targets.length}개 품목의 재고 실사를 반영합니다.`
            + ` 감소 ${UIUtils.formatNumber(minusTot)} EA · 증가 ${UIUtils.formatNumber(plusTot)} EA.`
            + (skipped ? ` (잘못된 입력 ${skipped}개 품목 제외)` : '')
            + ` 보정 후 잔량은 잔량 재고 현황에 LOT 구분과 함께 남고, 검사 대기에는 올라가지 않습니다. 반영할까요?`;

        UIUtils.confirm(msg, async function() {
            await _applyResidualBulkCleanup(targets, { plus: plusTot, minus: minusTot }, date, note, author);
        });
    }

    async function _applyResidualBulkCleanup(targets, totals, date, note, author) {
        let done = 0;
        const day = String(date || '').slice(0, 10);
        try {
            for (let i = 0; i < targets.length; i++) {
                const t = targets[i];
                const diff = Math.round(Number(t.counted) || 0) - Math.round(Number(t.book) || 0);
                if (diff === 0) { done++; continue; }

                // 같은 품목·같은 날짜의 기존 재고 실사 기록은 이번 실사로 대체한다.
                // (재고 실사는 "현재 실물 = N개" 를 확정하는 것이므로, 같은 날 다시 세면
                //  이전 값이 아니라 새 값이 곧 현재고여야 한다. 안 그러면 "17 → 0" 같은
                //  이전 오입력이 최신으로 남아 품목이 잔량 현황에서 사라진다.)
                const stale = (_getLaserWorks()).filter(function(w) {
                    return w && w.isResidualStocktake && !w.isResidualAuditOnly
                        && (w.carModel || '') === t.carModel
                        && (w.partName || '') === t.partName
                        && (w.color || '') === (t.color || '')
                        && String(w.date || '').slice(0, 10) === day;
                });
                for (let s = 0; s < stale.length; s++) {
                    try { await Storage.remove(STORE_LASER, stale[s].id); } catch (e) {}
                }

                // 실사 수량이 그 시점의 잔량이 된다(차이 출고만 하면 LOT 재생과 어긋나 0이 될 수 있음).
                // stocktakeLots: LOT별 실사 수량 — 이걸로 원장 재생 시 LOT 구분이 유지된다.
                const stLots = (t.stocktakeLots || []).filter(function(l) { return l && l.paintLot && l.injLot; });
                await Storage.add(STORE_LASER, {
                    date: date,
                    carModel: t.carModel,
                    partName: t.partName,
                    color: t.color,
                    quantity: Math.abs(diff),
                    note: note,
                    packUnit: t.packUnit,
                    isManual: true,
                    isResidualManualIn: diff > 0,
                    isResidualManualOut: diff < 0,
                    isResidualStocktake: true,
                    stocktakeCountedQty: t.counted,
                    stocktakeBookQty: t.book,
                    stocktakeLots: stLots.length ? stLots : null,
                    stocktakeUnassignedCounted: Math.max(0, Math.round(Number(t.unassignedCounted) || 0)),
                    author: author
                });
                done++;
            }
        } catch (e) {
            console.error('[LaserWip] saveResidualBulkCleanup failed:', e);
            UIUtils.toast('재고 실사 반영 중 오류가 발생했습니다. ' + done + '건까지 반영됨: ' + (e && e.message ? e.message : '오류'), 'error');
            refresh();
            return;
        }

        UIUtils.closeModal();
        const _t = totals || {};
        UIUtils.toast(`레이져 포장 잔량 재고 실사 ${done}개 품목 반영 완료 — 감소 ${UIUtils.formatNumber(_t.minus || 0)} · 증가 ${UIUtils.formatNumber(_t.plus || 0)} EA`, 'success');
        refresh();
    }

    // 진단용: 재고 실사한 품목이 잔량 현황에 왜 안 뜨는지 단계별로 보여준다. (콘솔에서 호출)
    function _diagnoseResidualStocktake() {
        const all = _getLaserWorks();
        const sts = all.filter(function(w) { return w && w.isResidualStocktake && !w.isResidualAuditOnly; });
        const rows = _calcLaserResidualWip();
        const rowKey = function(x) { return (x.carModel||'') + '||' + (x.partName||'') + '||' + (x.color||''); };
        const inRows = new Set(rows.map(rowKey));
        return sts.map(function(w) {
            const k = (w.carModel||'') + '||' + (w.partName||'') + '||' + (w.color||'');
            let detail = null, detErr = null;
            try { detail = _calcResidualLotDetail(w.carModel, w.partName, w.color); }
            catch (e) { detErr = String(e && e.message || e); }
            const lastSt = _latestResidualStocktake(w.carModel, w.partName, w.color);
            let movementAfter = null;
            try { movementAfter = _hasResidualMovementAfter(w.carModel, w.partName, w.color, lastSt); } catch (e) {}
            return {
                품명: w.partName, 컬러: w.color, 차종: w.carModel, 일자: w.date,
                실사수량: w.stocktakeCountedQty, 장부: w.stocktakeBookQty, 조정량: w.quantity,
                면제품목: _isResidualExemptProduct(w.carModel, w.partName),
                calc결과: detErr ? ('ERROR: ' + detErr)
                    : { lots: (detail.lots||[]).map(function(l){return l.paintLot+'/'+l.injLot+':'+l.qty;}), manualAdj: detail.manualAdj, unmatched: detail.unmatched },
                calc잔량: detail ? _residualQtyFromLotDetail(detail) : null,
                최근실사찾음: !!lastSt,
                실사후이동있음: movementAfter,
                최종행에포함: inRows.has(k),
                같은품명행키: rows.filter(function(x){return x.partName===w.partName;}).map(rowKey)
            };
        });
    }

    return { init, render, refresh, switchTab, openTab, _activeTabId, isAfterLaserDrainProduct,
             isResidualExemptProduct: _isResidualExemptProduct,
             _diagnoseResidualStocktake,
             openManualInput,
             openResidualBulkCleanup, saveResidualBulkCleanup, filterResidualBulkCleanup, toggleAllResidualBulk,
             scrollToResidualStocktakeHist, openResidualStocktakeHistWindow,
             openAfterLaserInput, onAfterCarChange, onAfterPartChange, saveAfterLaserInput,
             openAfterLaserOut, onOutCarChange, onOutPartChange, saveAfterLaserOut,
             openEditManualEntry, saveEditManualEntry, removeManualEntry,
             onEditManualCarChange, onEditManualPartChange,
             openResidualInput, onResidualInCarChange, onResidualInPartChange, saveResidualInput,
             openResidualOut, onResidualOutCarChange, onResidualOutPartChange, onResidualOutColorChange, onResidualOutLotPick, saveResidualOut,
             syncInspectionResidualOut,
             openEditResidualManualEntry, saveEditResidualManualEntry, removeResidualManualEntry,
             onEditResidualCarChange, onEditResidualPartChange,
             openEditLaserWorkIdentity, saveEditLaserWorkIdentity,
             onEditLaserIdCarChange, onEditLaserIdPartChange,
             getWipStock, getWipLotDetail, _calcWip, showWipDetail, showResidualDetail,
             getAfterLaserFlowRows: _buildAfterLaserFlowRows,
             filterHistoryByPaintLot,
             applyListFilter, clearListFilter, applyFlowDateFilter, resetFlowDatesToMonth,
             openHistRouteLink,
             openUnmatchedActionModal, confirmUnmatchedAction, openBulkUnmatchedReset, confirmBulkUnmatchedReset,
             openUnmatchedActionEdit, saveUnmatchedActionEdit, deleteUnmatchedAction,
             getResidualQty, getResidualQtyAsync, ensureResidualReady, isResidualHistoryResetsLoaded,
             _calcLaserResidualWip,
             adjustAfterLaserFromPopup, adjustResidualFromPopup,
             openAdjustAfterLaserModal, saveAdjustAfterLaserModal,
             openAdjustResidualModal, saveAdjustResidualModal,
             openAdjustAfterLaserLotModal, saveAdjustAfterLaserLotModal,
             openAdjustResidualSingleLotModal, saveAdjustResidualSingleLotModal,
             openAdjustResidualLotModal, saveAdjustResidualLotModal,
             addAdjustResAllLotRow, removeAdjustResAllLotRow, onAdjustResAllLotQtyInput, onAdjustResAllTotalQtyInput,
             openAssignResidualLotModal, saveAssignResidualLotModal, _fillAssignLot, confirmDeleteUnassignedResidual,
             _openAfterLaserOutForPart, _openAfterLaserInForPart,
             _openResidualOutForPart, _openResidualInForPart,
             _validateLotFormat, _checkLotFormat };
})();
