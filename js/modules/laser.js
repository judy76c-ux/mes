/**
 * 레이져 공정 모듈 (작업일지 및 검사일지)
 */

var LaserWorkModule = (function() {
    const STORE = DB.STORES.LASER_WORK_LOG;
    const MACHINES = ['1호기', '2호기', '3호기'];
    let _standbyItems = []; // 레이저 대기품 캐시 (모달 열 때 갱신)
    let _selectedLots = []; // 다중 도장LOT (내부 저장용, 대기품 선택 시 자동 채움)
    let _editOwnLots = [];  // 수정/이어서 입력 중인 작업일지가 이미 소진해 둔 LOT (대기품 스냅샷에는 빠져 있음)
    let _selectedCarModel = '';
    let _selectedPartName = '';
    let _selectedColor = '';
    let _externalWorkers = [];
    let _qcPhotos = { First: null, Middle: null, Last: null }; // { name, url }

    // background cache warm → 레이져 작업 화면 1회 재렌더 (뒤늦게 로드되는 스토어 반영)
    let _cacheWarmUnsub = null;
    let _cacheWarmRefreshTimer = null;
    function _bindCacheWarmRefreshOnce() {
        if (typeof Storage === 'undefined' || typeof Storage.onCacheWarm !== 'function') return;
        if (_cacheWarmUnsub) return;

        const watch = new Set([
            DB.STORES.PRODUCTS,
            DB.STORES.PAINTING_WORK,
            DB.STORES.LASER_WORK_LOG
        ].filter(Boolean));

        _cacheWarmUnsub = Storage.onCacheWarm(function(storeName) {
            // 현재 화면이 레이져 작업일지일 때만 (컨테이너 존재로 판단)
            if (!document.getElementById('lwInProgressTableBody')) return;
            if (storeName !== '*' && !watch.has(storeName)) return;

            // 과도한 리렌더 방지: 디바운스 (마지막 워밍 이벤트 기준)
            clearTimeout(_cacheWarmRefreshTimer);
            _cacheWarmRefreshTimer = setTimeout(function() {
                _cacheWarmRefreshTimer = null;
                try { search(); } catch (e) {}
            }, 250);
        });
    }

    // ── 관리자 통보 헬퍼 (painting.js와 동일 패턴) ──────────────────────
    function _getNotifyUsersByRole() {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.getUsers !== 'function') return [];
        const users = AuthModule.getUsers() || [];
        const roleMap = (AuthModule.ROLES || []).reduce(function(map, role) {
            map[role.key] = role;
            return map;
        }, {});
        return users
            .filter(function(user) { return user && user.active !== false; })
            .map(function(user) {
                const role = roleMap[user.role] || null;
                return {
                    id: String(user.id || ''),
                    name: String(user.displayName || user.username || user.id || ''),
                    role: String(user.role || ''),
                    roleLabel: role ? role.label : String(user.role || ''),
                    roleColor: role ? role.color : 'var(--text-muted)'
                };
            });
    }

    function _buildNotifySelectorHtml(prefix, helpText) {
        const users = _getNotifyUsersByRole();
        if (!users.length) {
            return '<div style="margin-top:8px;padding:10px 12px;border:1px dashed rgba(239,68,68,0.35);border-radius:6px;font-size:0.8rem;color:var(--text-muted);">선택 가능한 통보 대상 사용자가 없습니다.</div>';
        }
        const groups = {};
        users.forEach(function(user) {
            const key = user.role || '__none__';
            if (!groups[key]) groups[key] = { label: user.roleLabel, color: user.roleColor, items: [] };
            groups[key].items.push(user);
        });
        const roleBlocks = Object.keys(groups).map(function(key) {
            const group = groups[key];
            return '<div style="display:flex;flex-direction:column;gap:8px;">' +
                '<div style="font-size:0.78rem;font-weight:700;color:' + group.color + ';">' + group.label + '</div>' +
                '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;">' +
                group.items.map(function(user) {
                    const checked = (typeof AuthModule !== 'undefined' && AuthModule.shouldPrecheckProdNotify)
                        ? AuthModule.shouldPrecheckProdNotify(user.id, { defaultChecked: false })
                        : false;
                    return '<label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid rgba(239,68,68,0.18);border-radius:8px;background:#fff;cursor:pointer;">' +
                        '<input type="checkbox" class="' + prefix + '-notify-user" value="' + user.id + '"' +
                        (checked ? ' checked' : '') + ' style="width:16px;height:16px;accent-color:#dc2626;">' +
                        '<span style="font-size:0.82rem;color:var(--text-primary);font-weight:600;">' + user.name + '</span>' +
                        '</label>';
                }).join('') +
                '</div>' +
                '</div>';
        }).join('');
        return '<div style="margin-top:8px;border:1px solid rgba(239,68,68,0.25);border-radius:8px;background:#fff;padding:10px;">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">' +
            '<div style="font-size:0.8rem;font-weight:700;color:#dc2626;">통보 대상 선택</div>' +
            '<button type="button" class="btn btn-outline btn-sm" onclick="LaserWorkModule.toggleNotifyUsers(\'' + prefix + '\', true)">전체 선택</button>' +
            '</div>' +
            '<div style="font-size:0.76rem;color:var(--text-muted);margin-bottom:10px;">' + helpText +
            ' 선택한 담당자는 저장되어 다음에도 미리 선택됩니다.</div>' +
            '<div id="' + prefix + 'NotifyUserWrap" style="display:flex;flex-direction:column;gap:12px;max-height:180px;overflow:auto;">' + (typeof AuthModule !== 'undefined' && AuthModule.slackChannelOptionHtml ? AuthModule.slackChannelOptionHtml(prefix + '-notify-user') : '') + roleBlocks + '</div>' +
            '</div>';
    }

    function _getSelectedNotifyUsers(prefix) {
        return Array.from(document.querySelectorAll('.' + prefix + '-notify-user:checked'))
            .map(function(el) { return String(el.value || '').trim(); })
            .filter(Boolean);
    }

    function toggleNotifyUsers(prefix, forceCheck) {
        const checks = Array.from(document.querySelectorAll('.' + prefix + '-notify-user:not([data-slack-channel])'));
        if (!checks.length) return;
        const shouldCheck = typeof forceCheck === 'boolean'
            ? forceCheck
            : checks.some(function(check) { return !check.checked; });
        checks.forEach(function(check) { check.checked = shouldCheck; });
    }

    function _sendManagerNotification(title, body, recipientIds) {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return;
        if (!Array.isArray(recipientIds) || !recipientIds.length) return;
        AuthModule.sendInternalMessage({
            targetType: 'user',
            targetIds: recipientIds,
            title: title,
            body: body,
            category: 'manager_notice',
            priority: 'high'
        });
        if (typeof AuthModule.saveProdNotifyRecipients === 'function') {
            AuthModule.saveProdNotifyRecipients(recipientIds);
        }
    }

    function _esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function _getLaserWorkerOptions() {
        const users = (typeof AuthModule !== 'undefined' && typeof AuthModule.getUsers === 'function')
            ? (AuthModule.getUsers() || [])
            : [];
        const roleKeys = new Set(['laser_op', 'laser_inspector']);
        const registered = users
            .filter(user => {
                if (!user || user.active === false) return false;
                const keys = Array.isArray(user.roles) ? user.roles : [user.role];
                return keys.some(key => roleKeys.has(String(key || '')));
            })
            .map(user => user.displayName || user.username || user.id)
            .filter(Boolean);
        return [...new Set([...registered, ..._externalWorkers])].sort((a, b) => a.localeCompare(b, 'ko'));
    }

    function _workerSelect(id, label, selectedValue, required = true) {
        const options = [...new Set([..._getLaserWorkerOptions(), selectedValue].filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'ko'));
        return `
            <div class="form-group">
                <label class="form-label">${label}${required ? ' <span style="color:var(--accent-red)">*</span>' : ''}</label>
                <select class="form-select" id="${id}">
                    <option value="">-- 작업자 선택 --</option>
                    ${options.map(name => `<option value="${_esc(name)}" ${name === selectedValue ? 'selected' : ''}>${_esc(name)}</option>`).join('')}
                </select>
            </div>`;
    }

    function _splitDateParts(dateValue, timeValue = '') {
        const rawDate = String(dateValue || '').trim();
        const rawTime = String(timeValue || '').trim();
        if (!rawDate && !rawTime) return null;
        const dateMatch = rawDate.match(/(\d{4})-(\d{2})-(\d{2})/);
        const timeMatch = (rawDate.match(/[ T](\d{2}:\d{2})/) || rawTime.match(/(\d{2}:\d{2})/));
        if (!dateMatch) {
            return { year: '', monthDay: rawDate || '-', time: timeMatch ? timeMatch[1] : '' };
        }
        return {
            year: dateMatch[1],
            monthDay: `${dateMatch[2]}-${dateMatch[3]}`,
            time: timeMatch ? timeMatch[1] : ''
        };
    }

    function _workDateCell(dateValue, timeValue = '') {
        const parts = _splitDateParts(dateValue, timeValue);
        if (!parts) return '<span style="color:var(--text-muted);">-</span>';
        return `
            <div style="display:inline-flex;flex-direction:column;align-items:flex-start;line-height:1.05;min-width:56px;">
                ${parts.year ? `<span style="font-size:0.68rem;color:var(--text-muted);font-weight:600;">${parts.year}</span>` : ''}
                <strong style="font-size:0.92rem;color:var(--text-primary);letter-spacing:0;">${parts.monthDay}</strong>
                ${parts.time ? `<span style="font-size:0.68rem;color:var(--text-secondary);margin-top:2px;">${parts.time}</span>` : ''}
            </div>`;
    }

    function _paintDateCell(row) {
        const lots = Array.isArray(row.paintLots) && row.paintLots.length > 0
            ? row.paintLots.map(lot => lot && lot.paintDate).filter(Boolean)
            : [row.paintDate].filter(Boolean);
        const uniqueDates = [...new Set(lots)];
        if (uniqueDates.length === 0) return '<span style="color:var(--text-muted);">-</span>';
        return `
            <div style="display:flex;flex-direction:column;gap:5px;align-items:flex-start;">
                ${uniqueDates.map(date => _workDateCell(date, '')).join('')}
            </div>`;
    }

    function _lotKey(carModel, partName, color, paintDate, lotNo) {
        return [
            carModel || '',
            partName || '',
            color || '',
            paintDate || '',
            lotNo || ''
        ].join('||');
    }

    function _workLots(work) {
        const rawLots = Array.isArray(work.lots) && work.lots.length > 0
            ? work.lots
            : (work.lotNo ? [{ lotNo: work.lotNo, qty: Number(work.productionQty) || 0 }] : []);
        const fallbackQty = Number(work.productionQty) || 0;
        if (!rawLots.length) return [{ lotNo: '', qty: fallbackQty }];
        const sumQty = rawLots.reduce((sum, lot) => sum + (Number(lot && lot.qty) || 0), 0);
        return rawLots.map(lot => ({
            lotNo: lot && lot.lotNo ? String(lot.lotNo) : '',
            qty: Number(lot && lot.qty) || (rawLots.length === 1 ? fallbackQty : 0)
        })).filter(lot => lot.qty > 0 || lot.lotNo);
    }

    function _selectedLotQtyTotal() {
        return _selectedLots.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0);
    }

    function _mergeLots(lots) {
        const map = {};
        (lots || []).forEach(lot => {
            const paintDate = lot && lot.paintDate ? lot.paintDate : '';
            const lotNo = lot && lot.lotNo ? lot.lotNo : '';
            const key = `${paintDate}||${lotNo}`;
            if (!map[key]) map[key] = { paintDate, lotNo, qty: 0, manual: !!(lot && lot.manual) };
            if (lot && lot.manual) map[key].manual = true;
            map[key].qty += Number(lot && lot.qty) || 0;
        });
        return Object.values(map).filter(lot => lot.paintDate || lot.lotNo || lot.qty > 0);
    }

    function _isAdminUser() {
        try {
            const user = (typeof AuthModule !== 'undefined' && typeof AuthModule.getCurrentUser === 'function')
                ? AuthModule.getCurrentUser()
                : null;
            const roles = Array.isArray(user && user.roles) ? user.roles : [user && user.role];
            return roles.some(role => String(role || '') === 'admin');
        } catch (e) {
            return false;
        }
    }

    function _canWriteLaserWork() {
        try {
            if (_isAdminUser()) return true;
            return typeof AuthModule !== 'undefined' &&
                typeof AuthModule.canWritePage === 'function' &&
                AuthModule.canWritePage('laser-work');
        } catch (e) { /* 무시 */ }
        return false;
    }

    // 완료된 작업일지 "수정"은 "입력"(신규 등록·이어서 입력)과 별개인 "수정/보정" 권한으로 게이트한다.
    function _canAdjustLaserWork() {
        try {
            if (_isAdminUser()) return true;
            return typeof AuthModule !== 'undefined' &&
                typeof AuthModule.canAdjustPage === 'function' &&
                AuthModule.canAdjustPage('laser-work');
        } catch (e) { /* 무시 */ }
        return false;
    }

    function _normalizeFlowKey(value) {
        return String(value || '').trim().replace(/\s+/g, '').replace(/[-_]/g, '');
    }

    function _normalizeLookupText(value) {
        return String(value || '')
            .trim()
            .toLowerCase()
            .replace(/\s+/g, '')
            .replace(/[\[\]\(\)\{\}_-]/g, '');
    }

    function _lookupTokens(value) {
        return String(value || '')
            .toLowerCase()
            .replace(/[\[\]\(\)\{\}_\-\/]/g, ' ')
            .split(/\s+/)
            .map(t => t.trim())
            .filter(t => t.length >= 2);
    }

    function _isLaserProcessName(value) {
        const key = _normalizeFlowKey(value);
        const lower = String(value || '').trim().toLowerCase();
        return key === '레이저' || key === '레이져' || lower.includes('laser');
    }

    // 제품 공정(process1~4)에 도장 공정이 포함되는지 검사 (사출→레이저 직결 품목은 도장 LOT가 없음)
    function _hasPaintingProcess(prod) {
        if (!prod) return true; // 제품 미확인 시 기존 동작 유지(도장LOT 필수)
        return [prod.process1, prod.process2, prod.process3, prod.process4].some(v => {
            const s = String(v || '').replace(/\s+/g, '');
            return s.includes('도장') || s.toUpperCase().includes('PAINT');
        });
    }

    function _firstFilled(obj, keys) {
        for (const key of keys) {
            const value = obj && obj[key];
            if (value !== undefined && value !== null && String(value).trim() !== '') return value;
        }
        return '';
    }

    function _productCarName(prod) {
        return _firstFilled(prod, ['carModel', 'model', 'vehicleModel', 'car']);
    }

    function _productPartName(prod) {
        return _firstFilled(prod, ['partName', 'productName', 'itemName', 'name']);
    }

    function _productColorName(prod) {
        return _firstFilled(prod, ['color', 'colorName', 'paintColor']);
    }

    function _hasLaserProcess(prod) {
        if (!prod) return false;
        return [prod.process1, prod.process2, prod.process3, prod.process4]
            .some(_isLaserProcessName);
    }

    // 제품 기초에 레이저 C.TIME 구성이 없을 때 쓰는 지그 로딩/언로딩 기본값(초) — settings.js와 동일
    const LASER_DEFAULT_JIG_SEC = 15;

    function _getLaserProcessSpec(prod) {
        if (!prod) return null;
        for (let i = 1; i <= 4; i++) {
            const proc = _firstFilled(prod, [`process${i}`, `proc${i}`]);
            if (_isLaserProcessName(proc)) {
                const ct = _firstFilled(prod, [`ct${i}`, `cTime${i}`, `ctime${i}`, `cycleTime${i}`, `cycle${i}`, `C_TIME${i}`]);
                const cvt = _firstFilled(prod, [`cvt${i}`, `CVT${i}`, `Cvt${i}`]);
                // C.TIME(ct) = 총 CT(각인기 CT + 지그 로딩/언로딩). 구성값이 없는 기존 제품은 C.TIME 전체를 각인기 CT로 본다.
                const totalCt = Number(String(ct || '').replace(/[^0-9.]/g, '')) || 0;
                const engRaw = String(prod[`engraveCt${i}`] == null ? '' : prod[`engraveCt${i}`]).trim();
                const jigRaw = String(prod[`jigCt${i}`] == null ? '' : prod[`jigCt${i}`]).trim();
                const jigCt = Number(jigRaw.replace(/[^0-9.]/g, '')) || 0;
                let engraveCt = Number(engRaw.replace(/[^0-9.]/g, '')) || 0;
                let jigSec = jigCt;
                if (!engRaw && jigRaw) engraveCt = Math.max(0, totalCt - jigCt);
                if (!engRaw && !jigRaw) {
                    // 구성 미입력 제품: 지그 기본 15초, 각인기 CT = C.TIME − 15 (C.TIME이 15초 이하면 전체를 각인기 CT로)
                    if (totalCt > LASER_DEFAULT_JIG_SEC) { jigSec = LASER_DEFAULT_JIG_SEC; engraveCt = totalCt - LASER_DEFAULT_JIG_SEC; }
                    else { jigSec = 0; engraveCt = totalCt; }
                }
                return {
                    ct, cvt, processIndex: i,
                    engraveCt: engraveCt || '',
                    jigCt: jigSec,
                    // 각인 시간 기본값 = 기본 정보의 각인기 CT.
                    // 예전에는 각인기 CT가 없으면 CVT로 떨어졌는데, CVT는 개수라 초로 쓰면 엉뚱한 값이 찍혔다.
                    cycleSec: engraveCt || ''
                };
            }
        }
        return null;
    }

    function _productNameValues(prod) {
        return [
            _productPartName(prod),
            prod && prod.displayName,
            prod && prod.code
        ].filter(Boolean);
    }

    function _nameMatchScore(inputName, prod) {
        const inputKey = _normalizeLookupText(inputName);
        if (!inputKey) return 0;
        const inputTokens = _lookupTokens(inputName);
        let best = 0;
        _productNameValues(prod).forEach(name => {
            const nameKey = _normalizeLookupText(name);
            if (!nameKey) return;
            if (nameKey === inputKey) best = Math.max(best, 100);
            if (nameKey.includes(inputKey) || inputKey.includes(nameKey)) best = Math.max(best, 70);
            const nameTokens = _lookupTokens(name);
            const matched = nameTokens.reduce((sum, token) => {
                return sum + (inputTokens.some(t => t === token || t.includes(token) || token.includes(t)) ? 1 : 0);
            }, 0);
            if (matched > 0) best = Math.max(best, Math.min(65, matched * 18));
        });
        return best;
    }

    function _colorMatchScore(inputColor, prod) {
        const colorKey = _normalizeLookupText(inputColor);
        if (!colorKey) return 0;
        const prodKey = _normalizeLookupText(_productColorName(prod));
        if (!prodKey) return 0;
        if (prodKey === colorKey) return 30;
        if (prodKey.includes(colorKey) || colorKey.includes(prodKey)) return 18;
        const colorTokens = _lookupTokens(inputColor);
        const prodTokens = _lookupTokens(_productColorName(prod));
        return prodTokens.some(token => colorTokens.some(t => t === token || t.includes(token) || token.includes(t))) ? 10 : -8;
    }

    function _findProductForWork(carModel, partName, color) {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const carKey = _normalizeLookupText(carModel);
        const scored = new Map();

        function addCandidate(prod, baseScore) {
            if (!prod) return;
            const candidateKey = prod.id || `${_productCarName(prod)}||${_productPartName(prod)}||${_productColorName(prod)}`;
            const spec = _getLaserProcessSpec(prod);
            let score = baseScore;
            if (_hasLaserProcess(prod)) score += 35;
            if (spec && (spec.ct || spec.cvt)) score += 45;
            const current = scored.get(candidateKey);
            if (!current || score > current.score) scored.set(candidateKey, { product: prod, score });
        }

        products.forEach(prod => {
            if (carKey && _normalizeLookupText(_productCarName(prod)) !== carKey) return;
            const nameScore = _nameMatchScore(partName, prod);
            if (partName && nameScore <= 0) return;
            const baseScore = 100 + nameScore + _colorMatchScore(color, prod);
            addCandidate(prod, baseScore);

            const linked = products.filter(other =>
                other && prod && (
                    (prod.linkedProductId && other.id === prod.linkedProductId) ||
                    (other.linkedProductId && prod.id && other.linkedProductId === prod.id)
                ) &&
                (!carKey || _normalizeLookupText(_productCarName(other)) === carKey)
            );
            linked.forEach(other => addCandidate(other, baseScore - 20));
        });

        const candidates = [...scored.values()].sort((a, b) => b.score - a.score);
        return candidates[0] && candidates[0].score >= 120 ? candidates[0].product : null;
    }

    function _getLaserCycleSpec(carModel, partName, color) {
        const prod = _findProductForWork(carModel, partName, color);
        if (!prod) return { ct: '', cvt: '', cycleSec: '', packUnit: '', foundProduct: false, foundProcess: false };
        const packUnit = _firstFilled(prod, ['packUnit', 'packingUnit', 'packageUnit', 'packQty', 'packingQty']);
        const spec = _getLaserProcessSpec(prod);
        if (spec) return { ...spec, packUnit, foundProduct: true, foundProcess: true };
        return { ct: '', cvt: '', cycleSec: '', packUnit, foundProduct: true, foundProcess: false };
    }

    function _toNumber(value) {
        return Number(String(value == null ? '' : value).replace(/,/g, '')) || 0;
    }

    function _splitFullBoxQty(qty, packUnit) {
        const total = Math.max(0, _toNumber(qty));
        const unit = _toNumber(packUnit);
        if (unit <= 0) return { packUnit: 0, fullBoxQty: total, residualQty: 0, boxCount: 0 };
        const boxCount = Math.floor(total / unit);
        const fullBoxQty = boxCount * unit;
        return { packUnit: unit, fullBoxQty, residualQty: total - fullBoxQty, boxCount };
    }

    function _fmtLaserMinutes(min) {
        const n = Number(min) || 0;
        if (n <= 0) return '00 min';
        if (n < 10) return `${n.toFixed(1)} min`;
        return `${Math.round(n)} min`;
    }

    // 완료시간 예상치의 각인 시간은 실제 입력된 각인 시간(프로그램 기록값)을 쓰고, 없으면 제품기초 각인기 CT를 쓴다.
    function _effectiveEngravingCt(spec) {
        const liveInput = document.getElementById('lwEngravingTime');
        const live = liveInput ? Number(liveInput.value) || 0 : 0;
        return live > 0 ? live : (Number(spec && spec.engraveCt) || 0);
    }

    // 1사이클 = 각인 시간 + 제품기초 지그 로딩/언로딩 시간
    function _laserCycleSeconds(spec) {
        const engrave = _effectiveEngravingCt(spec);
        if (engrave <= 0) return 0;
        return engrave + (Number(spec && spec.jigCt) || 0);
    }

    function _laserEstimateMinutes(spec) {
        const cycle = _laserCycleSeconds(spec);
        const cvt = Number(spec && spec.cvt) || 0;
        const qtyInput = document.getElementById('lwQuantity');
        const qtyValue = qtyInput && String(qtyInput.value || '').trim() !== '' ? Number(qtyInput.value) : 0;
        const qty = qtyValue || _selectedLotQtyTotal();
        if (cycle <= 0 || cvt <= 0 || qty <= 0) return 0;
        return (qty / cvt) * cycle / 60;
    }

    function _timeToMinutes(value) {
        const m = String(value || '').match(/^(\d{1,2}):(\d{2})$/);
        if (!m) return null;
        return Number(m[1]) * 60 + Number(m[2]);
    }

    function updateHourlyStandardQtyDisplay(spec) {
        const displayEl = document.getElementById('lwHourlyStandardQty');
        if (!displayEl) return;

        const cycleSeconds = _laserCycleSeconds(spec);
        const cvt = Number(spec && spec.cvt) || 0;
        if (cycleSeconds <= 0 || cvt <= 0) {
            displayEl.textContent = '';
            return;
        }

        const hourlyQty = Math.round((3600 / cycleSeconds) * cvt);
        displayEl.textContent = `시간당 표준수량: ${UIUtils.formatNumber(hourlyQty)}개`;
    }

    function _minutesToTime(total) {
        const mins = ((Math.round(Number(total) || 0) % 1440) + 1440) % 1440;
        const h = String(Math.floor(mins / 60)).padStart(2, '0');
        const m = String(mins % 60).padStart(2, '0');
        return `${h}:${m}`;
    }

    // 레이저 표준 완료시간 계산에서 제외하는 점심·석식 시간
    const LASER_BREAKS = [
        { s: 12 * 60 + 30, e: 13 * 60 + 30 }, // 점심 12:30~13:30
        { s: 17 * 60 + 30, e: 18 * 60 }        // 석식 17:30~18:00
    ];

    function _addLaserWorkingMinutes(startMin, workMinutes) {
        let cursor = Number(startMin) || 0;
        let remaining = Math.max(0, Number(workMinutes) || 0);
        let guard = 0;

        while (remaining > 0 && guard++ < 32) {
            const dayStart = Math.floor(cursor / 1440) * 1440;
            const dayMinute = cursor - dayStart;
            const nextBreak = LASER_BREAKS.find(b => b.e > dayMinute);

            if (!nextBreak) {
                cursor += remaining;
                remaining = 0;
                break;
            }

            const breakStart = dayStart + nextBreak.s;
            const breakEnd = dayStart + nextBreak.e;
            if (cursor >= breakStart) {
                cursor = breakEnd;
                continue;
            }

            const available = breakStart - cursor;
            if (remaining <= available) {
                cursor += remaining;
                remaining = 0;
            } else {
                remaining -= available;
                cursor = breakEnd;
            }
        }
        return cursor;
    }

    function _fmtProgramDateYYMMDD(dateValue) {
        const match = String(dateValue || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (!match) return '';
        return `${match[1].slice(2)}${match[2]}${match[3]}`;
    }

    function _laserProgramGuideName(partName, dateValue) {
        const name = String(partName || '').trim();
        const ymd = _fmtProgramDateYYMMDD(dateValue);
        if (!name && !ymd) return '품명+작업일날짜(YYMMDD)';
        return `${name || '품명'}-${ymd || 'YYMMDD'}`;
    }

    function updateLaserGuideChecks() {
        const partName = _selectedPartName || _inputValue('lwPartName') || _inputValue('lwSbPart') || '';
        const dateValue = _inputValue('lwDate');
        const programGuide = _laserProgramGuideName(partName, dateValue);
        const guideEl = document.getElementById('lwProgramGuideName');
        const hiddenProgramEl = document.getElementById('lwProgramName');
        const hiddenLensEl = document.getElementById('lwLensHeight');
        const programCheck = document.getElementById('lwProgramNameChecked');
        const lensPointerCheck = document.getElementById('lwLensPointerChecked');
        const lensRulerCheck = document.getElementById('lwLensRulerChecked');
        if (guideEl) guideEl.textContent = programGuide;
        if (hiddenProgramEl) hiddenProgramEl.value = programCheck && programCheck.checked ? programGuide : '';
        if (hiddenLensEl) {
            const checkedMethods = [
                lensPointerCheck && lensPointerCheck.checked ? '포인터' : '',
                lensRulerCheck && lensRulerCheck.checked ? '자' : ''
            ].filter(Boolean);
            hiddenLensEl.value = checkedMethods.length ? `${checkedMethods.join('/')} 375mm 확인` : '';
        }
    }

    function updatePackUnitDisplay() {
        const el = document.getElementById('lwPackUnitDisplay');
        if (!el) return;
        const spec = _getLaserCycleSpec(_selectedCarModel, _selectedPartName, _selectedColor);
        const packQty = Number(String((spec && spec.packUnit) || '').replace(/,/g, '')) || 0;
        const qtyInput = document.getElementById('lwQuantity');
        const qtyValue = qtyInput && String(qtyInput.value || '').trim() !== '' ? Number(qtyInput.value) : 0;
        const workQty = qtyValue || _selectedLotQtyTotal();
        const fullBoxCount = packQty > 0 && workQty > 0 ? Math.floor(workQty / packQty) : 0;
        const residualQty = packQty > 0 && workQty > 0 ? workQty - (fullBoxCount * packQty) : 0;
        el.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:flex-end;gap:12px;flex-wrap:wrap;font-weight:800;">
                <span>박스 당 포장 수량 : <strong style="font-size:1.18rem;color:var(--accent-blue);">${packQty ? UIUtils.formatNumber(packQty) : '000'}</strong>개</span>
                <span style="color:var(--text-muted);">|</span>
                <span>예상 박스 <strong style="font-size:1.18rem;color:var(--accent-blue);">${UIUtils.formatNumber(fullBoxCount || 0)}</strong> BOX</span>
                <span style="color:var(--text-muted);font-size:0.78rem;">(포장·잔량은 외관검사에서 처리)</span>
            </div>`;
    }

    // 완료 지연 사유 판정 여유 — 표준 완료시간 이후 15분까지는 사유 입력 없이 허용
    const OVERTIME_GRACE_MINUTES = 15;

    function updateStandardEndTime(forceFill = false) {
        const startEl = document.getElementById('lwStartTime');
        const endEl = document.getElementById('lwEndTime');
        const hintEl = document.getElementById('lwStandardEndHint');
        if (!startEl || !endEl) return;
        const startMin = _timeToMinutes(startEl.value);
        const spec = _getLaserCycleSpec(_selectedCarModel, _selectedPartName, _selectedColor);
        const estimateMin = _laserEstimateMinutes(spec);
        if (startMin === null || estimateMin <= 0) {
            if (hintEl) hintEl.textContent = '';
            endEl.dataset.standardEnd = '';
            endEl.dataset.graceEnd = '';
            endEl.dataset.graceMinutes = '';
            return;
        }
        const graceMin = OVERTIME_GRACE_MINUTES;
        const standardEndMin = _addLaserWorkingMinutes(startMin, estimateMin);
        const graceEndMin = _addLaserWorkingMinutes(standardEndMin, graceMin);
        const standardEnd = _minutesToTime(standardEndMin);
        const graceEnd = _minutesToTime(graceEndMin);
        endEl.dataset.standardEnd = standardEnd;
        endEl.dataset.graceEnd = graceEnd;
        endEl.dataset.graceMinutes = String(graceMin);
        const autoManaged = endEl.dataset.standardAuto === '1';
        if (forceFill || !endEl.value || autoManaged) {
            endEl.value = standardEnd;
            endEl.dataset.standardAuto = '1';
        }
        if (hintEl) {
            hintEl.textContent = `표준 완료시간은 ${standardEnd} 입니다 (점심·석식 제외, ${graceMin}분 여유 → ${graceEnd}까지 지연 사유 없음)`;
        }
        updateOvertimeReasonVisibility();
    }

    function markEndTimeManual() {
        const endEl = document.getElementById('lwEndTime');
        if (endEl) endEl.dataset.standardAuto = '0';
        updateOvertimeReasonVisibility();
    }

    function _isEndOverStandard() {
        const startEl = document.getElementById('lwStartTime');
        const endEl = document.getElementById('lwEndTime');
        if (!startEl || !endEl || !startEl.value || !endEl.value) return false;
        const startMin = _timeToMinutes(startEl.value);
        const endMinRaw = _timeToMinutes(endEl.value);
        // 지연 사유는 표준 완료시간 + 15분 여유(graceEnd)를 넘을 때만 요구한다.
        const thresholdRaw = _timeToMinutes(endEl.dataset.graceEnd || endEl.dataset.standardEnd);
        if (startMin === null || endMinRaw === null || thresholdRaw === null) return false;
        const normalizeAfterStart = value => value < startMin ? value + 1440 : value;
        return normalizeAfterStart(endMinRaw) > normalizeAfterStart(thresholdRaw);
    }

    function updateOvertimeReasonVisibility() {
        const wrap = document.getElementById('lwOvertimeReasonWrap');
        const stdEl = document.getElementById('lwOvertimeStandardTime');
        const endEl = document.getElementById('lwEndTime');
        const show = _isEndOverStandard();
        if (wrap) wrap.style.display = show ? 'block' : 'none';
        if (stdEl) {
            const standardEnd = (endEl && endEl.dataset.standardEnd) || '-';
            const graceEnd = (endEl && endEl.dataset.graceEnd) || '';
            const graceMin = (endEl && endEl.dataset.graceMinutes) || '';
            stdEl.textContent = graceEnd
                ? `${standardEnd} (여유 ${graceMin}분 → ${graceEnd})`
                : standardEnd;
        }
    }

    // 표준 완료시간을 초과했을 때 관리자에게 즉시 통보한다.
    function notifyOvertimeManager() {
        const reason = _inputValue('lwOvertimeReason');
        if (!reason) {
            UIUtils.toast('완료 지연 사유를 먼저 입력하세요.', 'warning');
            _focusInput('lwOvertimeReason');
            return;
        }
        const recipients = _getSelectedNotifyUsers('lwOvertime');
        if (!recipients.length) {
            UIUtils.toast('통보할 담당자를 선택하세요.', 'warning');
            return;
        }
        const carModel = _selectedCarModel || _inputValue('lwCarModel') || _inputValue('lwSbCar');
        const partName = _selectedPartName || _inputValue('lwPartName') || _inputValue('lwSbPart');
        const endEl = document.getElementById('lwEndTime');
        const standardEnd = (endEl && endEl.dataset.standardEnd) || '-';
        const graceEnd = (endEl && endEl.dataset.graceEnd) || standardEnd;
        const graceMin = (endEl && endEl.dataset.graceMinutes) || '';
        const actualEnd = _inputValue('lwEndTime');

        _sendManagerNotification(
            '레이져 작업 완료 지연 통보',
            `[${carModel || '-'} / ${partName || '-'}]\n표준 완료시간: ${standardEnd}\n여유 기준(+${graceMin || 15}분): ${graceEnd}\n실제 완료시간: ${actualEnd}\n사유: ${reason}`,
            recipients
        );

        const hidden = document.getElementById('lwOvertimeNotified');
        if (hidden) hidden.value = '1';
        const badge = document.getElementById('lwOvertimeNotifiedBadge');
        if (badge) badge.style.display = 'inline';
        UIUtils.toast('관리자에게 통보했습니다.', 'success');
    }

    function _updateLaserCycleEstimate(spec) {
        const detail = document.getElementById('lwLaserCycleDetail');
        if (!detail || !spec) return;
        const ct = _effectiveEngravingCt(spec);
        const jig = Number(spec.jigCt) || 0;
        const cycle = _laserCycleSeconds(spec);
        const baseEngrave = Number(spec.engraveCt) || 0;
        const cvt = Number(spec.cvt) || 0;
        const qtyInput = document.getElementById('lwQuantity');
        const qtyValue = qtyInput && String(qtyInput.value || '').trim() !== '' ? Number(qtyInput.value) : 0;
        const qty = qtyValue || _selectedLotQtyTotal();
        updatePackUnitDisplay();
        if (ct > 0 && cvt > 0) {
            const totalSec = (qty / cvt) * cycle;
            const baseNote = baseEngrave > 0 && baseEngrave !== ct
                ? ` <span style="color:var(--accent-orange, #d97706);">(표준 각인기 CT ${UIUtils.formatNumber(baseEngrave)} sec)</span>` : '';
            detail.innerHTML = `CT: 각인 <strong>${UIUtils.formatNumber(ct)}</strong> + 지그 <strong>${UIUtils.formatNumber(jig)}</strong> = <strong>${UIUtils.formatNumber(cycle)} sec</strong>${baseNote} / CVT <strong>${UIUtils.formatNumber(cvt)}개</strong> /
                예상 작업 소요시간 <strong style="color:var(--accent-blue);">${_fmtLaserMinutes(totalSec / 60)}</strong>
                <span style="color:var(--text-muted);">(${UIUtils.formatNumber(qty)} / ${UIUtils.formatNumber(cvt)} × ${UIUtils.formatNumber(cycle)} sec)</span>`;
            updateHourlyStandardQtyDisplay(spec);
            updateStandardEndTime(false);
            return;
        }
        updateHourlyStandardQtyDisplay(spec);
        detail.textContent = spec.cvt
            ? `제품 기초 레이져 공정 CVT ${spec.cvt}개 (각인 시간을 입력하세요)`
            : (spec.foundProduct ? '제품기초 레이져공정 CVT 미등록' : '제품기초 제품 매칭 실패');
        updateStandardEndTime(true);
    }

    function _refreshLaserCycleSpec(forceValue = false) {
        const spec = _getLaserCycleSpec(_selectedCarModel, _selectedPartName, _selectedColor);
        const label = document.getElementById('lwEngravingCycleLabel');
        const input = document.getElementById('lwEngravingTime');
        const sec = spec.cycleSec || '';
        if (label) label.textContent = `1cycle = ${sec || '00'} sec`;
        const jigEl = document.getElementById('lwJigTime');
        if (jigEl) jigEl.value = spec.foundProcess ? String(Number(spec.jigCt) || 0) : '';
        // 각인 시간은 기본 정보의 각인기 CT를 기본값으로 보여 준다.
        // 사람이 직접 고친 값은 건드리지 않고, 자동으로 채워 둔 값(dataset.autoCt)만 품목이 바뀔 때 다시 채운다.
        if (input && sec) {
            const cur = String(input.value).trim();
            const isAuto = input.dataset.autoCt != null && cur === String(input.dataset.autoCt);
            if (forceValue || !cur || isAuto) {
                input.value = sec;
                input.dataset.autoCt = String(sec);
            }
        }
        _updateLaserCycleEstimate(spec);
        _updateManualPaintLotVisibility(_selectedCarModel, _selectedPartName, _selectedColor);
    }

    // 사출→레이저 직결 품목(도장 공정 없음)은 수기 등록 시 도장LOT 입력을 감춘다.
    function _updateManualPaintLotVisibility(carModel, partName, color) {
        const wrap = document.getElementById('lwManualPaintLotWrap');
        const input = document.getElementById('lwManualPaintLot');
        if (!wrap || !input) return;
        const prod = _findProductForWork(carModel, partName, color);
        const needsPaint = _hasPaintingProcess(prod);
        wrap.style.display = needsPaint ? '' : 'none';
        if (!needsPaint) input.value = '';
    }

    // 각인 시간(실제 입력값) 변경 시 완료시간 예상치/표준완료시간을 다시 계산
    function onEngravingTimeInput() {
        const input = document.getElementById('lwEngravingTime');
        // 직접 고친 값은 품목 정보를 다시 읽어도 덮어쓰지 않는다.
        if (input && input.dataset.autoCt != null && String(input.value).trim() !== String(input.dataset.autoCt)) {
            delete input.dataset.autoCt;
        }
        const spec = _getLaserCycleSpec(_selectedCarModel, _selectedPartName, _selectedColor);
        _updateLaserCycleEstimate(spec);
    }

    /**
     * 저장된 작업일지 중 각인 시간이 비어 있는(0) 건에만 제품 기본 정보의 각인기 CT를 채운다.
     * 사람이 실제로 기록해 둔 각인 시간은 그대로 둔다 — 각인기 프로그램의 실측값이라 덮어쓰면 안 된다.
     */
    async function fillMissingEngravingTime() {
        const rows = Storage.getAll(DB.STORES.LASER_WORK_LOG) || [];
        const targets = [];
        const skipped = [];
        rows.forEach(w => {
            if (!w || !w.id) return;
            if ((Number(w.engravingTime) || 0) > 0) return;   // 이미 적힌 값은 건드리지 않는다
            const spec = _getLaserCycleSpec(w.carModel, w.partName, w.color);
            const ct = Number(spec && spec.engraveCt) || 0;
            const label = `${w.date || '-'} ${w.carModel || '-'} / ${w.partName || '-'}${w.color ? ' / ' + w.color : ''}`;
            if (ct > 0) targets.push({ id: w.id, ct, label });
            else skipped.push(label);
        });

        if (!targets.length) {
            UIUtils.toast(skipped.length
                ? `채울 수 있는 건이 없습니다 (각인기 CT 미등록 ${skipped.length}건)`
                : '각인 시간이 비어 있는 작업일지가 없습니다.', 'info');
            if (skipped.length) alert('제품 기본 정보에 각인기 CT가 없어 채우지 못한 작업일지:\n' + skipped.slice(0, 50).join('\n')
                + (skipped.length > 50 ? `\n… 외 ${skipped.length - 50}건` : ''));
            return;
        }

        const preview = targets.slice(0, 20).map(t => `· ${t.label} → ${t.ct} sec`).join('\n');
        const msg = `각인 시간이 비어 있는 작업일지 ${targets.length}건에 제품 기본 정보의 각인기 CT를 채웁니다.\n`
            + `이미 각인 시간이 적힌 건은 그대로 둡니다.\n\n${preview}`
            + (targets.length > 20 ? `\n… 외 ${targets.length - 20}건` : '')
            + (skipped.length ? `\n\n제외(각인기 CT 미등록) ${skipped.length}건` : '');
        if (!confirm(msg)) return;

        let done = 0;
        for (const t of targets) {
            try { await Storage.update(DB.STORES.LASER_WORK_LOG, t.id, { engravingTime: t.ct }); done++; }
            catch (e) { console.warn('[LaserWork] 각인 시간 채우기 실패:', t.id, e); }
        }
        UIUtils.toast(`각인 시간 ${done}건을 각인기 CT로 채웠습니다.${skipped.length ? ` (제외 ${skipped.length}건)` : ''}`, 'success');
        if (typeof search === 'function') search();
    }

    function _getLaserRelatedProducts() {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        return products.filter(prod => _hasLaserProcess(prod));
    }

    // 재공재고 > 0인 레이저 대기품 — 보정 후 재고(LaserStandbyModule 스냅샷) 단일 기준
    function getLaserStandbyItems() {
        try {
            if (typeof LaserStandbyModule !== 'undefined'
                && typeof LaserStandbyModule.getWorkLotSnapshotSync === 'function'
                && typeof LaserStandbyModule.getStockSnapshotSync === 'function') {
                const rows = (LaserStandbyModule.getWorkLotSnapshotSync() || [])
                    .filter(function(row) { return (Number(row.productionQty) || 0) > 0; })
                    .map(function(row) { return { ...row }; });

                const coveredQtyByKey = {};
                rows.forEach(function(row) {
                    const key = `${row.carModel}||${row.partName}||${row.color || ''}`;
                    coveredQtyByKey[key] = (coveredQtyByKey[key] || 0) + (Number(row.productionQty) || 0);
                });

                // LOT 배분이 없거나 FIFO 합이 보정 재고보다 적을 때 미배분 잔량 보충
                (LaserStandbyModule.getStockSnapshotSync() || []).forEach(function(item) {
                    const color = item.color === '-' ? '' : (item.color || '');
                    const key = `${item.carModel}||${item.partName}||${color}`;
                    const stockQty = Number(item.stockQty) || 0;
                    if (stockQty <= 0) return;
                    const already = coveredQtyByKey[key] || 0;
                    const shortfall = stockQty - already;
                    if (shortfall <= 0.001) return;

                    const ov = item.manualOverride;
                    const ovLots = ov && Array.isArray(ov.lots) && ov.lots.length > 0
                        ? ov.lots.map(function(l) {
                            return {
                                paintDate: String(l.paintLot || l.paintDate || ''),
                                lotNo: String(l.injectionLot || l.lotNo || ''),
                                qty: Number(l.qty) || 0
                            };
                        }).filter(function(l) { return l.lotNo && l.qty > 0; })
                        : (ov && (ov.paintLot || ov.injectionLot)
                            ? [{ paintDate: ov.paintLot || '', lotNo: ov.injectionLot || '', qty: shortfall }]
                            : []);

                    const firstPaintLot = ovLots.length > 0
                        ? (ovLots[0].paintDate || '')
                        : (ov && ov.paintLot ? ov.paintLot : '');
                    const syntheticDate = firstPaintLot && /^\d{6}$/.test(firstPaintLot)
                        ? `20${firstPaintLot.slice(0, 2)}-${firstPaintLot.slice(2, 4)}-${firstPaintLot.slice(4, 6)}`
                        : '';

                    rows.push({
                        carModel: item.carModel,
                        partName: item.partName,
                        color: color,
                        date: syntheticDate,
                        productionQty: shortfall,
                        lots: ovLots.length > 0 ? ovLots : [],
                        isStockShortfallRow: true
                    });
                    coveredQtyByKey[key] = stockQty;
                });

                return rows.sort(function(a, b) { return (a.date || '').localeCompare(b.date || ''); });
            }
        } catch (e) { /* 스냅샷 실패 시 레거시 폴백 */ }

        return _getLaserStandbyItemsLegacy();
    }

    // LaserStandbyModule 미로드·스냅샷 실패 시 폴백 (도장작업 − 레이저작업 원본 계산)
    function _getLaserStandbyItemsLegacy() {
        const paintingWorks = Storage.getAll(DB.STORES.PAINTING_WORK) || [];
        const laserWorks    = Storage.getAll(DB.STORES.LASER_WORK_LOG) || [];
        const products      = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const injectionMaterials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const normalizeStandbyRecord = (row) => {
            if (typeof LaserStandbyModule !== 'undefined' && LaserStandbyModule.normalizeStandbyRecord) {
                return LaserStandbyModule.normalizeStandbyRecord(row, products, injectionMaterials);
            }
            return row;
        };

        // 차종+품명(+컬러)이 정확히 일치하는 제품을 우선 사용한다. _findProductForWork()는 유사도
        // 점수제라 품명에 특수문자/긴 수식어가 붙으면 기준 점수를 못 넘겨 매칭 실패로 처리되는데,
        // 그 경우 "재공 재고 현황"(WIP) 화면에는 보이는 항목이 이 목록에서만 통째로 빠지는 문제가 있었다.
        const _exactProductFor = (carModel, partName, color) => {
            const car = String(carModel || '').trim();
            const part = String(partName || '').trim();
            const clr = String(color || '').trim();
            const match = (p) => String(p.carModel || '').trim() === car && String(p.partName || '').trim() === part;
            return products.find(p => match(p) && String(p.color || '').trim() === clr)
                || products.find(p => match(p))
                || null;
        };

        // 도장 작업 완료품이 레이저 대기 재고에 포함되는지
        // (LaserStandbyModule과 동일: 공정명 정규화 + 라인 이후 레이저)
        const laserPaintWorks = paintingWorks.map(normalizeStandbyRecord).filter(w => {
            const prod = _exactProductFor(w.carModel, w.partName, w.color) || _findProductForWork(w.carModel, w.partName, w.color);
            if (!prod || !_hasLaserProcess(prod)) return false;
            if (typeof LaserStandbyModule !== 'undefined' && LaserStandbyModule.isPaintingWorkLaserStandbyInbound) {
                return LaserStandbyModule.isPaintingWorkLaserStandbyInbound(w, prod);
            }
            const procs = [prod.process1, prod.process2, prod.process3, prod.process4]
                .map(p => (p || '').trim()).filter(Boolean);
            const paintLine = String(w.line || '').trim();
            const paintKey = String(paintLine).replace(/\s+/g, '').replace(/[-_]/g, '');
            const paintIdx = paintKey
                ? procs.findIndex(function (p) {
                    return String(p).replace(/\s+/g, '').replace(/[-_]/g, '') === paintKey;
                })
                : -1;
            const laserIdx = procs.findIndex(p => p.includes('레이저') || p.includes('레이져') || /laser/i.test(p));
            if (laserIdx < 0) return false;
            // LaserStandbyModule._isPaintingWorkLaserStandbyInbound 와 동일:
            // 라인 불일치여도 마스터에 도장→레이저 흐름이 있으면 대기 입고 대상
            if (!paintLine || paintIdx < 0) {
                const seq = procs.map(function (p) {
                    return String(p || '').trim().replace(/\s+/g, '').replace(/[-_]/g, '');
                });
                const idxPaintA = seq.findIndex(function (v) { return v === '도장A'; });
                const idxPaintB = seq.findIndex(function (v) { return v === '도장B'; });
                const idxLaser = seq.findIndex(function (v) { return v === '레이저' || v === '레이져'; });
                if (idxLaser < 0) return false;
                const idxPaint = Math.min(
                    idxPaintA >= 0 ? idxPaintA : Infinity,
                    idxPaintB >= 0 ? idxPaintB : Infinity
                );
                return idxPaint < idxLaser;
            }
            return laserIdx > paintIdx;
        });

        // 도장 작업일 + 사출 LOT 단위로 레이저 처리 수량 집계
        const outByDate = {};
        const outByLot = {};
        laserWorks.forEach(rawWork => {
            const lw = normalizeStandbyRecord(rawWork);
            const base = `${lw.carModel}||${lw.partName}||${lw.color || ''}`;
            const lots = Array.isArray(lw.paintLots) && lw.paintLots.length > 0
                ? lw.paintLots
                : (lw.paintDate || lw.paintLot ? [{ paintDate: lw.paintDate || '', lotNo: lw.paintLot || lw.lotNo || '', qty: Number(lw.quantity) || 0 }] : []);

            if (lots.length > 0) {
                const totalQty = Number(lw.quantity) || 0;
                const explicitQty = lots.reduce((sum, lot) => sum + (Number(lot && lot.qty) || 0), 0);
                const qtyEach = explicitQty > 0 ? 0 : (totalQty / lots.length);
                lots.forEach(lot => {
                    const paintDate = lot && lot.paintDate ? lot.paintDate : (lw.paintDate || '');
                    const lotNo = lot && lot.lotNo ? lot.lotNo : (lw.paintLot || lw.lotNo || '');
                    const qty = Number(lot && lot.qty) || qtyEach;
                    const dateKey = `${base}||${paintDate}`;
                    const lotKey = _lotKey(lw.carModel, lw.partName, lw.color || '', paintDate, lotNo);
                    outByDate[dateKey] = (outByDate[dateKey] || 0) + qty;
                    if (lotNo) outByLot[lotKey] = (outByLot[lotKey] || 0) + qty;
                });
            } else {
                // 도장날짜 정보 없으면 제품 키 전체에 합산 (fallback)
                const k = `${base}||`;
                outByDate[k] = (outByDate[k] || 0) + (Number(lw.quantity) || 0);
            }
        });

        // 각 도장 작업 레코드의 잔여 수량 계산 → 잔여 > 0인 것만 반환
        const result = laserPaintWorks.map(w => {
            const k = `${w.carModel}||${w.partName}||${w.color || ''}||${w.date || ''}`;
            const used = outByDate[k] || 0;
            let lots = _workLots(w).map(lot => {
                const lotKey = _lotKey(w.carModel, w.partName, w.color || '', w.date || '', lot.lotNo || '');
                return {
                    ...lot,
                    qty: Math.max(0, (Number(lot.qty) || 0) - (outByLot[lotKey] || 0))
                };
            }).filter(lot => lot.qty > 0);
            const lotRemain = lots.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0);
            const dateRemain = Math.max(0, (Number(w.productionQty) || 0) - used);
            if (lotRemain > 0 && dateRemain > 0 && lotRemain > dateRemain) {
                let cap = dateRemain;
                lots = lots.map(lot => {
                    const qty = Math.min(Number(lot.qty) || 0, cap);
                    cap -= qty;
                    return { ...lot, qty };
                }).filter(lot => lot.qty > 0);
            }
            const remainingQty = lots.length > 0
                ? lots.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0)
                : dateRemain;
            return { ...w, productionQty: remainingQty, lots };
        }).filter(w => {
            return (Number(w.productionQty) || 0) > 0;
        });

        // 작업등록 FIFO는 대기재고 상세와 동일한 LOT 잔량 계산을 사용한다.
        // 차감·보정·수기 이력을 모두 반영한 권위 있는 LOT 행으로 원본 도장작업 행을 대체한다.
        try {
            if (typeof LaserStandbyModule !== 'undefined' && LaserStandbyModule.getWorkLotSnapshotSync) {
                const authoritativeRows = LaserStandbyModule.getWorkLotSnapshotSync() || [];
                const authoritativeKeys = new Set(authoritativeRows.map(function(row) {
                    return `${row.carModel}||${row.partName}||${row.color || ''}`;
                }));
                for (let i = result.length - 1; i >= 0; i--) {
                    const row = result[i];
                    const key = `${row.carModel}||${row.partName}||${row.color || ''}`;
                    if (authoritativeKeys.has(key)) result.splice(i, 1);
                }
                result.push.apply(result, authoritativeRows);
            }
        } catch (e) { /* 상세 LOT 조회 실패 시 기존 원본 도장작업 계산 사용 */ }

        // 도장 작업일지 없이 "재공품 현황" 화면에서 수기 등록/일괄 등록된 재고는 위 로직에 전혀
        // 반영되지 않아 이 목록(작업 등록 드롭다운)에서 보이지 않는 문제가 있었다. 그 재고 중
        // 아직 위 목록으로 커버되지 않는 만큼을 보충 항목으로 추가한다.
        try {
            if (typeof LaserStandbyModule !== 'undefined' && LaserStandbyModule.getStockSnapshotSync) {
                const coveredQtyByKey = {};
                result.forEach(w => {
                    const k2 = `${w.carModel}||${w.partName}||${w.color || ''}`;
                    coveredQtyByKey[k2] = (coveredQtyByKey[k2] || 0) + (Number(w.productionQty) || 0);
                });
                (LaserStandbyModule.getStockSnapshotSync() || []).forEach(item => {
                    const color = item.color === '-' ? '' : (item.color || '');
                    const k2 = `${item.carModel}||${item.partName}||${color}`;
                    const already = coveredQtyByKey[k2] || 0;
                    const shortfall = (Number(item.stockQty) || 0) - already;
                    if (shortfall <= 0) return;
                    const ov = item.manualOverride;
                    // 신형 lots 배열 우선 → 구형 단일 paintLot/injectionLot → 없음
                    const ovLots = ov && Array.isArray(ov.lots) && ov.lots.length > 0
                        ? ov.lots.map(function(l) {
                            return { paintDate: String(l.paintLot || l.paintDate || ''), lotNo: String(l.injectionLot || l.lotNo || ''), qty: Number(l.qty) || 0 };
                          }).filter(function(l) { return l.lotNo && l.qty > 0; })
                        : (ov && (ov.paintLot || ov.injectionLot)
                            ? [{ paintDate: ov.paintLot || '', lotNo: ov.injectionLot || '', qty: shortfall }]
                            : []);
                    // date를 도장 LOT의 날짜로 채워야 작업등록 화면에서 도장LOT가 표시된다.
                    const firstPaintLot = ovLots.length > 0 ? (ovLots[0].paintDate || '') : (ov && ov.paintLot ? ov.paintLot : '');
                    const syntheticDate = firstPaintLot && /^\d{6}$/.test(firstPaintLot)
                        ? '20' + firstPaintLot.slice(0,2) + '-' + firstPaintLot.slice(2,4) + '-' + firstPaintLot.slice(4,6)
                        : '';
                    result.push({
                        carModel: item.carModel,
                        partName: item.partName,
                        color,
                        date: syntheticDate,
                        productionQty: shortfall,
                        lots: ovLots.length > 0 ? ovLots : []
                    });
                });
            }
        } catch (e) { /* 수기 재고 병합 실패 시 도장 작업일지 기준 목록만 표시 */ }

        return result.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    }

    function render(container) {
        container.innerHTML = `
            <div class="fade-in-up">
                ${LaserProcessUI.renderSection('laser-work', '', '',
                    '<button class="btn btn-secondary btn-sm" onclick="LaserWorkModule.fillMissingEngravingTime()" ' +
                    'style="border-color:#7c3aed;color:#7c3aed;" ' +
                    'title="각인 시간이 비어 있는(0) 저장된 작업일지에 제품 기본 정보의 각인기 CT를 채웁니다. 이미 적힌 값은 건드리지 않습니다.">' +
                    '<span class="material-symbols-outlined">timer</span> 각인시간 일괄채움</button> ' +
                    '<button class="btn btn-primary btn-sm" onclick="LaserWorkModule.openAddModal()"><span class="material-symbols-outlined">add</span> 작업 등록</button>')}

                <div class="filter-bar" style="flex-wrap:wrap; gap:10px;">
                    <div class="form-group">
                        <label class="form-label">시작일</label>
                        <input type="date" class="form-input" id="lwFilterStart" value="${UIUtils.monthAgo()}">
                    </div>
                    <div class="form-group">
                        <label class="form-label">종료일</label>
                        <input type="date" class="form-input" id="lwFilterEnd" value="${UIUtils.today()}">
                    </div>
                    <div class="form-group">
                        <label class="form-label">장비</label>
                        <select class="form-select" id="lwFilterMachine">
                            <option value="">전체</option>
                            ${MACHINES.map(m => `<option value="${m}">${m}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group" style="align-self:flex-end;">
                        <button class="btn btn-outline" onclick="LaserWorkModule.search()">
                            <span class="material-symbols-outlined">search</span> 조회
                        </button>
                    </div>
                </div>

                <div class="stat-cards" id="lwStats"></div>

                <div class="card" style="margin-bottom:16px;">
                    <div class="card-header">
                        <h4><span class="material-symbols-outlined">hourglass_top</span> 레이져 작업중 (중품/종품 입력 대기)</h4>
                    </div>
                    <div class="card-body" style="padding:0;">
                        <div class="data-table-wrapper">
                            <table class="data-table data-table--compact" style="min-width:760px;table-layout:fixed;">
                                <thead>
                                    <tr>
                                        <th style="width:76px;">레이져작업일</th>
                                        <th style="width:80px;">장비</th>
                                        <th style="width:76px;">차종</th>
                                        <th style="width:220px;">품명</th>
                                        <th style="width:72px;">수량</th>
                                        <th style="width:140px;">대기 항목</th>
                                        <th style="width:140px;">작업</th>
                                    </tr>
                                </thead>
                                <tbody id="lwInProgressTableBody"></tbody>
                            </table>
                        </div>
                    </div>
                </div>

                <div class="card">
                    <div class="card-header">
                        <h4><span class="material-symbols-outlined">assignment</span> 레이져 작업 이력</h4>
                    </div>
                    <div class="card-body" style="padding:0;">
                        <div class="data-table-wrapper">
                            <table class="data-table data-table--compact" style="min-width:1000px;table-layout:fixed;">
                                <thead>
                                    <tr>
                                        <th style="width:76px;">레이져작업일</th>
                                        <th style="width:80px;">장비</th>
                                        <th style="width:68px;">시간</th>
                                        <th style="width:76px;">차종</th>
                                        <th style="width:200px;">품명</th>
                                        <th style="width:72px;">수량</th>
                                        <th style="width:80px;">도장작업일</th>
                                        <th style="width:110px;">사출LOT</th>
                                        <th style="width:176px;">품질확인</th>
                                        <th style="width:180px;">작업자</th>
                                        <th style="width:100px;">작업</th>
                                    </tr>
                                </thead>
                                <tbody id="lwTableBody"></tbody>
                            </table>
                        </div>
                    </div>
                </div>

                <div class="card" style="margin-top:16px;">
                    <div class="card-header" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                        <h4><span class="material-symbols-outlined">support_agent</span> A/S 품 레이져 작업 대상</h4>
                        <span id="lwAsProductCount" style="font-size:0.78rem;color:var(--text-muted);"></span>
                    </div>
                    <div class="card-body" style="padding:0;">
                        <div class="data-table-wrapper" style="overflow-x:auto;">
                            <table class="data-table data-table--compact" style="width:max-content;min-width:100%;table-layout:auto;">
                                <thead>
                                    <tr>
                                        <th style="width:56px;text-align:center;white-space:nowrap;">No</th>
                                        <th style="min-width:90px;white-space:nowrap;">차종</th>
                                        <th style="min-width:220px;">품명</th>
                                        <th style="min-width:110px;white-space:nowrap;">컬러</th>
                                        <th style="min-width:110px;white-space:nowrap;">품목구분</th>
                                        <th style="min-width:130px;white-space:nowrap;">레이져 공정</th>
                                        <th style="min-width:110px;white-space:nowrap;">최근 작업일</th>
                                        <th style="min-width:110px;white-space:nowrap;">작업 상태</th>
                                    </tr>
                                </thead>
                                <tbody id="lwAsProductTableBody"></tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        `;
        search();
        _bindCacheWarmRefreshOnce();
    }

    // 작업완료 여부 판단: status가 명시적으로 'in_progress'가 아니면 완료로 취급 (구버전 데이터 호환)
    function _isWorkCompleted(d) {
        return d.status !== 'in_progress';
    }

    // 재공/잔량의 실사 보정은 생산 작업이 아니라 재고 카운트 조정이다.
    // 계산·감사 기록은 laser_work_log에 유지하되 작업 이력/통계에서는 제외한다.
    function _isInventoryCorrectionRecord(d) {
        // laser-wip.js가 만드는 모든 수기 입고·출고·LOT 보정은 isManual=true이다.
        // 개별 플래그가 추가되거나 구버전 레코드에 일부 플래그가 빠져도 작업 실적으로 오인하지 않는다.
        return !!(d && (
            d.isManual ||
            d.isResidualLotAdjust ||
            d.isWipLotAdjust ||
            d.isResidualManualIn ||
            d.isResidualManualOut ||
            d.isManualOut
        ));
    }

    function search() {
        const start = document.getElementById('lwFilterStart').value;
        const end = document.getElementById('lwFilterEnd').value;
        const machine = document.getElementById('lwFilterMachine').value;

        let data = Storage.getByDateRange(STORE, start, end);
        data = data.filter(d => !_isInventoryCorrectionRecord(d));
        if (machine) data = data.filter(d => d.machine === machine);
        data.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.startTime || '').localeCompare(String(a.startTime || '')));

        // 작업 이력(완료건)과 작업중(미완료건)을 분리해 각각 다른 섹션에 표시
        const completedData = data.filter(_isWorkCompleted);
        const inProgressData = data.filter(d => !_isWorkCompleted(d));

        renderStats(completedData);
        renderInProgressTable(inProgressData);
        renderTable(completedData);
        renderAsProductList();
    }

    function _isAsLaserProduct(product) {
        if (!product || !_hasLaserProcess(product)) return false;
        const type = String(product.itemType || product.productType || product.itemCategory || '')
            .replace(/\s+/g, '').toUpperCase();
        return ItemType.isAs(type);
    }

    function renderAsProductList() {
        const tbody = document.getElementById('lwAsProductTableBody');
        const countEl = document.getElementById('lwAsProductCount');
        if (!tbody) return;
        const products = (Storage.getAll(DB.STORES.PRODUCTS) || [])
            .filter(_isAsLaserProduct)
            .sort((a, b) => String(_productCarName(a)).localeCompare(String(_productCarName(b)), 'ko') ||
                String(_productPartName(a)).localeCompare(String(_productPartName(b)), 'ko') ||
                String(_productColorName(a)).localeCompare(String(_productColorName(b)), 'ko'));
        const works = Storage.getAll(STORE) || [];
        const laserProcessText = product => [product.process1, product.process2, product.process3, product.process4]
            .filter(_isLaserProcessName).join(' → ') || '-';
        const latestWork = product => works
            .filter(w => !_isInventoryCorrectionRecord(w) &&
                _productCarName(product) === String(w.carModel || '') &&
                _productPartName(product) === String(w.partName || '') &&
                (!_productColorName(product) || !_productColorName(w) || _productColorName(product) === _productColorName(w)))
            .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0];
        if (countEl) countEl.textContent = `총 ${UIUtils.formatNumber(products.length)}개`;
        if (!products.length) {
            tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:28px;color:var(--text-muted);">등록된 A/S 레이져 품이 없습니다.</td></tr>`;
            return;
        }
        tbody.innerHTML = products.map((product, index) => {
            const work = latestWork(product);
            const status = work ? (_isWorkCompleted(work) ? '작업 이력 있음' : '작업중') : '작업 이력 없음';
            const statusColor = work ? (_isWorkCompleted(work) ? 'var(--accent-green)' : 'var(--accent-orange)') : 'var(--text-muted)';
            return `<tr>
                <td style="text-align:center;white-space:nowrap;">${index + 1}</td>
                <td style="white-space:nowrap;font-weight:700;">${_esc(_productCarName(product) || '-')}</td>
                <td style="font-weight:700;">${_esc(_productPartName(product) || '-')}</td>
                <td style="white-space:nowrap;">${_esc(_productColorName(product) || '-')}</td>
                <td style="white-space:nowrap;"><span class="badge" style="background:#e2e8f0;color:#475569;">A/S품</span></td>
                <td style="white-space:nowrap;">${_esc(laserProcessText(product))}</td>
                <td style="white-space:nowrap;">${_esc(work && work.date || '-')}</td>
                <td style="white-space:nowrap;font-weight:700;color:${statusColor};">${status}</td>
            </tr>`;
        }).join('');
    }

    function renderInProgressTable(data) {
        const tbody = document.getElementById('lwInProgressTableBody');
        if (!tbody) return;
        const isAdmin = _isAdminUser();
        const canEdit = _canWriteLaserWork();
        if (data.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-muted);">작업중인 항목이 없습니다.</td></tr>`;
            return;
        }

        tbody.innerHTML = data.map(d => {
            const req = _qcRequiredStages(d.quantity);
            const remain = [];
            if (req.middle && !d.qcMiddle) remain.push('중품');
            if (req.last && !d.qcLast) remain.push('종품');
            return `
                <tr>
                    <td style="white-space:nowrap;">${_workDateCell(d.date, d.startTime)}</td>
                    <td style="white-space:nowrap;"><span class="badge badge-info" style="display:inline-flex;align-items:center;justify-content:center;min-width:56px;font-size:0.7rem;padding:2px 6px;white-space:nowrap;">${d.machine || '-'}</span></td>
                    <td style="font-weight:600;white-space:nowrap;">${d.carModel || '-'}</td>
                    <td style="min-width:0;"><div style="font-weight:600;">${d.partName || '-'}</div></td>
                    <td style="text-align:right;font-weight:700;">${UIUtils.formatNumber(d.quantity)}</td>
                    <td><span class="badge badge-warning" style="font-size:0.72rem;padding:2px 6px;">${remain.length ? remain.join('/') + ' 입력 필요' : '작업완료 처리 필요'}</span></td>
                    <td style="white-space:nowrap;">
                        <div style="display:flex;gap:4px;align-items:center;justify-content:flex-start;white-space:nowrap;">
                            ${canEdit ? `<button class="btn btn-sm btn-primary" onclick="LaserWorkModule.edit('${d.id}')">이어서 입력</button>` : ''}
                            ${isAdmin ? `<button class="btn btn-sm btn-danger" onclick="LaserWorkModule.remove('${d.id}')">삭제</button>` : ''}
                        </div>
                    </td>
                </tr>
            `;
        }).join('');
    }

    function renderStats(data) {
        // 호출 경로가 추가되더라도 재고 수기조정이 생산실적 통계에 섞이지 않도록 이중 방어
        data = (data || []).filter(d => !_isInventoryCorrectionRecord(d));
        const total = data.reduce((s, d) => s + (Number(d.quantity) || 0), 0);
        const inspections = Storage.getAll(DB.STORES.LASER_INSPECTIONS) || [];
        const inspectedIds = new Set(inspections.map(item => item.workLogId).filter(Boolean));
        // 검사 대기: 작업 완료 + 초중종 입력 완료 + 미검사
        const pendingWorks = data.filter(item =>
            item.id && !inspectedIds.has(item.id) && isWorkQcFullyEntered(item)
        );
        const pendingCount = pendingWorks.length;
        const pendingQty = pendingWorks.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
        const machines = MACHINES.map(m => ({
            name: m,
            qty: data.filter(d => d.machine === m).reduce((s, d) => s + (Number(d.quantity) || 0), 0)
        }));

        document.getElementById('lwStats').innerHTML = `
            <div class="stat-card blue">
                <div class="stat-card-value">${UIUtils.formatNumber(total)}</div>
                <div class="stat-card-label">총 작업수량</div>
            </div>
            <div class="stat-card orange">
                <div class="stat-card-value">${UIUtils.formatNumber(pendingQty)}</div>
                <div class="stat-card-label">검사 대기 수량 (${UIUtils.formatNumber(pendingCount)}건)</div>
            </div>
            ${machines.map(m => `
                <div class="stat-card">
                    <div class="stat-card-value">${UIUtils.formatNumber(m.qty)}</div>
                    <div class="stat-card-label">${m.name} 실적</div>
                </div>
            `).join('')}
        `;
    }

    // 작업 이력 표의 초/중/종품 셀: 완료 배지 + (있으면) 작은 썸네일. 클릭 시 원본 크기로 확인.
    function _qcStageCell(done, photoUrl, shortLabel, fullLabel) {
        if (!done) return '<span style="color:var(--text-muted);font-size:0.75rem;">-</span>';
        const src = photoUrl ? (typeof ApiClient !== 'undefined' ? ApiClient.photoUrl(photoUrl) : photoUrl) : '';
        const thumb = src
            ? `<img src="${src}" alt="${fullLabel}" title="${fullLabel} 사진 (클릭 시 확대)"
                    style="width:22px;height:22px;object-fit:cover;border-radius:4px;border:1px solid var(--border-color);cursor:pointer;vertical-align:middle;"
                    onclick="LaserWorkModule.viewQcPhotoUrl('${photoUrl.replace(/'/g, "\\'")}', '${fullLabel}')">`
            : '';
        return `<span style="display:inline-flex;align-items:center;gap:2px;"><span class="badge badge-success" style="padding:1px 5px;font-size:0.72rem;">${shortLabel}</span>${thumb}</span>`;
    }

    // 이력 품질확인 칸: 등록된 단계는 배지+썸네일, 수량 기준상 필요한데 미등록이면 깜박임 배지
    function _qcHistoryStages(d) {
        const req = _qcRequiredStages(d.quantity);
        const stages = [
            ['first', d.qcFirst, d.qcFirstPhotoUrl, '초', '초품'],
            ['middle', d.qcMiddle, d.qcMiddlePhotoUrl, '중', '중품'],
            ['last', d.qcLast, d.qcLastPhotoUrl, '종', '종품']
        ];
        return stages.map(([key, done, photoUrl, shortLabel, fullLabel]) => {
            if (done) return _qcStageCell(done, photoUrl, shortLabel, fullLabel);
            if (req[key]) return `<span class="lw-qc-missing" title="${fullLabel} 미등록 (${req.label})">${shortLabel} 미등록</span>`;
            return '';
        }).join('');
    }

    function renderTable(data) {
        const tbody = document.getElementById('lwTableBody');
        const isAdmin = _isAdminUser();
        const canEdit = _canAdjustLaserWork();
        // 잔량/재공 수기 입출고·보정은 재고 감사 이력이며 레이저 작업일지가 아니다.
        data = (data || []).filter(d => !_isInventoryCorrectionRecord(d));
        if (data.length === 0) {
            tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;padding:40px;color:var(--text-muted);">기록이 없습니다.</td></tr>`;
            return;
        }

        tbody.innerHTML = data.map(d => `
            <tr>
                <td style="white-space:nowrap;">${_workDateCell(d.date, d.startTime)}</td>
                <td style="white-space:nowrap;"><span class="badge badge-info" style="display:inline-flex;align-items:center;justify-content:center;min-width:56px;font-size:0.7rem;padding:2px 6px;white-space:nowrap;">${d.machine || '-'}</span></td>
                <td style="font-size:0.78rem;line-height:1.3;text-align:center;"><div>${d.startTime || '-'}</div><div style="color:var(--text-muted);font-size:0.72rem;">${d.endTime || '-'}</div></td>
                <td style="font-weight:600;white-space:nowrap;">${d.carModel || '-'}</td>
                <td style="min-width:0;">
                    <div style="font-weight:600;">${d.partName || '-'}</div>
                </td>
                <td style="text-align:right; font-weight:700;">${UIUtils.formatNumber(d.quantity)}</td>
                <td style="white-space:nowrap;">${_paintDateCell(d)}</td>
                <td style="font-size:0.8rem; font-family:monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${d.paintLot || '-'}</td>
                <td style="overflow:hidden;">
                    <div style="display:flex; gap:4px; flex-wrap:nowrap; align-items:center;">
                        ${_qcHistoryStages(d)}
                    </div>
                </td>
                <td style="font-size:0.8rem;white-space:nowrap;">${[d.worker1, d.worker2, d.worker3].filter(Boolean).join(', ') || '-'}</td>
                <td style="white-space:nowrap;">
                    <div style="display:flex;gap:4px;align-items:center;justify-content:flex-start;white-space:nowrap;">
                        <button class="btn btn-sm btn-outline" onclick="LaserWorkModule.view('${d.id}')">보기</button>
                        ${canEdit ? `<button class="btn btn-sm btn-outline" onclick="LaserWorkModule.edit('${d.id}')">수정</button>` : ''}
                        ${isAdmin ? `<button class="btn btn-sm btn-danger" onclick="LaserWorkModule.remove('${d.id}')">삭제</button>` : ''}
                    </div>
                </td>
            </tr>
        `).join('');
    }

    function buildFormHTML(d = {}) {
        // 레이저 대기품 목록 갱신
        _standbyItems = getLaserStandbyItems();
        // 실제 대기품이 없는 제품도 수기 등록할 수 있도록 제품 마스터의
        // 레이저 공정 차종·품명을 선택 목록에 함께 노출한다.
        const laserProducts = _getLaserRelatedProducts();
        const sbCarModels = [...new Set([
            ..._standbyItems.map(w => w.carModel),
            ...laserProducts.map(_productCarName)
        ].filter(Boolean))].sort();

        // 수정 모드: 기존 차종/품명/컬러/LOT 읽기 전용 표시
        const isEditMode = !!(d.carModel || d.partName || d.date);
        // 도장 작업일 (paintDate) 과 사출 LOT (lotNo) 분리
        const paintDateSummary = _selectedLots.length > 0
            ? [...new Set(_selectedLots.map(l => l.paintDate).filter(Boolean))].join(', ')
            : (d.paintDate || (d.paintLots && d.paintLots[0] ? d.paintLots[0].paintDate : '') || '-');
        const injLotSummary = _selectedLots.length > 0
            ? [...new Set(_selectedLots.map(l => l.lotNo).filter(Boolean))].join(', ')
            : (d.paintLot || (d.paintLots ? [...new Set(d.paintLots.map(l => l.lotNo).filter(Boolean))].join(', ') : '') || '-');
        const manualChecked = !isEditMode && !!(d.manualInput || d.manualEntry || d.manualMode);

        return `
            ${isEditMode ? `
            <div style="background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:8px;padding:8px 12px;margin-bottom:8px;font-size:0.82rem;">
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr 1fr;gap:8px;">
                    <div><span style="color:var(--text-muted);font-size:0.72rem;">차종</span><div style="font-weight:700;">${d.carModel || '-'}</div></div>
                    <div><span style="color:var(--text-muted);font-size:0.72rem;">품명</span><div style="font-weight:700;">${d.partName || '-'}</div></div>
                    <div><span style="color:var(--text-muted);font-size:0.72rem;">컬러</span><div style="font-weight:700;">${d.color || '-'}</div></div>
                    <div><span style="color:var(--text-muted);font-size:0.72rem;">도장LOT</span><div style="font-weight:600;font-family:monospace;">${paintDateSummary}</div></div>
                    <div><span style="color:var(--text-muted);font-size:0.72rem;">사출LOT</span><div style="font-weight:600;font-family:monospace;">${injLotSummary}</div></div>
                </div>
            </div>
            ` : `
            <div style="background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:8px;padding:8px 12px;margin-bottom:8px;">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;color:var(--accent-blue);">list_alt</span>
                    <span style="font-weight:600;font-size:0.85rem;">레이저 대기품</span>
                    ${_standbyItems.length === 0 ? `<span style="font-size:0.75rem;color:var(--accent-red);">대기 품목 없음</span>` : `<span style="font-size:0.75rem;color:var(--text-muted);">차종 선택 후 클릭</span>`}
                </div>
                <div style="display:flex;gap:8px;margin-bottom:6px;">
                    <select class="form-select" id="lwSbCar" onchange="LaserWorkModule.onSbCarChange()" style="flex:1;" ${sbCarModels.length === 0 ? 'disabled' : ''}>
                        <option value="">-- 차종 --</option>
                        ${sbCarModels.map(c => `<option value="${c}">${c}</option>`).join('')}
                    </select>
                    <select class="form-select" id="lwSbPart" onchange="LaserWorkModule.onSbPartChange()" style="flex:2;" disabled>
                        <option value="">-- 품명 --</option>
                    </select>
                </div>
                <div id="lwStandbyResults" style="font-size:0.82rem;color:var(--text-muted);min-height:22px;">
                    ${sbCarModels.length > 0 ? '차종을 선택하세요.' : '레이저 공정 제품이 없습니다.'}
                </div>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;padding:7px 12px;border:1px solid rgba(59,130,246,0.18);border-radius:8px;background:rgba(59,130,246,0.04);">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:700;color:var(--text-primary);">
                    <input type="checkbox" id="lwManualToggle" ${manualChecked ? 'checked' : ''} onchange="LaserWorkModule.toggleManualSection()">
                    <span class="material-symbols-outlined" style="font-size:1rem;color:var(--accent-blue);">edit_square</span>
                    수기 등록
                </label>
                <span style="font-size:0.75rem;color:var(--text-muted);">레이져 대기품이 없는 품목이 있을 시에 체크하고 입력하시오</span>
            </div>
            <div id="lwManualSection" style="display:${manualChecked ? 'block' : 'none'};background:rgba(59,130,246,0.06);border:1px solid rgba(59,130,246,0.18);border-radius:8px;padding:8px 12px;margin-bottom:8px;">
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:8px;margin-bottom:6px;">
                    <div class="form-group" style="margin:0;"><label class="form-label">차종 <span style="color:var(--accent-red)">*</span></label>
                        <select class="form-select" id="lwCarModel" onchange="LaserWorkModule.onCarModelChange()">
                            <option value="">-- 차종 선택 --</option>
                            ${[...new Set(_getLaserRelatedProducts().map(_productCarName).filter(Boolean))].sort().map(car => `<option value="${car}" ${d.carModel === car ? 'selected' : ''}>${car}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group" style="margin:0;"><label class="form-label">품명 <span style="color:var(--accent-red)">*</span></label>
                        <select class="form-select" id="lwPartName" onchange="LaserWorkModule.onPartChange()">
                            <option value="">-- 품명 선택 --</option>
                        </select>
                    </div>
                    <div class="form-group" style="margin:0;"><label class="form-label">컬러 <span style="color:var(--accent-red)">*</span></label>
                        <select class="form-select" id="lwColor" onchange="LaserWorkModule.refreshLaserCycleSpec(true)">
                            <option value="">-- 컬러 선택 --</option>
                        </select>
                    </div>
                    <div class="form-group" style="margin:0;"><label class="form-label">수량 <span style="color:var(--accent-red)">*</span></label>
                        <input type="text" class="form-input" id="lwQuantity" value="${d.quantity || ''}" placeholder="0" inputmode="numeric" enterkeyhint="done" data-ime-dismiss="true" oninput="this.value=this.value.replace(/[^0-9]/g,'');LaserWorkModule.calcCompletedQty()">
                    </div>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                    <div class="form-group" id="lwManualPaintLotWrap" style="margin:0;"><label class="form-label">도장LOT <span style="color:var(--accent-red)">*</span></label>
                        <input type="text" class="form-input" id="lwManualPaintLot" value="${d.paintDate || ''}" placeholder="YYMMDD" maxlength="6" inputmode="numeric" oninput="this.value=this.value.replace(/[^0-9]/g,'')">
                    </div>
                    <div class="form-group" style="margin:0;"><label class="form-label">사출LOT <span style="color:var(--accent-red)">*</span></label>
                        <input type="text" class="form-input" id="lwManualInjLot" value="${d.paintLot || ''}" placeholder="YYMMDD" maxlength="6" inputmode="numeric" oninput="this.value=this.value.replace(/[^0-9]/g,'')">
                    </div>
                </div>
            </div>
            <div id="lwResidualInfo" style="display:none;margin-bottom:8px;"></div>
            <div id="lwSplitPanel" style="display:none;margin-bottom:8px;padding:8px 12px;background:rgba(109,40,217,0.06);border:1px solid rgba(109,40,217,0.25);border-radius:8px;">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;color:#7c3aed;">call_split</span>
                    <span style="font-weight:600;font-size:0.85rem;color:#7c3aed;">납품처별 분리 등록</span>
                </div>
                <div style="display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:10px;margin-bottom:6px;">
                    <div>
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:2px;">납품처 A</div>
                        <div id="lwSplitLabelA" style="font-size:0.82rem;font-weight:600;"></div>
                        <input type="number" class="form-input" id="lwSplitQtyA" placeholder="0" min="0" oninput="LaserWorkModule.onSplitQtyChange()" style="margin-top:3px;">
                    </div>
                    <div style="text-align:center;color:var(--text-muted);">+</div>
                    <div>
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:2px;">납품처 B</div>
                        <div id="lwSplitLabelB" style="font-size:0.82rem;font-weight:600;"></div>
                        <input type="number" class="form-input" id="lwSplitQtyB" placeholder="0" min="0" oninput="LaserWorkModule.onSplitQtyChange()" style="margin-top:3px;">
                    </div>
                </div>
                <div id="lwSplitTotal" style="font-size:0.82rem;padding:4px 10px;background:var(--bg-secondary);border-radius:6px;border:1px solid var(--border-color);text-align:right;">
                    합계: <strong>0</strong> / 대기 <strong id="lwSplitStock">0</strong> EA
                </div>
                <input type="hidden" id="lwSplitLinkedProductId">
            </div>
            `}
            <!-- ★ "선택된 작업 LOT"은 수정 모드에서도 반드시 보여야 한다 — 예전엔 위 isEditMode
                 삼항식의 else(신규 등록) 쪽에만 있어서, 기존 실적을 수정할 땐 이 박스 자체가
                 DOM에 없었다(lwLotContainer가 없으니 renderLotRows()도 조용히 아무 일도 안 함).
                 그래서 "대기품에서 잘못 선택된 도장LOT"을 실적 수정 화면에서 고칠 방법이
                 아예 없었다 — 이게 "수정이 안 됨" 문제의 진짜 원인이라 조건 밖으로 뺐다. -->
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:8px 12px;margin-bottom:8px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
                    <div style="display:flex;align-items:center;gap:5px;">
                        <span class="material-symbols-outlined" style="font-size:1rem;color:var(--accent-blue);">checklist</span>
                        <span style="font-weight:700;font-size:0.85rem;">선택된 작업 LOT</span>
                    </div>
                    <button type="button" class="btn btn-outline btn-sm" onclick="LaserWorkModule.addLotRow('', '', 0)">
                        <span class="material-symbols-outlined" style="font-size:14px;">add</span> 직접 추가
                    </button>
                </div>
                <div id="lwLotContainer"></div>
                <div id="lwPackUnitDisplay" style="margin-top:8px;padding:9px 12px;border:1px solid rgba(37,99,235,0.25);border-radius:8px;background:rgba(37,99,235,0.06);font-size:1rem;font-weight:800;color:var(--text-primary);text-align:right;">
                    박스당 포장 수량은 : <strong style="font-size:1.18rem;color:var(--accent-blue);">-</strong> 개
                </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr${isEditMode ? ' 1fr' : ''};gap:8px;margin-bottom:8px;">
                <div class="form-group" style="margin:0;">
                    <label class="form-label">작업일자 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="lwDate" value="${d.date || UIUtils.today()}" oninput="LaserWorkModule.updateLaserGuideChecks(); LaserWorkModule.updateStandardEndTime(true)">
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">레이져 장비 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="lwMachine">
                        <option value="">-- 장비 선택 --</option>
                        ${MACHINES.map(m => `<option value="${m}" ${d.machine === m ? 'selected' : ''}>${m}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">시작 시간 <span style="color:var(--accent-red)">*</span></label>
                    <input type="time" class="form-input" id="lwStartTime" value="${d.startTime || ''}" oninput="LaserWorkModule.updateStandardEndTime(true)">
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">완료 시간 <span style="color:var(--accent-red)">*</span></label>
                    <input type="time" class="form-input" id="lwEndTime" value="${d.endTime || ''}" oninput="LaserWorkModule.markEndTimeManual()">
                    <div id="lwHourlyStandardQty" style="font-size:0.78rem;color:var(--accent-blue);font-weight:700;margin-top:3px;line-height:1.25;"></div>
                    <div id="lwStandardEndHint" style="font-size:0.72rem;color:var(--text-muted);margin-top:3px;line-height:1.25;"></div>
                </div>
                ${isEditMode ? `<div class="form-group" style="margin:0;">
                    <label class="form-label">수량 <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="lwQuantity" value="${d.quantity || ''}" placeholder="0" inputmode="numeric" enterkeyhint="done" data-ime-dismiss="true" oninput="this.value=this.value.replace(/[^0-9]/g,'');LaserWorkModule.calcCompletedQty()">
                </div>` : ''}
            </div>
            <div id="lwOvertimeReasonWrap" style="display:none;margin:-2px 0 8px 0;padding:10px 12px;border:1px solid rgba(239,68,68,0.28);border-radius:8px;background:rgba(239,68,68,0.06);">
                <label class="form-label" style="color:var(--accent-red);">완료 지연 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea class="form-input" id="lwOvertimeReason" rows="2" placeholder="표준 완료시간 + 15분 여유를 초과한 사유를 입력하세요." style="resize:vertical;">${d.overtimeReason || ''}</textarea>
                <div style="font-size:0.75rem;color:var(--text-muted);margin-top:4px;">표준 완료시간 <strong id="lwOvertimeStandardTime">-</strong> 초과 시 사유 입력 필수</div>
                ${_buildNotifySelectorHtml('lwOvertime', '완료 지연 사유를 통보할 담당자를 선택하세요.')}
                <div style="margin-top:8px;display:flex;align-items:center;gap:10px;">
                    <button type="button" id="lwNotifyManagerBtn" class="btn btn-danger btn-sm" onclick="LaserWorkModule.notifyOvertimeManager()">
                        <span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;">campaign</span> 관리자 통보
                    </button>
                    <span id="lwOvertimeNotifiedBadge" style="display:${d.overtimeNotified ? 'inline' : 'none'};color:#16a34a;font-weight:700;font-size:0.82rem;">✓ 통보 완료</span>
                </div>
                <input type="hidden" id="lwOvertimeNotified" value="${d.overtimeNotified ? '1' : ''}">
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px;">
                <div class="form-group" style="margin:0;">
                    <label class="form-label">렌즈 높이 확인 방법 <span style="color:var(--accent-red)">*</span></label>
                    <div style="min-height:38px;display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-primary);">
                        <span style="font-size:0.86rem;color:var(--text-secondary);white-space:nowrap;">렌즈 높이 확인 방법 :</span>
                        <label style="display:flex;align-items:center;gap:6px;font-size:0.9rem;font-weight:700;cursor:pointer;">
                            <input type="checkbox" id="lwLensPointerChecked" ${d.lensHeight ? 'checked' : ''} onchange="LaserWorkModule.updateLaserGuideChecks()" style="width:18px;height:18px;"> 포인터
                        </label>
                        <label style="display:flex;align-items:center;gap:6px;font-size:0.9rem;font-weight:700;cursor:pointer;">
                            <input type="checkbox" id="lwLensRulerChecked" ${d.lensHeight ? 'checked' : ''} onchange="LaserWorkModule.updateLaserGuideChecks()" style="width:18px;height:18px;"> 자
                        </label>
                    </div>
                    <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;">기준 높이: 375mm</div>
                    <input type="hidden" id="lwLensHeight" value="${d.lensHeight || ''}">
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">각인 시간은 각인기 프로그램의 시간을 기록(sec) <span style="color:var(--accent-red)">*</span></label>
                    <div style="display:flex;align-items:center;gap:8px;">
                        <input type="number" class="form-input" id="lwEngravingTime" value="${d.engravingTime || ''}" placeholder="0.0" oninput="LaserWorkModule.onEngravingTimeInput()" style="flex:1;min-width:0;">
                        <span style="color:var(--text-muted);font-weight:700;">+</span>
                        <span style="font-size:0.82rem;color:var(--text-secondary);white-space:nowrap;">지그 로딩/언로딩</span>
                        <input type="text" class="form-input" id="lwJigTime" value="" readonly tabindex="-1" title="제품 기본 정보의 지그 로딩/언로딩 시간 (변경 불가)" style="width:70px;text-align:right;background:var(--bg-secondary);color:var(--text-secondary);cursor:not-allowed;">
                        <span style="font-size:0.82rem;color:var(--text-muted);">sec</span>
                    </div>
                    <div id="lwLaserCycleDetail" style="font-size:0.86rem;line-height:1.45;color:var(--text-muted);margin-top:5px;"></div>
                </div>
                <div class="form-group" style="margin:0;grid-column:1 / -1;">
                    <div style="min-height:40px;display:flex;align-items:center;gap:12px;padding:8px 10px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-primary);">
                        <span style="font-size:0.86rem;color:var(--text-secondary);font-weight:700;white-space:nowrap;">프로그램 저장 이름 <span style="color:var(--accent-red)">*</span> :</span>
                        <span style="flex:1;min-width:0;font-size:1rem;font-weight:800;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">[ <span id="lwProgramGuideName">${_laserProgramGuideName(d.partName || _selectedPartName, d.date || UIUtils.today())}</span> ]</span>
                        <span style="font-size:0.76rem;color:var(--text-muted);white-space:nowrap;">품명-yymmdd</span>
                        <label style="display:flex;align-items:center;gap:7px;margin:0;white-space:nowrap;cursor:pointer;">
                            <input type="checkbox" id="lwProgramNameChecked" ${d.programName ? 'checked' : ''} onchange="LaserWorkModule.updateLaserGuideChecks()" style="width:18px;height:18px;">
                            <span style="font-size:0.9rem;font-weight:700;color:var(--text-primary);">저장이름 확인</span>
                        </label>
                    </div>
                    <input type="hidden" id="lwProgramName" value="${d.programName || ''}">
                </div>
            </div>
            <div style="background:var(--bg-secondary); padding:10px 12px; border-radius:8px; margin-bottom:8px;">
                <div style="font-size:0.78rem;font-weight:600;color:var(--text-secondary);margin-bottom:10px;display:flex;align-items:center;gap:6px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;">checklist</span> 초중종물 확인 및 LOSS
                    <span id="lwQcRuleText" style="margin-left:auto;font-size:0.78rem;color:var(--accent-blue);font-weight:800;">작업수량 기준 자동 적용</span>
                </div>
                <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:12px;">
                    ${(function(){
                        const firstDone  = !!(d.qcFirstQuality  && d.qcFirstPosition  && d.qcFirstPhoto);
                        const middleDone = !!(d.qcMiddleQuality && d.qcMiddlePosition && d.qcMiddlePhoto);
                        return [
                        ['lwQcFirst',  'lwQcFirstLoss',  '초품', 'First',  d.qcFirstLoss  ?? '', d.qcFirstQuality,  d.qcFirstPosition,  d.qcFirstPhoto,  d.qcFirstPhotoUrl  || '', true       ],
                        ['lwQcMiddle', 'lwQcMiddleLoss', '중품', 'Middle', d.qcMiddleLoss ?? '', d.qcMiddleQuality, d.qcMiddlePosition, d.qcMiddlePhoto, d.qcMiddlePhotoUrl || '', firstDone  ],
                        ['lwQcLast',   'lwQcLastLoss',   '종품', 'Last',   d.qcLastLoss   ?? '', d.qcLastQuality,   d.qcLastPosition,   d.qcLastPhoto,   d.qcLastPhotoUrl   || '', middleDone ]
                        ];
                    })().map(([cbId, inId, label, type, lossVal, ckQual, ckPos, ckPhoto, photoUrl, enabled]) => {
                        const previewSrc = photoUrl ? (typeof ApiClient !== 'undefined' ? ApiClient.photoUrl(photoUrl) : photoUrl) : '';
                        const done = !!(ckQual && ckPos && ckPhoto);
                        return `
                        <div id="${cbId}Card" style="background:var(--bg-primary);border:1px solid var(--border-color);border-radius:6px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;${enabled ? '' : 'opacity:0.4;pointer-events:none;'}">
                            <div style="display:flex;align-items:center;gap:6px;padding-bottom:6px;border-bottom:1px solid var(--border-color);">
                                <span id="${cbId}DoneIcon" class="material-symbols-outlined" style="font-size:1rem;color:${done ? 'var(--accent-blue)' : 'var(--text-muted)'};">check</span>
                                <span style="font-weight:700;font-size:0.88rem;">${label} 확인</span>
                            </div>
                            <div id="${cbId}SubItems" style="display:flex;flex-direction:column;gap:5px;">
                                <label style="display:flex;align-items:center;gap:5px;font-size:0.78rem;cursor:pointer;margin:0;">
                                    <input type="checkbox" id="${cbId}Quality" ${ckQual ? 'checked' : ''} onchange="LaserWorkModule.checkQcProgress()">
                                    <span>각인품질 확인</span>
                                </label>
                                <label style="display:flex;align-items:center;gap:5px;font-size:0.78rem;cursor:pointer;margin:0;">
                                    <input type="checkbox" id="${cbId}Position" ${ckPos ? 'checked' : ''} onchange="LaserWorkModule.checkQcProgress()">
                                    <span>위치 도면확인</span>
                                </label>
                                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                                    <label style="display:flex;align-items:center;gap:5px;font-size:0.78rem;margin:0;">
                                        <input type="checkbox" id="${cbId}Photo" ${ckPhoto ? 'checked' : ''} onclick="return false;" style="pointer-events:none;accent-color:var(--accent-blue);">
                                        <span>사진 등록</span>
                                    </label>
                                    <label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;padding:2px 8px;border:1px dashed var(--accent-blue);border-radius:4px;font-size:0.73rem;color:var(--accent-blue);white-space:nowrap;">
                                        <span class="material-symbols-outlined" style="font-size:13px;">add_photo_alternate</span>
                                        사진 선택
                                        <input type="file" id="${cbId}PhotoFile" accept="image/*" style="display:none;"
                                            onchange="LaserWorkModule.uploadQcPhoto('${type}', '${cbId}')">
                                    </label>
                                </div>
                                <div id="${cbId}PhotoPreviewWrap" style="display:${previewSrc ? 'block' : 'none'};">
                                    <img id="${cbId}PhotoPreview" src="${previewSrc}"
                                        style="max-width:100%;max-height:72px;border-radius:4px;border:1px solid var(--border-color);object-fit:cover;cursor:pointer;"
                                        onclick="LaserWorkModule.viewQcPhoto('${type}')">
                                </div>
                            </div>
                            <div style="display:flex;align-items:center;gap:6px;border-top:1px solid var(--border-color);padding-top:7px;margin-top:auto;">
                                <label style="font-size:0.75rem;color:var(--text-muted);white-space:nowrap;">LOSS</label>
                                <input type="number" class="form-input" id="${inId}" value="${lossVal}" min="0" placeholder="0"
                                    style="text-align:right;"
                                    oninput="LaserWorkModule.calcCompletedQty()">
                                <span style="font-size:0.75rem;color:var(--text-muted);">EA</span>
                            </div>
                        </div>`;
                    }).join('')}
                </div>
                <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:8px 12px;background:rgba(59,130,246,0.06);border:1px solid rgba(59,130,246,0.18);border-radius:6px;font-size:0.85rem;">
                    <span style="color:var(--text-muted);">작업수량</span>
                    <span id="lwQtyDisplay" style="font-weight:700;">-</span>
                    <span style="color:var(--text-muted);">−</span>
                    <span style="color:var(--text-muted);">샘플LOSS</span>
                    <span id="lwLossDisplay" style="font-weight:700;color:#d97706;">-</span>
                    <span style="color:var(--text-muted);">=</span>
                    <span style="color:var(--text-muted);">작업완료수량</span>
                    <span id="lwCompletedDisplay" style="font-weight:800;font-size:1rem;color:var(--accent-blue);">-</span>
                    <span style="color:var(--text-muted);">EA</span>
                </div>
            </div>
            <div class="form-row">
                ${_workerSelect('lwWorker1', '작업자 1 - 조작원&외관검사', d.worker1 || '', true)}
                ${_workerSelect('lwWorker2', '작업자 2 - 각인검사', d.worker2 || '', true)}
                ${_workerSelect('lwWorker3', '작업자 3 - 제품지그', d.worker3 || '', false)}
            </div>
            <div style="display:flex;justify-content:flex-end;margin-top:-8px;">
                <button type="button" class="btn btn-outline btn-sm" onclick="LaserWorkModule.addExternalWorker()">
                    <span class="material-symbols-outlined" style="font-size:16px;">person_add</span> 외부 작업자 추가
                </button>
            </div>
            <div id="lwExternalWorkerRow" style="display:none;margin-top:8px;padding:10px 12px;background:rgba(59,130,246,0.06);border:1px solid rgba(59,130,246,0.2);border-radius:8px;">
                <div style="display:flex;align-items:center;gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;color:var(--accent-blue);">person_add</span>
                    <span style="font-size:0.85rem;font-weight:600;color:var(--text-primary);white-space:nowrap;">외부 작업자 이름</span>
                    <input type="text" class="form-input" id="lwExternalWorkerName" placeholder="이름 입력 후 추가"
                        style="flex:1;"
                        onkeydown="if(event.key==='Enter'){LaserWorkModule.confirmAddExternalWorker();}if(event.key==='Escape'){LaserWorkModule.cancelAddExternalWorker();}">
                    <button type="button" class="btn btn-primary btn-sm" onclick="LaserWorkModule.confirmAddExternalWorker()">추가</button>
                    <button type="button" class="btn btn-secondary btn-sm" onclick="LaserWorkModule.cancelAddExternalWorker()">취소</button>
                </div>
            </div>
        `;
    }

    // ── 도장 LOT 다중 선택 관리 ───────────────────────────────────────
    function addLotRow(paintDate, lotNo, qty) {
        _selectedLots.push({ paintDate: paintDate || '', lotNo: lotNo || '', qty: Number(qty) || 0, manual: true });
        _syncSelectedLotQty();
        renderLotRows();
    }

    /** 이 (도장LOT일자·사출LOT)이 실제로 레이저 대기품 목록(_standbyItems)에 있는지 확인.
     *  "수기 등록" 칸에 아무 LOT이나 타이핑해도 그대로 저장되던 구멍을 막기 위함 —
     *  대기품에 없는 LOT로 실적을 등록하면 이후 재고·잔량 계산이 무의미해진다. */
    function _isStandbyLotVerified(paintDate, lotNo) {
        const lot = String(lotNo || '').trim();
        if (!lot) return false;
        // 수기 입력칸은 도장 LOT를 YYMMDD로 받는데 대기품 날짜는 YYYY-MM-DD라 그대로 비교하면 항상 불일치한다
        if (/^\d{6}$/.test(String(paintDate || '').trim())) {
            const p = String(paintDate).trim();
            paintDate = `20${p.slice(0, 2)}-${p.slice(2, 4)}-${p.slice(4, 6)}`;
        }
        // 수정/이어서 입력 중인 작업일지 자신이 이미 소진한 LOT은 현재 대기품 스냅샷에 남아 있지 않으므로
        // (이미 차감됨) 그 작업일지에 저장돼 있던 LOT이면 대기품에 있는 것으로 인정한다.
        const own = (_editOwnLots || []).some(function (l) {
            return String(l.lotNo || '').trim() === lot
                && (!paintDate || !l.paintDate || String(l.paintDate) === String(paintDate));
        });
        if (own) return true;
        return (_standbyItems || []).some(function (w) {
            if (paintDate && w.date && String(w.date) !== String(paintDate)) return false;
            const lots = Array.isArray(w.lots) && w.lots.length ? w.lots : [{ lotNo: w.lotNo || '' }];
            return lots.some(function (l) { return String((l && l.lotNo) || '').trim() === lot; });
        });
    }

    /** 저장 직전 수기 등록 LOT을 검증 — 대기품에 없으면 관리자만 예외적으로 계속할 수 있다. */
    async function _confirmUnverifiedStandbyLots() {
        const manualRows = (_selectedLots || []).filter(function (l) { return l && l.manual; });
        // "수기 입력" 토글의 단일 입력칸(도장LOT·사출LOT)은 _selectedLots에 들어가지 않아 대조를 통째로 건너뛰던 구멍
        if (!(_selectedLots || []).length && (document.getElementById('lwManualToggle') || {}).checked) {
            const paintDate = String((document.getElementById('lwManualPaintLot') || {}).value || '').trim();
            const lotNo = String((document.getElementById('lwManualInjLot') || {}).value || '').trim();
            if (paintDate || lotNo) manualRows.push({ paintDate, lotNo, manual: true });
        }
        const unverified = manualRows.filter(function (l) { return !_isStandbyLotVerified(l.paintDate, l.lotNo); });
        if (!unverified.length) return true;

        const isAdmin = typeof AuthModule !== 'undefined' && typeof AuthModule.isAdminUser === 'function' && AuthModule.isAdminUser();
        const lotList = unverified.map(function (l) { return l.lotNo || '(빈 LOT)'; }).join(', ');
        if (!isAdmin) {
            UIUtils.toast('LOT ' + lotList + '은(는) 레이저 대기품에 없는 수기 입력입니다. 실제 대기품에 있는 LOT만 사용할 수 있습니다.', 'error');
            return false;
        }
        return new Promise(function (resolve) {
            UIUtils.confirm(
                'LOT ' + lotList + '은(는) 레이저 대기품에 없는 수기 입력입니다.\n' +
                '관리자 권한으로 예외적으로 계속 저장하시겠습니까?',
                function () { resolve(true); },
                function () { resolve(false); }
            );
        });
    }

    function removeLotRow(idx) {
        _selectedLots.splice(idx, 1);
        _syncSelectedLotQty();
        renderLotRows();
    }

    // 대기품에서 자동 선택된 행(manual:false)은 입력칸이 없어 도장LOT·사출LOT을 고칠 방법이
    // 없었다 — 잘못된 배치를 선택해 저장된 뒤에도 삭제 후 재선택(같은 잘못된 대기품 재노출
    // 가능) 외엔 정정 수단이 없었던 문제. "수정" 버튼으로 그 행만 manual 입력행으로 바꿔
    // 직접 타이핑해 고칠 수 있게 한다 — 저장 시 _confirmUnverifiedStandbyLots가 실제
    // 대기품 목록과 대조해 검증하므로 임의의 값이 그냥 통과하지는 않는다.
    function convertLotRowToManual(idx) {
        if (_selectedLots[idx]) _selectedLots[idx].manual = true;
        renderLotRows();
    }

    function updateLot(idx, field, value) {
        if (_selectedLots[idx]) {
            _selectedLots[idx][field] = field === 'qty' ? (Number(value) || 0) : value;
        }
        if (field === 'qty') {
            _syncSelectedLotQty();
            calcCompletedQty();
        }
    }

    function previewStandbyQty(idx, value) {
        const w = _standbyItems[idx];
        if (!w) return;
        _selectedCarModel = w.carModel || '';
        _selectedPartName = w.partName || '';
        _selectedColor = w.color || '';
        updateLaserGuideChecks();
        const qtyEl = document.getElementById('lwQuantity');
        if (qtyEl) qtyEl.value = Number(value) || '';
        calcCompletedQty();
    }

    function _syncSelectedLotQty() {
        const qtyEl = document.getElementById('lwQuantity');
        const total = _selectedLotQtyTotal();
        if (qtyEl) qtyEl.value = total > 0 ? total : '';
        _refreshLaserCycleSpec(false);
    }

    function renderLotRows() {
        const container = document.getElementById('lwLotContainer');
        if (!container) return;
        if (_selectedLots.length === 0) {
            container.innerHTML = '<div style="color:var(--text-muted);font-size:0.82rem;padding:4px 0;">대기품 선택 또는 + 버튼으로 도장 LOT를 추가하세요.</div>';
            return;
        }
        container.innerHTML = _selectedLots.map((l, i) => l.manual ? `
            <div style="display:flex; gap:6px; align-items:center; margin-bottom:6px;">
                <span style="font-size:0.75rem; color:var(--text-muted); min-width:18px; text-align:center; font-weight:600;">${i + 1}</span>
                <input type="date" class="form-input" value="${l.paintDate}"
                       style="flex:0 0 140px;"
                       onchange="LaserWorkModule.updateLot(${i}, 'paintDate', this.value)">
                <input type="text" class="form-input" value="${l.lotNo}"
                       placeholder="사출 LOT (YYMMDD)" maxlength="6" inputmode="numeric"
                       style="flex:1;"
                       oninput="this.value=this.value.replace(/[^0-9]/g,'');LaserWorkModule.updateLot(${i}, 'lotNo', this.value)">
                <input type="text" class="form-input" value="${l.qty || ''}"
                       placeholder="작업수량"
                       inputmode="numeric" enterkeyhint="done" data-ime-dismiss="true"
                       style="flex:0 0 110px; text-align:right;"
                       oninput="this.value=this.value.replace(/[^0-9]/g,'');LaserWorkModule.updateLot(${i}, 'qty', this.value)">
                <button type="button" class="btn btn-sm btn-danger" onclick="LaserWorkModule.removeLotRow(${i})"
                        style="padding:4px 8px; flex-shrink:0;">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;">close</span>
                </button>
            </div>
        ` : `
            <div style="display:flex;gap:10px;align-items:center;margin-bottom:6px;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;background:var(--bg-secondary);">
                <span style="font-size:0.75rem;color:var(--text-muted);min-width:18px;text-align:center;font-weight:700;">${i + 1}</span>
                <div style="flex:0 0 138px;display:flex;flex-direction:column;gap:2px;">
                    <span style="font-size:0.68rem;color:var(--text-muted);font-weight:600;">도장LOT</span>
                    <span style="font-size:0.88rem;font-weight:800;color:var(--text-primary);">${l.paintDate || '-'}</span>
                </div>
                <div style="flex:1;display:flex;flex-direction:column;gap:2px;">
                    <span style="font-size:0.68rem;color:var(--text-muted);font-weight:600;">사출LOT</span>
                    <span style="font-size:0.88rem;font-weight:800;color:var(--text-primary);">${l.lotNo || '-'}</span>
                </div>
                <div style="flex:0 0 118px;display:flex;flex-direction:column;gap:2px;text-align:right;">
                    <span style="font-size:0.68rem;color:var(--text-muted);font-weight:600;">작업수량</span>
                    <span style="font-size:0.92rem;font-weight:800;color:var(--accent-blue);">${UIUtils.formatNumber(Number(l.qty) || 0)} EA</span>
                </div>
                <button type="button" class="btn btn-sm btn-outline" onclick="LaserWorkModule.convertLotRowToManual(${i})"
                        title="도장LOT · 사출LOT · 수량을 직접 고칩니다"
                        style="padding:4px 8px;flex-shrink:0;">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;">edit</span>
                </button>
                <button type="button" class="btn btn-sm btn-danger" onclick="LaserWorkModule.removeLotRow(${i})"
                        style="padding:4px 8px;flex-shrink:0;">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;">close</span>
                </button>
            </div>
        `).join('');
    }

    // ── 레이저 대기품 필터 ─────────────────────────────────────────────
    // 차종 변경 → 품명 드롭다운 갱신
    function onSbCarChange() {
        const car     = (document.getElementById('lwSbCar')  || {}).value || '';
        const partSel = document.getElementById('lwSbPart');
        if (!partSel) return;

        const parts = [...new Set([
            ..._standbyItems.filter(w => !car || w.carModel === car).map(w => w.partName),
            ..._getLaserRelatedProducts()
                .filter(p => !car || _productCarName(p) === car)
                .map(_productPartName)
        ].filter(Boolean))].sort();

        partSel.innerHTML = '<option value="">-- 품명 --</option>' +
            parts.map(p => `<option value="${p}">${p}</option>`).join('');
        partSel.disabled = parts.length === 0;

        const resEl = document.getElementById('lwStandbyResults');
        if (resEl) resEl.innerHTML = '<span style="color:var(--text-muted)">품명을 선택하세요.</span>';
        _renderResidualInfo('', '');
    }

    // 검사 후 잔량 현황 섹션 렌더링 (최근 외관검사 기록 기반)
    // 수량은 레이져 잔량 재고 현황(LaserWipModule)과 같은 실시간 값 — 외관검사 1건의 스냅샷이 아님
    let _residualInfoToken = 0;
    async function _renderResidualInfo(car, part) {
        const el = document.getElementById('lwResidualInfo');
        if (!el) return;
        const token = ++_residualInfoToken;
        if (!car || !part) { el.style.display = 'none'; return; }

        const inspections = Storage.getAll(DB.STORES.LASER_INSPECTIONS) || [];
        const matching = inspections
            .filter(i => i.carModel === car && i.partName === part && typeof i.residualQty === 'number')
            .sort((a, b) => (b.date || '').localeCompare(a.date || '') ||
                            (b.inspectionStartTime || '').localeCompare(a.inspectionStartTime || ''));
        const latest = matching[0] || {};

        let residualQty = Number(latest.residualQty) || 0;
        if (typeof LaserWipModule !== 'undefined' && typeof LaserWipModule.getResidualQtyAsync === 'function') {
            try {
                residualQty = Math.max(0, Number(await LaserWipModule.getResidualQtyAsync(car, part, '')) || 0);
            } catch (e) {
                console.warn('[LaserWork] 잔량 재고 조회 실패, 최근 검사 잔량 사용:', e);
            }
        }
        if (token !== _residualInfoToken) return;

        if (residualQty <= 0) {
            el.style.display = 'none';
            return;
        }

        el.style.display = 'block';
        el.innerHTML = `
        <div style="padding:8px 12px;background:rgba(245,158,11,0.07);border:1px solid rgba(245,158,11,0.4);border-radius:8px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span class="material-symbols-outlined" style="font-size:1rem;color:var(--accent-orange);">inventory</span>
            <span style="font-weight:700;font-size:0.85rem;color:var(--accent-orange);">레이져 포장 잔량</span>
            <span style="font-size:0.78rem;color:var(--text-muted);">${car} / ${part}</span>
            <span style="margin-left:auto;font-size:1rem;font-weight:800;color:var(--accent-orange);">${UIUtils.formatNumber(residualQty)} EA</span>
            <span style="font-size:0.72rem;color:var(--text-muted);">(현재 포장 잔량)</span>
        </div>`;
    }

    // 품명 변경 → 결과 테이블 렌더링
    function onSbPartChange() {
        const car  = (document.getElementById('lwSbCar')  || {}).value || '';
        const part = (document.getElementById('lwSbPart') || {}).value || '';
        renderStandbyResults(car, part);
        _renderResidualInfo(car, part);
    }

    // 필터 결과 테이블 렌더링 (선입선출: 도장작업일 오름차순)
    function renderStandbyResults(car, part) {
        const el = document.getElementById('lwStandbyResults');
        if (!el) return;
        if (!part) {
            el.innerHTML = '<span style="color:var(--text-muted)">품명을 선택하세요.</span>';
            return;
        }

        // 연결(분할 납품처) 대상 제품(예: KNOB BLACK [LED]-일흥)은 대기 재고가 원품 이름으로만 잡히므로
        // 원품(예: KNOB [LED] BK 1spot)의 대기품을 대신 보여주고, LOT 선택 시 분할 패널로 수량을 나눈다.
        const allProds = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const targetIds = new Set(allProds
            .filter(p => (!car || _productCarName(p) === car) && _productPartName(p) === part)
            .map(p => p.id).filter(Boolean));
        const sourceParts = new Set(allProds
            .filter(p => p.linkedProductId && targetIds.has(p.linkedProductId) && (!car || _productCarName(p) === car))
            .map(_productPartName).filter(Boolean));
        const ownItems = _standbyItems.filter(w => (!car || w.carModel === car) && w.partName === part);
        const viaSource = ownItems.length === 0 && sourceParts.size > 0;

        // 오름차순 정렬: 오래된 항목이 맨 위 (선입선출)
        const filtered = (viaSource
            ? _standbyItems.filter(w => (!car || w.carModel === car) && sourceParts.has(w.partName))
            : ownItems)
            .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

        const sourceNotice = viaSource
            ? `<div style="font-size:0.75rem; color:var(--accent-orange); font-weight:600; margin-bottom:6px; display:flex; align-items:center; gap:4px;">
                   <span class="material-symbols-outlined" style="font-size:0.9rem;">link</span>
                   ${part}은(는) 연결 제품입니다 — 원품 ${[...sourceParts].join(', ')} 대기품에서 LOT 선택 후 분할 수량을 입력하세요.
               </div>`
            : '';

        if (filtered.length === 0) {
            if (sourceParts.size > 0) {
                el.innerHTML = `<span style="color:var(--text-muted)">원품(${[...sourceParts].join(', ')})의 대기품이 없습니다.</span>`;
                return;
            }
            el.innerHTML = '<span style="color:var(--text-muted)">해당 품목의 대기품이 없습니다.</span>';
            return;
        }

        const oldestDate = filtered[0].date || '';

        // 현재 재고 합계: 보정 후 FIFO 행 합산(상단·행 잔여 동일 경로)
        const totalBalance = filtered.reduce(function(sum, w) {
            const lots = Array.isArray(w.lots) && w.lots.length > 0
                ? w.lots
                : [{ qty: Number(w.productionQty) || 0 }];
            return sum + lots.reduce(function(s, l) { return s + (Number(l.qty) || 0); }, 0);
        }, 0);

        el.innerHTML = `${sourceNotice}
            <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:6px; gap:8px;">
                <div style="font-size:0.75rem; color:var(--accent-green); font-weight:600; display:flex; align-items:center; gap:4px;">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;">swap_vert</span>
                    선입선출(FIFO) 순서 — 도장 LOT 오래된 순으로 정렬됨
                </div>
                <div style="display:flex; align-items:center; gap:6px; background:rgba(37,99,235,0.08); border:1px solid rgba(37,99,235,0.2); border-radius:6px; padding:3px 10px;">
                    <span class="material-symbols-outlined" style="font-size:14px; color:var(--accent-blue);">inventory_2</span>
                    <span style="font-size:0.75rem; color:var(--text-secondary);">현재 재고 합계</span>
                    <span style="font-size:0.88rem; font-weight:700; color:var(--accent-blue);">${UIUtils.formatNumber(totalBalance)} EA</span>
                </div>
            </div>
            <table style="width:100%; border-collapse:collapse; table-layout:fixed;">
                <colgroup>
                    <col style="width:82px;">
                    <col style="width:86px;">
                    <col style="width:auto;">
                    <col style="width:64px;">
                    <col style="width:92px;">
                    <col style="width:150px;">
                    <col style="width:88px;">
                    <col style="width:120px;">
                    <col style="width:88px;">
                </colgroup>
                <thead>
                    <tr style="background:var(--bg-primary);">
                        <th style="padding:5px 8px; text-align:center; font-size:0.78rem; border-bottom:1px solid var(--border-color);">FIFO</th>
                        <th style="padding:5px 8px; text-align:left; font-size:0.78rem; border-bottom:1px solid var(--border-color);">차종</th>
                        <th style="padding:5px 8px; text-align:left; font-size:0.78rem; border-bottom:1px solid var(--border-color);">품명</th>
                        <th style="padding:5px 8px; text-align:left; font-size:0.78rem; border-bottom:1px solid var(--border-color);">컬러</th>
                        <th style="padding:5px 8px; text-align:left; font-size:0.78rem; border-bottom:1px solid var(--border-color);">도장LOT</th>
                        <th style="padding:5px 8px; text-align:left; font-size:0.78rem; border-bottom:1px solid var(--border-color);">사출LOT</th>
                        <th style="padding:5px 8px; text-align:right; font-size:0.78rem; border-bottom:1px solid var(--border-color);">잔여수량</th>
                        <th style="padding:5px 8px; text-align:right; font-size:0.78rem; border-bottom:1px solid var(--border-color);">작업수량</th>
                        <th style="padding:5px 8px; text-align:center; font-size:0.78rem; border-bottom:1px solid var(--border-color);">선택</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map((w, i) => {
                        const globalIdx = _standbyItems.indexOf(w);
                        const isFirst = i === 0;
                        const rowBg = isFirst ? 'background:rgba(52,211,153,0.07);' : '';
                        const orderBadge = isFirst
                            ? `<span style="color:var(--accent-green);font-weight:700;font-size:0.8rem;">① 선출</span>`
                            : `<span style="color:#f59e0b;font-size:0.75rem;">⚠ 후순위</span>`;
                        // ✓ 같은 도장LOT(도장작업)은 사출LOT가 여러 개여도 한 행으로 묶고,
                        //   사출LOT는 참고용 목록으로만 표기한다 (선택/입력은 도장LOT 단위로 1번만).
                        const lots = Array.isArray(w.lots) && w.lots.length > 0 ? w.lots : [{ lotNo: w.lotNo || '', qty: Number(w.productionQty) || 0 }];
                        const totalQty = lots.reduce((s, l) => s + (Number(l.qty) || 0), 0);
                        const lotNoText = [...new Set(lots.map(l => l.lotNo).filter(Boolean))].join(', ') || '-';
                        const paintLotText = w.date ? w.date.replace(/-/g,'').slice(2,8) : '-';
                        const inputId = `lwLotPickQty_${globalIdx}`;
                        return `
                        <tr style="${rowBg}" onmouseover="this.style.background='var(--bg-hover)'" onmouseout="this.style.background='${rowBg}'">
                            <td style="padding:5px 8px; text-align:center; white-space:nowrap;">${orderBadge}</td>
                            <td style="padding:5px 8px; white-space:nowrap;">${w.carModel || '-'}</td>
                            <td style="padding:5px 8px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${w.partName || '-'}</td>
                            <td style="padding:5px 8px; white-space:nowrap;">${w.color || '-'}</td>
                            <td style="padding:5px 8px; font-family:monospace; font-size:0.8rem; color:var(--accent-green); white-space:nowrap;">${paintLotText}</td>
                            <td style="padding:5px 8px; font-family:monospace; font-size:0.78rem; white-space:normal; overflow-wrap:anywhere;" title="${lotNoText}">${lotNoText}</td>
                            <td style="padding:5px 8px; text-align:right; font-weight:700; color:var(--accent-blue); white-space:nowrap;">${UIUtils.formatNumber(totalQty)}</td>
                            <td style="padding:5px 8px; text-align:right;">
                                <input id="${inputId}" type="text" class="form-input" inputmode="numeric" enterkeyhint="done" data-ime-dismiss="true" value="" placeholder="입력" style="height:30px;text-align:right;padding:4px 8px;"
                                       oninput="this.value=this.value.replace(/[^0-9]/g,'');LaserWorkModule.previewStandbyQty(${globalIdx}, this.value)">
                            </td>
                            <td style="padding:5px 8px; text-align:center; white-space:nowrap;">
                                <button class="btn btn-sm btn-primary" onclick="LaserWorkModule.selectStandbyItem(${globalIdx}, '${inputId}')">LOT 선택</button>
                            </td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>`;
    }

    // 대기품 항목 선택 → 폼 자동 채움 + 선입선출 경고
    // ✓ 도장LOT(도장작업) 단위로 선택한다. 사출LOT가 여러 개여도 pickQty를 사출LOT 순서대로
    //   배분해 _selectedLots에 기록만 남기고(선입선출), 사용자는 도장LOT 1건으로만 조작한다.
    function selectStandbyItem(idx, qtyInputId) {
        const w = _standbyItems[idx];
        if (!w) return;
        const lots = Array.isArray(w.lots) && w.lots.length > 0 ? w.lots : [{ lotNo: w.lotNo || '', qty: Number(w.productionQty) || 0 }];
        const maxQty = lots.reduce((sum, l) => sum + (Number(l.qty) || 0), 0);
        const pickQty = Number((document.getElementById(qtyInputId) || {}).value) || 0;
        if (pickQty <= 0) {
            UIUtils.toast('작업수량을 입력하세요.', 'warning');
            return;
        }
        if (pickQty > maxQty) {
            UIUtils.toast(`잔여수량(${UIUtils.formatNumber(maxQty)}EA)보다 큰 수량은 선택할 수 없습니다.`, 'warning');
            return;
        }
        // 이 도장LOT(도장작업일 기준)에서 이미 선택된 수량 합계 — 사출LOT 구분 없이 전체로 체크
        const sameSelectedQty = _selectedLots
            .filter(row => (row.paintDate || '') === (w.date || ''))
            .reduce((sum, row) => sum + (Number(row.qty) || 0), 0);
        if (sameSelectedQty + pickQty > maxQty) {
            UIUtils.toast(`이미 선택한 수량을 포함하면 잔여수량(${UIUtils.formatNumber(maxQty)}EA)을 초과합니다.`, 'warning');
            return;
        }

        // 선입선출(FIFO) 체크: 같은 차종/품명 중 가장 오래된 항목인지 확인
        const sameItems = _standbyItems
            .filter(s => s.carModel === w.carModel && s.partName === w.partName)
            .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
        const oldestDate = sameItems.length > 0 ? (sameItems[0].date || '') : '';
        if (w.date > oldestDate) {
            UIUtils.toast(
                `⚠ 선입선출 원칙 위반: 더 오래된 재고가 있습니다 (도장일: ${oldestDate})`,
                'warning'
            );
        }

        // 차종/품명/컬러 모듈 변수에 저장
        _selectedCarModel = w.carModel || '';
        _selectedPartName = w.partName || '';
        _selectedColor    = w.color    || '';
        updateLaserGuideChecks();

        // ✓ pickQty를 이 도장LOT의 사출LOT들에 순서대로(선입선출) 배분해 각각 기록으로 남긴다.
        //   이미 다른 선택으로 소모된 사출LOT 잔량은 제외하고 배분한다.
        const consumedByLot = {};
        _selectedLots.forEach(row => {
            if ((row.paintDate || '') !== (w.date || '')) return;
            const key = row.lotNo || '';
            consumedByLot[key] = (consumedByLot[key] || 0) + (Number(row.qty) || 0);
        });
        let remaining = pickQty;
        lots.forEach(lot => {
            if (remaining <= 0) return;
            const lotNo = lot.lotNo || w.lotNo || '';
            const already = consumedByLot[lotNo] || 0;
            const available = Math.max(0, (Number(lot.qty) || 0) - already);
            if (available <= 0) return;
            const take = Math.min(available, remaining);
            if (take > 0) {
                _selectedLots.push({ paintDate: w.date || '', lotNo, qty: take, manual: false });
                consumedByLot[lotNo] = already + take;
                remaining -= take;
            }
        });
        renderLotRows();

        // 선택한 작업수량만 총 작업수량에 반영
        const qtyEl = document.getElementById('lwQuantity');
        if (qtyEl) qtyEl.value = _selectedLotQtyTotal() || '';
        _refreshLaserCycleSpec(true);
        calcCompletedQty();
        updateStandardEndTime(false);

        // 연결 제품 감지 → 분할 패널 표시
        const splitPanel = document.getElementById('lwSplitPanel');
        if (splitPanel) {
            const allProds = Storage.getAll(DB.STORES.PRODUCTS) || [];
            const selProd = _findProductForWork(w.carModel, w.partName, w.color);
            const linkedProdId = selProd ? selProd.linkedProductId : null;
            const linkedProd = linkedProdId ? allProds.find(p => p.id === linkedProdId) : null;
            if (linkedProd) {
                document.getElementById('lwSplitLinkedProductId').value = linkedProd.id;
                document.getElementById('lwSplitLabelA').textContent = `${selProd.partName} (${selProd.customer || '납품처 없음'})`;
                document.getElementById('lwSplitLabelB').textContent = `${linkedProd.partName} (${linkedProd.customer || '납품처 없음'})`;
                const stock = _selectedLotQtyTotal() || pickQty;
                document.getElementById('lwSplitStock').textContent = UIUtils.formatNumber(stock);
                splitPanel.style.display = 'block';
            } else {
                splitPanel.style.display = 'none';
            }
        }

        const lotSummary = [...new Set(lots.map(l => l.lotNo).filter(Boolean))].join(', ') || '-';
        UIUtils.toast(`${w.carModel} / ${w.partName} / ${lotSummary} ${UIUtils.formatNumber(pickQty)}EA 선택되었습니다.`, 'success');
    }

    function onSplitQtyChange() {
        const qA = Number((document.getElementById('lwSplitQtyA') || {}).value) || 0;
        const qB = Number((document.getElementById('lwSplitQtyB') || {}).value) || 0;
        const stock = Number(String((document.getElementById('lwSplitStock') || {}).textContent || '').replace(/,/g, '')) || 0;
        const total = qA + qB;
        const ok = total === stock;
        const el = document.getElementById('lwSplitTotal');
        if (el) el.innerHTML = `합계: <strong style="color:${ok ? 'var(--accent-green)' : 'var(--accent-red)'};">${UIUtils.formatNumber(total)}</strong> / 대기 <strong id="lwSplitStock">${UIUtils.formatNumber(stock)}</strong> EA
            ${!ok && total > 0 ? `<span style="margin-left:8px;font-size:0.75rem;color:var(--accent-red);">⚠ 합계가 대기 수량과 다릅니다</span>` : ''}`;
    }

    function onCarModelChange(prevPart = '', prevColor = '') {
        const car = document.getElementById('lwCarModel').value;
        const partSelect = document.getElementById('lwPartName');
        const colorSelect = document.getElementById('lwColor');
        const products = _getLaserRelatedProducts();

        partSelect.innerHTML = '<option value="">-- 품명 선택 --</option>';
        colorSelect.innerHTML = '<option value="">-- 컬러 선택 --</option>';

        _renderResidualInfo('', '');
        if (!car) return;
        const parts = [...new Set(products.filter(p => _productCarName(p) === car).map(_productPartName).filter(Boolean))].sort();
        partSelect.innerHTML = '<option value="">-- 품명 선택 --</option>' +
            parts.map(p => `<option value="${p}" ${p === prevPart ? 'selected' : ''}>${p}</option>`).join('');

        if (prevPart) onPartChange(prevPart, prevColor);
    }

    function onPartChange(selectedPart = '', prevColor = '') {
        const car = document.getElementById('lwCarModel').value;
        const part = selectedPart || document.getElementById('lwPartName').value;
        const colorSelect = document.getElementById('lwColor');
        const products = _getLaserRelatedProducts();

        colorSelect.innerHTML = '<option value="">-- 컬러 선택 --</option>';
        if (!car || !part) return;

        const colors = [...new Set(products.filter(p => _productCarName(p) === car && _productPartName(p) === part).map(_productColorName).filter(Boolean))].sort();
        colorSelect.innerHTML = '<option value="">-- 컬러 선택 --</option>' +
            colors.map(c => `<option value="${c}" ${c === prevColor ? 'selected' : ''}>${c}</option>`).join('');
        _selectedCarModel = car;
        _selectedPartName = part;
        _selectedColor = prevColor || colorSelect.value || '';
        updateLaserGuideChecks();
        _refreshLaserCycleSpec(true);
        _renderResidualInfo(car, part);
    }

    function refreshLaserCycleSpec(forceValue = false) {
        const carEl = document.getElementById('lwCarModel');
        const partEl = document.getElementById('lwPartName');
        const colorEl = document.getElementById('lwColor');
        if (carEl) _selectedCarModel = carEl.value || '';
        if (partEl) _selectedPartName = partEl.value || '';
        if (colorEl) _selectedColor = colorEl.value || '';
        updateLaserGuideChecks();
        _refreshLaserCycleSpec(forceValue);
    }

    function toggleManualSection() {
        const checked = !!((document.getElementById('lwManualToggle') || {}).checked);
        const section = document.getElementById('lwManualSection');
        if (section) section.style.display = checked ? 'block' : 'none';
    }

    function onQcToggle(cbId) {
        const cb = document.getElementById(cbId);
        const sub = document.getElementById(cbId + 'SubItems');
        if (!cb || !sub) return;
        sub.style.display = cb.checked ? 'flex' : 'none';
        checkQcProgress();
    }

    function _qcStageComplete(prefix) {
        const g = id => !!(document.getElementById(id) || {}).checked;
        return g(prefix + 'Quality') && g(prefix + 'Position') && g(prefix + 'Photo');
    }

    function _qcStageTouched(prefix) {
        const g = id => !!(document.getElementById(id) || {}).checked;
        return g(prefix + 'Quality') || g(prefix + 'Position') || g(prefix + 'Photo');
    }

    function _currentWorkQtyForQc() {
        return Number((document.getElementById('lwQuantity') || {}).value) || _selectedLotQtyTotal() || 0;
    }

    function _qcRequiredStages(qty = _currentWorkQtyForQc()) {
        const n = Number(qty) || 0;
        if (n > 0 && n <= 8000) return { first: true, middle: false, last: true, label: '8,000개 이하: 초품 + 종품' };
        return { first: true, middle: true, last: true, label: '8,000개 초과: 초품 + 중품 + 종품' };
    }

    function checkQcProgress() {
        const required = _qcRequiredStages();
        const firstDone  = _qcStageComplete('lwQcFirst');

        function setStageDoneVisual(prefix, done) {
            const icon = document.getElementById(prefix + 'DoneIcon');
            if (icon) icon.style.color = done ? 'var(--accent-blue)' : 'var(--text-muted)';
        }

        function clearStage(prefix) {
            [prefix, `${prefix}Quality`, `${prefix}Position`, `${prefix}Photo`].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.checked = false;
            });
            const loss = document.getElementById(`${prefix}Loss`);
            if (loss) loss.value = '';
        }

        function setCardEnabled(prefix, enabled, isRequired = true) {
            const card = document.getElementById(prefix + 'Card');
            if (!card) return;
            card.style.opacity = enabled ? '' : '0.4';
            card.style.pointerEvents = enabled ? '' : 'none';
            card.dataset.required = isRequired ? '1' : '0';
            const sub = document.getElementById(prefix + 'SubItems');
            if (sub) sub.style.display = 'flex';
            const cb = document.getElementById(prefix);
            if (cb) cb.disabled = !enabled;
        }

        setCardEnabled('lwQcFirst', true, true);
        setCardEnabled('lwQcMiddle', required.middle, required.middle);
        setCardEnabled('lwQcLast', required.last, required.last);
        setStageDoneVisual('lwQcFirst', firstDone);
        setStageDoneVisual('lwQcMiddle', required.middle && _qcStageComplete('lwQcMiddle'));
        setStageDoneVisual('lwQcLast', required.last && _qcStageComplete('lwQcLast'));

        const ruleEl = document.getElementById('lwQcRuleText');
        if (ruleEl) ruleEl.textContent = required.label;

        if (!required.middle) clearStage('lwQcMiddle');
        if (!required.last) clearStage('lwQcLast');
    }

    async function uploadQcPhoto(type, cbId) {
        const input = document.getElementById(cbId + 'PhotoFile');
        if (!input || !input.files[0]) return;
        const file = input.files[0];
        const toast = UIUtils.toast('사진 업로드 중...', 'info');
        try {
            const url = await ApiClient.uploadPhoto(file, 'laser');
            _qcPhotos[type] = { name: file.name, url };
            const wrap = document.getElementById(cbId + 'PhotoPreviewWrap');
            const img  = document.getElementById(cbId + 'PhotoPreview');
            if (img)  img.src = ApiClient.photoUrl(url);
            if (wrap) wrap.style.display = 'block';
            const photoCb = document.getElementById(cbId + 'Photo');
            if (photoCb) photoCb.checked = true;
            checkQcProgress();
            UIUtils.toast('사진 업로드 완료', 'success');
        } catch (e) {
            UIUtils.toast('사진 업로드 실패: ' + e.message, 'error');
        }
    }

    function viewQcPhoto(type) {
        const p = _qcPhotos[type];
        if (!p || !p.url) return;
        const src = ApiClient.photoUrl(p.url);
        UIUtils.showModal('사진 확인', `<img src="${src}" style="max-width:100%;border-radius:8px;">`, '', 'md');
    }

    // 작업 이력 테이블의 초/중/종품 썸네일 클릭 시 원본 크기로 확인
    function viewQcPhotoUrl(url, label) {
        if (!url) return;
        const src = typeof ApiClient !== 'undefined' ? ApiClient.photoUrl(url) : url;
        UIUtils.showModal(label ? `${label} 사진 확인` : '사진 확인', `<img src="${src}" style="max-width:100%;border-radius:8px;">`, '', 'md');
    }

    function calcCompletedQty() {
        const qty   = Number((document.getElementById('lwQuantity') || {}).value) || _selectedLotQtyTotal();
        // ✓ 단일 LOT인 경우, 수량 필드를 직접 수정하면 LOT 수량도 함께 동기화한다.
        //   (동기화하지 않으면 저장 시 LOT 합계가 우선 적용되어 사용자의 수량 수정이 조용히 무시됨)
        if (_selectedLots.length === 1 && qty > 0) {
            _selectedLots[0].qty = qty;
        }
        checkQcProgress();
        const loss1 = Number((document.getElementById('lwQcFirstLoss')  || {}).value) || 0;
        const loss2 = Number((document.getElementById('lwQcMiddleLoss') || {}).value) || 0;
        const loss3 = Number((document.getElementById('lwQcLastLoss')   || {}).value) || 0;
        const total = loss1 + loss2 + loss3;
        const completed = Math.max(0, qty - total);
        const fmt = UIUtils.formatNumber;
        const qd = document.getElementById('lwQtyDisplay');
        const ld = document.getElementById('lwLossDisplay');
        const cd = document.getElementById('lwCompletedDisplay');
        if (qd) qd.textContent = fmt(qty);
        if (ld) ld.textContent = fmt(total);
        if (cd) cd.textContent = fmt(completed);
        _refreshLaserCycleSpec(false);
        updateStandardEndTime(true);
    }

    function addExternalWorker() {
        const row = document.getElementById('lwExternalWorkerRow');
        if (!row) return;
        const isVisible = row.style.display !== 'none';
        row.style.display = isVisible ? 'none' : 'flex';
        if (!isVisible) {
            const input = document.getElementById('lwExternalWorkerName');
            if (input) { input.value = ''; setTimeout(() => input.focus(), 0); }
        }
    }

    function confirmAddExternalWorker() {
        const input = document.getElementById('lwExternalWorkerName');
        const cleanName = String((input || {}).value || '').trim();
        if (!cleanName) { if (input) input.focus(); return; }
        if (!_externalWorkers.includes(cleanName)) _externalWorkers.push(cleanName);

        ['lwWorker1', 'lwWorker2', 'lwWorker3'].forEach(id => {
            const select = document.getElementById(id);
            if (!select) return;
            const exists = Array.from(select.options).some(opt => opt.value === cleanName);
            if (!exists) {
                const opt = document.createElement('option');
                opt.value = cleanName;
                opt.textContent = cleanName;
                select.appendChild(opt);
            }
        });

        const firstEmpty = ['lwWorker1', 'lwWorker2', 'lwWorker3']
            .map(id => document.getElementById(id))
            .find(sel => sel && !sel.value);
        if (firstEmpty) firstEmpty.value = cleanName;

        const row = document.getElementById('lwExternalWorkerRow');
        if (row) row.style.display = 'none';
    }

    function cancelAddExternalWorker() {
        const row = document.getElementById('lwExternalWorkerRow');
        if (row) row.style.display = 'none';
    }

    function _inputValue(id) {
        const el = document.getElementById(id);
        return el ? String(el.value || '').trim() : '';
    }

    function _focusInput(id) {
        const el = document.getElementById(id);
        if (el && typeof el.focus === 'function') el.focus();
    }

    function collectData() {
        updateLaserGuideChecks();
        checkQcProgress();
        const manualEnabled = !!((document.getElementById('lwManualToggle') || {}).checked);
        const manualCarModel = (document.getElementById('lwCarModel') || {}).value || '';
        const manualPartName = (document.getElementById('lwPartName') || {}).value || '';
        const manualColor = (document.getElementById('lwColor') || {}).value || '';
        const manualPaintLot = (document.getElementById('lwManualPaintLot') || {}).value || '';
        const manualInjLot = (document.getElementById('lwManualInjLot') || {}).value || '';
        const effectiveLots = _selectedLots.length > 0
            ? _selectedLots
            : (manualEnabled && (manualPaintLot || manualInjLot) ? [{ paintDate: manualPaintLot, lotNo: manualInjLot }] : []);
        const mergedLots = _mergeLots(effectiveLots);
        const selectedLotQty = mergedLots.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0);
        const _qcFirstLoss  = Number((document.getElementById('lwQcFirstLoss')  || {}).value) || 0;
        const _qcMiddleLoss = Number((document.getElementById('lwQcMiddleLoss') || {}).value) || 0;
        const _qcLastLoss   = Number((document.getElementById('lwQcLastLoss')   || {}).value) || 0;
        const _totalLoss    = _qcFirstLoss + _qcMiddleLoss + _qcLastLoss;
        const _workQty      = selectedLotQty > 0 ? selectedLotQty : (Number((document.getElementById('lwQuantity') || {}).value) || 0);
        const _completedQty = Math.max(0, _workQty - _totalLoss);
        const _cycleSpec = _getLaserCycleSpec(
            _selectedCarModel || (manualEnabled ? manualCarModel : ''),
            _selectedPartName || (manualEnabled ? manualPartName : ''),
            _selectedColor || (manualEnabled ? manualColor : '')
        );
        const effectiveCarModel = _selectedCarModel || (manualEnabled ? manualCarModel : '');
        const effectivePartName = _selectedPartName || (manualEnabled ? manualPartName : '');
        const effectiveColor = _selectedColor || (manualEnabled ? manualColor : '');
        const effectiveProduct = _findProductForWork(effectiveCarModel, effectivePartName, effectiveColor);
        return {
            date: document.getElementById('lwDate').value,
            machine: document.getElementById('lwMachine').value,
            startTime: document.getElementById('lwStartTime').value,
            endTime: document.getElementById('lwEndTime').value,
            standardEndTime: (document.getElementById('lwEndTime') || {}).dataset?.standardEnd || '',
            overtimeReason: (document.getElementById('lwOvertimeReason') || {}).value?.trim() || '',
            overtimeNotified: (document.getElementById('lwOvertimeNotified') || {}).value === '1',
            productId: effectiveProduct ? (effectiveProduct.id || '') : '',
            carModel: effectiveCarModel,
            partName: effectivePartName,
            color: effectiveColor,
            paintDate: mergedLots.length > 0 ? (mergedLots[0].paintDate || '') : '',
            paintLots: mergedLots.map(l => ({ paintDate: l.paintDate, lotNo: l.lotNo, qty: Number(l.qty) || 0, manual: !!l.manual })),
            manualInput: manualEnabled && _selectedLots.length === 0,
            engravingTime: Number(document.getElementById('lwEngravingTime').value) || 0,
            jigTime: Number(_cycleSpec.jigCt) || 0,
            quantity: selectedLotQty > 0 ? selectedLotQty : (Number(document.getElementById('lwQuantity').value) || 0),
            paintLot: [...new Set(mergedLots.map(l => l.lotNo).filter(Boolean))].join(', '),
            programName: document.getElementById('lwProgramName').value.trim(),
            lensHeight: document.getElementById('lwLensHeight').value.trim(),
            qcFirst: _qcStageTouched('lwQcFirst'),
            qcMiddle: _qcStageTouched('lwQcMiddle'),
            qcLast: _qcStageTouched('lwQcLast'),
            qcFirstQuality:  (document.getElementById('lwQcFirstQuality')  || {}).checked || false,
            qcFirstPosition: (document.getElementById('lwQcFirstPosition') || {}).checked || false,
            qcFirstPhoto:    (document.getElementById('lwQcFirstPhoto')    || {}).checked || false,
            qcMiddleQuality:  (document.getElementById('lwQcMiddleQuality')  || {}).checked || false,
            qcMiddlePosition: (document.getElementById('lwQcMiddlePosition') || {}).checked || false,
            qcMiddlePhoto:    (document.getElementById('lwQcMiddlePhoto')    || {}).checked || false,
            qcLastQuality:  (document.getElementById('lwQcLastQuality')  || {}).checked || false,
            qcLastPosition: (document.getElementById('lwQcLastPosition') || {}).checked || false,
            qcLastPhoto:    (document.getElementById('lwQcLastPhoto')    || {}).checked || false,
            qcFirstPhotoUrl:  (_qcPhotos.First  && _qcPhotos.First.url)  || '',
            qcMiddlePhotoUrl: (_qcPhotos.Middle && _qcPhotos.Middle.url) || '',
            qcLastPhotoUrl:   (_qcPhotos.Last   && _qcPhotos.Last.url)   || '',
            qcFirstLoss:  _qcFirstLoss,
            qcMiddleLoss: _qcMiddleLoss,
            qcLastLoss:   _qcLastLoss,
            completedQty: _completedQty,
            packUnit: (() => { const s = String(_cycleSpec.packUnit||'').replace(/,/g,''); return Number(s) || Number((s.match(/^(\d+(?:\.\d+)?)/)||[])[1]) || 0; })(),
            worker1: document.getElementById('lwWorker1').value.trim(),
            worker2: document.getElementById('lwWorker2').value.trim(),
            worker3: document.getElementById('lwWorker3').value.trim()
        };
    }

    // strict=false(등록/저장 시): 초품만 필수 — 초중종품은 시차를 두고 나중에 입력하므로 등록 시점엔 중품/종품을 강제하지 않는다.
    // strict=true(작업완료 시): 수량 기준으로 요구되는 초/중/종품을 모두 필수로 검사한다.
    function validateWorkRequired(data, opts = {}) {
        const strict = opts.strict !== false;
        const manualEnabled = !!((document.getElementById('lwManualToggle') || {}).checked);
        const missing = [];
        let focusId = '';
        const add = (label, id) => {
            if (!missing.includes(label)) missing.push(label);
            if (!focusId && id) focusId = id;
        };

        if (!data.carModel) add('차종', manualEnabled ? 'lwCarModel' : 'lwSbCar');
        if (!data.partName) add('품명', manualEnabled ? 'lwPartName' : 'lwSbPart');
        if (!data.color) add('컬러', 'lwColor');
        if (!data.quantity || Number(data.quantity) <= 0) add('작업수량', 'lwQuantity');

        // 제품 마스터에 등록된 컬러만 허용
        if (data.carModel && data.partName && data.color) {
            const masterColors = [...new Set((_getLaserRelatedProducts() || [])
                .filter(function(p) {
                    return _productCarName(p) === data.carModel && _productPartName(p) === data.partName;
                })
                .map(_productColorName)
                .filter(Boolean))];
            if (masterColors.length && masterColors.indexOf(data.color) < 0) {
                UIUtils.toast('컬러는 제품 마스터에 등록된 값만 사용할 수 있습니다: ' + masterColors.join(', '), 'warning');
                _focusInput('lwColor');
                return false;
            }
            if (!masterColors.length) {
                UIUtils.toast('제품 마스터에 해당 차종·품명이 없습니다.', 'warning');
                return false;
            }
        }

        if (manualEnabled && _selectedLots.length === 0) {
            const paintLotWrap = document.getElementById('lwManualPaintLotWrap');
            const paintLotNeeded = !paintLotWrap || paintLotWrap.style.display !== 'none';
            if (paintLotNeeded && !_inputValue('lwManualPaintLot')) add('도장 LOT', 'lwManualPaintLot');
            if (!_inputValue('lwManualInjLot')) add('사출 LOT', 'lwManualInjLot');
        } else {
            if (!_selectedLots.length) add('작업 LOT 선택', 'lwSbCar');
            _selectedLots.forEach((lot, idx) => {
                if (!String(lot.paintDate || '').trim()) add(`LOT ${idx + 1} 도장작업일`, '');
                if (!String(lot.lotNo || '').trim()) add(`LOT ${idx + 1} 사출 LOT`, '');
                if (!(Number(lot.qty) > 0)) add(`LOT ${idx + 1} 작업수량`, '');
            });
        }

        if (!data.date) add('작업일자', 'lwDate');
        if (!data.machine) add('레이져 장비', 'lwMachine');
        if (!data.startTime) add('시작 시간', 'lwStartTime');
        if (!data.endTime) add('완료 시간', 'lwEndTime');
        if (_isEndOverStandard() && !data.overtimeReason) add('완료 지연 사유', 'lwOvertimeReason');
        if (_isEndOverStandard() && data.overtimeReason && !data.overtimeNotified) add('관리자 통보', 'lwNotifyManagerBtn');
        if (!(Number(data.engravingTime) > 0)) add('각인 시간', 'lwEngravingTime');
        if (!data.programName) add('저장이름 확인', 'lwProgramNameChecked');
        if (!data.lensHeight) add('렌즈 높이 포인터/자 확인', 'lwLensPointerChecked');

        const requiredQc = strict ? _qcRequiredStages(data.quantity) : { first: true, middle: false, last: false };
        [
            ['초품', 'lwQcFirst', data.qcFirstQuality, data.qcFirstPosition, data.qcFirstPhoto, requiredQc.first],
            ['중품', 'lwQcMiddle', data.qcMiddleQuality, data.qcMiddlePosition, data.qcMiddlePhoto, requiredQc.middle],
            ['종품', 'lwQcLast', data.qcLastQuality, data.qcLastPosition, data.qcLastPhoto, requiredQc.last],
        ].filter(row => row[5]).forEach(([label, prefix, qual, pos, photo]) => {
            if (!qual) add(`${label} 각인품질 확인`, `${prefix}Quality`);
            if (!pos) add(`${label} 위치 도면확인`, `${prefix}Position`);
            if (!photo) add(`${label} 사진 등록`, `${prefix}PhotoFile`);
        });

        if (_inputValue('lwQcFirstLoss') === '') add('초품 LOSS', 'lwQcFirstLoss');
        if (requiredQc.middle && _inputValue('lwQcMiddleLoss') === '') add('중품 LOSS', 'lwQcMiddleLoss');
        if (requiredQc.last && _inputValue('lwQcLastLoss') === '') add('종품 LOSS', 'lwQcLastLoss');

        if (!data.worker1) add('작업자 1', 'lwWorker1');
        if (!data.worker2) add('작업자 2', 'lwWorker2');

        if (missing.length) {
            UIUtils.toast(`필수 입력 항목을 확인하세요: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ` 외 ${missing.length - 6}개` : ''}`, 'warning');
            _focusInput(focusId);
            return false;
        }
        return _validateLotFormats(data);
    }

    // 도장/사출 LOT 형식: YYMMDD 6자리, 월/일 범위, 미래 날짜 금지 (수기 잔량·LOT 보정 화면과 동일 기준)
    function _lotFormatMessage(value) {
        const v = String(value == null ? '' : value).trim();
        if (!/^\d{6}$/.test(v)) return 'YYMMDD 형식(6자리 숫자)으로 입력해 주세요.';
        const mm = parseInt(v.slice(2, 4), 10);
        const dd = parseInt(v.slice(4, 6), 10);
        if (mm < 1 || mm > 12) return '월(MM)은 01~12 범위여야 합니다.';
        if (dd < 1 || dd > 31) return '일(DD)은 01~31 범위여야 합니다.';
        if (`20${v.slice(0, 2)}-${v.slice(2, 4)}-${v.slice(4, 6)}` > UIUtils.today()) return '미래 날짜는 입력할 수 없습니다.';
        return '';
    }

    // 도장 LOT는 YYMMDD 또는 날짜 선택 입력(YYYY-MM-DD)으로 들어온다
    function _paintLotFormatMessage(value) {
        const s = String(value == null ? '' : value).trim();
        return _lotFormatMessage(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s.slice(2).replace(/-/g, '') : s);
    }

    // 작업일지에 저장되는 모든 LOT(수기 입력칸·LOT 행·수정 화면에서 불러온 행)의 형식을 검사한다.
    // 형식이 틀린 LOT("26011/14", "2025.9.21" 등)는 대기품과도 대조되지 않아 재고 0 LOT로 출고 기록되기 때문이다.
    function _validateLotFormats(data) {
        const errors = [];
        let focusId = '';
        const lots = data.paintLots || [];
        lots.forEach((l, i) => {
            const prefix = lots.length > 1 ? `LOT ${i + 1} ` : '';
            if (String(l.paintDate || '').trim()) {
                const msg = _paintLotFormatMessage(l.paintDate);
                if (msg) { errors.push(`${prefix}도장 LOT "${l.paintDate}": ${msg}`); if (!focusId) focusId = 'lwManualPaintLot'; }
            }
            String(l.lotNo || '').split(',').map(function (t) { return t.trim(); }).filter(Boolean).forEach(function (tok) {
                const msg = _lotFormatMessage(tok);
                if (msg) { errors.push(`${prefix}사출 LOT "${tok}": ${msg}`); if (!focusId) focusId = 'lwManualInjLot'; }
            });
        });
        if (!errors.length) return true;
        UIUtils.toast(errors[0] + (errors.length > 1 ? ` 외 ${errors.length - 1}건` : ''), 'warning');
        if (document.getElementById(focusId)) _focusInput(focusId);
        return false;
    }

    // 수량 기준 요구되는 초/중/종품이 실제로 모두 입력 완료됐는지 확인 (완료 상태 자동 판정용)
    function _isFullyQcComplete(quantity) {
        const req = _qcRequiredStages(quantity);
        if (req.first && !_qcStageComplete('lwQcFirst')) return false;
        if (req.middle && !_qcStageComplete('lwQcMiddle')) return false;
        if (req.last && !_qcStageComplete('lwQcLast')) return false;
        if (_inputValue('lwQcFirstLoss') === '') return false;
        if (req.middle && _inputValue('lwQcMiddleLoss') === '') return false;
        if (req.last && _inputValue('lwQcLastLoss') === '') return false;
        return true;
    }

    // 저장된 작업 기록 기준 초/중/종품 입력 완료 여부 (외관 검사 대기 유입 조건)
    function isWorkQcFullyEntered(work) {
        if (!work) return false;
        return getWorkQcGapInfo(work).ready;
    }

    /** 작업 기록의 QC(초/중/종품) 누락 내역 — 검사 대기 목록 안내용 */
    function getWorkQcGapInfo(work) {
        const empty = { ready: false, ruleLabel: '', badgeText: 'QC 입력 필요', detailText: '', missingStages: [] };
        if (!work) return empty;
        if (work.status === 'in_progress') {
            return Object.assign({}, empty, {
                badgeText: '작업중 — QC 미완료',
                detailText: '작업이 아직 진행 중이라 초/중/종품 QC를 완료할 수 없습니다.'
            });
        }
        const req = _qcRequiredStages(work.quantity);
        const stages = [
            {
                key: 'first', required: req.first, label: '초품',
                quality: work.qcFirstQuality, position: work.qcFirstPosition, photo: work.qcFirstPhoto,
                legacy: work.qcFirst, loss: work.qcFirstLoss
            },
            {
                key: 'middle', required: req.middle, label: '중품',
                quality: work.qcMiddleQuality, position: work.qcMiddlePosition, photo: work.qcMiddlePhoto,
                legacy: work.qcMiddle, loss: work.qcMiddleLoss
            },
            {
                key: 'last', required: req.last, label: '종품',
                quality: work.qcLastQuality, position: work.qcLastPosition, photo: work.qcLastPhoto,
                legacy: work.qcLast, loss: work.qcLastLoss
            }
        ];
        const missingStages = [];
        stages.forEach(function (s) {
            if (!s.required) return;
            const items = [];
            const stageOk = !!(s.quality && s.position && s.photo) || !!s.legacy;
            if (!stageOk) {
                if (!s.quality && !s.legacy) items.push('각인품질');
                if (!s.position && !s.legacy) items.push('위치도면');
                if (!s.photo && !s.legacy) items.push('사진');
                if (!items.length) items.push('확인항목');
            }
            if (s.loss === undefined || s.loss === null || s.loss === '') items.push('LOSS');
            if (items.length) missingStages.push({ label: s.label, items: items });
        });
        if (!missingStages.length) {
            return { ready: true, ruleLabel: req.label, badgeText: '', detailText: '', missingStages: [] };
        }
        const stageNames = missingStages.map(function (m) { return m.label; }).join('·');
        const itemHint = missingStages.map(function (m) {
            return m.label + '(' + m.items.join('·') + ')';
        }).join(', ');
        const qty = Number(work.quantity) || 0;
        return {
            ready: false,
            ruleLabel: req.label || '',
            badgeText: stageNames + ' 미입력',
            detailText: (qty ? '작업수량 ' + qty.toLocaleString('ko-KR') + '개 → ' + (req.label || '') + '. ' : '')
                + '미입력: ' + itemHint + '. 작업일지에서 QC를 마저 입력해야 검사를 시작할 수 있습니다.',
            missingStages: missingStages
        };
    }

    function _checkLotQtyMatch(data) {
        if (_selectedLots.length > 0) {
            const lotQty = _selectedLotQtyTotal();
            if (lotQty <= 0) {
                UIUtils.toast('선택한 LOT의 작업수량을 입력하세요.', 'warning');
                return false;
            }
            if (Math.abs(lotQty - Number(data.quantity || 0)) > 0.001) {
                UIUtils.toast(`LOT 작업수량 합계(${UIUtils.formatNumber(lotQty)}EA)와 작업수량(${UIUtils.formatNumber(data.quantity)}EA)이 일치하지 않습니다.`, 'warning');
                return false;
            }
        }
        return true;
    }

    async function openAddModal(prefill) {
        // 대기품 목록에 수기 등록 재고까지 반영되도록, 모달을 열기 전에 로드를 보장한다.
        try {
            if (typeof LaserStandbyModule !== 'undefined' && LaserStandbyModule.reloadSourcesForWork) {
                await LaserStandbyModule.reloadSourcesForWork();
            } else if (typeof LaserStandbyModule !== 'undefined' && LaserStandbyModule.ensureManualOverridesLoadedForWork) {
                await LaserStandbyModule.ensureManualOverridesLoadedForWork();
            }
        } catch (e) { /* 무시 — 실패해도 도장 작업일지 기준 목록은 정상 표시 */ }

        const p = prefill || null;
        _selectedLots = [];
        _editOwnLots = [];
        _selectedCarModel = '';
        _selectedPartName = '';
        _selectedColor = '';

        let formData = {};
        if (p) {
            _selectedCarModel = p.carModel || '';
            _selectedPartName = p.partName || '';
            _selectedColor = p.color || '';
            if (Array.isArray(p.paintLots) && p.paintLots.length > 0) {
                _selectedLots = p.paintLots.map(function(lot) {
                    return {
                        paintDate: lot.paintDate || '',
                        lotNo: lot.lotNo || '',
                        qty: Number(lot.qty) || 0,
                        manual: !!lot.manual
                    };
                });
            } else if (p.paintDate || p.paintLot || p.lotNo) {
                _selectedLots = [{
                    paintDate: p.paintDate || p.date || '',
                    lotNo: p.paintLot || p.lotNo || '',
                    qty: Number(p.quantity) || Number(p.productionQty) || 0,
                    manual: false
                }];
            }
            formData = {
                date: p.workDate || UIUtils.today(),
                machine: p.machine || '',
                startTime: p.startTime || '',
                endTime: p.endTime || '',
                carModel: _selectedCarModel,
                partName: _selectedPartName,
                color: _selectedColor,
                quantity: Number(p.quantity) || Number(p.productionQty) || 0,
                programName: p.programName || '',
                lensHeight: p.lensHeight || ''
            };
        }

        _qcPhotos = { First: null, Middle: null, Last: null };
        UIUtils.showModal('레이져 작업 등록', buildFormHTML(formData), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserWorkModule.saveNew()">등록</button>
        `, 'lg');
        setTimeout(renderLotRows, 0);
        setTimeout(updateLaserGuideChecks, 0);
        setTimeout(() => _refreshLaserCycleSpec(false), 0);
        setTimeout(calcCompletedQty, 0);
        setTimeout(checkQcProgress, 0);
        setTimeout(updateOvertimeReasonVisibility, 0);
        if (!p) {
            setTimeout(function() {
                const carEl = document.getElementById('lwCarModel');
                if (carEl) {
                    onCarModelChange();
                }
                toggleManualSection();
            }, 0);
        }
    }

    // 납품처 분할 등록 시 같은 전체 LOT를 양쪽 작업에 복사하면 LOT 출고가 중복된다.
    // 원본 LOT 순서를 유지한 채 첫 작업 수량만큼 먼저 배분하고 나머지를 연결 제품에 넘긴다.
    function _partitionPaintLotsForSplit(lots, firstQty) {
        let remainingFirst = Math.max(0, Number(firstQty) || 0);
        const first = [];
        const second = [];
        (Array.isArray(lots) ? lots : []).forEach(function(lot) {
            const qty = Math.max(0, Number(lot && lot.qty) || 0);
            if (qty <= 0) return;
            const firstUsed = Math.min(qty, remainingFirst);
            const secondUsed = qty - firstUsed;
            const base = {
                paintDate: String((lot && lot.paintDate) || ''),
                lotNo: String((lot && lot.lotNo) || ''),
                manual: !!(lot && lot.manual)
            };
            if (firstUsed > 0) first.push({ ...base, qty: firstUsed });
            if (secondUsed > 0) second.push({ ...base, qty: secondUsed });
            remainingFirst -= firstUsed;
        });
        return { first, second };
    }

    function _withSplitPaintLots(data, quantity, paintLots, identityPatch) {
        const lots = Array.isArray(paintLots) ? paintLots : [];
        return {
            ...data,
            ...(identityPatch || {}),
            quantity,
            paintLots: lots,
            paintDate: lots.length > 0 ? (lots[0].paintDate || '') : '',
            paintLot: [...new Set(lots.map(function(lot) { return lot.lotNo; }).filter(Boolean))].join(', ')
        };
    }

    async function saveNew() {
        const data = collectData();
        if (!validateWorkRequired(data, { strict: false })) return;
        if (!_checkLotQtyMatch(data)) return;
        if (!(await _confirmUnverifiedStandbyLots())) return;

        // 등록은 항상 '작업중' 상태 — 완료 처리는 오직 '작업완료' 버튼으로만 한다.
        // (초품만 필요한 소량 작업도 등록 시점엔 작업중으로 두고, 명시적 완료를 거쳐 이력으로 이동)
        data.status = 'in_progress';

        // 분할 등록: 연결 제품이 있고 분할 수량이 입력된 경우
        const splitPanel = document.getElementById('lwSplitPanel');
        const linkedProductId = (document.getElementById('lwSplitLinkedProductId') || {}).value || '';
        if (splitPanel && splitPanel.style.display !== 'none' && linkedProductId) {
            const qAVal = _inputValue('lwSplitQtyA');
            const qBVal = _inputValue('lwSplitQtyB');
            if (qAVal === '' || qBVal === '') {
                UIUtils.toast('분할 수량도 모두 입력하세요.', 'warning');
                _focusInput(qAVal === '' ? 'lwSplitQtyA' : 'lwSplitQtyB');
                return;
            }
            const qA = Number(qAVal) || 0;
            const qB = Number(qBVal) || 0;
            if (qA + qB !== data.quantity) {
                UIUtils.toast(`분할 수량 합계(${qA + qB})가 대기 수량(${data.quantity})과 다릅니다.`, 'warning');
                return;
            }
            const allProds = Storage.getAll(DB.STORES.PRODUCTS) || [];
            const linkedProd = allProds.find(p => p.id === linkedProductId);
            if (qB > 0 && !linkedProd) {
                UIUtils.toast('연결 제품 정보를 찾을 수 없습니다. 제품 마스터의 연결 제품을 확인하세요.', 'error');
                return;
            }
            const sourceProd = allProds.find(function(p) {
                return p.carModel === data.carModel && p.partName === data.partName && p.color === data.color;
            }) || allProds.find(function(p) {
                return p.carModel === data.carModel && p.partName === data.partName;
            });
            const splitGroupId = Storage.generateId();
            const sourceIdentity = {
                splitGroupId,
                standbySourceProductId: sourceProd ? (sourceProd.id || '') : '',
                standbySourceCarModel: data.carModel || '',
                standbySourcePartName: data.partName || '',
                standbySourceColor: data.color || ''
            };
            const sourceLots = (data.paintLots || []).some(function(lot) { return Number(lot && lot.qty) > 0; })
                ? data.paintLots
                : [{
                    paintDate: data.paintDate || '',
                    lotNo: data.paintLot || '',
                    qty: Number(data.quantity) || 0,
                    manual: !!data.manualInput
                }];
            const splitLots = _partitionPaintLotsForSplit(sourceLots, qA);
            if (qA > 0) {
                await Storage.add(STORE, _withSplitPaintLots(data, qA, splitLots.first, sourceIdentity));
            }
            if (qB > 0 && linkedProd) {
                await Storage.add(STORE, _withSplitPaintLots(data, qB, splitLots.second, {
                    ...sourceIdentity,
                    partName: linkedProd.partName,
                    color: linkedProd.color || data.color,
                    productId: linkedProd.id || ''
                }));
            }
            UIUtils.closeModal();
            UIUtils.toast(`납품처별 분리 등록 완료 — ${(document.getElementById('lwSplitLabelA') || {}).textContent || ''}: ${qA}EA / ${(document.getElementById('lwSplitLabelB') || {}).textContent || ''}: ${qB}EA`, 'success');
            search();
            return;
        }

        await Storage.add(STORE, data);
        UIUtils.closeModal();
        UIUtils.toast('작업중으로 등록되었습니다. 중품/종품 입력 후 "작업완료" 버튼을 눌러야 작업 이력으로 이동합니다. (레이져 작업중 목록에서 확인)', 'success');
        search();
    }

    // ── 작업 상세 (보기) ───────────────────────────────────────────────
    // 도장 LOT → 도장 작업일보(해당 작업 보기), 사출 LOT → 사출 수입검사 일지(해당 검사 상세)로 바로 이동
    function _workLotPairs(d) {
        const pls = Array.isArray(d.paintLots) ? d.paintLots.filter(l => l && l.lotNo) : [];
        if (pls.length) return pls.map(l => ({ paintDate: l.paintDate || d.paintDate || '', lotNo: String(l.lotNo || ''), qty: Number(l.qty) || 0 }));
        const lot = d.paintLot || d.lotNo || '';
        return lot ? [{ paintDate: d.paintDate || '', lotNo: String(lot), qty: Number(d.quantity) || 0 }] : [];
    }

    function _paintingWorksFor(d, pair) {
        const works = Storage.getAll(DB.STORES.PAINTING_WORK) || [];
        const day = String(pair.paintDate || '').slice(0, 10);
        if (!day) return [];
        const names = [d.standbySourcePartName, d.partName].filter(Boolean);
        const hit = works.filter(w => w && String(w.date || '').slice(0, 10) === day
            && (!d.carModel || w.carModel === d.carModel)
            && ((w.lots || []).some(l => String(l && l.lotNo) === pair.lotNo) || String(w.lotNo || '') === pair.lotNo));
        const mine = hit.filter(w => names.indexOf(w.partName) >= 0);
        return (mine.length ? mine : hit).slice().sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')));
    }

    function _openPaintingWork(w) {
        const line = String(w.line || '');
        const pageId = line === '도장-B' ? 'painting-work-b' : 'painting-work-a';
        try {
            if (typeof AuthModule !== 'undefined' && typeof AuthModule.canAccessPage === 'function' && !AuthModule.canAccessPage(pageId)) {
                UIUtils.toast('도장 작업일보에 접근 권한이 없습니다.' + ' (페이지: ' + pageId + ', 역할: ' + (function () { try { var u = AuthModule.getCurrentUser() || {}; return [].concat(u.roles || [], u.role || []).join('/') || '-'; } catch (e) { return '-'; } })() + ')', 'warning');
                return;
            }
        } catch (e) { /* 권한 확인 실패 시 이동 시도 */ }
        if (typeof UIUtils.closeAllModals === 'function') UIUtils.closeAllModals(); else UIUtils.closeModal();
        Router.navigate(pageId);
        setTimeout(function () {
            if (typeof PaintingWorkModule !== 'undefined' && typeof PaintingWorkModule.openWorkViewPage === 'function') {
                PaintingWorkModule.openWorkViewPage(w.id);
            }
        }, 300);
    }

    function goPaintingWork(workId, idx) {
        const d = Storage.getById(STORE, workId);
        if (!d) return;
        const pair = _workLotPairs(d)[Number(idx)];
        if (!pair) return;
        const list = _paintingWorksFor(d, pair);
        if (!list.length) {
            UIUtils.toast('해당 도장 작업일보 기록을 찾을 수 없습니다. (' + (pair.paintDate || '-') + ' / ' + pair.lotNo + ')', 'warning');
            return;
        }
        if (list.length === 1) { _openPaintingWork(list[0]); return; }
        // 같은 날 같은 LOT의 도장 작업이 여러 건이면 선택
        const rows = list.map(w => '<tr>' +
            '<td style="white-space:nowrap;">' + _esc(w.line || '-') + '</td>' +
            '<td style="white-space:nowrap;">' + _esc(w.startTime || '-') + ' ~ ' + _esc(w.endTime || '-') + '</td>' +
            '<td>' + _esc(w.partName || '-') + '</td>' +
            '<td style="text-align:right;">' + UIUtils.formatNumber(Number(w.productionQty) || Number(w.inputQty) || 0) + '</td>' +
            '<td><button class="btn btn-sm btn-primary" onclick="LaserWorkModule.openPaintingWorkById(\'' + _esc(String(w.id)).replace(/'/g, '') + '\')">보기</button></td></tr>').join('');
        UIUtils.showModal('도장 작업일보 선택',
            '<div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:8px;">' + _esc(pair.paintDate) + ' · LOT ' + _esc(pair.lotNo) + ' 도장 작업이 ' + list.length + '건 있습니다.</div>' +
            '<table class="data-table"><thead><tr><th>라인</th><th>작업시간</th><th>품명</th><th>수량</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>',
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>', 'md');
    }

    // 레이져 작업일지(laser-work) 페이지로 이동해 해당 작업 상세를 연다 (검사 이력 → 작업일지)
    function goLaserWork(workId) {
        const id = String(workId || '');
        if (!id) return;
        try {
            if (typeof AuthModule !== 'undefined' && typeof AuthModule.canAccessPage === 'function' && !AuthModule.canAccessPage('laser-work')) {
                UIUtils.toast('레이져 작업일지에 접근 권한이 없습니다.' + ' (페이지: ' + 'laser-work' + ', 역할: ' + (function () { try { var u = AuthModule.getCurrentUser() || {}; return [].concat(u.roles || [], u.role || []).join('/') || '-'; } catch (e) { return '-'; } })() + ')', 'warning');
                return;
            }
        } catch (e) { /* 권한 확인 실패 시 이동 시도 */ }
        if (!Storage.getById(STORE, id)) {
            UIUtils.toast('레이져 작업일지 기록을 찾을 수 없습니다. (삭제되었거나 변경됨)', 'warning');
            return;
        }
        if (typeof UIUtils.closeAllModals === 'function') UIUtils.closeAllModals(); else UIUtils.closeModal();
        Router.navigate('laser-work');
        setTimeout(function () { view(id); }, 300);
    }

    function hasPaintingWork(workId, idx) {
        const d = Storage.getById(STORE, workId);
        if (!d) return false;
        const pair = _workLotPairs(d)[Number(idx)];
        return !!(pair && _paintingWorksFor(d, pair).length);
    }

    function openPaintingWorkById(id) {
        const w = Storage.getById(DB.STORES.PAINTING_WORK, id);
        if (w) _openPaintingWork(w);
    }

    function goInjectionInspection(workId, idx) {
        const d = Storage.getById(STORE, workId);
        if (!d) return;
        const pair = _workLotPairs(d)[Number(idx)];
        if (!pair) return;
        const ref = (typeof LaserInspectionModule !== 'undefined' && LaserInspectionModule.getIncomingRef)
            ? LaserInspectionModule.getIncomingRef(d.carModel || '', pair.lotNo, pair.paintDate, [d.standbySourcePartName, d.partName].filter(Boolean))
            : null;
        if (!ref || !ref.id) {
            UIUtils.toast('해당 사출 LOT(' + pair.lotNo + ')의 사출 수입검사 기록을 찾을 수 없습니다.', 'warning');
            return;
        }
        LaserInspectionModule.goIncomingInspection(ref.id);
    }

    function view(id) {
        const d = Storage.getById(STORE, id);
        if (!d) { UIUtils.toast('작업일지를 찾을 수 없습니다.', 'error'); return; }
        const lbl = t => '<div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:2px;">' + t + '</div>';
        const box = (t, v, extra) => '<div style="background:var(--bg-secondary);border-radius:8px;padding:8px 10px;' + (extra || '') + '">' + lbl(t) + '<div style="font-weight:600;">' + v + '</div></div>';
        const num = v => UIUtils.formatNumber(Number(v) || 0);
        const pairs = _workLotPairs(d);
        const linkStyle = 'color:var(--accent-blue);text-decoration:underline;cursor:pointer;font-weight:700;';
        const lotRows = pairs.length ? pairs.map((pr, i) => {
            const ref = (typeof LaserInspectionModule !== 'undefined' && LaserInspectionModule.getIncomingRef)
                ? LaserInspectionModule.getIncomingRef(d.carModel || '', pr.lotNo, pr.paintDate, [d.standbySourcePartName, d.partName].filter(Boolean))
                : null;
            const paintCell = pr.paintDate
                ? '<a href="javascript:void(0)" style="' + linkStyle + '" title="도장 작업일보로 이동" onclick="LaserWorkModule.goPaintingWork(\'' + _esc(id) + '\',' + i + ')">' + _esc(pr.paintDate) + '</a>'
                : '<span style="color:var(--text-muted);">-</span>';
            const lotCell = '<a href="javascript:void(0)" style="font-family:monospace;' + linkStyle + '" title="사출 수입검사 일지로 이동" onclick="LaserWorkModule.goInjectionInspection(\'' + _esc(id) + '\',' + i + ')">' + _esc(pr.lotNo) + '</a>';
            const inspCell = ref ? _esc(String(ref.date).slice(0, 16)) : '<span style="color:var(--text-muted);">-</span>';
            return '<tr><td>' + paintCell + '</td><td>' + lotCell + '</td><td style="text-align:right;">' + (pr.qty ? num(pr.qty) : '-') + '</td><td style="white-space:nowrap;">' + inspCell + '</td></tr>';
        }).join('') : '<tr><td colspan="4" style="text-align:center;color:var(--text-muted);">LOT 정보 없음</td></tr>';

        const qcRow = (label, on, q, pos, photo, url, loss) => {
            if (!on) return '<tr><td>' + label + '</td><td colspan="5" style="color:var(--text-muted);">미실시</td></tr>';
            const chk = v => v ? '<span style="color:var(--accent-green);font-weight:700;">OK</span>' : '<span style="color:var(--text-muted);">-</span>';
            const photoCell = url
                ? '<a href="javascript:void(0)" style="' + linkStyle + '" onclick="LaserWorkModule.viewQcPhotoUrl(\'' + String(url).replace(/'/g, "\\'") + '\', \'' + label + ' 사진\')">사진 보기</a>'
                : chk(photo);
            return '<tr><td>' + label + '</td><td style="text-align:center;">' + chk(q) + '</td><td style="text-align:center;">' + chk(pos) + '</td><td style="text-align:center;">' + photoCell + '</td><td style="text-align:right;">' + num(loss) + '</td></tr>';
        };
        const workers = [d.worker1, d.worker2, d.worker3].filter(Boolean).join(', ') || '-';
        const statusText = d.status === 'in_progress' ? '진행중' : (d.status === 'completed' ? '완료' : (d.status || '-'));

        const body = '' +
            '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:8px;">' +
                box('차종', _esc(d.carModel || '-')) + box('품명', _esc(d.partName || '-')) + box('컬러', _esc(d.color || '-')) +
            '</div>' +
            '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:8px;">' +
                box('작업일', _esc(d.date || '-')) + box('설비', _esc(d.machine || '-')) +
                box('작업시간', _esc(d.startTime || '-') + ' ~ ' + _esc(d.endTime || '-') + (d.standardEndTime ? '<div style="font-size:0.7rem;color:var(--text-muted);font-weight:400;">표준 종료 ' + _esc(d.standardEndTime) + '</div>' : '')) +
                box('상태', _esc(statusText)) +
            '</div>' +
            '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px;">' +
                box('작업수량', num(d.quantity), 'background:rgba(59,130,246,0.08);') +
                box('완료수량', num(d.completedQty), 'background:rgba(52,211,153,0.08);') +
                box('이전 잔량 사용', num(d.prevResidualQty)) +
                box('잔량', num(d.laserResidualQty), 'background:rgba(245,158,11,0.10);') +
            '</div>' +
            '<div style="font-weight:700;font-size:0.84rem;margin:4px 0 6px;">도장 · 사출 LOT <span style="font-weight:400;color:var(--text-muted);font-size:0.74rem;">도장일을 누르면 도장 작업일보, 사출 LOT을 누르면 사출 수입검사 일지로 이동합니다.</span></div>' +
            '<table class="data-table" style="margin-bottom:10px;"><thead><tr><th>도장일</th><th>사출 LOT</th><th style="text-align:right;">수량</th><th>수입검사일</th></tr></thead><tbody>' + lotRows + '</tbody></table>' +
            '<div style="font-weight:700;font-size:0.84rem;margin:4px 0 6px;">품질 확인 (초/중/종품)</div>' +
            '<table class="data-table" style="margin-bottom:10px;"><thead><tr><th>구분</th><th style="text-align:center;">품질</th><th style="text-align:center;">위치</th><th style="text-align:center;">사진</th><th style="text-align:right;">로스</th></tr></thead><tbody>' +
                qcRow('초품', d.qcFirst, d.qcFirstQuality, d.qcFirstPosition, d.qcFirstPhoto, d.qcFirstPhotoUrl, d.qcFirstLoss) +
                qcRow('중품', d.qcMiddle, d.qcMiddleQuality, d.qcMiddlePosition, d.qcMiddlePhoto, d.qcMiddlePhotoUrl, d.qcMiddleLoss) +
                qcRow('종품', d.qcLast, d.qcLastQuality, d.qcLastPosition, d.qcLastPhoto, d.qcLastPhotoUrl, d.qcLastLoss) +
            '</tbody></table>' +
            '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">' +
                box('작업자', _esc(workers)) + box('프로그램', _esc(d.programName || '-')) + box('포장 단위', d.packUnit ? num(d.packUnit) : '-') +
            '</div>' +
            (d.note ? '<div style="margin-top:8px;font-size:0.8rem;background:var(--bg-secondary);border-radius:8px;padding:8px 10px;"><span style="color:var(--text-muted);">비고</span> ' + _esc(d.note) + '</div>' : '');

        const canEdit = _canAdjustLaserWork();
        UIUtils.showModal('레이져 작업 상세 — ' + _esc(d.carModel || '') + ' ' + _esc(d.partName || ''), body,
            (canEdit ? '<button class="btn btn-outline" onclick="LaserWorkModule.edit(\'' + _esc(id) + '\')">수정</button>' : '') +
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>', 'lg');
    }

    function edit(id) {
        const d = Storage.getById(STORE, id);
        if (!d) return;
        // 진행중(이어서 입력)은 "입력" 권한, 완료된 기록 수정은 "수정/보정" 권한으로 구분한다.
        const needsAdjust = d.status !== 'in_progress';
        if (needsAdjust ? !_canAdjustLaserWork() : !_canWriteLaserWork()) {
            UIUtils.toast(needsAdjust ? '수정 권한이 있는 사용자만 작업일지를 수정할 수 있습니다.' : '레이저 작업 입력 권한이 없습니다.', 'warning');
            return;
        }
        // 초/중/종품 사진 복원 — 미복원 시 재업로드 없이 저장하면 기존 사진 URL이 지워짐
        _qcPhotos = {
            First:  d.qcFirstPhotoUrl  ? { name: '', url: d.qcFirstPhotoUrl }  : null,
            Middle: d.qcMiddlePhotoUrl ? { name: '', url: d.qcMiddlePhotoUrl } : null,
            Last:   d.qcLastPhotoUrl   ? { name: '', url: d.qcLastPhotoUrl }   : null
        };
        // 모듈 변수 복원
        _selectedCarModel = d.carModel || '';
        _selectedPartName = d.partName || '';
        _selectedColor    = d.color    || '';
        // _selectedLots 초기화: 기존 데이터에서 복원
        if (d.paintLots && d.paintLots.length > 0) {
            _selectedLots = d.paintLots.map(l => ({ paintDate: l.paintDate || '', lotNo: l.lotNo || '', qty: Number(l.qty) || 0, manual: !!l.manual }));
        } else if (d.paintDate || d.paintLot) {
            _selectedLots = [{ paintDate: d.paintDate || '', lotNo: d.paintLot || '', qty: Number(d.quantity) || 0, manual: false }];
        } else {
            _selectedLots = [];
        }
        // ✓ 레거시/불일치 데이터 보정: LOT별 수량 합계가 작업수량과 다르면(0 포함) 자동 맞춤.
        //   ("이어서 입력" 화면엔 LOT qty를 고칠 UI가 없어, 값이 0이면 영원히 저장/완료가 막히는 문제 방지)
        if (_selectedLots.length > 0) {
            const totalQty = Number(d.quantity) || 0;
            const lotQtySum = _selectedLots.reduce((sum, l) => sum + (Number(l.qty) || 0), 0);
            if (totalQty > 0 && lotQtySum !== totalQty) {
                if (lotQtySum <= 0) {
                    // 전 LOT 수량이 0 → 전체 작업수량을 균등 배분(마지막 LOT에 나머지 보정)
                    const share = Math.floor(totalQty / _selectedLots.length);
                    _selectedLots.forEach((l, i) => {
                        l.qty = i === _selectedLots.length - 1 ? (totalQty - share * (_selectedLots.length - 1)) : share;
                    });
                } else {
                    // 일부만 어긋나도 전체 LOT를 비례 조정해 합계가 반드시 작업수량과 같게 한다.
                    let allocated = 0;
                    _selectedLots.forEach((l, i) => {
                        l.qty = i === _selectedLots.length - 1
                            ? Math.max(0, totalQty - allocated)
                            : Math.max(0, Math.floor(((Number(l.qty) || 0) / lotQtySum) * totalQty));
                        allocated += l.qty;
                    });
                }
            }
        }
        // 이 작업일지가 이미 소진한 LOT — 수기 입력행으로 바꿔도 대기품 검증을 통과시키기 위해 기억한다.
        _editOwnLots = (d.paintLots && d.paintLots.length > 0)
            ? d.paintLots.map(l => ({ paintDate: l.paintDate || '', lotNo: l.lotNo || '' }))
            : ((d.paintDate || d.paintLot) ? [{ paintDate: d.paintDate || '', lotNo: d.paintLot || d.lotNo || '' }] : []);
        const isInProgress = d.status === 'in_progress';
        UIUtils.showModal(isInProgress ? '레이져 작업 이어서 입력' : '레이져 작업 수정', buildFormHTML(d), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-outline" onclick="LaserWorkModule.saveEdit('${id}')">저장</button>
            ${isInProgress ? `<button class="btn btn-primary" onclick="LaserWorkModule.completeWork('${id}')">작업완료</button>` : ''}
        `, 'lg');
        setTimeout(renderLotRows, 0);
        setTimeout(updateLaserGuideChecks, 0);
        setTimeout(() => _refreshLaserCycleSpec(false), 0);
        setTimeout(calcCompletedQty, 0);
        setTimeout(checkQcProgress, 0);
        setTimeout(updateOvertimeReasonVisibility, 0);
    }

    // 저장: 중품/종품이 아직 없어도 진행 중인 내용을 그대로 저장한다 (완료 처리는 아님).
    // status는 건드리지 않아 기존 상태(작업중/완료)를 그대로 유지한다 — 완료 전환은 '작업완료' 버튼에서만.
    async function saveEdit(id) {
        const existing = Storage.getById(STORE, id);
        const needsAdjust = existing && existing.status !== 'in_progress';
        if (needsAdjust ? !_canAdjustLaserWork() : !_canWriteLaserWork()) {
            UIUtils.toast(needsAdjust ? '수정 권한이 있는 사용자만 작업일지를 수정할 수 있습니다.' : '레이저 작업 입력 권한이 없습니다.', 'warning');
            return;
        }
        const data = collectData();
        if (!validateWorkRequired(data, { strict: false })) return;
        if (!_checkLotQtyMatch(data)) return;
        if (!(await _confirmUnverifiedStandbyLots())) return;
        await Storage.update(STORE, id, data);
        UIUtils.closeModal();
        UIUtils.toast('저장되었습니다.', 'success');
        search();
    }

    // 작업완료: 진행중 → 완료 전환이므로 "입력" 권한으로 게이트한다(이미 완료된 건 수정은 edit/saveEdit 쪽).
    // 수량 기준 요구되는 초/중/종품이 모두 입력됐는지 엄격히 확인한 뒤 완료 처리한다.
    async function completeWork(id) {
        if (!_canWriteLaserWork()) {
            UIUtils.toast('레이저 작업 입력 권한이 없습니다.', 'warning');
            return;
        }
        const data = collectData();
        if (!validateWorkRequired(data, { strict: true })) return;
        if (!_checkLotQtyMatch(data)) return;
        data.status = 'completed';
        // 종료시간은 표준값이 자동 입력되므로, 완료 버튼을 누른 시각을 따로 남긴다(일일 보고서 작업효율).
        data.completedAt = (Storage.getById(STORE, id) || {}).completedAt || new Date().toISOString();
        await Storage.update(STORE, id, data);
        UIUtils.closeModal();
        UIUtils.toast('작업이 완료 처리되었습니다.', 'success');
        search();
    }

    function remove(id) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 레이져 작업 이력을 삭제할 수 있습니다.', 'warning');
            return;
        }
        UIUtils.confirm('해당 기록을 삭제하시겠습니까?', async () => {
            await Storage.remove(STORE, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            search();
        });
    }

    function exportData() {
        const data = Storage.getAll(STORE);
        const headers = ['레이져작업일', '장비', '시작', '종료', '차종', '품명', '도장작업일', '각인시간', '수량', '사출LOT', '프로그램', '초품', '중품', '종품', '작업자1', '작업자2', '작업자3'];
        const rows = data.map(d => [
            d.date, d.machine, d.startTime, d.endTime, d.carModel, d.partName, d.paintDate || '',
            d.engravingTime, d.quantity, d.paintLot, d.programName,
            d.qcFirst ? 'O' : 'X', d.qcMiddle ? 'O' : 'X', d.qcLast ? 'O' : 'X', d.worker1, d.worker2, d.worker3
        ]);
        Storage.exportToCSV(headers, rows, '레이져_작업일지');
    }

    // 일일 생산 보고서용 — 작업 이력과 같은 기준으로 재공품 수기 입고·출고·보정 기록을 뺀다
    function isProductionRecord(d) {
        return !_isInventoryCorrectionRecord(d);
    }

    // 일일 생산 보고서용 — 작업일지와 같은 제품 매칭의 CVT·각인 CT·지그 시간
    function getCycleSpec(carModel, partName, color) {
        return _getLaserCycleSpec(carModel, partName, color);
    }

    return {
        getCycleSpec,
        isProductionRecord,
        render,
        openAddModal,
        search,
        onCarModelChange,
        onPartChange,
        onSbCarChange,
        onSbPartChange,
        selectStandbyItem,
        previewStandbyQty,
        onSplitQtyChange,
        toggleManualSection,
        refreshLaserCycleSpec,
        onEngravingTimeInput,
        fillMissingEngravingTime,
        updateLaserGuideChecks,
        updateStandardEndTime,
        markEndTimeManual,
        updateOvertimeReasonVisibility,
        notifyOvertimeManager,
        toggleNotifyUsers,
        calcCompletedQty,
        onQcToggle,
        checkQcProgress,
        uploadQcPhoto,
        viewQcPhoto,
        viewQcPhotoUrl,
        addExternalWorker,
        confirmAddExternalWorker,
        cancelAddExternalWorker,
        addLotRow,
        removeLotRow,
        convertLotRowToManual,
        updateLot,
        saveNew,
        view,
        goPaintingWork,
        goLaserWork,
        hasPaintingWork,
        openPaintingWorkById,
        goInjectionInspection,
        edit,
        saveEdit,
        completeWork,
        remove,
        exportData,
        isWorkQcFullyEntered,
        getWorkQcGapInfo,
        isInventoryCorrectionRecord: _isInventoryCorrectionRecord,
        _qcRequiredStages
    };
})();


/**
 * 레이져 검사일지 모듈
 */
var LaserInspectionModule = (function() {
    const STORE = DB.STORES.LASER_INSPECTIONS;
    const STANDARD_UPLOAD_ROLES = ['admin', 'prod_manager', 'quality_manager', 'paint_line_op'];
    const NONCONFORM_STANDARD_IMAGE_KEY = 'laser_nonconform_standard_image_v1';
    const LASER_INSPECTION_DRAFT_KEY = 'laser_inspection_drafts';
    let _currentView = 'inspection';
    let _nonconformStandardImage = null;
    let _inspectionDraftCache = null; // { [workLogId]: draftData }
    let _inspectionCommitInFlight = false; // 저장 버튼 연타·확인창 연타로 인한 중복 등록 방지

    function _splitDateParts(dateValue, timeValue = '') {
        const rawDate = String(dateValue || '').trim();
        const rawTime = String(timeValue || '').trim();
        if (!rawDate && !rawTime) return null;
        const dateMatch = rawDate.match(/(\d{4})-(\d{2})-(\d{2})/);
        const timeMatch = (rawDate.match(/[ T](\d{2}:\d{2})/) || rawTime.match(/(\d{2}:\d{2})/));
        if (!dateMatch) return { year: '', monthDay: rawDate || '-', time: timeMatch ? timeMatch[1] : '' };
        return { year: dateMatch[1], monthDay: `${dateMatch[2]}-${dateMatch[3]}`, time: timeMatch ? timeMatch[1] : '' };
    }

    function _dateStack(dateValue, timeValue = '') {
        const parts = _splitDateParts(dateValue, timeValue);
        if (!parts) return '<span style="color:var(--text-muted);">-</span>';
        return `
            <div style="display:inline-flex;flex-direction:column;align-items:flex-start;line-height:1.05;min-width:56px;">
                ${parts.year ? `<span style="font-size:0.68rem;color:var(--text-muted);font-weight:600;">${parts.year}</span>` : ''}
                <strong style="font-size:0.92rem;color:var(--text-primary);letter-spacing:0;">${parts.monthDay}</strong>
                ${parts.time ? `<span style="font-size:0.68rem;color:var(--text-secondary);margin-top:2px;">${parts.time}</span>` : ''}
            </div>`;
    }

    // 사출 LOT → 수입검사일 (검사 이력 표시용)
    // 사출 LOT(YYMMDD)은 여러 품목이 같은 번호를 공유하므로 LOT 번호만으로 찾으면 다른 품목 날짜가 걸린다.
    //  1) 도장 작업일지 trace(trace.injLots[].inspDate) — 도장 작업 시점에 해당 품목 검사로 확정해 저장된 값 (우선)
    //  2) 사출 수입검사 기록 중 같은 차종·LOT 이고 품목(품명+컬러)이 하나로 특정되는 것
    //  3) 그래도 없으면 비움('-') — 다른 품목 날짜로 대체하지 않는다
    let _incomingIdxCache = { ver: null, idx: null };
    function _incomingIndex() {
        const ver = (typeof Storage.getMutationVersion === 'function') ? Storage.getMutationVersion() : null;
        if (ver !== null && _incomingIdxCache.idx && _incomingIdxCache.ver === ver) return _incomingIdxCache.idx;
        const paint = {};   // 도장일|차종|LOT → [{ part, inspDate }]
        (Storage.getAll(DB.STORES.PAINTING_WORK) || []).forEach(w => {
            if (!w || !w.date) return;
            const trace = w.trace || {};
            const injLots = trace.injLots ? Object.values(trace.injLots) : (trace.inj ? [trace.inj] : []);
            injLots.forEach(x => {
                const lot = String((x && x.lot) || '').trim();
                const d = String((x && x.inspDate) || '').trim();
                if (!lot || !d) return;
                const k = [String(w.date).slice(0, 10), w.carModel || '', lot].join('|');
                (paint[k] = paint[k] || []).push({ part: w.partName || '', inspDate: d, inspId: String((x && x.inspId) || '') });
            });
        });
        const insp = {};    // 차종|LOT → [{ item, date }]
        (Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || []).forEach(rec => {
            if (!rec || !rec.date) return;
            const lots = (rec.lots && rec.lots.length > 0) ? rec.lots : (rec.lotNo ? [{ lotNo: rec.lotNo }] : []);
            const item = String(rec.partName || '') + '|' + String(rec.color || '');
            lots.forEach(l => {
                const lot = String((l && l.lotNo) || '').trim();
                if (!lot) return;
                const k = (rec.carModel || '') + '|' + lot;
                (insp[k] = insp[k] || []).push({ item, date: String(rec.date), id: rec.id || '' });
            });
        });
        const idx = { paint, insp };
        _incomingIdxCache = { ver, idx };
        return idx;
    }

    // 사출 수입검사 참조 { date, id } — id 는 사출 수입검사 일지 기록 ID (상세로 바로 이동용)
    function _incomingRefFor(carModel, lotNo, paintDate, partNames) {
        const lot = String(lotNo || '').trim();
        if (!lot) return null;
        const idx = _incomingIndex();
        const pd = String(paintDate || '').slice(0, 10);
        const rows = idx.insp[(carModel || '') + '|' + lot] || [];
        const exists = id => !!(id && Storage.getById(DB.STORES.INJECTION_INSPECTIONS, id));
        const withId = (date, id) => {
            if (!date) return null;
            if (exists(id)) return { date, id };
            const hit = rows.find(r => r.date === date) || rows.find(r => String(r.date).slice(0, 10) === String(date).slice(0, 10));
            return { date, id: hit ? hit.id : '' };
        };
        const earliestOf = (list, dk, ik) => list.slice().sort((x, y) => String(x[dk]).localeCompare(String(y[dk])))[0] || null;

        // 1) 도장 작업일지 trace
        if (pd) {
            const cands = idx.paint[[pd, carModel || '', lot].join('|')] || [];
            if (cands.length) {
                const names = (partNames || []).filter(Boolean);
                const mine = cands.filter(c => names.indexOf(c.part) >= 0);
                const pool = mine.length ? mine : cands;
                const dates = [...new Set(pool.map(c => c.inspDate))];
                if (dates.length === 1 || mine.length) {
                    const pick = earliestOf(pool, 'inspDate');
                    if (pick) return withId(pick.inspDate, pick.inspId);
                }
            }
        }
        // 2) 사출 수입검사 — 같은 차종·LOT, 품목이 하나로 특정될 때만
        const usable = pd ? rows.filter(r => String(r.date).slice(0, 10) <= pd) : rows;
        const items = [...new Set(usable.map(r => r.item))];
        if (items.length === 1) {
            const pick = earliestOf(usable, 'date');
            if (pick) return { date: pick.date, id: pick.id };
        }
        return null;
    }

    function _incomingDateFor(carModel, lotNo, paintDate, partNames) {
        const ref = _incomingRefFor(carModel, lotNo, paintDate, partNames);
        return ref ? ref.date : '';
    }

    // 날짜 스택(_dateStack) 안의 본문 글자색을 링크 색상으로 바꾼다
    function _linkTone(html) {
        return String(html).replace(/color:var\(--text-primary\)/g, 'color:var(--accent-blue)')
            .replace(/color:var\(--text-secondary\)/g, 'color:var(--accent-blue)');
    }

    // 레이져 작업일 — 연결된 작업일지가 있으면 클릭해 레이져 작업일지(작업 상세)로 이동
    function _laserDateLinkHtml(lotInfo) {
        if (!lotInfo || !lotInfo.laserDate) return '<span style="color:var(--text-muted);">-</span>';
        const stack = _dateStack(lotInfo.laserDate, lotInfo.laserTime);
        const wid = String(lotInfo.workId || '').replace(/[^A-Za-z0-9_-]/g, '');
        if (!wid) return stack;
        return '<a href="javascript:void(0)" title="레이져 작업일지로 이동" ' +
            'onclick="event.stopPropagation();LaserWorkModule.goLaserWork(\'' + wid + '\')" ' +
            'style="text-decoration:underline;color:var(--accent-blue);cursor:pointer;display:inline-block;">' + _linkTone(stack) + '</a>';
    }

    // 도장 LOT(도장일) 목록 — 연결된 작업일지가 있으면 클릭해 도장 작업 실적(도장 작업일보)으로 이동
    function _paintLinkListHtml(lotInfo) {
        const links = (lotInfo && lotInfo.paintLinks) || [];
        if (!links.length) return '<span style="color:var(--text-muted);">-</span>';
        const wid = String((lotInfo && lotInfo.workId) || '').replace(/[^A-Za-z0-9_-]/g, '');
        return '<div style="display:flex;flex-direction:column;gap:5px;">' + links.map(l => {
            const reachable = wid && l.idx >= 0 && typeof LaserWorkModule !== 'undefined'
                && typeof LaserWorkModule.hasPaintingWork === 'function' && LaserWorkModule.hasPaintingWork(wid, l.idx);
            if (!reachable) return _dateStack(l.date, '');
            return '<a href="javascript:void(0)" title="도장 작업 실적으로 이동" ' +
                'onclick="event.stopPropagation();LaserWorkModule.goPaintingWork(\'' + wid + '\',' + Number(l.idx) + ')" ' +
                'style="text-decoration:underline;color:var(--accent-blue);cursor:pointer;display:inline-block;">' +
                _linkTone(_dateStack(l.date, '')) + '</a>';
        }).join('') + '</div>';
    }

    // 수입검사일 목록 — 검사 기록이 있으면 클릭해 사출 수입검사 일지 상세로 이동
    // 수입검사 기록이 없는 사출 LOT은 사내 제작(내작) 사출품으로 표시한다.
    const _IN_HOUSE_INJ_LABEL = '<span style="color:var(--text-secondary);font-size:0.8em;font-weight:600;white-space:nowrap;">내작 사출품</span>';

    function _incomingLinkListHtml(refs, hasMissing) {
        const rows = Array.isArray(refs) ? refs : [];
        if (!rows.length) return _IN_HOUSE_INJ_LABEL;
        return '<div style="display:flex;flex-direction:column;gap:5px;">' + (hasMissing ? _IN_HOUSE_INJ_LABEL : '') + rows.map(r => {
            if (!r.id) return _dateStack(r.date, '');
            return '<a href="javascript:void(0)" title="사출 수입검사 일지로 이동" ' +
                'onclick="event.stopPropagation();LaserInspectionModule.goIncomingInspection(\'' + String(r.id).replace(/[^A-Za-z0-9_-]/g, '') + '\')" ' +
                'style="text-decoration:underline;color:var(--accent-blue);cursor:pointer;display:inline-block;">' +
                _linkTone(_dateStack(r.date, '')) + '</a>';
        }).join('') + '</div>';
    }

    // 사출 수입검사 일지(injection-incoming)로 이동해 해당 검사 기록 상세를 연다
    function goIncomingInspection(inspId) {
        const id = String(inspId || '');
        if (!id) return;
        try {
            if (typeof AuthModule !== 'undefined' && typeof AuthModule.canAccessPage === 'function'
                && !AuthModule.canAccessPage('injection-incoming')) {
                UIUtils.toast('사출 수입검사 일지에 접근 권한이 없습니다.' + ' (페이지: ' + 'injection-incoming' + ', 역할: ' + (function () { try { var u = AuthModule.getCurrentUser() || {}; return [].concat(u.roles || [], u.role || []).join('/') || '-'; } catch (e) { return '-'; } })() + ')', 'warning');
                return;
            }
        } catch (e) { /* 권한 확인 실패 시 이동 시도 */ }
        if (!Storage.getById(DB.STORES.INJECTION_INSPECTIONS, id)) {
            UIUtils.toast('사출 수입검사 기록을 찾을 수 없습니다. (삭제되었거나 변경됨)', 'warning');
            return;
        }
        if (typeof UIUtils.closeAllModals === 'function') UIUtils.closeAllModals(); else UIUtils.closeModal();
        Router.navigate('injection-incoming');
        setTimeout(function () {
            if (typeof InjectionIncomingModule !== 'undefined' && typeof InjectionIncomingModule.view === 'function') {
                InjectionIncomingModule.view(id);
            }
        }, 250);
    }

    function _lotInfo(row) {
        const work = row && row.workLogId ? Storage.getById(DB.STORES.LASER_WORK_LOG, row.workLogId) : row;
        const source = work || row || {};
        const paintLots = Array.isArray(source.paintLots) ? source.paintLots : [];
        const paintDates = paintLots.length > 0
            ? [...new Set(paintLots.map(lot => lot && lot.paintDate).filter(Boolean))]
            : [source.paintDate || row?.paintDate].filter(Boolean);
        const injectionLots = paintLots.length > 0
            ? [...new Set(paintLots.map(lot => lot && lot.lotNo).filter(Boolean))]
            : [source.paintLot || source.lotNo || row?.paintLot].filter(Boolean);
        const carModel = source.carModel || row?.carModel || '';
        const partNames = [source.standbySourcePartName, source.partName || row?.partName].filter(Boolean);
        const lotPairs = paintLots.length > 0
            ? paintLots.map(l => ({ lotNo: l && l.lotNo, paintDate: l && l.paintDate }))
            : [{ lotNo: source.paintLot || source.lotNo || row?.paintLot, paintDate: source.paintDate || row?.paintDate }];
        const refMap = {};
        lotPairs.filter(x => x.lotNo).forEach(x => {
            const ref = _incomingRefFor(carModel, x.lotNo, x.paintDate, partNames);
            if (ref && ref.date) refMap[ref.date + '|' + ref.id] = ref;
        });
        // 도장일 → 도장 작업 실적 이동용 (LaserWorkModule.goPaintingWork 의 LOT 순번과 같은 기준: LOT 번호가 있는 항목만 센다)
        const lotsWithNo = paintLots.filter(l => l && l.lotNo);
        const paintLinks = [];
        paintDates.forEach(date => {
            let idx = lotsWithNo.findIndex(l => l.paintDate === date);
            if (idx < 0 && lotsWithNo.length === 0) idx = 0;
            paintLinks.push({ date, idx });
        });
        const incomingRefs = Object.keys(refMap).sort().map(k => refMap[k]);
        const incomingDates = [...new Set(incomingRefs.map(r => r.date))];
        // 사출 LOT은 있는데 수입검사 기록이 없는 LOT 수 (내작 사출품 표시용)
        const missingIncoming = lotPairs.filter(x => x.lotNo && !_incomingRefFor(carModel, x.lotNo, x.paintDate, partNames)).length;
        return {
            machine: (work && work.machine) || (row && row.machine) || '',
            missingIncoming,
            work,
            laserDate: source.date || row?.date || '',
            laserTime: source.startTime || row?.inspectionStartTime || '',
            paintDates,
            injectionLots,
            incomingDates,
            incomingRefs,
            paintLinks,
            workId: work && work.id ? work.id : ''
        };
    }

    function _dateListHtml(dates) {
        const rows = Array.isArray(dates) && dates.length ? dates : [];
        if (!rows.length) return '<span style="color:var(--text-muted);">-</span>';
        return `<div style="display:flex;flex-direction:column;gap:5px;">${rows.map(date => _dateStack(date, '')).join('')}</div>`;
    }

    function _lotListHtml(lots) {
        const rows = Array.isArray(lots) && lots.length ? lots : [];
        if (!rows.length) return '<span style="color:var(--text-muted);">-</span>';
        return `<div style="display:flex;flex-direction:column;gap:4px;">${rows.map(lot => `<span style="font-family:monospace;font-size:0.78rem;white-space:nowrap;">${lot}</span>`).join('')}</div>`;
    }

    function _currentUser() {
        try {
            return (typeof AuthModule !== 'undefined' && typeof AuthModule.getCurrentUser === 'function')
                ? AuthModule.getCurrentUser()
                : null;
        } catch (e) {
            return null;
        }
    }

    function _canUploadNonconformStandard() {
        const user = _currentUser();
        const roles = Array.isArray(user?.roles) ? user.roles : [user?.role];
        return roles.some(role => STANDARD_UPLOAD_ROLES.includes(String(role || '')));
    }

    function _isAdminUser() {
        const user = _currentUser();
        return !!(user && (user.role === 'admin' || (Array.isArray(user.roles) && user.roles.includes('admin'))));
    }

    // 이미 저장된 검사 기록 수정 — "입력"(신규 검사 등록)과 별개인 "수정/보정" 권한으로 게이트한다.
    function _canEditInspection() {
        try {
            if (_isAdminUser()) return true;
            return typeof AuthModule !== 'undefined' &&
                typeof AuthModule.canAdjustPage === 'function' &&
                AuthModule.canAdjustPage('laser-inspection');
        } catch (e) { /* 무시 */ }
        return false;
    }

    async function _loadNonconformStandardImage() {
        try {
            return await Storage.getConfigValue(NONCONFORM_STANDARD_IMAGE_KEY) || null;
        } catch (e) {
            console.warn('[LaserInspectionModule] standard image load failed:', e);
            return null;
        }
    }

    // 검사 완료된 작업일지 ID Set 반환
    function getInspectedWorkIds() {
        const inspections = Storage.getAll(STORE) || [];
        return new Set(inspections.map(i => i.workLogId).filter(Boolean));
    }

    // QC 미완료를 검사대기 목록에 노출하기 시작하는 작업일 (이 날짜 미만 = 과거 미입력은 숨김)
    const QC_GAP_VISIBLE_FROM = '2026-07-24';

    // 미검사 작업일지 목록 반환
    function getUninspectedWorks() {
        const works = Storage.getAll(DB.STORES.LASER_WORK_LOG) || [];
        const inspectedIds = getInspectedWorkIds();
        const qcReady = (typeof LaserWorkModule !== 'undefined' && typeof LaserWorkModule.isWorkQcFullyEntered === 'function')
            ? LaserWorkModule.isWorkQcFullyEntered
            : (w) => w && w.status !== 'in_progress';
        return works
            // 재고 실사·수기 입출고는 생산 작업이 아니므로 검사 대기에 올리지 않는다.
            .filter(w => {
                if (typeof LaserWorkModule !== 'undefined' && typeof LaserWorkModule.isInventoryCorrectionRecord === 'function') {
                    if (LaserWorkModule.isInventoryCorrectionRecord(w)) return false;
                } else if (w && (w.isManual || w.isResidualManualIn || w.isResidualManualOut || w.isManualOut || w.isResidualStocktake)) {
                    return false;
                }
                if (!w.id || w.status === 'in_progress') return false;
                if (inspectedIds.has(w.id) && w.inspectionStatus !== 'partial') return false;
                if (qcReady(w)) return true;
                return String(w.date || '') >= QC_GAP_VISIBLE_FROM;
            })
            .map(w => Object.assign({}, w, { _qcReady: qcReady(w) }))
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    }

    function _num(value) {
        return Number(String(value == null ? '' : value).replace(/,/g, '')) || 0;
    }

    function _splitFullBoxQty(qty, packUnit) {
        const total = Math.max(0, _num(qty));
        const unit = _num(packUnit);
        if (unit <= 0) return { packUnit: 0, fullBoxQty: total, residualQty: 0, boxCount: 0 };
        const boxCount = Math.floor(total / unit);
        const fullBoxQty = boxCount * unit;
        return { packUnit: unit, fullBoxQty, residualQty: total - fullBoxQty, boxCount };
    }

    function _parsePackNum(raw) {
        if (raw === undefined || raw === null || raw === '' || raw === 0) return 0;
        const cleaned = String(raw).replace(/,/g, '');
        const direct = Number(cleaned);
        if (!isNaN(direct) && direct > 0) return direct;
        const m = cleaned.match(/^(\d+(?:\.\d+)?)/);
        return m ? Number(m[1]) : 0;
    }

    function _findProductPackUnit(carModel, partName, color) {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const packKeys = ['packUnit', 'packingUnit', 'packageUnit', 'packQty', 'packingQty'];
        const getRaw = prod => {
            for (const key of packKeys) {
                const v = prod && prod[key];
                if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
            }
            return '';
        };
        const hasPack = p => _parsePackNum(getRaw(p)) > 0;
        const exact = products.find(p =>
            (p.carModel || '') === (carModel || '') &&
            (p.partName || '') === (partName || '') &&
            (p.color || '') === (color || '') &&
            hasPack(p)
        );
        if (exact) return _parsePackNum(getRaw(exact));
        const byPart = products.find(p =>
            (p.carModel || '') === (carModel || '') &&
            (p.partName || '') === (partName || '') &&
            hasPack(p)
        );
        return byPart ? _parsePackNum(getRaw(byPart)) : 0;
    }

    function render(container) {
        if (_currentView === 'standard') {
            renderNonconformStandardPage(container);
            return;
        }
        container.innerHTML = `
            <div class="fade-in-up">
                ${LaserProcessUI.renderSection('laser-inspection', '', '',
                    '<button class="btn btn-outline btn-sm" onclick="LaserInspectionModule.showInspectionPage()"><span class="material-symbols-outlined">checklist</span> 검사일지</button>' +
                    '<button class="btn btn-outline btn-sm" onclick="LaserInspectionModule.showNonconformStandardPage()"><span class="material-symbols-outlined">description</span> 부적합 기준서</button>')}

                <!-- 검사 대기 섹션 -->
                <div class="card" style="margin-bottom:20px; border-left:3px solid var(--accent-orange, #f59e0b);">
                    <div class="card-header" style="display:flex; align-items:center; justify-content:space-between;">
                        <h4 style="display:flex; align-items:center; gap:8px;">
                            <span class="material-symbols-outlined" style="color:var(--accent-orange, #f59e0b);">pending_actions</span>
                            검사 대기 목록
                            <span id="liStandbyBadge" style="font-size:0.78rem; background:var(--accent-orange,#f59e0b); color:#fff; padding:2px 8px; border-radius:12px; font-weight:600;"></span>
                        </h4>
                        <button class="btn btn-sm btn-outline" onclick="LaserInspectionModule.renderStandby()">
                            <span class="material-symbols-outlined" style="font-size:1rem;">refresh</span>
                        </button>
                    </div>
                    <div class="card-body" id="liStandbyBody" style="padding:0;"></div>
                </div>

                <div class="filter-bar">
                    <div class="form-group">
                        <label class="form-label">시작일</label>
                        <input type="date" class="form-input" id="liFilterStart" value="${UIUtils.monthAgo()}">
                    </div>
                    <div class="form-group">
                        <label class="form-label">종료일</label>
                        <input type="date" class="form-input" id="liFilterEnd" value="${UIUtils.today()}">
                    </div>
                    <div class="form-group">
                        <label class="form-label">차종</label>
                        <select class="form-select" id="liFilterCar" onchange="LaserInspectionModule.onFilterCarModelChange()" style="min-width:120px;">
                            <option value="">전체</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">품명</label>
                        <select class="form-select" id="liFilterPart" onchange="LaserInspectionModule.search()" style="min-width:160px;">
                            <option value="">전체</option>
                        </select>
                    </div>
                    <div class="form-group" style="align-self:flex-end;">
                        <button class="btn btn-outline" onclick="LaserInspectionModule.search()">
                            <span class="material-symbols-outlined">search</span> 조회
                        </button>
                        <button class="btn btn-secondary" onclick="LaserInspectionModule.resetInspFilter()" style="margin-left:6px;">
                            <span class="material-symbols-outlined">refresh</span> 초기화
                        </button>
                    </div>
                </div>

                <div class="stat-cards" id="liStats"></div>

                <div class="card">
                    <div class="card-header">
                        <h4><span class="material-symbols-outlined">assignment</span> 검사 이력</h4>
                    </div>
                    <div class="card-body" style="padding:0;">
                        <style>
                            .li-hist-wrap{width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;}
                            .li-hist-table{width:max-content;min-width:0;table-layout:auto;border-collapse:collapse;font-size:clamp(0.72rem,0.65rem + 0.35vw,0.88rem);}
                            .li-hist-table th,.li-hist-table td{padding:clamp(6px,0.55vw,10px) clamp(6px,0.7vw,12px);vertical-align:middle;word-break:keep-all;}
                            .li-hist-table th{white-space:nowrap;line-height:1.25;}
                            .li-hist-table .col-date{min-width:5.5em;width:6%;}
                            .li-hist-table .col-mach{min-width:4.5em;width:5%;white-space:nowrap;text-align:center;}
                            .li-hist-table .col-car{min-width:4.5em;width:5%;white-space:nowrap;}
                            .li-hist-table .col-part{min-width:10em;width:14%;}
                            .li-hist-table .col-lot{min-width:5.5em;width:7%;}
                            .li-hist-table .col-inj{min-width:7em;width:9%;}
                            .li-hist-table .col-num{min-width:4.2em;width:5%;text-align:right;white-space:nowrap;}
                            .li-hist-table .col-rate{min-width:3.8em;width:4.5%;text-align:center;white-space:nowrap;}
                            .li-hist-table .col-def{min-width:4em;width:4.5%;text-align:center;white-space:nowrap;}
                            .li-hist-table .col-pack{min-width:5em;width:5%;text-align:right;white-space:nowrap;color:var(--accent-blue);}
                            .li-hist-table .col-prev{min-width:5em;width:5%;text-align:right;white-space:nowrap;color:var(--accent-orange);}
                            .li-hist-table .col-box{min-width:3.8em;width:4%;text-align:right;white-space:nowrap;}
                            .li-hist-table .col-var{min-width:4.5em;width:5%;text-align:right;white-space:nowrap;}
                            .li-hist-table .col-resid{min-width:4.2em;width:4.5%;text-align:right;white-space:nowrap;color:var(--accent-orange);}
                            .li-hist-table .col-note{min-width:5em;width:7%;}
                            .li-hist-table .col-act{min-width:7.5em;width:8%;white-space:nowrap;}
                            @media (max-width:1400px){
                                .li-hist-table{font-size:clamp(0.7rem,0.62rem + 0.3vw,0.82rem);}
                            }
                            @media (max-width:1100px){
                                .li-hist-table .col-part{min-width:8em;}
                            }
                        </style>
                        <div class="data-table-wrapper li-hist-wrap">
                            <table class="data-table li-hist-table">
                                <thead>
                                    <tr>
                                        <th class="col-date">검사일</th>
                                        <th class="col-date">레이져 작업일</th>
                                        <th class="col-mach">레이져 호기</th>
                                        <th class="col-car">차종</th>
                                        <th class="col-part">품명</th>
                                        <th class="col-lot">도장LOT</th>
                                        <th class="col-inj">사출LOT</th>
                                        <th class="col-date">수입검사일</th>
                                        <th class="col-num">검사수량</th>
                                        <th class="col-num">양품</th>
                                        <th class="col-num">불량<br><small style="font-weight:400;">(계)</small></th>
                                        <th class="col-rate">불량률</th>
                                        <th class="col-def">사출불량</th>
                                        <th class="col-def">도장불량</th>
                                        <th class="col-def">레이져불량</th>
                                        <th class="col-prev">잔량 사용</th>
                                        <th class="col-pack">포장수량</th>
                                        <th class="col-box">박스 수</th>
                                        <th class="col-var">오차 수량</th>
                                        <th class="col-resid">잔량</th>
                                        <th class="col-note">비고</th>
                                        <th class="col-act">작업</th>
                                    </tr>
                                </thead>
                                <tbody id="liTableBody"></tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        `;
        renderStandby();
        search();
        _refreshInspectionDrafts(); // 임시저장 배지 표시를 위해 캐시 선로딩
    }

    // ── 검사 대기 섹션 렌더링 ─────────────────────────────────────────
    function renderStandby() {
        const body  = document.getElementById('liStandbyBody');
        const badge = document.getElementById('liStandbyBadge');
        if (!body) return;

        const works = getUninspectedWorks();
        if (badge) badge.textContent = works.length > 0 ? `${works.length}건` : '';

        if (works.length === 0) {
            body.innerHTML = `
                <p style="text-align:center; padding:20px; color:var(--text-muted); font-size:0.88rem;">
                    <span class="material-symbols-outlined" style="vertical-align:middle; font-size:1.1rem;">check_circle</span>
                    검사 대기 중인 작업이 없습니다.
                </p>`;
            return;
        }

        const isAdmin = _isAdminUser();

        body.innerHTML = `
            <div class="data-table-wrapper">
                <table class="data-table" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;">
                    <thead>
                        <tr>
                            <th style="white-space:nowrap;padding:8px 10px;">레이져 작업일</th>
                            <th style="white-space:nowrap;padding:8px 10px;">장비</th>
                            <th style="white-space:nowrap;padding:8px 10px;">차종</th>
                            <th style="white-space:nowrap;padding:8px 10px;">품명</th>
                            <th style="white-space:nowrap;padding:8px 10px;">컬러</th>
                            <th style="text-align:right;white-space:nowrap;padding:8px 10px;">작업수량</th>
                            <th style="white-space:nowrap;padding:8px 10px;">도장LOT</th>
                            <th style="white-space:nowrap;padding:8px 10px;">사출LOT</th>
                            <th style="white-space:nowrap;padding:8px 10px;"></th>
                        </tr>
                    </thead>
                    <tbody>
                        ${works.map(w => {
                            const info = _lotInfo(w);
                            const _draft = _inspectionDraftCache && _inspectionDraftCache[w.id];
                            const isPartial = w.inspectionStatus === 'partial';
                            const inspectedQty = w.inspectedQty || 0;
                            const remainingQty = w.remainingQty != null ? w.remainingQty : (w.quantity || 0);
                            const progressPercent = (w.quantity && inspectedQty) ? Math.round(inspectedQty / w.quantity * 100) : 0;
                            const partialBadge = isPartial
                                ? `<span class="badge" style="background:var(--accent-blue);color:#fff;margin-left:4px;font-size:0.68rem;" title="부분검사됨">부분 ${progressPercent}%</span>`
                                : '';
                            const draftBadge = _draft
                                ? `<span class="badge" style="background:var(--accent-orange,#f59e0b);color:#fff;margin-left:4px;font-size:0.68rem;" title="임시 저장됨 (${_formatDraftTime(_draft.savedAt)})">임시저장</span>`
                                : '';
                            const qcGap = (qcMissing => {
                                if (!qcMissing) return null;
                                if (typeof LaserWorkModule !== 'undefined' && typeof LaserWorkModule.getWorkQcGapInfo === 'function') {
                                    return LaserWorkModule.getWorkQcGapInfo(w);
                                }
                                return { ready: false, badgeText: 'QC 입력 필요', detailText: '초/중/종품 QC 입력이 부족합니다.', missingStages: [] };
                            })(w._qcReady === false);
                            const qcMissing = !!qcGap && qcGap.ready === false;
                            const qcBadgeLabel = (qcGap && qcGap.badgeText) || 'QC 입력 필요';
                            const qcDetail = (qcGap && qcGap.detailText) || '';
                            const qcItemsLine = (qcGap && qcGap.missingStages && qcGap.missingStages.length)
                                ? qcGap.missingStages.map(function (m) {
                                    return m.label + ': ' + m.items.join('·');
                                }).join(' / ')
                                : '';
                            const qcMissingBadge = qcMissing
                                ? `<span class="badge" style="background:var(--accent-red,#dc2626);color:#fff;margin-left:4px;font-size:0.68rem;white-space:nowrap;" title="${(qcDetail || '').replace(/"/g, '&quot;')}">${qcBadgeLabel}</span>`
                                : '';
                            const qcMissingHint = qcMissing && qcItemsLine
                                ? `<div style="margin-top:3px;font-size:0.72rem;font-weight:500;color:var(--accent-red,#dc2626);line-height:1.35;white-space:normal;" title="${(qcDetail || '').replace(/"/g, '&quot;')}">${qcItemsLine}${qcGap.ruleLabel ? ` <span style="color:var(--text-muted);font-weight:400;">· ${qcGap.ruleLabel}</span>` : ''}</div>`
                                : '';
                            const qtyDisplay = isPartial
                                ? `${UIUtils.formatNumber(remainingQty)} <span style="font-size:0.72rem;color:var(--text-muted);">/ ${UIUtils.formatNumber(w.quantity || 0)}</span>`
                                : UIUtils.formatNumber(w.quantity || 0);
                            const btnText = isPartial ? '계속 검사' : (_draft ? '이어서 검사' : '검사 등록');
                            const btnColor = isPartial ? 'var(--accent-blue)' : (_draft ? 'var(--accent-orange,#f59e0b)' : 'inherit');
                            const btnStyle = isPartial || _draft ? ` style="color:${btnColor};border-color:${btnColor};"` : '';
                            const btnClass = isPartial || _draft ? 'btn-outline' : 'btn-primary';
                            const actionBtnHtml = qcMissing
                                ? `<button class="btn btn-sm btn-outline" style="color:var(--accent-red,#dc2626);border-color:var(--accent-red,#dc2626);" onclick="LaserWorkModule.edit('${w.id}')" title="${(qcDetail || '').replace(/"/g, '&quot;')}">
                                        <span class="material-symbols-outlined" style="font-size:0.9rem;">edit_note</span> 초중종 입력하기
                                    </button>`
                                : `<button class="btn btn-sm ${btnClass}" onclick="LaserInspectionModule.openInspFromWork('${w.id}')"${btnStyle}>
                                        <span class="material-symbols-outlined" style="font-size:0.9rem;">add_task</span> ${btnText}
                                    </button>`;
                            return `
                            <tr${qcMissing ? ' style="background:rgba(220,38,38,0.05);"' : (isPartial ? ' style="background:rgba(37,99,235,0.06);"' : (_draft ? ' style="background:rgba(245,158,11,0.06);"' : ''))}>
                                <td>${_dateStack(w.date, w.startTime)}</td>
                                <td style="white-space:nowrap;"><span class="badge badge-info">${w.machine || '-'}</span></td>
                                <td style="white-space:nowrap;font-size:0.82rem;">${w.carModel || '-'}</td>
                                <td style="font-weight:600;">${w.partName || '-'}${partialBadge}${draftBadge}${qcMissingBadge}${qcMissingHint}</td>
                                <td style="white-space:nowrap;">${w.color || '-'}</td>
                                <td style="text-align:right; font-weight:700; color:var(--accent-blue);">${qtyDisplay}</td>
                                <td>${_dateListHtml(info.paintDates)}</td>
                                <td>${_lotListHtml(info.injectionLots)}</td>
                                <td style="white-space:nowrap;">
                                    ${actionBtnHtml}${isAdmin ? `
                                    <button class="btn btn-sm btn-danger" onclick="LaserInspectionModule._deleteStandbyWork('${w.id}')" style="margin-left:4px;">
                                        <span class="material-symbols-outlined" style="font-size:0.9rem;">delete</span> 삭제
                                    </button>` : ''}
                                </td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>`;
    }

    function _populateFilterCarModel(allData) {
        const el = document.getElementById('liFilterCar');
        if (!el) return;
        const prev = el.value;
        const models = (UIUtils.sortCarModels
            ? UIUtils.sortCarModels(allData.map(d => d.carModel))
            : [...new Set(allData.map(d => d.carModel).filter(Boolean))].sort());
        el.innerHTML = '<option value="">전체</option>' +
            models.map(m => `<option value="${m}" ${m === prev ? 'selected' : ''}>${m}</option>`).join('');
    }

    function _populateFilterPart(allData, carModel) {
        const el = document.getElementById('liFilterPart');
        if (!el) return;
        const prev = el.value;
        const parts = [...new Set(
            allData.filter(d => !carModel || d.carModel === carModel)
                .map(d => d.partName).filter(Boolean)
        )].sort();
        el.innerHTML = '<option value="">전체</option>' +
            parts.map(p => `<option value="${p}" ${p === prev ? 'selected' : ''}>${p}</option>`).join('');
    }

    function onFilterCarModelChange() {
        const start = document.getElementById('liFilterStart').value;
        const end   = document.getElementById('liFilterEnd').value;
        const carModel = (document.getElementById('liFilterCar') || {}).value || '';
        _populateFilterPart(Storage.getByDateRange(STORE, start, end), carModel);
        search();
    }

    function resetInspFilter() {
        const startEl = document.getElementById('liFilterStart');
        const endEl   = document.getElementById('liFilterEnd');
        const carEl   = document.getElementById('liFilterCar');
        const partEl  = document.getElementById('liFilterPart');
        if (startEl) startEl.value = UIUtils.monthAgo();
        if (endEl)   endEl.value = UIUtils.today();
        if (carEl)   carEl.value = '';
        if (partEl)  partEl.innerHTML = '<option value="">전체</option>';
        search();
    }

    function search() {
        const start = document.getElementById('liFilterStart').value;
        const end   = document.getElementById('liFilterEnd').value;
        const carModel = (document.getElementById('liFilterCar') || {}).value || '';
        const partName = (document.getElementById('liFilterPart') || {}).value || '';

        const inRange = Storage.getByDateRange(STORE, start, end);
        _populateFilterCarModel(inRange);
        _populateFilterPart(inRange, carModel);
        const carEl = document.getElementById('liFilterCar');
        if (carEl && carModel) carEl.value = carModel;
        const partEl = document.getElementById('liFilterPart');
        if (partEl && partName) partEl.value = partName;

        let data = inRange;
        if (carModel) data = data.filter(d => d.carModel === carModel);
        if (partName) data = data.filter(d => d.partName === partName);
        data = data.slice();
        // 검사일 + 검사 시작시간 최신순. 같으면 등록순(createdAt) 최신이 위로.
        data.sort((a, b) =>
            String(b.date || '').localeCompare(String(a.date || '')) ||
            String(b.inspectionStartTime || b.startTime || '').localeCompare(String(a.inspectionStartTime || a.startTime || '')) ||
            String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        renderStats(data);
        renderTable(data);
    }

    async function renderNonconformStandardPage(container) {
        _nonconformStandardImage = await _loadNonconformStandardImage();
        const canUpload = _canUploadNonconformStandard();
        container.innerHTML = `
            <div class="fade-in-up">
                ${LaserProcessUI.renderSection('laser-inspection-standard')}
                <div class="page-header" style="margin:-6px 0 14px;">
                    <div class="page-actions" style="display:flex;justify-content:flex-end;gap:8px;width:100%;">
                        <button class="btn btn-outline btn-sm" onclick="LaserInspectionModule.printNonconformStandardPage()">
                            <span class="material-symbols-outlined" style="font-size:15px;">print</span> 인쇄
                        </button>
                        <button class="btn btn-outline btn-sm" onclick="LaserInspectionModule.focusNonconformStandardPasteZone()" ${canUpload ? '' : 'disabled'} style="${canUpload ? '' : 'opacity:.5;cursor:not-allowed;'}">
                            <span class="material-symbols-outlined" style="font-size:15px;">upload_file</span> 기준서 업로드
                        </button>
                    </div>
                </div>
                <div class="card" style="display:inline-block;width:auto;max-width:100%;background:linear-gradient(180deg,#ffffff 0%,#f8fafc 100%);padding:18px 18px 24px;border-radius:18px;box-shadow:0 18px 42px rgba(15,23,42,0.14),0 6px 14px rgba(15,23,42,0.10);">
                    <div id="laserNonconformStandardPasteZone" tabindex="0" onpaste="LaserInspectionModule.handleNonconformStandardPaste(event)" style="position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;" aria-hidden="true"></div>
                    ${_nonconformStandardImage
                        ? `<div style="display:inline-flex;justify-content:flex-start;align-items:flex-start;width:fit-content;max-width:100%;border:1px solid #111;box-shadow:0 10px 28px rgba(15,23,42,0.18),0 3px 8px rgba(15,23,42,0.12);"><img src="${_nonconformStandardImage}" alt="부적합 처리 기준서" style="display:block;max-width:100%;height:auto;"></div>`
                        : `<div style="min-width:980px;min-height:1385px;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:1rem;">등록된 기준서 이미지가 없습니다.</div>`}
                </div>
            </div>
        `;
    }

    function showNonconformStandardPage() {
        _currentView = 'standard';
        Router.navigate('laser-inspection');
    }

    function showInspectionPage() {
        _currentView = 'inspection';
        Router.navigate('laser-inspection');
    }

    function focusNonconformStandardPasteZone() {
        if (!_canUploadNonconformStandard()) {
            UIUtils.toast('기준서 업로드는 관리자 또는 관리 권한자만 가능합니다.', 'warning');
            return;
        }
        const zone = document.getElementById('laserNonconformStandardPasteZone');
        if (!zone) return;
        zone.focus();
        UIUtils.toast('기준서 업로드 영역이 선택되었습니다. Ctrl+V로 붙여넣어 주세요.', 'info');
    }

    async function handleNonconformStandardPaste(event) {
        event.preventDefault();
        if (!_canUploadNonconformStandard()) {
            UIUtils.toast('기준서 업로드 권한이 없습니다.', 'warning');
            return;
        }
        const items = Array.from(event.clipboardData?.items || []);
        const imageItem = items.find(item => item.type && item.type.startsWith('image/'));
        if (!imageItem) {
            UIUtils.toast('클립보드 이미지가 없습니다. 기준서 화면을 복사한 뒤 다시 붙여넣어 주세요.', 'warning');
            return;
        }
        const file = imageItem.getAsFile();
        if (!file) {
            UIUtils.toast('이미지 읽기 중 오류가 발생했습니다.', 'error');
            return;
        }
        const reader = new FileReader();
        reader.onload = async () => {
            try {
                _nonconformStandardImage = String(reader.result || '');
                await Storage.setConfigValue(NONCONFORM_STANDARD_IMAGE_KEY, _nonconformStandardImage);
                showNonconformStandardPage();
                UIUtils.toast('기준서 이미지가 저장되었습니다.', 'success');
            } catch (e) {
                console.warn('[LaserInspectionModule] standard save failed:', e);
                UIUtils.toast('기준서 저장 중 오류가 발생했습니다.', 'error');
            }
        };
        reader.onerror = () => UIUtils.toast('클립보드 이미지를 읽을 수 없습니다.', 'error');
        reader.readAsDataURL(file);
    }

    function printNonconformStandardPage() {
        const img = document.querySelector('img[alt="부적합 처리 기준서"]');
        const imageSrc = img ? String(img.getAttribute('src') || '') : String(_nonconformStandardImage || '');
        if (!imageSrc) {
            UIUtils.toast('인쇄할 기준서가 없습니다. 먼저 기준서를 업로드해 주세요.', 'warning');
            return;
        }
        const win = window.open('', 'laser_nonconform_standard_print', 'width=1200,height=900');
        if (!win) return;
        win.document.open();
        win.document.write(`
            <!doctype html><html lang="ko"><head><meta charset="utf-8"><title>부적합 처리 기준서</title>
            <style>
                @page { size: A4 landscape; margin:4mm 6mm 6mm 6mm; }
                html, body { margin:0; padding:0; background:#fff; }
                body { display:flex; align-items:flex-start; justify-content:center; overflow:hidden; }
                .print-sheet { width:285mm; height:198mm; display:flex; align-items:flex-start; justify-content:center; overflow:hidden; margin:0 auto; padding-top:1mm; }
                img { display:block; width:auto; height:auto; max-width:285mm; max-height:197mm; object-fit:contain; break-inside:avoid; page-break-inside:avoid; }
                * { box-sizing:border-box; break-inside:avoid; page-break-inside:avoid; }
            </style></head><body><div class="print-sheet"><img src="${imageSrc}" alt="부적합 처리 기준서"></div></body></html>
        `);
        win.document.close();
        win.focus();
        win.print();
    }

    function renderStats(data) {
        const total = data.reduce((s, d) => s + (Number(d.inspQty) || 0), 0);
        const bad   = data.reduce((s, d) => s + (Number(d.failQty) || 0), 0);
        const rate  = total > 0 ? (bad / total * 100).toFixed(1) : '0.0';
        const injBad   = data.reduce((s, d) => s + (Number((d.defectDetails || {}).사출불량) || 0), 0);
        const paintBad = data.reduce((s, d) => s + (Number((d.defectDetails || {}).도장불량) || 0), 0);
        const laserBad = data.reduce((s, d) => s + (Number((d.defectDetails || {}).레이져불량) || 0), 0);

        document.getElementById('liStats').innerHTML = `
            <div class="stat-card blue">
                <div class="stat-card-value">${UIUtils.formatNumber(total)}</div>
                <div class="stat-card-label">총 검사수량</div>
            </div>
            <div class="stat-card green">
                <div class="stat-card-value">${UIUtils.formatNumber(total - bad)}</div>
                <div class="stat-card-label">총 양품</div>
            </div>
            <div class="stat-card red">
                <div class="stat-card-value">${UIUtils.formatNumber(bad)}</div>
                <div class="stat-card-label">총 불량</div>
            </div>
            <div class="stat-card purple">
                <div class="stat-card-value">${rate}%</div>
                <div class="stat-card-label">평균 불량률</div>
            </div>
            <div class="stat-card">
                <div class="stat-card-value" style="font-size:0.9rem;">${UIUtils.formatNumber(injBad)} / ${UIUtils.formatNumber(paintBad)} / ${UIUtils.formatNumber(laserBad)}</div>
                <div class="stat-card-label">사출 / 도장 / 레이져 불량</div>
            </div>
        `;
    }

    function renderTable(data) {
        const tbody = document.getElementById('liTableBody');
        if (data.length === 0) {
            tbody.innerHTML = `<tr><td colspan="22" style="text-align:center;padding:30px;color:var(--text-muted);">검사 기록이 없습니다.</td></tr>`;
            return;
        }
        const canEdit = _canEditInspection();
        const allDefectTypes = Storage.getAll(DB.STORES.DEFECT_TYPES) || [];
        const defectTypeMap  = {};
        allDefectTypes.forEach(dt => { if (dt && dt.name) defectTypeMap[dt.name] = dt.type || 'injection'; });

        tbody.innerHTML = data.map(d => {
            const lotInfo = _lotInfo(d);
            const dd = d.defectDetails || {};
            let injBad = 0, paintBad = 0, laserBad = 0;
            Object.entries(dd).forEach(([name, cnt]) => {
                const t = defectTypeMap[name] || 'injection';
                if (t === 'painting') paintBad += Number(cnt) || 0;
                else if (t === 'laser') laserBad += Number(cnt) || 0;
                else injBad += Number(cnt) || 0;
            });
            const pack = _packMetrics(d);
            const varHtml = pack.overQty > 0
                ? `<span style="color:var(--accent-red);font-weight:800;">+${UIUtils.formatNumber(pack.overQty)}</span>`
                : '-';
            const boxHtml = pack.boxes > 0
                ? UIUtils.formatNumber(pack.boxes)
                : '-';
            return `
                <tr style="cursor:pointer;" onclick="LaserInspectionModule._showDetail('${d.id}', event)">
                    <td class="col-date">${_dateStack(d.date, d.inspectionStartTime)}</td>
                    <td class="col-date">${_laserDateLinkHtml(lotInfo)}</td>
                    <td class="col-mach">${lotInfo.machine ? `<span class="badge badge-info">${String(lotInfo.machine).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</span>` : '-'}</td>
                    <td class="col-car">${d.carModel || '-'}</td>
                    <td class="col-part" style="font-weight:600;line-height:1.35;">${d.partName || '-'}</td>
                    <td class="col-lot">${_paintLinkListHtml(lotInfo)}</td>
                    <td class="col-inj">${_lotListHtml(lotInfo.injectionLots)}</td>
                    <td class="col-date">${_incomingLinkListHtml(lotInfo.incomingRefs, lotInfo.missingIncoming > 0)}</td>
                    <td class="col-num">${UIUtils.formatNumber(d.inspQty)}</td>
                    <td class="col-num" style="color:var(--accent-green);font-weight:600;">${UIUtils.formatNumber(d.goodQty)}</td>
                    <td class="col-num" style="color:var(--accent-red);font-weight:700;">${UIUtils.formatNumber(d.failQty)}</td>
                    <td class="col-rate" style="font-weight:700;">${(Number(d.failRate) || 0).toFixed(1)}%</td>
                    <td class="col-def">${injBad > 0 ? `<span style="color:var(--accent-red);">${UIUtils.formatNumber(injBad)}</span>` : '-'}</td>
                    <td class="col-def">${paintBad > 0 ? `<span style="color:var(--accent-red);">${UIUtils.formatNumber(paintBad)}</span>` : '-'}</td>
                    <td class="col-def">${laserBad > 0 ? `<span style="color:var(--accent-red);">${UIUtils.formatNumber(laserBad)}</span>` : '-'}</td>
                    <td class="col-prev" style="font-weight:700;">${(Number(d.prevResidualQty) > 0) ? UIUtils.formatNumber(d.prevResidualQty) : '-'}</td>
                    <td class="col-pack" style="font-weight:700;">${(pack.packQty > 0) ? UIUtils.formatNumber(pack.packQty) : '-'}</td>
                    <td class="col-box" style="font-weight:700;">${boxHtml}</td>
                    <td class="col-var">${varHtml}</td>
                    <td class="col-resid" style="font-weight:600;">${(Number(d.residualQty) > 0) ? UIUtils.formatNumber(d.residualQty) : '-'}</td>
                    <td class="col-note">${d.note || '-'}</td>
                    <td class="col-act" onclick="event.stopPropagation()">
                        <button class="btn btn-sm btn-outline" onclick="LaserInspectionModule.view('${d.id}')">보기</button>
                        ${canEdit ? `<button class="btn btn-sm btn-danger" onclick="LaserInspectionModule.remove('${d.id}')">삭제</button>` : ''}
                    </td>
                </tr>`;
        }).join('');
    }

    // ── 검사 이력 상세 조회 팝업 ─────────────────────────────────────
    function _showDetail(id, event) {
        const d = Storage.getById(STORE, id);
        if (!d) return;

        const lotInfo = _lotInfo(d);
        const pack = _packMetrics(d);

        // 불량 유형 분류
        const allDefectTypes = Storage.getAll(DB.STORES.DEFECT_TYPES) || [];
        const defectTypeMap  = {};
        allDefectTypes.forEach(dt => { if (dt && dt.name) defectTypeMap[dt.name] = dt.type || 'injection'; });

        const dd = d.defectDetails || {};
        const injDefects   = [];
        const paintDefects = [];
        const laserDefects = [];
        Object.entries(dd).forEach(([name, cnt]) => {
            if (!cnt || Number(cnt) === 0) return;
            const t = defectTypeMap[name] || 'injection';
            const item = { name, cnt: Number(cnt) };
            if (t === 'painting') paintDefects.push(item);
            else if (t === 'laser') laserDefects.push(item);
            else injDefects.push(item);
        });

        const failRate = (Number(d.failRate) || 0).toFixed(1);

        const defectGroupHtml = (label, color, items) => {
            if (!items.length) return '';
            return `
            <div style="margin-bottom:8px;">
                <div style="font-size:0.72rem;font-weight:600;color:${color};margin-bottom:4px;">${label}</div>
                <div style="display:flex;flex-wrap:wrap;gap:5px;">
                    ${items.map(it => `
                        <span style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;padding:3px 9px;font-size:0.8rem;">
                            <span style="color:var(--text-muted);">${it.name}</span>
                            <strong style="margin-left:4px;color:var(--accent-red);">${UIUtils.formatNumber(it.cnt)}</strong>
                        </span>`).join('')}
                </div>
            </div>`;
        };

        const hasDefect = injDefects.length || paintDefects.length || laserDefects.length;

        const popupId = 'liDetailPopup';
        const existing = document.getElementById(popupId);
        if (existing) existing.remove();

        const popup = document.createElement('div');
        popup.id = popupId;
        popup.style.cssText = `
            position:fixed; z-index:9999;
            background:var(--bg-primary); border:1px solid var(--border);
            border-radius:12px; box-shadow:0 8px 32px rgba(0,0,0,0.22);
            padding:18px 20px; min-width:300px; max-width:400px;
            font-size:0.88rem;
        `;

        const vw = window.innerWidth, vh = window.innerHeight;
        popup.style.left = (event.clientX + 14) + 'px';
        popup.style.top  = (event.clientY - 10) + 'px';

        popup.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
                <div style="display:flex;align-items:center;gap:6px;">
                    <span class="material-symbols-outlined" style="font-size:1.1rem;color:var(--accent-blue);">crisis_alert</span>
                    <span style="font-weight:700;font-size:0.95rem;">레이져 검사 상세</span>
                </div>
                <button onclick="document.getElementById('${popupId}').remove()"
                    style="background:none;border:none;cursor:pointer;color:var(--text-muted);font-size:1.2rem;line-height:1;padding:2px 4px;">✕</button>
            </div>

            <!-- 제품 정보 -->
            <div style="background:var(--bg-secondary);border-radius:8px;padding:10px 12px;margin-bottom:10px;">
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:5px 10px;font-size:0.82rem;">
                    <div>
                        <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:1px;">차종</div>
                        <div style="font-weight:600;">${d.carModel || '-'}</div>
                    </div>
                    <div>
                        <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:1px;">품명</div>
                        <div style="font-weight:600;">${d.partName || '-'}</div>
                    </div>
                    <div>
                        <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:1px;">컬러</div>
                        <div style="font-weight:600;">${d.color || '-'}</div>
                    </div>
                </div>
            </div>

            <!-- 공정/LOT 정보 -->
            <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px;">
                <div style="background:var(--bg-secondary);border-radius:8px;padding:8px 10px;">
                    <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:2px;">레이져 작업일</div>
                    <div>${_laserDateLinkHtml(lotInfo)}</div>
                </div>
                <div style="background:var(--bg-secondary);border-radius:8px;padding:8px 10px;">
                    <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:2px;">도장 LOT</div>
                    <div>${_paintLinkListHtml(lotInfo)}</div>
                </div>
                <div style="background:var(--bg-secondary);border-radius:8px;padding:8px 10px;">
                    <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:2px;">사출 LOT</div>
                    <div>${_lotListHtml(lotInfo.injectionLots)}</div>
                </div>
                <div style="background:var(--bg-secondary);border-radius:8px;padding:8px 10px;">
                    <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:2px;">수입검사일</div>
                    <div>${_incomingLinkListHtml(lotInfo.incomingRefs, lotInfo.missingIncoming > 0)}</div>
                </div>
            </div>

            <!-- 검사 수량 카드 -->
            <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:10px;text-align:center;">
                <div style="background:var(--bg-secondary);border-radius:8px;padding:7px 4px;">
                    <div style="font-size:0.64rem;color:var(--text-muted);">검사일</div>
                    <div style="font-weight:600;font-size:0.75rem;margin-top:2px;">${d.date || '-'}</div>
                </div>
                <div style="background:rgba(59,130,246,0.08);border-radius:8px;padding:7px 4px;">
                    <div style="font-size:0.64rem;color:var(--text-muted);">검사수량</div>
                    <div style="font-weight:700;font-size:0.98rem;color:var(--accent-blue);margin-top:2px;">${UIUtils.formatNumber(d.inspQty || 0)}</div>
                </div>
                <div style="background:rgba(52,211,153,0.08);border-radius:8px;padding:7px 4px;">
                    <div style="font-size:0.64rem;color:var(--text-muted);">양품</div>
                    <div style="font-weight:700;font-size:0.98rem;color:var(--accent-green);margin-top:2px;">${UIUtils.formatNumber(d.goodQty || 0)}</div>
                </div>
                <div style="background:rgba(239,68,68,0.08);border-radius:8px;padding:7px 4px;">
                    <div style="font-size:0.64rem;color:var(--text-muted);">불량</div>
                    <div style="font-weight:700;font-size:0.98rem;color:var(--accent-red);margin-top:2px;">${UIUtils.formatNumber(d.failQty || 0)}</div>
                </div>
            </div>
            <div style="text-align:right;margin-bottom:8px;">
                <span style="font-size:0.78rem;color:var(--text-muted);">불량률 </span>
                <span style="font-weight:700;font-size:0.98rem;color:${parseFloat(failRate) > 0 ? 'var(--accent-red)' : 'var(--accent-green)'};">${failRate}%</span>
            </div>

            ${(Array.isArray(d.inspectors) && d.inspectors.filter(Boolean).length) ? `
            <div style="background:var(--bg-secondary);border-radius:8px;padding:8px 10px;margin-bottom:10px;font-size:0.82rem;">
                <span style="color:var(--text-muted);">외관 검사자</span>
                <strong style="margin-left:6px;color:var(--text-primary);">${d.inspectors.filter(Boolean).join(', ')}</strong>
            </div>` : `
            <div style="background:rgba(239,68,68,0.08);border-radius:8px;padding:8px 10px;margin-bottom:10px;font-size:0.82rem;">
                <span style="color:var(--text-muted);">외관 검사자</span>
                <strong style="margin-left:6px;color:var(--accent-red);">미입력</strong>
            </div>`}

            <!-- 포장 정보 -->
            ${(d.packQty > 0 || d.residualQty > 0 || d.packBoxCount > 0 || Number(d.prevResidualQty) > 0) ? `
            <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-bottom:10px;text-align:center;border-top:1px solid var(--border);padding-top:8px;">
                <div style="background:var(--bg-secondary);border-radius:8px;padding:7px 4px;">
                    <div style="font-size:0.64rem;color:var(--text-muted);">잔량 사용</div>
                    <div style="font-weight:600;font-size:0.9rem;margin-top:2px;">${UIUtils.formatNumber(d.prevResidualQty || 0)}</div>
                </div>
                <div style="background:rgba(59,130,246,0.08);border-radius:8px;padding:7px 4px;">
                    <div style="font-size:0.64rem;color:var(--text-muted);">포장수량</div>
                    <div style="font-weight:700;font-size:0.98rem;color:var(--accent-blue);margin-top:2px;">${UIUtils.formatNumber(d.packQty || 0)}</div>
                    ${d.packUnit ? `<div style="font-size:0.62rem;color:var(--text-muted);">박스당 ${UIUtils.formatNumber(d.packUnit)}</div>` : ''}
                </div>
                <div style="background:var(--bg-secondary);border-radius:8px;padding:7px 4px;">
                    <div style="font-size:0.64rem;color:var(--text-muted);">박스 수</div>
                    <div style="font-weight:700;font-size:0.98rem;margin-top:2px;">${UIUtils.formatNumber(pack.boxes || 0)}</div>
                </div>
                <div style="background:${pack.overQty > 0 ? 'rgba(220,38,38,0.08)' : 'var(--bg-secondary)'};border-radius:8px;padding:7px 4px;">
                    <div style="font-size:0.64rem;color:var(--text-muted);">오차 수량</div>
                    <div style="font-weight:700;font-size:0.98rem;margin-top:2px;color:${pack.overQty > 0 ? 'var(--accent-red)' : 'var(--text-muted)'};">${pack.overQty > 0 ? '+' + UIUtils.formatNumber(pack.overQty) : '-'}</div>
                </div>
                <div style="background:rgba(245,158,11,0.08);border-radius:8px;padding:7px 4px;">
                    <div style="font-size:0.64rem;color:var(--text-muted);">신규 잔량</div>
                    <div style="font-weight:700;font-size:0.98rem;color:var(--accent-orange);margin-top:2px;">${UIUtils.formatNumber(d.residualQty || 0)}</div>
                </div>
            </div>` : ''}

            <!-- 불량 상세 -->
            ${hasDefect ? `
            <div style="border-top:1px solid var(--border);padding-top:10px;">
                ${defectGroupHtml('사출 불량', '#ea580c', injDefects)}
                ${defectGroupHtml('도장 불량', '#16a34a', paintDefects)}
                ${defectGroupHtml('레이져 불량', '#ef4444', laserDefects)}
            </div>` : `<div style="color:var(--text-muted);font-size:0.8rem;text-align:center;padding:2px 0;border-top:1px solid var(--border);padding-top:8px;">불량 내역 없음</div>`}

        `;

        document.body.appendChild(popup);

        // 화면 밖 보정
        requestAnimationFrame(() => {
            const rect = popup.getBoundingClientRect();
            if (rect.right  > vw - 8) popup.style.left = (vw - rect.width - 8) + 'px';
            if (rect.bottom > vh - 8) popup.style.top  = (vh - rect.height - 8) + 'px';
        });

        // 외부 클릭 시 닫기
        setTimeout(() => {
            document.addEventListener('click', function _close(e) {
                if (!popup.contains(e.target)) {
                    popup.remove();
                    document.removeEventListener('click', _close);
                }
            });
        }, 50);
    }

    // ── 검사 등록 폼 (도장 검사와 동일 구조) ────────────────────────────
    let _liCarModel = '';
    let _liPartName = '';
    let _liColor    = '';
    let _liWorkId   = null;

    function _openModal(title, content) {
        _closeModal();
        const modalEl = document.createElement('div');
        modalEl.id = 'liCustomModal';
        modalEl.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:999;pointer-events:none;background:rgba(0,0,0,0.28);';
        const modalId = 'liCustomModalInner';
        const handleId = 'liCustomModalHandle';
        modalEl.innerHTML = `
            <style>
                @media print {
                    body { margin:0!important;padding:0!important;background:white!important; }
                    #liCustomModal { position:static!important;background:white!important; }
                    #liCustomModalInner { position:static!important;max-width:100%!important;max-height:none!important;overflow:visible!important;border-radius:0!important;box-shadow:none!important;padding:20px!important; }
                    .btn { display:none!important; }
                    .card { page-break-inside:avoid;border:1px solid #ccc!important; }
                    .form-input { border:1px solid #ccc!important; }
                }
            </style>
            <div id="${modalId}" style="position:fixed;top:4vh;left:50%;transform:translateX(-50%);background:white;border-radius:12px;max-width:85vw;width:85vw;max-height:92vh;overflow:auto;padding:16px 20px;box-shadow:0 10px 40px rgba(0,0,0,0.28);pointer-events:auto;">
                <div id="${handleId}" title="드래그하여 창 이동" style="display:flex;justify-content:space-between;align-items:center;margin:-4px -8px 12px;padding:8px 8px 10px;border-bottom:1px solid var(--border-color);cursor:move;user-select:none;touch-action:none;">
                    <h2 style="margin:0;font-size:1.1rem;display:flex;align-items:center;gap:6px;pointer-events:none;">
                        <span class="material-symbols-outlined" style="font-size:1.15rem;color:var(--text-muted);">drag_indicator</span>
                        ${title}
                    </h2>
                    <button onclick="LaserInspectionModule._closeModal()" style="background:none;border:none;font-size:24px;cursor:pointer;color:var(--text-muted);line-height:1;">✕</button>
                </div>
                <div style="display:flex;flex-direction:column;gap:10px;">${content}</div>
            </div>`;
        document.body.appendChild(modalEl);
        _makeLaserInspModalDraggable(modalEl, modalId, handleId);
        _makeLaserInspModalResizable(modalEl, modalId);
    }

    function _makeLaserInspModalDraggable(rootEl, modalId, handleId) {
        const modalBox = rootEl.querySelector('#' + modalId);
        const handle = rootEl.querySelector('#' + handleId);
        if (!modalBox || !handle || handle.dataset.dragBound === '1') return;
        handle.dataset.dragBound = '1';

        let dragState = null;

        function _clampPos(left, top) {
            const w = modalBox.offsetWidth || 0;
            const minVisibleX = 140;
            const minVisibleY = 48;
            const minLeft = Math.min(0, minVisibleX - w);
            const maxLeft = Math.max(0, window.innerWidth - minVisibleX);
            const minTop = 0;
            const maxTop = Math.max(0, window.innerHeight - minVisibleY);
            return {
                left: Math.min(Math.max(left, minLeft), maxLeft),
                top: Math.min(Math.max(top, minTop), maxTop)
            };
        }

        function _syncResizeHandle() {
            const rh = rootEl.querySelector('#' + modalId + 'Resize');
            if (rh && typeof rh._place === 'function') rh._place();
        }

        function onPointerMove(event) {
            if (!dragState) return;
            const next = _clampPos(
                dragState.startLeft + (event.clientX - dragState.startX),
                dragState.startTop + (event.clientY - dragState.startY)
            );
            modalBox.style.left = next.left + 'px';
            modalBox.style.top = next.top + 'px';
            modalBox.style.right = 'auto';
            modalBox.style.transform = 'none';
            _syncResizeHandle();
        }

        function stopDrag(event) {
            if (!dragState) return;
            dragState = null;
            document.removeEventListener('pointermove', onPointerMove);
            document.removeEventListener('pointerup', stopDrag);
            document.removeEventListener('pointercancel', stopDrag);
            document.body.style.userSelect = '';
            try {
                if (event && event.pointerId != null) handle.releasePointerCapture(event.pointerId);
            } catch (e) { /* ignore */ }
        }

        handle.addEventListener('pointerdown', function(event) {
            if (event.button != null && event.button !== 0) return;
            if (event.target.closest('button')) return;

            const rect = modalBox.getBoundingClientRect();
            modalBox.style.left = rect.left + 'px';
            modalBox.style.top = rect.top + 'px';
            modalBox.style.right = 'auto';
            modalBox.style.margin = '0';
            modalBox.style.transform = 'none';

            dragState = {
                startX: event.clientX,
                startY: event.clientY,
                startLeft: rect.left,
                startTop: rect.top
            };
            document.body.style.userSelect = 'none';
            try { handle.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }
            document.addEventListener('pointermove', onPointerMove);
            document.addEventListener('pointerup', stopDrag);
            document.addEventListener('pointercancel', stopDrag);
            event.preventDefault();
        });
    }

    function _makeLaserInspModalResizable(rootEl, modalId) {
        const modalBox = rootEl.querySelector('#' + modalId);
        if (!modalBox) return;

        const handleId = modalId + 'Resize';
        const old = rootEl.querySelector('#' + handleId);
        if (old) old.remove();

        const handle = document.createElement('div');
        handle.id = handleId;
        handle.title = '드래그하여 창 너비 조절';
        handle.style.pointerEvents = 'auto';

        function placeHandle() {
            const r = modalBox.getBoundingClientRect();
            handle.style.cssText = [
                'position:fixed',
                'top:' + r.top + 'px',
                'left:' + (r.right - 12) + 'px',
                'width:12px',
                'height:' + r.height + 'px',
                'cursor:ew-resize',
                'z-index:1001',
                'pointer-events:auto',
                'background:linear-gradient(to right,transparent,rgba(99,102,241,0.35))',
                'border-radius:0 10px 10px 0',
            ].join(';');
        }
        handle._place = placeHandle;

        placeHandle();
        rootEl.appendChild(handle);

        handle.addEventListener('pointerdown', function(event) {
            if (event.button != null && event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();

            const rect = modalBox.getBoundingClientRect();
            modalBox.style.left = rect.left + 'px';
            modalBox.style.top = rect.top + 'px';
            modalBox.style.transform = 'none';
            modalBox.style.width = rect.width + 'px';
            modalBox.style.maxWidth = 'none';

            const startX = event.clientX;
            const startW = rect.width;
            const minW = Math.min(640, window.innerWidth * 0.45);
            const maxW = window.innerWidth * 0.98;

            document.body.style.userSelect = 'none';
            document.body.style.cursor = 'ew-resize';
            try { handle.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }

            function onMove(ev) {
                const newW = Math.max(minW, Math.min(startW + (ev.clientX - startX), maxW));
                modalBox.style.width = newW + 'px';
                placeHandle();
            }
            function onUp(ev) {
                document.body.style.userSelect = '';
                document.body.style.cursor = '';
                document.removeEventListener('pointermove', onMove);
                document.removeEventListener('pointerup', onUp);
                document.removeEventListener('pointercancel', onUp);
                try {
                    if (ev && ev.pointerId != null) handle.releasePointerCapture(ev.pointerId);
                } catch (e) { /* ignore */ }
            }
            document.addEventListener('pointermove', onMove);
            document.addEventListener('pointerup', onUp);
            document.addEventListener('pointercancel', onUp);
        });
    }

    function _closeModal() {
        const el = document.getElementById('liCustomModal');
        if (el) el.remove();
    }

    function _getWorkLossTotal(work) {
        if (!work) return 0;
        return (Number(work.qcFirstLoss) || 0) + (Number(work.qcMiddleLoss) || 0) + (Number(work.qcLastLoss) || 0);
    }

    function _getInspBaseFromWork(work) {
        if (!work) return 0;
        const loss = _getWorkLossTotal(work);
        const qty = Number(work.quantity) || 0;
        if (work.completedQty != null && work.completedQty !== '' && Number.isFinite(Number(work.completedQty))) {
            return Math.max(0, Number(work.completedQty));
        }
        return Math.max(0, qty - loss);
    }

    function _getInspBaseFromForm() {
        const baseEl = document.getElementById('liInspBaseQty');
        if (baseEl) return Math.max(0, Number(baseEl.value) || 0);
        const goodQty = parseInt(document.getElementById('liGoodQty')?.value || 0, 10) || 0;
        const failQty = parseInt(document.getElementById('liDefectQty')?.value || 0, 10) || 0;
        return Math.max(0, goodQty + failQty);
    }

    function _refreshWorkQtyDisplay() {
        const workQty = Math.max(0, Number(document.getElementById('liWorkQty')?.value) || 0);
        const loss = Math.max(0, Number(document.getElementById('liLossTotalHidden')?.value) || 0);
        const base = Math.max(0, workQty - loss);
        const baseEl = document.getElementById('liInspBaseQty');
        const baseLabel = document.getElementById('liInspBaseLabel');
        const lossLabel = document.getElementById('liLossTotalLabel');
        if (baseEl) baseEl.value = base;
        if (baseLabel) baseLabel.textContent = UIUtils.formatNumber(base) + ' EA';
        if (lossLabel) lossLabel.textContent = UIUtils.formatNumber(loss);
    }

    function _sumLaserDefectTypeInputs() {
        let defectSum = 0;
        document.querySelectorAll('[id^="linj-"],[id^="lpaint-"],[id^="llaser-"]').forEach(function(el) {
            defectSum += parseInt(String(el.value || '').replace(/,/g, ''), 10) || 0;
        });
        return defectSum;
    }

    function _commitActiveNumericInput() {
        const active = document.activeElement;
        if (!active || active === document.body) return;
        if (typeof active.blur === 'function') active.blur();
    }

    function _recalcInspQuantities() {
        _refreshWorkQtyDisplay();
        const base = _getInspBaseFromForm();
        // 불량수는 항상 불량 유형 입력 합계가 권위 값이다.
        const failQty = _sumLaserDefectTypeInputs();
        const failEl = document.getElementById('liDefectQty');
        if (failEl) failEl.value = failQty;

        // ✓ 부분검사 모드: 양품수는 독립 입력값 — 미검사분을 base로 자동 채우지 않는다.
        if (_isPartialInspectionMode()) {
            const goodQty = parseInt(document.getElementById('liGoodQty')?.value || 0, 10) || 0;
            const total = goodQty + failQty;
            const tEl = document.getElementById('liTotalQty');
            if (tEl) tEl.value = total > 0 ? total : '';
            const inspQtyEl = document.getElementById('liInspQty');
            if (inspQtyEl) inspQtyEl.value = total;
            _updatePackagingCalc();
            return;
        }
        const goodQty = Math.max(0, base - failQty);
        const gEl = document.getElementById('liGoodQty');
        if (gEl) gEl.value = goodQty > 0 || failQty > 0 ? goodQty : '';
        const total = goodQty + failQty;
        const tEl = document.getElementById('liTotalQty');
        if (tEl) tEl.value = total > 0 ? total : '';
        const inspQtyEl = document.getElementById('liInspQty');
        if (inspQtyEl) inspQtyEl.value = total;
        _updatePackagingCalc();
    }

    function _isPartialInspectionMode() {
        const checkbox = document.getElementById('liIsPartialInspection');
        return !!(checkbox && checkbox.checked);
    }

    // ✓ 부분검사 토글 — 체크: 양품수만 초기화 / 해제: 검사기준 자동계산 복원
    // 불량수는 불량 유형 입력 합계를 유지한다. (태블릿에서 0으로 덮이는 문제 방지)
    function _togglePartialInspection() {
        _commitActiveNumericInput();
        const checkbox = document.getElementById('liIsPartialInspection');
        const infoDiv = document.getElementById('liPartialInspectionInfo');
        const goodQtyEl = document.getElementById('liGoodQty');
        if (checkbox && infoDiv) infoDiv.style.display = checkbox.checked ? 'flex' : 'none';
        if (checkbox && checkbox.checked) {
            if (goodQtyEl) { goodQtyEl.readOnly = false; goodQtyEl.style.background = ''; goodQtyEl.value = 0; }
        } else if (goodQtyEl && goodQtyEl.dataset.hasWorkRef === '1') {
            goodQtyEl.readOnly = true;
            goodQtyEl.style.background = 'var(--bg-secondary)';
        }
        _recalcInspQuantities();
    }

    // ── 레이져 검사 임시 저장(draft) — workLogId별 폼 스냅샷 캐시 (DB 레코드 아님) ──
    function _formatDraftTime(iso) {
        try {
            const d = new Date(iso);
            if (isNaN(d.getTime())) return '';
            const p = n => String(n).padStart(2, '0');
            return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
        } catch (e) { return ''; }
    }

    async function _getInspectionDrafts(force) {
        if (_inspectionDraftCache && !force) return _inspectionDraftCache;
        let drafts = {};
        try { drafts = await Storage.getConfigValue(LASER_INSPECTION_DRAFT_KEY) || {}; } catch (e) { drafts = {}; }
        if (!drafts || typeof drafts !== 'object') drafts = {};
        _inspectionDraftCache = drafts;
        return drafts;
    }

    async function _refreshInspectionDrafts() {
        await _getInspectionDrafts(true);
        if (_currentView === 'inspection' && document.getElementById('liStandbyBody')) {
            renderStandby();
        }
    }

    // 현재 검사 모달의 입력값을 수집 (임시 저장 & 복원 공용)
    function _collectInspectionFormData() {
        const g = id => { const el = document.getElementById(id); return el ? el.value : ''; };
        const defects = {};
        document.querySelectorAll('[id^="linj-"],[id^="lpaint-"],[id^="llaser-"]').forEach(el => {
            const v = String(el.value || '').trim();
            if (v !== '' && v !== '0') defects[el.id] = v;
        });
        return {
            date:         g('liDate'),
            startTime:    g('liStartTime'),
            endTime:      g('liEndTime'),
            goodQty:      g('liGoodQty'),
            defectQty:    g('liDefectQty'),
            prevResidual: g('liPrevResidual'),
            packUnit:     g('liPackUnit'),
            packBoxCount: g('liPackBoxCount'),
            inspectors:   _collectInspectors(),
            defects
        };
    }

    async function _saveInspectionDraft(workId) {
        if (!_canEditInspection()) {
            UIUtils.toast('레이져 검사 입력 권한이 없습니다.', 'warning');
            return;
        }
        if (!workId) { UIUtils.toast('임시 저장할 검사 대상이 없습니다.', 'warning'); return; }
        const work = Storage.getById(DB.STORES.LASER_WORK_LOG, workId);
        if (!work) { UIUtils.toast('작업일지를 찾을 수 없습니다.', 'warning'); return; }

        const data = _collectInspectionFormData();
        data.savedAt = new Date().toISOString();

        try {
            const drafts = await _getInspectionDrafts();
            drafts[workId] = data;
            await Storage.setConfigValue(LASER_INSPECTION_DRAFT_KEY, drafts);
            _inspectionDraftCache = drafts;
            UIUtils.toast('임시 저장되었습니다. 나중에 이어서 작성할 수 있습니다.', 'success');
            const notice = document.getElementById('liDraftNotice');
            const timeEl = document.getElementById('liDraftNoticeTime');
            if (notice) notice.style.display = 'flex';
            if (timeEl) timeEl.textContent = _formatDraftTime(data.savedAt);
        } catch (e) {
            console.error('레이져 검사 임시 저장 실패', e);
            UIUtils.toast('임시 저장 중 오류가 발생했습니다.', 'error');
        }
    }

    function _applyInspectionDraft(draft) {
        if (!draft) return;
        const setV = (id, val) => { const el = document.getElementById(id); if (el && val != null && val !== '') el.value = val; };
        setV('liDate',      draft.date);
        setV('liStartTime', draft.startTime);
        setV('liEndTime',   draft.endTime);
        // 기존 잔량은 WIP를 자동 주입하지 않는다. 사용자가 임시저장에 넣은 값만 복원.
        if (draft.prevResidual != null && draft.prevResidual !== '') {
            setV('liPrevResidual', draft.prevResidual);
        }
        setV('liPackUnit',     draft.packUnit);
        setV('liPackBoxCount', draft.packBoxCount);
        _initInspectorFields(draft.inspectors || []);
        Object.entries(draft.defects || {}).forEach(([id, val]) => {
            const el = document.getElementById(id);
            if (el) el.value = val;
        });
        _recalcInspQuantities();
        // 불량 유형 상세가 없으면(합산 0) 저장된 양품/불량 값을 그대로 복원
        if (!draft.defects || Object.keys(draft.defects).length === 0) {
            setV('liGoodQty',   draft.goodQty);
            setV('liDefectQty', draft.defectQty);
            _recalcInspQuantities();
        }
        _calculateInspectionTime();
        _updatePackagingCalc();
    }

    async function _clearInspectionDraft(workId, silent) {
        if (!workId) return;
        try {
            const drafts = await _getInspectionDrafts();
            if (drafts[workId]) {
                delete drafts[workId];
                await Storage.setConfigValue(LASER_INSPECTION_DRAFT_KEY, drafts);
                _inspectionDraftCache = drafts;
            }
        } catch (e) { /* 무시 */ }
        if (!silent) {
            UIUtils.toast('임시 저장 내용을 삭제했습니다.', 'info');
            const notice = document.getElementById('liDraftNotice');
            if (notice) notice.style.display = 'none';
        }
    }

    async function _syncWorkQtyToWorkLogImmediate(newQty) {
        if (!_liWorkId) return;
        const workRef = Storage.getById(DB.STORES.LASER_WORK_LOG, _liWorkId);
        if (!workRef) return;
        const qty = Math.max(0, Number(newQty) || 0);
        const loss = _getWorkLossTotal(workRef);
        const patch = {
            quantity: qty,
            completedQty: Math.max(0, qty - loss)
        };
        if (Array.isArray(workRef.paintLots) && workRef.paintLots.length) {
            patch.paintLots = _scalePaintLotsToQty(workRef.paintLots, qty);
        }
        await Storage.update(DB.STORES.LASER_WORK_LOG, _liWorkId, Object.assign({}, workRef, patch));
        if (typeof LaserWorkModule !== 'undefined' && LaserWorkModule.search) {
            try { LaserWorkModule.search(); } catch (e) { /* ignore */ }
        }
    }

    function _enableWorkQtyEdit() {
        const el = document.getElementById('liWorkQty');
        if (!el || el.disabled) return;
        // 이미 편집 중이면 포커스만
        if (!el.readOnly) {
            el.focus();
            el.select();
            return;
        }
        const prev = Number(el.value) || 0;
        el.readOnly = false;
        el.style.background = '#fff';
        el.style.borderColor = 'var(--accent-blue)';
        el.style.minWidth = '110px';
        el.style.width = '100%';
        el.style.flex = '1 1 110px';
        el.dataset.prevQty = String(prev);

        const btn = document.getElementById('liWorkQtyEditBtn');
        if (btn) {
            btn.innerHTML = '<span class="material-symbols-outlined" style="font-size:14px;">check</span> 적용';
            btn.className = 'btn btn-sm btn-primary';
            btn.style.flexShrink = '0';
            btn.setAttribute('onclick', 'LaserInspectionModule.confirmWorkQtyEdit()');
        }
        let cancelBtn = document.getElementById('liWorkQtyCancelBtn');
        if (!cancelBtn && btn && btn.parentNode) {
            cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.id = 'liWorkQtyCancelBtn';
            cancelBtn.className = 'btn btn-sm btn-outline';
            cancelBtn.style.cssText = 'padding:4px 10px;font-size:0.75rem;white-space:nowrap;flex-shrink:0;';
            cancelBtn.textContent = '취소';
            cancelBtn.setAttribute('onclick', 'LaserInspectionModule.cancelWorkQtyEdit()');
            btn.parentNode.insertBefore(cancelBtn, btn.nextSibling);
        }
        const row = el.parentElement;
        if (row) {
            row.style.flexWrap = 'wrap';
            row.style.rowGap = '6px';
        }
        el.oninput = function() { _recalcInspQuantities(); };
        el.onkeydown = function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                confirmWorkQtyEdit();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                cancelWorkQtyEdit();
            }
        };
        el.focus();
        el.select();
    }

    function cancelWorkQtyEdit() {
        const el = document.getElementById('liWorkQty');
        if (!el) return;
        const prev = Number(el.dataset.prevQty);
        if (Number.isFinite(prev) && prev > 0) el.value = prev;
        el.readOnly = true;
        el.style.background = 'var(--bg-secondary)';
        el.style.borderColor = '';
        el.style.minWidth = '110px';
        el.style.flex = '1 1 110px';
        el.oninput = null;
        el.onkeydown = null;
        delete el.dataset.prevQty;
        _recalcInspQuantities();
        _resetWorkQtyEditButtons();
    }

    function _resetWorkQtyEditButtons() {
        const btn = document.getElementById('liWorkQtyEditBtn');
        if (btn) {
            btn.innerHTML = '<span class="material-symbols-outlined" style="font-size:14px;">edit</span> 변경';
            btn.className = 'btn btn-sm btn-outline';
            btn.style.cssText = 'padding:4px 10px;font-size:0.75rem;white-space:nowrap;gap:3px;flex-shrink:0;';
            btn.setAttribute('onclick', 'LaserInspectionModule._enableWorkQtyEdit()');
        }
        const cancelBtn = document.getElementById('liWorkQtyCancelBtn');
        if (cancelBtn) cancelBtn.remove();
        const panel = document.getElementById('liWorkQtyEditPanel');
        if (panel) panel.remove();
    }

    function _previewWorkQtyEdit() {
        // 인라인 편집 시 입력과 동시에 _recalcInspQuantities 로 반영
    }

    function confirmWorkQtyEdit() {
        const el = document.getElementById('liWorkQty');
        if (!el) return;
        const newQty = Math.max(0, parseInt(String(el.value || '').replace(/[^\d]/g, ''), 10) || 0);
        if (newQty <= 0) {
            UIUtils.toast('작업수량은 1 이상이어야 합니다.', 'warning');
            el.focus();
            return;
        }
        el.value = newQty;
        el.readOnly = true;
        el.style.background = 'var(--bg-secondary)';
        el.style.borderColor = '';
        el.style.minWidth = '110px';
        el.style.flex = '1 1 110px';
        el.oninput = null;
        el.onkeydown = null;
        delete el.dataset.prevQty;
        _recalcInspQuantities();
        _resetWorkQtyEditButtons();
        _syncWorkQtyToWorkLogImmediate(newQty)
            .then(function() {
                UIUtils.toast('작업일지 수량 ' + UIUtils.formatNumber(newQty) + ' EA 반영', 'success');
            })
            .catch(function(e) {
                UIUtils.toast('작업일지 반영 실패: ' + (e && e.message ? e.message : '오류'), 'error');
            });
    }

    // 작업수량 카드 — 작업일지 연동 검사 등록 시 (초중종 LOSS 차감 후 검사 기준)
    function _buildWorkQtyCard(work) {
        const workQty = Number(work.quantity) || 0;
        const lossTotal = _getWorkLossTotal(work);
        const inspBase = _getInspBaseFromWork(work);
        const lossParts = [];
        if (Number(work.qcFirstLoss)) lossParts.push('초 ' + work.qcFirstLoss);
        if (Number(work.qcMiddleLoss)) lossParts.push('중 ' + work.qcMiddleLoss);
        if (Number(work.qcLastLoss)) lossParts.push('종 ' + work.qcLastLoss);
        const lossHint = lossParts.length ? lossParts.join(' · ') : '-';
        return `
        <div class="card">
            <div class="card-body" style="padding:12px;">
                <h5 style="margin:0 0 10px 0;font-size:0.85rem;color:var(--text-primary);">작업 수량</h5>
                <div style="display:flex;flex-direction:column;gap:8px;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <label class="form-label" style="font-size:0.72rem;margin:0;flex:0 0 auto;white-space:nowrap;">작업수량</label>
                        <input type="number" class="form-input" id="liWorkQty" value="${workQty}" min="0" readonly
                            style="text-align:right;font-weight:700;font-size:0.95rem;padding:5px 8px;flex:1 1 110px;min-width:110px;max-width:100%;background:var(--bg-secondary);">
                        <span style="font-size:0.72rem;color:var(--text-muted);flex-shrink:0;">EA</span>
                        <button type="button" id="liWorkQtyEditBtn" class="btn btn-sm btn-outline"
                            onclick="LaserInspectionModule._enableWorkQtyEdit()"
                            style="padding:4px 10px;font-size:0.75rem;white-space:nowrap;gap:3px;flex-shrink:0;">
                            <span class="material-symbols-outlined" style="font-size:14px;">edit</span> 변경
                        </button>
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.72rem;color:var(--text-muted);">
                        <span>초중종 LOSS <strong id="liLossTotalLabel" style="color:var(--accent-orange);">${UIUtils.formatNumber(lossTotal)}</strong> EA</span>
                        <span title="${lossHint}">${lossHint}</span>
                    </div>
                    <input type="hidden" id="liLossTotalHidden" value="${lossTotal}">
                    <div style="background:rgba(59,130,246,0.08);border-radius:6px;padding:6px 10px;display:flex;justify-content:space-between;align-items:center;">
                        <span style="font-size:0.72rem;color:var(--text-muted);">검사 기준 (작업−LOSS)</span>
                        <strong id="liInspBaseLabel" style="font-size:0.95rem;color:var(--accent-blue);">${UIUtils.formatNumber(inspBase)} EA</strong>
                    </div>
                    <input type="hidden" id="liInspBaseQty" value="${inspBase}">
                    <input type="hidden" id="liInspQty" value="${inspBase}">
                </div>
            </div>
        </div>`;
    }

    // 작업 정보 컴팩트 배너 (도장 검사 일지 스타일)
    function _buildWorkBanner(work) {
        const lotInfo   = _lotInfo(work);
        const paintLots = lotInfo.paintDates.join(', ')    || '-';
        const injLots   = lotInfo.injectionLots.join(', ') || '-';
        return `
        <div style="background:var(--bg-secondary);border-radius:8px;padding:8px 14px;display:flex;flex-wrap:wrap;gap:6px 16px;align-items:center;border-left:4px solid var(--accent-blue);">
            <span style="font-size:0.75rem;color:var(--text-muted);">작업일 <strong style="color:var(--text-primary);">${work.date||'-'}</strong></span>
            <span style="color:var(--border);">|</span>
            <span style="font-size:0.75rem;color:var(--text-muted);">장비 <strong style="color:var(--text-primary);">${work.machine||'-'}</strong></span>
            <span style="color:var(--border);">|</span>
            <span style="font-size:0.75rem;color:var(--text-muted);">차종 <strong style="color:var(--text-primary);">${work.carModel||'-'}</strong></span>
            <span style="color:var(--border);">|</span>
            <span style="font-size:0.75rem;color:var(--text-muted);">품명 <strong style="color:var(--text-primary);">${work.partName||'-'}</strong></span>
            <span style="color:var(--border);">|</span>
            <span style="font-size:0.75rem;color:var(--text-muted);">컬러 <strong style="color:var(--text-primary);">${work.color||'-'}</strong></span>
            <span style="color:var(--border);">|</span>
            <span style="font-size:0.75rem;color:var(--text-muted);">도장LOT <strong style="color:var(--text-primary);font-family:monospace;">${paintLots}</strong></span>
            <span style="color:var(--border);">|</span>
            <span style="font-size:0.75rem;color:var(--text-muted);">사출LOT <strong style="color:var(--text-primary);font-family:monospace;">${injLots}</strong></span>
        </div>`;
    }

    // 검사 대상 선택 카드 (수동 등록용 — 좌측)
    function _buildSelectCard(d = {}) {
        const products  = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const carModels = [...new Set(products.map(p => p.carModel).filter(Boolean))].sort();
        return `
        <div class="card">
            <div class="card-body" style="padding:12px;">
                <h5 style="margin:0 0 10px 0;font-size:0.85rem;color:var(--text-primary);">검사 대상</h5>
                <div style="display:flex;flex-direction:column;gap:8px;">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">차종 <span style="color:var(--accent-red)">*</span></label>
                        <select class="form-select" id="liCarModel" onchange="LaserInspectionModule.onCarModelChange()">
                            <option value="">-- 차종 선택 --</option>
                            ${carModels.map(c=>`<option value="${c}" ${d.carModel===c?'selected':''}>${c}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">품명 <span style="color:var(--accent-red)">*</span></label>
                        <select class="form-select" id="liPartName"><option value="">-- 품명 선택 --</option></select>
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">검사수량 <span style="color:var(--accent-red)">*</span></label>
                        <input type="number" class="form-input" id="liInspQty" value="${d.inspQty||''}"
                            onchange="LaserInspectionModule._updateDefectTotal()" placeholder="0"
                            style="text-align:right;font-weight:600;font-size:0.9rem;padding:5px 6px;">
                    </div>
                </div>
            </div>
        </div>`;
    }

    // 검사 정보 카드 (좌측)
    function _buildInspInfoCard(d = {}, workRef = null) {
        const defaultStart = d.inspectionStartTime || (workRef ? workRef.startTime || '' : '');
        const defaultEnd   = d.inspectionEndTime   || (workRef ? workRef.endTime   || '' : '');
        return `
        <div class="card">
            <div class="card-body" style="padding:12px;">
                <h5 style="margin:0 0 10px 0;font-size:0.85rem;color:var(--text-primary);">검사 정보</h5>
                <div style="display:flex;flex-direction:column;gap:8px;">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">검사일자</label>
                        <input type="date" class="form-input" id="liDate" value="${d.date||UIUtils.today()}"
                            style="font-weight:600;font-size:0.85rem;padding:6px 8px;">
                    </div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                        <div class="form-group" style="margin:0;">
                            <label class="form-label" style="font-size:0.72rem;">시작시간</label>
                            <input type="time" class="form-input" id="liStartTime" value="${defaultStart}"
                                style="font-weight:600;font-size:0.82rem;padding:6px 4px;"
                                oninput="LaserInspectionModule._calculateInspectionTime()"
                                onchange="LaserInspectionModule._calculateInspectionTime()">
                        </div>
                        <div class="form-group" style="margin:0;">
                            <label class="form-label" style="font-size:0.72rem;">완료시간</label>
                            <input type="time" class="form-input" id="liEndTime" value="${defaultEnd}"
                                style="font-weight:600;font-size:0.82rem;padding:6px 4px;"
                                oninput="LaserInspectionModule._calculateInspectionTime()"
                                onchange="LaserInspectionModule._calculateInspectionTime()">
                        </div>
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">소요시간</label>
                        <input type="text" class="form-input" id="liDuration" placeholder="자동계산" readonly
                            style="background:var(--bg-secondary);font-weight:600;font-size:0.85rem;padding:6px 8px;">
                    </div>
                </div>
            </div>
        </div>`;
    }

    // 검사자 — 저장 버튼 옆 가로 배치
    function _buildInspectorCard() {
        return `
        <div style="display:flex;align-items:flex-end;gap:8px;flex:1 1 auto;flex-wrap:wrap;min-width:0;">
            <span style="font-size:0.82rem;font-weight:700;color:var(--text-primary);white-space:nowrap;align-self:center;padding-bottom:2px;">외관 검사자</span>
            <div style="display:flex;align-items:flex-end;gap:8px;flex:1 1 auto;flex-wrap:wrap;min-width:0;" id="liInspectorContainer"></div>
            <button type="button" class="btn btn-sm btn-primary" id="liAddInspectorBtn"
                onclick="LaserInspectionModule._addInspectorField()"
                style="gap:4px;padding:4px 10px;font-size:0.78rem;flex:0 0 auto;">
                <span class="material-symbols-outlined" style="font-size:14px;">add</span> 추가
            </button>
        </div>`;
    }

    // 하단 액션바: 저장/취소 + 검사자
    function _buildActionBar(saveAction, opts) {
        opts = opts || {};
        return `
        <div class="card" style="margin:0;">
            <div class="card-body" style="padding:10px 14px;display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;">
                ${_buildBtns(saveAction, opts)}
                <div style="width:1px;align-self:stretch;background:var(--border-color);flex:0 0 1px;min-height:36px;"></div>
                ${_buildInspectorCard()}
            </div>
        </div>`;
    }

    // 저장/취소 버튼 (액션바용 가로 배치)
    function _buildBtns(saveAction, opts) {
        opts = opts || {};
        if (opts.readonly) {
            const editBtn = opts.editId
                ? `<button class="btn btn-primary" onclick="LaserInspectionModule.edit('${opts.editId}')" style="justify-content:center;min-width:96px;">
                    <span class="material-symbols-outlined">edit</span> 수정
                </button>`
                : '';
            return `
            <div style="display:flex;gap:6px;flex:0 0 auto;">
                ${editBtn}
                <button class="btn btn-outline" onclick="LaserInspectionModule._closeModal()" style="justify-content:center;min-width:80px;">
                    <span class="material-symbols-outlined">close</span> 닫기
                </button>
            </div>`;
        }
        const draftBtn = opts.draftAction
            ? `<button class="btn btn-outline" onclick="${opts.draftAction}" style="justify-content:center;min-width:96px;color:var(--accent-orange);border-color:var(--accent-orange);" title="검사 도중 다른 작업으로 변경 시 임시 저장 가능">
                <span class="material-symbols-outlined" style="font-size:18px;">bookmark_add</span> 임시 저장
            </button>`
            : '';
        return `
        <div style="display:flex;gap:6px;flex:0 0 auto;">
            ${draftBtn}
            <button class="btn btn-primary" onclick="${saveAction}" style="justify-content:center;min-width:96px;">
                <span class="material-symbols-outlined">save</span> 저장${opts.draftAction ? ' (검사 완료)' : ''}
            </button>
            <button class="btn btn-outline" onclick="LaserInspectionModule._closeModal()" style="justify-content:center;min-width:80px;">
                <span class="material-symbols-outlined">close</span> 취소
            </button>
        </div>`;
    }

    function _setInspectionFormReadonly(readonly) {
        const root = document.getElementById('liCustomModalInner');
        if (!root) return;
        root.querySelectorAll('input, select, textarea, button').forEach(el => {
            if (el.closest('[onclick*="_closeModal"]') || el.closest('[onclick*="LaserInspectionModule.edit"]')) return;
            if (el.tagName === 'BUTTON') {
                if (readonly) el.style.display = 'none';
                return;
            }
            el.disabled = !!readonly;
            if (readonly) el.style.background = 'var(--bg-secondary)';
        });
    }

    // 상단: 좌측 정보 + 우측 불량 / 중단: 포장(전폭) / 하단: 저장+검사자
    function _build2Col(leftContent, rightContent, footerContent, belowContent) {
        return `
        <div style="display:flex;flex-direction:column;gap:10px;">
            <div style="display:grid;grid-template-columns:minmax(280px,340px) 1fr;gap:10px;align-items:start;">
                <div style="display:flex;flex-direction:column;gap:10px;">${leftContent}</div>
                <div style="min-width:0;align-self:start;">${rightContent}</div>
            </div>
            ${belowContent || ''}
            ${footerContent || ''}
        </div>`;
    }

    function buildFormHTML(d) {
        d = d || {};
        const left = _buildSelectCard(d) + _buildInspInfoCard(d) + _buildQtyCard(d);
        return _build2Col(left, _buildDefectCard(d.defectDetails || {}),
            _buildActionBar('LaserInspectionModule._saveInspection()'), _buildPackagingCard(d));
    }

    // ─ 모달 열기 ─────────────────────────────────────────────────────
    function openAddModal() {
        _liCarModel = ''; _liPartName = ''; _liColor = ''; _liWorkId = null;
        const left = _buildSelectCard() + _buildInspInfoCard() + _buildQtyCard();
        _openModal('레이져 검사 등록',
            _build2Col(left, _buildDefectCard(), _buildActionBar('LaserInspectionModule._saveInspection()'),
                _buildPackagingCard()));
        setTimeout(function() { _initInspectorFields(); }, 50);
    }

    async function openInspFromWork(workId) {
        const w = Storage.getById(DB.STORES.LASER_WORK_LOG, workId);
        if (!w) { UIUtils.toast('작업 정보를 찾을 수 없습니다.', 'error'); return; }
        _liCarModel = w.carModel || ''; _liPartName = w.partName || '';
        _liColor    = w.color    || ''; _liWorkId   = w.id;
        // 현재 레이져잔량(재고)은 안내만 표시. 포장 기존 잔량 입력에는 넣지 않는다.
        const prevResidualQty = await _resolvePrevResidualQty(w.carModel, w.partName, w.color);
        const packUnit = _parsePackNum(w.packUnit) || _findProductPackUnit(w.carModel, w.partName, w.color);
        // ✓ 부분검사 이어하기: 남은 수량(remainingQty)을 이번 회차 검사 기준으로 삼는다.
        const isPartialWork = w.inspectionStatus === 'partial';
        const inspBase = isPartialWork ? (w.remainingQty || 0) : _getInspBaseFromWork(w);
        const partialBannerHtml = isPartialWork
            ? `<div style="display:flex;align-items:center;gap:8px;padding:9px 12px;margin-bottom:8px;background:rgba(37,99,235,0.08);border:1px solid rgba(37,99,235,0.25);border-radius:8px;font-size:0.82rem;color:var(--text-primary);">
                    <span class="material-symbols-outlined" style="color:var(--accent-blue);">restart_alt</span>
                    <div><strong>부분검사 계속</strong>: 이전 ${UIUtils.formatNumber(w.inspectedQty || 0)}개 검사 완료,
                    <strong style="color:var(--accent-blue);">${UIUtils.formatNumber(w.remainingQty || 0)}개</strong> 남음</div>
                </div>`
            : '';
        const draftNoticeHtml = `
            <div id="liDraftNotice" style="display:none;align-items:center;gap:8px;padding:8px 12px;margin-bottom:8px;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.25);border-radius:8px;font-size:0.8rem;color:var(--text-primary);">
                <span class="material-symbols-outlined" style="color:var(--accent-orange,#f59e0b);">bookmark_added</span>
                <div style="flex:1;">임시 저장된 내용을 불러왔습니다. (<span id="liDraftNoticeTime"></span>)</div>
                <button type="button" class="btn btn-sm btn-outline" onclick="LaserInspectionModule._clearInspectionDraft('${workId}')">삭제</button>
            </div>`;
        const left = draftNoticeHtml + _buildWorkQtyCard(w) + _buildInspInfoCard({}, w) +
            _buildQtyCard({}, w, inspBase);
        // 레이져 → 도장-B 재공품은 포장 공정이 없다 → 포장 카드 대신 안내만 표시(잔량 미발생).
        // 그 외 제품: 기존 잔량은 자동 입력하지 않고(기본 0) 레이져잔량은 안내만 표시.
        const packCard = _isNoPackProduct(w.carModel, w.partName)
            ? _buildNoPackNoticeCard()
            : _buildPackagingCard({}, 0, packUnit, inspBase, { liveResidual: prevResidualQty });
        _openModal(`레이져 검사 등록 — ${w.partName || ''}`,
            partialBannerHtml + _buildWorkBanner(w) + _build2Col(left, _buildDefectCard(),
                _buildActionBar('LaserInspectionModule._saveInspection()', { draftAction: `LaserInspectionModule._saveInspectionDraft('${workId}')` }),
                packCard));
        setTimeout(async function() {
            _calculateInspectionTime();
            _initInspectorFields();
            _recalcInspQuantities();
            let restoredDraft = false;
            // ✓ 부분검사 이어하기는 항상 새 라운드로 취급 — 임시저장을 불러오지 않는다.
            if (!isPartialWork) {
                try {
                    const drafts = await _getInspectionDrafts();
                    const draft = drafts[workId];
                    if (draft) {
                        _applyInspectionDraft(draft);
                        restoredDraft = true;
                        const notice = document.getElementById('liDraftNotice');
                        const timeEl = document.getElementById('liDraftNoticeTime');
                        if (notice) notice.style.display = 'flex';
                        if (timeEl) timeEl.textContent = _formatDraftTime(draft.savedAt);
                    }
                } catch (e) { /* 무시 */ }
            }
            try {
                const livePrev = await _resolvePrevResidualQty(w.carModel, w.partName, w.color);
                _setLiveResidualHint(livePrev);
            } catch (e) { /* ignore */ }
            // 임시저장이 없으면 양품만으로 박스 수 재계산 (기존 잔량 기본 0)
            if (!restoredDraft) _autoBoxCount();
        }, 0);
    }

    function _openInspectionDetail(id, mode) {
        const d = Storage.getById(STORE, id);
        if (!d) return;
        const canEdit = _canEditInspection();
        const isEdit = mode === 'edit';
        if (isEdit && !canEdit) {
            UIUtils.toast('검사 이력 수정 권한이 없습니다. (레이져운영자·관리자만 가능)', 'warning');
            return;
        }
        _liCarModel = d.carModel || ''; _liPartName = d.partName || '';
        _liColor    = d.color    || ''; _liWorkId   = d.workLogId || null;
        const workRef = d.workLogId ? Storage.getById(DB.STORES.LASER_WORK_LOG, d.workLogId) : null;
        const savedPrev = (d.prevResidualQty !== undefined && d.prevResidualQty !== null && d.prevResidualQty !== '')
            ? Number(d.prevResidualQty)
            : 0;
        // 수정/보기 화면의 "현재 레이져 잔량 재고" = 이 검사 등록 시점의 잔량.
        //  - 신규 이후 데이터: 등록 시 저장한 residualStockAtReg 스냅샷
        //  - 구 데이터: 현재 잔량 + 이 검사가 사용한 잔량 − 이 검사가 남긴 잔량 으로 역산
        const _thisUsed = savedPrev;
        const _thisLeft = (d.residualQty != null && d.residualQty !== '') ? (Number(d.residualQty) || 0) : 0;
        const _regResidual = (d.residualStockAtReg != null && d.residualStockAtReg !== '')
            ? Math.max(0, Number(d.residualStockAtReg) || 0)
            : Math.max(0, (_getPrevResidualQty(d.carModel, d.partName, d.color, id) + _thisUsed - _thisLeft));
        const liveResidualHint = _regResidual;
        const packUnit = d.packUnit || (workRef && workRef.packUnit) || _findProductPackUnit(d.carModel, d.partName, d.color);
        const left = (workRef ? _buildWorkQtyCard(workRef) : _buildSelectCard(d)) +
            _buildInspInfoCard(d) +
            _buildQtyCard(d, workRef, workRef ? _getInspBaseFromWork(workRef) : 0);
        const packCard = _isNoPackProduct(d.carModel, d.partName)
            ? _buildNoPackNoticeCard()
            : _buildPackagingCard(d, savedPrev, packUnit, Number(d.goodQty) || 0, { liveResidual: liveResidualHint, residualIsRegSnapshot: true });
        const footer = isEdit
            ? _buildActionBar(`LaserInspectionModule._saveInspection('${id}')`,
                d.workLogId ? { draftAction: `LaserInspectionModule._saveInspectionDraft('${d.workLogId}')` } : {})
            : _buildActionBar('', { readonly: true, editId: canEdit ? id : null });
        _openModal(isEdit ? '레이져 검사 수정' : '레이져 검사 보기',
            (workRef ? _buildWorkBanner(workRef) : '') +
            _build2Col(left, _buildDefectCard(d.defectDetails || {}), footer, packCard));
        setTimeout(async function() {
            _initInspectorFields(d.inspectors || []);
            if (!workRef) onCarModelChange(d.partName);
            if (!isEdit) _setInspectionFormReadonly(true);
            if (workRef) _recalcInspQuantities();
            _updatePackagingCalc();
            try {
                // 수정/보기: 등록 시점 잔량 고정. 현재/변경예정 잔량으로 덮어쓰지 않는다.
                _setLiveResidualHint(_regResidual);
            } catch (e) { /* ignore */ }
        }, 50);
    }

    function _addInspectorField(isFirst = false, selectedName = '') {
        const container = document.getElementById('liInspectorContainer');
        if (!container) return;

        // 레이져 외관 검사자는 '자주검사자'(검사자 마스터 주요 공정에 자주검사 포함)만 선택 가능.
        // 예전에 저장된 비(非)자주검사자는 아래 orphan 처리로 이름 그대로 보여 준다.
        const inspectors = (Storage.getAll(DB.STORES.INSPECTORS) || [])
            .filter(insp => Array.isArray(insp.processes) && insp.processes.includes('self'));
        if (!container.inspectorCount) {
            container.inspectorCount = container.querySelectorAll('[id^="liInspector"]').length;
        }
        if (!isFirst && container.inspectorCount >= 5) {
            UIUtils.toast('외관 검사자는 최대 5명까지 추가할 수 있습니다.', 'warning');
            return;
        }

        container.inspectorCount++;
        const idx = container.inspectorCount;
        const selectedId = selectedName
            ? (inspectors.find(insp => (insp.name || insp.id) === selectedName)?.id || '')
            : '';
        // 저장된 검사자가 검사자 마스터에 없으면(삭제·개명 등) "선택 안함"으로 보이며 누락되므로,
        // 저장된 이름 그대로 선택지에 넣어 보여 주고 다시 저장해도 유지되게 한다.
        const orphanName = (selectedName && !selectedId) ? String(selectedName) : '';
        const orphanAttr = orphanName.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const orphanText = orphanName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        container.insertAdjacentHTML('beforeend', `
            <div class="form-group" id="liInspectorGroup${idx}" style="margin:0;flex:0 1 160px;min-width:120px;max-width:200px;">
                <label class="form-label" style="font-size:0.72rem;margin-bottom:2px;white-space:nowrap;">외관 검사자${idx}${idx === 1 ? ' <span style="color:var(--accent-red);">*</span>' : ''}</label>
                <select id="liInspector${idx}" class="form-select"
                    style="padding:5px 6px;border:1px solid var(--border);font-size:0.85rem;width:100%;"
                    onchange="LaserInspectionModule._syncInspectorOptions()">
                    <option value="">선택 안함</option>
                    ${orphanName ? `<option value="__saved__${orphanAttr}" selected>${orphanText}</option>` : ''}
                    ${inspectors.length === 0 ? '<option value="" disabled>자주검사자 미등록</option>' : ''}
                    ${inspectors.map(insp => {
                        const id = insp.id || '';
                        const name = insp.name || insp.id || '';
                        return `<option value="${id}" ${id === selectedId ? 'selected' : ''}>${name}</option>`;
                    }).join('')}
                </select>
            </div>
        `);
        _syncInspectorOptions();

        const addBtn = document.getElementById('liAddInspectorBtn');
        if (addBtn) addBtn.disabled = container.inspectorCount >= 5;
    }

    function _syncInspectorOptions() {
        const container = document.getElementById('liInspectorContainer');
        if (!container) return;
        const selects = Array.from(container.querySelectorAll('select[id^="liInspector"]'));
        const selectedValues = selects.map(s => s.value).filter(Boolean);
        selects.forEach(sel => {
            Array.from(sel.options).forEach(opt => {
                if (!opt.value || opt.value === sel.value) opt.disabled = false;
                else opt.disabled = selectedValues.includes(opt.value);
            });
        });
    }

    function _initInspectorFields(selectedInspectors = []) {
        const container = document.getElementById('liInspectorContainer');
        if (!container) return;
        container.innerHTML = '';
        container.inspectorCount = 0;
        const names = Array.isArray(selectedInspectors)
            ? selectedInspectors.filter(Boolean)
            : [];
        const count = Math.max(2, Math.min(5, names.length || 2));
        for (let i = 0; i < count; i++) {
            _addInspectorField(i === 0, names[i] || '');
        }
    }

    function _collectInspectors() {
        const inspectors = [];
        for (let i = 1; i <= 5; i++) {
            const el = document.getElementById(`liInspector${i}`);
            if (!el || !el.value) continue;
            if (el.tagName === 'SELECT') {
                const opt = el.options[el.selectedIndex];
                if (opt && opt.text && opt.text !== '선택 안함') inspectors.push(opt.text);
            } else if (el.value) {
                inspectors.push(el.value);
            }
        }
        return inspectors;
    }

    // 검사 수량 카드 (좌측)
    function _buildQtyCard(d = {}, workRef = null, inspBaseQty = 0) {
        const failQty = Number(d.failQty) || 0;
        const hasWorkRef = !!workRef;
        const base = hasWorkRef ? (inspBaseQty || _getInspBaseFromWork(workRef)) : (Number(d.inspQty) || 0);
        const goodQty = d.goodQty !== undefined && d.goodQty !== null && d.goodQty !== ''
            ? Math.max(0, Number(d.goodQty) || 0)
            : Math.max(0, base - failQty);
        const totalQty = goodQty + failQty;
        const goodReadonly = hasWorkRef ? 'readonly style="background:var(--bg-secondary);text-align:right;font-weight:600;font-size:0.9rem;padding:5px 6px;"' : 'style="text-align:right;font-weight:600;font-size:0.9rem;padding:5px 6px;"';
        const isPartial = !!d.isPartial;
        return `
        <div class="card">
            <div class="card-body" style="padding:12px;">
                <h5 style="margin:0 0 10px 0;font-size:0.85rem;color:var(--text-primary);display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    검사 수량
                    ${hasWorkRef ? `
                    <label style="margin-left:auto;display:flex;align-items:center;gap:6px;font-size:0.75rem;font-weight:400;color:var(--text-secondary);cursor:pointer;">
                        <input type="checkbox" id="liIsPartialInspection" ${isPartial ? 'checked' : ''} onchange="LaserInspectionModule._togglePartialInspection()" style="cursor:pointer;">
                        <span>부분검사</span>
                    </label>` : ''}
                </h5>
                ${hasWorkRef ? `
                <div style="margin:-2px 0 8px 0;font-size:0.68rem;color:var(--text-muted);line-height:1.35;text-align:right;">
                    일부 수량만 검사 완료 후 저장 시 체크 — 나머지는 검사 대기로 유지됩니다.
                </div>
                <div id="liPartialInspectionInfo" style="display:${isPartial ? 'flex' : 'none'};align-items:flex-start;gap:6px;margin-bottom:8px;padding:7px 10px;background:rgba(37,99,235,0.06);border:1px solid rgba(37,99,235,0.18);border-radius:6px;font-size:0.72rem;color:var(--text-secondary);line-height:1.4;">
                    <span class="material-symbols-outlined" style="font-size:14px;color:var(--accent-blue);">info</span>
                    <span>부분검사 시 입력한 수량(양품+불량, 최대 <strong>${UIUtils.formatNumber(base)}</strong> EA)만 검사 완료되며, 나머지는 검사 대기로 유지됩니다.</span>
                </div>` : ''}
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">양품수${hasWorkRef ? ' <span style="font-weight:400;color:var(--text-muted);">(자동)</span>' : ''}</label>
                        <input type="number" class="form-input" id="liGoodQty" value="${goodQty > 0 || failQty > 0 ? goodQty : ''}" placeholder="-" min="0"
                            data-has-work-ref="${hasWorkRef ? '1' : '0'}"
                            ${goodReadonly}
                            oninput="LaserInspectionModule._updateDefectQty()"
                            onchange="LaserInspectionModule._updateDefectQty()">
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">불량수</label>
                        <input type="number" class="form-input" id="liDefectQty" value="${failQty || ''}" min="0"
                            style="text-align:right;font-weight:600;font-size:0.9rem;padding:5px 6px;"
                            oninput="LaserInspectionModule._updateGoodQty()"
                            onchange="LaserInspectionModule._updateGoodQty()">
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">합계 (자동)</label>
                        <input type="text" class="form-input" id="liTotalQty" value="${totalQty || ''}" readonly
                            style="background:var(--bg-secondary);text-align:right;font-weight:700;font-size:0.9rem;padding:5px 6px;color:var(--accent-blue);">
                    </div>
                </div>
            </div>
        </div>`;
    }

    // 불량 유형 카드 — 우측, 5열 그리드 (도장 검사 일지 스타일)
    function _buildDefectCard(dd = {}) {
        const allDefects   = Storage.getAll(DB.STORES.DEFECT_TYPES) || [];
        const injDefects   = allDefects.filter(d => d.type === 'injection' || !d.type);
        const paintDefects = allDefects.filter(d => d.type === 'painting');
        const laserDefects = allDefects.filter(d => d.type === 'laser');

        const section = (label, color, icon, prefix, defects) => {
            if (!defects.length) return '';
            return `
            <div style="margin-bottom:14px;">
                <div style="font-size:0.78rem;font-weight:700;color:${color};border-bottom:2px solid ${color};padding-bottom:4px;margin-bottom:10px;display:flex;align-items:center;gap:4px;">
                    <span class="material-symbols-outlined" style="font-size:14px;">${icon}</span> ${label}
                </div>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;">
                    ${defects.map(d => `
                        <div style="display:flex;flex-direction:column;gap:4px;min-width:0;">
                            <label style="font-size:0.78rem;font-weight:600;margin:0;color:var(--text-secondary);display:flex;align-items:flex-start;gap:6px;min-width:0;">
                                <button type="button" title="불량유형 보기"
                                    onclick="LaserInspectionModule.showDefectTypeView('${d.id}')"
                                    style="display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border:1px solid var(--border-color);border-radius:50%;background:#fff;color:var(--accent-blue);cursor:pointer;flex:0 0 20px;padding:0;margin-top:1px;">
                                    <span class="material-symbols-outlined" style="font-size:14px;">search</span>
                                </button>
                                <span style="flex:1;min-width:0;white-space:normal;overflow-wrap:anywhere;word-break:break-word;line-height:1.25;" title="${(d.name||'').replace(/"/g,'&quot;')}">${d.name}</span>
                            </label>
                            ${UIUtils.defectDescLine(d)}
                            <input type="text" inputmode="numeric" enterkeyhint="done" data-ime-dismiss="true" id="${prefix}${d.id}" data-defect-name="${d.name}"
                                value="${Number(dd[d.name]||0)>0?dd[d.name]:''}" placeholder="-"
                                style="padding:6px;border:1px solid var(--border-color);border-radius:4px;text-align:center;font-weight:700;font-size:0.9rem;"
                                oninput="this.value=this.value.replace(/[^0-9]/g,'');LaserInspectionModule._updateDefectTotal()">
                        </div>`).join('')}
                </div>
            </div>`;
        };

        return `
        <div class="card" style="height:100%;">
            <div class="card-body" style="padding:14px;">
                <h5 style="margin:0 0 12px 0;font-size:0.85rem;color:var(--text-primary);">불량 유형 입력</h5>
                ${section('사출 불량','#ea580c','precision_manufacturing','linj-',injDefects)}
                ${section('도장 불량','#16a34a','format_paint','lpaint-',paintDefects)}
                ${section('레이져 불량','#ef4444','crisis_alert','llaser-',laserDefects)}
            </div>
        </div>`;
    }


    function view(id) {
        _openInspectionDetail(id, 'view');
    }

    function edit(id) {
        _openInspectionDetail(id, 'edit');
    }

    function _packMetrics(d) {
        const good = Number(d && d.goodQty) || 0;
        const prev = Number(d && d.prevResidualQty) || 0;
        const unit = Number(d && d.packUnit) || 0;
        let boxes = Number(d && d.packBoxCount);
        if (!isFinite(boxes) || boxes < 0) boxes = 0;
        let packQty = Number(d && d.packQty) || 0;
        if (!packQty && unit > 0) packQty = unit * boxes;
        if (!boxes && unit > 0 && packQty > 0 && packQty % unit === 0) boxes = packQty / unit;
        const available = good + prev;
        const maxBoxes = unit > 0 ? Math.floor(available / unit) : 0;
        const overQty = Number(d && d.packVarianceQty);
        const over = (isFinite(overQty) && overQty > 0) ? overQty : Math.max(0, packQty - available);
        const residual = available - packQty;
        return {
            good: good, prev: prev, unit: unit, boxes: boxes, packQty: packQty,
            available: available, maxBoxes: maxBoxes, overQty: over, residual: residual
        };
    }

    /** 양품(+기존 잔량)으로 채울 수 있는 온전한 박스만 허용. 초과 포장·소수점 박스 저장 차단. */
    function _validatePackaging(data) {
        const m = _packMetrics(data);
        if (m.packQty <= 0 && m.boxes <= 0) return true;
        if (m.unit <= 0) {
            UIUtils.toast('박스당 수량을 입력하세요.', 'warning');
            const el = document.getElementById('liPackUnit');
            if (el) el.focus();
            return false;
        }
        const boxInput = document.getElementById('liPackBoxCount');
        const rawBoxes = boxInput ? Number(boxInput.value) : m.boxes;
        if (rawBoxes !== Math.floor(rawBoxes)) {
            UIUtils.toast('박스 수는 정수만 입력할 수 있습니다. (예: 3박스, 3.64 불가)', 'error');
            if (boxInput) boxInput.focus();
            return false;
        }
        if (m.packQty % m.unit !== 0) {
            UIUtils.toast(
                '포장 단위가 맞지 않습니다. 포장수량은 박스당 수량(' + UIUtils.formatNumber(m.unit) + ' EA)의 배수여야 합니다.',
                'error'
            );
            return false;
        }
        if (m.boxes > m.maxBoxes || m.overQty > 0) {
            const leftover = m.available - (m.maxBoxes * m.unit);
            UIUtils.toast(
                '포장 단위가 맞지 않습니다. 양품 '
                + UIUtils.formatNumber(m.good)
                + (m.prev > 0 ? ' + 잔량 사용 ' + UIUtils.formatNumber(m.prev) : ' (잔량 사용 없음)')
                + ' = ' + UIUtils.formatNumber(m.available) + ' EA ÷ 박스당 '
                + UIUtils.formatNumber(m.unit) + ' = 최대 '
                + UIUtils.formatNumber(m.maxBoxes) + '박스('
                + UIUtils.formatNumber(m.maxBoxes * m.unit) + ' EA), 잔량 '
                + UIUtils.formatNumber(leftover) + ' EA. 입력 박스 수 '
                + UIUtils.formatNumber(m.boxes) + '('
                + UIUtils.formatNumber(m.packQty) + ' EA)는 '
                + UIUtils.formatNumber(m.overQty) + ' EA 초과입니다.',
                'error'
            );
            const boxEl = document.getElementById('liPackBoxCount');
            if (boxEl) boxEl.focus();
            return false;
        }
        return true;
    }

    function _validateResidualUse(data) {
        const used = Math.max(0, parseInt(data && data.prevResidualQty, 10) || 0);
        const maxEl = document.getElementById('liResidualUseMax');
        const maxUse = maxEl ? (parseInt(maxEl.value || 0, 10) || 0) : used;
        if (used > maxUse) {
            UIUtils.toast(
                '잔량 사용 수량(' + UIUtils.formatNumber(used) + ' EA)이 보유 레이져잔량('
                + UIUtils.formatNumber(maxUse) + ' EA)을 초과합니다.',
                'error'
            );
            const el = document.getElementById('liPrevResidual');
            if (el) el.focus();
            return false;
        }
        return true;
    }

    async function _syncInspectionResidualOut(inspId, data) {
        if (!inspId) return;
        if (typeof LaserWipModule === 'undefined' || typeof LaserWipModule.syncInspectionResidualOut !== 'function') return;
        await LaserWipModule.syncInspectionResidualOut({
            inspectionId: inspId,
            workLogId: data.workLogId || '',
            carModel: data.carModel || '',
            partName: data.partName || '',
            color: data.color || '',
            qty: Number(data.prevResidualQty) || 0,
            date: data.date || '',
            note: '외관검사 포장 사용'
        });
        if (typeof LaserWipModule.refresh === 'function') {
            try { LaserWipModule.refresh(); } catch (e) { /* ignore */ }
        }
    }

    function _validateFailQty(data) {
        const inspBase = Number(data.inspBaseQty) || Number(data.inspQty) || 0;
        const failQty = Number(data.failQty) || 0;
        const defectTotal = Object.values(data.defectDetails || {})
            .reduce((sum, value) => sum + (Number(value) || 0), 0);

        if (failQty > inspBase) {
            UIUtils.toast(`불량수는 검사 기준(${UIUtils.formatNumber(inspBase)} EA)보다 클 수 없습니다.`, 'warning');
            const failEl = document.getElementById('liDefectQty');
            if (failEl) failEl.focus();
            return false;
        }
        if (defectTotal > inspBase) {
            UIUtils.toast(`불량 유형 합계는 검사 기준(${UIUtils.formatNumber(inspBase)} EA)보다 클 수 없습니다.`, 'warning');
            return false;
        }
        return true;
    }

    // ─ 저장 ──────────────────────────────────────────────────────────
    function _scalePaintLotsToQty(paintLots, newQty) {
        const lots = (Array.isArray(paintLots) ? paintLots : []).map(function(l) {
            return Object.assign({}, l);
        });
        if (!lots.length) return lots;
        const target = Math.max(0, Number(newQty) || 0);
        if (lots.length === 1) {
            lots[0].qty = target;
            return lots;
        }
        const lotSum = lots.reduce(function(s, l) { return s + (Number(l.qty) || 0); }, 0);
        if (lotSum <= 0) {
            lots[0].qty = target;
            return lots;
        }
        var allocated = 0;
        lots.forEach(function(l, idx) {
            if (idx === lots.length - 1) {
                l.qty = Math.max(0, target - allocated);
            } else {
                l.qty = Math.round((Number(l.qty) || 0) / lotSum * target);
                allocated += l.qty;
            }
        });
        return lots;
    }

    async function _syncWorkLogFromInspection(data, isPartial, existingId) {
        if (!data.workLogId) return null;
        const workRef = Storage.getById(DB.STORES.LASER_WORK_LOG, data.workLogId);
        if (!workRef) return null;

        const newWorkQty = Math.max(0, Number(data.workQty) || Number(workRef.quantity) || 0);
        const oldQty = Number(workRef.quantity) || 0;
        const qtyChanged = newWorkQty > 0 && newWorkQty !== oldQty;
        const loss = _getWorkLossTotal(workRef);
        const patch = {
            packUnit: data.packUnit || workRef.packUnit || 0,
            inspectionGoodQty: Number(data.goodQty) || 0,
            shippingEligibleQty: Number(data.packQty) || 0,
            laserResidualQty: Number(data.residualQty) || 0,
            laserResidualStatus: (Number(data.residualQty) || 0) > 0 ? '잔량' : '',
            // 이번 포장이 사용한 잔량(표시/호환). 실제 출고 차감은 검사별 잔량출고 기록.
            prevResidualQty: Number(data.prevResidualQty) || 0
        };

        if (qtyChanged) {
            patch.quantity = newWorkQty;
            patch.completedQty = Math.max(0, newWorkQty - loss);
            if (Array.isArray(workRef.paintLots) && workRef.paintLots.length) {
                patch.paintLots = _scalePaintLotsToQty(workRef.paintLots, newWorkQty);
            }
        }

        // ✓ 부분검사 진행 상태(작업일지에 누적 검사수량/남은수량 저장)
        let remainingQty = 0;
        if (isPartial) {
            const totalBase = _getInspBaseFromWork(qtyChanged ? Object.assign({}, workRef, patch) : workRef);
            // 기존 검사 건 수정 시, 이전에 이 건이 이미 반영한 수량만큼은 누적에서 빼고 새 값으로 대체(중복 가산 방지)
            let prevRoundQty = 0;
            if (existingId) {
                const prevRecord = Storage.getById(STORE, existingId);
                prevRoundQty = prevRecord ? (Number(prevRecord.inspQty) || 0) : 0;
            }
            const cumulativeInspectedQty = Math.max(0, (Number(workRef.inspectedQty) || 0) - prevRoundQty + (Number(data.inspQty) || 0));
            remainingQty = Math.max(0, totalBase - cumulativeInspectedQty);
            patch.inspectionStatus = remainingQty > 0 ? 'partial' : 'completed';
            patch.inspectedQty = cumulativeInspectedQty;
            patch.remainingQty = remainingQty;
            patch.lastInspectionDate = data.date || UIUtils.today();
        } else {
            patch.inspectionStatus = 'completed';
        }

        await Storage.update(DB.STORES.LASER_WORK_LOG, data.workLogId, Object.assign({}, workRef, patch));
        return { qtyChanged: qtyChanged, oldQty: oldQty, newQty: newWorkQty, isPartial: isPartial, remainingQty: remainingQty };
    }

    async function _saveInspection(existingId) {
        if (existingId && !_canEditInspection()) {
            UIUtils.toast('검사 이력 수정 권한이 없습니다. (레이져운영자·관리자만 가능)', 'warning');
            return;
        }
        const data = collectData();
        if (!data.inspQty || !data.partName) {
            UIUtils.toast('필수 항목(품명, 검사수량)을 입력하세요.', 'warning');
            return;
        }
        // 외관 검사자는 최소 1명 필수 (임시 저장은 제외)
        if (!Array.isArray(data.inspectors) || !data.inspectors.filter(Boolean).length) {
            UIUtils.toast('외관 검사자를 1명 이상 선택해 주세요.', 'warning');
            const firstInsp = document.getElementById('liInspector1');
            if (firstInsp) {
                try { firstInsp.focus(); firstInsp.style.borderColor = 'var(--accent-red)'; } catch (e) { /* ignore */ }
            }
            return;
        }
        if (!_validateFailQty(data)) return;
        if (!_validatePackaging(data)) return;
        if (!_validateResidualUse(data)) return;

        // ✓ 부분검사: 이번 회차 검사수량이 검사 대상 수량(검사 기준)을 넘지 않는지 확인
        const isPartial = _isPartialInspectionMode();
        const availableQty = _getInspBaseFromForm();
        if (isPartial && availableQty > 0 && data.inspQty > availableQty) {
            UIUtils.toast(`이번 검사수량(${UIUtils.formatNumber(data.inspQty)})이 검사 대상 수량(${UIUtils.formatNumber(availableQty)})을 초과할 수 없습니다.`, 'warning');
            return;
        }
        data.isPartial = isPartial;
        data.inspectionStatus = isPartial ? 'partial' : 'completed';

        // ── 잔량 FIFO 사용 유도 가드 ─────────────────────────────────────
        // 레이져 잔량이 남아 있는데 이번 포장에 하나도 사용하지 않았으면(0) 등록 전 한 번 더 확인한다.
        const _stockEl = document.getElementById('liResidualStockQty');
        const _savedResEl = document.getElementById('liPrevResidualSaved');
        const _liveResidual = (parseInt((_stockEl && _stockEl.value) || 0, 10) || 0)
            + (parseInt((_savedResEl && _savedResEl.value) || 0, 10) || 0);
        const _usedResidual = Number(data.prevResidualQty) || 0;
        const _didPack = (Number(data.packQty) || 0) > 0 || (Number(data.packBoxCount) || 0) > 0;
        if (!existingId && _liveResidual > 0 && _usedResidual === 0 && _didPack) {
            UIUtils.confirm(
                '레이져 잔량 ' + UIUtils.formatNumber(_liveResidual) + ' EA가 남아 있는데 이번 포장에 잔량을 사용하지 않았습니다(0). '
                + 'FIFO 원칙상 기존 잔량을 먼저 소진해야 합니다. 잔량을 사용하지 않은 것이 맞습니까?',
                async function() { await _commitInspection(existingId, data, isPartial); },
                function() {
                    const el = document.getElementById('liPrevResidual');
                    if (el) { el.focus(); if (el.select) el.select(); }
                }
            );
            return;
        }

        await _commitInspection(existingId, data, isPartial);
    }

    async function _commitInspection(existingId, data, isPartial) {
        // 저장 버튼 연타 / FIFO 확인창 연타로 인한 중복 등록 방지
        if (_inspectionCommitInFlight) {
            UIUtils.toast('저장 처리 중입니다. 잠시만 기다려 주세요.', 'warning');
            return;
        }
        _inspectionCommitInFlight = true;
        try {
            return await _commitInspectionImpl(existingId, data, isPartial);
        } finally {
            _inspectionCommitInFlight = false;
        }
    }

    // 레이져 외관검사 수정 시, 해당 검사로 생성된 출하검사 대기 레코드를 갱신한다.
    // - 대기(미검사) 상태만 갱신하고, 이미 출하검사가 끝난 건은 경고만 띄운다.
    // - 대기가 없는데 포장수량이 새로 생긴 경우에만 신규 등록한다(중복 방지).
    async function _syncStandbyFromInspection(inspId, data) {
        if (!inspId) return;
        const workRef = data.workLogId ? Storage.getById(DB.STORES.LASER_WORK_LOG, data.workLogId) : null;
        const lot = _lotInfo(workRef || data);
        const packQty = Number(data.packQty) || 0;
        const packUnit = Number(data.packUnit)
            || (workRef && Number(workRef.packUnit))
            || _findProductPackUnit(data.carModel, data.partName, data.color) || 0;
        const isWip = typeof LaserWipModule !== 'undefined' &&
            LaserWipModule.isAfterLaserDrainProduct(data.carModel || '', data.partName || '');

        const linked = (Storage.getAll(DB.STORES.SHIPPING_STANDBY) || [])
            .filter(r => String(r.laserInspectionId || '') === String(inspId));

        if (!linked.length) {
            if (packQty > 0 && !isWip) {
                const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
                const prod = products.find(p => p.carModel === data.carModel && p.partName === data.partName && p.color === data.color)
                    || products.find(p => p.carModel === data.carModel && p.partName === data.partName);
                await Storage.add(DB.STORES.SHIPPING_STANDBY, {
                    date: data.date || UIUtils.today(),
                    source: 'laser_inspection',
                    laserInspectionId: inspId,
                    laserWorkId: data.workLogId || '',
                    carModel: data.carModel || '',
                    partName: data.partName || '',
                    color: data.color || '',
                    paintingDate: lot.paintDates.join(', '),
                    paintLot: lot.paintDates.join(', '),
                    lotNo: lot.injectionLots.join(', '),
                    injectionLot: lot.injectionLots.join(', '),
                    laserLot: lot.laserDate || data.date || '',
                    laserWorkDate: lot.laserDate || '',
                    inspectionQty: packQty,
                    goodQty: packQty,
                    packUnit: packUnit,
                    boxCount: Number(data.packBoxCount) || 0,
                    laserResidualQty: Number(data.residualQty) || 0,
                    customer: prod ? (prod.customer || '') : '',
                    status: '대기'
                });
                UIUtils.toast('포장수량이 생겨 출하검사 대기에 등록했습니다.', 'success');
            }
            return;
        }

        const done = linked.filter(r => r.status === '완료' && Number(r.goodQty || 0) !== packQty);
        const waiting = linked.filter(r => r.status !== '완료');

        if (packQty <= 0 || isWip) {
            for (const r of waiting) await Storage.remove(DB.STORES.SHIPPING_STANDBY, r.id);
            if (waiting.length) UIUtils.toast('포장수량이 0이 되어 출하검사 대기에서 제외했습니다.', 'warning');
            if (done.length) UIUtils.toast('이미 출하검사가 완료된 건이라 대기 정보는 그대로 둡니다.', 'warning');
            return;
        }

        for (const r of waiting) {
            await Storage.update(DB.STORES.SHIPPING_STANDBY, r.id, {
                date: data.date || r.date,
                carModel: data.carModel || r.carModel,
                partName: data.partName || r.partName,
                color: data.color || r.color,
                paintingDate: lot.paintDates.join(', '),
                paintLot: lot.paintDates.join(', '),
                lotNo: lot.injectionLots.join(', '),
                injectionLot: lot.injectionLots.join(', '),
                laserLot: lot.laserDate || data.date || r.laserLot || '',
                laserWorkDate: lot.laserDate || r.laserWorkDate || '',
                inspectionQty: packQty,
                goodQty: packQty,
                packUnit: packUnit,
                boxCount: Number(data.packBoxCount) || r.boxCount || 0,
                laserResidualQty: Number(data.residualQty) || 0
            });
        }
        if (waiting.length) UIUtils.toast('출하검사 대기 수량/LOT을 수정 내용으로 갱신했습니다.', 'success');
        if (done.length && !waiting.length) {
            UIUtils.toast('이미 출하검사가 완료된 건이라 대기 수량은 변경하지 않았습니다.', 'warning');
        }
    }

    async function _commitInspectionImpl(existingId, data, isPartial) {
        // 출하 쪽 동기화: 포장수량이 바뀌는데 이미 출하검사·입고된 건이면 아무것도 저장하지 않는다
        let shipSync = null;
        if (existingId && typeof ShippingReceiptModule !== 'undefined') {
            const prev = Storage.getById(STORE, existingId) || {};
            const isWip = typeof LaserWipModule !== 'undefined' &&
                LaserWipModule.isAfterLaserDrainProduct(data.carModel || '', data.partName || '');
            const qty = isWip ? 0 : (Number(data.packQty) || 0);
            const qtyChanged = (Number(data.packQty) || 0) !== (Number(prev.packQty) || 0);
            if (qtyChanged) {
                const blocked = ShippingReceiptModule.sourceBlockReason({ laserInspectionId: existingId });
                if (blocked) { UIUtils.toast(blocked, 'warning'); return; }
            }
            if (qtyChanged || data.date !== prev.date) shipSync = { qty, date: data.date };
        }

        // 외관검사 합계(양품+불량) ↔ 레이저 작업일지 작업수량 연동 + 부분검사 진행상태 반영
        let syncResult = null;
        try {
            syncResult = await _syncWorkLogFromInspection(data, isPartial, existingId);
        } catch (e) {
            console.error('[LaserInspection] work log sync failed:', e);
            UIUtils.toast('작업일지 수량 연동에 실패했습니다: ' + (e && e.message ? e.message : '오류'), 'error');
            return;
        }

        const partialMsg = (isPartial && syncResult)
            ? (syncResult.remainingQty > 0
                ? `부분검사 완료: 이번 회차 ${UIUtils.formatNumber(data.inspQty)} EA 검사, 남은 수량 ${UIUtils.formatNumber(syncResult.remainingQty)} EA (검사 대기 상태 유지)`
                : '부분검사로 전량 소진되어 검사 완료 처리되었습니다.')
            : null;

        let inspId = existingId || '';
        if (existingId) {
            // 등록 시점 레이져 잔량 스냅샷은 수정 시에도 원래 값을 유지한다.
            const _prevRec = Storage.getById(STORE, existingId);
            if (_prevRec && _prevRec.residualStockAtReg != null && _prevRec.residualStockAtReg !== '') {
                data.residualStockAtReg = _prevRec.residualStockAtReg;
            }
            await Storage.update(STORE, existingId, data);
            // 수정분을 이미 올라간 출하검사 대기에도 반영(중복 등록 없이 수량/LOT만 갱신)
            try {
                if (shipSync) await ShippingReceiptModule.syncSource({ laserInspectionId: existingId }, shipSync);
                await _syncStandbyFromInspection(existingId, data);
            } catch (e) {
                console.error('[LaserInspection] standby sync failed:', e);
                UIUtils.toast('검사는 수정됐지만 출하검사 대기 반영에 실패했습니다.', 'error');
            }
            UIUtils.toast(
                partialMsg || (syncResult && syncResult.qtyChanged
                    ? `수정되었습니다. 작업일지 수량 ${UIUtils.formatNumber(syncResult.oldQty)} → ${UIUtils.formatNumber(syncResult.newQty)} EA 반영`
                    : '수정되었습니다.'),
                'success'
            );
        } else {
            const added = await Storage.add(STORE, data);
            inspId = added && added.id ? added.id : '';
            UIUtils.toast(
                partialMsg || (syncResult && syncResult.qtyChanged
                    ? `검사 등록되었습니다. 작업일지 수량 ${UIUtils.formatNumber(syncResult.oldQty)} → ${UIUtils.formatNumber(syncResult.newQty)} EA 반영`
                    : '검사 등록되었습니다.'),
                'success'
            );

            // ── 출하검사 대기 자동 등록 ────────────────────────────────
            const _workRef = data.workLogId
                ? Storage.getById(DB.STORES.LASER_WORK_LOG, data.workLogId) : null;
            const _products = Storage.getAll(DB.STORES.PRODUCTS) || [];
            const _prod = _products.find(p =>
                p.carModel === data.carModel && p.partName === data.partName && p.color === data.color)
                || _products.find(p => p.carModel === data.carModel && p.partName === data.partName);

            const _lot = _lotInfo(_workRef || data);
            const _paintingDate = _lot.paintDates.join(', ');
            const _lotNo = _lot.injectionLots.join(', ');
            const _laserLot = _lot.laserDate || data.date || '';
            const _packUnit  = data.packUnit || ((_workRef && _workRef.packUnit) || _findProductPackUnit(data.carModel, data.partName, data.color));
            const _packQty   = data.packQty || 0;
            const _boxCount  = data.packBoxCount || 0;
            const _residualQty = data.residualQty || 0;

            // 레이져 후 도장(A/B) 공정이 있는 제품은 출하대기가 아닌 재공품(WIP)으로 남김
            const _isWipProduct = typeof LaserWipModule !== 'undefined' &&
                LaserWipModule.isAfterLaserDrainProduct(data.carModel || '', data.partName || '');

            // 동일 레이져 검사/작업 건이 이미 출하검사 대기에 올라가 있으면 재등록하지 않는다.
            const _sbAll = Storage.getAll(DB.STORES.SHIPPING_STANDBY) || [];
            const _sbDate = data.date || UIUtils.today();
            const _dupSb = _sbAll.find(r => {
                if (String(r.source || '') !== 'laser_inspection') return false;
                if (inspId && r.laserInspectionId) return String(r.laserInspectionId) === String(inspId);
                if (data.workLogId && r.laserWorkId && String(r.laserWorkId) === String(data.workLogId)) {
                    return Number(r.goodQty || 0) === Number(_packQty);
                }
                return String(r.date || '') === String(_sbDate)
                    && String(r.partName || '') === String(data.partName || '')
                    && String(r.color || '') === String(data.color || '')
                    && String(r.lotNo || '') === String(_lotNo || '')
                    && Number(r.goodQty || 0) === Number(_packQty);
            });

            if (_packQty > 0 && !_isWipProduct && _dupSb) {
                UIUtils.toast('이미 출하검사 대기에 등록된 건입니다. 중복 등록을 건너뜁니다.', 'warning');
            } else if (_packQty > 0 && !_isWipProduct) {
                await Storage.add(DB.STORES.SHIPPING_STANDBY, {
                    date         : data.date || UIUtils.today(),
                    source       : 'laser_inspection',
                    laserInspectionId: inspId || '',
                    laserWorkId  : data.workLogId || '',
                    carModel     : data.carModel     || '',
                    partName     : data.partName     || '',
                    color        : data.color        || '',
                    paintingDate : _paintingDate,
                    paintLot     : _paintingDate,
                    lotNo        : _lotNo,
                    injectionLot : _lotNo,
                    laserLot     : _laserLot,
                    laserWorkDate: _lot.laserDate || '',
                    inspectionQty: _packQty,
                    goodQty      : _packQty,
                    packUnit     : _packUnit,
                    boxCount     : _boxCount,
                    laserResidualQty: _residualQty,
                    customer     : _prod ? (_prod.customer || '') : '',
                    status       : '대기'
                });
            }
        }
        try {
            await _syncInspectionResidualOut(inspId, data);
        } catch (e) {
            console.error('[LaserInspection] residual out sync failed:', e);
            UIUtils.toast('검사는 저장됐지만 레이져 잔량 출고 반영에 실패했습니다: ' + (e && e.message ? e.message : '오류'), 'error');
        }
        // 검사 저장(부분검사 포함) 완료 시 임시 저장 내용은 정리
        if (data.workLogId) await _clearInspectionDraft(data.workLogId, true);
        _closeModal();
        renderStandby();
        search();
        if (typeof LaserWorkModule !== 'undefined' && LaserWorkModule.search) {
            try { LaserWorkModule.search(); } catch (e) { /* ignore */ }
        }
    }

    // ─ 데이터 수집 ───────────────────────────────────────────────────
    function collectData() {
        const goodQty   = parseInt(document.getElementById('liGoodQty')?.value || 0, 10) || 0;
        const failQty   = parseInt(document.getElementById('liDefectQty')?.value || 0, 10) || 0;
        const inspBaseQty = _getInspBaseFromForm();
        const inspQty   = Math.max(0, goodQty + failQty);
        const workQty   = parseInt(document.getElementById('liWorkQty')?.value || 0, 10) || 0;
        const inspQtyEl = document.getElementById('liInspQty');
        if (inspQtyEl) inspQtyEl.value = inspQty;

        const defectDetails = {};
        document.querySelectorAll('[id^="linj-"],[id^="lpaint-"],[id^="llaser-"]').forEach(el => {
            const val = parseInt(el.value || 0);
            if (val > 0) defectDetails[el.dataset.defectName] = val;
        });

        const carModelEl = document.getElementById('liCarModel');
        const partNameEl = document.getElementById('liPartName');
        let   prevResidualQty = parseInt(document.getElementById('liPrevResidual')?.value || 0);
        const packUnit        = parseInt(document.getElementById('liPackUnit')?.value || 0);
        const packBoxCount    = parseInt(document.getElementById('liPackBoxCount')?.value || 0);
        const packQty         = packUnit * packBoxCount;
        // 포장을 하나도 안 했으면 기존 잔량은 소진되지 않는다 (유령 소진 → 미차감 누적 방지).
        if (!(packQty > 0)) prevResidualQty = 0;
        const available       = prevResidualQty + goodQty;
        const residualQty     = available - packQty;
        const packVarianceQty = Math.max(0, packQty - available);
        // 등록 시점의 "현재 레이져 잔량 재고" 스냅샷 — 수정 화면에서 이 값을 그대로 보여줘
        // 방금 등록한 잔량이 이미 더해진 값이 표시되는 문제를 막는다. (저장 측에서 수정 시 보존)
        const residualStockAtReg = parseInt(document.getElementById('liResidualStockQty')?.value || 0, 10) || 0;
        return {
            date               : document.getElementById('liDate')?.value || UIUtils.today(),
            carModel           : carModelEl ? carModelEl.value : _liCarModel,
            partName           : partNameEl ? partNameEl.value : _liPartName,
            color              : _liColor,
            workLogId          : _liWorkId || '',
            inspectionStartTime: document.getElementById('liStartTime')?.value || '',
            inspectionEndTime  : document.getElementById('liEndTime')?.value   || '',
            inspQty, goodQty, failQty, workQty, inspBaseQty,
            failRate           : inspQty > 0 ? (failQty / inspQty * 100) : 0,
            defectDetails,
            inspectors         : _collectInspectors(),
            prevResidualQty, packUnit, packBoxCount, packQty, residualQty: Math.max(0, residualQty), packVarianceQty,
            residualStockAtReg
        };
    }

    function onCarModelChange(prevPart = '') {
        const carEl = document.getElementById('liCarModel');
        if (!carEl) return;
        const partSelect = document.getElementById('liPartName');
        if (!partSelect) return;
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        partSelect.innerHTML = '<option value="">-- 품명 선택 --</option>' +
            [...new Set(products.filter(p => p.carModel === carEl.value).map(p => p.partName))].sort()
            .map(p => `<option value="${p}" ${p === prevPart ? 'selected' : ''}>${p}</option>`).join('');
    }

    // ─ 계산 헬퍼 ─────────────────────────────────────────────────────
    function _updateDefectTotal() {
        _recalcInspQuantities();
    }

    function _updateDefectQty() {
        if (document.getElementById('liWorkQty')) {
            _recalcInspQuantities();
            return;
        }
        const g = parseInt(document.getElementById('liGoodQty')?.value || 0, 10) || 0;
        const f = parseInt(document.getElementById('liDefectQty')?.value || 0, 10) || 0;
        const tEl = document.getElementById('liTotalQty');
        if (tEl) tEl.value = g + f;
        const inspQtyEl = document.getElementById('liInspQty');
        if (inspQtyEl) inspQtyEl.value = g + f;
        _updatePackagingCalc();
    }

    function _updateGoodQty() {
        _recalcInspQuantities();
    }

    function _getPrevResidualQty(carModel, partName, color, excludeId) {
        // 1순위: 레이져 후 잔량 재고 현황 (레이져잔량) — 0도 유효값
        // (이전: >0 일 때만 사용 → 리셋 미로드/일시 0이면 직전 검사 120으로 폴백하는 버그)
        if (typeof LaserWipModule !== 'undefined' && typeof LaserWipModule.getResidualQty === 'function') {
            const resetsReady = typeof LaserWipModule.isResidualHistoryResetsLoaded !== 'function'
                || LaserWipModule.isResidualHistoryResetsLoaded();
            const laserResidual = Math.max(0, Number(LaserWipModule.getResidualQty(carModel, partName, color)) || 0);
            if (resetsReady) return laserResidual;
            if (laserResidual > 0) return laserResidual;
        }
        // 2순위: 직전 외관검사의 신규 잔량 (폴백 — WIP 모듈/리셋 미준비 시만)
        const all = Storage.getAll(STORE) || [];
        const match = all
            .filter(i => i.carModel === carModel && i.partName === partName &&
                         (!color || !i.color || i.color === color) &&
                         i.id !== excludeId && typeof i.residualQty === 'number')
            .sort((a, b) => (b.date || '').localeCompare(a.date || '') ||
                            (b.inspectionStartTime || '').localeCompare(a.inspectionStartTime || ''));
        return match.length ? (Number(match[0].residualQty) || 0) : 0;
    }

    async function _resolvePrevResidualQty(carModel, partName, color, excludeId) {
        if (typeof LaserWipModule !== 'undefined' && typeof LaserWipModule.getResidualQtyAsync === 'function') {
            try {
                return Math.max(0, Number(await LaserWipModule.getResidualQtyAsync(carModel, partName, color)) || 0);
            } catch (e) {
                console.warn('[LaserInspection] getResidualQtyAsync 실패, 동기 폴백:', e);
            }
        }
        if (typeof LaserWipModule !== 'undefined' && typeof LaserWipModule.ensureResidualReady === 'function') {
            try { await LaserWipModule.ensureResidualReady(); } catch (e) { /* ignore */ }
        }
        return _getPrevResidualQty(carModel, partName, color, excludeId);
    }

    function _setPrevResidualInput(qty) {
        const el = document.getElementById('liPrevResidual');
        if (!el) return;
        el.value = Math.max(0, Number(qty) || 0);
        if (typeof _updatePackagingCalc === 'function') _updatePackagingCalc();
    }

    function _setLiveResidualHint(qty) {
        const wrap = document.getElementById('liLiveResidualHint');
        const el = document.getElementById('liLiveResidualHintQty');
        const holdEl = document.getElementById('liResidualHoldDisp');
        const stockEl = document.getElementById('liResidualStockQty');
        const maxEl = document.getElementById('liResidualUseMax');
        const savedEl = document.getElementById('liPrevResidualSaved');
        const n = Math.max(0, Number(qty) || 0);
        if (el) el.textContent = UIUtils.formatNumber(n);
        if (holdEl) holdEl.textContent = UIUtils.formatNumber(n);
        if (stockEl) stockEl.value = String(n);
        const saved = parseInt(savedEl?.value || 0, 10) || 0;
        if (maxEl) maxEl.value = String(n + saved);
        if (wrap) wrap.style.display = (n + saved) > 0 ? 'flex' : 'none';
        const useAllEl = document.getElementById('liResidualUseAll');
        if (useAllEl && useAllEl.checked) {
            const pv = document.getElementById('liPrevResidual');
            if (pv) pv.value = String(n + saved);
        }
        if (typeof _updatePackagingCalc === 'function') _updatePackagingCalc();
    }

    function _syncPrevResidualShown() {
        const shown = document.getElementById('liPrevResidualShown');
        if (!shown) return;
        const n = parseInt(document.getElementById('liPrevResidual')?.value || 0, 10) || 0;
        shown.textContent = UIUtils.formatNumber(n) + ' EA';
        shown.style.color = n > 0 ? 'var(--accent-orange)' : 'var(--text-muted)';
    }

    // 레이져 → 도장-B 재공품(T1XX LENS/PARK 등): 포장 공정이 없어 레이져 잔량이 발생하지 않는다.
    function _isNoPackProduct(carModel, partName) {
        try {
            return typeof LaserWipModule !== 'undefined'
                && typeof LaserWipModule.isResidualExemptProduct === 'function'
                && LaserWipModule.isResidualExemptProduct(carModel, partName);
        } catch (e) { return false; }
    }

    function _buildNoPackNoticeCard() {
        return `
        <div class="card">
            <div class="card-body" style="padding:12px 14px;">
                <h5 style="margin:0 0 8px 0;font-size:0.85rem;color:var(--text-primary);display:flex;align-items:center;gap:5px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;color:var(--accent-blue);">conveyor_belt</span>
                    포장 없음 · 도장-B 재공품
                </h5>
                <div style="font-size:0.8rem;color:var(--text-secondary);line-height:1.5;">
                    이 제품은 레이져 후 <strong>도장-B 공정으로 넘어가는 재공품</strong>입니다.
                    포장·레이져 잔량이 발생하지 않으며, 검사 양품 수량이 그대로 재공품으로 반영됩니다.
                </div>
            </div>
        </div>`;
    }

    function _buildPackagingCard(d = {}, prevResQty = 0, packUnitDef = 0, initGoodQty = 0, opts = {}) {
        opts = opts || {};
        const hasSavedPrev = d && d.prevResidualQty !== undefined && d.prevResidualQty !== null && d.prevResidualQty !== '';
        const prevRes = hasSavedPrev ? (Number(d.prevResidualQty) || 0) : (Number(prevResQty) || 0);
        const packUnit = d.packUnit !== undefined && d.packUnit !== null && d.packUnit !== ''
            ? Number(d.packUnit)
            : Number(packUnitDef) || 0;
        const goodHint = Number(d.goodQty) || initGoodQty;
        // 박스 수: 저장값 우선. 신규는 양품÷박스단위 (기존 잔량은 사용자가 입력한 뒤에만 합산)
        const boxCount = d.packBoxCount !== undefined && d.packBoxCount !== null && d.packBoxCount !== ''
            ? Number(d.packBoxCount)
            : (packUnit > 0 ? Math.floor((prevRes + goodHint) / packUnit) : 0);
        const packQty  = Number(d.packQty) || packUnit * boxCount;
        const newResid = prevRes + goodHint - packQty;
        const liveResidual = opts.liveResidual != null ? Math.max(0, Number(opts.liveResidual) || 0) : 0;
        // opts.residualIsRegSnapshot: 수정/보기 화면. liveResidual 이 "이 검사 등록 시점의 잔량"이므로
        // 이미 이 검사가 쓴 양(savedUse)을 되더할 필요가 없다. 최대치 = 등록 시점 잔량 그대로.
        const regSnapshot = !!opts.residualIsRegSnapshot;
        const savedUse = regSnapshot ? 0 : (hasSavedPrev ? prevRes : 0);
        const useMax = liveResidual + savedUse;
        const afterUse = liveResidual + savedUse - prevRes;
        const totalAvail = liveResidual + savedUse;
        const liveHintHtml = `
            <div id="liLiveResidualHint" style="${totalAvail > 0 ? 'display:flex' : 'display:none'};flex-direction:column;gap:8px;margin-bottom:10px;padding:11px 13px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.45);font-size:0.8rem;line-height:1.5;color:var(--text-primary);">
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                    <span class="material-symbols-outlined" style="font-size:20px;color:var(--accent-orange);flex-shrink:0;">inventory_2</span>
                    <div style="flex:1 1 auto;min-width:11em;">
                        <div style="font-size:0.72rem;color:var(--text-muted);font-weight:700;">현재 레이져 잔량 재고 · FIFO (먼저 소진)</div>
                        <div>
                            <strong id="liResidualHoldDisp" style="font-size:1.4rem;color:var(--accent-orange);font-variant-numeric:tabular-nums;">${UIUtils.formatNumber(liveResidual)}</strong>
                            <span style="font-size:0.78rem;color:var(--text-muted);">EA</span>
                            <span style="display:none;" id="liLiveResidualHintQty">${UIUtils.formatNumber(liveResidual)}</span>
                        </div>
                    </div>
                    <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.85rem;font-weight:800;white-space:nowrap;cursor:pointer;padding:6px 10px;border:1px solid rgba(245,158,11,0.55);border-radius:6px;background:var(--bg-primary,#fff);">
                        <input type="checkbox" id="liResidualUseAll" onchange="LaserInspectionModule._toggleResidualUseAll(this.checked)">
                        잔량 전체 사용
                    </label>
                </div>
                <div style="font-size:0.78rem;">
                    기존 잔량을 <strong>이번 포장에 먼저 사용</strong>해야 합니다. 아래 <strong>'이번 사용할 잔량'</strong>에 입력한 수량만큼 레이져 잔량에서 <strong>출고</strong>됩니다.
                </div>
            </div>
            <input type="hidden" id="liResidualStockQty" value="${liveResidual}">
            <input type="hidden" id="liResidualUseMax" value="${useMax}">
            <input type="hidden" id="liPrevResidualSaved" value="${savedUse}">`;
        return `
        <div class="card">
            <div class="card-body" style="padding:12px 14px;">
                <h5 style="margin:0 0 10px 0;font-size:0.85rem;color:var(--text-primary);display:flex;align-items:center;gap:5px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;color:var(--accent-blue);">inventory_2</span>
                    포장
                </h5>
                ${liveHintHtml}
                <div style="display:grid;grid-template-columns:minmax(16em,1.6fr) minmax(8em,1fr) minmax(8em,1fr);gap:10px;margin-bottom:8px;align-items:end;">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">이번 사용할 잔량 <span style="font-weight:400;color:var(--text-muted);font-size:0.65rem;">(최대 <span id="liResidualMaxLabel">${UIUtils.formatNumber(useMax)}</span> EA)</span></label>
                        <div style="display:flex;align-items:center;gap:8px;">
                            <input type="number" class="form-input" id="liPrevResidual" value="${prevRes}" min="0" max="${useMax}" step="1"
                                style="text-align:right;font-weight:700;font-size:1.05rem;padding:7px 10px;min-width:8em;flex:1 1 auto;"
                                oninput="LaserInspectionModule._autoBoxCount()">
                            <span id="liPrevResidualShown" style="flex:0 0 auto;font-weight:800;font-size:1.05rem;white-space:nowrap;font-variant-numeric:tabular-nums;color:${prevRes > 0 ? 'var(--accent-orange)' : 'var(--text-muted)'};">${UIUtils.formatNumber(prevRes)} EA</span>
                        </div>
                        <div style="margin-top:4px;font-size:0.72rem;color:var(--text-muted);">사용 후 남을 잔량 <strong id="liResidualAfterUseDisp" style="color:${afterUse < 0 ? 'var(--accent-red)' : 'var(--accent-orange)'};font-variant-numeric:tabular-nums;">${UIUtils.formatNumber(afterUse)} EA</strong></div>
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">박스당 수량</label>
                        <input type="number" class="form-input" id="liPackUnit" value="${packUnit || ''}" min="1" step="1" placeholder="-"
                            style="text-align:right;font-weight:600;font-size:0.95rem;padding:7px 10px;min-width:6em;"
                            oninput="LaserInspectionModule._autoBoxCount()">
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.72rem;">박스 수 <span style="font-weight:400;color:var(--text-muted);font-size:0.68rem;">(정수, 조정 가능)</span></label>
                        <input type="number" class="form-input" id="liPackBoxCount" value="${boxCount || 0}" min="0" step="1" placeholder="0"
                            style="text-align:right;font-weight:700;font-size:1.05rem;padding:7px 10px;min-width:6em;"
                            oninput="LaserInspectionModule._updatePackagingCalc()">
                    </div>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;background:var(--bg-secondary);border-radius:6px;padding:10px 8px;">
                    <div style="text-align:center;">
                        <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:2px;">포장수량</div>
                        <div id="liPackQtyDisp" style="font-weight:700;font-size:1.15rem;color:var(--accent-blue);font-variant-numeric:tabular-nums;">${UIUtils.formatNumber(packQty)}</div>
                        <div style="font-size:0.65rem;color:var(--text-muted);">EA</div>
                    </div>
                    <div style="text-align:center;">
                        <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:2px;">신규 잔량</div>
                        <div id="liNewResidDisp" style="font-weight:700;font-size:1.15rem;font-variant-numeric:tabular-nums;color:${newResid < 0 ? 'var(--accent-red)' : 'var(--accent-orange)'};">${newResid < 0 ? '-' : UIUtils.formatNumber(newResid)}</div>
                        <div style="font-size:0.65rem;color:var(--text-muted);">EA</div>
                    </div>
                    <div style="text-align:center;">
                        <div style="font-size:0.68rem;color:var(--text-muted);margin-bottom:2px;">오차 수량</div>
                        <div id="liPackVarDisp" style="font-weight:700;font-size:1.15rem;font-variant-numeric:tabular-nums;color:${newResid < 0 ? 'var(--accent-red)' : 'var(--text-muted)'};">${newResid < 0 ? '+' + UIUtils.formatNumber(-newResid) : '-'}</div>
                        <div style="font-size:0.65rem;color:var(--text-muted);">EA</div>
                    </div>
                </div>
                <div id="liPackErr" style="display:none;margin-top:8px;padding:7px 10px;border-radius:6px;border:1px solid rgba(220,38,38,.35);background:rgba(220,38,38,.07);font-size:0.75rem;color:#b91c1c;line-height:1.45;"></div>
            </div>
        </div>`;
    }

    function _toggleResidualUseAll(checked) {
        const pv = document.getElementById('liPrevResidual');
        const maxEl = document.getElementById('liResidualUseMax');
        if (!pv) return;
        if (checked) {
            const max = maxEl ? (parseInt(maxEl.value || 0, 10) || 0) : 0;
            pv.value = String(max);
            pv.readOnly = true;
            pv.style.opacity = '0.7';
        } else {
            pv.readOnly = false;
            pv.style.opacity = '';
        }
        _autoBoxCount();
    }

    function _autoBoxCount() {
        const useAllEl = document.getElementById('liResidualUseAll');
        if (useAllEl && useAllEl.checked) {
            const maxEl = document.getElementById('liResidualUseMax');
            const pv = document.getElementById('liPrevResidual');
            if (pv && maxEl) pv.value = String(parseInt(maxEl.value || 0, 10) || 0);
        }
        const prevRes  = parseInt(document.getElementById('liPrevResidual')?.value || 0, 10) || 0;
        const packUnit = parseInt(document.getElementById('liPackUnit')?.value || 0, 10) || 0;
        const goodQty  = parseInt(document.getElementById('liGoodQty')?.value || 0, 10) || 0;
        const boxCountEl = document.getElementById('liPackBoxCount');
        if (boxCountEl && packUnit > 0) {
            boxCountEl.value = Math.floor((prevRes + goodQty) / packUnit);
        }
        _updatePackagingCalc();
    }

    function _updatePackagingCalc() {
        _syncPrevResidualShown();
        const prevRes  = parseInt(document.getElementById('liPrevResidual')?.value || 0, 10) || 0;
        const stockQty = parseInt(document.getElementById('liResidualStockQty')?.value || 0, 10) || 0;
        const savedUse = parseInt(document.getElementById('liPrevResidualSaved')?.value || 0, 10) || 0;
        const afterUse = stockQty + savedUse - prevRes;
        const afterEl = document.getElementById('liResidualAfterUseDisp');
        if (afterEl) {
            afterEl.textContent = UIUtils.formatNumber(afterUse) + ' EA';
            afterEl.style.color = afterUse < 0 ? 'var(--accent-red)' : 'var(--accent-orange)';
        }
        const maxLabel = document.getElementById('liResidualMaxLabel');
        const maxEl = document.getElementById('liResidualUseMax');
        if (maxLabel && maxEl) maxLabel.textContent = UIUtils.formatNumber(parseInt(maxEl.value || 0, 10) || 0);
        const packUnit = parseInt(document.getElementById('liPackUnit')?.value || 0, 10) || 0;
        const boxCount = parseInt(document.getElementById('liPackBoxCount')?.value || 0, 10) || 0;
        const goodQty  = parseInt(document.getElementById('liGoodQty')?.value || 0, 10) || 0;
        const packQty  = packUnit * boxCount;
        const available = prevRes + goodQty;
        const newResid = available - packQty;
        const maxBoxes = packUnit > 0 ? Math.floor(available / packUnit) : 0;
        const leftover = available - (maxBoxes * packUnit);
        const overQty  = Math.max(0, packQty - available);
        const packDisp  = document.getElementById('liPackQtyDisp');
        const residDisp = document.getElementById('liNewResidDisp');
        const varDisp   = document.getElementById('liPackVarDisp');
        const errEl     = document.getElementById('liPackErr');
        if (packDisp) packDisp.textContent = UIUtils.formatNumber(packQty);
        if (residDisp) {
            residDisp.textContent = newResid < 0 ? '-' : UIUtils.formatNumber(newResid);
            residDisp.style.color = newResid < 0 ? 'var(--accent-red)' : 'var(--accent-orange)';
        }
        if (varDisp) {
            varDisp.textContent = overQty > 0 ? '+' + UIUtils.formatNumber(overQty) : '-';
            varDisp.style.color = overQty > 0 ? 'var(--accent-red)' : 'var(--text-muted)';
        }
        if (errEl) {
            const invalid = (boxCount > 0 || packQty > 0) && packUnit > 0 && (boxCount > maxBoxes || overQty > 0);
            if (invalid) {
                errEl.style.display = '';
                errEl.textContent = '포장 단위 불일치 — 양품 '
                    + UIUtils.formatNumber(goodQty)
                    + (prevRes > 0 ? ' + 잔량 사용 ' + UIUtils.formatNumber(prevRes) : ' (잔량 사용 없음)')
                    + ' = ' + UIUtils.formatNumber(available) + ' ÷ '
                    + UIUtils.formatNumber(packUnit) + ' = 최대 '
                    + UIUtils.formatNumber(maxBoxes) + '박스('
                    + UIUtils.formatNumber(maxBoxes * packUnit) + ' EA), 잔량 '
                    + UIUtils.formatNumber(leftover) + ' EA. 지금은 '
                    + UIUtils.formatNumber(boxCount) + '박스('
                    + UIUtils.formatNumber(packQty) + ' EA)로 '
                    + UIUtils.formatNumber(overQty) + ' EA 초과입니다.';
            } else {
                errEl.style.display = 'none';
                errEl.textContent = '';
            }
        }
    }

    function _calculateInspectionTime() {
        const s = document.getElementById('liStartTime');
        const e = document.getElementById('liEndTime');
        const d = document.getElementById('liDuration');
        if (!s||!e||!d) return;
        if (!s.value||!e.value) { d.value=''; return; }
        const toMin = t => { const [h,m]=t.split(':').map(Number); return h*60+m; };
        let dur = toMin(e.value) - toMin(s.value);
        if (dur < 0) dur += 1440;
        d.value = `${dur}분`;
    }

    function _viewText(value) {
        const text = String(value == null ? '' : value).trim();
        if (!text) return '<span style="color:var(--text-muted);">-</span>';
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
            .replace(/\n/g, '<br>');
    }

    function _viewImages(defect) {
        const images = Array.isArray(defect.exampleImages)
            ? defect.exampleImages
            : (defect.exampleImage ? [defect.exampleImage] : []);
        if (!images.length) return '<div style="color:var(--text-muted);font-size:0.86rem;">등록된 예시 사진이 없습니다.</div>';
        return `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;">
            ${images.map((src, i) => `
                <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;background:var(--bg-secondary);">
                    <img src="${src}" alt="불량 예시 ${i + 1}" style="width:100%;height:130px;object-fit:contain;background:#fff;display:block;">
                    <div style="padding:4px 8px;font-size:0.76rem;color:var(--text-muted);">예시 ${i + 1}</div>
                </div>`).join('')}
        </div>`;
    }

    function _showDefectViewOverlay(bodyHtml) {
        document.getElementById('liDefectViewOverlay')?.remove();
        const overlay = document.createElement('div');
        overlay.id = 'liDefectViewOverlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.38);z-index:99999;display:flex;align-items:center;justify-content:center;padding:24px;';
        overlay.innerHTML = `
            <div style="width:min(820px,96vw);max-height:88vh;display:flex;flex-direction:column;background:#fff;border-radius:12px;box-shadow:0 24px 80px rgba(15,23,42,0.35);overflow:hidden;">
                <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid var(--border-color);">
                    <h3 style="margin:0;font-size:1.05rem;font-weight:800;">불량 유형 보기</h3>
                    <button type="button" onclick="LaserInspectionModule.closeDefectTypeView()" style="border:none;background:transparent;cursor:pointer;color:var(--text-muted);padding:4px;">
                        <span class="material-symbols-outlined">close</span>
                    </button>
                </div>
                <div style="padding:16px 18px;overflow:auto;">${bodyHtml}</div>
                <div style="padding:12px 18px;border-top:1px solid var(--border-color);display:flex;justify-content:flex-end;">
                    <button class="btn btn-secondary" onclick="LaserInspectionModule.closeDefectTypeView()">닫기</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
    }

    function closeDefectTypeView() {
        document.getElementById('liDefectViewOverlay')?.remove();
    }

    async function showDefectTypeView(id) {
        // 불량 예시 사진은 목록(lite)에 없으므로 볼 때 받는다.
        if (Storage.ensurePhotos) await Storage.ensurePhotos(DB.STORES.DEFECT_TYPES);
        const defect =(Storage.getAll(DB.STORES.DEFECT_TYPES) || []).find(d => d && d.id === id);
        if (!defect) {
            UIUtils.toast('불량유형 정보를 찾을 수 없습니다.', 'warning');
            return;
        }
        const typeLabel = {
            injection: '사출 불량',
            painting: '도장 불량',
            laser: '레이져 불량',
            printing: '인쇄 불량',
            plating: '도금 불량'
        }[defect.type || 'injection'] || '불량 유형';
        const causes = defect.causes || {};
        _showDefectViewOverlay(`
            <div style="display:flex;flex-direction:column;gap:14px;">
                <div style="display:flex;align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-secondary);">
                    <span class="material-symbols-outlined" style="font-size:20px;color:var(--accent-blue);">search</span>
                    <div>
                        <div style="font-size:0.78rem;color:var(--text-muted);">${typeLabel}</div>
                        <div style="font-size:1.05rem;font-weight:800;color:var(--text-primary);">${_viewText(defect.name)}</div>
                    </div>
                </div>
                <div>
                    <div class="form-label">설명</div>
                    <div style="padding:10px 12px;border:1px solid var(--border-color);border-radius:8px;background:#fff;line-height:1.45;">${_viewText(defect.description)}</div>
                </div>
                <div>
                    <div class="form-label">예시 사진</div>
                    ${_viewImages(defect)}
                </div>
                <div>
                    <div class="form-label">4M 불량 원인</div>
                    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;">
                        <div style="padding:10px;border:1px solid var(--border-color);border-radius:8px;"><strong style="color:#2563eb;">Machine (기계/설비)</strong><div style="margin-top:6px;line-height:1.45;">${_viewText(causes.machine || defect.machineCause)}</div></div>
                        <div style="padding:10px;border:1px solid var(--border-color);border-radius:8px;"><strong style="color:#d97706;">Material (재료)</strong><div style="margin-top:6px;line-height:1.45;">${_viewText(causes.material || defect.materialCause)}</div></div>
                        <div style="padding:10px;border:1px solid var(--border-color);border-radius:8px;"><strong style="color:#7c3aed;">Method (방법)</strong><div style="margin-top:6px;line-height:1.45;">${_viewText(causes.method || defect.methodCause)}</div></div>
                        <div style="padding:10px;border:1px solid var(--border-color);border-radius:8px;"><strong style="color:#16a34a;">Man (작업자)</strong><div style="margin-top:6px;line-height:1.45;">${_viewText(causes.man || defect.manCause)}</div></div>
                    </div>
                </div>
                <div>
                    <div class="form-label">조치 방법</div>
                    <div style="padding:10px 12px;border:1px solid var(--border-color);border-radius:8px;background:#fff;line-height:1.45;">${_viewText(defect.countermeasure || defect.actionMethod)}</div>
                </div>
            </div>
        `);
    }

    // ─ 숫자 키패드 ───────────────────────────────────────────────────

    function remove(id) {
        if (!_canEditInspection()) {
            UIUtils.toast('검사 이력 삭제 권한이 없습니다. (레이져운영자·관리자만 가능)', 'warning');
            return;
        }
        UIUtils.confirm('해당 검사 기록을 삭제하시겠습니까?', async () => {
            const rec = Storage.getById(STORE, id);
            if (typeof ShippingReceiptModule !== 'undefined') {
                const src = { laserInspectionId: id };
                const blocked = ShippingReceiptModule.sourceBlockReason(src);
                if (blocked) { UIUtils.toast(blocked, 'warning'); return; }
                await ShippingReceiptModule.releaseSource(src);
            }
            try {
                if (rec && typeof LaserWipModule !== 'undefined' && typeof LaserWipModule.syncInspectionResidualOut === 'function') {
                    await LaserWipModule.syncInspectionResidualOut({
                        inspectionId: id,
                        workLogId: rec.workLogId || '',
                        carModel: rec.carModel || '',
                        partName: rec.partName || '',
                        color: rec.color || '',
                        qty: 0,
                        date: rec.date || '',
                        note: '외관검사 삭제 — 잔량 출고 취소'
                    });
                }
            } catch (e) {
                console.error('[LaserInspection] residual out cancel failed:', e);
            }
            await Storage.remove(STORE, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            renderStandby();
            search();
        });
    }

    // 검사 대기 항목(레이져 작업 기록) 삭제 요청 — 사유 입력 모달 표시 (관리자 전용)
    function _deleteStandbyWork(workId) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning');
            return false;
        }
        const work = Storage.getById(DB.STORES.LASER_WORK_LOG, workId);
        if (!work) {
            UIUtils.toast('작업 기록을 찾을 수 없습니다.', 'error');
            return false;
        }
        if (getInspectedWorkIds().has(workId)) {
            UIUtils.toast('이미 검사가 등록된 작업입니다. 검사 이력에서 삭제하세요.', 'warning');
            return false;
        }

        const label = `${work.date || ''} / ${work.machine || '-'} / ${work.carModel || ''} ${work.partName || ''} / ${UIUtils.formatNumber(work.quantity || 0)}EA`;
        UIUtils.showModal(
            '<span class="material-symbols-outlined" style="vertical-align:middle;color:var(--accent-red);margin-right:4px;">delete_outline</span> 검사 대기 삭제',
            `
                <div style="padding:4px 0;">
                    <div style="display:flex;align-items:center;gap:10px;padding:14px;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;margin-bottom:16px;">
                        <span class="material-symbols-outlined" style="color:#ea580c;font-size:28px;">warning</span>
                        <div>
                            <div style="font-weight:700;margin-bottom:2px;">검사 대기 항목(레이져 작업 기록)을 삭제합니다.</div>
                            <div style="font-size:0.85rem;color:var(--text-secondary);">${label}</div>
                        </div>
                    </div>
                    <div class="form-group">
                        <label class="form-label">삭제 사유 <span style="color:var(--accent-red)">*</span></label>
                        <textarea class="form-input" id="laserStandbyDeleteReason" placeholder="삭제 사유를 입력하세요 (예: 중복 등록, 오입력, 계획 변경 등)" style="resize:vertical;min-height:80px;"></textarea>
                    </div>
                    <div style="font-size:0.82rem;color:var(--text-muted);margin-top:8px;">
                        <span class="material-symbols-outlined" style="font-size:14px;vertical-align:-2px;">info</span>
                        삭제 후 복구할 수 없으며, 삭제 이력이 기록됩니다.
                    </div>
                </div>
            `,
            `
                <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
                <button class="btn btn-danger" onclick="LaserInspectionModule._confirmDeleteStandbyWork('${workId}')">
                    <span class="material-symbols-outlined" style="vertical-align:middle;font-size:16px;">delete</span> 삭제
                </button>
            `,
            '520px'
        );

        setTimeout(() => {
            const el = document.getElementById('laserStandbyDeleteReason');
            if (el) el.focus();
        }, 100);
        return true;
    }

    // 검사 대기 삭제 확정 — 사유 검증 후 감사 로그 기록 + LASER_WORK_LOG 삭제
    async function _confirmDeleteStandbyWork(workId) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning');
            return false;
        }
        const reasonInput = document.getElementById('laserStandbyDeleteReason');
        const reason = reasonInput ? reasonInput.value.trim() : '';
        if (!reason) {
            UIUtils.toast('삭제 사유를 입력해주세요.', 'warning');
            if (reasonInput) reasonInput.focus();
            return false;
        }

        const work = Storage.getById(DB.STORES.LASER_WORK_LOG, workId);
        if (!work) {
            UIUtils.toast('작업 기록을 찾을 수 없습니다.', 'error');
            return false;
        }
        if (getInspectedWorkIds().has(workId)) {
            UIUtils.toast('이미 검사가 등록된 작업입니다. 검사 이력에서 삭제하세요.', 'warning');
            return false;
        }

        try {
            const user = _currentUser();
            const logEntry = {
                id: Storage.generateId(),
                type: 'laser_work',
                typeLabel: '레이저 작업(검사대기)',
                deletedAt: new Date().toISOString(),
                deletedBy: user ? (user.displayName || user.name || user.id || '알 수 없음') : '알 수 없음',
                reason: reason,
                originalId: workId,
                originalData: Object.assign({}, work),
                summary: `${work.date || ''} / ${work.machine || '-'} / ${work.carModel || ''} ${work.partName || ''} / ${UIUtils.formatNumber(work.quantity || 0)}EA`,
            };
            await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, logEntry);
            await Storage.remove(DB.STORES.LASER_WORK_LOG, workId);
            UIUtils.closeModal();
            UIUtils.toast('삭제 완료. 이력이 기록되었습니다.', 'success');
            renderStandby();
            return true;
        } catch (error) {
            console.error('[LaserInspectionModule] 검사 대기 삭제 오류:', error);
            UIUtils.toast('삭제 중 오류가 발생했습니다.', 'error');
            return false;
        }
    }

    return {
        render, openAddModal, openInspFromWork, search, renderStandby, onCarModelChange,
        onFilterCarModelChange, resetInspFilter, view, edit, remove,
        _deleteStandbyWork, _confirmDeleteStandbyWork,
        _closeModal, _saveInspection, _showDetail,
        showDefectTypeView, closeDefectTypeView,
        showNonconformStandardPage, showInspectionPage,
        focusNonconformStandardPasteZone, handleNonconformStandardPaste, printNonconformStandardPage,
        _updateDefectTotal, _updateDefectQty, _updateGoodQty, _calculateInspectionTime,
        _enableWorkQtyEdit, confirmWorkQtyEdit, cancelWorkQtyEdit, _previewWorkQtyEdit, _recalcInspQuantities,
        _updatePackagingCalc, _autoBoxCount, _toggleResidualUseAll,
        _addInspectorField, _syncInspectorOptions,
        _togglePartialInspection, _saveInspectionDraft, _clearInspectionDraft,
        goIncomingInspection,
        getIncomingRef: _incomingRefFor,
    };
})();


// ===================================================================
// 레이져 대기품 — 차종별 재공 재고 관리
// 입고: 도장 작업 완료 (제조공정-2: 레이저 제품)
// 출고: 레이져 작업 처리 완료
// 재공재고: 입고 합계 - 출고 합계
// ===================================================================
var LaserStandbyModule = (function() {
    const MANUAL_OVERRIDE_KEY = 'laser_standby_stock_overrides_v1';
    const HISTORY_RESET_KEY = 'laser_standby_history_resets_v1';
    const UNMATCHED_ACTION_KEY = 'laser_standby_unmatched_actions_v1';
    // 도장 실적 "확인 후 입고" — 확인 레코드(painting work id별)와 전환 기준선(cutover)
    const INBOUND_CONFIRM_KEY = 'laser_standby_inbound_confirm_v1';
    const CONFIRM_CUTOVER_KEY = 'laser_standby_confirm_cutover_v1';
    // 입고 오차 발생 시 통보할 도장 담당자 — 매번 선택하지 않도록 고정 목록으로 저장해 둔다.
    const NOTIFY_RECIPIENTS_KEY = 'laser_standby_notify_recipients_v1';
    // 주기적 실사 이력 — _manualOverrides(현재 상태)와 별개의 append-only 로그.
    // 이후 다른 보정이 값을 다시 바꿔도 "언제 누가 실사했는지" 추세가 남아야 하므로 절대 수정하지 않고 추가만 한다.
    const STOCKTAKE_LOG_KEY = 'laser_standby_stocktake_log_v1';
    // 정기 실사 주기(일). 마지막 실사 이후 이 일수가 지나면 실사 필요로 표시한다.
    const STOCKTAKE_CYCLE_DAYS = 30;
    // 수기조정(재고 감소) 배지를 관리자가 확인한 기록 — 조정 자체(재고)는 그대로 두고 표시만 지운다.
    // 키는 보정 id+시점+수량이라, 같은 품목을 다시 보정하면 새 배지가 다시 뜬다.
    const MANUAL_ADJUST_ACK_KEY = 'laser_standby_manual_adjust_ack_v1';
    // LOT 미지정 경고를 관리자가 확인한 기록 — 실제 재고/LOT 데이터는 변경하지 않고 경고만 숨긴다.
    // 품목 키와 현재 미지정 수량을 함께 묶어, 수량이 바뀌면 새 경고가 다시 표시된다.
    const UNASSIGNED_LOT_ACK_KEY = 'laser_standby_unassigned_lot_ack_v1';
    let _manualAdjustAcks = {};
    let _manualAdjustAcksLoaded = false;
    let _unassignedLotAcks = {};
    let _unassignedLotAcksLoaded = false;
    let _manualOverrides = [];
    let _manualOverridesLoaded = false;
    let _stocktakeLog = [];
    let _stocktakeLogLoaded = false;
    let _historyResets = [];
    let _historyResetsLoaded = false;
    let _unmatchedActions = [];
    let _unmatchedActionsLoaded = false;
    let _inboundConfirms = [];
    let _inboundConfirmsLoaded = false;
    let _confirmCutover = '';
    let _confirmCutoverLoaded = false;
    let _notifyRecipients = [];
    let _notifyRecipientsLoaded = false;
    let _lsbFilterCar = '';
    let _lsbFilterPart = '';
    let _lsbFilterType = '';    // '' 전체 | 'mass' 양산품 | 'as' A/S품 (화면에서 고르는 구분)
    let _lsbForceType = '';     // A/S 창고 화면이 'as' 로 고정할 때 사용 (구분 선택 숨김)
    let _lsbFlowStart = '';
    let _lsbFlowEnd = '';

    // background cache warm → 레이져 대기품 화면 1회 재렌더 (뒤늦게 로드되는 스토어 반영)
    let _cacheWarmUnsub = null;
    let _cacheWarmRefreshTimer = null;
    function _bindCacheWarmRefreshOnce() {
        if (typeof Storage === 'undefined' || typeof Storage.onCacheWarm !== 'function') return;
        if (_cacheWarmUnsub) return;

        const watch = new Set([
            DB.STORES.PRODUCTS,
            DB.STORES.PAINTING_WORK,
            DB.STORES.LASER_WORK_LOG
        ].filter(Boolean));

        _cacheWarmUnsub = Storage.onCacheWarm(function(storeName) {
            // 현재 화면이 레이져 대기품 현황일 때만 (컨테이너 존재로 판단)
            if (!document.getElementById('lsbInventory')) return;
            if (storeName !== '*' && !watch.has(storeName)) return;

            // 마지막 워밍 이벤트 기준 디바운스 (중간 이벤트만 스킵하지 않음)
            clearTimeout(_cacheWarmRefreshTimer);
            _cacheWarmRefreshTimer = setTimeout(function() {
                _cacheWarmRefreshTimer = null;
                try { renderAll(); } catch (e) {}
            }, 250);
        });
    }

    function _escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function _flowDefaultStart() {
        // 입출고 현황은 기본적으로 오늘 포함 최근 7일을 조회한다.
        if (typeof UIUtils !== 'undefined' && UIUtils.daysAgo) return UIUtils.daysAgo(6);
        return (typeof UIUtils !== 'undefined' && UIUtils.today) ? UIUtils.today() : '';
    }

    function _flowDefaultEnd() {
        return (typeof UIUtils !== 'undefined' && UIUtils.today) ? UIUtils.today() : '';
    }

    function _ensureStandbyFlowDates() {
        if (!_lsbFlowStart) _lsbFlowStart = _flowDefaultStart();
        if (!_lsbFlowEnd) _lsbFlowEnd = _flowDefaultEnd();
        return { start: _lsbFlowStart, end: _lsbFlowEnd };
    }

    function _standbyFlowDateKey(dateVal) {
        const s = String(dateVal || '').trim();
        if (!s) return '';
        const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
        return m ? m[1] : s.slice(0, 10);
    }

    function _inStandbyFlowDateRange(dateVal, start, end) {
        const d = _standbyFlowDateKey(dateVal);
        if (!d) return true;
        if (start && d < start) return false;
        if (end && d > end) return false;
        return true;
    }

    function _readStandbyFlowDatesFromDom() {
        const sEl = document.getElementById('lsbFlowStart');
        const eEl = document.getElementById('lsbFlowEnd');
        if (sEl) _lsbFlowStart = String(sEl.value || '').slice(0, 10) || _flowDefaultStart();
        if (eEl) _lsbFlowEnd = String(eEl.value || '').slice(0, 10) || _flowDefaultEnd();
        return _ensureStandbyFlowDates();
    }

    function _standbyFlowDateBarHtml() {
        const dates = document.getElementById('lsbFlowStart') ? _readStandbyFlowDatesFromDom() : _ensureStandbyFlowDates();
        return `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span style="font-size:0.75rem;color:var(--text-muted);white-space:nowrap;">조회기간</span>
            <input type="date" class="form-input" id="lsbFlowStart" value="${_escapeHtml(dates.start)}"
                style="width:auto;min-width:138px;height:32px;"
                onkeydown="if(event.key==='Enter')LaserStandbyModule.applyFlowDateFilter()">
            <span style="color:var(--text-muted);">~</span>
            <input type="date" class="form-input" id="lsbFlowEnd" value="${_escapeHtml(dates.end)}"
                style="width:auto;min-width:138px;height:32px;"
                onkeydown="if(event.key==='Enter')LaserStandbyModule.applyFlowDateFilter()">
            <button type="button" class="btn btn-sm btn-outline" style="height:32px;white-space:nowrap;"
                onclick="LaserStandbyModule.applyFlowDateFilter()">
                <span class="material-symbols-outlined" style="font-size:1rem;">search</span> 조회
            </button>
        </div>`;
    }

    function applyFlowDateFilter() {
        const dates = _readStandbyFlowDatesFromDom();
        if (dates.start && dates.end && dates.start > dates.end) {
            UIUtils.toast('시작일이 종료일보다 늦습니다.', 'warning');
            return;
        }
        const { allItems } = _buildInventorySnapshot();
        renderDetailTable(_filterStandbyItems(allItems));
    }

    function render(container) {
        _lsbForceType = '';
        container.innerHTML = `
            <div class="fade-in-up" style="padding:20px;">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;flex-wrap:wrap;gap:8px;">
                    <div>
                        <h3 style="margin:0;font-size:1.1rem;font-weight:700;color:var(--text-primary);display:flex;align-items:center;gap:6px;">
                            <span class="material-symbols-outlined" style="font-size:1.2rem;color:var(--accent-orange);">hourglass_top</span>
                            레이져 대기품 현황
                        </h3>
                        <p style="margin:4px 0 0;font-size:0.82rem;color:var(--text-secondary);">
                            도장 완료 후 레이져 공정 대기 중인 재공품 현황과 재고 흐름을 확인합니다.
                        </p>
                    </div>
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        ${(typeof AuthModule !== 'undefined' && AuthModule.incomingInspNotifyAdminButtonHtml)
                            ? AuthModule.incomingInspNotifyAdminButtonHtml('laser_inbound', { small: true })
                            : ''}
                        <button class="btn btn-secondary" onclick="LaserStandbyModule.refresh()">
                            <span class="material-symbols-outlined">refresh</span> 새로고침
                        </button>
                    </div>
                </div>

                <div id="lsbInboundPending"></div>
                <div id="lsbUnmatchedWarn"></div>
                <div id="lsbMismatchWarn"></div>
                <div id="lsbUnassignedWarn"></div>
                <div class="stat-cards" id="lsbStats"></div>
                <div id="lsbFilterBar" style="margin:0 0 14px;"></div>

                <!-- 차종별 재공 재고 현황 (블록) -->
                <div class="card" style="margin-bottom:20px;">
                    <div class="card-header">
                        <h4><span class="material-symbols-outlined">inventory_2</span> 재공 재고 현황</h4>
                        ${_stocktakeHeaderActionsHtml()}
                    </div>
                    <div class="card-body" id="lsbInventory" style="padding:16px; display:flex; flex-direction:column; gap:14px;"></div>
                </div>

                <!-- 입출고 현황 -->
                <div class="card">
                    <div class="card-header" style="flex-wrap:wrap;gap:8px;align-items:center;">
                        <h4><span class="material-symbols-outlined">table_rows</span> 입출고 현황</h4>
                        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-left:auto;">
                            <span style="font-size:0.75rem;color:var(--text-muted);">입고와 출고 내역을 분리 표시</span>
                            ${_standbyFlowDateBarHtml()}
                        </div>
                    </div>
                    <div class="card-body" id="lsbDetail" style="padding:0;"></div>
                </div>

            </div>
        `;
        _initStandbyView();
    }

    async function _initStandbyView() {
        _bindCacheWarmRefreshOnce();
        _startAutoRefresh();
        if (!_requiredStoresReady()) {
            _renderNotReadyState();
        }
        try {
            // 서로 독립적인 설정 읽기 — 순서대로 기다리면 서버 왕복이 8번 쌓인다.
            await Promise.all([
                _ensureManualOverridesLoaded(),
                _ensureHistoryResetsLoaded(),
                _ensureUnmatchedActionsLoaded(),
                _ensureConfirmCutoverLoaded(),
                _ensureInboundConfirmLoaded(),
                _ensureStocktakeLogLoaded(),
                _ensureManualAdjustAcksLoaded(),
                _ensureUnassignedLotAcksLoaded()
            ]);
        } catch (e) {
            console.warn('[LaserStandbyModule] CONFIG 수기조정/리셋/미차감/입고확인 로드 실패:', e);
        }
        renderAll();
    }

    // 재고 스냅샷을 만드는 동안만 켜지는 제품 조회 메모. 같은 (제품 배열, 차종·품명·컬러) 조회가
    // 기록 수만큼 반복되므로 결과를 재사용한다. 스냅샷이 끝나면 버려서 오래된 값이 남지 않는다.
    let _lookupMemo = null;
    function _memoLookup(kind, products, arg, compute) {
        if (!_lookupMemo || !products) return compute();
        let perProducts = _lookupMemo.get(products);
        if (!perProducts) { perProducts = new Map(); _lookupMemo.set(products, perProducts); }
        const row = arg || {};
        const key = kind + '|' + String(row.productId || '').trim() + '|' + String(row.carModel || '').trim()
            + '|' + String(row.partName || '').trim() + '|' + String(row.color || '').trim();
        if (perProducts.has(key)) return perProducts.get(key);
        const value = compute();
        perProducts.set(key, value);
        return value;
    }

    // 제품 조회 헬퍼 — 컬러가 있으면 제품 마스터 컬러와 정확히 일치해야 함 (다른 컬러로 조용히 치환하지 않음)
    function findProduct(products, w) {
        return _memoLookup('f', products, w, function() { return _findProductUncached(products, w); });
    }

    function _findProductUncached(products, w) {
        const productId = String((w && w.productId) || '').trim();
        if (productId) {
            const byId = products.find(function(p) { return String((p && p.id) || '') === productId; });
            if (byId) return byId;
        }
        const car = String(w.carModel || '').trim();
        const part = String(w.partName || '').trim();
        const color = String(w.color || '').trim();
        const match = (p) => String(p.carModel || '').trim() === car && String(p.partName || '').trim() === part;
        if (color) {
            const exact = products.find(p => match(p) && String(p.color || '').trim() === color);
            if (exact) return exact;
        } else {
            const exact = products.find(p => match(p));
            if (exact) return exact;
        }
        if (!part) return null;
        const hits = products.filter(function(p) {
            if (String(p.carModel || '').trim() !== car) return false;
            if (color && String(p.color || '').trim() !== color) return false;
            const pn = String(p.partName || '').trim();
            return pn.length > part.length && pn.indexOf(part) === 0;
        });
        return hits.length === 1 ? hits[0] : null;
    }

    function _sameText(a, b) {
        return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    }

    function _findProductByInjectionPart(products, injectionMaterials, row) {
        return _memoLookup('i', products, row, function() { return _findProductByInjectionPartUncached(products, injectionMaterials, row); });
    }

    function _findProductByInjectionPartUncached(products, injectionMaterials, row) {
        const car = String(row.carModel || '').trim();
        const part = String(row.partName || '').trim();
        const color = String(row.color || '').trim();
        if (!part) return null;

        const candidates = [];
        (injectionMaterials || []).forEach(mat => {
            if (!_sameText(mat.injPartName, part)) return;
            if (car && mat.carModel && !_sameText(mat.carModel, car)) return;

            const linkedIds = Array.isArray(mat.productIds) ? mat.productIds.map(id => String(id)) : [];
            if (linkedIds.length) {
                products.forEach(product => {
                    if (linkedIds.includes(String(product.id || ''))) candidates.push(product);
                });
            }

            [mat.mfgProductName, mat.mfgProductName2].forEach(name => {
                const mfgName = String(name || '').trim();
                if (!mfgName) return;
                products.forEach(product => {
                    if (car && product.carModel && !_sameText(product.carModel, car)) return;
                    if (_sameText(product.partName, mfgName)) candidates.push(product);
                });
            });
        });

        const unique = [];
        const seen = new Set();
        candidates.forEach(product => {
            const key = String(product && product.id || `${product.carModel}||${product.partName}||${product.color}`);
            if (!product || seen.has(key)) return;
            seen.add(key);
            unique.push(product);
        });

        if (color) {
            // 컬러가 명시된 기록은 다른 컬러 제품으로 조용히 치환하지 않는다.
            return unique.find(product => _sameText(product.color, color)) || null;
        }
        return unique.find(product => car && _sameText(product.carModel, car))
            || (unique.length === 1 ? unique[0] : null);
    }

    function _canonicalStandbyRecord(row, products, injectionMaterials) {
        // 납품처 분할 작업은 작업 결과 품명이 연결 제품으로 바뀔 수 있지만,
        // 레이져 대기에서는 작업 전 원본 품목을 차감해야 한다.
        const identityRow = row && row.standbySourcePartName
            ? {
                ...row,
                productId: row.standbySourceProductId || row.productId || '',
                carModel: row.standbySourceCarModel || row.carModel || '',
                partName: row.standbySourcePartName || row.partName || '',
                color: row.standbySourceColor != null ? row.standbySourceColor : (row.color || '')
            }
            : row;
        const prod = findProduct(products, identityRow)
            || _findProductByInjectionPart(products, injectionMaterials, identityRow)
            || _resolveProductForStandby(identityRow, products, injectionMaterials);

        // ⚠ 제품 마스터에 매칭되는 제품이 없으면 예전에는 원본 행을 그대로 통과시켰다.
        // 그 결과 도장/사출 쪽 품명(예: 'PAO COVER (WHITE)')이 재공 현황에 제품 품명인 척
        // 섞여 들어와 존재하지 않는 유령 품목이 만들어졌다. 통과시키되 반드시 표시한다.
        if (!prod) return { ...identityRow, _unmatchedProduct: true };

        const originalPartName = String(identityRow.partName || '').trim();
        const productPartName = String(prod.partName || '').trim();
        return {
            ...row,
            productId: prod.id || identityRow.productId || '',
            carModel: prod.carModel || identityRow.carModel || '',
            partName: productPartName || identityRow.partName || '',
            color: prod.color || identityRow.color || '',
            // 제품 컬러로 바꾸기 전 실적 컬러 — 같은 라인 반복 도장의 차수 판정용
            paintStageColor: identityRow.paintStageColor != null
                ? identityRow.paintStageColor
                : (identityRow.color || ''),
            sourcePartName: originalPartName && originalPartName !== productPartName
                ? originalPartName
                : (identityRow.sourcePartName || '')
        };
    }

    function _itemKey(carModel, partName, color) {
        return `${carModel || ''}||${partName || ''}||${color || ''}`;
    }

    // 표시용 컬러. 2도(도장-A → 레이저 → 도장-B) 제품은 레이저 대기까지 1도 컬러(BK)로만 보여 주고,
    // CLEAR는 도장-B 이후 완제품에서 BK+CLEAR가 된다. 저장·집계 키(_itemKey)는 마스터 컬러 그대로 둔다.
    function _standbyDisplayColor(carModel, partName, color) {
        const c = String(color == null ? '' : color).trim();
        if (!c || c === '-' || c.indexOf('+') < 0) return c;
        const car = String(carModel || '').trim();
        const part = String(partName || '').trim();
        const products = (Storage.getAll(DB.STORES.PRODUCTS) || []).filter(function(p) {
            return String(p.carModel || '').trim() === car && String(p.partName || '').trim() === part;
        });
        const prod = products.find(function(p) { return String(p.color || '').trim() === c; });
        if (!prod) return c;
        // 레이저 앞뒤에 도장 공정이 모두 있으면 2도 제품(도장-A→레이저→도장-B, 도장-B→레이저→도장-B 모두)
        const isDual = function(p) {
            const seq = [1, 2, 3, 4].map(function(i) {
                return String(p['process' + i] || '').toLowerCase().replace(/\s+/g, '');
            }).filter(Boolean);
            const iL = seq.findIndex(function(v) { return v.indexOf('레이') > -1 || v.indexOf('laser') > -1; });
            if (iL < 0) return false;
            const isPaint = function(v) { return /^도장.?[ab]$/.test(v); };
            return seq.slice(0, iL).some(isPaint) && seq.slice(iL + 1).some(isPaint);
        };
        if (!isDual(prod)) return c;
        const stage = c.split('+')[0].trim();
        if (!stage) return c;
        // 같은 품명에 단독 1도 컬러 제품이 따로 있으면 구분이 사라지므로 마스터 컬러 유지
        const clash = products.some(function(p) {
            return p !== prod && !isDual(p) && String(p.color || '').trim() === stage;
        });
        return clash ? c : stage;
    }

    function _normalizeQty(value) {
        const qty = parseInt(String(value || '').replace(/,/g, ''), 10);
        return Number.isFinite(qty) && qty > 0 ? qty : 0;
    }

    function _scaleLotRowsToTotal(lots, totalQty) {
        const rows = (lots || []).filter(function(lot) {
            return _normalizeQty(lot && lot.qty) > 0;
        });
        const total = _normalizeQty(totalQty);
        const sourceTotal = rows.reduce(function(sum, lot) {
            return sum + _normalizeQty(lot.qty);
        }, 0);
        if (!rows.length || total <= 0 || sourceTotal <= 0) return total <= 0 ? [] : rows;

        let allocated = 0;
        return rows.map(function(lot, index) {
            const qty = index === rows.length - 1
                ? Math.max(0, total - allocated)
                : Math.max(0, Math.floor((_normalizeQty(lot.qty) / sourceTotal) * total));
            allocated += qty;
            return Object.assign({}, lot, { qty: qty });
        }).filter(function(lot) { return lot.qty > 0; });
    }

    function _normalizeFlowKey(value) {
        return String(value || '')
            .trim()
            .replace(/\s+/g, '')
            .replace(/[-_]/g, '');
    }

    function _hasLaserAfterPaintFlow(prod) {
        if (!prod) return false;
        const seq = [prod.process1, prod.process2, prod.process3, prod.process4]
            .map(_normalizeFlowKey)
            .filter(Boolean);
        const idxPaintA = seq.findIndex(v => v === '도장A');
        const idxPaintB = seq.findIndex(v => v === '도장B');
        const idxLaser  = seq.findIndex(v => v === '레이저' || v === '레이져');
        if (idxLaser < 0) return false;
        // 도장-A 또는 도장-B 중 하나라도 레이져보다 먼저 나오면 해당
        const idxPaint = Math.min(
            idxPaintA >= 0 ? idxPaintA : Infinity,
            idxPaintB >= 0 ? idxPaintB : Infinity
        );
        return idxPaint < idxLaser;
    }

    function _isLaserProcessName(value) {
        const key = _normalizeFlowKey(value);
        const lower = String(value || '').trim().toLowerCase();
        return key === '레이저' || key === '레이져' || lower.includes('laser');
    }

    function _normalizePaintLine(value) {
        const raw = String(value || '').trim();
        const alias = { '도장(A)': '도장-A', '도장(B)': '도장-B' };
        return alias[raw] || raw;
    }

    function _hasLaserProcess(prod) {
        if (!prod) return false;
        return [prod.process1, prod.process2, prod.process3, prod.process4]
            .some(_isLaserProcessName);
    }

    /**
     * 도장 작업 → 레이저 대기 인바운드 여부
     * process 표기 차이(도장-A / 도장A / 도장(A))를 정규화해 비교한다.
     */
    /**
     * 같은 도장 라인을 여러 번 거치는 제품(예: 도장-B → 레이저 → 도장-B)에서
     * 실적이 몇 번째 도장 공정인지 찾아 그 공정 위치(procs 인덱스)를 돌려준다.
     * 차수별 컬러는 제품 마스터 paintColor{A|B}{차수}, 없으면 제품 컬러를 '+'로 나눈 순서.
     * 판정할 수 없으면 첫 번째 위치(기존 동작).
     */
    function _paintProcessIndexForWork(procs, paintKey, paintingWork, prod) {
        const positions = [];
        procs.forEach(function (p, i) { if (_normalizeFlowKey(p) === paintKey) positions.push(i); });
        if (positions.length < 2) return positions.length ? positions[0] : -1;
        const normColor = function (v) { return String(v || '').trim().replace(/\s+/g, '').toUpperCase(); };
        const workColor = normColor(paintingWork && (paintingWork.paintStageColor != null
            ? paintingWork.paintStageColor
            : paintingWork.color));
        if (!workColor) return positions[0];
        const letter = paintKey.indexOf('A') >= 0 ? 'A' : (paintKey.indexOf('B') >= 0 ? 'B' : '');
        const baseSplit = String(prod && prod.color || '').split(/\s*\+\s*/).filter(Boolean);
        for (let stage = positions.length; stage >= 1; stage--) {
            const stageColor = normColor((letter && prod && prod['paintColor' + letter + stage]) || baseSplit[stage - 1] || '');
            if (stageColor && stageColor === workColor) return positions[stage - 1];
        }
        return positions[0];
    }

    function _isPaintingWorkLaserStandbyInbound(paintingWork, prod) {
        if (!prod || !_hasLaserProcess(prod)) return false;
        const procs = [prod.process1, prod.process2, prod.process3, prod.process4]
            .map(function (p) { return String(p || '').trim(); })
            .filter(Boolean);
        const paintLine = _normalizePaintLine(paintingWork && paintingWork.line || '');
        const paintKey = _normalizeFlowKey(paintLine);
        const paintIdx = paintKey ? _paintProcessIndexForWork(procs, paintKey, paintingWork, prod) : -1;
        // 이 도장 공정 뒤에 레이저가 있는지 (레이저 → 도장 2차 실적은 외관 검사로)
        const laserIdx = paintIdx >= 0
            ? procs.findIndex(function (p, i) { return i > paintIdx && _isLaserProcessName(p); })
            : procs.findIndex(_isLaserProcessName);
        if (paintIdx >= 0) return laserIdx > paintIdx;
        if (laserIdx < 0) return false;
        // 라인 정보 없거나 마스터 표기와 다르면:
        // 마스터에 도장→레이저 흐름만 있으면 포함 (예: 마스터 도장-B→레이저, 실적 도장-A).
        // 도장 없는 레이저 직행은 사출→레이져 출고 경로에서 별도 처리.
        if (!paintLine || paintIdx < 0) return _hasLaserAfterPaintFlow(prod);
        return laserIdx > paintIdx;
    }

    /** 레이저 대기용 제품 해석 — 컬러 불일치·사출명 매핑 폴백 */
    function _resolveProductForStandby(row, products, injectionMaterials) {
        if (!row) return null;
        return _memoLookup('r', products, row, function() { return _resolveProductForStandbyUncached(row, products, injectionMaterials); });
    }

    function _resolveProductForStandbyUncached(row, products, injectionMaterials) {
        let prod = findProduct(products, row)
            || _findProductByInjectionPart(products, injectionMaterials, row);
        if (prod) return prod;

        const car = String(row.carModel || '').trim();
        const part = String(row.partName || '').trim();
        const color = String(row.color || '').trim();
        if (!car || !part) return null;

        const sameName = (products || []).filter(function (p) {
            return String(p.carModel || '').trim() === car
                && String(p.partName || '').trim() === part;
        });
        const laserOnes = sameName.filter(_hasLaserProcess);
        const pool = laserOnes.length ? laserOnes : sameName;
        if (!pool.length) return null;
        if (color) {
            const exact = pool.find(function (p) { return _sameText(p.color, color); });
            if (exact) return exact;
            const soft = pool.find(function (p) {
                const pc = String(p.color || '').trim();
                return pc && (pc.indexOf(color) >= 0 || color.indexOf(pc) >= 0);
            });
            if (soft) return soft;
        }
        return pool.length === 1 ? pool[0] : (laserOnes[0] || pool[0] || null);
    }

    function _getLaserRelatedProducts() {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        return products.filter(prod => _hasLaserProcess(prod));
    }

    function _getLaserTargetProducts() {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        // 레이져 납품처 분리 연결의 대상 제품(예: KNOB BLACK [LED])은
        // 레이져 작업 시점에야 생기므로 대기품(도장→레이져 전) 목록에서 제외한다.
        // 대기 품명은 소스 제품(예: KNOB [LED] BK 1spot)만 표시.
        const linkedTargetIds = new Set(
            products.map(function(p) { return p && p.linkedProductId; }).filter(Boolean)
        );
        return products.filter(function(prod) {
            if (!prod || linkedTargetIds.has(prod.id)) return false;
            return _hasLaserAfterPaintFlow(prod);
        });
    }

    function _getOverrideByKey(key) {
        return _manualOverrides.find(item => _itemKey(item.carModel, item.partName, item.color) === key) || null;
    }

    async function _ensureManualOverridesLoaded(forceReload = false) {
        if (_manualOverridesLoaded && !forceReload) return _manualOverrides;
        const rows = await Storage.getConfigValue(MANUAL_OVERRIDE_KEY);
        _manualOverrides = Array.isArray(rows) ? rows : [];
        _manualOverridesLoaded = true;
        return _manualOverrides;
    }

    async function _saveManualOverrides() {
        await Storage.setConfigValue(MANUAL_OVERRIDE_KEY, _manualOverrides);
    }

    async function _ensureManualAdjustAcksLoaded(forceReload = false) {
        if (_manualAdjustAcksLoaded && !forceReload) return _manualAdjustAcks;
        const v = await Storage.getConfigValue(MANUAL_ADJUST_ACK_KEY);
        _manualAdjustAcks = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
        _manualAdjustAcksLoaded = true;
        return _manualAdjustAcks;
    }

    function _unassignedLotAckKey(item) {
        const key = item && (item.key || _itemKey(item.carModel, item.partName, item.color));
        const qty = Math.round((Number(item && item.qty) || 0) * 1000) / 1000;
        return String(key || '') + '|' + qty;
    }

    function _isUnassignedLotAcked(item) {
        return !!_unassignedLotAcks[_unassignedLotAckKey(item)];
    }

    async function _ensureUnassignedLotAcksLoaded(forceReload = false) {
        if (_unassignedLotAcksLoaded && !forceReload) return _unassignedLotAcks;
        const v = await Storage.getConfigValue(UNASSIGNED_LOT_ACK_KEY);
        _unassignedLotAcks = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
        _unassignedLotAcksLoaded = true;
        return _unassignedLotAcks;
    }

    async function _ackUnassignedLotWarning(items) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 LOT 미지정 경고를 확인 처리할 수 있습니다.', 'warning');
            return;
        }
        const sourceItems = items || _collectStandbyUnassigned(_buildInventorySnapshot().stockItems || []);
        const list = sourceItems.filter(function(item) { return !_isUnassignedLotAcked(item); });
        if (!list.length) return;
        const totalQty = list.reduce(function(sum, item) { return sum + (Number(item.qty) || 0); }, 0);
        UIUtils.confirm(
            'LOT 미지정 경고 ' + list.length + '종 · ' + UIUtils.formatNumber(totalQty) + ' EA를\n' +
            '관리자 확인 처리하고 경고 표시를 삭제하시겠습니까?\n\n' +
            '실제 재고와 LOT 정보는 변경되지 않습니다.',
            async function() {
                const user = (typeof AuthModule !== 'undefined' && typeof AuthModule.getCurrentUser === 'function')
                    ? AuthModule.getCurrentUser() : null;
                const by = (user && (user.name || user.username || user.id)) || '관리자';
                const at = new Date().toISOString();
                await _ensureUnassignedLotAcksLoaded(true);
                list.forEach(function(item) {
                    _unassignedLotAcks[_unassignedLotAckKey(item)] = { by: by, at: at };
                });
                await Storage.setConfigValue(UNASSIGNED_LOT_ACK_KEY, _unassignedLotAcks);
                UIUtils.toast('LOT 미지정 경고를 관리자 확인 처리했습니다.', 'success');
                renderAll();
            }
        );
    }

    async function _ensureStocktakeLogLoaded(forceReload = false) {
        if (_stocktakeLogLoaded && !forceReload) return _stocktakeLog;
        const rows = await Storage.getConfigValue(STOCKTAKE_LOG_KEY);
        _stocktakeLog = Array.isArray(rows) ? rows : [];
        _stocktakeLogLoaded = true;
        return _stocktakeLog;
    }

    async function _saveStocktakeLog() {
        await Storage.setConfigValue(STOCKTAKE_LOG_KEY, _stocktakeLog);
    }

    // 품목별 마지막 실사일 — 실사 게시판 정렬(오래된/미실시 순)에 사용.
    function _lastStocktakeByKey() {
        const map = {};
        (_stocktakeLog || []).forEach(function(row) {
            if (!row || !row.key) return;
            const prev = map[row.key];
            if (!prev || String(row.at || row.date || '') > String(prev.at || prev.date || '')) {
                map[row.key] = row;
            }
        });
        return map;
    }

    function _stocktakeDaysAgo(lastDate) {
        const d = String(lastDate || '').slice(0, 10);
        if (!d) return null;
        const t = new Date(d + 'T00:00:00').getTime();
        if (!Number.isFinite(t)) return null;
        return Math.floor((Date.now() - t) / 86400000);
    }

    function _isStocktakeOverdue(lastDate) {
        const days = _stocktakeDaysAgo(lastDate);
        return days == null || days >= STOCKTAKE_CYCLE_DAYS;
    }

    function _isStandbyLotPlaceholder(value) {
        const s = String(value == null ? '' : value).trim();
        return !s || s === '-' || s === '(미확인)' || s === '무표기';
    }

    function _stocktakeHeaderActionsHtml() {
        // 재고 실사는 품목 상세 팝업의 '재고 실사' 버튼으로만 진행한다(목록 상단 일괄 실사 버튼 제거).
        return `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end;">
            <span style="font-size:0.75rem;color:var(--text-muted);">입고(도장완료) − 출고(레이져처리) = 재공재고</span>
            <button type="button" class="btn btn-sm btn-outline" style="font-size:0.76rem;white-space:nowrap;"
                onclick="LaserStandbyModule.openStocktakeHistory()">
                <span class="material-symbols-outlined" style="font-size:0.95rem;">open_in_new</span> 실사 이력
            </button>
        </div>`;
    }

    async function _ensureHistoryResetsLoaded(forceReload = false) {
        if (_historyResetsLoaded && !forceReload) return _historyResets;
        const rows = await Storage.getConfigValue(HISTORY_RESET_KEY);
        _historyResets = Array.isArray(rows) ? rows : [];
        _historyResetsLoaded = true;
        return _historyResets;
    }

    async function _saveHistoryResets() {
        await Storage.setConfigValue(HISTORY_RESET_KEY, _historyResets);
    }

    async function _ensureUnmatchedActionsLoaded(forceReload = false) {
        if (_unmatchedActionsLoaded && !forceReload) return _unmatchedActions;
        const rows = await Storage.getConfigValue(UNMATCHED_ACTION_KEY);
        _unmatchedActions = Array.isArray(rows) ? rows : [];
        _unmatchedActionsLoaded = true;
        return _unmatchedActions;
    }

    async function _saveUnmatchedActions() {
        await Storage.setConfigValue(UNMATCHED_ACTION_KEY, _unmatchedActions);
    }

    // ── 도장 실적 "확인 후 입고" ────────────────────────────────────────
    // 확인 레코드: painting work id별로 레이저 운영자가 확정한 실입고수량·오차·LOT을 담는다.
    async function _ensureInboundConfirmLoaded(forceReload = false) {
        if (_inboundConfirmsLoaded && !forceReload) return _inboundConfirms;
        const rows = await Storage.getConfigValue(INBOUND_CONFIRM_KEY);
        _inboundConfirms = Array.isArray(rows) ? rows : [];
        _inboundConfirmsLoaded = true;
        return _inboundConfirms;
    }

    async function _saveInboundConfirms() {
        await Storage.setConfigValue(INBOUND_CONFIRM_KEY, _inboundConfirms);
    }

    async function _ensureNotifyRecipientsLoaded(forceReload = false) {
        if (_notifyRecipientsLoaded && !forceReload) return _notifyRecipients;
        const rows = await Storage.getConfigValue(NOTIFY_RECIPIENTS_KEY);
        _notifyRecipients = Array.isArray(rows) ? rows.map(String).filter(Boolean) : [];
        _notifyRecipientsLoaded = true;
        return _notifyRecipients;
    }

    async function _saveNotifyRecipients(ids) {
        _notifyRecipients = Array.isArray(ids) ? [...new Set(ids.map(String).filter(Boolean))] : [];
        await Storage.setConfigValue(NOTIFY_RECIPIENTS_KEY, _notifyRecipients);
        return _notifyRecipients;
    }

    function _getInboundConfirm(sourceId) {
        const id = String(sourceId || '');
        if (!id) return null;
        return (_inboundConfirms || []).find(function(r) { return String(r && r.sourceId) === id; }) || null;
    }

    // 도장 작업 목록(painting.js)에서 "레이져대기입고" 배지 표시 여부 확인용 — 캐시 로드 후 동기 조회
    function isLaserInboundConfirmed(paintingWorkId) {
        return !!_getInboundConfirm(paintingWorkId);
    }

    // 도장 작업 목록에 "후공정 입고 확인수/오차 수량"을 매 행 표시하기 위한 원본 확인 기록.
    // getInboundConfirmDiffInfo와 달리 resolved(해결됨) 여부·오차 유무와 무관하게 항상 반환한다.
    function getInboundConfirmRecord(paintingWorkId) {
        return _getInboundConfirm(paintingWorkId);
    }

    // 도장 작업 목록(painting.js)에서 "후공정 수량 오류 · 실적 확인 재요청" 배지·상단고정용.
    // 오차가 1% 허용범위를 넘어 아직 해결되지 않은 확인 기록만 반환한다.
    function getInboundConfirmDiffInfo(paintingWorkId) {
        const rec = _getInboundConfirm(paintingWorkId);
        if (!rec || !rec.diff || rec.resolved) return null;
        return rec;
    }

    // 도장 담당자가 재확인 후 배지를 해제할 때 사용.
    // opts.asLoss=true 이면 수정 없이 오차를 유실로 확정한 것으로 기록한다.
    async function resolveInboundConfirmDiff(paintingWorkId, opts) {
        opts = opts || {};
        await _ensureInboundConfirmLoaded();
        const rec = _getInboundConfirm(paintingWorkId);
        if (!rec) return false;
        rec.resolved = true;
        rec.resolvedAt = new Date().toISOString();
        try {
            const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
                ? AuthModule.getCurrentUser()
                : null;
            rec.resolvedBy = (user && (user.displayName || user.username)) || '';
        } catch (e) { /* ignore */ }
        if (opts.asLoss) {
            rec.resolvedAsLoss = true;
            rec.lossQty = Number(opts.lossQty) || Math.abs(Number(rec.diff) || 0);
            rec.diffReason = opts.note || rec.diffReason || '도장 실적 미수정 — 유실 확정';
        }
        await _saveInboundConfirms();
        return true;
    }

    // 전환 기준선: 최초 1회 now로 세팅해 기존 실적을 자동 grandfather(확인완료 간주)한다.
    async function _ensureConfirmCutoverLoaded(forceReload = false) {
        if (_confirmCutoverLoaded && !forceReload) return _confirmCutover;
        let v = await Storage.getConfigValue(CONFIRM_CUTOVER_KEY);
        if (!v || typeof v !== 'string') {
            v = new Date().toISOString();
            try { await Storage.setConfigValue(CONFIRM_CUTOVER_KEY, v); } catch (e) { /* 무시 */ }
        }
        // 이벤트 스탬프(createdAt 기반, _inventoryEventStamp→_eventStamp로 정규화)와 동일 형식으로
        // 맞춰 비교한다. createdAt·cutover 모두 UTC ISO이므로 초 단위 정규화만 하면 기준이 일치한다.
        _confirmCutover = _eventStamp(v);
        _confirmCutoverLoaded = true;
        return _confirmCutover;
    }

    // 이 도장 실적이 "확인 후 입고" 대상인가 (전환 기준선 이후 실적만).
    // 기준선 이전(레거시)은 기존처럼 자동 입고 유지.
    function _isConfirmGated(stamp) {
        if (!_confirmCutover) return false;
        return String(stamp || '') >= String(_confirmCutover);
    }

    // 확인 입고 이력에 남길 비고 문자열 (오차·처리자 표기).
    // diff = 산출수량 − 실입고수량 (+면 실입고 부족, −면 초과). 표시는 재고 관점으로 부호 반전.
    function _inboundConfirmNote(confirm) {
        if (!confirm) return '';
        const diff = Number(confirm.diff) || 0;
        const at = confirm.confirmedAt ? _formatWorkDateTime(confirm.confirmedAt, '') : '';
        const op = confirm.operator ? ' · 처리 ' + confirm.operator + (at && at !== '-' ? ' (' + at + ')' : '') : '';
        if (!diff) return '입고확인' + op;
        const paintQty = _normalizeQty(confirm.paintQty);
        const actualQty = _normalizeQty(confirm.actualQty);
        const shown = (diff > 0 ? '-' : '+') + UIUtils.formatNumber(Math.abs(diff));
        const reason = confirm.diffReason ? ' · ' + confirm.diffReason : '';
        return `입고확인 · 오차 ${shown} (산출 ${UIUtils.formatNumber(paintQty)}→실입고 ${UIUtils.formatNumber(actualQty)})${reason}${op}`;
    }

    function _getUnmatchedActionsForKey(key) {
        const k = String(key || '');
        return (_unmatchedActions || []).filter(function(r) {
            if (!r) return false;
            if (r.key && r.key === k) return true;
            return _itemKey(r.carModel, r.partName, r.color) === k;
        }).slice().sort(function(a, b) {
            return _eventStamp(a.date || a.createdAt).localeCompare(_eventStamp(b.date || b.createdAt));
        });
    }

    function _fmtStockQty(n) {
        const v = Math.round((Number(n) || 0) * 1000) / 1000;
        if (!v) return '0';
        return (typeof UIUtils !== 'undefined' && UIUtils.formatNumber) ? UIUtils.formatNumber(v) : String(v);
    }

    function _lotPhysicalSum(lots) {
        return (lots || []).reduce(function(s, l) {
            return s + Math.max(0, Number(l && l.qty) || 0);
        }, 0);
    }

    function _eventStamp(value) {
        return String(value || '')
            .trim()
            .replace(' ', 'T')
            .replace(/(\d{4}-\d{2}-\d{2})T?(\d{2}:\d{2})?(:\d{2})?.*$/, function(_, d, hm, sec) {
                return d + 'T' + (hm || '00:00') + (sec || ':00');
            });
    }

    // 재고 선후관계는 사용자가 수정 가능한 생산일/시간보다 실제 레코드 생성시각을 우선한다.
    // 수기보정은 effectiveAt(신규) → updatedAt(레거시), 작업은 createdAt을 사용하고,
    // 해당 값이 없는 오래된 레코드만 생산일+시간으로 폴백한다.
    function _inventoryEventStamp(record, fallbackDate = '', fallbackTime = '') {
        if (!record) return _eventStamp(_formatWorkDateTime(fallbackDate, fallbackTime));
        const preferred = record.effectiveAt
            || record.createdAt
            || record.updatedAt
            || '';
        return _eventStamp(preferred || _formatWorkDateTime(
            record.date || fallbackDate,
            record.endTime || record.startTime || fallbackTime
        ));
    }

    function _isBeforeHistoryReset(dateValue, resetAt, createdAtValue) {
        if (!resetAt) return false;
        const resetStamp = _eventStamp(resetAt);
        if (!dateValue) return _eventStamp(createdAtValue || '') < resetStamp;
        const dateStamp = _eventStamp(dateValue);
        // 날짜만 있는 값은 00:00으로 취급되므로, 같은 날이면 createdAt/eventStamp로 재비교
        if (createdAtValue && String(dateValue).trim().length <= 10) {
            const day = String(dateStamp || '').slice(0, 10);
            const resetDay = String(resetStamp || '').slice(0, 10);
            if (day && day === resetDay) {
                return _eventStamp(createdAtValue) < resetStamp;
            }
        }
        return dateStamp < resetStamp;
    }

    /** 이력 리셋 이전 건 판정: 업무 발생일(date) 우선 — eventStamp/createdAt이 재저장으로 밀려도 아카이브.
     *  paintingDate(도장 LOT일)는 쓰지 않음 — 리셋 이후 레이저 출고가 옛 도장 LOT을 쓰면 오판정됨. */
    function _shouldArchiveAsBeforeReset(row, resetAt) {
        if (!row || !resetAt) return false;
        const workDate = row.date || '';
        if (workDate && _isBeforeHistoryReset(workDate, resetAt, row.createdAt || row.eventStamp)) return true;
        return _isBeforeHistoryReset(row.eventStamp || row.date, resetAt, row.createdAt || row.eventStamp);
    }

    function _getHistoryResetForKey(key) {
        const k = String(key || '');
        return (_historyResets || []).find(function(r) {
            if (!r) return false;
            if (r.key && r.key === k) return true;
            return _itemKey(r.carModel, r.partName, r.color) === k;
        }) || null;
    }

    // 레이져 작업 등록(LaserWorkModule) 화면에서 수기 등록 재고를 대기품 목록에 반영하기 위해 사용
    // 레이저 작업 등록 창을 열 때: 다른 기기가 방금 등록한 작업까지 반영되도록 서버에서 다시 받는다.
    // 네트워크가 느리면 창이 늦게 뜨지 않게 일정 시간 뒤에는 현재 캐시로 진행한다.
    async function reloadSourcesForWork(timeoutMs = 4000) {
        let timedOut = false;
        await Promise.race([
            _reloadStandbySources(),
            new Promise(resolve => setTimeout(() => { timedOut = true; resolve(); }, timeoutMs))
        ]);
        if (timedOut) await ensureManualOverridesLoadedForWork();
        else _autoRefreshLastAt = Date.now();
    }

    async function ensureManualOverridesLoadedForWork() {
        await _ensureHistoryResetsLoaded();
        await _ensureUnmatchedActionsLoaded();
        await _ensureConfirmCutoverLoaded();
        await _ensureInboundConfirmLoaded();
        return _ensureManualOverridesLoaded();
    }

    // 현재 캐시된(비동기 로드 완료된) 재공 재고 스냅샷 — 동기 함수라 로드 전에 호출하면 빈 값일 수 있음
    function getStockSnapshotSync() {
        return _buildInventorySnapshot().stockItems;
    }

    // 레이저 작업등록 FIFO가 대기재고 상세의 LOT 계산과 같은 값을 사용하도록 제공한다.
    // 도장 작업 원본만 재계산하면 수기 차감·LOT 보정이 누락되어 화면별 수량이 달라진다.
    function getWorkLotSnapshotSync() {
        const snapshot = _buildInventorySnapshot();
        const rows = [];

        (snapshot.stockItems || []).forEach(function(item) {
            const grouped = {};
            _buildLotBalanceRows(item.key, item).forEach(function(lot) {
                const paintLot = String(lot.paintLot || '').trim();
                const groupKey = paintLot || 'LOT 미지정';
                if (!grouped[groupKey]) {
                    grouped[groupKey] = {
                        carModel: item.carModel || '',
                        partName: item.partName || '',
                        color: item.color === '-' ? '' : (item.color || ''),
                        paintLot: paintLot,
                        lots: [],
                        quantity: 0
                    };
                }
                grouped[groupKey].lots.push({
                    paintDate: paintLot,
                    lotNo: String(lot.lotNo || ''),
                    qty: Number(lot.qty) || 0
                });
                grouped[groupKey].quantity += Number(lot.qty) || 0;
            });

            Object.values(grouped).forEach(function(group) {
                if (group.quantity <= 0) return;
                const p = group.paintLot;
                const date = /^\d{6}$/.test(p)
                    ? `20${p.slice(0, 2)}-${p.slice(2, 4)}-${p.slice(4, 6)}`
                    : p;
                rows.push({
                    carModel: group.carModel,
                    partName: group.partName,
                    color: group.color,
                    date: date,
                    productionQty: group.quantity,
                    lots: group.lots,
                    isAuthoritativeLotBalance: true
                });
            });
        });
        return rows;
    }

    function _parseManualLotPair(value) {
        const text = String(value || '').trim();
        if (!text) return { paintLot: '', injectionLot: '' };
        const parts = text.split('/').map(part => part.trim()).filter(Boolean);
        if (parts.length >= 2) return { paintLot: parts[0], injectionLot: parts.slice(1).join(' / ') };
        return { paintLot: '', injectionLot: text };
    }

    function _formatWorkDateTime(dateValue, timeValue = '') {
        const rawDate = String(dateValue || '').trim();
        const rawTime = String(timeValue || '').trim();
        if (!rawDate && !rawTime) return '-';

        // toISOString()으로 저장된 UTC 시각(…Z / ±hh:mm)은 사용자 로컬 시각으로 바꿔 표시한다.
        // 그대로 잘라 쓰면 KST 기준 9시간 이른 "새벽" 시각으로 보인다.
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(rawDate)) {
            const dt = new Date(rawDate);
            if (!isNaN(dt.getTime())) {
                const pad = n => String(n).padStart(2, '0');
                return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
            }
        }

        const dateTimeMatch = rawDate.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
        if (dateTimeMatch) return `${dateTimeMatch[1]} ${dateTimeMatch[2]}`;

        const dateOnly = (rawDate.match(/\d{4}-\d{2}-\d{2}/) || [rawDate])[0];
        const timeOnly = (rawTime.match(/\d{2}:\d{2}/) || [])[0] || '';
        return [dateOnly, timeOnly].filter(Boolean).join(' ') || '-';
    }

    function _paintingWorkDateTime(work) {
        if (!work) return '-';
        return _formatWorkDateTime(work.date || work.paintingDate || '', work.endTime || work.startTime || '');
    }

    function _recordedDateTime(record, fallbackDate = '', fallbackTime = '') {
        return _formatWorkDateTime(
            record.createdAt || record.updatedAt || record.date || fallbackDate,
            record.createdAt || record.updatedAt ? '' : fallbackTime
        );
    }

    function _isAdminUser() {
        try {
            if (typeof AuthModule !== 'undefined' && typeof AuthModule.isAdminUser === 'function') {
                return !!AuthModule.isAdminUser();
            }
            const user = (typeof AuthModule !== 'undefined' && typeof AuthModule.getCurrentUser === 'function')
                ? AuthModule.getCurrentUser()
                : null;
            const roles = Array.isArray(user?.roles) ? user.roles : [user?.role];
            return roles.some(role => String(role || '') === 'admin');
        } catch (e) {
            return false;
        }
    }

    // 수량 수정(재공 조정/출고) 권한: 관리자(admin) 또는 설정 화면에서 "레이져 대기품"
    // 입력 권한을 부여받은 역할(범용 권한 시스템, AuthModule.canWritePage). (삭제는 관리자 전용 유지)
    function _canEditStandby() {
        try {
            if (_isAdminUser()) return true;
            return typeof AuthModule !== 'undefined' &&
                typeof AuthModule.canWritePage === 'function' &&
                AuthModule.canWritePage('laser-standby');
        } catch (e) { /* 무시 */ }
        return false;
    }

    // 입고처리 · 수량 보정 — "입력"과 별개인 "수정/보정" 3단계 권한.
    // 관리/설정 > 역할별 접근 권한의 "수정/보정" 체크(레이저 작업 그룹)로 조절한다.
    // 오차가 산출수량의 1% 이내면 정상 편차로 보고 사유 입력·통보 없이 바로 처리한다.
    function _standbyDiffNeedsFollowUp(paintQty, actualQty) {
        const diff = (Number(paintQty) || 0) - (Number(actualQty) || 0);
        if (diff === 0) return false;
        const tolerance = (Number(paintQty) || 0) * 0.01;
        return Math.abs(diff) > tolerance;
    }

    function _canAdjustStandby() {
        try {
            if (_isAdminUser()) return true;
            return typeof AuthModule !== 'undefined' &&
                typeof AuthModule.canAdjustPage === 'function' &&
                AuthModule.canAdjustPage('laser-standby');
        } catch (e) { /* 무시 */ }
        return false;
    }

    // ── 도장 담당자 통보 헬퍼 (painting.js 투입/산출 오차 통보와 동일 패턴) ──────────
    // 입고 확인 시 산출-실입고 오차가 발생하면, "도장 작업일보 수정 필요"를 실제로
    // 도장 작업일지 입력 권한이 있는 역할의 사용자에게만 통보 대상으로 보여준다.
    function _getPaintingNotifyUsers() {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.getUsers !== 'function') return [];
        const users = AuthModule.getUsers() || [];
        const roleMap = (AuthModule.ROLES || []).reduce(function(map, role) { map[role.key] = role; return map; }, {});
        const canWrite = typeof AuthModule.isPageWriteGranted === 'function' ? AuthModule.isPageWriteGranted : null;
        return users
            .filter(function(user) {
                if (!user || user.active === false) return false;
                if (!canWrite) return true;
                const keys = Array.isArray(user.roles) && user.roles.length ? user.roles : [user.role];
                return keys.some(function(key) {
                    return canWrite(key, 'painting-work-a') || canWrite(key, 'painting-work-b');
                });
            })
            .map(function(user) {
                const role = roleMap[user.role] || null;
                return {
                    id: String(user.id || ''),
                    name: String(user.displayName || user.username || user.id || ''),
                    role: String(user.role || ''),
                    roleLabel: role ? role.label : String(user.role || '미지정'),
                    roleColor: role ? role.color : 'var(--text-muted)'
                };
            });
    }

    // 통보 대상은 매번 고르지 않고 한 번 저장해 두면 계속 재사용한다.
    // 평소엔 저장된 대상 목록만 보여주고(_renderStandbyNotifyDisplay), "변경"을 누르면
    // 같은 박스 안에서 체크박스 편집 화면으로 바뀐다(_renderStandbyNotifyEditor).
    function _notifyRecipientNames(ids) {
        const idSet = new Set((ids || []).map(String));
        return _getPaintingNotifyUsers().filter(function(u) { return idSet.has(u.id); });
    }

    function _renderStandbyNotifyDisplay() {
        const recipients = _notifyRecipientNames(_notifyRecipients);
        if (typeof AuthModule !== 'undefined' && _notifyRecipients.indexOf(AuthModule.SLACK_CHANNEL_ID) >= 0) {
            recipients.push({ name: 'Slack 채널(전체)' });
        }
        const chips = recipients.length
            ? recipients.map(function(u) {
                return '<span style="display:inline-block;padding:3px 9px;border-radius:999px;font-size:0.76rem;font-weight:600;background:#fff;border:1px solid rgba(217,119,6,0.3);color:#d97706;">' + _escapeHtml(u.name) + '</span>';
            }).join('')
            : '<span style="font-size:0.78rem;color:var(--text-muted);">지정된 통보 대상이 없습니다. 「변경」을 눌러 먼저 설정하세요.</span>';
        return '<div id="lsbConfirmNotifyWrap" style="margin-top:10px;border:1px solid rgba(217,119,6,0.3);border-radius:8px;background:rgba(217,119,6,0.05);padding:10px;">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">' +
            '<div style="font-size:0.78rem;font-weight:700;color:#d97706;">통보 대상 · 도장 작업일보 수정 필요</div>' +
            '<button type="button" class="btn btn-outline btn-sm" onclick="LaserStandbyModule.toggleStandbyNotifyEditor(true)">변경</button>' +
            '</div>' +
            '<div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:8px;">산출수량과 실입고수량이 다르면 저장 시 아래 대상에게 자동으로 통보됩니다.</div>' +
            '<div style="display:flex;flex-wrap:wrap;gap:6px;">' + chips + '</div>' +
            '</div>';
    }

    function _renderStandbyNotifyEditor() {
        const users = _getPaintingNotifyUsers();
        const savedSet = new Set(_notifyRecipients.map(String));
        const body = users.length
            ? (function() {
                const groups = {};
                users.forEach(function(user) {
                    const key = user.role || '__none__';
                    if (!groups[key]) groups[key] = { label: user.roleLabel, color: user.roleColor, items: [] };
                    groups[key].items.push(user);
                });
                return Object.keys(groups).map(function(key) {
                    const group = groups[key];
                    return '<div style="display:flex;flex-direction:column;gap:6px;">' +
                        '<div style="font-size:0.74rem;font-weight:700;color:' + group.color + ';">' + _escapeHtml(group.label) + '</div>' +
                        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;">' +
                        group.items.map(function(user) {
                            return '<label style="display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid rgba(217,119,6,0.2);border-radius:8px;background:#fff;cursor:pointer;">' +
                                '<input type="checkbox" class="lsbStandby-notify-user" value="' + _escapeAttr(user.id) + '" ' + (savedSet.has(user.id) ? 'checked' : '') + ' style="width:15px;height:15px;accent-color:#d97706;">' +
                                '<span style="font-size:0.78rem;color:var(--text-primary);font-weight:600;">' + _escapeHtml(user.name) + '</span>' +
                                '</label>';
                        }).join('') +
                        '</div></div>';
                }).join('');
            })()
            : '<div style="font-size:0.78rem;color:var(--text-muted);">통보 가능한 도장 담당자 계정이 없습니다.</div>';
        return '<div id="lsbConfirmNotifyWrap" style="margin-top:10px;border:1px solid rgba(217,119,6,0.3);border-radius:8px;background:rgba(217,119,6,0.05);padding:10px;">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">' +
            '<div style="font-size:0.78rem;font-weight:700;color:#d97706;">통보 대상 편집 (한 번 저장하면 계속 재사용)</div>' +
            '<button type="button" class="btn btn-outline btn-sm" onclick="LaserStandbyModule.toggleStandbyNotifyUsers(true)">전체 선택</button>' +
            '</div>' +
            '<div style="display:flex;flex-direction:column;gap:10px;max-height:160px;overflow:auto;margin-bottom:8px;">' + (typeof AuthModule !== 'undefined' && AuthModule.slackChannelOptionHtml ? AuthModule.slackChannelOptionHtml('lsbStandby-notify-user', savedSet.has(AuthModule.SLACK_CHANNEL_ID)) : '') + body + '</div>' +
            '<div style="display:flex;gap:6px;justify-content:flex-end;">' +
            '<button type="button" class="btn btn-secondary btn-sm" onclick="LaserStandbyModule.toggleStandbyNotifyEditor(false)">취소</button>' +
            '<button type="button" class="btn btn-primary btn-sm" onclick="LaserStandbyModule.saveStandbyNotifyRecipients()">저장</button>' +
            '</div></div>';
    }

    function toggleStandbyNotifyEditor(showEditor) {
        const wrap = document.getElementById('lsbConfirmNotifyWrap');
        if (!wrap) return;
        wrap.outerHTML = showEditor ? _renderStandbyNotifyEditor() : _renderStandbyNotifyDisplay();
    }

    async function saveStandbyNotifyRecipients() {
        const ids = Array.from(document.querySelectorAll('.lsbStandby-notify-user:checked'))
            .map(function(el) { return String(el.value || '').trim(); })
            .filter(Boolean);
        await _saveNotifyRecipients(ids);
        const wrap = document.getElementById('lsbConfirmNotifyWrap');
        if (wrap) wrap.outerHTML = _renderStandbyNotifyDisplay();
        UIUtils.toast('통보 대상을 저장했습니다. 다음부터는 다시 선택하지 않아도 됩니다.', 'success');
    }

    function toggleStandbyNotifyUsers(forceCheck) {
        const checks = Array.from(document.querySelectorAll('.lsbStandby-notify-user:not([data-slack-channel])'));
        if (!checks.length) return;
        const shouldCheck = typeof forceCheck === 'boolean'
            ? forceCheck
            : checks.some(function(c) { return !c.checked; });
        checks.forEach(function(c) { c.checked = shouldCheck; });
    }

    function _sendPaintingWorkNotification(title, body, recipientIds) {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return false;
        if (!Array.isArray(recipientIds) || !recipientIds.length) return false;
        return AuthModule.sendInternalMessage({
            targetType: 'user',
            targetIds: recipientIds,
            title: title,
            body: body,
            category: 'manager_notice',
            priority: 'high'
        });
    }

    function _deleteButton(row, kind) {
        if (!_isAdminUser() || !row.sourceType || !row.sourceId) return '';
        const label = kind === 'in' ? '입고' : '출고';
        return `
            <button type="button" class="btn btn-sm btn-danger"
                    style="padding:3px 8px;font-size:0.72rem;border-radius:6px;"
                    onclick="event.stopPropagation(); LaserStandbyModule.deleteFlowRecord('${kind}', '${encodeURIComponent(row.sourceType)}', '${encodeURIComponent(row.sourceId)}')">
                삭제
            </button>`;
    }

    function _buildInventorySnapshot() {
        _lookupMemo = new WeakMap();
        try {
            return _buildInventorySnapshotCore();
        } finally {
            _lookupMemo = null;
        }
    }

    function _buildInventorySnapshotCore() {
        const paintingWorks = Storage.getAll(DB.STORES.PAINTING_WORK) || [];
        const laserWorks = Storage.getAll(DB.STORES.LASER_WORK_LOG) || [];
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const injectionMaterials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const inventoryMap = {};

        const laserPaintWorks = paintingWorks
            .map(w => _canonicalStandbyRecord(w, products, injectionMaterials))
            .filter(w => {
            const prod = findProduct(products, w)
                || _resolveProductForStandby(w, products, injectionMaterials);
            return _isPaintingWorkLaserStandbyInbound(w, prod);
        });

        laserPaintWorks.forEach(w => {
            const stamp = _inventoryEventStamp(w, w.date || '', w.endTime || w.startTime || '');
            let qty = Number(w.productionQty) || 0;
            let paintLot = String(_paintingWorkDateTime(w) || w.date || '').replace(/-/g, '').slice(2, 8);
            let injLot = w.lotNo || (w.lots && w.lots.length > 0
                ? [...new Set(w.lots.map(l => l.lotNo).filter(Boolean))].join(', ')
                : '');
            let note = w.note || '';
            let confirm = null;

            // ── 확인 후 입고 게이팅 ──
            // 전환 기준선 이후 도장 실적: 입고 확인된 건만 실입고수량으로 재고 반영.
            // 미확인(입고 대기)은 재고에 넣지 않는다 — 상단 "입고 확인 대기"에서 처리 후 반영.
            const paintQty = Number(w.productionQty) || 0;
            let actualQty = null;
            if (_isConfirmGated(stamp)) {
                confirm = _getInboundConfirm(w.id);
                if (confirm) {
                    actualQty = _normalizeQty(confirm.actualQty);
                    qty = actualQty;
                    if (Array.isArray(confirm.lots) && confirm.lots.length > 0) {
                        injLot = [...new Set(confirm.lots.map(l => l.injectionLot || l.lotNo).filter(Boolean))].join(', ');
                        const cp = [...new Set(confirm.lots.map(l => l.paintLot).filter(Boolean))];
                        if (cp.length > 0) paintLot = cp.join(', ');
                    }
                    note = _inboundConfirmNote(confirm) + (w.note ? ' · ' + w.note : '');
                } else {
                    // 입고 미확인 → 재고 집계 제외 (대기 목록에만 표시)
                    return;
                }
            } else {
                // 레거시(기준선 이전): 산출 = 처리로 간주
                actualQty = paintQty;
            }

            if (qty <= 0) return;

            const key = _itemKey(w.carModel, w.partName, w.color || '');
            const histReset = _getHistoryResetForKey(key);
            const prod = findProduct(products, w) || _resolveProductForStandby(w, products, injectionMaterials);
            if (!inventoryMap[key]) {
                inventoryMap[key] = {
                    key,
                    carModel: w.carModel || '-',
                    partName: w.partName || '-',
                    color: w.color || '-',
                    itemType: prod ? (prod.process2 || '-') : '-',
                    unmatchedProduct: !!w._unmatchedProduct,
                    inQty: 0,
                    outQty: 0,
                    inRecords: [],
                    outRecords: [],
                    historyReset: histReset || null
                };
            } else if (histReset) {
                inventoryMap[key].historyReset = histReset;
            }
            inventoryMap[key].inQty += qty;
            const inboundDiff = confirm
                ? (Number(confirm.diff) || (_normalizeQty(confirm.paintQty != null ? confirm.paintQty : paintQty) - actualQty))
                : 0;
            inventoryMap[key].inRecords.push({
                sourceType: DB.STORES.PAINTING_WORK,
                sourceId: w.id || '',
                date: _recordedDateTime(w, w.date || '', w.endTime || w.startTime || ''),
                eventStamp: stamp,
                paintingDate: _paintingWorkDateTime(w),
                operator: confirm ? (confirm.operator || '') : '',
                author: (confirm && confirm.operator) || w.author || '',
                qty,
                paintQty: _normalizeQty(confirm && confirm.paintQty != null ? confirm.paintQty : paintQty),
                actualQty: actualQty,
                lotNo: injLot,
                injLotNo: injLot,
                paintLot: paintLot || '',
                line: w.line || '',
                note: note,
                pendingConfirm: false,
                confirmedBy: confirm ? (confirm.operator || '') : '',
                inboundDiff: inboundDiff
            });
        });

        // 도장 단계 없이 사출 → 레이져로 바로 가는 제품(예: A3 PA KNOB-ECALL) — 자재창고(사출)
        // 출고 시 도착 라인을 "레이져"로 선택하면 도장을 거치지 않고 곧바로 레이져 대기 입고로
        // 잡는다. 도장 실적(PAINTING_WORK)과 동일한 "확인 후 입고" 게이팅을 그대로 재사용한다.
        const injDirectLaserOut = (Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [])
            .filter(r => r && String(r.type || '') === '출고'
                && String(r.paintLine || r.line || '').trim() === '레이져')
            .map(r => _canonicalStandbyRecord(r, products, injectionMaterials));

        injDirectLaserOut.forEach(w => {
            const stamp = _inventoryEventStamp(w, w.date || '', '');
            let qty = Number(w.quantity) || 0;
            const rawQty = qty;
            const injLot = w.lotNo || (w.lots && w.lots.length > 0
                ? [...new Set(w.lots.map(l => l.lotNo).filter(Boolean))].join(', ')
                : '');
            const paintLot = String(w.date || '').replace(/-/g, '').slice(2, 8);
            let note = w.note || w.memo || '';
            let confirm = null;
            let actualQty = null;

            if (_isConfirmGated(stamp)) {
                confirm = _getInboundConfirm(w.id);
                if (confirm) {
                    actualQty = _normalizeQty(confirm.actualQty);
                    qty = actualQty;
                    note = _inboundConfirmNote(confirm) + (w.note ? ' · ' + w.note : '');
                } else {
                    // 입고 미확인 → 재고 집계 제외
                    return;
                }
            } else {
                actualQty = rawQty;
            }

            if (qty <= 0) return;

            const key = _itemKey(w.carModel, w.partName, w.color || '');
            const histReset = _getHistoryResetForKey(key);
            const prod = findProduct(products, w) || _resolveProductForStandby(w, products, injectionMaterials);
            if (!inventoryMap[key]) {
                inventoryMap[key] = {
                    key,
                    carModel: w.carModel || '-',
                    partName: w.partName || '-',
                    color: w.color || '-',
                    itemType: prod ? (prod.process2 || '-') : '-',
                    unmatchedProduct: !!w._unmatchedProduct,
                    inQty: 0,
                    outQty: 0,
                    inRecords: [],
                    outRecords: [],
                    historyReset: histReset || null
                };
            } else if (histReset) {
                inventoryMap[key].historyReset = histReset;
            }
            inventoryMap[key].inQty += qty;
            const inboundDiff = confirm
                ? (Number(confirm.diff) || (_normalizeQty(confirm.paintQty != null ? confirm.paintQty : rawQty) - actualQty))
                : 0;
            inventoryMap[key].inRecords.push({
                sourceType: 'injection_direct_laser',
                sourceId: w.id || '',
                date: _recordedDateTime(w, w.date || '', ''),
                eventStamp: stamp,
                paintingDate: '',
                operator: confirm ? (confirm.operator || '') : '',
                author: (confirm && confirm.operator) || w.author || '',
                qty,
                paintQty: _normalizeQty(confirm && confirm.paintQty != null ? confirm.paintQty : rawQty),
                actualQty: actualQty,
                lotNo: injLot,
                injLotNo: injLot,
                paintLot: paintLot || '',
                line: '레이져',
                note: note || '사출 창고 출고(레이져 직행)',
                pendingConfirm: false,
                confirmedBy: confirm ? (confirm.operator || '') : '',
                inboundDiff: inboundDiff
            });
        });

        // 수기 입고/보정 품목은 실제 날짜와 관계없이 아래 레이져 작업 루프보다 먼저
        // 품목 바구니를 준비한다. 기존 코드는 데이터 날짜가 7/10 입고 → 7/16 출고여도
        // 스토어 종류별로 도장입고 → 레이져작업 → 수기보정 순서로 처리하여,
        // 도장 자동입고가 없는 수기 품목의 7/16 출고를 먼저 버리는 문제가 있었다.
        // 수량 보정은 기존과 같이 뒤의 보정 계산에서 적용하고 여기서는 키만 선등록한다.
        _manualOverrides.forEach(function(rawOverride) {
            const override = _canonicalStandbyRecord(rawOverride, products, injectionMaterials);
            const key = _itemKey(override.carModel, override.partName, override.color || '');
            if (!key.replace(/\|/g, '') || inventoryMap[key]) return;
            const prod = findProduct(products, override) || {};
            inventoryMap[key] = {
                key,
                carModel: override.carModel || '-',
                partName: override.partName || '-',
                color: override.color || '-',
                itemType: prod.process2 || '-',
                unmatchedProduct: !!override._unmatchedProduct,
                inQty: 0,
                outQty: 0,
                inRecords: [],
                outRecords: [],
                historyReset: _getHistoryResetForKey(key)
            };
        });

        laserWorks.forEach(raw => {
            // isManual 레코드는 잔량·재공 수기 조정이며 대기품 출고가 아니다.
            // 대기품 출고는 _manualOverrides(CONFIG)에 저장되므로 여기서 걸러야 한다.
            if (raw && raw.isManual) return;
            const w = _canonicalStandbyRecord(raw, products, injectionMaterials);
            const key = _itemKey(w.carModel, w.partName, w.color || '');
            const histReset = _getHistoryResetForKey(key);
            // 도장 자동입고가 없고 수기 재고보정으로만 입고된 품목도 레이져 작업 출고를
            // 보존해야 한다. 이전에는 이 시점에 품목 바구니가 없으면 출고를 버렸고,
            // 뒤에서 수기보정 입고만 생성되어 작업 후에도 대기재고가 차감되지 않았다.
            if (!inventoryMap[key]) {
                const prod = findProduct(products, w) || {};
                inventoryMap[key] = {
                    key,
                    carModel: w.carModel || '-',
                    partName: w.partName || '-',
                    color: w.color || '-',
                    itemType: prod.process2 || '-',
                    unmatchedProduct: !!w._unmatchedProduct,
                    inQty: 0,
                    outQty: 0,
                    inRecords: [],
                    outRecords: [],
                    historyReset: histReset || null
                };
            } else if (histReset) {
                inventoryMap[key].historyReset = histReset;
            }
            const qty = Number(w.quantity) || 0;
            inventoryMap[key].outQty += qty;
            const paintDates = w.paintLots && w.paintLots.length > 0
                ? [...new Set(w.paintLots.map(l => l.paintDate).filter(Boolean))].join(', ')
                : (w.paintDate || '');
            const injLots = w.paintLots && w.paintLots.length > 0
                ? [...new Set(w.paintLots.map(l => l.lotNo).filter(Boolean))].join(', ')
                : (w.paintLot || w.lotNo || '');
            const paintLotOut = paintDates
                ? String(paintDates).split(/[,\s]+/).filter(Boolean).map(function(p) {
                    const digits = String(p).replace(/-/g, '').replace(/\D/g, '');
                    if (digits.length >= 8) return digits.slice(2, 8);
                    if (digits.length === 6) return digits;
                    return p;
                }).join(', ')
                : '';
            inventoryMap[key].outRecords.push({
                sourceType: DB.STORES.LASER_WORK_LOG,
                sourceId: w.id || '',
                date: _formatWorkDateTime(w.date || '', w.endTime || w.startTime || ''),
                eventStamp: _inventoryEventStamp(w, w.date || '', w.endTime || w.startTime || ''),
                paintingDate: _formatWorkDateTime(paintDates, ''),
                lotNo: injLots,
                injLotNo: injLots,
                paintLot: paintLotOut,
                qty,
                machine: w.machine || '',
                operator: [w.worker1, w.worker2, w.worker3].filter(Boolean).join(', ') || w.author || '',
                author: w.author || '',
                note: w.note || ''
            });
        });

        (_historyResets || []).forEach(function(reset) {
            if (!reset) return;
            const key = reset.key || _itemKey(reset.carModel, reset.partName, reset.color);
            if (inventoryMap[key]) inventoryMap[key].historyReset = reset;
        });

        _manualOverrides.forEach(rawOverride => {
            const override = _canonicalStandbyRecord(rawOverride, products, injectionMaterials);
            const key = _itemKey(override.carModel, override.partName, override.color || '');
            if (!key.replace(/\|/g, '')) return;
            const histReset = _getHistoryResetForKey(key);
            if (!inventoryMap[key]) {
                const prod = findProduct(products, override) || {};
                inventoryMap[key] = {
                    key,
                    carModel: override.carModel || '-',
                    partName: override.partName || '-',
                    color: override.color || '-',
                    itemType: prod.process2 || '-',
                    inQty: 0,
                    outQty: 0,
                    inRecords: [],
                    outRecords: [],
                    historyReset: histReset || null
                };
            } else if (histReset) {
                inventoryMap[key].historyReset = histReset;
            }

            // 수기 보정은 "보정 시점에 재고를 targetStock으로 맞춘다"는 절대값 지시다.
            // 이후(보정 시점보다 뒤)에 쌓인 실제 도장/레이져 실적은 그대로 얹혀야 하므로,
            // diff는 "보정 시점 이전" 원본 기록만을 기준으로 계산한다 — 전체 기간을 기준으로
            // 계산하면 보정 이후의 실제 실적까지 diff에 흡수되어 재고가 그 실적을 반영하지 못하고
            // 보정값에 고정돼버린다(실제로 이 문제가 있었다).
            const overrideEventStamp = _inventoryEventStamp(
                override,
                override.date || UIUtils.today(),
                ''
            );
            const overrideDisplayDate = _formatWorkDateTime(
                override.date || override.updatedAt || UIUtils.today(),
                ''
            );
            const rawInBefore = inventoryMap[key].inRecords
                .filter(r => String(r.eventStamp || _eventStamp(r.date)) <= overrideEventStamp)
                .reduce((s, r) => s + (Number(r.qty) || 0), 0);
            const rawOutBefore = inventoryMap[key].outRecords
                .filter(r => String(r.eventStamp || _eventStamp(r.date)) <= overrideEventStamp)
                .reduce((s, r) => s + (Number(r.qty) || 0), 0);
            const currentStock = rawInBefore - rawOutBefore;
            const targetStock = _normalizeQty(override.actualQty);
            const diff = targetStock - currentStock;
            inventoryMap[key].manualOverride = override;
            inventoryMap[key].manualOverrideDate = overrideEventStamp;

            // 단일 장부: 수기 보정은 targetStock과의 차이(delta)만 입·출고로 기록한다.
            // absoluteAfter로 이력을 덮어쓰면 합산 재고(입고-출고)와 이력 재생이 어긋난다.
            if (diff > 0) {
                inventoryMap[key].inQty += diff;
                inventoryMap[key].inRecords.push({
                    sourceType: 'manual_override',
                    sourceId: override.id || '',
                    date: overrideDisplayDate,
                    eventStamp: overrideEventStamp,
                    paintingDate: _formatWorkDateTime(override.paintLot || override.date || '', ''),
                    qty: diff,
                    lotNo: override.injectionLot || '',
                    injLotNo: override.injectionLot || '',
                    paintLot: override.paintLot || '',
                    injectionLot: override.injectionLot || '',
                    author: override.author || '',
                    operator: override.author || '',
                    isStocktake: !!override.isStocktake,
                    note: override.note || (override.isStocktake ? '재고실사'
                        : (override.manualType === 'add' ? '수기추가'
                        : (override.manualType === 'out' ? '수기출고' : '수기조정')))
                });
            } else if (diff < 0) {
                // 잔여재공품 이관: 이력에는 실제 이관 수량을 출고로 보여 주고, 이관 전 장부(입고−출고)와
                // 표시 재고(LOT 합계)의 차이(미차감 정리분)는 별도 "미차감 정리" 입고 행으로 남긴다.
                // 두 행의 순증감은 diff 와 같아 합계 재고는 달라지지 않는다.
                const transferQty = override.transferToRework ? _normalizeQty(override.transferQty) : 0;
                const splitTransfer = transferQty > Math.abs(diff);
                const outQtyRow = splitTransfer ? transferQty : Math.abs(diff);
                if (splitTransfer) {
                    const adjQty = transferQty - Math.abs(diff);
                    inventoryMap[key].inQty += adjQty;
                    inventoryMap[key].inRecords.push({
                        sourceType: 'manual_override',
                        sourceId: override.id || '',
                        date: overrideDisplayDate,
                        eventStamp: overrideEventStamp,
                        paintingDate: _formatWorkDateTime(override.paintLot || override.date || '', ''),
                        qty: adjQty,
                        lotNo: '',
                        injLotNo: '',
                        paintLot: '',
                        injectionLot: '',
                        author: override.author || '',
                        operator: override.author || '',
                        isTransferAdjust: true,
                        note: '미차감 정리 (잔여재공품 이관 시 자동)'
                    });
                }
                inventoryMap[key].outQty += outQtyRow;
                inventoryMap[key].outRecords.push({
                    sourceType: 'manual_override',
                    sourceId: override.id || '',
                    date: overrideDisplayDate,
                    eventStamp: overrideEventStamp,
                    paintingDate: _formatWorkDateTime(override.paintLot || override.date || '', ''),
                    lotNo: override.injectionLot || '',
                    injLotNo: override.injectionLot || '',
                    paintLot: override.paintLot || '',
                    qty: outQtyRow,
                    author: override.author || '',
                    operator: override.author || '',
                    isStocktake: !!override.isStocktake,
                    machine: override.note || (override.isStocktake ? '재고실사'
                        : (override.manualType === 'add' ? '수기추가'
                        : (override.manualType === 'out' ? '수기출고' : '수기조정'))),
                    note: override.note || (override.isStocktake ? '재고실사'
                        : (override.manualType === 'add' ? '수기추가'
                        : (override.manualType === 'out' ? '수기출고' : '수기조정')))
                });
            }
        });

        Object.keys(inventoryMap).forEach(function(key) {
            const item = inventoryMap[key];
            // 미차감 리셋은 표시 재고를 올리지 않음 — 미차감만 0
            item.unmatchedClearedCredit = 0;
            // 표시 재고는 품목 "전체 이력 누적"(입고-출고)이 아니라 LOT별로 드레인한 실제 잔량의
            // 합으로 잡는다. 과거 어느 시점에 LOT에 없는 과다출고(미차감)가 한 번이라도 있으면
            // 예전 방식은 그 빚을 전체 재고에서 영원히 깎아, 나중에 새 LOT이 정상 입고돼도
            // 표시 재고가 0/음수로 남는 사고가 났다. LOT 기준으로는 다 쓴 LOT은 0에서 멈추고,
            // 못 맞춘 초과분은 "미차감"으로만 별도 추적해 다른 LOT의 정상 잔량을 갉아먹지 않는다.
            const lotRows = _buildLotBalanceRows(key, item);
            item.stockQty = _lotPhysicalSum(lotRows);
            item.unmatchedQty = Math.round((Number(lotRows.unmatched) || 0) * 1000) / 1000;
        });

        const allItems = Object.values(inventoryMap)
            .sort((a, b) => String(a.carModel || '').localeCompare(String(b.carModel || '')) || String(a.partName || '').localeCompare(String(b.partName || '')));
        const stockItems = allItems.filter(item => item.stockQty > 0);

        return { inventoryMap, allItems, stockItems };
    }

    function _buildDetailRowsFromItem(key, item, opts) {
        opts = opts || {};
        const targetStock = opts.targetStock;
        if (!item) return [];
        const histReset = item.historyReset || _getHistoryResetForKey(key);
        let allRows = [
            ...((item.inRecords || []).map(r => ({ kind: 'in', ...r }))),
            ...((item.outRecords || []).map(r => ({ kind: 'out', ...r })))
        ];

        // 미차감 처리(리셋 clear / 반영 absorb)도 이력에 보정 기록으로 남긴다.
        //  - clear  : 미차감만 0, 표시 재고(LOT 합계) 그대로. 이력 재생값은 그동안 "표시 재고 − 미차감"
        //             이었으므로, 리셋 행이 실제로 정리한 미차감만큼 더해야 재생값 = 표시 재고가 된다.
        //             (qty=0으로 두면 리셋 직후 미차감 보정이 사라져 '이력과 재고 불일치'가 뜬다.)
        //             정리 수량은 LOT 엔진이 그 시점에 실제로 정리한 값(clearedById)을 쓴다.
        //  - absorb : LOT에서 미차감분을 FIFO 차감 + 미차감 −N. 입출고 누적은 그대로라 qty=0.
        let clearedById = null;
        _getUnmatchedActionsForKey(key).forEach(function(act) {
            if (!act) return;
            const isAbsorb = act.unmatchedAction === 'absorb';
            if (!isAbsorb && act.unmatchedAction !== 'clear') return;
            const label = isAbsorb ? '미차감 반영' : '미차감 리셋';
            const stamp = act.createdAt || act.date || '';
            let clearedQty = 0;
            if (!isAbsorb) {
                if (!clearedById) clearedById = (_buildLotBalanceRows(key, item).clearedById) || {};
                clearedQty = Math.max(0, Number(clearedById[act.id || '']) || 0);
            }
            allRows.push({
                kind: clearedQty > 0 ? 'in' : 'adj',
                date: act.date || String(stamp).replace('T', ' ').slice(0, 16),
                eventStamp: _eventStamp(stamp),
                qty: clearedQty,
                unmatchedHandled: Math.max(0, Number(act.quantity) || 0),
                sourceType: isAbsorb ? 'unmatched_absorb' : 'unmatched_clear',
                sourceId: act.id || '',
                note: act.reason ? (label + ': ' + act.reason) : label,
                author: act.author || '',
                operator: act.author || '',
                lotNo: '',
                injLotNo: '',
                paintLot: ''
            });
        });

        // 이력만 리셋: 재고/LOT 집계는 전체 유지, 리셋 이전 이력은 기록으로 남기고(재고 재생 제외)
        // → 수량 보정(targetStock) 후 재생 최종값 = 표시 재고가 되어 불일치 배너가 뜨지 않음
        if (histReset && histReset.historyResetAt) {
            const resetAt = histReset.historyResetAt;
            allRows = allRows.map(function(r) {
                if (_shouldArchiveAsBeforeReset(r, resetAt)) {
                    return Object.assign({}, r, { beforeReset: true });
                }
                return r;
            });
            const openingLots = Array.isArray(histReset.openingLots) ? histReset.openingLots : [];
            const paintLots = [...new Set(openingLots.map(function(l) {
                return String((l && (l.paintLot || l.paintDate)) || '').trim();
            }).filter(function(v) { return v && v !== '-'; }))];
            const injLots = [...new Set(openingLots.map(function(l) {
                return String((l && (l.lotNo || l.injectionLot || l.injLot)) || '').trim();
            }).filter(function(v) { return v && v !== '-'; }))];

            // 표시 재고(targetStock, 수량 보정 반영) − 리셋 이후 순증감 으로 기준선 역산
            // 리셋 전 건이 beforeReset 누락돼도 postNet에 넣지 않도록 이중 판정
            let openingStock = Number(histReset.openingStock != null ? histReset.openingStock : histReset.prevStock) || 0;
            if (targetStock != null && Number.isFinite(Number(targetStock))) {
                let postNet = 0;
                allRows.forEach(function(r) {
                    if (r.beforeReset || _shouldArchiveAsBeforeReset(r, resetAt)) return;
                    postNet += (r.kind === 'out' ? -1 : 1) * (Number(r.qty) || 0);
                });
                openingStock = Number(targetStock) - postNet;
            }

            allRows.push({
                kind: 'in',
                date: histReset.historyResetAt,
                eventStamp: _eventStamp(histReset.historyResetAt),
                qty: openingStock,
                sourceType: 'history_reset_baseline',
                note: '이력 리셋 시점 잔량',
                paintLot: paintLots.join(', ') || '-',
                lotNo: injLots.join(', ') || '-',
                injLotNo: injLots.join(', ') || '-',
                injectionLot: injLots.join(', ') || '-',
                operator: histReset.author || '',
                author: histReset.author || '',
                isHistoryReset: true
            });
        }
        allRows.sort((a, b) => String(b.eventStamp || b.date || '').localeCompare(String(a.eventStamp || a.date || '')));
        return allRows;
    }

    /** 이력 재생 수량 vs 표시 재고 불일치 검사 (상세 모달·재공 현황 목록 공통)
     *  단일 장부: 입출고 델타만 누적. absoluteAfter는 이력 리셋 기준선만 허용.
     *  표시 재고(stock)는 LOT 기준(physicalLotSum)이라 미차감이 있으면 단순 누적 재생값과
     *  정확히 unmatchedQty만큼 차이 나는 게 정상이다 — 그 차이는 "미차감"으로 이미 별도 표시되므로
     *  여기서 또 "이력불일치"로 중복 경고하지 않도록 unmatchedQty만큼 보정해서 비교한다. */
    function _computeReplayMismatch(stock, allRows, unmatchedQty) {
        const stockNum = Number(stock) || 0;
        const unmatchedNum = Number(unmatchedQty) || 0;
        if (typeof StockDetailUI === 'undefined' || typeof StockDetailUI.simpleReplaySteps !== 'function') {
            return { mismatch: false, replayedStock: stockNum, stock: stockNum };
        }
        const simpleHistItems = _standbyToSimpleHistItems(allRows);
        const replaySteps = StockDetailUI.simpleReplaySteps(simpleHistItems, function(histItem) {
            return histItem.isOut ? -(Number(histItem.qty) || 0) : (Number(histItem.qty) || 0);
        }, {
            floorZero: false,
            getAbsoluteAfter: function(histItem) {
                // 이력 리셋 기준선만 절대값(시작 잔량). 수기보정 absoluteAfter는 사용하지 않음.
                if (histItem && histItem.isHistoryReset && histItem.absoluteAfter != null) {
                    return histItem.absoluteAfter;
                }
                return null;
            }
        });
        const liveSteps = replaySteps.filter(function(s) {
            return !(s.archiveOnly || (s.item && (s.item.beforeReset || s.item.archiveOnly)));
        });
        const replayedStock = liveSteps.length ? Number(liveSteps[liveSteps.length - 1].stockAfter) || 0 : 0;
        // 단순 누적 재생값은 LOT 매칭을 안 하므로 stockNum(LOT 기준) − unmatchedNum(미차감)과 같아야 정상.
        return {
            mismatch: Math.abs(replayedStock - (stockNum - unmatchedNum)) > 0.001,
            replayedStock: replayedStock,
            stock: stockNum
        };
    }

    function _getDetailSnapshot(key) {
        const { inventoryMap } = _buildInventorySnapshot();
        const item = inventoryMap[key] || null;
        if (!item) return { item: null, totalIn: 0, totalOut: 0, stock: 0, allRows: [] };
        const stock = Number(item.stockQty != null ? item.stockQty : ((item.inQty || 0) - (item.outQty || 0)));
        const allRows = _buildDetailRowsFromItem(key, item, { targetStock: stock });
        return {
            item,
            totalIn: Number(item.inQty) || 0,
            totalOut: Number(item.outQty) || 0,
            stock: stock,
            allRows
        };
    }

    function _standbyRoute(r) {
        const note = String((r && r.note) || '').trim();
        const machine = String((r && r.machine) || '').trim();
        const line = String((r && r.line) || '').trim();
        const srcType = String((r && r.sourceType) || '').trim();
        const laserWorkStore = (typeof DB !== 'undefined' && DB.STORES && DB.STORES.LASER_WORK_LOG)
            ? DB.STORES.LASER_WORK_LOG
            : 'laser_work_log';

        if (srcType === 'history_reset_baseline') {
            return { label: '이력 리셋', color: '#2563eb', detail: note || '리셋 시점 잔량' };
        }
        if (srcType === 'unmatched_clear') {
            return { label: '미차감 리셋', color: '#0369a1', detail: note || '미차감 채무 소멸' };
        }
        if (srcType === 'unmatched_absorb') {
            return { label: '미차감 반영', color: '#b45309', detail: note || 'LOT에서 미차감분 차감' };
        }

        if (r && r.kind === 'out') {
            // 레이져 작업일지로 대기품을 소진한 경우 → 수동 출고가 아니라 레이져 생산
            const isLaserWork = srcType === laserWorkStore
                || srcType === 'laser_work_log'
                || srcType === 'laser_work'
                || /레이저|레이져/.test(machine)
                || /레이저|레이져/.test(note);
            if (isLaserWork) {
                return { label: '레이져 생산', color: '#7c3aed', detail: machine || note || '레이져 작업' };
            }
            // 수량 보정(재고 실사·오차 정정)으로 수량이 줄어든 경우 — 실제로 뭔가를 내보낸
            // "출고"가 아니라 재고 숫자 자체를 맞춘 것이므로, 의도적 반출("수동 출고")과
            // 라벨을 구분한다. manualType==='out'(수기출고)만 진짜 의도적 출고로 본다.
            if (srcType === 'manual_override' && (r.isStocktake || /재고\s*실사|정기\s*실사/.test(note))) {
                return { label: '재고 실사', color: '#16a34a', detail: note || '정기 재고실사' };
            }
            if (srcType === 'manual_override' && !/수기출고/.test(note)) {
                return { label: '수량 보정', color: '#d97706', detail: note || '재고 수량 보정(감소)' };
            }
            return { label: '수동 출고', color: '#dc2626', detail: note || machine || '수기 출고' };
        }

        if (r && r.isTransferAdjust) {
            return { label: '미차감 정리', color: '#0369a1', detail: note || '잔여재공품 이관 시 미차감 정리' };
        }
        // 입고: 재고 실사 증가 / 수동 입고 vs 도장 라인에서 입고
        if (srcType === 'manual_override' && (r.isStocktake || /재고\s*실사|정기\s*실사/.test(note))) {
            return { label: '재고 실사', color: '#16a34a', detail: note || '정기 재고실사' };
        }
        if (srcType === 'manual_override' || /수기|수동|조정|추가/.test(note) || /수기|수동|조정|추가/.test(machine)) {
            return { label: '수동 입고', color: '#0891b2', detail: note || machine || '수기 등록' };
        }
        return {
            label: '도장 라인에서 입고',
            color: '#2563eb',
            detail: line || note || '도장 작업 입고'
        };
    }

    function _standbyWho(r) {
        if (!r) return '-';
        return r.operator || r.author
            || [r.worker1, r.worker2, r.worker3].filter(Boolean).join(', ')
            || '-';
    }

    function _standbyPaintLotDisplay(r) {
        function toYymmdd(v) {
            const s = String(v || '').trim();
            if (!s) return '';
            if (/^\d{6}$/.test(s)) return s;
            const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
            if (m) return m[1].slice(2) + m[2] + m[3];
            const digits = s.replace(/-/g, '').replace(/\D/g, '');
            if (digits.length >= 8) return digits.slice(2, 8);
            if (digits.length === 6) return digits;
            return s;
        }
        const raw = String(r.paintLot || '').trim();
        if (raw) {
            return raw.split(/[,\s]+/).filter(Boolean).map(toYymmdd).filter(Boolean).join(', ') || '-';
        }
        const fromPainting = toYymmdd(r.paintingDate);
        return fromPainting || '-';
    }

    function _standbyToSimpleHistItems(allRows) {
        const list = allRows || [];
        // 이력 재생(기존/현재 수량) 순서는 재고 엔진이 쓰는 eventStamp 기준으로 고정한다.
        // 표시용 date(날짜 부분)만으로 정렬하면, 입고 확인이 늦게 된 건이 보정/출고보다 뒤로 밀려
        // 실제로는 없는 마이너스 재고가 중간에 보이고 수기보정 차이도 어긋나 보인다.
        const ordOf = {};
        list.map(function(r, idx) { return { idx: idx, key: String((r && (r.eventStamp || r.date)) || '') }; })
            .sort(function(x, y) { return x.key.localeCompare(y.key) || (y.idx - x.idx); })
            .forEach(function(e, n) { ordOf[e.idx] = n; });
        return list.map(function(r, idx) {
            const route = _standbyRoute(r);
            const injLot = r.injLotNo || r.injectionLot || r.lotNo || '-';
            const paintLot = _standbyPaintLotDisplay(r);
            const isReset = r.sourceType === 'history_reset_baseline' || !!r.isHistoryReset;
            const srcType = String(r.sourceType || '').trim();
            const srcId = String(r.sourceId || '').trim();
            // 미차감 반영/리셋은 입출고가 아니라 "보정" 기록 — 수량 열을 ±0으로 표시한다.
            const isAdjustOnly = srcType === 'unmatched_clear' || srcType === 'unmatched_absorb';
            let editKind = '';
            if (!isReset && srcId) {
                if (srcType === 'manual_override') editKind = 'standby_override';
                else if (srcType === DB.STORES.PAINTING_WORK || srcType === 'painting_work') editKind = 'standby_paint';
                else if (srcType === DB.STORES.LASER_WORK_LOG || srcType === 'laser_work_log') editKind = 'standby_laser';
                else if (isAdjustOnly) editKind = 'standby_unmatched';
            }
            return {
                date: r.date,
                isOut: r.kind === 'out',
                routeLabel: route.label,
                routeColor: route.color,
                routeDetail: route.detail,
                paintLot: paintLot || '-',
                injLot: injLot,
                lot: injLot,
                qty: Number(r.qty) || 0,
                // 단일 장부: 절대값 덮어쓰기는 이력 리셋 기준선만. 수기보정 absoluteAfter는 무시.
                absoluteAfter: isReset ? (Number(r.qty) || 0) : null,
                isHistoryReset: isReset,
                isAdjustOnly: isAdjustOnly,
                unmatchedHandled: Math.max(0, Number(r.unmatchedHandled) || 0),
                beforeReset: !!r.beforeReset,
                author: _standbyWho(r),
                note: r.note || '',
                _orig: r,
                sourceType: srcType,
                sourceId: srcId,
                editKind: editKind,
                _seq: r.eventStamp || r.createdAt || r.date || '',
                _ord: ordOf[idx],
                createdAt: r.createdAt || r.eventStamp || ''
            };
        });
    }

    function _standbyToInvRecords(allRows) {
        return (allRows || []).map(function(r) {
            const injLot = r.injLotNo || r.injectionLot || r.lotNo || '무표기';
            const paintLot = _standbyPaintLotDisplay(r);
            const qty = Number(r.qty) || 0;
            return {
                type: r.kind === 'out' ? '출고' : '입고',
                date: r.date,
                quantity: qty,
                lotNo: injLot,
                paintLot: paintLot || '-',
                injLot: injLot,
                lots: [{ lotNo: injLot, paintLot: paintLot || '', qty: qty }],
                _orig: r,
                receivedBy: r.operator || r.author || '',
                outgoingBy: r.operator || r.author || ''
            };
        });
    }

    function _formatStandbyHistoryRow(r) {
        const isOut = r.kind === 'out';
        const route = _standbyRoute(r);
        const injLot = r.injLotNo || r.lotNo || '-';
        const paintLot = r.kind === 'in'
            ? (r.paintLot ? String(r.paintLot).replace(/-/g, '').slice(2, 8) : '-')
            : (r.paintLot || '-');
        const lotText = paintLot && paintLot !== '-'
            ? `${injLot} / ${paintLot}`
            : injLot;
        const who = _standbyWho(r);
        const detail = String(route.detail || '').replace(/"/g, '&quot;');
        return `
            <tr>
                <td style="white-space:nowrap;font-size:0.8rem;">${r.date || '-'}</td>
                <td style="white-space:nowrap;">
                    <span style="font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:999px;
                        background:${isOut ? 'rgba(220,38,38,.10)' : 'rgba(22,163,74,.10)'};
                        color:${isOut ? '#dc2626' : '#16a34a'};">${isOut ? '출고' : '입고'}</span>
                </td>
                <td style="white-space:nowrap;">
                    <span style="font-size:0.72rem;font-weight:700;padding:1px 7px;border-radius:4px;
                        border:1px solid ${route.color}44;background:${route.color}12;color:${route.color};">${route.label}</span>
                    <div style="font-size:0.68rem;color:var(--text-muted);margin-top:2px;max-width:160px;
                        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${detail}">${route.detail}</div>
                </td>
                <td style="font-size:0.8rem;font-family:monospace;">${lotText}</td>
                <td style="text-align:right;font-weight:600;color:${isOut ? 'var(--accent-red)' : 'var(--accent-green)'};">
                    ${isOut ? '−' : '+'}${UIUtils.formatNumber(r.qty)}
                </td>
                <td style="font-size:0.78rem;color:var(--text-muted);">${who}</td>
            </tr>`;
    }

    function _expandLotQuantities(totalQty, lots, fallbackLotNo = '', fallbackPaintLot = '') {
        const total = Number(totalQty) || 0;
        const sourceLots = Array.isArray(lots) ? lots : [];
        const normalized = sourceLots.map(lot => ({
            lotNo: String((lot && (lot.lotNo || lot.injectionLot)) || fallbackLotNo || '(미확인)'),
            paintLot: String((lot && (lot.paintLot || lot.paintDate)) || fallbackPaintLot || ''),
            qty: Number(lot && lot.qty) || 0
        })).filter(lot => lot.lotNo || lot.paintLot || lot.qty > 0);

        if (!normalized.length) {
            return total > 0 ? [{ lotNo: fallbackLotNo || '(미확인)', paintLot: fallbackPaintLot || '', qty: total }] : [];
        }

        const lotQtySum = normalized.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0);
        if (lotQtySum <= 0) {
            const equalQty = total > 0 ? (total / normalized.length) : 0;
            return normalized.map((lot, index) => ({
                lotNo: lot.lotNo,
                paintLot: lot.paintLot,
                qty: index === normalized.length - 1 ? Math.max(0, total - (equalQty * index)) : equalQty
            }));
        }

        if (total <= 0) return [];
        // LOT 합계가 작업수량과 다르면 마지막 LOT 하나에 차이를 몰아넣지 않는다.
        // 큰 음수 차이에서 마지막 LOT만 0으로 잘리고 앞 LOT가 작업수량을 초과해 남는 문제를
        // 방지하도록 전체 LOT를 비례 조정하고 마지막 LOT에 반올림 잔여만 배분한다.
        let allocated = 0;
        const adjusted = normalized.map(function(lot, index) {
            const qty = index === normalized.length - 1
                ? Math.max(0, total - allocated)
                : Math.max(0, Math.floor(((Number(lot.qty) || 0) / lotQtySum) * total));
            allocated += qty;
            return {
                lotNo: lot.lotNo,
                paintLot: lot.paintLot,
                qty: qty
            };
        });
        return adjusted.filter(lot => lot.qty > 0);
    }

    function _buildLotBalanceRows(key, item = null) {
        const [carModel, partName, color] = String(key || '').split('||');
        const override = item && item.manualOverride;
        const overrideLots = override && Array.isArray(override.lots) ? override.lots : [];
        // _buildInventorySnapshot이 계산한 것과 같은 보정 시점 기준선을 그대로 쓴다(있으면 재계산하지 않음).
        const overrideDateStamp = override
            ? String((item && item.manualOverrideDate) || _formatWorkDateTime(override.date || override.updatedAt || UIUtils.today(), '') || '')
            : '';

        // ★ 버그 원인: balanceMap이 사출LOT(lotNo)만으로 잔량을 묶었다. 같은 사출LOT이
        // 서로 다른 도장 배치(도장LOT)에 걸쳐 여러 번 입고되면(예: 260526이 07-27에 도장LOT
        // 260723으로 일부, 08-07에 도장LOT 260807로 나머지 입고) "처음 붙은 도장LOT 라벨이
        // 계속 유지"됐다 — 07-27 출고로 260723 몫이 실제로는 0으로 다 빠졌는데도, 08-07에 새로
        // 들어온 수량이 옛 라벨(260723) 밑에 계속 표시됐다(laser-wip.js와 동일한 버그 패턴).
        // 고친 방식: 잔량을 "사출LOT + 도장LOT" 조합으로 따로 묶는다.
        const balanceMap = {};
        let unmatched = 0;

        // 도장LOT은 소스에 따라 "260807"(YYMMDD)로도, "2026-08-07"(ISO 날짜)로도 들어온다
        // — 형식이 다르면 같은 배치인데도 다른 버킷으로 갈라져 이 fix 자체가 무력화되므로
        // 버킷 키/비교에 쓰기 전에 항상 YYMMDD로 정규화한다.
        function _normPL(v) {
            const s = String(v || '').trim();
            if (!s) return '';
            const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
            if (m) return m[1].slice(2) + m[2] + m[3];
            return s;
        }

        function _bucketKey(lotNo, paintLot) {
            return String(lotNo || '(미확인)') + '||' + _normPL(paintLot);
        }

        function addLot(lotNo, paintLot, qtyDelta) {
            const injKey = String(lotNo || '(미확인)');
            const normPaint = _normPL(paintLot);
            const key = _bucketKey(injKey, normPaint);
            if (!balanceMap[key]) {
                balanceMap[key] = { lotNo: injKey, paintLot: normPaint || '-', qty: 0 };
            }
            balanceMap[key].qty += Number(qtyDelta) || 0;
        }

        // 같은 사출LOT을 쓰는 모든 도장LOT 버킷 — 버킷 생성 순서(=이벤트 처리 순서, 즉
        // 시간순)를 그대로 FIFO로 쓴다.
        function _bucketsForInj(lotNo) {
            const injKey = String(lotNo || '(미확인)');
            return Object.keys(balanceMap).filter(function(k) { return balanceMap[k].lotNo === injKey; });
        }

        // 이 도장LOT에 속한 버킷들(사출LOT은 무엇이든) — 사출LOT을 특정 못 하는 출고
        // (콤마 결합 레거시 이력 등)라도 최소한 그 도장 배치 안에서만 빠지게 한다.
        function _bucketsForPaint(paintLot) {
            const pl = _normPL(paintLot);
            if (!pl) return [];
            return Object.keys(balanceMap).filter(function(k) { return balanceMap[k].paintLot === pl; });
        }

        // trackUnmatched=true: 잔여를 미차감(부채)으로 남김. absorb용 false면 잔여 버림.
        function drainLot(lotNo, qty, trackUnmatched, paintLot) {
            let remaining = Math.max(0, Number(qty) || 0);
            if (remaining <= 0) return 0;
            const requested = String(lotNo || '(미확인)');

            // ① 이 출고가 어느 도장LOT에서 나갔는지 알면 그 조합만 정확히 뺀다
            const exactKey = paintLot ? _bucketKey(requested, paintLot) : '';
            if (exactKey && balanceMap[exactKey]) {
                const row = balanceMap[exactKey];
                const available = Math.max(0, Number(row.qty) || 0);
                const used = Math.min(available, remaining);
                row.qty = available - used;
                remaining -= used;
            }
            // ② 도장LOT을 알면 같은 도장 배치의 다른 사출LOT 버킷에서 먼저 뺀다.
            //    (도장 배치는 실물이 확실하고, 사출LOT별 배분은 입고 확인·FIFO 배분 반올림으로
            //    1~2개씩 어긋나기 쉽다. 예전 순서(사출LOT 우선)는 부족분을 같은 사출LOT의 "다른
            //    도장 배치"(나중 입고분)에서 빼서, 다 쓴 옛 도장LOT에 1~2개가 유령 재고로 남고
            //    새 도장LOT은 그만큼 적게 보였다 — XFD SEESAW BK 261013 2개 사례.)
            if (remaining > 0 && paintLot) {
                _bucketsForPaint(paintLot).forEach(function(k) {
                    if (remaining <= 0) return;
                    const row = balanceMap[k];
                    const available = Math.max(0, Number(row.qty) || 0);
                    if (available <= 0) return;
                    const used = Math.min(available, remaining);
                    row.qty = available - used;
                    remaining -= used;
                });
            }
            // ③ 그래도 남았으면(또는 도장LOT을 모르면), 이 사출LOT의 나머지 도장LOT 버킷에서
            //    오래된 것부터 FIFO로 뺀다
            if (remaining > 0) {
                _bucketsForInj(requested).forEach(function(k) {
                    if (remaining <= 0 || k === exactKey) return;
                    const row = balanceMap[k];
                    const available = Math.max(0, Number(row.qty) || 0);
                    if (available <= 0) return;
                    const used = Math.min(available, remaining);
                    row.qty = available - used;
                    remaining -= used;
                });
            }
            // ④ 그래도 남으면 "(미확인)" 버킷 → 나머지 전체 순으로 최종 폴백
            if (remaining > 0) {
                const orderedKeys = Object.keys(balanceMap).sort(function(a, b) {
                    const rank = function(k) { return balanceMap[k].lotNo === '(미확인)' ? 0 : 1; };
                    return rank(a) - rank(b) || String(a).localeCompare(String(b));
                });
                orderedKeys.forEach(function(mapKey) {
                    if (remaining <= 0) return;
                    const row = balanceMap[mapKey];
                    const available = Math.max(0, Number(row && row.qty) || 0);
                    if (available <= 0) return;
                    const used = Math.min(available, remaining);
                    row.qty = available - used;
                    remaining -= used;
                });
            }
            if (trackUnmatched && remaining > 0) unmatched += remaining;
            return remaining;
        }

        // 리셋(clear)이 실제로 정리한 미차감 수량 — 이력 재생에서 리셋 행의 입고 수량으로 쓴다.
        const clearedById = {};

        function applyUnmatchedAction(action, quantity, actionId) {
            if (action !== 'clear' && action !== 'absorb') return;
            const declared = Math.max(0, Number(quantity) || 0);
            const amount = declared > 0 ? Math.min(declared, unmatched) : unmatched;
            if (amount <= 0) {
                unmatched = 0;
                return;
            }
            if (action === 'clear' && actionId) clearedById[actionId] = (clearedById[actionId] || 0) + amount;
            if (action === 'absorb') {
                // 반영은 과거 과다출고를 현재 재고에 반영하는 처리이므로,
                // 미차감 수량이 LOT 잔량보다 커도 현재 보유 LOT을 전부 소진한다.
                // 이후 입고분은 이 시점 이후의 정상 재고로 다시 더해진다.
                const lotSumBefore = Object.values(balanceMap).reduce(function(s, l) {
                    return s + Math.max(0, Number(l.qty) || 0);
                }, 0);
                if (lotSumBefore > 0) drainLot('__UNMATCHED_ABSORB__', lotSumBefore, false);
                unmatched = 0;
                return;
            }
            unmatched = Math.max(0, unmatched - amount);
        }

        // 보정 시점 LOT 스냅샷을 기준선으로 놓는다. 보정 이전 원본 기록은 이 스냅샷에 이미
        // 반영돼 있으므로 다시 더하지 않고, 보정 이후 실제 실적만 추가로 얹는다.
        if (overrideLots.length > 0) {
            overrideLots.forEach(function(lot) {
                const lotNo = String((lot && (lot.injectionLot || lot.lotNo)) || '').trim();
                if (!lotNo) return;
                addLot(lotNo, String((lot && (lot.paintLot || lot.paintDate)) || '-').trim() || '-', Number(lot && lot.qty) || 0);
            });
        } else if (override) {
            // LOT 배분이 없는 레거시 보정도 보정 시점의 기준 재고로 먼저 세워야
            // 이후 레이져 작업 출고가 이 수량을 정상적으로 차감할 수 있다.
            const targetQty = _normalizeQty(override.actualQty);
            if (targetQty > 0) addLot('(미확인)', '-', targetQty);
        }

        const paintingWorks = Storage.getAll(DB.STORES.PAINTING_WORK) || [];
        const laserWorks = Storage.getAll(DB.STORES.LASER_WORK_LOG) || [];
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const injectionMaterials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const events = [];

        paintingWorks.forEach(function(raw) {
            const w = _canonicalStandbyRecord(raw, products, injectionMaterials);
            if ((w.carModel || '') !== carModel || (w.partName || '') !== partName || ((w.color || '') !== (color || ''))) return;
            // _buildInventorySnapshot과 동일한 필터: 이 도장 작업이 레이저 대기 인바운드인지 확인
            const prod = (w.productId && products.find(function (p) { return String(p.id || '') === String(w.productId); }))
                || findProduct(products, w)
                || _resolveProductForStandby(w, products, injectionMaterials);
            if (!_isPaintingWorkLaserStandbyInbound(w, prod)) return;
            const recordDate = _inventoryEventStamp(w, w.date || '', w.endTime || w.startTime || '');
            if (overrideDateStamp && String(recordDate || '') <= overrideDateStamp) return;

            // ── 확인 후 입고 게이팅 (_buildInventorySnapshot과 동일 기준) ──
            let totalQty = Number(w.productionQty) || 0;
            let confirmLots = null;
            if (_isConfirmGated(recordDate)) {
                const confirm = _getInboundConfirm(w.id);
                if (confirm) {
                    totalQty = _normalizeQty(confirm.actualQty);
                    if (Array.isArray(confirm.lots) && confirm.lots.length > 0) {
                        confirmLots = confirm.lots.map(function(l) {
                            return {
                                lotNo: String((l && (l.injectionLot || l.lotNo)) || '').trim(),
                                paintLot: String((l && l.paintLot) || '').trim(),
                                qty: _normalizeQty(l && l.qty)
                            };
                        }).filter(function(l) { return l.lotNo && l.qty > 0; });
                    }
                } else {
                    // 입고 미확인 → LOT 잔량(재고)에 반영하지 않음
                    return;
                }
            }
            if (totalQty <= 0) return;
            const paintLot = String(_paintingWorkDateTime(w) || w.date || '').replace(/-/g, '').slice(2, 8);
            const lots = (confirmLots && confirmLots.length > 0)
                ? confirmLots
                : _expandLotQuantities(
                    totalQty,
                    Array.isArray(w.lots) && w.lots.length > 0 ? w.lots : [{ lotNo: w.lotNo || '', qty: totalQty, paintDate: w.date || '' }],
                    w.lotNo || '',
                    paintLot
                );
            events.push({ kind: 'in', stamp: String(recordDate || ''), lots: lots, paintLot: paintLot });
        });

        // 도장 단계 없이 사출 → 레이져 직행인 제품 — _buildInventorySnapshot과 동일 소스/게이팅
        (Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [])
            .filter(function(r) { return r && String(r.type || '') === '출고' && String(r.paintLine || r.line || '').trim() === '레이져'; })
            .map(function(r) { return _canonicalStandbyRecord(r, products, injectionMaterials); })
            .forEach(function(w) {
                if ((w.carModel || '') !== carModel || (w.partName || '') !== partName || ((w.color || '') !== (color || ''))) return;
                const recordDate = _inventoryEventStamp(w, w.date || '', '');
                if (overrideDateStamp && String(recordDate || '') <= overrideDateStamp) return;

                let totalQty = Number(w.quantity) || 0;
                let confirmLots = null;
                if (_isConfirmGated(recordDate)) {
                    const confirm = _getInboundConfirm(w.id);
                    if (confirm) {
                        totalQty = _normalizeQty(confirm.actualQty);
                        if (Array.isArray(confirm.lots) && confirm.lots.length > 0) {
                            confirmLots = confirm.lots.map(function(l) {
                                return {
                                    lotNo: String((l && (l.injectionLot || l.lotNo)) || '').trim(),
                                    paintLot: String((l && l.paintLot) || '').trim(),
                                    qty: _normalizeQty(l && l.qty)
                                };
                            }).filter(function(l) { return l.lotNo && l.qty > 0; });
                        }
                    } else {
                        // 입고 미확인 → LOT 잔량(재고)에 반영하지 않음
                        return;
                    }
                }
                if (totalQty <= 0) return;
                const paintLot = String(w.date || '').replace(/-/g, '').slice(2, 8);
                const lots = (confirmLots && confirmLots.length > 0)
                    ? confirmLots
                    : _expandLotQuantities(
                        totalQty,
                        Array.isArray(w.lots) && w.lots.length > 0 ? w.lots : [{ lotNo: w.lotNo || '', qty: totalQty, paintDate: w.date || '' }],
                        w.lotNo || '',
                        paintLot
                    );
                events.push({ kind: 'in', stamp: String(recordDate || ''), lots: lots, paintLot: paintLot });
            });

        laserWorks.forEach(function(raw) {
            // isManual 레코드(잔량·재공 수기조정)는 대기품 LOT 잔량 계산에 포함하지 않는다.
            if (raw && raw.isManual) return;
            const w = _canonicalStandbyRecord(raw, products, injectionMaterials);
            if ((w.carModel || '') !== carModel || (w.partName || '') !== partName || ((w.color || '') !== (color || ''))) return;
            const totalQty = Number(w.quantity) || 0;
            if (totalQty <= 0) return;
            const recordDate = _inventoryEventStamp(w, w.date || '', w.endTime || w.startTime || '');
            if (overrideDateStamp && String(recordDate || '') <= overrideDateStamp) return;
            const fallbackPaintLot = String(w.paintDate || w.date || '').replace(/-/g, '').slice(2, 8);
            const lots = _expandLotQuantities(
                totalQty,
                Array.isArray(w.paintLots) && w.paintLots.length > 0 ? w.paintLots : [{ lotNo: w.lotNo || w.paintLot || '', qty: totalQty, paintDate: w.paintDate || '' }],
                w.lotNo || w.paintLot || '',
                fallbackPaintLot
            );
            events.push({ kind: 'out', stamp: String(recordDate || ''), lots: lots });
        });

        _getUnmatchedActionsForKey(key).forEach(function(act) {
            const stamp = _eventStamp(act.date || act.createdAt || '');
            if (overrideDateStamp && stamp && stamp <= overrideDateStamp) return;
            events.push({
                kind: 'unmatched',
                stamp: stamp,
                id: act.id || '',
                action: act.unmatchedAction,
                quantity: Number(act.quantity) || 0
            });
        });

        events.sort(function(a, b) {
            const c = String(a.stamp || '').localeCompare(String(b.stamp || ''));
            if (c) return c;
            const rank = function(kind) {
                if (kind === 'in') return 0;
                if (kind === 'out') return 1;
                return 2;
            };
            return rank(a.kind) - rank(b.kind);
        });

        events.forEach(function(ev) {
            if (ev.kind === 'in') {
                (ev.lots || []).forEach(function(lot) {
                    addLot(lot.lotNo, lot.paintLot || ev.paintLot, lot.qty);
                });
                return;
            }
            if (ev.kind === 'out') {
                (ev.lots || []).forEach(function(lot) {
                    drainLot(lot.lotNo, lot.qty, true, lot.paintLot);
                });
                return;
            }
            if (ev.kind === 'unmatched') {
                applyUnmatchedAction(ev.action, ev.quantity, ev.id);
            }
        });

        const lots = Object.values(balanceMap)
            .filter(row => row.qty > 0.001)
            .sort((a, b) => String(a.lotNo || '').localeCompare(String(b.lotNo || '')))
            .map(row => ({
                lotNo: row.lotNo,
                paintLot: row.paintLot || '-',
                qty: Math.round(row.qty * 1000) / 1000
            }));
        lots.unmatched = Math.round(unmatched * 1000) / 1000;
        lots.clearedById = clearedById;
        return lots;
    }

    // 레이저 대기품 재고 계산에 반드시 필요한 스토어
    //   PAINTING_WORK  : 입고(도장완료) 소스
    //   LASER_WORK_LOG : 출고(레이저처리) 소스
    //   PRODUCTS       : 공정 라우팅(도장→레이저) 판별
    const _REQUIRED_STORES = [
        DB.STORES.PAINTING_WORK,
        DB.STORES.LASER_WORK_LOG,
        DB.STORES.PRODUCTS,
        DB.STORES.INJECTION_MATERIALS
    ].filter(Boolean);

    // 필수 스토어가 모두 "권위 있는 소스"에서 로드됐는지 확인.
    // Storage.isStoreReady 가 없으면(구버전) 캐시 존재 여부로 안전하게 폴백.
    function _requiredStoresReady() {
        if (typeof Storage.areStoresReady === 'function') {
            return Storage.areStoresReady(_REQUIRED_STORES);
        }
        if (typeof Storage.isStoreReady === 'function') {
            return _REQUIRED_STORES.every(s => Storage.isStoreReady(s));
        }
        return true; // 준비 상태 API가 없으면 기존 동작 유지
    }

    // 필수 스토어가 아직 준비되지 않았을 때 "재고 0" 대신 로딩 상태를 표시한다.
    // (DB 이력은 남아 있는데 화면에서 사라져 보이는 사고 방지)
    function _renderNotReadyState() {
        const statsEl = document.getElementById('lsbStats');
        if (statsEl) {
            statsEl.innerHTML = `
                <div class="stat-card"><div class="stat-card-value">–</div><div class="stat-card-label">재공 품목 수</div></div>
                <div class="stat-card"><div class="stat-card-value">–</div><div class="stat-card-label">총 재공 재고 (EA)</div></div>
                <div class="stat-card"><div class="stat-card-value">–</div><div class="stat-card-label">총 입고 (도장완료)</div></div>
                <div class="stat-card"><div class="stat-card-value">–</div><div class="stat-card-label">총 출고 (레이져처리)</div></div>`;
        }
        const invEl = document.getElementById('lsbInventory');
        if (invEl) {
            invEl.innerHTML = `
                <div style="text-align:center;padding:40px;color:var(--text-muted);">
                    <span class="material-symbols-outlined" style="font-size:2.5rem;display:block;opacity:0.4;margin-bottom:8px;">sync</span>
                    재고 데이터를 불러오는 중입니다...
                    <div style="margin-top:8px;font-size:0.78rem;color:var(--text-secondary);line-height:1.5;">
                        서버에서 도장/레이저 이력을 로드하고 있습니다. 잠시만 기다려 주세요.<br>
                        데이터가 준비되면 자동으로 갱신됩니다.
                    </div>
                </div>`;
        }
        const detEl = document.getElementById('lsbDetail');
        if (detEl) {
            detEl.innerHTML = `
                <div style="text-align:center;padding:24px;color:var(--text-muted);font-size:0.85rem;">
                    입출고 내역을 불러오는 중입니다...
                </div>`;
        }
    }

    function renderAll() {
        // ── 게이트: 필수 스토어가 준비되지 않았으면 계산/렌더를 보류 ──
        // 캐시가 아직 안 찬 상태에서 재고를 0으로 계산해 표시하면
        // "DB 이력은 있는데 화면에서 사라지는" 사고가 발생한다.
        // 준비되면 캐시 워밍 이벤트가 renderAll 을 다시 호출한다.
        if (!_requiredStoresReady()) {
            _renderNotReadyState();
            return;
        }
        let { allItems, stockItems } = _buildInventorySnapshot();
        let pendingInbound = _collectPendingInbound();
        // A/S 창고(반제품 탭)에서는 입고 대기·경고·통계까지 A/S품만으로 계산한다(양산품이 섞이지 않게).
        if (_lsbForceType) {
            const byType = function (i) { return _forceTypeMatch(i); };
            allItems = allItems.filter(byType);
            stockItems = stockItems.filter(byType);
            pendingInbound = pendingInbound.filter(byType);
        }
        renderInboundPendingCard(pendingInbound);
        renderUnmatchedWarn(allItems);
        renderMismatchWarn(stockItems);
        renderUnassignedWarn(stockItems);
        renderStats(stockItems, allItems);
        renderStandbyFilterBar(allItems, stockItems);
        const filteredAll = _filterStandbyItems(allItems);
        renderInventoryBlocks(filteredAll);
        renderDetailTable(filteredAll);
    }

    function _standbyFilterPartNeedle() {
        return String(_lsbFilterPart || '').trim().toLowerCase();
    }

    // 품목(차종·품명·컬러)이 A/S품인지 — 제품 기초정보의 품목구분 기준. 컬러까지 맞는 제품을 먼저, 없으면 차종·품명만으로 찾는다.
    let _lsbAsIndex = null;
    function _standbyItemIsAs(item) {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        if (!_lsbAsIndex || _lsbAsIndex.src !== products || _lsbAsIndex.len !== products.length) {
            const exact = {}, loose = {};
            products.forEach(function(p) {
                const base = String(p.carModel || '').trim() + '||' + String(p.partName || '').trim();
                exact[base + '||' + String(p.color || '').trim()] = ItemType.isAs(p.itemType);
                if (!(base in loose)) loose[base] = ItemType.isAs(p.itemType);
            });
            _lsbAsIndex = { src: products, len: products.length, exact: exact, loose: loose };
        }
        const base = String(item.carModel || '').trim() + '||' + String(item.partName || '').trim();
        const k = base + '||' + String(item.color || '').trim();
        if (k in _lsbAsIndex.exact) return _lsbAsIndex.exact[k];
        return !!_lsbAsIndex.loose[base];
    }

    function _forceTypeMatch(item) {
        if (!_lsbForceType) return true;
        const isAs = _standbyItemIsAs(item);
        return _lsbForceType === 'as' ? isAs : !isAs;
    }

    function _matchStandbyFilter(item) {
        if (!item) return false;
        const typeFilter = _lsbForceType || _lsbFilterType;
        if (typeFilter) {
            const isAs = _standbyItemIsAs(item);
            if (typeFilter === 'as' && !isAs) return false;
            if (typeFilter === 'mass' && isAs) return false;
        }
        if (_lsbFilterCar && String(item.carModel || '') !== _lsbFilterCar) return false;
        const needle = _standbyFilterPartNeedle();
        if (needle) {
            const hay = [
                item.partName || '',
                item.color || '',
                item.carModel || ''
            ].join(' ').toLowerCase();
            if (hay.indexOf(needle) < 0) return false;
        }
        return true;
    }

    function _filterStandbyItems(items) {
        return (items || []).filter(_matchStandbyFilter);
    }

    function renderStandbyFilterBar(allItems, stockItems) {
        const el = document.getElementById('lsbFilterBar');
        if (!el) return;
        const cars = [...new Set((allItems || []).map(function(i) { return i.carModel; }).filter(Boolean))]
            .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });
        const filteredStock = _filterStandbyItems(stockItems);
        el.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 12px;
                        background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:8px;">
                <strong style="font-size:0.78rem;color:var(--text-secondary);white-space:nowrap;">
                    <span class="material-symbols-outlined" style="font-size:1rem;vertical-align:-3px;">filter_alt</span>
                    차종·품목 검색
                </strong>
                <select id="lsbFilterCar" class="form-select" style="width:auto;min-width:120px;height:34px;"
                    onchange="LaserStandbyModule.applyListFilter()">
                    <option value="">전체 차종</option>
                    ${cars.map(function(c) {
                        return `<option value="${_escapeAttr(c)}"${c === _lsbFilterCar ? ' selected' : ''}>${_escapeHtml(c)}</option>`;
                    }).join('')}
                </select>
                <input id="lsbFilterPart" class="form-input" type="search" style="width:auto;min-width:160px;height:34px;"
                    placeholder="품명·컬러 검색" value="${_escapeAttr(_lsbFilterPart)}"
                    oninput="LaserStandbyModule.applyListFilter()">
                ${_lsbForceType ? '' : `<select id="lsbFilterType" class="form-select" style="width:auto;min-width:110px;height:34px;"
                    onchange="LaserStandbyModule.applyListFilter()">
                    <option value="">구분 전체</option>
                    <option value="mass"${_lsbFilterType === 'mass' ? ' selected' : ''}>양산품</option>
                    <option value="as"${_lsbFilterType === 'as' ? ' selected' : ''}>A/S품</option>
                </select>`}
                <button type="button" class="btn btn-sm btn-outline" style="height:34px;"
                    onclick="LaserStandbyModule.clearListFilter()">초기화</button>
                <span id="lsbFilterCount" style="font-size:0.72rem;color:var(--text-muted);margin-left:auto;white-space:nowrap;">
                    이력 ${_filterStandbyItems(allItems).length}/${(allItems || []).length}종 · 재고 ${filteredStock.length}/${(stockItems || []).length}종
                    ${(_lsbFilterCar || _lsbFilterPart || _lsbFilterType) ? ' · 필터 적용 중' : ''}
                </span>
            </div>`;
    }

    function applyListFilter() {
        const carEl = document.getElementById('lsbFilterCar');
        const partEl = document.getElementById('lsbFilterPart');
        _lsbFilterCar = carEl ? String(carEl.value || '') : '';
        _lsbFilterPart = partEl ? String(partEl.value || '') : '';
        const typeEl = document.getElementById('lsbFilterType');
        if (typeEl) _lsbFilterType = String(typeEl.value || '');
        _readStandbyFlowDatesFromDom();
        const { allItems, stockItems } = _buildInventorySnapshot();
        const filteredStock = _filterStandbyItems(stockItems);
        const filteredAll = _filterStandbyItems(allItems);
        const countEl = document.getElementById('lsbFilterCount');
        if (countEl) {
            countEl.textContent = '이력 ' + filteredAll.length + '/' + (allItems || []).length + '종 · 재고 ' + filteredStock.length + '/' + (stockItems || []).length + '종'
                + ((_lsbFilterCar || _lsbFilterPart || _lsbFilterType) ? ' · 필터 적용 중' : '');
        }
        renderInventoryBlocks(filteredAll);
        renderDetailTable(filteredAll);
    }

    function clearListFilter() {
        _lsbFilterCar = '';
        _lsbFilterPart = '';
        _lsbFilterType = '';
        const { allItems, stockItems } = _buildInventorySnapshot();
        renderStandbyFilterBar(allItems, stockItems);
        renderInventoryBlocks(allItems);
        renderDetailTable(allItems);
    }

    function _isUnassignedStandbyLot(lot) {
        const paintLot = String((lot && lot.paintLot) || '').trim();
        const lotNo = String((lot && lot.lotNo) || '').trim();
        const paintMissing = !paintLot || paintLot === '-' || paintLot === 'LOT 미지정';
        const injMissing = !lotNo || lotNo === '-' || lotNo === '(미확인)';
        return paintMissing || injMissing;
    }

    function _collectStandbyUnassigned(stockItems) {
        const result = [];
        (stockItems || []).forEach(function(item) {
            const key = item.key || (item.carModel + '||' + item.partName + '||' + (item.color || ''));
            let unassignedQty = 0;
            try {
                const lots = _buildLotBalanceRows(key, item).filter(function(l) {
                    return (Number(l.qty) || 0) > 0;
                });
                lots.forEach(function(l) {
                    if (_isUnassignedStandbyLot(l)) unassignedQty += Math.max(0, Number(l.qty) || 0);
                });
                const stock = item.stockQty != null ? item.stockQty : ((item.inQty || 0) - (item.outQty || 0));
                if (stock > 0 && !lots.length) unassignedQty = Math.max(unassignedQty, stock);
            } catch (e) { /* 집계 실패 시 해당 품목 스킵 */ }
            if (unassignedQty > 0) {
                result.push({
                    carModel: item.carModel,
                    partName: item.partName,
                    color: item.color,
                    qty: unassignedQty,
                    key: key
                });
            }
        });
        return result.sort(function(a, b) {
            return (Number(b.qty) || 0) - (Number(a.qty) || 0);
        });
    }

    // 확인 후 입고: 전환 기준선 이후 도장 실적 중 아직 입고 확인이 안 된 건("입고 대기") 수집.
    // 입고 확인 대기 중인 품목 키 → 대기 수량. 재고 실사가 이 품목을 건드리면 아직 장부에 없는 입고분이
    // 실사와 섞여 "−N 재고 실사"로 남고 확인 후 입고가 뒤따라 재고가 어긋나므로 실사 전에 확인을 먼저 받는다.
    function _pendingInboundQtyByKey() {
        const map = {};
        try {
            _collectPendingInbound().forEach(function(p) {
                map[p.key] = (map[p.key] || 0) + (Number(p.paintQty) || 0);
            });
        } catch (e) { /* 대기 목록 계산 실패 시 가드 생략 */ }
        return map;
    }

    function _collectPendingInbound() {
        if (!_confirmCutover) return [];
        const paintingWorks = Storage.getAll(DB.STORES.PAINTING_WORK) || [];
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const injectionMaterials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const list = [];
        paintingWorks.forEach(function(raw) {
            const w = _canonicalStandbyRecord(raw, products, injectionMaterials);
            const prod = (w.productId && products.find(function (p) { return String(p.id || '') === String(w.productId); }))
                || findProduct(products, w)
                || _resolveProductForStandby(w, products, injectionMaterials);
            if (!_isPaintingWorkLaserStandbyInbound(w, prod)) return;
            const stamp = _inventoryEventStamp(w, w.date || '', w.endTime || w.startTime || '');
            if (!_isConfirmGated(stamp)) return;   // 기준선 이전 → 자동입고(대기 아님)
            if (_getInboundConfirm(w.id)) return;   // 이미 입고 확인됨
            const paintQty = Number(w.productionQty) || 0;
            if (paintQty <= 0) return;
            const paintLot = String(_paintingWorkDateTime(w) || w.date || '').replace(/-/g, '').slice(2, 8);
            const lots = (Array.isArray(w.lots) && w.lots.length > 0)
                ? w.lots.map(function(l) {
                    return { paintLot: paintLot, injectionLot: String((l && l.lotNo) || '').trim(), qty: _normalizeQty(_workLotQty(l)) };
                }).filter(function(l) { return l.injectionLot && l.qty > 0; })
                : (w.lotNo ? [{ paintLot: paintLot, injectionLot: String(w.lotNo).trim(), qty: paintQty }] : []);
            list.push({
                sourceType: DB.STORES.PAINTING_WORK,
                sourceId: w.id || '',
                key: _itemKey(w.carModel, w.partName, w.color || ''),
                carModel: w.carModel || '-',
                partName: w.partName || '-',
                color: w.color || '-',
                paintQty: paintQty,
                lots: lots,
                paintLot: paintLot,
                injLot: [...new Set(lots.map(function(l) { return l.injectionLot; }).filter(Boolean))].join(', '),
                paintingDate: _paintingWorkDateTime(w),
                stamp: stamp,
                line: w.line || ''
            });
        });

        // 도장 없이 사출 → 레이져 직행인 제품의 사출 출고도 같은 방식으로 입고 대기에 노출
        (Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [])
            .filter(function(r) { return r && String(r.type || '') === '출고' && String(r.paintLine || r.line || '').trim() === '레이져'; })
            .map(function(r) { return _canonicalStandbyRecord(r, products, injectionMaterials); })
            .forEach(function(w) {
                const stamp = _inventoryEventStamp(w, w.date || '', '');
                if (!_isConfirmGated(stamp)) return;
                if (_getInboundConfirm(w.id)) return;
                const outQty = Number(w.quantity) || 0;
                if (outQty <= 0) return;
                const paintLot = String(w.date || '').replace(/-/g, '').slice(2, 8);
                const lots = (Array.isArray(w.lots) && w.lots.length > 0)
                    ? w.lots.map(function(l) {
                        return { paintLot: paintLot, injectionLot: String((l && l.lotNo) || '').trim(), qty: _normalizeQty(_workLotQty(l)) };
                    }).filter(function(l) { return l.injectionLot && l.qty > 0; })
                    : (w.lotNo ? [{ paintLot: paintLot, injectionLot: String(w.lotNo).trim(), qty: outQty }] : []);
                list.push({
                    sourceType: 'injection_direct_laser',
                    sourceId: w.id || '',
                    key: _itemKey(w.carModel, w.partName, w.color || ''),
                    carModel: w.carModel || '-',
                    partName: w.partName || '-',
                    color: w.color || '-',
                    paintQty: outQty,
                    lots: lots,
                    paintLot: paintLot,
                    injLot: [...new Set(lots.map(function(l) { return l.injectionLot; }).filter(Boolean))].join(', '),
                    paintingDate: _recordedDateTime(w, w.date || '', ''),
                    stamp: stamp,
                    line: '레이져'
                });
            });

        return list.sort(function(a, b) { return String(a.stamp).localeCompare(String(b.stamp)); });
    }

    function notifyInboundPending(rows) {
        const list = Array.isArray(rows) ? rows.filter(Boolean) : (rows ? [rows] : []);
        if (!list.length) return;
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return;

        const run = function () {
            try {
                const recipients = (typeof AuthModule.getIncomingInspNotifyRecipientIds === 'function')
                    ? AuthModule.getIncomingInspNotifyRecipientIds('laser_inbound')
                    : [];
                if (!recipients.length) return;
                if (!_confirmCutover) return;
                const pending = list.filter(function (r) {
                    const stamp = _inventoryEventStamp(r, r.date || '', r.endTime || r.startTime || '');
                    return _isConfirmGated(stamp);
                });
                if (!pending.length) return;
                const opts = {
                    logLabel: '레이져 입고 대기',
                    title: '레이져 입고 확인 대기 ' + pending.length + '건',
                    intro: '레이져 대기품에 입고 확인이 필요한 건이 등록되었습니다.\n레이져 대기품 현황에서 「입고처리 · 수량보정」으로 확인해 주세요.',
                    idOf: function (r) { return String((r && (r.sourceId || r.id || r.key)) || ''); },
                    formatLine: function (r) {
                        const lotsTxt = (Array.isArray(r.lots) && r.lots.length)
                            ? r.lots.map(function (l) {
                                return (l.lotNo || l.injectionLot || '-') + ' ' + UIUtils.formatNumber(l.qty) + ' EA';
                            }).join(', ')
                            : String(r.lotNo || r.injLot || '').trim();
                        const qty = r.qty != null ? r.qty : r.paintQty;
                        return '- ' + (r.carModel || '-') + ' / ' + (r.partName || '-') +
                            (r.color && r.color !== '-' ? ' / ' + r.color : '') +
                            ' · ' + UIUtils.formatNumber(qty) + ' EA' +
                            (r.line ? ' (' + r.line + ')' : '') +
                            (lotsTxt ? ' · LOT ' + lotsTxt : '');
                    }
                };
                if (typeof AuthModule.sendKindNotify === 'function') {
                    AuthModule.sendKindNotify('laser_inbound', pending, opts);
                    return;
                }
                const lines = pending.map(opts.formatLine).filter(Boolean);
                AuthModule.sendInternalMessage({
                    targetType: 'user',
                    targetIds: recipients,
                    title: opts.title,
                    body: [opts.intro, '', lines.join('\n')].join('\n'),
                    category: 'laser_inbound',
                    priority: 'high'
                });
            } catch (e) {
                console.warn('[LaserStandbyModule] 입고 확인 대기 통보 실패:', e);
            }
        };

        Promise.resolve()
            .then(function () { return _ensureConfirmCutoverLoaded(); })
            .then(run)
            .catch(function (e) {
                console.warn('[LaserStandbyModule] 입고 확인 대기 통보 실패:', e);
            });
    }

    function _collectStandbyUnmatched(items) {
        const result = [];
        (items || []).forEach(function(item) {
            const key = item.key || (item.carModel + '||' + item.partName + '||' + (item.color || ''));
            let unmatchedQty = 0;
            let physicalLotSum = 0;
            try {
                const lots = _buildLotBalanceRows(key, item);
                unmatchedQty = Math.max(0, Number(lots.unmatched) || 0);
                physicalLotSum = (lots || []).reduce(function(s, l) {
                    return s + Math.max(0, Number(l.qty) || 0);
                }, 0);
            } catch (e) { /* 집계 실패 시 해당 품목 스킵 */ }
            if (unmatchedQty <= 0.001) return;
            const stock = item.stockQty != null ? item.stockQty : ((item.inQty || 0) - (item.outQty || 0));
            result.push({
                key: key,
                carModel: item.carModel || '',
                partName: item.partName || '',
                color: item.color || '',
                unmatchedQty: unmatchedQty,
                physicalLotSum: physicalLotSum,
                stock: stock
            });
        });
        result.sort(function(a, b) {
            return (Number(b.unmatchedQty) || 0) - (Number(a.unmatchedQty) || 0)
                || String(a.carModel).localeCompare(String(b.carModel))
                || String(a.partName).localeCompare(String(b.partName));
        });
        return result;
    }

    function renderUnmatchedWarn(items) {
        const el = document.getElementById('lsbUnmatchedWarn');
        if (!el) return;
        const list = _collectStandbyUnmatched(items);
        if (!list.length) {
            el.innerHTML = '';
            return;
        }
        const totalQty = list.reduce(function(s, i) { return s + (Number(i.unmatchedQty) || 0); }, 0);
        const accent = 'var(--accent-red,#dc2626)';
        const preview = list.slice(0, 8).map(function(i) {
            const label = [i.carModel, i.partName, i.color && i.color !== '-' ? i.color : '']
                .filter(Boolean).join(' · ');
            const enc = encodeURIComponent(i.key);
            const tip = `미차감 ${_fmtStockQty(i.unmatchedQty)} EA · LOT ${_fmtStockQty(i.physicalLotSum)} · 표시재고 ${_fmtStockQty(i.stock)}`;
            return `<button type="button"
                onclick="LaserStandbyModule._showItemDetail('${enc}', event)"
                title="${_escapeHtml(tip)}"
                style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px solid rgba(220,38,38,0.45);
                       border-radius:999px;background:rgba(255,255,255,0.75);cursor:pointer;font-size:0.74rem;
                       color:var(--text-primary);font-family:inherit;white-space:nowrap;">
                ${_escapeHtml(label)}
                <strong style="color:${accent};">미차감 ${_fmtStockQty(i.unmatchedQty)}</strong>
            </button>`;
        }).join('');
        const more = list.length > 8
            ? `<span style="font-size:0.74rem;color:var(--text-muted);">+${list.length - 8}종</span>`
            : '';
        el.innerHTML = `
        <div style="margin-bottom:14px;padding:12px 14px;background:rgba(220,38,38,0.07);
                    border:1px solid rgba(220,38,38,0.38);border-radius:8px;line-height:1.45;">
            <div style="display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="font-size:1.15rem;color:${accent};flex-shrink:0;margin-top:1px;">error</span>
                <div style="flex:1;min-width:200px;">
                    <div style="font-size:0.88rem;font-weight:700;color:${accent};">
                        미차감(과다출고) 품목
                        <span style="font-weight:600;color:var(--text-secondary);margin-left:6px;">
                            ${list.length}종 · ${_fmtStockQty(totalQty)} EA
                        </span>
                    </div>
                    <div style="font-size:0.76rem;color:var(--text-secondary);margin-top:3px;">
                        출고가 보유 LOT보다 많아 남은 미차감입니다. 품목을 클릭해 상세에서 반영/리셋하세요.
                    </div>
                    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;align-items:center;">
                        ${preview}${more}
                    </div>
                </div>
            </div>
        </div>`;
    }

    // 품목 하나의 수기조정 손실 합계 — 재공현황 목록의 인라인 배지·소진 품목 칩에서 공용으로 쓴다.
    function _manualAdjustAckKey(r) {
        return [r.sourceId || '', r.eventStamp || r.date || '', _normalizeQty(r.qty)].join('|');
    }

    function _isManualAdjustAcked(r) {
        return !!_manualAdjustAcks[_manualAdjustAckKey(r)];
    }

    // 관리자가 확인한 수기조정은 배지·건수에서 빠진다.
    function _manualLossQtyForItem(item) {
        return _pendingManualLossRecords(item).reduce(function(s, r) { return s + (Number(r.qty) || 0); }, 0);
    }

    function _pendingManualLossRecords(item) {
        return ((item && item.outRecords) || []).filter(function(r) {
            return r && r.sourceType === 'manual_override' && !_isManualAdjustAcked(r);
        });
    }

    async function _ackManualAdjustRecords(records) {
        const user = (typeof AuthModule !== 'undefined' && typeof AuthModule.getCurrentUser === 'function') ? AuthModule.getCurrentUser() : null;
        const by = (user && (user.name || user.username || user.id)) || '관리자';
        const at = new Date().toISOString();
        await _ensureManualAdjustAcksLoaded(true);
        records.forEach(function(r) { _manualAdjustAcks[_manualAdjustAckKey(r)] = { by: by, at: at }; });
        await Storage.setConfigValue(MANUAL_ADJUST_ACK_KEY, _manualAdjustAcks);
    }

    // 품목 배지에서 바로 확인 — 재고 수량은 바뀌지 않고 "수기조정으로 감소" 표시만 지운다.
    function ackManualAdjustForItem(encodedKey, event) {
        if (event) event.stopPropagation();
        if (!_isAdminUser()) { UIUtils.toast('관리자만 수기조정 감소 표시를 확인·삭제할 수 있습니다.', 'warning'); return; }
        const key = decodeURIComponent(encodedKey);
        const item = (_buildInventorySnapshot().allItems || []).find(function(i) {
            return (i.key || (i.carModel + '||' + i.partName + '||' + (i.color || ''))) === key;
        });
        const records = _pendingManualLossRecords(item);
        if (!records.length) { renderAll(); return; }
        const total = records.reduce(function(s, r) { return s + (Number(r.qty) || 0); }, 0);
        const reasons = [...new Set(records.map(function(r) { return r.note || '(사유 미입력)'; }))].join(', ');
        UIUtils.confirm(
            item.partName + (item.color && item.color !== '-' ? ' (' + item.color + ')' : '') + '\n' +
            '수기조정 감소 ' + _fmtStockQty(total) + ' EA · 사유: ' + reasons + '\n\n' +
            '관리자 확인 처리하고 표시를 삭제하시겠습니까? (재고 수량은 바뀌지 않습니다)',
            async function() {
                await _ackManualAdjustRecords(records);
                UIUtils.toast('수기조정 감소 표시를 확인 처리했습니다.', 'success');
                renderAll();
            }
        );
    }

    async function ackManualAdjustEntry(idx) {
        if (!_isAdminUser()) { UIUtils.toast('관리자만 확인할 수 있습니다.', 'warning'); return; }
        const entries = _collectManualAdjustEntries(_buildInventorySnapshot().allItems);
        const target = idx === 'all' ? entries : (entries[idx] ? [entries[idx]] : []);
        if (!target.length) return;
        await _ackManualAdjustRecords(target.map(function(e) { return e.record; }));
        UIUtils.toast('수기조정 ' + target.length + '건을 확인 처리했습니다.', 'success');
        renderAll();
        if (_collectManualAdjustEntries(_buildInventorySnapshot().allItems).length) openManualAdjustList();
        else UIUtils.closeModal();
    }

    // 전체 품목의 수기조정(재고 감소) 이력을 이벤트 단위로 평탄화 — 통계 카드 클릭 시 리스트로 보여준다.
    function _collectManualAdjustEntries(allItems) {
        const result = [];
        (allItems || []).forEach(function(item) {
            ((item.outRecords) || []).forEach(function(r) {
                if (!r || r.sourceType !== 'manual_override' || _isManualAdjustAcked(r)) return;
                result.push({
                    record: r,
                    key: item.key || (item.carModel + '||' + item.partName + '||' + (item.color || '')),
                    carModel: item.carModel || '',
                    partName: item.partName || '',
                    color: item.color || '',
                    qty: Number(r.qty) || 0,
                    date: r.date || '',
                    eventStamp: r.eventStamp || r.date || '',
                    author: r.author || r.operator || '',
                    note: r.note || ''
                });
            });
        });
        return result.sort(function(a, b) { return String(b.eventStamp).localeCompare(String(a.eventStamp)); });
    }

    function openManualAdjustList() {
        const isAdmin = _isAdminUser();
        const { allItems } = _buildInventorySnapshot();
        const entries = _collectManualAdjustEntries(allItems);
        const rows = entries.length
            ? entries.map(function(e, idx) {
                const label = [e.carModel, e.partName, e.color && e.color !== '-' ? e.color : '']
                    .filter(Boolean).join(' · ');
                const enc = encodeURIComponent(e.key);
                return `<tr style="cursor:pointer;" onclick="UIUtils.closeModal();setTimeout(()=>LaserStandbyModule._showItemDetail('${enc}'),80);">
                    <td style="white-space:nowrap;padding:8px 10px;font-size:0.8rem;">${_escapeHtml(e.date || '-')}</td>
                    <td style="padding:8px 10px;font-weight:600;">${_escapeHtml(label)}</td>
                    <td style="text-align:right;padding:8px 10px;font-weight:700;color:#ea580c;white-space:nowrap;">-${_fmtStockQty(e.qty)}</td>
                    <td style="padding:8px 10px;font-size:0.82rem;color:var(--text-secondary);">${_escapeHtml(e.note || '(사유 미입력)')}</td>
                    <td style="padding:8px 10px;font-size:0.8rem;color:var(--text-muted);white-space:nowrap;">${_escapeHtml(e.author || '-')}</td>
                    ${isAdmin ? `<td style="padding:6px 10px;white-space:nowrap;"><button class="btn btn-sm btn-outline" onclick="event.stopPropagation();LaserStandbyModule.ackManualAdjustEntry(${idx})">확인·삭제</button></td>` : ''}
                </tr>`;
            }).join('')
            : `<tr><td colspan="${isAdmin ? 6 : 5}" style="text-align:center;padding:24px;color:var(--text-muted);">확인 대기 중인 수기조정 감소 이력이 없습니다.</td></tr>`;

        UIUtils.showModal('수기조정(재고 감소) 이력', `
            <div style="font-size:0.82rem;color:var(--text-secondary);margin-bottom:10px;">
                관리자가 수량 보정으로 재고를 낮춘 이력입니다. 행을 클릭하면 해당 품목 상세로 이동합니다.
                ${isAdmin ? '<br>관리자가 <b>확인·삭제</b>하면 목록과 품목 배지에서 사라집니다(재고 수량은 그대로).' : ''}
            </div>
            <div class="data-table-wrapper" style="overflow-x:auto;max-height:60vh;overflow-y:auto;">
                <table class="data-table" style="width:max-content;min-width:100%;border-collapse:collapse;">
                    <thead>
                        <tr>
                            <th style="white-space:nowrap;">일시</th>
                            <th style="white-space:nowrap;">품목</th>
                            <th style="text-align:right;white-space:nowrap;">감소 수량</th>
                            <th style="white-space:nowrap;">사유</th>
                            <th style="white-space:nowrap;">작성자</th>
                            ${isAdmin ? '<th style="white-space:nowrap;">관리자 확인</th>' : ''}
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        `, `${isAdmin && entries.length ? `<button class="btn btn-primary" onclick="LaserStandbyModule.ackManualAdjustEntry('all')">전체 확인·삭제</button>` : ''}<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`, 'lg');
    }

    // 미기록 소진(레이저 작업은 했지만 MES에 로그를 남기지 않은 경우)은 시스템 이력만으로는
    // 감지할 수 없다 — 물리적 실사만이 잡아낼 수 있다. 실사 게시판은 "어느 품목을 언제 마지막으로
    // 셌는지"를 보여줘 실사를 빠짐없이 순환시키기 위한 체크리스트다.
    async function openStocktakeBoard() {
        await _ensureStocktakeLogLoaded();
        const { stockItems } = _buildInventorySnapshot();
        const lastByKey = _lastStocktakeByKey();
        // 실사 이력 없는 품목이 최우선(맨 위)에 오도록 어떤 실제 날짜보다도 앞서는 값을 쓴다.
        const NEVER = '0000-00-00';
        const rows = stockItems.map(function(item) {
            const key = item.key || _itemKey(item.carModel, item.partName, item.color);
            const last = lastByKey[key] || null;
            const lastDate = last ? String(last.date || (last.at || '').slice(0, 10)) : '';
            const daysAgo = lastDate ? Math.floor((Date.now() - new Date(lastDate + 'T00:00:00').getTime()) / 86400000) : null;
            return {
                key,
                carModel: item.carModel || '',
                partName: item.partName || '',
                color: item.color || '',
                stock: item.stockQty != null ? item.stockQty : ((item.inQty || 0) - (item.outQty || 0)),
                lastDate,
                sortDate: lastDate || NEVER,
                daysAgo,
                lastDiff: last ? (Number(last.diff) || 0) : null
            };
        }).sort(function(a, b) {
            return a.sortDate.localeCompare(b.sortDate)
                || String(a.carModel).localeCompare(String(b.carModel))
                || String(a.partName).localeCompare(String(b.partName));
        });

        const rowsHtml = rows.length ? rows.map(function(r) {
            const label = [r.carModel, r.partName, r.color && r.color !== '-' ? r.color : ''].filter(Boolean).join(' · ');
            const enc = encodeURIComponent(r.key);
            const overdue = _isStocktakeOverdue(r.lastDate);
            const lastCell = r.lastDate
                ? `${_escapeHtml(r.lastDate)} <span style="color:${overdue ? 'var(--accent-red,#dc2626)' : 'var(--text-muted)'};">(${r.daysAgo}일 전)</span>`
                : `<span style="color:var(--accent-red,#dc2626);font-weight:700;">실사 이력 없음</span>`;
            const diffCell = (r.lastDiff != null && r.lastDiff !== 0)
                ? `<span style="color:${r.lastDiff < 0 ? 'var(--accent-red,#dc2626)' : 'var(--accent-blue)'};font-weight:700;">${r.lastDiff > 0 ? '+' : ''}${_fmtStockQty(r.lastDiff)}</span>`
                : (r.lastDate ? '<span style="color:var(--text-muted);">일치</span>' : '-');
            return `<tr style="${overdue ? 'background:rgba(220,38,38,0.05);' : ''}">
                <td style="padding:8px 10px;font-weight:600;white-space:nowrap;">${_escapeHtml(label)}</td>
                <td style="text-align:right;padding:8px 10px;white-space:nowrap;">${_fmtStockQty(r.stock)}</td>
                <td style="padding:8px 10px;white-space:nowrap;font-size:0.82rem;">${lastCell}</td>
                <td style="text-align:right;padding:8px 10px;white-space:nowrap;font-size:0.82rem;">${diffCell}</td>
                <td style="padding:8px 10px;white-space:nowrap;">
                    <button type="button" class="btn btn-sm btn-primary"
                        onclick="UIUtils.closeModal();setTimeout(()=>LaserStandbyModule.openAdjustModal('${enc}', false, true),80);">실사 입력</button>
                </td>
            </tr>`;
        }).join('') : `<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted);">재공 재고가 있는 품목이 없습니다.</td></tr>`;

        const neverCount = rows.filter(function(r) { return !r.lastDate; }).length;
        const overdueCount = rows.filter(function(r) { return _isStocktakeOverdue(r.lastDate); }).length;

        UIUtils.showModal('레이저 대기품 재고실사', `
            <div style="font-size:0.82rem;color:var(--text-secondary);margin-bottom:10px;line-height:1.5;">
                레이저 작업이 MES 기록 없이 진행되면(미기록 소진) 시스템 재고는 시간이 지날수록 실제보다 부풀어 오르며,
                이는 이력 대사만으로는 잡히지 않습니다. <strong>${STOCKTAKE_CYCLE_DAYS}일</strong> 주기로
                실사 이력이 없거나 오래된 품목부터 세어 반영하세요.
                ${overdueCount > 0 ? `<strong style="color:var(--accent-red,#dc2626);"> 실사 필요 ${overdueCount}종${neverCount ? ` (미실시 ${neverCount}종 포함)` : ''}.</strong>` : ''}
            </div>
            <div class="data-table-wrapper" style="overflow-x:auto;max-height:60vh;overflow-y:auto;">
                <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">
                    <thead>
                        <tr>
                            <th style="white-space:nowrap;">품목</th>
                            <th style="text-align:right;white-space:nowrap;">전산 재고</th>
                            <th style="white-space:nowrap;">마지막 실사일</th>
                            <th style="text-align:right;white-space:nowrap;">직전 실사 차이</th>
                            <th style="white-space:nowrap;"></th>
                        </tr>
                    </thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal();setTimeout(()=>LaserStandbyModule.openStocktakeHistory(),80);">실사 이력 전체보기</button>
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
        `, 'lg');
    }

    async function openStocktakeHistory() {
        await _ensureStocktakeLogLoaded();
        const entries = [..._stocktakeLog].sort(function(a, b) {
            return String(b.at || b.date || '').localeCompare(String(a.at || a.date || ''));
        });
        const rows = entries.length ? entries.map(function(e) {
            const label = [e.carModel, e.partName, e.color && e.color !== '-' ? e.color : ''].filter(Boolean).join(' · ');
            const diff = Number(e.diff) || 0;
            const diffColor = diff < 0 ? 'var(--accent-red,#dc2626)' : (diff > 0 ? 'var(--accent-blue)' : 'var(--text-muted)');
            return `<tr>
                <td style="white-space:nowrap;padding:8px 10px;font-size:0.8rem;">${_escapeHtml(e.date || (e.at || '').slice(0, 10) || '-')}</td>
                <td style="padding:8px 10px;font-weight:600;">${_escapeHtml(label)}</td>
                <td style="text-align:right;padding:8px 10px;white-space:nowrap;">${_fmtStockQty(e.before)}</td>
                <td style="text-align:right;padding:8px 10px;white-space:nowrap;">${_fmtStockQty(e.after)}</td>
                <td style="text-align:right;padding:8px 10px;font-weight:700;white-space:nowrap;color:${diffColor};">${diff > 0 ? '+' : ''}${_fmtStockQty(diff)}</td>
                <td style="padding:8px 10px;font-size:0.82rem;color:var(--text-secondary);">${_escapeHtml(e.reason || '(사유 미입력)')}</td>
                <td style="padding:8px 10px;font-size:0.8rem;color:var(--text-muted);white-space:nowrap;">${_escapeHtml(e.author || e.authorId || '-')}</td>
            </tr>`;
        }).join('') : `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-muted);">실사 이력이 없습니다.</td></tr>`;

        UIUtils.showModal('레이저 대기품 재고실사 이력', `
            <div style="font-size:0.82rem;color:var(--text-secondary);margin-bottom:10px;">
                실사 입력으로 기록된 전체 이력입니다. 특정 품목이 반복적으로 (−) 차이가 난다면
                해당 라인·작업조의 레이저 작업 기록 누락을 의심해 보세요.
            </div>
            <div class="data-table-wrapper" style="overflow-x:auto;max-height:60vh;overflow-y:auto;">
                <table class="data-table" style="width:max-content;min-width:100%;border-collapse:collapse;">
                    <thead>
                        <tr>
                            <th style="white-space:nowrap;">실사일</th>
                            <th style="white-space:nowrap;">품목</th>
                            <th style="text-align:right;white-space:nowrap;">실사 전</th>
                            <th style="text-align:right;white-space:nowrap;">실사 후</th>
                            <th style="text-align:right;white-space:nowrap;">차이</th>
                            <th style="white-space:nowrap;">사유</th>
                            <th style="white-space:nowrap;">작성자</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal();setTimeout(()=>LaserStandbyModule.openStocktakeBoard(),80);">← 실사 게시판</button>
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
        `, 'lg');
    }

    // ── 레이져 대기품 일괄 재고 실사 ────────────────────────────────────
    // 잔량 실사와 같이 LOT별로 장부 vs 실사 수량을 한 화면에서 입력한다.
    // 체크된 품목은 수량이 같아도 실사 이력·현재고 기준점으로 남긴다(정기 순환).
    async function openBulkStocktake() {
        if (!_canAdjustStandby()) {
            UIUtils.toast('수정 권한이 있는 사용자만 재고실사를 진행할 수 있습니다.', 'warning');
            return;
        }
        await _ensureManualOverridesLoaded();
        await _ensureStocktakeLogLoaded();
        const { stockItems } = _buildInventorySnapshot();
        const rows = (stockItems || []).filter(function(item) {
            return (Number(item.stockQty) || 0) > 0;
        });
        if (!rows.length) {
            UIUtils.toast('실사할 대기 재고가 없습니다.', 'info');
            return;
        }
        const pendingByKey = _pendingInboundQtyByKey();
        const today = (UIUtils.today && UIUtils.today()) || new Date().toISOString().slice(0, 10);
        const totalNow = rows.reduce(function(s, r) {
            return s + (Number(r.stockQty) || 0);
        }, 0);
        const cars = [...new Set(rows.map(function(r) { return r.carModel || ''; }).filter(Boolean))]
            .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });

        let lineSeq = 0;
        const bodyRows = rows.map(function(item, pi) {
            const key = item.key || _itemKey(item.carModel, item.partName, item.color);
            const cur = Math.round(Number(item.stockQty) || 0);
            let lotRows = [];
            try { lotRows = _buildLotBalanceRows(key, item) || []; }
            catch (e) { lotRows = []; }
            const lotLines = [];
            let lotSum = 0;
            lotRows.forEach(function(l) {
                const q = Math.round(Number(l.qty) || 0);
                if (q <= 0) return;
                const pl = String(l.paintLot || '').trim();
                const il = String(l.lotNo || l.injectionLot || '').trim();
                const placeholder = _isStandbyLotPlaceholder(pl) || _isStandbyLotPlaceholder(il);
                lotLines.push({
                    kind: placeholder ? 'unassigned' : 'lot',
                    paintLot: pl,
                    injLot: il,
                    book: q
                });
                lotSum += q;
            });
            let unassigned = Math.max(0, cur - lotSum);
            const lines = lotLines.slice();
            if (!lines.length) {
                lines.push({ kind: 'legacy', paintLot: '', injLot: '', book: cur });
            } else if (unassigned > 0) {
                lines.push({ kind: 'unassigned', paintLot: '', injLot: '', book: unassigned });
            }
            const cm = _escapeHtml(item.carModel || '-');
            const pn = _escapeHtml(item.partName || '-');
            const cl = _escapeHtml((item.color && item.color !== '-') ? (_standbyDisplayColor(item.carModel, item.partName, item.color) || item.color) : '-');
            const pendingQty = pendingByKey[key] || 0;
            return lines.map(function(ln, li) {
                const seq = lineSeq++;
                const first = li === 0;
                const lotLabel = ln.kind === 'lot'
                    ? `<span style="font-variant-numeric:tabular-nums;">${_escapeHtml(ln.paintLot)}</span>`
                    : '<span style="color:var(--text-muted);">LOT 미지정</span>';
                const injLabel = ln.kind === 'lot'
                    ? `<span style="font-variant-numeric:tabular-nums;">${_escapeHtml(ln.injLot)}</span>`
                    : '<span style="color:var(--text-muted);">-</span>';
                return `<tr data-row="1" data-seq="${seq}" data-pi="${pi}" data-line="${li}"
                        data-kind="${ln.kind}" data-cur="${ln.book}"
                        data-cm="${_escapeAttr(item.carModel || '')}" data-pn="${_escapeAttr(item.partName || '')}" data-cl="${_escapeAttr(item.color || '')}"
                        data-key="${_escapeAttr(key)}" data-pending="${pendingQty > 0 ? '1' : ''}"
                        data-pl="${_escapeAttr(ln.paintLot)}" data-il="${_escapeAttr(ln.injLot)}"
                        style="${first ? '' : 'background:rgba(148,163,184,0.05);'}${pendingQty > 0 ? 'background:rgba(217,119,6,0.08);' : ''}">
                    <td style="text-align:center;white-space:nowrap;"><input type="checkbox" id="lsbStChk${seq}" ${pendingQty > 0 ? 'disabled title="입고 확인 대기 중인 품목은 먼저 입고처리를 한 뒤 실사하세요"' : 'checked'}></td>
                    <td style="white-space:nowrap;${first ? '' : 'color:var(--text-muted);'}">${first ? cm : ''}</td>
                    <td style="white-space:nowrap;${first ? '' : 'color:var(--text-muted);'}">${first ? pn : `<span style="padding-left:12px;">↳</span>`}${first && pendingQty > 0 ? ` <span style="font-size:0.7rem;font-weight:700;color:#b45309;border:1px solid rgba(217,119,6,.45);border-radius:999px;padding:1px 6px;">입고 확인 대기 ${UIUtils.formatNumber(pendingQty)}</span>` : ''}</td>
                    <td style="white-space:nowrap;${first ? '' : 'color:var(--text-muted);'}">${first ? cl : ''}</td>
                    <td style="white-space:nowrap;">${lotLabel}</td>
                    <td style="white-space:nowrap;">${injLabel}</td>
                    <td style="text-align:right;color:var(--accent-orange,#f59e0b);font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;">${UIUtils.formatNumber(ln.book)}</td>
                    <td style="text-align:right;white-space:nowrap;">
                        <input type="number" id="lsbStTgt${seq}" value="${ln.book}" min="0"
                            style="width:auto;min-width:5em;text-align:right;" class="form-input">
                    </td>
                </tr>`;
            }).join('');
        }).join('');

        UIUtils.showModal('레이져 대기품 재고 실사', `
            <div style="background:rgba(22,163,74,0.07);border:1px solid rgba(22,163,74,0.22);border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:0.82rem;color:var(--text-secondary);line-height:1.5;">
                품목의 보유 <strong>LOT별</strong>로 <strong>실사 수량</strong>(실제 창고 수량)을 입력하세요. 기본값은 <strong>현재 장부 수량</strong>입니다. 틀린 LOT만 고치면 됩니다.<br>
                <strong>${STOCKTAKE_CYCLE_DAYS}일</strong> 주기로 전 품목을 순환 실사하세요. 수량이 같아도 체크된 품목은 실사 이력에 남아 다음 주기의 기준이 됩니다.
                장부보다 많거나 적어도 모두 반영됩니다. 신규 LOT 추가는 품목 상세의 수량 보정에서 하세요.
            </div>
            <div class="form-row" style="margin-bottom:12px;">
                <div class="form-group">
                    <label class="form-label">실사 기준일</label>
                    <input type="date" class="form-input" id="lsbStDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">차종 필터</label>
                    <select class="form-select" id="lsbStFilterCar" onchange="LaserStandbyModule.filterBulkStocktake()">
                        <option value="">전체 차종</option>
                        ${cars.map(function(c) { return `<option value="${_escapeAttr(c)}">${_escapeHtml(c)}</option>`; }).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">실사 입력자</label>
                    <input type="text" class="form-input" value="${_escapeAttr(_currentAuthorName() || '로그인 사용자 확인 필요')}" readonly>
                </div>
                <div class="form-group">
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="lsbStNote" placeholder="정기 재고실사" value="정기 재고실사">
                </div>
            </div>
            <div class="data-table-wrapper" style="overflow-x:auto;max-height:46vh;overflow-y:auto;border:1px solid var(--border-color);border-radius:8px;">
                <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;margin:0;font-size:0.82rem;">
                    <thead><tr>
                        <th style="text-align:center;white-space:nowrap;"><input type="checkbox" id="lsbStChkAll" checked onclick="LaserStandbyModule.toggleAllBulkStocktake(this)"></th>
                        <th style="white-space:nowrap;">차종</th>
                        <th style="white-space:nowrap;">품명</th>
                        <th style="white-space:nowrap;">컬러</th>
                        <th style="white-space:nowrap;">도장 LOT</th>
                        <th style="white-space:nowrap;">사출 LOT</th>
                        <th style="text-align:right;white-space:nowrap;">장부 수량</th>
                        <th style="text-align:right;white-space:nowrap;">실사 수량</th>
                    </tr></thead>
                    <tbody id="lsbStRows">${bodyRows}</tbody>
                </table>
            </div>
            <div style="margin-top:10px;font-size:0.8rem;color:var(--text-muted);">
                대상 <span id="lsbStCount">${rows.length}</span>개 품목 · 장부 합계 <strong id="lsbStSum" style="color:var(--accent-orange,#f59e0b);">${UIUtils.formatNumber(totalNow)}</strong> EA
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserStandbyModule.saveBulkStocktake()">재고 실사 반영</button>
        `, 'lg');
    }

    function filterBulkStocktake() {
        const car = (document.getElementById('lsbStFilterCar') || {}).value || '';
        const trs = document.querySelectorAll('#lsbStRows tr[data-row]');
        const shownPi = {};
        let sum = 0;
        trs.forEach(function(tr) {
            const match = !car || (tr.getAttribute('data-cm') || '') === car;
            tr.style.display = match ? '' : 'none';
            if (match) {
                shownPi[tr.getAttribute('data-pi')] = true;
                sum += Math.round(Number(tr.getAttribute('data-cur')) || 0);
            }
        });
        const cntEl = document.getElementById('lsbStCount');
        if (cntEl) cntEl.textContent = String(Object.keys(shownPi).length);
        const sumEl = document.getElementById('lsbStSum');
        if (sumEl) sumEl.textContent = UIUtils.formatNumber(sum);
        const allEl = document.getElementById('lsbStChkAll');
        if (allEl) allEl.checked = true;
        toggleAllBulkStocktake(allEl);
    }

    function toggleAllBulkStocktake(src) {
        const on = !!(src && src.checked);
        document.querySelectorAll('#lsbStRows tr[data-row]').forEach(function(tr) {
            if (tr.style.display === 'none') return;
            const cb = tr.querySelector('input[type=checkbox]');
            if (cb && !cb.disabled) cb.checked = on;
        });
    }

    async function saveBulkStocktake() {
        if (!_canAdjustStandby()) {
            UIUtils.toast('수정 권한이 있는 사용자만 재고실사를 저장할 수 있습니다.', 'warning');
            return;
        }
        const date = (document.getElementById('lsbStDate') || {}).value
            || ((UIUtils.today && UIUtils.today()) || new Date().toISOString().slice(0, 10));
        const note = ((document.getElementById('lsbStNote') || {}).value || '').trim() || '정기 재고실사';
        const author = _currentAuthorName();

        const trs = Array.prototype.slice.call(document.querySelectorAll('#lsbStRows tr[data-row]'));
        const byProd = {};
        trs.forEach(function(tr) {
            if (tr.style.display === 'none') return;
            const pi = tr.getAttribute('data-pi');
            const seq = tr.getAttribute('data-seq');
            const chk = document.getElementById('lsbStChk' + seq);
            if (!(chk && chk.checked) || chk.disabled) return;
            if (tr.getAttribute('data-pending') === '1') return;
            const book = Math.round(Number(tr.getAttribute('data-cur')) || 0);
            const counted = Math.max(0, Math.round(Number((document.getElementById('lsbStTgt' + seq) || {}).value) || 0));
            if (!byProd[pi]) {
                byProd[pi] = {
                    key: tr.getAttribute('data-key') || '',
                    carModel: tr.getAttribute('data-cm') || '',
                    partName: tr.getAttribute('data-pn') || '',
                    color: tr.getAttribute('data-cl') || '',
                    book: 0,
                    counted: 0,
                    lots: []
                };
            }
            const p = byProd[pi];
            p.book += book;
            p.counted += counted;
            if (counted <= 0) return;
            const pl = String(tr.getAttribute('data-pl') || '').trim();
            const il = String(tr.getAttribute('data-il') || '').trim();
            if (!_isStandbyLotPlaceholder(pl) && !_isStandbyLotPlaceholder(il)) {
                p.lots.push({ paintLot: pl, injectionLot: il, qty: counted });
            } else {
                p.lots.push({ paintLot: pl || '-', injectionLot: il || '(미확인)', qty: counted });
            }
        });

        const targets = Object.keys(byProd).map(function(pi) { return byProd[pi]; });
        if (!targets.length) {
            UIUtils.toast('체크된 품목이 없습니다.', 'info');
            return;
        }

        let plus = 0;
        let minus = 0;
        let same = 0;
        targets.forEach(function(t) {
            const d = t.counted - t.book;
            if (d > 0) plus += d;
            else if (d < 0) minus += -d;
            else same += 1;
        });
        const changed = targets.length - same;
        const msg = `${targets.length}개 품목의 재고 실사를 반영합니다.`
            + (changed ? ` 차이 있는 품목 ${changed}개 · 감소 ${UIUtils.formatNumber(minus)} EA · 증가 ${UIUtils.formatNumber(plus)} EA.` : ' 장부와 일치합니다.')
            + (same && changed ? ` 일치 ${same}개도 실사 이력에 남습니다.` : '')
            + ' 반영할까요?';

        UIUtils.confirm(msg, async function() {
            await _applyBulkStocktake(targets, date, note, author);
        });
    }

    async function _applyBulkStocktake(targets, date, note, author) {
        await _ensureManualOverridesLoaded();
        await _ensureStocktakeLogLoaded();
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const injectionMaterials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const effectiveAt = new Date().toISOString();
        const stocktakeDate = String(date || '').slice(0, 10)
            || ((UIUtils.today && UIUtils.today()) || effectiveAt.slice(0, 10));
        let done = 0;
        let skippedGhost = 0;

        try {
            for (let i = 0; i < targets.length; i++) {
                const t = targets[i];
                const identity = _canonicalStandbyRecord(
                    { carModel: t.carModel, partName: t.partName, color: t.color },
                    products,
                    injectionMaterials
                );
                if (identity && identity._unmatchedProduct) {
                    skippedGhost++;
                    continue;
                }
                const carModel = (identity && identity.carModel) || t.carModel;
                const partName = (identity && identity.partName) || t.partName;
                const color = (identity && identity.color) || t.color;
                const nextKey = _itemKey(carModel, partName, color);
                const actualQty = Math.max(0, Math.round(Number(t.counted) || 0));
                const effectiveLots = (t.lots || []).filter(function(lot) {
                    return lot && (Number(lot.qty) || 0) > 0;
                }).map(function(lot) {
                    return {
                        paintLot: lot.paintLot || '-',
                        injectionLot: lot.injectionLot || '(미확인)',
                        qty: Math.max(0, Math.round(Number(lot.qty) || 0))
                    };
                });
                const paintLot = [...new Set(effectiveLots.map(function(lot) { return lot.paintLot; }).filter(function(v) { return !_isStandbyLotPlaceholder(v); }))].join(', ');
                const injectionLot = [...new Set(effectiveLots.map(function(lot) { return lot.injectionLot; }).filter(function(v) { return !_isStandbyLotPlaceholder(v); }))].join(', ');

                const currentIndex = _manualOverrides.findIndex(function(item) {
                    return _itemKey(item.carModel, item.partName, item.color) === nextKey
                        || _itemKey(item.carModel, item.partName, item.color) === t.key;
                });
                const nextRecord = {
                    id: currentIndex >= 0 ? _manualOverrides[currentIndex].id : Storage.generateId(),
                    carModel: carModel,
                    partName: partName,
                    color: color,
                    actualQty: actualQty,
                    paintLot: paintLot,
                    injectionLot: injectionLot,
                    lots: actualQty > 0 ? effectiveLots : [],
                    manualType: 'edit',
                    isStocktake: true,
                    note: note,
                    author: author,
                    effectiveAt: effectiveAt,
                    updatedAt: effectiveAt
                };
                _manualOverrides = _manualOverrides.filter(function(item, index) {
                    if (index === currentIndex) return false;
                    return _itemKey(item.carModel, item.partName, item.color) !== nextKey;
                });
                _manualOverrides.push(nextRecord);

                _stocktakeLog.push({
                    id: Storage.generateId(),
                    key: nextKey,
                    carModel: carModel,
                    partName: partName,
                    color: color,
                    before: Math.max(0, Math.round(Number(t.book) || 0)),
                    after: actualQty,
                    diff: actualQty - Math.max(0, Math.round(Number(t.book) || 0)),
                    reason: note,
                    author: author,
                    authorId: (function() {
                        const u = _currentUser();
                        return u ? String(u.id || u.username || '') : '';
                    })(),
                    source: 'bulk',
                    date: stocktakeDate,
                    at: effectiveAt
                });
                done++;
            }
            await _saveManualOverrides();
            await _saveStocktakeLog();
        } catch (e) {
            console.error('[LaserStandby] saveBulkStocktake failed:', e);
            UIUtils.toast('재고 실사 반영 중 오류가 발생했습니다. ' + done + '건까지 반영됨: ' + (e && e.message ? e.message : '오류'), 'error');
            renderAll();
            return;
        }

        if (done === 0) {
            UIUtils.toast(skippedGhost
                ? '제품 마스터에 없는 품목은 실사할 수 없습니다. 품명을 수정한 뒤 다시 시도하세요.'
                : '반영할 품목이 없습니다.', 'warning');
            return;
        }

        UIUtils.closeModal();
        renderAll();
        const ghostNote = skippedGhost ? ` (마스터 미등록 ${skippedGhost}종 제외)` : '';
        UIUtils.toast(`레이져 대기품 재고 실사 ${done}개 품목 반영 완료${ghostNote}`, 'success');
    }

    function _collectStandbyMismatch(stockItems) {
        const result = [];
        (stockItems || []).forEach(function(item) {
            const key = item.key || (item.carModel + '||' + item.partName + '||' + (item.color || ''));
            const stock = item.stockQty != null ? item.stockQty : ((item.inQty || 0) - (item.outQty || 0));
            let info;
            try {
                info = _computeReplayMismatch(stock, _buildDetailRowsFromItem(key, item, { targetStock: stock }), item.unmatchedQty);
            } catch (e) {
                return;
            }
            if (!info || !info.mismatch) return;
            result.push({
                key: key,
                carModel: item.carModel || '',
                partName: item.partName || '',
                color: item.color || '',
                stock: info.stock,
                replayedStock: info.replayedStock,
                diff: Math.abs((Number(info.stock) || 0) - (Number(info.replayedStock) || 0))
            });
        });
        result.sort(function(a, b) {
            return (b.diff - a.diff)
                || String(a.carModel).localeCompare(String(b.carModel))
                || String(a.partName).localeCompare(String(b.partName));
        });
        return result;
    }

    function renderMismatchWarn(stockItems) {
        const el = document.getElementById('lsbMismatchWarn');
        if (!el) return;
        const list = _collectStandbyMismatch(stockItems);
        if (!list.length) {
            el.innerHTML = '';
            return;
        }
        const accent = 'var(--accent-red,#dc2626)';
        const preview = list.slice(0, 8).map(function(i) {
            const label = [i.carModel, i.partName, i.color && i.color !== '-' ? i.color : '']
                .filter(Boolean).join(' · ');
            const enc = encodeURIComponent(i.key);
            const tip = `표시 재고 ${UIUtils.formatNumber(i.stock)} / 이력 재생 ${UIUtils.formatNumber(i.replayedStock)}`;
            return `<button type="button"
                onclick="LaserStandbyModule._showItemDetail('${enc}', event)"
                title="${_escapeHtml(tip)}"
                style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px solid rgba(220,38,38,0.45);
                       border-radius:999px;background:rgba(255,255,255,0.75);cursor:pointer;font-size:0.74rem;
                       color:var(--text-primary);font-family:inherit;white-space:nowrap;">
                ${_escapeHtml(label)}
                <strong style="color:${accent};">${UIUtils.formatNumber(i.stock)}</strong>
                <span style="color:var(--text-muted);">≠</span>
                <strong style="color:${accent};">${UIUtils.formatNumber(i.replayedStock)}</strong>
            </button>`;
        }).join('');
        const more = list.length > 8
            ? `<span style="font-size:0.74rem;color:var(--text-muted);">+${list.length - 8}종</span>`
            : '';
        el.innerHTML = `
        <div style="margin-bottom:14px;padding:12px 14px;background:rgba(220,38,38,0.07);
                    border:1px solid rgba(220,38,38,0.38);border-radius:8px;line-height:1.45;">
            <div style="display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="font-size:1.15rem;color:${accent};flex-shrink:0;margin-top:1px;">error</span>
                <div style="flex:1;min-width:200px;">
                    <div style="font-size:0.88rem;font-weight:700;color:${accent};">
                        이력·재고 불일치
                        <span style="font-weight:600;color:var(--text-secondary);margin-left:6px;">
                            ${list.length}종
                        </span>
                    </div>
                    <div style="font-size:0.76rem;color:var(--text-secondary);margin-top:3px;">
                        표시 재고와 입출고 이력 재생 수량이 다릅니다. 품목을 클릭해 상세에서 원인을 확인하세요.
                    </div>
                    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;align-items:center;">
                        ${preview}${more}
                    </div>
                </div>
            </div>
        </div>`;
    }

    function renderUnassignedWarn(stockItems) {
        const el = document.getElementById('lsbUnassignedWarn');
        if (!el) return;
        const list = _collectStandbyUnassigned(stockItems)
            .filter(function(item) { return !_isUnassignedLotAcked(item); });
        if (!list.length) {
            el.innerHTML = '';
            return;
        }
        const totalQty = list.reduce(function(s, i) { return s + (Number(i.qty) || 0); }, 0);
        const accent = 'var(--accent-orange,#f59e0b)';
        const preview = list.slice(0, 6).map(function(i) {
            const label = [i.carModel, i.partName, i.color && i.color !== '-' ? i.color : '']
                .filter(Boolean).join(' · ');
            const enc = encodeURIComponent(i.key);
            return `<button type="button"
                onclick="LaserStandbyModule._showItemDetail('${enc}', event)"
                style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px dashed rgba(245,158,11,0.55);
                       border-radius:999px;background:rgba(255,255,255,0.7);cursor:pointer;font-size:0.74rem;
                       color:var(--text-primary);font-family:inherit;white-space:nowrap;">
                ${_escapeHtml(label)} <strong style="color:${accent};">${UIUtils.formatNumber(i.qty)} EA</strong>
            </button>`;
        }).join('');
        const more = list.length > 6
            ? `<span style="font-size:0.74rem;color:var(--text-muted);">+${list.length - 6}종</span>`
            : '';
        el.innerHTML = `
        <div style="margin-bottom:14px;padding:12px 14px;background:rgba(245,158,11,0.10);
                    border:1px solid rgba(245,158,11,0.38);border-radius:8px;line-height:1.45;">
            <div style="display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="font-size:1.15rem;color:${accent};flex-shrink:0;margin-top:1px;">warning</span>
                <div style="flex:1;min-width:200px;">
                    <div style="font-size:0.88rem;font-weight:700;color:${accent};">
                        LOT 미지정 경고
                        <span style="font-weight:600;color:var(--text-secondary);margin-left:6px;">
                            ${list.length}종 · ${UIUtils.formatNumber(totalQty)} EA
                        </span>
                    </div>
                    <div style="font-size:0.76rem;color:var(--text-secondary);margin-top:3px;">
                        도장/사출 LOT가 없는 대기 재고가 있습니다. 품목 상세에서 수량 보정·수동입출고로 LOT를 등록하세요.
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">
                        ${_isAdminUser() ? `<button type="button" class="btn btn-sm btn-outline"
                            onclick="event.stopPropagation();LaserStandbyModule.ackUnassignedLotWarning()"
                            style="font-size:0.72rem;padding:3px 9px;">
                            <span class="material-symbols-outlined" style="font-size:0.9rem;vertical-align:-2px;">verified</span>
                            관리자 확인 후 경고 삭제
                        </button>` : `<span style="font-size:0.72rem;color:var(--text-muted);">관리자 확인 후 경고를 삭제할 수 있습니다.</span>`}
                    </div>
                    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;align-items:center;">
                        ${preview}${more}
                    </div>
                </div>
            </div>
        </div>`;
    }

    // ── 입고 대기(확인) 카드 ─────────────────────────────────────────────
    function renderInboundPendingCard(list) {
        const el = document.getElementById('lsbInboundPending');
        if (!el) return;
        if (!list || !list.length) { el.innerHTML = ''; return; }
        const canConfirm = _canAdjustStandby();
        const accent = 'var(--accent-blue,#2563eb)';
        const totalQty = list.reduce(function(s, i) { return s + (Number(i.paintQty) || 0); }, 0);
        const rows = list.map(function(i) {
            const enc = encodeURIComponent(i.sourceId);
            const typeEnc = encodeURIComponent(i.sourceType || DB.STORES.PAINTING_WORK);
            const label = [i.carModel, i.partName, i.color && i.color !== '-' ? i.color : ''].filter(Boolean).join(' · ');
            const action = canConfirm
                ? `<button type="button" class="btn btn-sm btn-primary" style="padding:3px 10px;font-size:0.74rem;"
                        title="산출수량과 다를 때 여기서 실입고수량을 입력·보정합니다"
                        onclick="LaserStandbyModule.openInboundConfirmModal('${enc}','${typeEnc}')">입고처리 · 수량보정</button>`
                : `<span style="font-size:0.72rem;color:var(--text-muted);">운영자 확인 대기</span>`;
            return `<tr>
                <td style="white-space:nowrap;">${_escapeHtml(i.paintingDate || '-')}</td>
                <td style="white-space:nowrap;">${_escapeHtml(i.line || '-')}</td>
                <td>${_escapeHtml(label)}</td>
                <td style="text-align:right;font-weight:600;white-space:nowrap;">${UIUtils.formatNumber(i.paintQty)}</td>
                <td style="white-space:nowrap;font-family:monospace;font-size:0.8rem;">${_escapeHtml(i.injLot || '-')}</td>
                <td style="text-align:right;white-space:nowrap;">${action}</td>
            </tr>`;
        }).join('');
        el.innerHTML = `
        <div style="margin-bottom:14px;padding:12px 14px;background:rgba(37,99,235,0.06);
                    border:1px solid rgba(37,99,235,0.30);border-radius:8px;">
            <div style="display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                <span class="material-symbols-outlined" style="font-size:1.15rem;color:${accent};margin-top:1px;">pending_actions</span>
                <div style="flex:1;min-width:220px;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <strong style="font-size:0.9rem;color:${accent};">입고 확인 대기</strong>
                        <span style="font-size:0.78rem;color:var(--text-secondary);">
                            ${list.length}건 · 산출 ${UIUtils.formatNumber(totalQty)} EA
                        </span>
                        ${(typeof AuthModule !== 'undefined' && AuthModule.incomingInspNotifyAdminButtonHtml)
                            ? AuthModule.incomingInspNotifyAdminButtonHtml('laser_inbound', { small: true })
                            : ''}
                    </div>
                    <div style="margin-top:6px;padding:8px 10px;border-radius:6px;background:rgba(37,99,235,0.08);border:1px solid rgba(37,99,235,0.18);font-size:0.78rem;line-height:1.5;color:var(--text-secondary);">
                        <div>아래 건은 <strong>아직 재공 재고에 반영되지 않았습니다.</strong></div>
                        <div style="margin-top:2px;">
                            오른쪽 <strong style="color:${accent};">「입고처리 · 수량보정」</strong>으로 입고 확인하면
                            실입고수량이 재공 재고에 반영됩니다.
                        </div>
                    </div>
                </div>
            </div>
            <div class="data-table-wrapper" style="overflow-x:auto;">
                <table class="data-table" style="width:100%;font-size:0.82rem;">
                    <thead><tr>
                        <th style="white-space:nowrap;">도장작업일</th>
                        <th style="white-space:nowrap;">라인</th>
                        <th>차종 · 품명 · 컬러</th>
                        <th style="text-align:right;white-space:nowrap;">산출수량</th>
                        <th style="white-space:nowrap;">사출 LOT</th>
                        <th style="text-align:right;white-space:nowrap;">처리</th>
                    </tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        </div>`;
    }

    // 입고처리 모달 — pending(미확인) 또는 기존 확인 레코드(재확인) 모두 처리.
    function _inboundSourceStore(sourceType) {
        return sourceType === 'injection_direct_laser' ? DB.STORES.INJECTION_INVENTORY : DB.STORES.PAINTING_WORK;
    }

    // 도장 작업 LOT의 수량 — 도장에서 LOT별 실수량을 보정했다면 그 값(actualQty)을, 아니면 투입(포장) 수량을 쓴다.
    // 레이져 입고 확인의 LOT 배분 기준이 되므로, 포장 오차가 레이져 LOT 관리로 번지지 않게 실수량을 우선한다.
    function _workLotQty(l) {
        if (!l) return 0;
        const a = l.actualQty;
        return (a != null && a !== '' && isFinite(Number(a))) ? Number(a) : l.qty;
    }

    async function openInboundConfirmModal(sourceIdEnc, sourceTypeEnc) {
        if (!_canAdjustStandby()) {
            UIUtils.toast('입고 처리 권한이 있는 레이저 운영자(수정)만 처리할 수 있습니다.', 'warning');
            return;
        }
        await _ensureInboundConfirmLoaded();
        await _ensureNotifyRecipientsLoaded();
        const sourceId = decodeURIComponent(sourceIdEnc || '');
        const sourceType = decodeURIComponent(sourceTypeEnc || '') || DB.STORES.PAINTING_WORK;
        const isDirectLaser = sourceType === 'injection_direct_laser';
        const raw = Storage.getById(_inboundSourceStore(sourceType), sourceId);
        if (!raw) {
            UIUtils.toast(isDirectLaser ? '사출 출고 기록을 찾을 수 없습니다.' : '도장 실적을 찾을 수 없습니다.', 'warning');
            return;
        }
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const injectionMaterials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const w = _canonicalStandbyRecord(raw, products, injectionMaterials);
        const paintQty = isDirectLaser ? (Number(w.quantity) || 0) : (Number(w.productionQty) || 0);
        const sourceDateTime = isDirectLaser ? _recordedDateTime(w, w.date || '', '') : _paintingWorkDateTime(w);
        const existing = _getInboundConfirm(sourceId);
        const paintLot = isDirectLaser
            ? String(w.date || '').replace(/-/g, '').slice(2, 8)
            : String(_paintingWorkDateTime(w) || w.date || '').replace(/-/g, '').slice(2, 8);
        const initialLots = (existing && Array.isArray(existing.lots) && existing.lots.length > 0)
            ? existing.lots
            : ((Array.isArray(w.lots) && w.lots.length > 0)
                ? w.lots.map(function(l) { return { paintLot: paintLot, injectionLot: String((l && l.lotNo) || '').trim(), qty: _normalizeQty(_workLotQty(l)) }; })
                : [{ paintLot: paintLot, injectionLot: String(w.lotNo || '').trim(), qty: paintQty }]);
        const actualDefault = existing ? _normalizeQty(existing.actualQty) : paintQty;
        const label = [w.carModel, w.partName, w.color && w.color !== '-' ? w.color : ''].filter(Boolean).join(' · ');
        const initialNeedsFollowUp = _standbyDiffNeedsFollowUp(paintQty, actualDefault);

        UIUtils.showModal(existing ? '레이저 입고 확인 (재확인)' : '레이저 입고 확인', `
            <input type="hidden" id="lsbConfirmSourceId" value="${_escapeAttr(sourceId)}">
            <input type="hidden" id="lsbConfirmSourceType" value="${_escapeAttr(sourceType)}">
            <input type="hidden" id="lsbConfirmPaintQty" value="${paintQty}">
            <div style="background:rgba(37,99,235,0.06);border:1px solid rgba(37,99,235,0.15);border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:0.84rem;">
                <div style="color:var(--text-secondary);margin-bottom:4px;">${_escapeHtml(label)}</div>
                <div>${isDirectLaser ? '사출 출고수량' : '도장 산출수량'} <strong style="color:var(--accent-blue);">${UIUtils.formatNumber(paintQty)} EA</strong>
                    <span style="color:var(--text-muted);margin-left:6px;">(${_escapeHtml(w.line || (isDirectLaser ? '레이져' : '-'))} · ${_escapeHtml(sourceDateTime || '-')})</span></div>
                <div style="margin-top:8px;padding:8px 10px;border-radius:6px;background:#fff;border:1px dashed rgba(37,99,235,0.35);font-size:0.78rem;line-height:1.45;color:var(--text-secondary);">
                    <strong style="color:var(--accent-blue);">수량 수정 위치:</strong>
                    아래 <strong>실입고수량</strong>에 실제 입고된 수량을 입력하세요.
                    산출과 다르면 오차가 자동 계산되고, 저장 시 재공 재고가 보정됩니다.
                </div>
            </div>
            <div class="form-row" style="margin-bottom:12px;">
                <div class="form-group">
                    <label class="form-label">실입고수량 (EA) <span style="color:var(--accent-red)">*</span>
                        <span style="font-size:0.72rem;color:var(--text-muted);font-weight:400;">← 수량이 안 맞으면 여기서 수정</span></label>
                    <input type="number" class="form-input" id="lsbConfirmActualQty" value="${actualDefault}" min="0"
                        oninput="LaserStandbyModule.onConfirmQtyInput(this.value)">
                </div>
                <div class="form-group">
                    <label class="form-label">오차 (산출−실입고)</label>
                    <div id="lsbConfirmDiff" style="padding:9px 0;font-weight:700;">0</div>
                </div>
            </div>
            <div id="lsbConfirmNotifyOuter" style="display:${initialNeedsFollowUp ? 'block' : 'none'};margin-bottom:12px;">
                ${_renderStandbyNotifyDisplay()}
            </div>
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:12px;">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                    <div>
                        <strong style="font-size:0.85rem;">LOT별 입고 배분</strong>
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">도장·사출 LOT는 YYMMDD(6자리) 필수 · LOT 수량 합계 = 실입고수량</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-outline" onclick="LaserStandbyModule.addAdjustLotRow()">
                        <span class="material-symbols-outlined" style="font-size:1rem;">add</span> LOT 추가
                    </button>
                </div>
                <div id="lsbAdjustLotRows">${initialLots.map(_adjustLotRowHtml).join('')}</div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserStandbyModule.saveInboundConfirm('${encodeURIComponent(sourceId)}','${encodeURIComponent(sourceType)}')">${existing ? '재확인 저장' : '입고 처리'}</button>
        `, 'lg');

        setTimeout(function() { onConfirmQtyInput(actualDefault); }, 0);
    }

    function onConfirmQtyInput(val) {
        const paintQty = _normalizeQty((document.getElementById('lsbConfirmPaintQty') || {}).value || 0);
        const actual = _normalizeQty(val);
        const diff = paintQty - actual;
        const needsFollowUp = _standbyDiffNeedsFollowUp(paintQty, actual);
        const diffEl = document.getElementById('lsbConfirmDiff');
        if (diffEl) {
            const shown = diff === 0 ? '0' : ((diff > 0 ? '-' : '+') + UIUtils.formatNumber(Math.abs(diff)));
            const toleranceNote = (diff !== 0 && !needsFollowUp) ? ' (허용범위 내)' : '';
            diffEl.textContent = shown + (diff === 0 ? ' (오차 없음)' : (diff > 0 ? ' EA (부족)' : ' EA (초과)')) + toleranceNote;
            diffEl.style.color = needsFollowUp ? 'var(--accent-red)' : 'var(--text-muted)';
        }
        const notifyOuterEl = document.getElementById('lsbConfirmNotifyOuter');
        if (notifyOuterEl) notifyOuterEl.style.display = needsFollowUp ? 'block' : 'none';
        // LOT 행별 실입고수량 자동 배분 — 단일 행이면 그대로, 여러 행이면 "원래 비율"(행이
        // 처음 렌더될 때의 수량, data-base-qty)대로 나눠 실입고수량에 맞춘다(마지막 행이
        // 반올림 잔여분을 흡수). 반드시 원래 비율을 기준으로 계산해야 한다 — 매 입력마다
        // 이미 덮어쓴 화면값을 기준으로 다시 나누면, 작은 값을 입력하는 순간 나머지 행이
        // 0으로 반올림되고 그 0이 다음 계산의 기준이 되어 영영 0에 머무는 문제가 있었다.
        const rows = document.querySelectorAll('#lsbAdjustLotRows .lsb-adjust-lot-row');
        if (rows.length === 1) {
            const qtyEl = rows[0].querySelector('.lsb-adjust-lot-qty');
            if (qtyEl) qtyEl.value = actual;
        } else if (rows.length > 1) {
            const qtyEls = Array.from(rows).map(function(r) { return r.querySelector('.lsb-adjust-lot-qty'); });
            const baseQtys = qtyEls.map(function(el) { return _normalizeQty(el && el.dataset.baseQty) || 0; });
            const baseSum = baseQtys.reduce(function(s, v) { return s + v; }, 0);
            if (baseSum > 0) {
                let allocated = 0;
                qtyEls.forEach(function(el, idx) {
                    if (!el) return;
                    if (idx === qtyEls.length - 1) {
                        el.value = Math.max(0, actual - allocated);
                        return;
                    }
                    const share = Math.round(actual * (baseQtys[idx] / baseSum));
                    el.value = share;
                    allocated += share;
                });
            }
        }
    }

    async function saveInboundConfirm(sourceIdEnc, sourceTypeEnc) {
        if (!_canAdjustStandby()) {
            UIUtils.toast('입고 처리 권한이 있는 레이저 운영자(수정)만 처리할 수 있습니다.', 'warning');
            return;
        }
        await _ensureInboundConfirmLoaded();
        const sourceId = decodeURIComponent(sourceIdEnc || '');
        const sourceType = decodeURIComponent(sourceTypeEnc || '')
            || String((document.getElementById('lsbConfirmSourceType') || {}).value || '')
            || DB.STORES.PAINTING_WORK;
        const isDirectLaser = sourceType === 'injection_direct_laser';
        const raw = Storage.getById(_inboundSourceStore(sourceType), sourceId);
        if (!raw) {
            UIUtils.toast(isDirectLaser ? '사출 출고 기록을 찾을 수 없습니다.' : '도장 실적을 찾을 수 없습니다.', 'warning');
            return;
        }
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const injectionMaterials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const w = _canonicalStandbyRecord(raw, products, injectionMaterials);
        const paintQty = isDirectLaser ? (Number(w.quantity) || 0) : (Number(w.productionQty) || 0);
        const actualQty = _normalizeQty((document.getElementById('lsbConfirmActualQty') || {}).value || 0);
        if (actualQty <= 0) {
            UIUtils.toast('실입고수량을 1개 이상 입력해 주세요.', 'warning');
            return;
        }
        const lots = _readAdjustLotRows();
        if (lots.length === 1) lots[0].qty = actualQty;
        const invalidLot = lots.find(function(lot) { return !lot.paintLot || !lot.injectionLot; });
        if (!lots.length || invalidLot) {
            UIUtils.toast('수량이 있는 LOT 행에 도장 LOT·사출 LOT를 모두 입력해 주세요. (수량 0인 행은 제외됩니다)', 'warning');
            return;
        }
        const lotFormatError = lots.reduce(function(err, lot) {
            if (err) return err;
            const paintErr = _lotValidationMessage(lot.paintLot);
            if (paintErr) return '도장 LOT: ' + paintErr;
            const injErr = _lotValidationMessage(lot.injectionLot);
            if (injErr) return '사출 LOT: ' + injErr;
            return null;
        }, null);
        if (lotFormatError) { UIUtils.toast(lotFormatError, 'warning'); return; }
        const lotSum = lots.reduce(function(s, l) { return s + l.qty; }, 0);
        if (Math.abs(lotSum - actualQty) > 0.001) {
            UIUtils.toast(
                `LOT 수량 합계(${UIUtils.formatNumber(lotSum)} EA)와 실입고수량(${UIUtils.formatNumber(actualQty)} EA)이 일치하지 않습니다.`,
                'warning'
            );
            return;
        }
        const diff = paintQty - actualQty;
        // 오차가 산출수량의 1% 이내면 정상 편차로 보고 사유·통보 없이 바로 입고 처리한다.
        const tolerance = paintQty * 0.01;
        const withinTolerance = Math.abs(diff) <= tolerance;
        const needsFollowUp = diff !== 0 && !withinTolerance;
        // 오차가 1%를 넘어도 레이저 대기 입고 처리 자체는 막지 않는다 — 통보·전공정 재요청은
        // 별도로 진행하되, 실입고수량 기준 입고 처리는 그대로 진행한다.
        let notifyRecipients = [];
        if (needsFollowUp) {
            await _ensureNotifyRecipientsLoaded();
            notifyRecipients = _notifyRecipients.slice();
        }
        const record = {
            sourceId: sourceId,
            key: _itemKey(w.carModel, w.partName, w.color || ''),
            paintQty: paintQty,
            actualQty: actualQty,
            diff: diff,
            resolved: !needsFollowUp,
            lots: lots,
            operator: _currentAuthorName(),
            confirmedAt: new Date().toISOString()
        };
        _inboundConfirms = _inboundConfirms.filter(function(r) { return String(r && r.sourceId) !== sourceId; });
        _inboundConfirms.push(record);
        await _saveInboundConfirms();
        UIUtils.closeModal();
        renderAll();
        let notified = false;
        if (needsFollowUp && notifyRecipients.length) {
            const label = [w.carModel, w.partName, w.color && w.color !== '-' ? w.color : ''].filter(Boolean).join(' · ');
            const sourceDateTime = isDirectLaser ? _recordedDateTime(w, w.date || '', '') : _paintingWorkDateTime(w);
            const body = [
                label,
                `도장작업일: ${sourceDateTime || w.date || '-'} (${w.line || '-'})`,
                `산출수량 ${UIUtils.formatNumber(paintQty)} EA → 실입고수량 ${UIUtils.formatNumber(actualQty)} EA`,
                `오차: ${diff > 0 ? '-' : '+'}${UIUtils.formatNumber(Math.abs(diff))} EA (${diff > 0 ? '부족' : '초과'})`,
                '',
                '레이저 입고 확인 중 산출-실입고 오차가 확인되어 도장 작업일보 수정이 필요합니다. 확인 후 정정해 주세요.'
            ].join('\n');
            notified = !!_sendPaintingWorkNotification('도장 작업일보 수정 필요', body, notifyRecipients);
        }
        const followUpNote = !needsFollowUp
            ? (withinTolerance ? ' (허용범위 내)' : '')
            : (notified ? ' · 도장 담당자에게 통보·재요청했습니다.' : ' · 통보 대상 미설정(통보 대상 박스 「변경」에서 설정하세요)');
        UIUtils.toast(
            diff === 0
                ? `입고 처리 완료 — ${UIUtils.formatNumber(actualQty)} EA`
                : `입고 처리 완료 — 실입고 ${UIUtils.formatNumber(actualQty)} EA (오차 ${diff > 0 ? '-' : '+'}${UIUtils.formatNumber(Math.abs(diff))})${followUpNote}`,
            'success'
        );
    }

    function renderStats(stockItems, allItems) {
        const el = document.getElementById('lsbStats');
        if (!el) return;
        const totalStock = stockItems.reduce((s, i) => s + (i.stockQty != null ? i.stockQty : (i.inQty - i.outQty)), 0);
        const totalIn    = allItems.reduce((s, i) => s + i.inQty,  0);
        const totalOut   = allItems.reduce((s, i) => s + i.outQty, 0);
        const unmatchedList = _collectStandbyUnmatched(allItems);
        const unmatchedQty = unmatchedList.reduce(function(s, i) { return s + (Number(i.unmatchedQty) || 0); }, 0);
        const manualAdjustEntries = _collectManualAdjustEntries(allItems);
        const lastByKey = _lastStocktakeByKey();
        const overdueCount = stockItems.filter(function(i) {
            const last = lastByKey[i.key || _itemKey(i.carModel, i.partName, i.color)];
            return _isStocktakeOverdue(last && (last.date || (last.at || '').slice(0, 10)));
        }).length;
        const neverCounted = stockItems.filter(function(i) {
            return !lastByKey[i.key || _itemKey(i.carModel, i.partName, i.color)];
        }).length;

        el.innerHTML = `
            <div class="stat-card blue">
                <div class="stat-card-value">${stockItems.length}</div>
                <div class="stat-card-label">재공 품목 수</div>
            </div>
            <div class="stat-card green">
                <div class="stat-card-value">${UIUtils.formatNumber(totalStock)}</div>
                <div class="stat-card-label">총 재공 재고 (EA)</div>
            </div>
            <div class="stat-card">
                <div class="stat-card-value">${UIUtils.formatNumber(totalIn)}</div>
                <div class="stat-card-label">총 입고 (도장완료)</div>
            </div>
            <div class="stat-card purple">
                <div class="stat-card-value">${UIUtils.formatNumber(totalOut)}</div>
                <div class="stat-card-label">총 출고 (레이져처리)</div>
            </div>
            <div class="stat-card" style="${unmatchedList.length ? 'border-color:rgba(220,38,38,.45);background:rgba(220,38,38,.06);' : ''}">
                <div class="stat-card-value" style="${unmatchedList.length ? 'color:var(--accent-red,#dc2626);' : ''}">${unmatchedList.length ? unmatchedList.length : 0}</div>
                <div class="stat-card-label">${unmatchedList.length ? `미차감 품목 · ${_fmtStockQty(unmatchedQty)} EA` : '미차감 품목'}</div>
            </div>
            <div class="stat-card" style="${manualAdjustEntries.length ? 'cursor:pointer;border-color:rgba(234,88,12,.45);background:rgba(234,88,12,.06);' : ''}"
                 ${manualAdjustEntries.length ? 'onclick="LaserStandbyModule.openManualAdjustList()"' : ''}>
                <div class="stat-card-value" style="${manualAdjustEntries.length ? 'color:#ea580c;' : ''}">${manualAdjustEntries.length}</div>
                <div class="stat-card-label">수기조정 건수${manualAdjustEntries.length ? ' · 클릭' : ''}</div>
            </div>
            <div class="stat-card" style="cursor:pointer;${overdueCount > 0 ? 'border-color:rgba(220,38,38,.45);background:rgba(220,38,38,.06);' : 'border-color:rgba(22,163,74,.45);background:rgba(22,163,74,.06);'}"
                 onclick="LaserStandbyModule.openStocktakeBoard()">
                <div class="stat-card-value" style="${overdueCount > 0 ? 'color:var(--accent-red,#dc2626);' : 'color:var(--accent-green,#16a34a);'}">${overdueCount > 0 ? overdueCount : '✓'}</div>
                <div class="stat-card-label">${overdueCount > 0
                    ? (neverCounted > 0 ? `실사 필요 ${overdueCount}종 · 클릭` : `${STOCKTAKE_CYCLE_DAYS}일 초과 ${overdueCount}종 · 클릭`)
                    : '재고실사 · 클릭'}</div>
            </div>
        `;
    }

    // 입고 이력은 있는데 재고가 0으로 계산된 이상 징후 감지 (데이터 소실 방어)
    function _detectInboundStockAnomaly() {
        const paintingWorks = Storage.getAll(DB.STORES.PAINTING_WORK) || [];
        const laserWorks = Storage.getAll(DB.STORES.LASER_WORK_LOG) || [];
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        let inboundQty = 0;
        let inboundRecords = 0;
        paintingWorks.forEach(w => {
            const prod = findProduct(products, w) || _resolveProductForStandby(w, products, []);
            if (!_isPaintingWorkLaserStandbyInbound(w, prod)) return;
            const stamp = _inventoryEventStamp(w, w.date || '', w.endTime || w.startTime || '');
            // 입고 확인된 건(또는 기준선 이전 레거시)만 재고 이상으로 본다 — 미확인은 재고 미반영이 정상
            let qty = 0;
            if (_isConfirmGated(stamp)) {
                const conf = _getInboundConfirm(w.id);
                if (!conf) return;
                qty = _normalizeQty(conf.actualQty);
            } else {
                qty = Number(w.productionQty) || 0;
            }
            if (qty <= 0) return;
            inboundQty += qty;
            inboundRecords += 1;
        });
        const outQty = laserWorks.reduce((s, w) => s + (Number(w.quantity) || 0), 0);
        const hasManualStock = _manualOverrides.some(o => _normalizeQty(o.actualQty) > 0);
        const suspicious = inboundRecords > 0 && inboundQty > 0 && outQty === 0 && !hasManualStock;
        if (suspicious) {
            console.warn('[LaserStandby][anomaly] 도장 입고 이력은 있으나 재공 재고가 0 — 데이터 불일치', {
                inboundRecords, inboundQty, outQty
            });
        }
        return { suspicious, inboundRecords, inboundQty };
    }

    function renderInventoryBlocks(items) {
        const el = document.getElementById('lsbInventory');
        if (!el) return;
        const lastByKey = _lastStocktakeByKey();

        // items에는 이제 재고 0 이하(소진) 품목도 함께 들어온다 — 별도 칩 목록으로 분리하지 않고
        // 재고가 있는 품목과 같은 차종별 표에 섞어서 리스트업한다(요청: "재공 재고 현황에 같이 표시").
        if (items.length === 0) {
            const anomaly = _detectInboundStockAnomaly();
            const anomalyBanner = anomaly.suspicious
                ? `<div style="margin-top:16px;padding:12px 16px;background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.35);border-radius:8px;text-align:left;font-size:0.82rem;color:var(--text-primary);line-height:1.5;">
                    <strong style="color:var(--accent-red);display:flex;align-items:center;gap:4px;">
                        <span class="material-symbols-outlined" style="font-size:1rem;">warning</span> 데이터 불일치 감지
                    </strong>
                    <div style="margin-top:6px;">
                        도장 완료 입고 이력 <strong>${anomaly.inboundRecords}건</strong>
                        (${UIUtils.formatNumber(anomaly.inboundQty)} EA)이 있으나 재공 재고가 0으로 표시됩니다.
                        레이저 출고 이력이 없는 상태입니다. 페이지를 새로고침하거나, 계속되면 관리자에게 문의하세요.
                    </div>
                    <button class="btn btn-sm btn-secondary" style="margin-top:8px;" onclick="LaserStandbyModule.refresh()">
                        <span class="material-symbols-outlined" style="font-size:0.9rem;">refresh</span> 새로고침
                    </button>
                   </div>`
                : '';
            el.innerHTML = `
                <div style="text-align:center;padding:40px;color:var(--text-muted);">
                    <span class="material-symbols-outlined" style="font-size:2.5rem;display:block;opacity:0.3;margin-bottom:8px;">${anomaly.suspicious ? 'warning' : 'check_circle'}</span>
                    ${anomaly.suspicious
                        ? '재공 재고를 계산할 수 없습니다.'
                        : '현재 레이져 공정 대기 재공품이 없습니다.'}
                    ${anomalyBanner}
                </div>`;
            return;
        }

        // 차종별 그룹핑
        const carGroups = {};
        items.forEach(item => {
            const car = item.carModel || '차종 미지정';
            if (!carGroups[car]) carGroups[car] = [];
            carGroups[car].push(item);
        });

        const cards = Object.entries(carGroups)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([carModel, carItems]) => {
                const totalStock = carItems.reduce((s, i) => s + (i.stockQty != null ? i.stockQty : (i.inQty - i.outQty)), 0);
                const totalIn    = carItems.reduce((s, i) => s + i.inQty,  0);
                const totalOut   = carItems.reduce((s, i) => s + i.outQty, 0);

                let carHasMismatch = false;
                let carHasUnmatched = false;
                const rows = carItems
                    .sort((a, b) => String(a.partName || '').localeCompare(String(b.partName || ''), 'ko') || String(a.color || '').localeCompare(String(b.color || '')))
                    .map(item => {
                        const stock = item.stockQty != null ? item.stockQty : (item.inQty - item.outQty);
                        const stockColor = stock <= 0 ? 'var(--text-muted)'
                                         : stock >= 100 ? 'var(--accent-blue)'
                                         : stock >= 30  ? 'var(--accent-green)'
                                         : 'var(--accent-orange)';
                        const lastIn = item.inRecords.length > 0
                            ? [...item.inRecords].sort((a,b)=>b.date.localeCompare(a.date))[0].date : '';
                        const itemKey = item.key || (item.carModel + '||' + item.partName + '||' + (item.color || ''));
                        const mismatchInfo = _computeReplayMismatch(stock, _buildDetailRowsFromItem(itemKey, item, { targetStock: stock }), item.unmatchedQty);
                        if (mismatchInfo.mismatch) carHasMismatch = true;
                        const mismatchBadge = mismatchInfo.mismatch
                            ? `<span title="표시 재고 ${UIUtils.formatNumber(mismatchInfo.stock)} EA ≠ 이력 재생 ${UIUtils.formatNumber(mismatchInfo.replayedStock)} EA — 클릭하여 상세 확인"
                                style="margin-left:4px;font-size:0.64rem;font-weight:700;color:var(--accent-red);background:rgba(239,68,68,.10);border:1px solid rgba(239,68,68,.35);border-radius:4px;padding:0 4px;white-space:nowrap;vertical-align:middle;">⚠ 이력불일치</span>`
                            : '';
                        const paintLotText = (() => {
                            try {
                                const labels = _buildLotBalanceRows(itemKey, item)
                                    .filter(function(l) { return (Number(l.qty) || 0) > 0; })
                                    .map(function(l) { return l.paintLot; });
                                const uniq = [...new Set(labels.map(function(v) {
                                    const raw = String(v == null ? '' : v).trim();
                                    if (!raw || raw === '-') return '';
                                    const s = raw.replace(/-/g, '');
                                    if (/^\d{6}$/.test(s)) return s;
                                    if (/^\d{8}$/.test(s)) return s.slice(2, 8);
                                    if (s.length > 8) return s.slice(2, 8);
                                    return s || raw;
                                }).filter(Boolean))].sort();
                                return uniq.length ? uniq.join(', ') : '-';
                            } catch (e) {
                                return '-';
                            }
                        })();
                        let unmatchedBadge = '';
                        const um = Number(item.unmatchedQty) || 0;
                        if (um > 0.001) {
                            carHasUnmatched = true;
                            unmatchedBadge = `<span title="과다 출고(미차감) ${_fmtStockQty(um)} EA — 클릭하면 상세에서 반영/리셋할 수 있습니다."
                                style="margin-left:4px;font-size:0.64rem;font-weight:700;color:var(--accent-red);background:rgba(239,68,68,.10);border:1px solid rgba(239,68,68,.35);border-radius:4px;padding:0 4px;white-space:nowrap;vertical-align:middle;">⚠ 미차감 ${_fmtStockQty(um)}</span>`;
                        }

                        let manualLossBadge = '';
                        const manualLossQty = _manualLossQtyForItem(item);
                        if (manualLossQty > 0.001) {
                            const ackable = _isAdminUser();
                            manualLossBadge = `<span title="수기조정으로 감소 ${_fmtStockQty(manualLossQty)} EA — ${ackable ? '클릭하면 관리자 확인 후 표시를 삭제합니다.' : '관리자 확인 대기 중입니다.'}"
                                ${ackable ? `onclick="LaserStandbyModule.ackManualAdjustForItem('${encodeURIComponent(itemKey)}', event)"` : ''}
                                style="${ackable ? 'cursor:pointer;' : ''}margin-left:4px;font-size:0.64rem;font-weight:700;color:#ea580c;background:rgba(234,88,12,.10);border:1px solid rgba(234,88,12,.35);border-radius:4px;padding:0 4px;white-space:nowrap;vertical-align:middle;">✎ 수기조정으로 -${_fmtStockQty(manualLossQty)}개 감소</span>`;
                        }

                        return `
                        <tr onclick="LaserStandbyModule._showItemDetail('${encodeURIComponent(item.carModel+'||'+item.partName+'||'+item.color)}', event)"
                            style="cursor:pointer;${mismatchInfo.mismatch ? 'background:rgba(220,38,38,0.04);' : ''}"
                            onmouseover="this.style.background='var(--bg-secondary)'"
                            onmouseout="this.style.background='${mismatchInfo.mismatch ? 'rgba(220,38,38,0.04)' : ''}'">
                            <td style="padding:5px 8px;font-size:0.78rem;font-weight:600;border-bottom:1px solid var(--border-color);white-space:normal;word-break:break-word;line-height:1.3;">
                                ${item.partName}${mismatchBadge}${unmatchedBadge}${manualLossBadge}
                                ${item.unmatchedProduct ? `<span title="제품 마스터에 없는 품명입니다. 도장/사출 품명이 그대로 들어온 유령 품목일 수 있습니다." style="margin-left:4px;font-size:0.64rem;font-weight:700;color:var(--accent-red);background:rgba(239,68,68,.10);border:1px solid rgba(239,68,68,.35);border-radius:4px;padding:0 4px;white-space:nowrap;">⚠ 미등록 품명</span>` : ''}
                            </td>
                            <td style="padding:5px 6px;font-size:0.74rem;color:var(--text-muted);border-bottom:1px solid var(--border-color);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                                ${item.color && item.color !== '-' ? (_standbyDisplayColor(item.carModel, item.partName, item.color) || item.color) : ''}
                            </td>
                            <td style="padding:5px 6px;font-family:monospace;font-size:0.72rem;color:var(--accent-green);border-bottom:1px solid var(--border-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${paintLotText}">
                                ${paintLotText}
                            </td>
                            <td style="padding:5px 8px;text-align:right;border-bottom:1px solid var(--border-color);white-space:nowrap;">
                                <span style="font-size:0.88rem;font-weight:800;color:${stockColor};">${UIUtils.formatNumber(stock)}</span>
                                <span style="font-size:0.66rem;color:var(--text-muted);margin-left:1px;">EA</span>
                            </td>
                            <td style="padding:5px 8px;font-size:0.7rem;color:var(--text-muted);border-bottom:1px solid var(--border-color);white-space:nowrap;text-align:right;">
                                ${lastIn}
                            </td>
                            <td style="padding:5px 8px;font-size:0.7rem;border-bottom:1px solid var(--border-color);white-space:nowrap;text-align:right;">
                                ${(() => {
                                    const last = lastByKey[itemKey];
                                    const lastDate = last ? String(last.date || (last.at || '').slice(0, 10)) : '';
                                    if (!lastDate) {
                                        return '<span style="color:var(--accent-red,#dc2626);font-weight:700;">실사 없음</span>';
                                    }
                                    const daysAgo = _stocktakeDaysAgo(lastDate);
                                    const overdue = _isStocktakeOverdue(lastDate);
                                    const warn = daysAgo != null && daysAgo >= 14 && !overdue;
                                    const color = overdue ? 'var(--accent-red,#dc2626)' : (warn ? '#d97706' : 'var(--text-muted)');
                                    return `<span style="color:${color};font-weight:${overdue ? '700' : '400'};">${_escapeHtml(lastDate)}${daysAgo != null ? ` <span style="font-weight:400;">(${daysAgo}일 전)</span>` : ''}</span>`;
                                })()}
                            </td>
                        </tr>`;
                    }).join('');

                return `
                <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;">
                    <div style="background:var(--accent-blue);color:#fff;padding:7px 10px;
                                display:flex;align-items:center;justify-content:space-between;">
                        <span style="font-weight:700;font-size:0.85rem;display:flex;align-items:center;gap:5px;">
                            <span class="material-symbols-outlined" style="font-size:0.95rem;">directions_car</span>
                            ${carModel}
                            <span style="font-size:0.7rem;font-weight:400;opacity:0.85;">${carItems.length}종</span>
                            ${carHasMismatch ? `<span title="이력과 재고가 일치하지 않는 품목이 있습니다" style="font-size:0.68rem;font-weight:700;background:rgba(254,202,202,.95);color:#991b1b;border-radius:4px;padding:1px 6px;margin-left:4px;">이력불일치</span>` : ''}
                            ${carHasUnmatched ? `<span title="미차감(과다출고)이 남은 품목이 있습니다" style="font-size:0.68rem;font-weight:700;background:rgba(254,202,202,.95);color:#991b1b;border-radius:4px;padding:1px 6px;margin-left:4px;">미차감</span>` : ''}
                        </span>
                        <div style="font-size:0.75rem;">
                            재공 <strong>${UIUtils.formatNumber(totalStock)}</strong> EA
                        </div>
                    </div>
                    <table style="width:max-content;min-width:100%;border-collapse:collapse;background:var(--bg-primary);table-layout:auto;">
                        <thead>
                            <tr style="background:var(--bg-secondary);">
                                <th style="padding:4px 8px;text-align:left;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);">품명</th>
                                <th style="padding:4px 6px;text-align:center;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">컬러</th>
                                <th style="padding:4px 6px;text-align:left;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">도장 LOT</th>
                                <th style="padding:4px 8px;text-align:right;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">재고</th>
                                <th style="padding:4px 8px;text-align:right;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">최근입고</th>
                                <th style="padding:4px 8px;text-align:right;font-size:0.68rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;">마지막 실사</th>
                            </tr>
                        </thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>`;
            });

        el.innerHTML = `<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:start;">${cards.join('')}</div>`;
    }

    function renderDetailTable(items) {
        const el = document.getElementById('lsbDetail');
        if (!el) return;
        const isAdmin = _isAdminUser();
        const deleteHeader = isAdmin ? '<th style="text-align:center;white-space:nowrap;">삭제</th>' : '';
        const deleteColspan = isAdmin ? 12 : 11;

        // 모든 입고/출고 레코드를 분리 평탄화
        // 조회기간 적용 시 filter() 결과로 다시 대입하므로 let을 사용한다.
        // const로 선언하면 초기 화면/조회 버튼에서 "Assignment to constant variable"
        // 오류가 발생해 입출고 이력 전체가 렌더링되지 않는다.
        let incomingRows = [];
        let outgoingRows = [];
        items.forEach(item => {
            const histReset = item.historyReset || null;
            item.inRecords.forEach(r => {
                const beforeReset = !!(histReset && histReset.historyResetAt
                    && _isBeforeHistoryReset(r.date, histReset.historyResetAt));
                const paintQty = r.paintQty != null ? _normalizeQty(r.paintQty) : _normalizeQty(r.qty);
                const hasActual = r.actualQty != null && r.actualQty !== '';
                const actualQty = hasActual ? _normalizeQty(r.actualQty) : null;
                const pending = !!r.pendingConfirm;
                let inboundDiff = null;
                if (hasActual && !pending) {
                    inboundDiff = r.inboundDiff != null
                        ? Number(r.inboundDiff) || 0
                        : (paintQty - actualQty);
                }
                incomingRows.push({
                    carModel: item.carModel,
                    partName: item.partName,
                    color: item.color,
                    date: r.date,
                    qty: r.qty,
                    paintQty: paintQty,
                    actualQty: actualQty,
                    inboundDiff: inboundDiff,
                    pendingConfirm: pending,
                    confirmedBy: r.confirmedBy || '',
                    paintingDate: r.paintingDate || r.paintLot || '',
                    lotNo: r.injectionLot || r.lotNo || '',
                    note: r.note || '',
                    sourceType: r.sourceType || '',
                    sourceId: r.sourceId || '',
                    beforeReset: beforeReset
                });
            });
            item.outRecords.forEach(r => {
                const beforeReset = !!(histReset && histReset.historyResetAt
                    && _isBeforeHistoryReset(r.date, histReset.historyResetAt));
                outgoingRows.push({
                    carModel: item.carModel,
                    partName: item.partName,
                    color: item.color,
                    date: r.date,
                    qty: r.qty,
                    paintingDate: r.paintingDate || r.paintLot || '',
                    lotNo: r.lotNo || r.injectionLot || '',
                    note: r.note || r.machine || '',
                    sourceType: r.sourceType || '',
                    sourceId: r.sourceId || '',
                    beforeReset: beforeReset
                });
            });
        });

        incomingRows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        outgoingRows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

        const flowDates = document.getElementById('lsbFlowStart') ? _readStandbyFlowDatesFromDom() : _ensureStandbyFlowDates();
        incomingRows = incomingRows.filter(function(r) {
            return _inStandbyFlowDateRange(r.date, flowDates.start, flowDates.end);
        });
        outgoingRows = outgoingRows.filter(function(r) {
            return _inStandbyFlowDateRange(r.date, flowDates.start, flowDates.end);
        });

        if (incomingRows.length === 0 && outgoingRows.length === 0) {
            el.innerHTML = `<p style="color:var(--text-muted);font-size:0.88rem;padding:20px;">해당 기간의 입출고 내역이 없습니다.</p>`;
            return;
        }

        // 입고/출고 표 — 글자수 맞춤 (품명·컬러 공백/깨짐 방지). fixed+% col 사용 금지
        const ioTableStyle = 'width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;';
        const ioColgroup = '';

        const emptyRow = (label, cols) => `
            <tr>
                <td colspan="${cols}" style="text-align:center;color:var(--text-muted);padding:18px;font-size:0.84rem;">${label}</td>
            </tr>`;

        const _fmtInboundDiff = function (diff) {
            if (diff == null || diff === '') {
                return '<span style="color:var(--text-muted);">—</span>';
            }
            const n = Number(diff) || 0;
            if (n === 0) return '<span style="font-weight:700;color:#16a34a;">0</span>';
            // diff = 산출 − 실입고 (+ 부족 / − 초과) — 화면은 부호 그대로 표시
            const color = n > 0 ? '#ea580c' : '#2563eb';
            const sign = n > 0 ? '+' : '';
            return `<span style="font-weight:700;color:${color};" title="오차 = 입고수량 − 입고처리수량">${sign}${UIUtils.formatNumber(n)}</span>`;
        };

        const incomingBody = incomingRows.length
            ? incomingRows.map(r => {
                const processQtyHtml = (r.actualQty != null && !r.pendingConfirm)
                    ? `<span style="font-weight:700;color:var(--accent-blue);">${UIUtils.formatNumber(r.actualQty)}</span>`
                    : (r.pendingConfirm
                        ? '<span style="font-size:0.75rem;color:#ea580c;font-weight:600;">미처리</span>'
                        : '<span style="color:var(--text-muted);">—</span>');
                return `
                <tr style="border-left:3px solid var(--accent-green);${r.beforeReset ? 'opacity:0.72;' : ''}">
                    <td style="white-space:nowrap;padding:8px 10px;">${r.date || '-'}</td>
                    <td style="white-space:nowrap;padding:8px 10px;"><strong>${r.carModel || '-'}</strong></td>
                    <td style="white-space:nowrap;padding:8px 10px;">${r.partName || '-'}</td>
                    <td style="white-space:nowrap;padding:8px 10px;">${r.color || '-'}</td>
                    <td style="text-align:right;color:var(--accent-green);font-weight:700;white-space:nowrap;padding:8px 10px;">${UIUtils.formatNumber(r.paintQty != null ? r.paintQty : (r.qty || 0))}</td>
                    <td style="text-align:right;white-space:nowrap;padding:8px 10px;">${processQtyHtml}</td>
                    <td style="white-space:nowrap;padding:8px 10px;font-size:0.8rem;color:var(--text-secondary);">${r.confirmedBy ? _escapeHtml(r.confirmedBy) : '<span style="color:var(--text-muted);">—</span>'}</td>
                    <td style="text-align:right;white-space:nowrap;padding:8px 10px;">${_fmtInboundDiff(r.inboundDiff)}</td>
                    <td style="white-space:nowrap;padding:8px 10px;">${r.paintingDate || '-'}</td>
                    <td style="font-family:monospace;font-size:0.78rem;color:var(--text-secondary);white-space:nowrap;padding:8px 10px;">${r.lotNo || '-'}</td>
                    <td style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;padding:8px 10px;" title="${(r.note || '').replace(/"/g, '&quot;')}">${r.note || ''}${r.beforeReset ? ' <span style="color:#94a3b8;">(리셋 이전 기록)</span>' : ''}</td>
                    ${isAdmin ? `<td style="text-align:center;white-space:nowrap;padding:8px 10px;">${_deleteButton(r, 'in')}</td>` : ''}
                </tr>`;
            }).join('')
            : emptyRow('입고 내역이 없습니다.', deleteColspan);

        const outColspan = isAdmin ? 9 : 8;
        const outgoingBody = outgoingRows.length
            ? outgoingRows.map(r => `
                <tr style="border-left:3px solid var(--accent-blue);${r.beforeReset ? 'opacity:0.72;' : ''}">
                    <td style="white-space:nowrap;padding:8px 10px;">${r.date || '-'}</td>
                    <td style="white-space:nowrap;padding:8px 10px;"><strong>${r.carModel || '-'}</strong></td>
                    <td style="white-space:nowrap;padding:8px 10px;">${r.partName || '-'}</td>
                    <td style="white-space:nowrap;padding:8px 10px;">${r.color || '-'}</td>
                    <td style="text-align:right;color:var(--accent-blue);font-weight:700;white-space:nowrap;padding:8px 10px;">${UIUtils.formatNumber(r.qty || 0)}</td>
                    <td style="white-space:nowrap;padding:8px 10px;">${r.paintingDate || '-'}</td>
                    <td style="font-family:monospace;font-size:0.78rem;color:var(--text-secondary);white-space:nowrap;padding:8px 10px;">${r.lotNo || '-'}</td>
                    <td style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;padding:8px 10px;" title="${(r.note || '').replace(/"/g, '&quot;')}">${r.note || ''}${r.beforeReset ? ' <span style="color:#94a3b8;">(리셋 이전 기록)</span>' : ''}</td>
                    ${isAdmin ? `<td style="text-align:center;white-space:nowrap;padding:8px 10px;">${_deleteButton(r, 'out')}</td>` : ''}
                </tr>`).join('')
            : emptyRow('출고 내역이 없습니다.', outColspan);

        el.innerHTML = `
            <div style="display:flex;flex-direction:column;gap:18px;padding:16px;">
                <div>
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                        <h4 style="margin:0;display:flex;align-items:center;gap:6px;font-size:0.95rem;">
                            <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-green);">input</span>
                            입고현황
                        </h4>
                        <span style="font-size:0.75rem;color:var(--text-muted);">${incomingRows.length}건 · 오차 = 입고수량 − 입고처리수량</span>
                    </div>
                    <div class="data-table-wrapper" style="overflow-x:auto;">
                        <table class="data-table" style="${ioTableStyle}">
                            ${ioColgroup}
                            <thead>
                                <tr>
                                    <th style="white-space:nowrap;">입고일<br><small style="font-weight:400;">(년월일시분)</small></th>
                                    <th style="white-space:nowrap;">차종</th>
                                    <th style="white-space:nowrap;">품명</th>
                                    <th style="white-space:nowrap;">컬러</th>
                                    <th style="text-align:right;white-space:nowrap;" title="도장 산출수량">입고수량</th>
                                    <th style="text-align:right;white-space:nowrap;" title="입고처리에서 확정한 실입고수량">입고처리수량</th>
                                    <th style="white-space:nowrap;" title="입고처리를 실행한 사용자">입고처리자</th>
                                    <th style="text-align:right;white-space:nowrap;" title="입고수량 − 입고처리수량">오차수량</th>
                                    <th style="white-space:nowrap;">도장작업일<br><small style="font-weight:400;">(년월일시분)</small></th>
                                    <th style="white-space:nowrap;">사출 LOT</th>
                                    <th style="white-space:nowrap;">비고</th>
                                    ${deleteHeader}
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
                        </h4>
                        <span style="font-size:0.75rem;color:var(--text-muted);">${outgoingRows.length}건</span>
                    </div>
                    <div class="data-table-wrapper" style="overflow-x:auto;">
                        <table class="data-table" style="${ioTableStyle}">
                            ${ioColgroup}
                            <thead>
                                <tr>
                                    <th style="white-space:nowrap;">출고일<br><small style="font-weight:400;">(출고시. 년월일시분)</small></th>
                                    <th style="white-space:nowrap;">차종</th>
                                    <th style="white-space:nowrap;">품명</th>
                                    <th style="white-space:nowrap;">컬러</th>
                                    <th style="text-align:right;white-space:nowrap;">출고수량</th>
                                    <th style="white-space:nowrap;">도장작업일<br><small style="font-weight:400;">(년월일시분)</small></th>
                                    <th style="white-space:nowrap;">사출 LOT</th>
                                    <th style="white-space:nowrap;">비고</th>
                                    ${deleteHeader}
                                </tr>
                            </thead>
                            <tbody>${outgoingBody}</tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }


    // 페이지 헤더 없이 내용만 렌더링 (통합 재공품 현황 탭에서 호출)
    function _escapeAttr(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function _ensureSelectOption(selectEl, value, label) {
        if (!selectEl) return;
        const v = String(value ?? '');
        if (!v) return;
        const exists = Array.from(selectEl.options).some(opt => opt.value === v);
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = v;
            opt.textContent = label != null ? String(label) : (v || '-');
            selectEl.appendChild(opt);
        }
        selectEl.value = v;
    }

    function onAdjustCarChange(selectedPartName = '', selectedColor = '') {
        const carModelEl = document.getElementById('lsbAdjustCarModel');
        const partEl = document.getElementById('lsbAdjustPartName');
        const colorEl = document.getElementById('lsbAdjustColor');
        if (!carModelEl || !partEl || !colorEl) return;

        const carModel = carModelEl.value || '';
        // 대기 재고는 레이저 공정 제품 기준으로 쌓일 수 있어, 드롭다운은 관련 제품 전체에서 구성
        const products = _getLaserRelatedProducts();
        const partNames = [...new Set(products
            .filter(prod => !carModel || prod.carModel === carModel)
            .map(prod => prod.partName)
            .filter(Boolean))];
        if (selectedPartName && !partNames.includes(selectedPartName)) {
            partNames.push(selectedPartName);
        }
        partNames.sort((a, b) => String(a).localeCompare(String(b), 'ko'));

        partEl.innerHTML = '<option value="">-- 품명 선택 --</option>' +
            partNames.map(name => `<option value="${_escapeAttr(name)}">${_escapeAttr(name)}</option>`).join('');
        if (selectedPartName) partEl.value = selectedPartName;

        onAdjustPartChange(selectedColor);
    }

    function onAdjustPartChange(selectedColor = '') {
        const carModel = document.getElementById('lsbAdjustCarModel')?.value || '';
        const partName = document.getElementById('lsbAdjustPartName')?.value || '';
        const colorEl = document.getElementById('lsbAdjustColor');
        if (!colorEl) return;

        const products = _getLaserRelatedProducts();
        const colors = [...new Set(products
            .filter(prod => (!carModel || prod.carModel === carModel) && (!partName || prod.partName === partName))
            .map(prod => prod.color || '')
            .filter(Boolean))];
        if (selectedColor && !colors.includes(selectedColor)) {
            colors.push(selectedColor);
        }
        colors.sort((a, b) => String(a).localeCompare(String(b), 'ko'));

        colorEl.innerHTML = '<option value="">-- 컬러 선택 --</option>' +
            colors.map(color => `<option value="${_escapeAttr(color)}">${_escapeAttr(color || '-')}</option>`).join('');
        if (selectedColor) colorEl.value = selectedColor;
        else if (selectedColor === '' && partName) {
            // 컬러 없는 재고 키도 유지 (빈 값 선택 상태)
            colorEl.value = '';
        }
    }

    // 도장/사출 LOT 입력 형식: YYMMDD 6자리, 미래 날짜 금지
    function _isFutureLotDate(value) {
        const v = String(value == null ? '' : value).trim();
        if (!/^\d{6}$/.test(v)) return false;
        const dateStr = '20' + v.substring(0, 2) + '-' + v.substring(2, 4) + '-' + v.substring(4, 6);
        const today = new Date().toISOString().slice(0, 10);
        return dateStr > today;
    }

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

    function _validateLotFormat(input) {
        if (!input) return;
        input.value = String(input.value || '').replace(/[^0-9]/g, '');
        if (input.value.length > 6) input.value = input.value.substring(0, 6);
    }

    function _checkLotFormat(input) {
        if (!input) return;
        const value = String(input.value || '').trim();
        if (!value) return;
        const err = _lotValidationMessage(value);
        if (err) {
            UIUtils.toast(err, 'warning');
            input.focus();
        }
    }

    function _adjustLotRowHtml(lot = {}) {
        const paintLot = String(lot.paintLot || lot.paintDate || '').trim();
        const injectionLot = String(lot.injectionLot || lot.lotNo || '').trim();
        const qty = _normalizeQty(lot.qty);
        return `
            <div class="lsb-adjust-lot-row" style="display:grid;grid-template-columns:1fr 1fr 140px 34px;gap:8px;align-items:end;margin-bottom:8px;">
                <div class="form-group" style="margin:0;">
                    <label class="form-label">도장 LOT <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input lsb-adjust-paint-lot" value="${_escapeAttr(paintLot)}"
                        placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserStandbyModule._validateLotFormat(this)"
                        onblur="LaserStandbyModule._checkLotFormat(this)">
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">사출 LOT <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input lsb-adjust-injection-lot" value="${_escapeAttr(injectionLot)}"
                        placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserStandbyModule._validateLotFormat(this)"
                        onblur="LaserStandbyModule._checkLotFormat(this)">
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">LOT 수량</label>
                    <input type="number" class="form-input lsb-adjust-lot-qty" value="${qty || ''}" min="0" placeholder="0" data-base-qty="${qty || 0}" oninput="LaserStandbyModule.onAdjustLotQtyInput()">
                </div>
                <button type="button" class="btn btn-sm btn-danger" style="height:38px;padding:0;"
                    title="LOT 행 삭제" onclick="LaserStandbyModule.removeAdjustLotRow(this)">−</button>
            </div>`;
    }

    function addAdjustLotRow(lot) {
        const container = document.getElementById('lsbAdjustLotRows');
        if (!container) return;
        container.insertAdjacentHTML('beforeend', _adjustLotRowHtml(lot || {}));
        onAdjustLotQtyInput();
    }

    // LOT 행이 1개뿐일 때는 배분 방식이 하나로 정해져 있으므로(총수량 = 그 LOT 수량),
    // "수정 후 총수량" 입력에 맞춰 그 LOT 수량도 실시간으로 따라가게 한다.
    // 총수량이 0이면(복수 LOT 포함) 모든 LOT 수량을 0으로 맞춰 0 보정이 가능하게 한다.
    function onAdjustTotalQtyInput(value) {
        const container = document.getElementById('lsbAdjustLotRows');
        if (!container) return;
        const rows = Array.from(container.querySelectorAll('.lsb-adjust-lot-row'));
        if (!rows.length) return;
        const target = _normalizeQty(value);
        if (rows.length === 1) {
            const qtyInput = rows[0].querySelector('.lsb-adjust-lot-qty');
            if (qtyInput) qtyInput.value = String(target);
            return;
        }
        if (target === 0) {
            rows.forEach(function(row) {
                const qtyInput = row.querySelector('.lsb-adjust-lot-qty');
                if (qtyInput) qtyInput.value = '0';
            });
        }
    }

    // 반대 방향: LOT별 수량을 고치면(추가/삭제 포함) "수정 후 총수량"이 그 합계를 그대로
    // 따라가게 한다. 총수량은 결국 LOT 배분의 합이어야 하므로, 사용자가 아래 LOT 수량만
    // 고쳐도 위 총수량을 따로 다시 입력할 필요가 없게 하기 위함.
    function onAdjustLotQtyInput() {
        const container = document.getElementById('lsbAdjustLotRows');
        const totalInput = document.getElementById('lsbAdjustQty');
        if (!container || !totalInput) return;
        const sum = Array.from(container.querySelectorAll('.lsb-adjust-lot-qty'))
            .reduce(function(s, input) { return s + (_normalizeQty(input.value) || 0); }, 0);
        totalInput.value = sum;
    }

    function removeAdjustLotRow(button) {
        const container = document.getElementById('lsbAdjustLotRows');
        const row = button && button.closest ? button.closest('.lsb-adjust-lot-row') : null;
        if (!container || !row) return;
        const rows = container.querySelectorAll('.lsb-adjust-lot-row');
        if (rows.length <= 1) {
            row.querySelectorAll('input').forEach(function(input) { input.value = ''; });
            onAdjustLotQtyInput();
            return;
        }
        row.remove();
        onAdjustLotQtyInput();
    }

    function _readAdjustLotRows(opts) {
        opts = opts || {};
        // includeZero: true면 수량 0 행도 포함(도장/사출 LOT가 있는 경우)
        const includeZero = !!opts.includeZero;
        return Array.from(document.querySelectorAll('#lsbAdjustLotRows .lsb-adjust-lot-row'))
            .map(function(row) {
                return {
                    paintLot: String((row.querySelector('.lsb-adjust-paint-lot') || {}).value || '').trim(),
                    injectionLot: String((row.querySelector('.lsb-adjust-injection-lot') || {}).value || '').trim(),
                    qty: _normalizeQty((row.querySelector('.lsb-adjust-lot-qty') || {}).value || 0)
                };
            })
            .filter(function(lot) {
                if (lot.qty > 0) return true;
                if (!includeZero) return false;
                // 0 수량 행: 완전 빈 행만 제외, LOT이 있으면 유지
                return !!(lot.paintLot || lot.injectionLot);
            });
    }

    async function openAdjustModal(keyEnc = '', isAddMode = false, isStocktake = false) {
        const key = keyEnc ? decodeURIComponent(keyEnc) : '';
        const addMode = isAddMode || !key;
        // 신규 추가는 "입력" 권한, 기존 항목 수량 보정은 "수정/보정" 권한으로 구분한다.
        if (addMode ? !_canEditStandby() : !_canAdjustStandby()) {
            UIUtils.toast(addMode
                ? '레이져 대기품 입력 권한이 없습니다. (관리자·설정에서 입력 권한 부여된 역할만 가능)'
                : '수정 권한이 있는 사용자만 수량을 보정할 수 있습니다.', 'warning');
            return;
        }
        await _ensureManualOverridesLoaded();
        const snapshot = key ? _getDetailSnapshot(key) : { item: null, stock: 0 };
        const item = snapshot.item;
        const override = key ? _getOverrideByKey(key) : null;
        const [keyCar = '', keyPart = '', keyColor = ''] = key ? key.split('||') : ['', '', ''];
        // 재고 키(차종||품명||컬러)를 우선 — item.color의 표시용 '-'가 실제 값을 덮지 않도록
        const displayOr = (v) => {
            const s = String(v ?? '').trim();
            return s && s !== '-' ? s : '';
        };
        const carModel = String(override?.carModel || keyCar || displayOr(item?.carModel) || '').trim();
        const partName = String(override?.partName || keyPart || displayOr(item?.partName) || '').trim();
        const color = String(
            override?.color != null && String(override.color).trim() !== ''
                ? override.color
                : (key ? keyColor : displayOr(item?.color))
        ).trim();
        const currentStock = item ? snapshot.stock : 0;
        const products = _getLaserRelatedProducts();
        const carModels = [...new Set(products.map(prod => prod.carModel).filter(Boolean))];
        if (carModel && !carModels.includes(carModel)) carModels.push(carModel);
        carModels.sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const latestInRecord = item && (item.inRecords || []).length > 0
            ? [...item.inRecords].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0]
            : null;
        const parsedLot = _parseManualLotPair(latestInRecord?.lotNo || '');
        const initialPaintLot = (override?.paintLot || (latestInRecord && latestInRecord.note === '수기조정' ? parsedLot.paintLot : '') || '').trim();
        const initialInjectionLot = (override?.injectionLot || parsedLot.injectionLot || '').trim();
        const calculatedLots = (!addMode && key && item) ? _buildLotBalanceRows(key, item) : [];
        // 보정 모달은 "현재 전산 재고" 기준으로 연다. 과거 보정 시점 스냅샷(override.lots·actualQty)이
        // 아니라 작업 출고까지 반영된 현재 LOT 잔량(calculatedLots)을 채워, 지금의 재고에 LOT을
        // 지정/수정할 수 있게 한다. 잔량 0 LOT은 제외(저장 시에도 0행은 무시).
        const positiveLots = (calculatedLots || []).filter(function(l) { return _normalizeQty(l.qty) > 0; });
        const initialLots = (!addMode && positiveLots.length > 0)
            ? positiveLots
            : [{ paintLot: initialPaintLot, injectionLot: initialInjectionLot, qty: addMode ? 0 : currentStock }];

        // 이 항목이 제품 마스터에 없는 품명인가 (= 유령 품목)
        const _isUnmatchedItem = !!_canonicalStandbyRecord(
            { carModel, partName, color },
            Storage.getAll(DB.STORES.PRODUCTS) || [],
            Storage.getAll(DB.STORES.INJECTION_MATERIALS) || []
        )._unmatchedProduct;

        // 유령 품목은 읽기전용으로 고정하면 고칠 방법이 없으므로 드롭다운으로 재지정하게 한다.
        const _useSelectIdentity = addMode || _isUnmatchedItem;

        const unmatchedBanner = (!addMode && _isUnmatchedItem) ? `
            <div style="background:rgba(239,68,68,0.07);border:1px solid rgba(239,68,68,0.35);border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:0.82rem;line-height:1.5;">
                <strong style="color:var(--accent-red);display:flex;align-items:center;gap:4px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;">warning</span> 제품 마스터에 없는 품명입니다
                </strong>
                <div style="margin-top:5px;color:var(--text-secondary);">
                    <strong>${_escapeAttr(partName)}</strong>${color ? ' / ' + _escapeAttr(color) : ''} 은(는) 제품 품명이 아니라
                    사출 자재명이거나 오타일 수 있습니다. 아래에서 <strong>올바른 제품</strong>으로 다시 지정한 뒤 저장하세요.
                </div>
            </div>` : '';

        // 기존 아이템 수량 수정: 차종/품명/컬러는 고정 표시 (제품 마스터 미등록이어도 누락되지 않음)
        const identityFieldsHtml = _useSelectIdentity ? `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">차종</label>
                    <select class="form-select" id="lsbAdjustCarModel" onchange="LaserStandbyModule.onAdjustCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(name => `<option value="${_escapeAttr(name)}" ${name === carModel ? 'selected' : ''}>${_escapeAttr(name)}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">품명</label>
                    <select class="form-select" id="lsbAdjustPartName" onchange="LaserStandbyModule.onAdjustPartChange()">
                        <option value="">-- 품명 선택 --</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">컬러</label>
                    <select class="form-select" id="lsbAdjustColor">
                        <option value="">-- 컬러 선택 --</option>
                    </select>
                </div>
            </div>` : `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">차종</label>
                    <input type="text" class="form-input" value="${_escapeAttr(carModel || '-')}" readonly
                        style="background:var(--bg-secondary, #f3f4f6);cursor:default;">
                    <input type="hidden" id="lsbAdjustCarModel" value="${_escapeAttr(carModel)}">
                </div>
                <div class="form-group">
                    <label class="form-label">품명</label>
                    <input type="text" class="form-input" value="${_escapeAttr(partName || '-')}" readonly
                        style="background:var(--bg-secondary, #f3f4f6);cursor:default;">
                    <input type="hidden" id="lsbAdjustPartName" value="${_escapeAttr(partName)}">
                </div>
                <div class="form-group">
                    <label class="form-label">컬러</label>
                    <input type="text" class="form-input" value="${_escapeAttr(color || '-')}" readonly
                        style="background:var(--bg-secondary, #f3f4f6);cursor:default;">
                    <input type="hidden" id="lsbAdjustColor" value="${_escapeAttr(color)}">
                </div>
            </div>`;

        const stocktakeBanner = isStocktake ? `
            <div style="background:rgba(22,163,74,0.07);border:1px solid rgba(22,163,74,0.3);border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:0.82rem;line-height:1.5;">
                <strong style="color:var(--accent-green,#16a34a);display:flex;align-items:center;gap:4px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;">fact_check</span> 재고실사 입력
                </strong>
                <div style="margin-top:5px;color:var(--text-secondary);">
                    실제로 세어본 수량을 그대로 입력하세요. 전산 재고와의 차이는 자동 계산되어 실사 이력에 남습니다.
                </div>
            </div>` : '';

        UIUtils.showModal(isStocktake ? '레이저 대기 재고실사' : (addMode ? '레이저 대기 재공품 추가' : '레이저 대기 수량 보정'), `
            ${unmatchedBanner}
            ${stocktakeBanner}
            <input type="hidden" id="lsbAdjustIsStocktake" value="${isStocktake ? '1' : ''}">
            <div style="background:rgba(59,130,246,0.06);border:1px solid rgba(59,130,246,0.15);border-radius:8px;padding:12px 14px;margin-bottom:14px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                    현재 전산 재고 <strong style="color:var(--accent-blue);">${UIUtils.formatNumber(currentStock)} EA</strong>
                </div>
            </div>
            ${identityFieldsHtml}
            <div class="form-row" style="margin-bottom:12px;">
                <div class="form-group">
                    <label class="form-label">${isStocktake ? '실사 수량 (실제 카운트)' : (addMode ? '추가 수량' : '수정 후 총수량')}</label>
                    <input type="number" class="form-input" id="lsbAdjustQty" value="${currentStock}" min="0" placeholder="0" oninput="LaserStandbyModule.onAdjustTotalQtyInput(this.value)">
                </div>
            </div>
            ${!addMode ? `
            <div class="form-row" style="margin-bottom:12px;">
                <div class="form-group">
                    <label class="form-label">사유 <span style="font-weight:400;color:var(--text-muted);font-size:0.72rem;">(재고를 낮추는 보정은 필수 입력 — 실사 결과·출고 오류 등)</span></label>
                    <textarea class="form-input" id="lsbAdjustReason" rows="2" placeholder="예: 7/28 실사 결과 반영, 260708 LOT 파손 3개 폐기 등"
                        style="resize:vertical;">${_escapeHtml(override?.note || '')}</textarea>
                </div>
            </div>` : ''}
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:12px;">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                    <div>
                        <strong style="font-size:0.85rem;">LOT별 재고 배분</strong>
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">도장·사출 LOT는 YYMMDD(6자리) 필수 · LOT 수량 합계 = 총수량</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-outline" onclick="LaserStandbyModule.addAdjustLotRow()">
                        <span class="material-symbols-outlined" style="font-size:1rem;">add</span> LOT 추가
                    </button>
                </div>
                <div id="lsbAdjustLotRows">${initialLots.map(_adjustLotRowHtml).join('')}</div>
            </div>
            ${!addMode ? _buildAdjustNotifyHtml('lsbAdjust') : ''}
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserStandbyModule.saveAdjustModal('${encodeURIComponent(key)}', ${addMode ? 'true' : 'false'})">${addMode ? '등록' : '저장'}</button>
        `, 'lg');

        if (addMode) {
            setTimeout(() => {
                onAdjustCarChange(partName, color);
                _ensureSelectOption(document.getElementById('lsbAdjustPartName'), partName, partName);
                _ensureSelectOption(document.getElementById('lsbAdjustColor'), color, color || '-');
            }, 0);
        } else if (_isUnmatchedItem) {
            // 유령 품목 재지정: 차종의 제품 목록만 채우고, 잘못된 품명은 선택지에 넣지 않는다.
            setTimeout(() => { onAdjustCarChange(); }, 0);
        }
    }

    // 수기 보정(수량 보정/수동입고/수동출고)은 권한자만 할 수 있는데 작성자가 안 남으면
    // 누가 고쳤는지 추적할 수 없다 — _manualOverrides에 저장하는 모든 경로에서 공용으로 쓴다.
    function _currentAuthorName() {
        try {
            const u = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? AuthModule.getCurrentUser() : null;
            return (u && (u.displayName || u.username || u.name || u.userName || u.id)) || '';
        } catch (e) { return ''; }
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
                <input type="checkbox" class="${prefix}-notify-user" value="${_escapeAttr(u.id)}"${checked ? ' checked' : ''} style="width:14px;height:14px;accent-color:#dc2626;">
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
                    category: opts.category || 'laser-standby',
                    priority: opts.priority || 'high'
                });
            });
            if (typeof AuthModule.saveProdNotifyRecipients === 'function') {
                AuthModule.saveProdNotifyRecipients(userIds);
            }
        } catch (e) {
            console.warn('[LaserStandbyModule] 생산관리자 통보 실패:', e);
        }
    }

    async function saveAdjustModal(keyEnc = '', isAddMode = false) {
        const originalKey = keyEnc ? decodeURIComponent(keyEnc) : '';
        const addMode = isAddMode || !originalKey;
        if (addMode ? !_canEditStandby() : !_canAdjustStandby()) {
            UIUtils.toast(addMode
                ? '레이져 대기품 입력 권한이 없습니다. (관리자·설정에서 입력 권한 부여된 역할만 가능)'
                : '수정 권한이 있는 사용자만 수량을 보정할 수 있습니다.', 'warning');
            return;
        }
        await _ensureManualOverridesLoaded();
        const carModel = document.getElementById('lsbAdjustCarModel')?.value || '';
        const partName = document.getElementById('lsbAdjustPartName')?.value || '';
        const color = document.getElementById('lsbAdjustColor')?.value || '';
        let actualQty = _normalizeQty(document.getElementById('lsbAdjustQty')?.value || 0);
        const adjustReason = String(document.getElementById('lsbAdjustReason')?.value || '').trim();
        const isStocktake = (document.getElementById('lsbAdjustIsStocktake')?.value || '') === '1';
        if (isStocktake && !addMode) {
            const pendingMap = _pendingInboundQtyByKey();
            const pendKey = [originalKey, _itemKey(carModel, partName, color)].filter(Boolean)
                .find(function(k) { return pendingMap[k] > 0; });
            if (pendKey) {
                UIUtils.toast(`입고 확인 대기 중인 물량(${UIUtils.formatNumber(pendingMap[pendKey])} EA)이 있습니다. 위쪽 "입고 확인 대기"에서 입고처리를 먼저 한 뒤 재고 실사를 진행하세요.`, 'warning');
                return;
            }
        }
        const beforeStockForLog = originalKey ? _getDetailSnapshot(originalKey).stock : 0;
        // 재고를 낮추는 보정(실사 손실)은 사유 없이 조용히 사라지면 추적이 안 되므로 필수 입력으로 막는다.
        if (!addMode) {
            if (actualQty < beforeStockForLog && !adjustReason) {
                UIUtils.toast('재고를 낮추는 보정은 사유를 입력해야 합니다. (실사 결과·출고 오류 등)', 'warning');
                return;
            }
        }
        // 수정 보정: 수량 0 행도 읽어 총수량 0 판정에 사용. 저장 LOT는 아래에서 정리.
        const allLots = _readAdjustLotRows({ includeZero: true });
        let lots = allLots.filter(function(lot) { return lot.qty > 0; });

        // LOT 1개면 총수량과 동기화 (0 포함 — 0으로 비우기 보정)
        if (allLots.length === 1) {
            allLots[0].qty = actualQty;
            lots = actualQty > 0 ? [{ paintLot: allLots[0].paintLot, injectionLot: allLots[0].injectionLot, qty: actualQty }] : [];
        }
        if (!carModel || !partName) {
            UIUtils.toast('차종과 품명을 선택해 주세요.', 'warning');
            return;
        }

        // 총수량 0 또는 LOT 수량이 모두 0 → 대기 재고를 0으로 비우는 보정 (수정 모드만)
        const lotsAllZero = allLots.length > 0 && allLots.every(function(lot) { return lot.qty <= 0; });
        if (!addMode && (actualQty === 0 || (lots.length === 0 && lotsAllZero))) {
            actualQty = 0;
        }
        const isZeroEdit = !addMode && actualQty === 0;
        let effectiveLots = lots;

        if (isZeroEdit) {
            // 수량 0 보정: LOT 검증 없이 빈 LOT으로 저장 (재고를 0으로 맞춤)
            effectiveLots = [];
        } else {
            // 수량 > 0: 양수 LOT만 검사. 수량 0 행은 잔량 제거로 무시.
            const invalidLot = lots.find(function(lot) {
                return !lot.paintLot || !lot.injectionLot;
            });
            if (!lots.length || invalidLot) {
                UIUtils.toast('수량이 있는 LOT 행에 도장 LOT·사출 LOT를 모두 입력해 주세요. (총수량을 0으로 두면 재고 비우기 보정이 됩니다)', 'warning');
                return;
            }
            const lotFormatError = lots.reduce(function(err, lot) {
                if (err) return err;
                const paintErr = _lotValidationMessage(lot.paintLot);
                if (paintErr) return '도장 LOT: ' + paintErr;
                const injErr = _lotValidationMessage(lot.injectionLot);
                if (injErr) return '사출 LOT: ' + injErr;
                return null;
            }, null);
            if (lotFormatError) {
                UIUtils.toast(lotFormatError, 'warning');
                return;
            }
            if (addMode && actualQty <= 0) {
                UIUtils.toast('수량을 1개 이상 입력해 주세요.', 'warning');
                return;
            }
            const lotQtySum = lots.reduce(function(sum, lot) { return sum + lot.qty; }, 0);
            // 총수량과 LOT 합이 다르면: 마지막 LOT에 차이분을 흡수해 저장 가능하게 맞춤
            if (Math.abs(lotQtySum - actualQty) > 0.001) {
                if (lots.length >= 1 && actualQty > 0) {
                    const diff = actualQty - lotQtySum;
                    const last = lots[lots.length - 1];
                    const nextLast = last.qty + diff;
                    if (nextLast < 0) {
                        UIUtils.toast(
                            `LOT 수량 합계(${UIUtils.formatNumber(lotQtySum)} EA)와 수정 후 총수량(${UIUtils.formatNumber(actualQty)} EA)이 일치하지 않습니다. LOT 수량을 조정해 주세요.`,
                            'warning'
                        );
                        return;
                    }
                    last.qty = nextLast;
                    effectiveLots = lots.filter(function(lot) { return lot.qty > 0; });
                    if (!effectiveLots.length) {
                        // 차이 흡수 후 전부 0 → 0 보정으로 전환
                        actualQty = 0;
                        effectiveLots = [];
                    }
                } else if (actualQty === 0) {
                    effectiveLots = [];
                } else {
                    UIUtils.toast(
                        `LOT 수량 합계(${UIUtils.formatNumber(lotQtySum)} EA)와 수정 후 총수량(${UIUtils.formatNumber(actualQty)} EA)이 일치하지 않습니다.`,
                        'warning'
                    );
                    return;
                }
            } else {
                effectiveLots = lots;
            }
        }

        // isZeroEdit로 바뀌었을 수 있음
        if (!addMode && actualQty === 0) {
            effectiveLots = [];
        }

        const paintLot = [...new Set(effectiveLots.map(function(lot) { return lot.paintLot; }).filter(Boolean))].join(', ');
        const injectionLot = [...new Set(effectiveLots.map(function(lot) { return lot.injectionLot; }).filter(Boolean))].join(', ');

        const normalizedIdentity = _canonicalStandbyRecord(
            { carModel, partName, color },
            Storage.getAll(DB.STORES.PRODUCTS) || [],
            Storage.getAll(DB.STORES.INJECTION_MATERIALS) || []
        );

        // ⚠ 제품 마스터에 없는 품명으로는 수기 보정을 저장하지 않는다.
        // 예전에는 그대로 통과되어 사출 자재명('PAO COVER')이나 오타('HIGH BACLL KONB')가
        // 재공 현황에 제품인 척 남는 유령 품목이 되었다.
        if (normalizedIdentity._unmatchedProduct) {
            UIUtils.toast(
                `제품 마스터에 없는 품명입니다: ${carModel} / ${partName}${color ? ' / ' + color : ''}\n` +
                `제품 마스터에 등록된 품명·컬러를 선택하세요. (사출 자재명은 사용할 수 없습니다)`,
                'error'
            );
            return;
        }

        const normalizedCarModel = normalizedIdentity.carModel || carModel;
        const normalizedPartName = normalizedIdentity.partName || partName;
        const normalizedColor = normalizedIdentity.color || color;
        const nextKey = _itemKey(normalizedCarModel, normalizedPartName, normalizedColor);
        const currentIndex = originalKey
            ? _manualOverrides.findIndex(item => _itemKey(item.carModel, item.partName, item.color) === originalKey)
            : -1;

        const author = _currentAuthorName();

        const effectiveAt = new Date().toISOString();
        const nextRecord = {
            id: currentIndex >= 0 ? _manualOverrides[currentIndex].id : Storage.generateId(),
            carModel: normalizedCarModel,
            partName: normalizedPartName,
            color: normalizedColor,
            actualQty,
            paintLot,
            injectionLot,
            lots: effectiveLots,
            manualType: addMode ? 'add' : 'edit',
            note: adjustReason || undefined,
            author,
            isStocktake: !!isStocktake,
            effectiveAt,
            updatedAt: effectiveAt
        };

        _manualOverrides = _manualOverrides.filter((item, index) => {
            if (index === currentIndex) return false;
            return _itemKey(item.carModel, item.partName, item.color) !== nextKey;
        });
        _manualOverrides.push(nextRecord);
        await _saveManualOverrides();

        if (addMode && typeof AuthModule !== 'undefined' && typeof AuthModule.sendInternalMessage === 'function') {
            try {
                AuthModule.sendInternalMessage({
                    targetType: 'role',
                    targetId: 'prod_manager',
                    title: '레이저 대기 재공품 추가 알림',
                    body: [
                        `차종: ${normalizedCarModel}`,
                        `품명: ${normalizedPartName}`,
                        `컬러: ${normalizedColor || '-'}`,
                        `수량: ${UIUtils.formatNumber(actualQty)} EA`,
                        `도장 LOT: ${paintLot}`,
                        `사출 LOT: ${injectionLot}`,
                    ].join('\n'),
                    category: 'laser-standby',
                    priority: 'high'
                });
            } catch (e) {
                console.warn('[LaserStandbyModule] 생산관리자 통보 실패:', e);
            }
        }

        if (!addMode) {
            _sendAdjustNotify('lsbAdjust', {
                title: '레이저 대기 수량 보정 알림',
                body: [
                    `차종: ${normalizedCarModel}`,
                    `품명: ${normalizedPartName}`,
                    `컬러: ${normalizedColor || '-'}`,
                    `수정 후 수량: ${UIUtils.formatNumber(actualQty)} EA`,
                    adjustReason ? `사유: ${adjustReason}` : null,
                    `처리자: ${author || '-'}`
                ].filter(Boolean).join('\n')
            });
        }

        // 재고실사로 진입한 보정은 _manualOverrides(현재 상태)와 별개로 append-only 실사 이력에도 남긴다.
        // _manualOverrides는 이후 다른 보정이 다시 값을 바꾸면 "현재값"만 남지만, 실사 이력은
        // 언제 얼마나 차이가 났는지 추세를 보기 위한 것이므로 절대 덮어쓰지 않고 매번 추가한다.
        if (isStocktake) {
            await _ensureStocktakeLogLoaded();
            _stocktakeLog.push({
                id: Storage.generateId(),
                key: nextKey,
                carModel: normalizedCarModel,
                partName: normalizedPartName,
                color: normalizedColor,
                before: addMode ? 0 : beforeStockForLog,
                after: actualQty,
                diff: actualQty - (addMode ? 0 : beforeStockForLog),
                reason: adjustReason || '',
                author,
                date: UIUtils.today ? UIUtils.today() : effectiveAt.slice(0, 10),
                at: effectiveAt
            });
            await _saveStocktakeLog();
        }

        UIUtils.closeModal();
        renderAll();
        UIUtils.toast(
            addMode
                ? '레이저 대기 재공품이 추가되었습니다.'
                : (actualQty === 0 ? '수량이 0으로 보정되었습니다.' : '수량이 보정되었습니다.'),
            'success'
        );
    }

    // A/S 창고 화면 — 레이져 대기품(도장 완료, 레이져 미작업) 중 A/S품만 같은 화면으로 보여준다.
    function renderAsOnlyInto(container) {
        _lsbForceType = 'as';
        _renderContent(container);
    }

    function renderContentOnly(container) {
        _lsbForceType = '';
        _renderContent(container);
    }

    function _renderContent(container) {
        container.innerHTML = `
            <div id="lsbInboundPending"></div>
            <div id="lsbUnmatchedWarn"></div>
            <div id="lsbMismatchWarn"></div>
            <div id="lsbUnassignedWarn"></div>
            <div class="stat-cards" id="lsbStats" style="margin-bottom:16px;"></div>
            <div id="lsbFilterBar" style="margin:0 0 14px;"></div>
            <div class="card" style="margin-bottom:20px;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">inventory_2</span> 재공 재고 현황</h4>
                    ${_stocktakeHeaderActionsHtml()}
                </div>
                <div class="card-body" id="lsbInventory" style="padding:16px; display:flex; flex-direction:column; gap:14px;"></div>
            </div>
            <div class="card">
                <div class="card-header" style="flex-wrap:wrap;gap:8px;align-items:center;">
                    <h4><span class="material-symbols-outlined">table_rows</span> 입출고 현황</h4>
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-left:auto;">
                        <span style="font-size:0.75rem;color:var(--text-muted);">입고와 출고 내역을 분리 표시</span>
                        ${_standbyFlowDateBarHtml()}
                    </div>
                </div>
                <div class="card-body" id="lsbDetail" style="padding:0;"></div>
            </div>`;
        _initStandbyView();
    }

    // 서버에서 대기 재고 원본(도장/레이저 작업·제품·사출자재)과 CONFIG 수기 보정을 다시 받는다.
    async function _reloadStandbySources() {
        await Promise.allSettled(_REQUIRED_STORES.map(s => Storage.refresh(s)));
        await Promise.all([
            _ensureManualOverridesLoaded(true),
            _ensureHistoryResetsLoaded(true),
            _ensureUnmatchedActionsLoaded(true),
            _ensureConfirmCutoverLoaded(),
            _ensureInboundConfirmLoaded(true),
            _ensureStocktakeLogLoaded(true)
        ]);
    }

    async function refresh() {
        await _reloadStandbySources();
        _autoRefreshLastAt = Date.now();
        renderAll();
        UIUtils.toast('재고 현황을 새로고침했습니다.', 'info');
    }

    // ── 자동 갱신: 다른 기기에서 등록한 레이저 작업·도장 입고를 반영 ──
    // 대기 화면이 열려 있는 동안 주기적으로, 그리고 다른 창/탭에서 돌아왔을 때 서버에서 다시 받는다.
    // 모달 입력 중이거나 화면의 입력칸에 포커스가 있으면 이번 회차는 건너뛴다.
    const _AUTO_REFRESH_MS = 45000;
    const _AUTO_REFRESH_ON_RETURN_MIN_MS = 10000;
    let _autoRefreshTimer = null;
    let _autoRefreshBusy = false;
    let _autoRefreshLastAt = 0;
    let _autoRefreshReturnBound = false;

    function _standbyViewOpen() {
        return !!document.getElementById('lsbInventory');
    }

    function _canAutoRefreshNow() {
        if (document.hidden) return false;
        if (typeof UIUtils !== 'undefined' &&
            ((UIUtils.isPrimaryModalOpen && UIUtils.isPrimaryModalOpen()) ||
             (UIUtils.isChildModalOpen && UIUtils.isChildModalOpen()))) return false;
        const a = document.activeElement;
        if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.closest('#contentArea')) return false;
        return true;
    }

    async function _autoRefreshTick() {
        if (!_standbyViewOpen()) { _stopAutoRefresh(); return; }
        if (_autoRefreshBusy || !_canAutoRefreshNow()) return;
        _autoRefreshBusy = true;
        try {
            await _reloadStandbySources();
            _autoRefreshLastAt = Date.now();
            if (_standbyViewOpen() && _canAutoRefreshNow()) renderAll();
        } catch (e) {
            console.warn('[LaserStandbyModule] 자동 갱신 실패:', e);
        } finally {
            _autoRefreshBusy = false;
        }
    }

    function _onStandbyViewReturn() {
        if (document.hidden || !_standbyViewOpen()) return;
        if (Date.now() - _autoRefreshLastAt < _AUTO_REFRESH_ON_RETURN_MIN_MS) return;
        _autoRefreshTick();
    }

    function _startAutoRefresh() {
        _autoRefreshLastAt = Date.now();
        if (!_autoRefreshTimer) _autoRefreshTimer = setInterval(_autoRefreshTick, _AUTO_REFRESH_MS);
        if (!_autoRefreshReturnBound) {
            _autoRefreshReturnBound = true;
            document.addEventListener('visibilitychange', _onStandbyViewReturn);
            window.addEventListener('focus', _onStandbyViewReturn);
        }
    }

    function _stopAutoRefresh() {
        if (_autoRefreshTimer) { clearInterval(_autoRefreshTimer); _autoRefreshTimer = null; }
    }

    function openLayout() {
        Router.navigate('laser-layout');
    }

    function _openStandbyInForPart(carModel, partName, color) {
        UIUtils.closeModal();
        setTimeout(async () => {
            await openStandbyInModal();
            setTimeout(() => {
                const carSel = document.getElementById('lsbInCarModel');
                if (carSel) carSel.value = carModel || '';
                onStandbyInCarChange(partName || '');
                setTimeout(() => {
                    const colorSel = document.getElementById('lsbInColor');
                    if (colorSel && color) colorSel.value = color;
                    onStandbyInPartChange();
                }, 50);
            }, 80);
        }, 80);
    }

    function _openStandbyOutForPart(carModel, partName, color) {
        UIUtils.closeModal();
        setTimeout(async () => {
            await openStandbyOutModal();
            setTimeout(() => {
                const carSel = document.getElementById('lsbOutCarModel');
                if (carSel) carSel.value = carModel || '';
                onStandbyOutCarChange(partName || '');
                setTimeout(() => {
                    const colorSel = document.getElementById('lsbOutColor');
                    if (colorSel && color) colorSel.value = color;
                    onStandbyOutPartChange();
                }, 50);
            }, 80);
        }, 80);
    }

    // 입출고 이력 표가 모달보다 넓으면(사출 LOT 칩이 많은 품목) 가로 스크롤 대신 모달 폭을 늘려 맞춘다.
    function _fitDetailModalToHistory() {
        const fit = function() {
            try {
                const overlay = document.getElementById('modal');
                const container = overlay && overlay.querySelector('.modal-container');
                if (!container) return;
                const wrap = Array.prototype.find.call(
                    container.querySelectorAll('.modal-body div'),
                    function(el) { return el.style && el.style.overflow === 'auto' && el.querySelector(':scope > table.data-table'); }
                );
                if (!wrap) return;
                const need = wrap.scrollWidth - wrap.clientWidth;
                if (need <= 2) return;
                const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mes-fit-scale')) || 1;
                const maxW = Math.floor(window.innerWidth / scale) - 16;
                const target = Math.min(maxW, container.offsetWidth + need + 12);
                container.style.setProperty('max-width', target + 'px', 'important');
                container.style.setProperty('width', target + 'px', 'important');
            } catch (e) { /* 폭 자동 맞춤은 표시 보조 기능 — 실패해도 무시 */ }
        };
        setTimeout(fit, 0);
        setTimeout(fit, 120);
    }

    async function _showItemDetail(keyEnc, event) {
        if (event && event.stopPropagation) event.stopPropagation();

        const key = decodeURIComponent(keyEnc);
        const [carModel, partName, color] = key.split('||');
        const snapshot = _getDetailSnapshot(key);
        const stock = snapshot.stock;
        const totalIn = snapshot.totalIn;
        const totalOut = snapshot.totalOut;
        const allRows = snapshot.allRows;
        const lotBalRows = _buildLotBalanceRows(key, snapshot.item);
        const unmatchedQty = Math.round((Number(lotBalRows.unmatched) || 0) * 1000) / 1000;
        const physicalLotSum = _lotPhysicalSum(lotBalRows);
        const _cmJs = String(carModel || '').replace(/'/g, "\\'");
        const _pnJs = String(partName || '').replace(/'/g, "\\'");
        const _clJs = String(color || '').replace(/'/g, "\\'");
        const _keyJs = encodeURIComponent(key);
        const _emJs = encodeURIComponent(carModel || '');
        const _epJs = encodeURIComponent(partName || '');
        const _ecJs = encodeURIComponent(color || '');
        const canEdit = _canEditStandby();
        const canAdjust = _canAdjustStandby();

        // ✓ 도장LOT 기준으로 묶어서 1행으로 표시 — 사출LOT는 (수량) 태그로 참고 나열만 한다.
        const _lotGroupsByPaintLot = {};
        lotBalRows.forEach(r => {
            const gKey = r.paintLot || '-';
            if (!_lotGroupsByPaintLot[gKey]) _lotGroupsByPaintLot[gKey] = { paintLot: r.paintLot || '-', lots: [], totalQty: 0 };
            _lotGroupsByPaintLot[gKey].lots.push({ lotNo: r.lotNo, qty: r.qty });
            _lotGroupsByPaintLot[gKey].totalQty += Number(r.qty) || 0;
        });
        const lotGroupRows = Object.values(_lotGroupsByPaintLot)
            .sort((a, b) => String(a.paintLot).localeCompare(String(b.paintLot)));

        const lotRowsHtml = lotGroupRows.map(g => {
            // 이력표와 같은 색 규칙 — 같은 사출 LOT은 어디서든 같은 음영으로 보인다.
            const lotTags = g.lots.map(l => `
                <span style="display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:999px;font-size:0.76rem;font-family:monospace;font-weight:700;white-space:nowrap;${StockDetailUI.lotChipStyle(l.lotNo, 'inj')}">
                    ${l.lotNo || '-'} <strong>(${UIUtils.formatNumber(l.qty)})</strong>
                </span>`).join(' ');
            return `
            <tr>
                <td style="white-space:nowrap;">${StockDetailUI.renderLotChips(g.paintLot, 'paint')}</td>
                <td><div style="display:flex;flex-wrap:wrap;gap:4px;">${lotTags}</div></td>
                <td style="text-align:right;color:var(--accent-blue);font-weight:600;white-space:nowrap;">${UIUtils.formatNumber(g.totalQty)}</td>
                ${canAdjust ? `<td style="text-align:center;white-space:nowrap;">
                    <button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;"
                        onclick="UIUtils.closeModal();setTimeout(()=>LaserStandbyModule.openAdjustModal('${_keyJs}'),80);">
                        수량 보정
                    </button>
                    ${(_isAdminUser() && g.paintLot && g.paintLot !== '-' && g.totalQty > 0) ? `
                    <button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;margin-left:4px;color:#7c3aed;border-color:#c4b5fd;"
                        title="이 도장 LOT 수량 전체를 잔여 재공품으로 보냅니다 (MES 관리자 전용)"
                        onclick="LaserStandbyModule.transferPaintLotToRework('${_keyJs}','${encodeURIComponent(g.paintLot)}');">
                        잔여재공품으로
                    </button>` : ''}
                </td>` : ''}
            </tr>`;
        }).join('');

        const simpleHistItems = _standbyToSimpleHistItems(allRows);

        // 안전장치: 이력을 재생한 "현재 수량"과 실제 재고(stock)가 어긋나면 조용히 틀린 값을 보여주지 않고
        // 화면에 경고를 띄운다. (수기 보정 diff 계산이 절대값 지시를 델타로 잘못 누적하는 등의 회귀를 조기에 잡기 위함)
        const _mismatchInfo = _computeReplayMismatch(stock, allRows, unmatchedQty);
        const _replayedStock = _mismatchInfo.replayedStock;
        const _stockMismatch = _mismatchInfo.mismatch;
        if (_stockMismatch) {
            console.error('[LaserStandby] 이력 재생 결과가 재고와 불일치:', {
                key, carModel, partName, color, stock, replayedStock: _replayedStock
            });
        }

        const historySection = StockDetailUI.buildSimpleHistorySection(simpleHistItems, {
            floorZero: false,
            splitLots: true,
            showActions: canEdit,
            routeLinkFn: function(item) {
                return _standbyRouteLink(item);
            },
            actionHtmlFn: canEdit ? function(item) {
                // 이력 리셋 스냅샷만 제외. 리셋 이전 기록도 입력 실수 교정 가능
                if (!item || !item.editKind || !item.sourceId || item.isHistoryReset || item.routeLabel === '이력 리셋') return '';
                // 미차감 반영/리셋은 만들 때와 같은 권한(관리자)으로만 고치거나 지울 수 있다.
                if (item.editKind === 'standby_unmatched' && !_isAdminUser()) return '';
                const st = encodeURIComponent(item.sourceType || '');
                const sid = encodeURIComponent(item.sourceId || '');
                const editBtn = `<button class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;"
                    onclick="event.stopPropagation();UIUtils.closeModal();setTimeout(function(){LaserStandbyModule.openEditHistoryRecord('${item.editKind}','${st}','${sid}');},80);">수정</button>`;
                // 삭제는 관리자 전용으로 하드코딩 — 수정 권한(canEdit)만으로는 원본 레코드를 지울 수 없다.
                const deleteBtn = _isAdminUser()
                    ? `<button class="btn btn-sm btn-danger" style="font-size:0.72rem;padding:2px 8px;margin-left:4px;"
                        onclick="event.stopPropagation();UIUtils.closeModal();setTimeout(function(){LaserStandbyModule.deleteFlowRecord('${item.isOut ? 'out' : 'in'}','${st}','${sid}');},80);">삭제</button>`
                    : '';
                return editBtn + deleteBtn;
            } : null,
            // 단일 장부: 이력 리셋 기준선만 절대값. 수기보정은 입출고 델타로만 재생.
            getAbsoluteAfter: function(item) {
                if (item && item.isHistoryReset && item.absoluteAfter != null) return item.absoluteAfter;
                return null;
            }
        });

        UIUtils.showModal(
            `📦 ${carModel} · ${partName}${color && color !== '-' ? ' · ' + (_standbyDisplayColor(carModel, partName, color) || color) : ''}`,
            `
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;padding:10px 14px;
                        background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;flex-wrap:wrap;">
                <span><strong>${carModel}</strong></span>
                <span style="color:var(--text-muted);">·</span>
                <span><strong>${partName}</strong></span>
                ${color && color !== '-' ? `<span style="color:var(--text-muted);">·</span><span>${color}</span>` : ''}
                <span style="margin-left:auto;font-size:0.82rem;color:var(--text-muted);">
                    현재 재고 <strong style="color:var(--accent-blue);font-size:1rem;">${UIUtils.formatNumber(stock)}</strong> EA
                    <span style="margin:0 6px;opacity:0.45;">·</span>
                    입고 ${UIUtils.formatNumber(totalIn)} / 출고 ${UIUtils.formatNumber(totalOut)}
                </span>
            </div>
            ${_stockMismatch ? `
            <div style="background:rgba(220,38,38,0.08);border:1px solid rgba(220,38,38,0.35);border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:0.82rem;line-height:1.5;">
                <strong style="color:var(--accent-red);display:flex;align-items:center;gap:4px;">
                    <span class="material-symbols-outlined" style="font-size:1rem;">error</span> 이력과 재고가 일치하지 않습니다
                </strong>
                <div style="margin-top:5px;color:var(--text-secondary);">
                    현재 재고는 <strong>${UIUtils.formatNumber(stock)} EA</strong>인데 아래 입출고 이력을 재생한 값은
                    <strong>${UIUtils.formatNumber(_replayedStock)} EA</strong>로 서로 다릅니다. 이력의 "현재 수량" 열을 그대로 믿지 말고,
                    '수량 보정'으로 실제 재고를 다시 맞춘 뒤에도 계속 보이면 데이터 담당자에게 문의하세요.
                </div>
            </div>` : ''}
            ${unmatchedQty > 0.001 ? `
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
                                과거 출고가 보유 LOT보다 많아 생긴 미차감입니다. 이후 입고로 자동 상쇄되지 않으니,
                                <strong>이력을 확인</strong>한 뒤 <strong>반영</strong>할지 <strong>리셋</strong>할지 선택하세요.
                            </div>
                            <ul style="margin:8px 0 0;padding-left:18px;color:var(--text-secondary);">
                                <li><strong>반영</strong> — 현재 보유 LOT을 과다출고로 처리
                                    → 표시 재고 <strong>${_fmtStockQty(stock)}</strong> → <strong style="color:var(--accent-red);">0</strong>으로 <u>줄어듭니다</u>.
                                    실제로 그만큼 더 나간 게 맞을 때만 선택하세요.</li>
                                <li><strong>리셋</strong> — 미차감만 0 · 표시 재고 <strong>${_fmtStockQty(stock)}</strong> <u>그대로 유지</u>.
                                    지난 LOT에서 생긴 오차라 지금 재고와 무관할 때 선택하세요.</li>
                                <li><strong>이력 확인</strong> — 처리하지 않고 입출고 이력에서 원인 출고를 먼저 확인</li>
                            </ul>
                            <div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px;">
                                <button type="button" class="btn btn-sm btn-outline"
                                    onclick="document.getElementById('lsbInvHistorySection')&&document.getElementById('lsbInvHistorySection').scrollIntoView({behavior:'smooth',block:'start'})">
                                    <span class="material-symbols-outlined" style="font-size:0.9rem;">history</span> 이력 확인
                                </button>
                                ${_isAdminUser() ? `
                                <button type="button" class="btn btn-sm" style="background:#b45309;color:#fff;border-color:#b45309;"
                                    onclick="LaserStandbyModule.openUnmatchedActionModal('${_emJs}','${_epJs}','${_ecJs}','absorb',${unmatchedQty},${stock},${physicalLotSum})">
                                    <span class="material-symbols-outlined" style="font-size:0.9rem;">playlist_add_check</span> 반영 (재고 0)
                                </button>
                                <button type="button" class="btn btn-sm" style="background:#0369a1;color:#fff;border-color:#0369a1;"
                                    onclick="LaserStandbyModule.openUnmatchedActionModal('${_emJs}','${_epJs}','${_ecJs}','clear',${unmatchedQty},${stock},${physicalLotSum})">
                                    <span class="material-symbols-outlined" style="font-size:0.9rem;">restart_alt</span> 리셋 (재고 ${_fmtStockQty(stock)} 유지)
                                </button>` : `
                                <span style="font-size:0.75rem;color:var(--text-muted);align-self:center;">반영·리셋은 관리자만 실행할 수 있습니다.</span>`}
                            </div>
                        </div>
                    </div>
                </div>
            </div>` : ''}
            ${StockDetailUI.buildLotTableSection({
                headers: canAdjust ? ['도장 LOT', '사출 LOT', '현재 수량', ''] : ['도장 LOT', '사출 LOT', '현재 수량'],
                colSpan: canAdjust ? 4 : 3,
                qtyColIndex: 2,
                totalQty: lotGroupRows.reduce((s, g) => s + (Number(g.totalQty) || 0), 0),
                totalLabel: '보관 합계',
                rowsHtml: lotRowsHtml
            })}
            ${_standbyHistoryPaintLotFilterHtml(lotGroupRows)}
            <div id="lsbInvHistorySection">${historySection}</div>
            `,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>${_canEditStandby() ? `
            <button class="btn btn-primary" onclick="UIUtils.closeModal();setTimeout(()=>LaserStandbyModule.openAdjustModal('${_keyJs}', true),80);">
                <span class="material-symbols-outlined" style="font-size:1rem;">add_box</span> 재고 등록
            </button>` : ''}${canAdjust ? `
            <button class="btn btn-outline" onclick="UIUtils.closeModal();setTimeout(()=>LaserStandbyModule.openAdjustModal('${_keyJs}', false, true),80);">
                <span class="material-symbols-outlined" style="font-size:1rem;">fact_check</span> 재고 실사
            </button>` : ''}`,
            'lg'
        );
        _fitDetailModalToHistory();
    }

    function _standbyHistoryPaintLotFilterHtml(lotGroupRows) {
        const groups = (lotGroupRows || []).filter(function(group) {
            return group && group.paintLot && group.paintLot !== '-' && group.paintLot !== 'LOT 미지정';
        });
        if (!groups.length) return '';
        const sectionId = 'lsbInvHistorySection';
        const buttons = groups.map(function(group) {
            const lot = String(group.paintLot || '');
            const qty = Number(group.totalQty) || 0;
            return `<button type="button" class="btn btn-sm btn-outline lsb-history-lot-filter"
                        data-history-section="${sectionId}" data-filter-lot="${encodeURIComponent(lot)}"
                        onclick="LaserStandbyModule.filterHistoryByPaintLot('${sectionId}','${encodeURIComponent(lot)}')"
                        style="font-size:0.74rem;padding:3px 9px;white-space:nowrap;">
                        ${StockDetailUI.renderLotChips(lot, 'paint')}
                        <strong style="margin-left:3px;">${UIUtils.formatNumber(qty)} EA</strong>
                    </button>`;
        }).join('');
        return `
            <div style="margin:16px 0 6px;padding:9px 11px;border-radius:8px;background:var(--bg-secondary);
                        border:1px solid var(--border-color);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong style="font-size:0.78rem;margin-right:2px;">도장 LOT 이력 보기</strong>
                <button type="button" class="btn btn-sm btn-primary lsb-history-lot-filter"
                    data-history-section="${sectionId}" data-filter-lot=""
                    onclick="LaserStandbyModule.filterHistoryByPaintLot('${sectionId}','')"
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

        document.querySelectorAll(`.lsb-history-lot-filter[data-history-section="${sectionId}"]`).forEach(function(button) {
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

    // ── 레이져 대기품 수동입고 ────────────────────────────────────────────
    // A/S 창고 반제품 탭의 "반제품 초기 재고" — 같은 수동입고를 A/S품만으로 연다.
    // MES 이전부터 있던 A/S 반제품은 사출 LOT를 모르는 경우가 많아, 비워 두면 'LOT 미지정(미확인)'으로 남긴다.
    let _lsbInAsOnly = false;
    function _standbyInProducts() {
        const list = _getLaserTargetProducts();
        return _lsbInAsOnly ? list.filter(function (p) { return ItemType.isAs(p.itemType); }) : list;
    }

    function openAsInitialStockModal() {
        return openStandbyInModal({ asOnly: true });
    }

    async function openStandbyInModal(opts) {
        if (!_canEditStandby()) {
            UIUtils.toast('레이져 대기품 입력 권한이 없습니다. (관리자·설정에서 입력 권한 부여된 역할만 가능)', 'warning');
            return;
        }
        _lsbInAsOnly = !!(opts && opts.asOnly);
        await _ensureManualOverridesLoaded();

        const asOnly    = _lsbInAsOnly;
        const products  = _standbyInProducts();
        const carModels = [...new Set(products.map(p => p.carModel).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const today = new Date().toISOString().slice(0, 10);
        const fg = (flex) => `class="form-group" style="flex:${flex};margin-bottom:0;min-width:0;"`;

        UIUtils.showModal(asOnly ? 'A/S 반제품 초기 재고 입력' : '레이져 대기품 수동입고', `
            <div style="background:rgba(249,115,22,0.08);border:1px solid rgba(249,115,22,0.18);border-radius:8px;padding:10px 14px;margin-bottom:12px;font-size:0.82rem;color:var(--text-secondary);">
                ${asOnly
                    ? 'A/S 창고에 보관 중인 반제품(도장 완료 · 레이져 작업 전)을 도장 LOT별로 등록합니다. 레이져 작업이 이 LOT에서 차감됩니다.<br>사출 LOT를 모르면 비워 두세요 — "LOT 미지정"으로 남습니다.'
                    : '도장 완료 후 레이져 대기 재공품을 수동으로 추가 등록합니다.'}
                <span id="lsbInStockVal" style="display:block;margin-top:4px;color:var(--text-muted);">현재 전산 재고: — 품명을 선택하세요 —</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:10px 10px;align-items:flex-end;">
                <div ${fg('0 1 148px')}>
                    <label class="form-label">날짜</label>
                    <input type="date" class="form-input" id="lsbInDate" value="${today}">
                </div>
                <div ${fg('1 1 88px')}>
                    <label class="form-label">차종</label>
                    <select class="form-select" id="lsbInCarModel" onchange="LaserStandbyModule.onStandbyInCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(m => `<option value="${m}">${m}</option>`).join('')}
                    </select>
                </div>
                <div ${fg('1.6 1 140px')}>
                    <label class="form-label">품명</label>
                    <select class="form-select" id="lsbInPartName" onchange="LaserStandbyModule.onStandbyInPartChange()">
                        <option value="">-- 품명 선택 --</option>
                    </select>
                </div>
                <div ${fg('1.2 1 110px')}>
                    <label class="form-label">컬러</label>
                    <select class="form-select" id="lsbInColor">
                        <option value="">-- 컬러 선택 --</option>
                    </select>
                </div>
                <div ${fg('0 1 108px')}>
                    <label class="form-label">사출 LOT ${asOnly ? '<span style="color:var(--text-muted);font-weight:400;">(모르면 비움)</span>' : '<span style="color:var(--accent-red)">*</span>'}</label>
                    <input type="text" class="form-input" id="lsbInInjectionLot" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserStandbyModule._validateLotFormat(this)"
                        onblur="LaserStandbyModule._checkLotFormat(this)">
                </div>
                <div ${fg('0 1 120px')}>
                    <label class="form-label">도장 작업LOT <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="lsbInPaintLot" placeholder="YYMMDD" maxlength="6" inputmode="numeric"
                        oninput="LaserStandbyModule._validateLotFormat(this)"
                        onblur="LaserStandbyModule._checkLotFormat(this)">
                </div>
                <div ${fg('0 1 118px')}>
                    <label class="form-label">입고 수량 (EA) <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="lsbInQty" min="1" placeholder="0">
                </div>
                <div ${fg('2 1 160px')}>
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="lsbInNote" placeholder="${asOnly ? 'A/S 반제품 초기 재고' : '수기 대기입고'}">
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="LaserStandbyModule.saveStandbyInModal()">등록</button>
        `, 'min(720px, calc(100vw - 32px))');
    }

    function onStandbyInCarChange(selectedPartName = '') {
        const carModel  = document.getElementById('lsbInCarModel')?.value || '';
        const products  = _standbyInProducts();
        const partNames = [...new Set(products
            .filter(p => !carModel || p.carModel === carModel)
            .map(p => p.partName).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const partEl = document.getElementById('lsbInPartName');
        if (partEl) partEl.innerHTML = '<option value="">-- 품명 선택 --</option>' +
            partNames.map(n => `<option value="${n}" ${n === selectedPartName ? 'selected' : ''}>${n}</option>`).join('');
        onStandbyInPartChange();
    }

    function onStandbyInPartChange() {
        const carModel = document.getElementById('lsbInCarModel')?.value || '';
        const partName = document.getElementById('lsbInPartName')?.value || '';
        const colorEl  = document.getElementById('lsbInColor');
        if (!colorEl) return;

        const products = _standbyInProducts();
        const colors   = [...new Set(products
            .filter(p => (!carModel || p.carModel === carModel) && (!partName || p.partName === partName))
            .map(p => p.color || '').filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        colorEl.innerHTML = '<option value="">-- 컬러 선택 --</option>' +
            colors.map(c => `<option value="${c}">${c}</option>`).join('');

        const stockVal = document.getElementById('lsbInStockVal');
        if (stockVal && partName) {
            const { inventoryMap } = _buildInventorySnapshot();
            const keys  = Object.keys(inventoryMap).filter(k => k.startsWith(`${carModel}||${partName}||`));
            const stock = keys.reduce((s, k) => s + Math.max(0, (inventoryMap[k]?.inQty || 0) - (inventoryMap[k]?.outQty || 0)), 0);
            stockVal.textContent = `현재 전산 재고: ${UIUtils.formatNumber(stock)} EA`;
        } else if (stockVal) {
            stockVal.textContent = '현재 전산 재고: — 품명을 선택하세요 —';
        }
    }

    async function saveStandbyInModal() {
        if (!_canEditStandby()) {
            UIUtils.toast('레이져 대기품 입력 권한이 없습니다. (관리자·설정에서 입력 권한 부여된 역할만 가능)', 'warning');
            return;
        }
        await _ensureManualOverridesLoaded();

        const date         = (document.getElementById('lsbInDate')?.value || '').trim() || UIUtils.today();
        const carModel     = document.getElementById('lsbInCarModel')?.value || '';
        const partName     = document.getElementById('lsbInPartName')?.value || '';
        let color          = document.getElementById('lsbInColor')?.value || '';
        const inQty        = parseInt(document.getElementById('lsbInQty')?.value || '0', 10);
        const asOnly       = _lsbInAsOnly;
        const paintLot     = (document.getElementById('lsbInPaintLot')?.value || '').trim();
        const injLotInput  = (document.getElementById('lsbInInjectionLot')?.value || '').trim();
        // A/S 초기 재고: 사출 LOT를 모르면 실제 LOT에 임의 배정하지 않고 '(미확인)' = LOT 미지정으로 남긴다.
        const injectionLot = injLotInput || (asOnly ? '(미확인)' : '');
        const note         = (document.getElementById('lsbInNote')?.value || '').trim() || (asOnly ? 'A/S 반제품 초기 재고' : '수기 대기입고');

        if (!carModel || !partName || !inQty || inQty <= 0) {
            UIUtils.toast('차종, 품명, 입고 수량(1 이상)은 필수입니다.', 'warning');
            return;
        }
        const inColorCheck = _assertStandbyMasterColor(carModel, partName, color);
        if (!inColorCheck.ok) {
            UIUtils.toast(inColorCheck.message, 'warning');
            return;
        }
        color = inColorCheck.color;
        if (asOnly && !ItemType.isAs((_standbyInProducts().find(p => p.carModel === carModel && p.partName === partName) || {}).itemType)) {
            UIUtils.toast('A/S품만 등록할 수 있습니다.', 'warning');
            return;
        }
        if (!paintLot || !injectionLot) {
            UIUtils.toast('도장 LOT와 사출 LOT를 입력해 주세요.', 'warning');
            return;
        }
        const paintLotErr = _lotValidationMessage(paintLot);
        if (paintLotErr) {
            UIUtils.toast('도장 LOT: ' + paintLotErr, 'warning');
            document.getElementById('lsbInPaintLot')?.focus();
            return;
        }
        const injectionLotErr = (asOnly && !injLotInput) ? '' : _lotValidationMessage(injectionLot);
        if (injectionLotErr) {
            UIUtils.toast('사출 LOT: ' + injectionLotErr, 'warning');
            document.getElementById('lsbInInjectionLot')?.focus();
            return;
        }

        const { inventoryMap } = _buildInventorySnapshot();
        const key = _itemKey(carModel, partName, color);
        const item = inventoryMap[key];
        const currentStock = item ? Math.max(0, item.inQty - item.outQty) : 0;
        const newQty = currentStock + inQty;

        const existingIdx = _manualOverrides.findIndex(o =>
            _itemKey(o.carModel, o.partName, o.color || '') === key
        );
        // 항상 작업 출고까지 반영된 현재 권위 LOT 잔량에서 시작한다.
        // 원본 override.lots를 다시 쓰면 보정 이후 레이져 작업 차감이 되살아난다.
        let remainingLots = _buildLotBalanceRows(key, item).map(function(lot) {
            return {
                paintLot: String(lot.paintLot || '').trim(),
                injectionLot: String(lot.lotNo || '').trim(),
                qty: _normalizeQty(lot.qty)
            };
        }).filter(function(lot) { return lot.injectionLot && lot.qty > 0; });

        remainingLots = _scaleLotRowsToTotal(remainingLots, currentStock);
        if (!remainingLots.length && currentStock > 0) {
            // 기존 재고에 LOT 정보가 전혀 없어 (미확인)으로 이월된다 — 미지정 재고가 생기므로 경고.
            remainingLots.push({ paintLot: '', injectionLot: '(미확인)', qty: currentStock });
            UIUtils.toast(
                `기존 재고 ${UIUtils.formatNumber(currentStock)} EA에 LOT 정보가 없어 "LOT 미지정"으로 남습니다. ` +
                `수량 보정에서 이 재고의 도장·사출 LOT을 지정해 주세요.`,
                'warning'
            );
        }

        const matchIdx = remainingLots.findIndex(function(lot) {
            return lot.paintLot === paintLot && lot.injectionLot === injectionLot;
        });
        if (matchIdx >= 0) {
            remainingLots[matchIdx].qty += inQty;
        } else {
            remainingLots.push({ paintLot: paintLot, injectionLot: injectionLot, qty: inQty });
        }

        const remainingPaintLots = [...new Set(remainingLots.map(function(lot) { return lot.paintLot; }).filter(Boolean))].join(', ');
        const remainingInjectionLots = [...new Set(remainingLots.map(function(lot) { return lot.injectionLot; }).filter(Boolean))].join(', ');
        const effectiveAt = new Date().toISOString();
        const record = {
            id: existingIdx >= 0 ? _manualOverrides[existingIdx].id : Storage.generateId(),
            carModel, partName, color,
            actualQty: newQty,
            paintLot: remainingPaintLots,
            injectionLot: remainingInjectionLots,
            lots: remainingLots,
            date,
            note,
            manualType: 'add',
            author: _currentAuthorName(),
            effectiveAt,
            updatedAt: effectiveAt
        };
        if (existingIdx >= 0) {
            _manualOverrides[existingIdx] = record;
        } else {
            _manualOverrides.push(record);
        }
        await _saveManualOverrides();
        UIUtils.closeModal();
        UIUtils.toast(`${asOnly ? 'A/S 반제품 초기 재고 등록' : '레이져 대기품 수동입고'} 완료 — ${partName} +${UIUtils.formatNumber(inQty)} EA`, 'success');
        renderAll();
    }

    // ── 레이져 대기품 수동 출고 ──────────────────────────────────────────
    async function openStandbyOutModal() {
        if (!_canEditStandby()) {
            UIUtils.toast('레이져 대기품 입력 권한이 없습니다. (관리자·설정에서 입력 권한 부여된 역할만 가능)', 'warning');
            return;
        }
        await _ensureManualOverridesLoaded();

        const products  = _getLaserTargetProducts();
        const carModels = [...new Set(products.map(p => p.carModel).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));

        UIUtils.showModal('레이져 대기품 수동 출고', `
            <div id="lsbOutStockBox" style="background:rgba(239,68,68,0.06);border:1px solid rgba(239,68,68,0.18);border-radius:8px;padding:12px 14px;margin-bottom:14px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                    현재 전산 재고 <strong id="lsbOutStockVal" style="color:var(--accent-red);">— 품명을 선택하세요 —</strong>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">차종</label>
                    <select class="form-select" id="lsbOutCarModel" onchange="LaserStandbyModule.onStandbyOutCarChange()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModels.map(m => `<option value="${m}">${m}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">품명</label>
                    <select class="form-select" id="lsbOutPartName" onchange="LaserStandbyModule.onStandbyOutPartChange()">
                        <option value="">-- 품명 선택 --</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">컬러</label>
                    <select class="form-select" id="lsbOutColor">
                        <option value="">-- 컬러 선택 --</option>
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">출고 수량</label>
                    <input type="number" class="form-input" id="lsbOutQty" min="1" placeholder="0">
                </div>
                <div class="form-group">
                    <label class="form-label">도장 LOT - 임의입력</label>
                    <input type="text" class="form-input" id="lsbOutPaintLot" placeholder="도장 LOT 입력">
                </div>
                <div class="form-group">
                    <label class="form-label">사출 LOT - 임의입력</label>
                    <input type="text" class="form-input" id="lsbOutInjectionLot" placeholder="사출 LOT 입력">
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" style="background:var(--accent-red);border-color:var(--accent-red);"
                onclick="LaserStandbyModule.saveStandbyOutModal()">수동 출고 등록</button>
        `, 'lg');
    }

    function onStandbyOutCarChange(selectedPartName = '') {
        const carModel  = document.getElementById('lsbOutCarModel')?.value || '';
        const products  = _getLaserTargetProducts();
        const partNames = [...new Set(products
            .filter(p => !carModel || p.carModel === carModel)
            .map(p => p.partName).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        const partEl = document.getElementById('lsbOutPartName');
        if (partEl) partEl.innerHTML = '<option value="">-- 품명 선택 --</option>' +
            partNames.map(n => `<option value="${n}" ${n === selectedPartName ? 'selected' : ''}>${n}</option>`).join('');
        onStandbyOutPartChange();
    }

    function onStandbyOutPartChange() {
        const carModel = document.getElementById('lsbOutCarModel')?.value || '';
        const partName = document.getElementById('lsbOutPartName')?.value || '';
        const colorEl  = document.getElementById('lsbOutColor');
        if (!colorEl) return;

        const products = _getLaserTargetProducts();
        const colors   = [...new Set(products
            .filter(p => (!carModel || p.carModel === carModel) && (!partName || p.partName === partName))
            .map(p => p.color || '').filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));
        colorEl.innerHTML = '<option value="">-- 컬러 선택 --</option>' +
            colors.map(c => `<option value="${c}">${c}</option>`).join('');

        // 현재 재고 업데이트
        const stockVal = document.getElementById('lsbOutStockVal');
        if (stockVal && partName) {
            const { inventoryMap } = _buildInventorySnapshot();
            const key   = _itemKey(carModel, partName, '');
            const keys  = Object.keys(inventoryMap).filter(k => k.startsWith(`${carModel}||${partName}||`));
            const stock = keys.reduce((s, k) => s + Math.max(0, (inventoryMap[k]?.inQty || 0) - (inventoryMap[k]?.outQty || 0)), 0);
            stockVal.textContent = `${UIUtils.formatNumber(stock)} EA`;
        } else if (stockVal) {
            stockVal.textContent = '— 품명을 선택하세요 —';
        }
    }

    async function saveStandbyOutModal() {
        if (!_canEditStandby()) {
            UIUtils.toast('레이져 대기품 입력 권한이 없습니다. (관리자·설정에서 입력 권한 부여된 역할만 가능)', 'warning');
            return;
        }
        await _ensureManualOverridesLoaded();

        const carModel      = document.getElementById('lsbOutCarModel')?.value     || '';
        const partName      = document.getElementById('lsbOutPartName')?.value     || '';
        const color         = document.getElementById('lsbOutColor')?.value        || '';
        const outQty        = parseInt(document.getElementById('lsbOutQty')?.value || '0', 10);
        const paintLot      = document.getElementById('lsbOutPaintLot')?.value.trim()      || '';
        const injectionLot  = document.getElementById('lsbOutInjectionLot')?.value.trim()  || '';

        if (!carModel || !partName || !outQty || outQty <= 0) {
            UIUtils.toast('차종, 품명, 출고 수량(1 이상)은 필수입니다.', 'warning');
            return;
        }

        const { inventoryMap } = _buildInventorySnapshot();
        const key = _itemKey(carModel, partName, color);
        const item = inventoryMap[key];
        const currentStock = item ? Math.max(0, item.inQty - item.outQty) : 0;

        if (outQty > currentStock) {
            UIUtils.toast(`출고 수량(${outQty})이 현재 재고(${currentStock})를 초과합니다.`, 'warning');
            return;
        }

        const newQty = currentStock - outQty;
        const existingIdx = _manualOverrides.findIndex(o =>
            _itemKey(o.carModel, o.partName, o.color || '') === key
        );
        // 수동 출고도 원본 override가 아니라 정상 작업 차감까지 반영된 현재 LOT에서 시작한다.
        let remainingLots = _buildLotBalanceRows(key, item).map(function(lot) {
            return {
                paintLot: String(lot.paintLot || '').trim(),
                injectionLot: String(lot.lotNo || '').trim(),
                qty: _normalizeQty(lot.qty)
            };
        }).filter(function(lot) { return lot.injectionLot && lot.qty > 0; });

        // ✓ 계산된 LOT 잔량 합계가 재고 스냅샷(currentStock)과 어긋나는 경우(계산 경로 차이 등)
        //   마지막 LOT에 차액을 반영해 항상 합계가 일치하도록 맞춘다.
        remainingLots = _scaleLotRowsToTotal(remainingLots, currentStock);
        if (!remainingLots.length && currentStock > 0) {
            remainingLots.push({ paintLot: '', injectionLot: '(미확인)', qty: currentStock });
        }

        // LOT별 실사 보정이 있는 품목은 출고 후에도 LOT 배분을 보존한다.
        // 입력한 사출 LOT를 우선 차감하고, 미입력/잔여분은 등록 순서대로 차감한다.
        if (remainingLots.length > 0) {
            let remainingOut = outQty;
            const ordered = remainingLots.slice().sort(function(a, b) {
                const aPreferred = injectionLot && a.injectionLot === injectionLot ? 0 : 1;
                const bPreferred = injectionLot && b.injectionLot === injectionLot ? 0 : 1;
                return aPreferred - bPreferred;
            });
            ordered.forEach(function(lot) {
                if (remainingOut <= 0) return;
                const used = Math.min(lot.qty, remainingOut);
                lot.qty -= used;
                remainingOut -= used;
            });
            remainingLots = remainingLots.filter(function(lot) { return lot.qty > 0; });
        }
        const remainingPaintLots = remainingLots.length
            ? [...new Set(remainingLots.map(function(lot) { return lot.paintLot; }).filter(Boolean))].join(', ')
            : paintLot;
        const remainingInjectionLots = remainingLots.length
            ? [...new Set(remainingLots.map(function(lot) { return lot.injectionLot; }).filter(Boolean))].join(', ')
            : injectionLot;
        const effectiveAt = new Date().toISOString();
        const record = {
            id: existingIdx >= 0 ? _manualOverrides[existingIdx].id : Storage.generateId(),
            carModel, partName, color,
            actualQty: newQty,
            paintLot: remainingPaintLots,
            injectionLot: remainingInjectionLots,
            lots: remainingLots,
            manualType: 'out',
            author: _currentAuthorName(),
            effectiveAt,
            updatedAt: effectiveAt
        };
        if (existingIdx >= 0) {
            _manualOverrides[existingIdx] = record;
        } else {
            _manualOverrides.push(record);
        }
        await _saveManualOverrides();
        UIUtils.closeModal();
        renderAll();
        UIUtils.toast(`수동 출고 완료 — ${partName} ${outQty}EA (잔여 ${newQty}EA)`, 'success');
    }

    // ── 도장 LOT 단위 → 잔여 재공품 이관 (MES 관리자 전용) ─────────────────
    // 해당 도장 LOT의 대기 수량 전체를 레이져 대기품에서 수동 출고 처리하고,
    // 같은 사출 LOT 구성으로 잔여 재공품(ReworkWip) 입고 기록을 만든다.
    async function transferPaintLotToRework(keyEnc, paintLotEnc) {
        if (!_isAdminUser()) {
            UIUtils.toast('MES 관리자만 잔여 재공품으로 보낼 수 있습니다.', 'warning');
            return;
        }
        if (typeof ReworkWipModule === 'undefined' || typeof ReworkWipModule.receiveFromLaserStandby !== 'function') {
            UIUtils.toast('잔여 재공품 모듈을 불러올 수 없습니다.', 'error');
            return;
        }
        await _ensureManualOverridesLoaded();

        const key = decodeURIComponent(keyEnc || '');
        const paintLot = decodeURIComponent(paintLotEnc || '');
        const parts = key.split('||');
        const carModel = parts[0] || '', partName = parts[1] || '', color = parts[2] || '';
        // 상세 화면(_showItemDetail)과 같은 기준 — 화면에 보이는 LOT 수량 그대로 이관한다(비율 축소 없음).
        const snapshot = _getDetailSnapshot(key);
        const item = snapshot.item;
        const currentStock = Math.max(0, Number(snapshot.stock) || 0);

        const allLots = _buildLotBalanceRows(key, item).map(function(lot) {
            return { paintLot: String(lot.paintLot || '').trim(), injectionLot: String(lot.lotNo || '').trim(), qty: _normalizeQty(lot.qty) };
        }).filter(function(lot) { return lot.injectionLot && lot.qty > 0; });

        const moving = allLots.filter(function(l) { return l.paintLot === paintLot; });
        const remaining = allLots.filter(function(l) { return l.paintLot !== paintLot; });
        const moveQty = moving.reduce(function(s, l) { return s + l.qty; }, 0);
        if (moveQty <= 0) {
            UIUtils.toast('이관할 수량이 없습니다.', 'warning');
            return;
        }
        const note = '수기출고 - 잔여재공품 이관 (도장LOT ' + paintLot + ')';
        const msg = `도장 LOT ${paintLot} · ${UIUtils.formatNumber(moveQty)} EA 를 레이져 대기품에서 빼서 잔여 재공품으로 보냅니다.\n\n` +
            `${carModel} · ${partName}\n이관 후 레이져 대기 재고: ${UIUtils.formatNumber(currentStock - moveQty)} EA\n\n진행하시겠습니까?`;
        if (!window.confirm(msg)) return;

        let created = [];
        try {
            created = await ReworkWipModule.receiveFromLaserStandby({
                carModel, partName, color, paintLot, note,
                lots: moving.map(function(l) { return { lotNo: l.injectionLot, qty: l.qty }; })
            });
            if (!created || !created.length) throw new Error('잔여 재공품 입고 기록을 만들지 못했습니다.');

            const effectiveAt = new Date().toISOString();
            const idx = _manualOverrides.findIndex(function(o) { return _itemKey(o.carModel, o.partName, o.color || '') === key; });
            const record = {
                id: idx >= 0 ? _manualOverrides[idx].id : Storage.generateId(),
                carModel, partName, color,
                actualQty: currentStock - moveQty,
                paintLot: [...new Set(remaining.map(function(l) { return l.paintLot; }).filter(Boolean))].join(', '),
                injectionLot: [...new Set(remaining.map(function(l) { return l.injectionLot; }).filter(Boolean))].join(', '),
                lots: remaining,
                manualType: 'out',
                note: note,
                transferToRework: true,
                transferQty: moveQty,
                // 이 이관 기록을 지울 때 함께 지울 잔여 재공품 입고 기록 (중복 입고 방지)
                reworkWipIds: created.map(function(c) { return c && c.id; }).filter(Boolean),
                author: _currentAuthorName(),
                effectiveAt,
                updatedAt: effectiveAt
            };
            if (idx >= 0) _manualOverrides[idx] = record; else _manualOverrides.push(record);
            await _saveManualOverrides();
        } catch (e) {
            // 잔여 재공품 입고가 먼저 만들어졌다면 되돌려 이중 재고를 막는다.
            for (const c of (created || [])) {
                try { if (c && c.id) await Storage.delete(DB.STORES.REWORK_WIP, c.id); } catch (e2) { /* 무시 */ }
            }
            console.error('[LaserStandby] 잔여 재공품 이관 실패:', e);
            UIUtils.toast('잔여 재공품 이관에 실패했습니다: ' + (e && e.message ? e.message : e), 'error');
            return;
        }
        UIUtils.closeModal();
        renderAll();
        UIUtils.toast(`잔여 재공품으로 이관 완료 — 도장 LOT ${paintLot} · ${UIUtils.formatNumber(moveQty)} EA`, 'success');
        setTimeout(function() { _showItemDetail(keyEnc); }, 100);
    }

    // 이관 기록(override)과 연결된 잔여 재공품 입고 삭제.
    // 신규 기록은 reworkWipIds 로, ID가 없는 예전 기록은 source+이관 메모(도장LOT)+품목이 같은 것만 찾아 지운다.
    async function _removeTransferredReworkWip(override) {
        const store = DB.STORES.REWORK_WIP;
        let ids = Array.isArray(override.reworkWipIds) ? override.reworkWipIds.filter(Boolean) : [];
        if (!ids.length) {
            const note = String(override.note || '').trim();
            ids = (Storage.getAll(store) || []).filter(function(r) {
                return r && r.source === 'laser_standby_transfer'
                    && String(r.note || '').trim() === note
                    && String(r.partName || '') !== ''
                    && String(r.carModel || '') === String(override.carModel || '');
            }).map(function(r) { return r.id; });
        }
        for (const id of ids) {
            if (Storage.getById(store, id)) await Storage.remove(store, id);
        }
        return ids.length;
    }

    async function deleteFlowRecord(kind, sourceTypeEnc, sourceIdEnc) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 삭제할 수 있습니다.', 'warning');
            return;
        }

        const sourceType = decodeURIComponent(sourceTypeEnc || '');
        const sourceId = decodeURIComponent(sourceIdEnc || '');
        if (!sourceType || !sourceId) {
            UIUtils.toast('삭제할 원본 정보를 찾을 수 없습니다.', 'error');
            return;
        }

        // 미차감 반영/리셋은 스토어 레코드가 아니라 CONFIG에 쌓인 처리 이력이므로 전용 경로로 보낸다.
        if (sourceType === 'unmatched_absorb' || sourceType === 'unmatched_clear') {
            await deleteUnmatchedAction(encodeURIComponent(sourceId));
            return;
        }

        const label = kind === 'in' ? '입고' : '출고';
        UIUtils.confirm(`${label} 내역을 삭제하시겠습니까?`, async () => {
            try {
                if (sourceType === 'manual_override') {
                    await _ensureManualOverridesLoaded(true);
                    const before = _manualOverrides.length;
                    const target = _manualOverrides.find(row => String(row.id || '') === String(sourceId));
                    _manualOverrides = _manualOverrides.filter(row => String(row.id || '') !== String(sourceId));
                    if (_manualOverrides.length === before) {
                        UIUtils.toast('삭제할 수기 내역을 찾을 수 없습니다.', 'warning');
                        return;
                    }
                    await _saveManualOverrides();
                    // 잔여 재공품 이관 기록이면 그때 만든 잔여 재공품 입고도 함께 지운다.
                    // (남겨 두면 대기품 재고는 복구되는데 재공품은 그대로라 중복 재고가 생긴다)
                    if (target && target.transferToRework) {
                        try { await _removeTransferredReworkWip(target); }
                        catch (e2) { console.error('[LaserStandby] 이관 재공품 입고 삭제 실패:', e2); UIUtils.toast('잔여 재공품 입고 기록은 지우지 못했습니다. 잔여 재공품 화면에서 직접 삭제해 주세요.', 'warning'); }
                    }
                } else {
                    await Storage.remove(sourceType, sourceId);
                }

                await _ensureManualOverridesLoaded(true);
                renderAll();
                UIUtils.toast(`${label} 내역이 삭제되었습니다.`, 'success');
            } catch (e) {
                console.error('[LaserStandbyModule] flow record delete failed:', e);
                UIUtils.toast('삭제 중 오류가 발생했습니다.', 'error');
            }
        });
    }

    function _standbyMasterColors(carModel, partName) {
        const car = String(carModel || '').trim();
        const part = String(partName || '').trim();
        const products = _getLaserRelatedProducts();
        return [...new Set(products
            .filter(function(p) {
                return String(p.carModel || '').trim() === car && String(p.partName || '').trim() === part;
            })
            .map(function(p) { return String(p.color || '').trim(); })
            .filter(Boolean))]
            .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });
    }

    function _assertStandbyMasterColor(carModel, partName, color) {
        const colors = _standbyMasterColors(carModel, partName);
        if (!colors.length) return { ok: false, message: '제품 마스터에 해당 차종·품명이 없습니다.', colors: colors };
        const c = String(color || '').trim();
        if (!c) return { ok: false, message: '컬러를 선택해 주세요.', colors: colors };
        if (colors.indexOf(c) < 0) {
            return { ok: false, message: '컬러는 제품 마스터 값만 가능합니다: ' + colors.join(', '), colors: colors };
        }
        return { ok: true, color: c, colors: colors };
    }

    function _standbyRouteLink(item) {
        if (!item || item.isHistoryReset || item.routeLabel === '이력 리셋') return null;
        const sid = String(item.sourceId || '').trim();
        if (!sid) return null;
        const label = String(item.routeLabel || '').trim();
        const st = encodeURIComponent(item.sourceType || '');
        const idEnc = encodeURIComponent(sid);
        const labelEnc = encodeURIComponent(label);
        if (label === '도장 라인에서 입고' || item.editKind === 'standby_paint') {
            return {
                title: '도장 작업 실적으로 이동',
                onclick: `LaserStandbyModule.openHistRouteLink('paint','${idEnc}','${labelEnc}')`
            };
        }
        if (label === '레이져 생산' || item.editKind === 'standby_laser') {
            return {
                title: '레이져 작업일지로 이동',
                onclick: `LaserStandbyModule.openHistRouteLink('laser','${idEnc}','${labelEnc}')`
            };
        }
        if (label === '수동 입고' || label === '수동 출고' || item.editKind === 'standby_override') {
            const kind = item.editKind || 'standby_override';
            return {
                title: '수동 입출고 이력 수정',
                onclick: `UIUtils.closeModal();setTimeout(function(){LaserStandbyModule.openEditHistoryRecord('${kind}','${st}','${idEnc}');},80);`
            };
        }
        return null;
    }

    function openHistRouteLink(kind, sourceIdEnc, routeLabelEnc) {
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

    async function openEditHistoryRecord(editKind, sourceTypeEnc, sourceIdEnc) {
        if (!_canEditStandby()) {
            UIUtils.toast('레이져 대기품 입력 권한이 있는 사용자만 수정할 수 있습니다.', 'warning');
            return;
        }
        const sourceType = decodeURIComponent(sourceTypeEnc || '');
        const sourceId = decodeURIComponent(sourceIdEnc || '');
        if (editKind === 'standby_unmatched') {
            await openUnmatchedActionEdit(encodeURIComponent(sourceId));
            return;
        }
        if (editKind === 'standby_override') {
            await _ensureManualOverridesLoaded(true);
            const ov = (_manualOverrides || []).find(function(r) { return String(r.id || '') === String(sourceId); });
            if (!ov) { UIUtils.toast('수기 내역을 찾을 수 없습니다.', 'warning'); return; }
            const key = _itemKey(ov.carModel, ov.partName, ov.color || '');
            openAdjustModal(encodeURIComponent(key), false);
            return;
        }
        if (editKind === 'standby_paint' || editKind === 'standby_laser') {
            const store = editKind === 'standby_paint'
                ? (DB.STORES.PAINTING_WORK || 'painting_work')
                : (DB.STORES.LASER_WORK_LOG || 'laser_work_log');
            const rows = Storage.getAll(store) || [];
            const entry = rows.find(function(r) { return String(r.id || '') === String(sourceId); });
            if (!entry) { UIUtils.toast('원본 내역을 찾을 수 없습니다.', 'warning'); return; }
            // 확인 후 입고 전환 이후 도장 입고는 "실수량"이 권위이므로, 산출수량 수정 대신
            // 입고 확인(재확인) 모달로 보낸다 — 여기서 실수량·오차·LOT을 고친다.
            if (editKind === 'standby_paint') {
                await _ensureConfirmCutoverLoaded();
                await _ensureInboundConfirmLoaded();
                const allProducts = Storage.getAll(DB.STORES.PRODUCTS) || [];
                const injMats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
                const cw = _canonicalStandbyRecord(entry, allProducts, injMats);
                const stamp = _inventoryEventStamp(cw, cw.date || '', cw.endTime || cw.startTime || '');
                if (_isConfirmGated(stamp)) {
                    openInboundConfirmModal(encodeURIComponent(sourceId));
                    return;
                }
            }
            const products = _getLaserRelatedProducts();
            const carModels = [...new Set(products.map(function(p) { return p.carModel; }).filter(Boolean))]
                .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });
            const carModel = entry.carModel || '';
            const partName = entry.partName || '';
            const color = entry.color || '';
            const partNames = [...new Set(products.filter(function(p) { return !carModel || p.carModel === carModel; })
                .map(function(p) { return p.partName; }).filter(Boolean))]
                .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });
            if (partName && partNames.indexOf(partName) < 0) partNames.push(partName);
            const colors = _standbyMasterColors(carModel, partName);
            if (color && colors.indexOf(color) < 0) colors.push(color);
            const qty = editKind === 'standby_paint'
                ? (Number(entry.productionQty) || 0)
                : (Number(entry.quantity) || 0);
            const title = editKind === 'standby_paint' ? '도장 입고 내역 수정' : '레이져 출고(작업) 내역 수정';

            UIUtils.showModal(title, `
                <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px;">컬러는 제품 마스터에 등록된 값만 선택할 수 있습니다.</div>
                <div class="form-row">
                    <div class="form-group">
                        <label class="form-label">차종</label>
                        <select class="form-select" id="lsbHistEditCar" onchange="LaserStandbyModule.onHistEditCarChange('${editKind}')">
                            <option value="">-- 차종 --</option>
                            ${carModels.map(function(m) { return `<option value="${_escapeAttr(m)}"${m === carModel ? ' selected' : ''}>${_escapeAttr(m)}</option>`; }).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">품명</label>
                        <select class="form-select" id="lsbHistEditPart" onchange="LaserStandbyModule.onHistEditPartChange()">
                            <option value="">-- 품명 --</option>
                            ${partNames.map(function(n) { return `<option value="${_escapeAttr(n)}"${n === partName ? ' selected' : ''}>${_escapeAttr(n)}</option>`; }).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">컬러 <span style="color:var(--accent-red)">*</span></label>
                        <select class="form-select" id="lsbHistEditColor">
                            <option value="">-- 컬러 --</option>
                            ${colors.map(function(c) { return `<option value="${_escapeAttr(c)}"${c === color ? ' selected' : ''}>${_escapeAttr(c)}</option>`; }).join('')}
                        </select>
                    </div>
                </div>
                <div class="form-group">
                    <label class="form-label">수량 (EA)</label>
                    <input type="number" class="form-input" id="lsbHistEditQty" min="1" value="${qty}">
                </div>
            `, `
                <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
                <button class="btn btn-primary" onclick="LaserStandbyModule.saveEditHistoryRecord('${editKind}','${encodeURIComponent(store)}','${encodeURIComponent(sourceId)}')">저장</button>
            `, 'md');
            return;
        }
        UIUtils.toast('수정할 수 없는 내역입니다.', 'warning');
    }

    function onHistEditCarChange() {
        const carModel = (document.getElementById('lsbHistEditCar') || {}).value || '';
        const products = _getLaserRelatedProducts().filter(function(p) { return !carModel || p.carModel === carModel; });
        const partNames = [...new Set(products.map(function(p) { return p.partName; }).filter(Boolean))]
            .sort(function(a, b) { return String(a).localeCompare(String(b), 'ko'); });
        const partEl = document.getElementById('lsbHistEditPart');
        if (partEl) {
            partEl.innerHTML = '<option value="">-- 품명 --</option>' +
                partNames.map(function(n) { return `<option value="${_escapeAttr(n)}">${_escapeAttr(n)}</option>`; }).join('');
        }
        const colorEl = document.getElementById('lsbHistEditColor');
        if (colorEl) colorEl.innerHTML = '<option value="">-- 컬러 --</option>';
    }

    function onHistEditPartChange() {
        const carModel = (document.getElementById('lsbHistEditCar') || {}).value || '';
        const partName = (document.getElementById('lsbHistEditPart') || {}).value || '';
        const colors = _standbyMasterColors(carModel, partName);
        const colorEl = document.getElementById('lsbHistEditColor');
        if (colorEl) {
            colorEl.innerHTML = '<option value="">-- 컬러 --</option>' +
                colors.map(function(c) { return `<option value="${_escapeAttr(c)}">${_escapeAttr(c)}</option>`; }).join('');
        }
    }

    async function saveEditHistoryRecord(editKind, storeEnc, sourceIdEnc) {
        if (!_canEditStandby()) return;
        const store = decodeURIComponent(storeEnc || '');
        const sourceId = decodeURIComponent(sourceIdEnc || '');
        const carModel = (document.getElementById('lsbHistEditCar') || {}).value || '';
        const partName = (document.getElementById('lsbHistEditPart') || {}).value || '';
        const color = (document.getElementById('lsbHistEditColor') || {}).value || '';
        const qty = parseInt((document.getElementById('lsbHistEditQty') || {}).value || '0', 10);
        if (!carModel || !partName || !qty || qty <= 0) {
            UIUtils.toast('차종, 품명, 수량(1 이상)은 필수입니다.', 'warning');
            return;
        }
        const colorCheck = _assertStandbyMasterColor(carModel, partName, color);
        if (!colorCheck.ok) {
            UIUtils.toast(colorCheck.message, 'warning');
            return;
        }
        const updates = { carModel: carModel, partName: partName, color: colorCheck.color };
        if (editKind === 'standby_paint') updates.productionQty = qty;
        else updates.quantity = qty;
        try {
            await Storage.update(store, sourceId, updates);
            UIUtils.closeModal();
            UIUtils.toast('내역이 수정되었습니다.', 'success');
            renderAll();
        } catch (e) {
            UIUtils.toast('수정 실패: ' + (e && e.message ? e.message : '오류'), 'error');
        }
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
        // 반영은 현재 보유 LOT을 모두 과다출고로 처리해 재고를 0으로 만든다.
        const resultStock = isAbsorb ? 0 : stock;
        const explain = isAbsorb
            ? `현재 보유 LOT ${UIUtils.formatNumber(lotSum)} EA를 과다출고로 처리합니다.<br>
               · 표시 재고: ${UIUtils.formatNumber(stock)} → <strong style="color:var(--accent-red);">0</strong> EA (감소)<br>
               · 미차감: ${UIUtils.formatNumber(unmatched)} → <strong>0</strong> EA<br>
               · 실물이 시스템보다 적을 때(그만큼 실제로 더 나간 게 맞을 때) 선택하세요.`
            : `미차감 ${UIUtils.formatNumber(unmatched)} EA만 <strong>0</strong>으로 만듭니다.<br>
               · 표시 재고: <strong>${UIUtils.formatNumber(stock)}</strong> EA 그대로 유지 (LOT 잔량 ${UIUtils.formatNumber(lotSum)} 손대지 않음)<br>
               · 지난 LOT에서 생긴 오차라 지금 보유 LOT과 무관할 때 선택하세요.`;

        UIUtils.showModal(title, `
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
                <textarea id="lsbUnmatchedActionReason" class="form-textarea" rows="3"
                    placeholder="${isAbsorb ? '예: 과거 중복 출고 확인 — LOT에서 미차감분 반영' : '예: 과거 출고 오류로 판단 — 미차감만 리셋'}"></textarea>
            </div>
        `, `
            <button class="btn btn-secondary"
                onclick="UIUtils.closeModal();setTimeout(function(){LaserStandbyModule._showItemDetail(encodeURIComponent(decodeURIComponent('${carModelEnc}')+'||'+decodeURIComponent('${partNameEnc}')+'||'+decodeURIComponent('${colorEnc}')));},80);">
                취소
            </button>
            <button class="btn btn-primary" style="background:${accent};border-color:${accent};"
                onclick="LaserStandbyModule.confirmUnmatchedAction('${carModelEnc}','${partNameEnc}','${colorEnc}','${action}')">
                ${isAbsorb ? '반영 실행' : '리셋 실행'}
            </button>
        `, 'md');

        setTimeout(function() {
            const el = document.getElementById('lsbUnmatchedActionReason');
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
        const reasonEl = document.getElementById('lsbUnmatchedActionReason');
        const reason = reasonEl ? reasonEl.value.trim() : '';
        if (!reason) {
            UIUtils.toast('처리 사유를 입력해주세요.', 'warning');
            if (reasonEl) reasonEl.focus();
            return;
        }

        const carModel = decodeURIComponent(carModelEnc || '');
        const partName = decodeURIComponent(partNameEnc || '');
        const color = decodeURIComponent(colorEnc || '');
        const key = _itemKey(carModel, partName, color);

        await _ensureManualOverridesLoaded();
        await _ensureUnmatchedActionsLoaded();

        const snapshot = _getDetailSnapshot(key);
        const lots = _buildLotBalanceRows(key, snapshot.item);
        const unmatched = Math.round((Number(lots.unmatched) || 0) * 1000) / 1000;
        if (unmatched <= 0) {
            UIUtils.toast('처리할 미차감이 없습니다.', 'info');
            return;
        }

        const stockBefore = Number(snapshot.stock) || 0;
        const physicalLotSum = _lotPhysicalSum(lots);
        const stockAfterTarget = isAbsorb ? 0 : stockBefore;
        const label = isAbsorb ? '미차감 반영' : '미차감 리셋';
        const nowStr = (UIUtils.now ? UIUtils.now() : new Date().toISOString().slice(0, 16).replace('T', ' '));
        const author = _currentAuthorName();
        let authorId = '';
        try {
            const u = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? AuthModule.getCurrentUser() : null;
            authorId = (u && (u.id || u.username)) || '';
        } catch (e) { /* ignore */ }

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
            note: `[${label}] ${reason} · 미차감 ${UIUtils.formatNumber(unmatched)} EA → 0 · 재고 ${UIUtils.formatNumber(stockBefore)} → ${UIUtils.formatNumber(stockAfterTarget)} EA`,
            date: nowStr,
            createdAt: new Date().toISOString(),
            author: author,
            authorId: authorId
        };

        try {
            _unmatchedActions.push(record);
            await _saveUnmatchedActions();

            if (typeof Storage !== 'undefined' && DB.STORES && DB.STORES.INSPECTION_DELETE_LOGS) {
                await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                    id: Storage.generateId(),
                    type: isAbsorb ? 'laser_standby_unmatched_absorb' : 'laser_standby_unmatched_clear',
                    typeLabel: '레이져 대기품 ' + label,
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
                        action: action
                    },
                    summary: `${carModel} / ${partName} ${color || ''} / ${label} ${UIUtils.formatNumber(unmatched)} EA`
                });
            }

            UIUtils.closeModal();
            UIUtils.toast(
                isAbsorb
                    ? `${label} 완료 — 미차감 0 · 재고 ${_fmtStockQty(stockBefore)} → ${_fmtStockQty(stockAfterTarget)} EA로 감소`
                    : `${label} 완료 — 미차감 0 · 재고 ${_fmtStockQty(stockBefore)} EA 유지`,
                'success'
            );
            renderAll();
            _showItemDetail(encodeURIComponent(key));
        } catch (e) {
            console.error(label + ' 실패:', e);
            UIUtils.toast(label + ' 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    function _findUnmatchedAction(id) {
        const target = String(id || '');
        return (_unmatchedActions || []).find(function(r) { return r && String(r.id || '') === target; }) || null;
    }

    function _unmatchedActionKey(act) {
        if (!act) return '';
        return act.key || _itemKey(act.carModel, act.partName, act.color || '');
    }

    /** 미차감 반영/리셋 이력 수정 — 유형·수량·사유만 고친다(처리 시각은 재고 순서를 바꾸므로 고정). */
    async function openUnmatchedActionEdit(idEnc) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 미차감 처리 내역을 수정할 수 있습니다.', 'warning');
            return;
        }
        await _ensureUnmatchedActionsLoaded(true);
        const id = decodeURIComponent(idEnc || '');
        const act = _findUnmatchedAction(id);
        if (!act) {
            UIUtils.toast('미차감 처리 내역을 찾을 수 없습니다.', 'warning');
            return;
        }
        const isAbsorb = act.unmatchedAction === 'absorb';
        const idJs = encodeURIComponent(id);

        UIUtils.showModal('미차감 처리 내역 수정', `
            <div style="margin-bottom:12px;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;font-size:0.84rem;">
                <strong>${_escapeAttr(act.carModel || '')}</strong> · <strong>${_escapeAttr(act.partName || '')}</strong>${act.color ? ' · ' + _escapeAttr(act.color) : ''}
                <span style="margin-left:8px;color:var(--text-muted);font-size:0.78rem;">처리 일시 ${_escapeAttr(act.date || '')} · ${_escapeAttr(act.author || '-')}</span>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">처리 유형</label>
                    <select class="form-select" id="lsbUmEditAction">
                        <option value="absorb"${isAbsorb ? ' selected' : ''}>반영 — LOT에서 차감 (재고 감소)</option>
                        <option value="clear"${!isAbsorb ? ' selected' : ''}>리셋 — 미차감만 0 (재고 유지)</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">처리 수량 (EA)</label>
                    <input type="number" class="form-input" id="lsbUmEditQty" min="0" step="1" value="${Number(act.quantity) || 0}">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">처리 사유 <span style="color:var(--accent-red)">*</span></label>
                <textarea class="form-input" id="lsbUmEditReason" rows="3">${_escapeAttr(act.reason || '')}</textarea>
            </div>
            <div style="font-size:0.78rem;color:var(--text-secondary);line-height:1.55;background:rgba(180,83,9,.07);
                        border:1px solid rgba(180,83,9,.3);border-radius:6px;padding:9px 12px;">
                저장하면 이 시점 이후의 LOT 잔량·미차감이 다시 계산됩니다.
                처리 일시는 재고 계산 순서를 바꾸므로 수정할 수 없습니다 — 시각이 잘못됐으면 삭제 후 다시 처리하세요.
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-danger" onclick="LaserStandbyModule.deleteUnmatchedAction('${idJs}')">삭제</button>
            <button class="btn btn-primary" onclick="LaserStandbyModule.saveUnmatchedActionEdit('${idJs}')">저장</button>
        `, 'md');
    }

    async function saveUnmatchedActionEdit(idEnc) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 미차감 처리 내역을 수정할 수 있습니다.', 'warning');
            return;
        }
        const id = decodeURIComponent(idEnc || '');
        const actionEl = document.getElementById('lsbUmEditAction');
        const qtyEl = document.getElementById('lsbUmEditQty');
        const reasonEl = document.getElementById('lsbUmEditReason');
        const action = actionEl ? actionEl.value : '';
        if (action !== 'absorb' && action !== 'clear') {
            UIUtils.toast('처리 유형을 선택해주세요.', 'warning');
            return;
        }
        const quantity = _normalizeQty(qtyEl ? qtyEl.value : 0);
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

        await _ensureUnmatchedActionsLoaded(true);
        const idx = (_unmatchedActions || []).findIndex(function(r) { return r && String(r.id || '') === String(id); });
        if (idx < 0) {
            UIUtils.toast('미차감 처리 내역을 찾을 수 없습니다.', 'warning');
            return;
        }
        const prev = _unmatchedActions[idx];
        const label = action === 'absorb' ? '미차감 반영' : '미차감 리셋';

        try {
            _unmatchedActions[idx] = Object.assign({}, prev, {
                unmatchedAction: action,
                quantity: quantity,
                reason: reason,
                note: `[${label}] ${reason} · 미차감 ${UIUtils.formatNumber(quantity)} EA 처리`,
                updatedAt: new Date().toISOString(),
                updatedBy: _currentAuthorName()
            });
            await _saveUnmatchedActions();
            UIUtils.closeModal();
            UIUtils.toast(`${label} 내역을 수정했습니다.`, 'success');
            renderAll();
            const key = _unmatchedActionKey(prev);
            if (key) _showItemDetail(encodeURIComponent(key));
        } catch (e) {
            _unmatchedActions[idx] = prev;
            console.error('[LaserStandbyModule] 미차감 처리 수정 실패:', e);
            UIUtils.toast('수정 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    async function deleteUnmatchedAction(idEnc) {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 미차감 처리 내역을 삭제할 수 있습니다.', 'warning');
            return;
        }
        await _ensureUnmatchedActionsLoaded(true);
        const id = decodeURIComponent(idEnc || '');
        const act = _findUnmatchedAction(id);
        if (!act) {
            UIUtils.toast('미차감 처리 내역을 찾을 수 없습니다.', 'warning');
            return;
        }
        const isAbsorb = act.unmatchedAction === 'absorb';
        const label = isAbsorb ? '미차감 반영' : '미차감 리셋';
        const qty = Number(act.quantity) || 0;
        const key = _unmatchedActionKey(act);

        UIUtils.confirm(
            `${label} 내역을 삭제하시겠습니까?\n\n` +
            `처리 수량 ${UIUtils.formatNumber(qty)} EA · ${act.date || ''}\n` +
            (isAbsorb
                ? 'LOT에서 차감했던 수량이 되돌아오고, 미차감이 다시 나타납니다.'
                : '지웠던 미차감이 다시 나타납니다.'),
            async () => {
                const backup = (_unmatchedActions || []).slice();
                try {
                    _unmatchedActions = (_unmatchedActions || []).filter(function(r) {
                        return !r || String(r.id || '') !== String(id);
                    });
                    await _saveUnmatchedActions();

                    if (typeof Storage !== 'undefined' && DB.STORES && DB.STORES.INSPECTION_DELETE_LOGS) {
                        await Storage.add(DB.STORES.INSPECTION_DELETE_LOGS, {
                            id: Storage.generateId(),
                            type: isAbsorb ? 'laser_standby_unmatched_absorb_delete' : 'laser_standby_unmatched_clear_delete',
                            typeLabel: '레이져 대기품 ' + label + ' 삭제',
                            deletedAt: new Date().toISOString(),
                            deletedBy: _currentAuthorName(),
                            reason: act.reason || '',
                            originalData: act,
                            summary: `${act.carModel || ''} / ${act.partName || ''} ${act.color || ''} / ${label} ${UIUtils.formatNumber(qty)} EA 삭제`
                        });
                    }

                    UIUtils.closeModal();
                    UIUtils.toast(`${label} 내역을 삭제했습니다 — 미차감이 복원됩니다.`, 'success');
                    renderAll();
                    if (key) _showItemDetail(encodeURIComponent(key));
                } catch (e) {
                    _unmatchedActions = backup;
                    console.error('[LaserStandbyModule] 미차감 처리 삭제 실패:', e);
                    UIUtils.toast('삭제 실패: ' + (e && e.message ? e.message : e), 'error');
                }
            }
        );
    }

    if (typeof AuthModule !== 'undefined' && typeof AuthModule.registerNotifyCollector === 'function') {
        AuthModule.registerNotifyCollector('laser_inbound', function () {
            return {
                list: _collectPendingInbound(),
                opts: {
                    logLabel: '레이져 입고 대기',
                    title: '레이져 입고 확인 대기',
                    intro: '레이져 대기품에 입고 확인이 필요한 건이 있습니다. 레이져 대기품 현황에서 「입고처리 · 수량보정」으로 확인해 주세요.',
                    idOf: function (r) { return String((r && (r.sourceId || r.id || r.key)) || ''); },
                    formatLine: function (r) {
                        const lotsTxt = (Array.isArray(r.lots) && r.lots.length)
                            ? r.lots.map(function (l) {
                                return (l.lotNo || l.injectionLot || '-') + ' ' + UIUtils.formatNumber(l.qty) + ' EA';
                            }).join(', ')
                            : String(r.lotNo || r.injLot || '').trim();
                        const qty = r.qty != null ? r.qty : r.paintQty;
                        return '- ' + (r.carModel || '-') + ' / ' + (r.partName || '-') +
                            (r.color && r.color !== '-' ? ' / ' + r.color : '') +
                            ' · ' + UIUtils.formatNumber(qty) + ' EA' +
                            (r.line ? ' (' + r.line + ')' : '') +
                            (lotsTxt ? ' · LOT ' + lotsTxt : '');
                    }
                }
            };
        });
    }

    return {
        init   : render,
        render,
        renderContentOnly,
        renderAsOnlyInto,
        refresh,
        openLayout,
        openAdjustModal,
        saveAdjustModal,
        addAdjustLotRow,
        removeAdjustLotRow,
        onAdjustTotalQtyInput,
        onAdjustLotQtyInput,
        onAdjustCarChange,
        onAdjustPartChange,
        openStandbyInModal,
        openAsInitialStockModal,
        onStandbyInCarChange,
        onStandbyInPartChange,
        saveStandbyInModal,
        openInboundConfirmModal,
        onConfirmQtyInput,
        saveInboundConfirm,
        toggleStandbyNotifyUsers,
        toggleStandbyNotifyEditor,
        saveStandbyNotifyRecipients,
        openStandbyOutModal,
        onStandbyOutCarChange,
        onStandbyOutPartChange,
        saveStandbyOutModal,
        transferPaintLotToRework,
        deleteFlowRecord,
        openHistRouteLink,
        openEditHistoryRecord,
        onHistEditCarChange,
        onHistEditPartChange,
        saveEditHistoryRecord,
        openUnmatchedActionModal,
        confirmUnmatchedAction,
        openUnmatchedActionEdit,
        saveUnmatchedActionEdit,
        deleteUnmatchedAction,
        _validateLotFormat,
        _checkLotFormat,
        _openStandbyInForPart,
        _openStandbyOutForPart,
        _showItemDetail,
        filterHistoryByPaintLot,
        applyListFilter,
        clearListFilter,
        applyFlowDateFilter,
        ensureManualOverridesLoadedForWork,
        reloadSourcesForWork,
        ensureInboundConfirmLoaded: _ensureInboundConfirmLoaded,
        isLaserInboundConfirmed,
        isPaintingWorkLaserStandbyInbound: _isPaintingWorkLaserStandbyInbound,
        notifyInboundPending,
        getInboundConfirmRecord,
        getInboundConfirmDiffInfo,
        resolveInboundConfirmDiff,
        getStockSnapshotSync,
        openManualAdjustList,
        ackManualAdjustForItem,
        ackManualAdjustEntry,
         ackUnassignedLotWarning: _ackUnassignedLotWarning,
        openStocktakeBoard,
        openStocktakeHistory,
        openBulkStocktake,
        filterBulkStocktake,
        toggleAllBulkStocktake,
        saveBulkStocktake,
        getWorkLotSnapshotSync,
        normalizeStandbyRecord: function(row, products, injectionMaterials) {
            return _canonicalStandbyRecord(
                row || {},
                products || (Storage.getAll(DB.STORES.PRODUCTS) || []),
                injectionMaterials || (Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [])
            );
        }
    };
})();
