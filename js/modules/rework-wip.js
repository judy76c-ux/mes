/**
 * 잔여 재공품 현황
 * - 도장 외관검사에서 입력한 리워크수가 입고로 적립됨
 * - 차종/부품별 재고 + 입출고 이력 관리
 * - LOT은 사출LOT · 수입검사일 · 도장LOT 로 구분해 저장·표시한다
 *   (구 데이터의 단일 lotNo 는 사출LOT 폴백으로만 쓴다)
 */
var ReworkWipModule = (function () {
    const WIP_STORE = DB.STORES.REWORK_WIP;

    // 재공 발생 종류 — 원인별로 재발 방지 조치가 다르므로(도장 누락→도장 공정 점검,
    // 사출재작업→사출 성형 조건, 세척누락→전처리 공정) 원인을 구분해 남긴다.
    const REWORK_TYPES = ['도장 누락', '사출재작업', '세척누락', '소량 잔량'];

    // 보관위치 — 자재창고 / 도장현장만 선택
    const LOCATIONS = ['자재창고', '도장현장'];

    function _today() {
        return new Date().toISOString().slice(0, 10);
    }

    function _fmt(n) {
        return (n || 0).toLocaleString();
    }

    function _esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    // 수동 입고는 생산관리자(또는 관리자) 승인 후에 재고에 반영된다.
    // approvalStatus가 없는 기존·자동 적립 기록은 승인된 것으로 취급한다.
    function _isApproved(r) {
        return !r || !r.approvalStatus || r.approvalStatus === 'approved';
    }

    /** 재고·이력 계산용 — 승인 대기 중인 입고는 제외한다 */
    function _getAll() {
        try { return (Storage.getAll(WIP_STORE) || []).filter(_isApproved); } catch (e) { return []; }
    }

    function _getPendingApprovals() {
        try {
            return (Storage.getAll(WIP_STORE) || []).filter(function (r) { return r && r.approvalStatus === 'pending'; })
                .sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
        } catch (e) { return []; }
    }

    function _currentUser() {
        try { return (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser && AuthModule.getCurrentUser()) || null; }
        catch (e) { return null; }
    }

    function _currentUserName() {
        const u = _currentUser();
        return u ? (u.displayName || u.name || u.username || '') : '';
    }

    /** 입고·출고 기록에 처리자(로그인 사용자)를 남긴다 — 이력에서 누가 입고/출고했는지 볼 수 있게. */
    function _stampActor(rec) {
        if (rec && !rec.createdBy) rec.createdBy = _currentUserName();
        return rec;
    }

    /** 이력 표시용 처리자 이름 — 실제 입고 담당(receivedBy) → 등록자 → 승인 요청자 순. */
    function _actorOf(r) {
        return String((r && (r.receivedBy || r.createdBy || r.requestedBy)) || '').trim();
    }

    const _SOURCE_LABELS = {
        painting_inspection: '외관검사', dispatch_to_line: '현장출고', site_return: '현장반납',
        painting_work_use: '도장실적 사용', manual: '수기등록', admin_adjust: '관리자 보정',
        laser_standby_transfer: '레이져 대기 이관'
    };

    /** 승인 권한 — 생산관리자 또는 관리자 */
    function _canApprove() {
        const u = _currentUser();
        if (!u) return false;
        const keys = [].concat(Array.isArray(u.roles) ? u.roles : [], u.role).map(String);
        return keys.indexOf('admin') >= 0 || keys.indexOf('prod_manager') >= 0;
    }

    /** 도장작업일(YYYY-MM-DD) → 도장LOT(YYMMDD) — 레이저·도장 공정과 동일 규칙 */
    function _paintLotFromDate(dateStr) {
        var d = String(dateStr || '').replace(/-/g, '').trim();
        return d.length >= 8 ? d.slice(2, 8) : '';
    }

    /**
     * 레코드에서 사출LOT·수입검사일·도장LOT를 꺼낸다.
     * 1순위: trace(승계 계보) · 2순위: 구 lotNo(사출LOT로만 해석)
     */
    function _lotFieldsOf(r) {
        var t = (typeof Trace !== 'undefined') ? Trace.of(r) : ((r && r.trace) || {});
        var inj = (t && t.inj) || {};
        var paint = (t && t.paint) || {};
        var injLot = String(inj.lot || '').trim();
        var inspDate = inj.inspDate ? String(inj.inspDate).slice(0, 10) : '';
        var paintLot = String(paint.lot || '').trim();
        var legacy = String((r && r.lotNo) || '').trim();
        // 구 데이터: 단일 lotNo만 있고 계보가 비어 있으면 사출LOT로 본다
        // (RST* 자동생성분은 사출 LOT이 아니므로 폴백하지 않음)
        if (!injLot && !inspDate && !paintLot && legacy && !/^RST/i.test(legacy)) {
            injLot = legacy;
        }
        return { injLot: injLot, inspDate: inspDate, paintLot: paintLot };
    }

    function _lotCell(v) {
        if (!v) return '<span style="color:var(--text-muted);">-</span>';
        return '<span style="font-family:monospace;white-space:nowrap;">' + _esc(v) + '</span>';
    }

    /** 표 헤더 — 사출LOT / 수입검사일 / 도장LOT */
    function _lotThHtml(pad) {
        pad = pad || '8px 12px';
        return '' +
            '<th style="padding:' + pad + ';font-weight:600;color:var(--text-secondary);white-space:nowrap;">사출LOT</th>' +
            '<th style="padding:' + pad + ';font-weight:600;color:var(--text-secondary);white-space:nowrap;">수입검사일</th>' +
            '<th style="padding:' + pad + ';font-weight:600;color:var(--text-secondary);white-space:nowrap;">도장LOT</th>';
    }

    /** 수입검사일 표시 형식 — 사출 LOT과 같은 YYMMDD (저장값은 YYYY-MM-DD 그대로). */
    function _ymd6(v) {
        var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '').trim());
        return m ? (m[1].slice(2) + m[2] + m[3]) : String(v || '').trim();
    }

    function _lotTdHtml(r, pad) {
        pad = pad || '8px 12px';
        var f = _lotFieldsOf(r);
        return '' +
            '<td style="padding:' + pad + ';white-space:nowrap;">' + _lotCell(f.injLot) + '</td>' +
            '<td style="padding:' + pad + ';white-space:nowrap;">' + _lotCell(_ymd6(f.inspDate)) + '</td>' +
            '<td style="padding:' + pad + ';white-space:nowrap;">' + _lotCell(f.paintLot) + '</td>';
    }

    /**
     * 폼/저장용 — 세 LOT 필드를 trace에 반영하고, 하위 호환용 lotNo(사출LOT)도 맞춘다.
     * 수정 시에도 사용자가 입력한 값으로 덮어쓴다(merge는 빈칸만 채우므로 직접 대입).
     */
    function _applyLotFieldsToRec(rec, fields, existingTrace) {
        var injLot = String((fields && fields.injLot) || '').trim();
        var inspDate = String((fields && fields.inspDate) || '').trim().slice(0, 10);
        var paintLot = String((fields && fields.paintLot) || '').trim();
        rec.lotNo = injLot;
        var base = {};
        try {
            if (typeof Trace !== 'undefined') base = Trace.clone(existingTrace || {});
            else if (existingTrace && typeof existingTrace === 'object') {
                base = JSON.parse(JSON.stringify(existingTrace));
            }
        } catch (e) { base = {}; }
        if (!base.inj || typeof base.inj !== 'object') base.inj = {};
        if (!base.paint || typeof base.paint !== 'object') base.paint = {};
        base.inj.lot = injLot;
        base.inj.inspDate = inspDate;
        if (inspDate && !base.inj.capturedAt) base.inj.capturedAt = new Date().toISOString();
        base.paint.lot = paintLot;
        if (paintLot && !base.paint.capturedAt) base.paint.capturedAt = new Date().toISOString();
        base.updatedAt = new Date().toISOString();
        rec.trace = base;
        return rec;
    }

    /** 사출LOT 형식 — 유효한 YYMMDD(6자리 날짜) 또는 자동 생성 코드 RST+숫자. 빈 값은 허용(아래 호출부에서 필수 여부 판단). */
    function _lotFormatError(lot) {
        var v = String(lot || '').trim();
        if (!v) return '';
        if (/^RST\d+$/i.test(v)) return '';
        if (!/^\d{6}$/.test(v)) return '사출LOT은 YYMMDD 6자리 숫자로 입력하세요. (예: 260626)';
        var yy = parseInt(v.slice(0, 2), 10), mm = parseInt(v.slice(2, 4), 10), dd = parseInt(v.slice(4, 6), 10);
        var fy = 2000 + yy;
        var d = new Date(fy, mm - 1, dd);
        if (d.getFullYear() !== fy || d.getMonth() !== mm - 1 || d.getDate() !== dd) {
            return '사출LOT ' + v + '은(는) 존재하지 않는 날짜입니다. (YYMMDD)';
        }
        return '';
    }

    /** 수입검사일 형식 — YYYY-MM-DD 실제 날짜, 2020년 이후, 오늘 이후(미래)는 불가. 빈 값은 허용. */
    function _inspDateFormatError(dateStr) {
        var v = String(dateStr || '').trim();
        if (!v) return '';
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
        if (!m) return '수입검사일 형식이 올바르지 않습니다. (YYYY-MM-DD)';
        var y = +m[1], mo = +m[2], da = +m[3];
        var d = new Date(y, mo - 1, da);
        if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) return '수입검사일 ' + v + '은(는) 존재하지 않는 날짜입니다.';
        if (y < 2020) return '수입검사일 연도(' + y + ')를 확인하세요.';
        if (v > _today()) return '수입검사일은 오늘(' + _today() + ') 이후일 수 없습니다.';
        return '';
    }

    function _lotFieldsError(fields) {
        return _lotFormatError(fields && fields.injLot) || _inspDateFormatError(fields && fields.inspDate);
    }

    /** 입력 중 즉시 형식 안내 — 저장 시에도 같은 검증을 다시 한다. */
    function onLotFieldInput() {
        var f = _readLotFieldsFromForm('rw');
        var msg = _lotFieldsError(f);
        var el = document.getElementById('rwLotMsg');
        if (!el) return;
        el.textContent = msg;
        el.style.display = msg ? '' : 'none';
    }

    function _readLotFieldsFromForm(prefix) {
        prefix = prefix || 'rw';
        return {
            injLot: ((document.getElementById(prefix + 'InjLot') || {}).value || '').trim(),
            inspDate: ((document.getElementById(prefix + 'InspDate') || {}).value || '').trim(),
            paintLot: ((document.getElementById(prefix + 'PaintLot') || {}).value || '').trim()
        };
    }

    /** 사출자재 마스터 — 리워크 품명은 제작품명(T1XX KNOB LOWER)이 아니라 사출명(KNOB LOWER)을 쓴다. */
    function _injMats() {
        try {
            return (DB.STORES && DB.STORES.INJECTION_MATERIALS)
                ? (Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [])
                : [];
        } catch (e) { return []; }
    }
    function _namesLooselyRelated(a, b) {
        var na = String(a || '').toLowerCase().replace(/[\s\[\]\(\)\{\}\-_\/·.]/g, '');
        var nb = String(b || '').toLowerCase().replace(/[\s\[\]\(\)\{\}\-_\/·.]/g, '');
        if (!na || !nb) return false;
        var sa = na.match(/(\d+)spot/);
        var sb = nb.match(/(\d+)spot/);
        if (sa && sb && sa[1] !== sb[1]) return false;
        if (na === nb) return true;
        if (na.length >= 3 && nb.length >= 3 && (na.indexOf(nb) >= 0 || nb.indexOf(na) >= 0)) return true;
        return false;
    }
    /** 제작품명 → 사출명. 이미 사출명이면 그대로. 매칭 실패 시 원문. */
    function _toInjPartName(carModel, partName) {
        var p = String(partName || '').trim();
        if (!p) return '';
        var car = String(carModel || '').trim();
        var mats = _injMats();
        var asInj = mats.find(function (m) {
            return String(m.injPartName || '').trim() === p && (!car || !m.carModel || m.carModel === car);
        });
        if (asInj) return String(asInj.injPartName).trim();
        var fromMfg = mats.find(function (m) {
            if (!m || !String(m.injPartName || '').trim()) return false;
            if (car && m.carModel && m.carModel !== car) return false;
            return String(m.mfgProductName || '').trim() === p || String(m.mfgProductName2 || '').trim() === p;
        });
        if (fromMfg) return String(fromMfg.injPartName).trim();
        var loose = mats.filter(function (m) {
            if (!m || !String(m.injPartName || '').trim()) return false;
            if (car && m.carModel && m.carModel !== car) return false;
            return _namesLooselyRelated(p, m.injPartName)
                || _namesLooselyRelated(p, m.mfgProductName)
                || _namesLooselyRelated(p, m.mfgProductName2);
        });
        if (loose.length === 1) return String(loose[0].injPartName).trim();
        return p;
    }
    function _partsMatch(a, b, carModel) {
        var x = String(a || '').trim();
        var y = String(b || '').trim();
        if (!y) return true;
        if (!x) return false;
        if (x === y) return true;
        var ix = _toInjPartName(carModel, x);
        var iy = _toInjPartName(carModel, y);
        if (ix && iy && ix === iy) return true;
        return _namesLooselyRelated(x, y);
    }
    function _displayPartName(carModel, partName) {
        return _toInjPartName(carModel, partName) || String(partName || '').trim();
    }

    function _splitInjColors(raw) {
        return String(raw || '').split(/[,，、\/·|]/).map(function (s) { return s.trim(); }).filter(Boolean);
    }

    /** 제품 라인코드(6PS·AZ3·1PH 등) — 사출 컬러가 아님 */
    function _isProductLineCode(color) {
        var c = String(color || '').trim().toLowerCase().replace(/\s+/g, '');
        if (!c) return false;
        if (/^\d{1,2}[a-z]{2,4}$/i.test(c)) return true;
        return ['6ps', 'az3', '1ph', '2ph', '3ph'].indexOf(c) >= 0;
    }

    function _isInjColorToken(c) {
        var s = String(c || '').trim();
        return !!s && !_isProductLineCode(s);
    }

    function _masterInjColors(carModel, partName) {
        var car = String(carModel || '').trim();
        var part = String(partName || '').trim();
        var injPart = _toInjPartName(car, part) || part;
        var list = [];
        _injMats().forEach(function (m) {
            if (!m) return;
            if (car && m.carModel && m.carModel !== car) return;
            if (!_partsMatch(m.injPartName, injPart, car)
                && !_partsMatch(m.injPartName, part, car)
                && !_partsMatch(m.mfgProductName, part, car)
                && !_partsMatch(m.mfgProductName2, part, car)) return;
            _splitInjColors(m.injColor).forEach(function (c) {
                if (_isInjColorToken(c) && list.indexOf(c) < 0) list.push(c);
            });
        });
        return list;
    }

    /** 잔여 재공품 색상 → 사출자재 마스터의 사출 컬러.
     *  도장 컬러(BK+CLEAR)나 라인코드(6PS·AZ3)가 저장돼 있어도 소재 컬러(WHITE 등)로 보여 준다. */
    function _toInjColor(carModel, partName, storedColor) {
        var want = String(storedColor || '').trim();
        var injPart = _toInjPartName(carModel, partName) || String(partName || '').trim();
        var injColors = _masterInjColors(carModel, partName);
        if (want && injColors.length) {
            for (var i = 0; i < injColors.length; i++) {
                if (_colorsEqual(injColors[i], want)) return injColors[i];
            }
        }
        if (want && !_isProductLineCode(want)) {
            var products = _productRows().filter(function (p) {
                if (!p) return false;
                if (carModel && p.carModel && p.carModel !== carModel) return false;
                if (!_colorsEqual(p.color, want) && String(p.color || '').trim() !== want) return false;
                return _partsMatch(p.partName, partName, carModel)
                    || _partsMatch(p.partName, injPart, carModel);
            });
            for (var pi = 0; pi < products.length; pi++) {
                var pName = products[pi].partName;
                var viaMfg = _injMats().filter(function (m) {
                    if (!m) return false;
                    if (carModel && m.carModel && m.carModel !== carModel) return false;
                    return m.mfgProductName === pName || m.mfgProductName2 === pName
                        || _namesLooselyRelated(m.mfgProductName, pName)
                        || _namesLooselyRelated(m.mfgProductName2, pName);
                });
                var fromProd = [];
                viaMfg.forEach(function (m) {
                    _splitInjColors(m.injColor).forEach(function (c) {
                        if (_isInjColorToken(c) && fromProd.indexOf(c) < 0) fromProd.push(c);
                    });
                });
                if (fromProd.length === 1) return fromProd[0];
            }
        }
        if (injColors.length === 1) return injColors[0];
        if (want && _isProductLineCode(want)) return injColors.length === 1 ? injColors[0] : '';
        return want && _isInjColorToken(want) ? want : (injColors[0] || '');
    }

    function _sameStockColor(carModel, partName, a, b) {
        if (_colorsEqual(a, b)) return true;
        var ia = _toInjColor(carModel, partName, a);
        var ib = _toInjColor(carModel, partName, b);
        return !!(ia && ib && _colorsEqual(ia, ib));
    }

    function _displayInjColor(carModel, partName, storedColor) {
        return _toInjColor(carModel, partName, storedColor) || String(storedColor || '').trim();
    }

    function _calcStock(records) {
        const map = {};
        records.forEach(function (r) {
            const injPart = _displayPartName(r.carModel, r.partName);
            const injColor = _displayInjColor(r.carModel, r.partName, r.color);
            const key = (r.carModel || '') + '||' + injPart + '||' + injColor;
            if (!map[key]) {
                map[key] = { carModel: r.carModel, partName: injPart, color: injColor, qty: 0 };
            }
            if (r.type === '입고') map[key].qty += (Number(r.qty) || 0);
            else map[key].qty -= (Number(r.qty) || 0);
        });
        return Object.values(map).filter(function (s) { return s.qty > 0; })
            .sort(function (a, b) {
                return String(a.carModel).localeCompare(String(b.carModel)) ||
                    String(a.partName).localeCompare(String(b.partName)) ||
                    String(a.color).localeCompare(String(b.color));
            });
    }

    /** 재고가 마이너스인 품목과, 그 마이너스를 만든 출고 기록(최신순)을 돌려준다. */
    function _negativeItems(records) {
        const map = {};
        records.forEach(function (r) {
            const injPart = _displayPartName(r.carModel, r.partName);
            const injColor = _displayInjColor(r.carModel, r.partName, r.color);
            const key = (r.carModel || '') + '||' + injPart + '||' + injColor;
            if (!map[key]) map[key] = { carModel: r.carModel, partName: injPart, color: injColor, qty: 0, outs: [] };
            if (r.type === '입고') map[key].qty += (Number(r.qty) || 0);
            else { map[key].qty -= (Number(r.qty) || 0); map[key].outs.push(r); }
        });
        return Object.values(map).filter(function (m) { return m.qty < 0; }).map(function (m) {
            m.outs.sort(function (a, b) {
                return String(b.date || '').localeCompare(String(a.date || '')) ||
                    String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
            });
            return m;
        });
    }

    /** 마이너스 재고 정리 — 마이너스를 없애는 데 필요한 만큼, 최근 출고부터 삭제 후보로 미리 체크해 보여준다. */
    function openNegativeCleanup() {
        const items = _negativeItems(_getAll());
        if (!items.length) { UIUtils.toast('마이너스 재고가 없습니다.', 'info'); return; }
        const srcNames = { dispatch_to_line: '현장출고', painting_work_use: '도장실적 사용', manual: '수기등록' };
        const body = items.map(function (m) {
            let need = -m.qty;
            const rows = m.outs.map(function (r) {
                const q = Number(r.qty) || 0;
                const pre = need > 0;
                if (pre) need -= q;
                const f = _lotFieldsOf(r);
                return `<tr style="border-top:1px solid var(--border-color);">
                    <td style="padding:6px 8px;"><input type="checkbox" class="rw-neg-chk" value="${_esc(r.id)}" ${pre ? 'checked' : ''}></td>
                    <td style="padding:6px 8px;white-space:nowrap;">${_esc(String(r.date || '').slice(0, 10))}</td>
                    <td style="padding:6px 8px;text-align:right;font-weight:700;color:#dc2626;">-${_fmt(q)}</td>
                    <td style="padding:6px 8px;font-family:monospace;">${_esc(f.injLot || '-')}</td>
                    <td style="padding:6px 8px;font-size:.8rem;color:var(--text-muted);">${_esc(srcNames[r.source] || r.source || '-')}</td>
                    <td style="padding:6px 8px;font-size:.78rem;color:var(--text-muted);">${_esc(r.note || '')}</td>
                </tr>`;
            }).join('');
            return `<div style="margin-bottom:14px;">
                <div style="font-weight:700;margin-bottom:6px;">${_esc(m.carModel || '-')} · ${_esc(m.partName)}${m.color ? ' · ' + _esc(m.color) : ''}
                    <span style="color:#dc2626;">(재고 ${_fmt(m.qty)} EA)</span></div>
                <table style="width:100%;border-collapse:collapse;font-size:.84rem;">
                    <thead><tr style="text-align:left;color:var(--text-secondary);font-size:.76rem;">
                        <th style="padding:4px 8px;">삭제</th><th style="padding:4px 8px;">일자</th>
                        <th style="padding:4px 8px;text-align:right;">출고수량</th><th style="padding:4px 8px;">사출LOT</th>
                        <th style="padding:4px 8px;">출처</th><th style="padding:4px 8px;">비고</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table></div>`;
        }).join('');
        UIUtils.showModal('마이너스 재고 정리',
            `<div style="font-size:.82rem;color:var(--text-muted);margin-bottom:10px;">
                입고 없이 출고만 쌓여 재고가 마이너스가 된 품목입니다. 마이너스를 없애는 데 필요한 만큼 최근 출고부터 삭제 후보로 체크했습니다.
                <strong>실제로 현장에 나간 출고인지 확인하고</strong>, 잘못된 기록만 체크해서 삭제하세요. 삭제는 되돌릴 수 없습니다.
            </div>${body}`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-danger" onclick="ReworkWipModule.applyNegativeCleanup()">선택한 출고 삭제</button>`,
            '820px');
    }

    async function applyNegativeCleanup() {
        const ids = Array.prototype.map.call(document.querySelectorAll('.rw-neg-chk:checked'), function (el) { return el.value; });
        if (!ids.length) { UIUtils.toast('삭제할 출고를 선택하세요.', 'warning'); return; }
        if (!confirm(ids.length + '건의 출고 기록을 삭제합니다. 되돌릴 수 없습니다. 계속하시겠습니까?')) return;
        try {
            for (let i = 0; i < ids.length; i++) await Storage.remove(WIP_STORE, ids[i]);
            UIUtils.closeModal();
            UIUtils.toast(ids.length + '건을 삭제했습니다.', 'success');
            const el = document.getElementById('contentArea');
            if (el) render(el);
        } catch (e) {
            UIUtils.toast('삭제 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    function _colorAlias(c) {
        if (typeof UIUtils !== 'undefined' && typeof UIUtils.normalizeColorAlias === 'function') {
            return UIUtils.normalizeColorAlias(c);
        }
        return String(c || '').trim().toLowerCase();
    }

    function _colorsEqual(a, b) {
        const x = String(a || '').trim();
        const y = String(b || '').trim();
        if (!x || !y) return !x && !y;
        return _colorAlias(x) === _colorAlias(y);
    }

    /**
     * 차종·사출명·컬러 기준 리워크 재공 재고.
     * 사출창고 「현장 입고 부족」에서 IL 등 리워크 투입품의 현재고로 쓴다.
     * 재공 쪽 품명이 "IL BLACK"처럼 합쳐진 경우도 매칭한다.
     */
    function getStockQty(carModel, partName, color, excludeId) {
        const wantCar = String(carModel || '').trim();
        const wantPart = String(partName || '').trim();
        const wantColor = String(color || '').trim();
        const combined = (wantPart + (wantColor ? ' ' + wantColor : '')).trim();
        let total = 0;
        _getAll().forEach(function (r) {
            if (excludeId && r.id === excludeId) return;
            const rCar = String(r.carModel || '').trim();
            const rPart = String(r.partName || '').trim();
            const rColor = String(r.color || '').trim();
            if (wantCar && rCar && rCar !== wantCar) return;
            let partOk = _partsMatch(rPart, wantPart, wantCar);
            if (!partOk && combined && rPart.replace(/\s+/g, ' ').toUpperCase() === combined.replace(/\s+/g, ' ').toUpperCase()) {
                partOk = true;
            }
            if (!partOk) return;
            // 합쳐진 품명으로 이미 컬러를 포함한 경우 컬러 추가 비교는 생략
            const partIncludesColor = combined && rPart.replace(/\s+/g, ' ').toUpperCase() === combined.replace(/\s+/g, ' ').toUpperCase();
            if (!partIncludesColor && wantColor && rColor
                && !_sameStockColor(wantCar, wantPart, wantColor, rColor)) return;
            if (r.type === '입고') total += Number(r.qty) || 0;
            else total -= Number(r.qty) || 0;
        });
        return Math.max(0, total);
    }

    /**
     * 차종·사출명·컬러 재공 재고를 사출LOT별로 나눈 목록 (잔량 > 0).
     * 도장 「잔여 재공품 사용」에서 재공 입고 이력(사출LOT·수입검사일)을 그대로 골라 쓰기 위함.
     * LOT이 없는 출고분은 오래된 LOT부터 차감한다.
     */
    function getStockLots(carModel, partName, color) {
        const wantCar = String(carModel || '').trim();
        const wantPart = String(partName || '').trim();
        const rows = _getAll().filter(function (r) {
            const rCar = String(r.carModel || '').trim();
            if (wantCar && rCar && rCar !== wantCar) return false;
            if (!_partsMatch(String(r.partName || '').trim(), wantPart, wantCar)) return false;
            const rColor = String(r.color || '').trim();
            return !(color && rColor && !_sameStockColor(wantCar, wantPart, color, rColor));
        }).sort(function (a, b) { return String(a.date || '').localeCompare(String(b.date || '')); });

        const lots = [];
        const byKey = {};
        let unlotOut = 0;
        rows.forEach(function (r) {
            const f = _lotFieldsOf(r);
            const q = Number(r.qty) || 0;
            const key = f.injLot + '|' + f.inspDate;
            if (r.type === '입고') {
                if (!byKey[key]) {
                    byKey[key] = { injLot: f.injLot, inspDate: f.inspDate, paintLot: f.paintLot,
                        date: String(r.date || '').slice(0, 10), reworkType: r.reworkType || '', qty: 0 };
                    lots.push(byKey[key]);
                }
                byKey[key].qty += q;
            } else if (byKey[key]) {
                byKey[key].qty -= q;
            } else {
                unlotOut += q;
            }
        });
        lots.forEach(function (l) {
            if (unlotOut <= 0 || l.qty <= 0) return;
            const t = Math.min(l.qty, unlotOut);
            l.qty -= t;
            unlotOut -= t;
        });
        return lots.filter(function (l) { return l.qty > 0; });
    }

    function _summaryCard(title, value, icon, color) {
        return `
        <div style="background:#ffffff;border:1px solid var(--border-color);border-radius:12px;
                    padding:18px 20px;box-shadow:0 2px 8px rgba(0,0,0,0.07);">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;">
            <span class="material-symbols-outlined"
                style="width:38px;height:38px;border-radius:10px;display:flex;align-items:center;justify-content:center;
                       background:#ffffff;border:1px solid var(--border-color);color:${color};font-size:20px;">${icon}</span>
            <span style="font-size:.85rem;color:var(--text-muted);">${title}</span>
          </div>
          <div style="font-size:1.5rem;font-weight:800;color:var(--text-primary);">${value}</div>
        </div>`;
    }

    // REWORK_WIP은 초기 로딩 우선순위 스토어(storage.js DEFAULT_PRIORITY_STORES)에 없어
    // 부트스트랩 직후엔 캐시가 비어 있다가 백그라운드로 나중에 채워진다. F5로 이 페이지에
    // 곧장 들어오면(=렌더가 먼저 실행됨) 빈 캐시를 그대로 그려버리고, 이후 데이터가 도착해도
    // 다시 그려주는 코드가 없어 계속 빈 화면으로 남는다(같은 세션에서 메뉴로 이동해 들어오면
    // 그때는 이미 백그라운드 로딩이 끝나 있어 정상으로 보이는 것과 대비된다).
    // 대시보드가 쓰는 것과 같은 방식으로, 이 스토어가 늦게 채워지면 한 번 다시 그린다.
    let _cacheWarmUnsub = null;
    let _cacheWarmRefreshTimer = null;
    function _bindCacheWarmRefreshOnce() {
        if (typeof Storage === 'undefined' || typeof Storage.onCacheWarm !== 'function') return;
        if (_cacheWarmUnsub) return;
        _cacheWarmUnsub = Storage.onCacheWarm(function (storeName) {
            if (!document.querySelector('[data-rework-wip-page]')) return;
            if (storeName !== '*' && storeName !== WIP_STORE) return;
            if (_cacheWarmRefreshTimer) return;
            _cacheWarmRefreshTimer = setTimeout(function () {
                _cacheWarmRefreshTimer = null;
                const c = document.getElementById('contentArea');
                if (c && document.querySelector('[data-rework-wip-page]')) { try { render(c); } catch (e) {} }
            }, 250);
        });
    }

    /** 수동 입고 승인 대기 목록 — 승인 권한자는 승인/반려, 그 외는 현황만 본다 */
    function _pendingApprovalsHtml() {
        const list = _getPendingApprovals();
        if (!list.length) return '';
        const canApprove = _canApprove();
        const rows = list.map(function (r) {
            const f = _lotFieldsOf(r);
            return `<tr style="border-top:1px solid var(--border-color);">
              <td style="padding:8px 12px;white-space:nowrap;font-size:.82rem;">${_esc(r.date || '-')}</td>
              <td style="padding:8px 12px;white-space:nowrap;font-weight:700;">${_esc(r.carModel || '-')}</td>
              <td style="padding:8px 12px;white-space:nowrap;">${_esc(_displayPartName(r.carModel, r.partName))}</td>
              <td style="padding:8px 12px;white-space:nowrap;">${_esc(_displayInjColor(r.carModel, r.partName, r.color) || '-')}</td>
              <td style="padding:8px 12px;text-align:right;font-weight:800;white-space:nowrap;">${_fmt(r.qty)}</td>
              <td style="padding:8px 12px;white-space:nowrap;font-family:monospace;">${_esc(f.injLot || '-')}</td>
              <td style="padding:8px 12px;white-space:nowrap;">${_esc(r.reworkType || '-')}</td>
              <td style="padding:8px 12px;color:var(--text-secondary);">${_esc(r.note || '')}</td>
              <td style="padding:8px 12px;white-space:nowrap;font-size:.82rem;">${_esc(r.requestedBy || '-')}</td>
              <td style="padding:8px 12px;white-space:nowrap;">${canApprove
                ? `<button type="button" class="btn btn-sm btn-primary" style="padding:4px 10px;font-size:.78rem;"
                        onclick="ReworkWipModule.approveRecord('${_esc(r.id)}')">승인</button>
                   <button type="button" class="btn btn-sm" style="padding:4px 10px;font-size:.78rem;margin-left:4px;color:#dc2626;border:1px solid #dc2626;background:transparent;"
                        onclick="ReworkWipModule.rejectRecord('${_esc(r.id)}')">반려</button>`
                : '<span style="font-size:.78rem;color:var(--text-muted);">승인 대기</span>'}</td>
            </tr>`;
        }).join('');
        return `
        <div class="section-card" style="margin-bottom:16px;border-left:3px solid #d97706;">
          <div style="padding:14px 20px;border-bottom:1px solid var(--border-color);display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="font-weight:700;font-size:.97rem;">입고 승인 대기</span>
            <span style="font-size:.78rem;background:#d97706;color:#fff;padding:2px 8px;border-radius:12px;font-weight:600;">${list.length}건</span>
            <span style="font-size:.75rem;color:var(--text-muted);">생산관리자 승인 후 잔여 재공품 재고에 반영됩니다.</span>
          </div>
          <div style="overflow-x:auto;">
            <table class="data-table data-table--content" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;font-size:.88rem;">
              <thead><tr style="background:var(--bg-secondary);text-align:left;">
                <th style="padding:8px 12px;white-space:nowrap;">일자</th><th style="padding:8px 12px;white-space:nowrap;">차종</th>
                <th style="padding:8px 12px;white-space:nowrap;">사출명</th><th style="padding:8px 12px;white-space:nowrap;">컬러</th>
                <th style="padding:8px 12px;text-align:right;white-space:nowrap;">수량(EA)</th><th style="padding:8px 12px;white-space:nowrap;">사출LOT</th>
                <th style="padding:8px 12px;white-space:nowrap;">발생 종류</th><th style="padding:8px 12px;">비고</th>
                <th style="padding:8px 12px;white-space:nowrap;">요청자</th><th style="padding:8px 12px;white-space:nowrap;">처리</th>
              </tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </div>`;
    }

    async function approveRecord(id) {
        if (!_canApprove()) { UIUtils.toast('생산관리자 또는 관리자만 승인할 수 있습니다.', 'warning'); return; }
        const rec = (Storage.getAll(WIP_STORE) || []).find(function (r) { return r.id === id; });
        if (!rec || rec.approvalStatus !== 'pending') { UIUtils.toast('승인 대기 건을 찾을 수 없습니다.', 'info'); return; }
        if (!confirm(`${rec.partName} ${_fmt(rec.qty)} EA 입고를 승인하시겠습니까?\n승인하면 잔여 재공품 재고에 반영됩니다.`)) return;
        try {
            await Storage.update(WIP_STORE, id, {
                approvalStatus: 'approved',
                approvedBy: _currentUserName(),
                approvedAt: new Date().toISOString()
            });
            UIUtils.toast('승인되어 재고에 반영되었습니다.', 'success');
            const el = document.getElementById('contentArea');
            if (el) render(el);
        } catch (e) {
            UIUtils.toast('승인 실패: ' + (e.message || e), 'error');
        }
    }

    async function rejectRecord(id) {
        if (!_canApprove()) { UIUtils.toast('생산관리자 또는 관리자만 반려할 수 있습니다.', 'warning'); return; }
        const rec = (Storage.getAll(WIP_STORE) || []).find(function (r) { return r.id === id; });
        if (!rec || rec.approvalStatus !== 'pending') { UIUtils.toast('승인 대기 건을 찾을 수 없습니다.', 'info'); return; }
        if (!confirm(`${rec.partName} ${_fmt(rec.qty)} EA 입고 요청을 반려(삭제)하시겠습니까?`)) return;
        try {
            await Storage.remove(WIP_STORE, id);
            UIUtils.toast('반려되었습니다.', 'success');
            const el = document.getElementById('contentArea');
            if (el) render(el);
        } catch (e) {
            UIUtils.toast('반려 실패: ' + (e.message || e), 'error');
        }
    }

    /** 도장현장 반납 중 잔여 재공품으로 판정된 입고 확인 대기 목록 (사출창고 화면에는 표시하지 않음) */
    function _pendingSiteReturnsHtml() {
        try {
            if (typeof PaintingInputModule === 'undefined' || typeof PaintingInputModule.listPendingReturns !== 'function') return '';
            if (typeof InjectionWarehouseModule === 'undefined' || typeof InjectionWarehouseModule.isReworkSiteReturn !== 'function') return '';
            const list = (PaintingInputModule.listPendingReturns() || []).filter(function (r) {
                return InjectionWarehouseModule.isReworkSiteReturn(r);
            });
            if (!list.length) return '';
            const rows = list.map(function (r) {
                const lotsTxt = (Array.isArray(r.lots) && r.lots.length)
                    ? r.lots.map(function (l) { return (l.lotNo || '-') + '(' + _fmt(l.qty) + ')'; }).join(', ')
                    : (r.lotNo || '-');
                let color = String(r.color || '').trim();
                if (!color && typeof PaintingInputModule.resolveReturnColor === 'function') {
                    try { color = PaintingInputModule.resolveReturnColor(r.carModel, r.partName, r.lots || []) || ''; } catch (e) { /* ignore */ }
                }
                return `<tr style="border-top:1px solid var(--border-color);">
                  <td style="padding:8px 12px;white-space:nowrap;font-size:.82rem;">${_esc(String(r.date || '-').slice(0, 16))}</td>
                  <td style="padding:8px 12px;white-space:nowrap;font-weight:700;">${_esc(r.carModel || '-')}</td>
                  <td style="padding:8px 12px;white-space:nowrap;">${_esc(r.partName || '-')}</td>
                  <td style="padding:8px 12px;white-space:nowrap;">${color ? _esc(color) : '<span style="color:#dc2626;font-weight:700;">확인 필요</span>'}</td>
                  <td style="padding:8px 12px;">${_esc(lotsTxt)}</td>
                  <td style="padding:8px 12px;text-align:right;font-weight:800;white-space:nowrap;">${_fmt(r.quantity)}</td>
                  <td style="padding:8px 12px;font-size:.8rem;color:var(--text-secondary);">${_esc(r.returnReason || '-')}</td>
                  <td style="padding:8px 12px;white-space:nowrap;font-size:.82rem;">${_esc(r.returnedBy || '-')}</td>
                  <td style="padding:8px 12px;white-space:nowrap;">
                    <button type="button" class="btn btn-sm btn-primary" style="padding:4px 10px;font-size:.78rem;"
                        onclick="InjectionWarehouseModule.openConfirmSiteReturnModal('${_esc(r.id)}')">입고 처리</button>
                  </td>
                </tr>`;
            }).join('');
            return `
            <div class="section-card" style="margin-bottom:16px;border-left:3px solid #7c3aed;">
              <div style="padding:14px 20px;border-bottom:1px solid var(--border-color);display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="font-weight:700;font-size:.97rem;">도장현장 반납 입고 확인 대기</span>
                <span style="font-size:.78rem;background:#7c3aed;color:#fff;padding:2px 8px;border-radius:12px;font-weight:600;">${list.length}건</span>
                <span style="font-size:.75rem;color:var(--text-muted);">실물을 확인한 뒤 입고 처리하면 잔여 재공품 재고로 반영됩니다.</span>
              </div>
              <div style="overflow-x:auto;">
                <table class="data-table data-table--content" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;font-size:.88rem;">
                  <thead><tr style="background:var(--bg-secondary);text-align:left;">
                    <th style="padding:8px 12px;white-space:nowrap;">반납일시</th><th style="padding:8px 12px;white-space:nowrap;">차종</th>
                    <th style="padding:8px 12px;white-space:nowrap;">사출명</th><th style="padding:8px 12px;white-space:nowrap;">컬러</th>
                    <th style="padding:8px 12px;white-space:nowrap;">LOT(수량)</th><th style="padding:8px 12px;text-align:right;white-space:nowrap;">합계수량</th>
                    <th style="padding:8px 12px;white-space:nowrap;">반납 사유</th><th style="padding:8px 12px;white-space:nowrap;">반납자</th>
                    <th style="padding:8px 12px;white-space:nowrap;">작업</th>
                  </tr></thead>
                  <tbody>${rows}</tbody>
                </table>
              </div>
            </div>`;
        } catch (e) {
            console.warn('[ReworkWipModule] 반납 대기 목록 표시 실패:', e);
            return '';
        }
    }

    function render(container) {
        _bindCacheWarmRefreshOnce();
        const records = _getAll().sort(function (a, b) {
            return String(b.date || '').localeCompare(String(a.date || '')) ||
                String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
        });
        const stock = _calcStock(records);
        const totalIn = records.filter(function (r) { return r.type === '입고'; })
            .reduce(function (s, r) { return s + (Number(r.qty) || 0); }, 0);
        const totalOut = records.filter(function (r) { return r.type === '출고'; })
            .reduce(function (s, r) { return s + (Number(r.qty) || 0); }, 0);
        const totalWip = stock.reduce(function (s, r) { return s + Math.max(0, r.qty); }, 0);

        container.innerHTML = `
        <div class="fade-in-up" data-rework-wip-page="1">
            ${typeof PaintingNavUI !== 'undefined' ? PaintingNavUI.render('painting-rework-wip') : ''}
            ${_pendingApprovalsHtml()}
            ${_pendingSiteReturnsHtml()}
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px;flex-wrap:wrap;">
              <div>
                <h3 style="margin:0;font-size:1.1rem;font-weight:800;">잔여 재공품</h3>
                <div style="font-size:0.8rem;color:var(--text-muted);margin-top:4px;">도장 외관검사 리워크수 → 재공 입고 · 수동 출고로 재고 관리 · LOT은 사출·수입검사일·도장으로 구분</div>
              </div>
              <div style="display:flex;gap:8px;align-items:center;">
                ${_negativeItems(records).length
                  ? `<button class="btn btn-sm" style="background:#fee2e2;color:#b91c1c;border:1px solid #fecaca;" onclick="ReworkWipModule.openNegativeCleanup()">
                        <span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;">warning</span> 마이너스 재고 정리 (${_negativeItems(records).length})
                     </button>`
                  : ''}
                ${(typeof AuthModule !== 'undefined' && AuthModule.incomingInspNotifyAdminButtonHtml)
                    ? AuthModule.incomingInspNotifyAdminButtonHtml('rework_inbound', { label: '잔여 재공품 입고 알림 수신자' }) : ''}
                <button class="btn btn-primary btn-sm" onclick="ReworkWipModule.openAddModal()">
                  <span class="material-symbols-outlined" style="font-size:16px;">add</span> 입출고 등록
                </button>
              </div>
            </div>

          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-bottom:20px;">
            ${_summaryCard('현재 재공수량', _fmt(totalWip) + ' EA', 'autorenew', '#ea580c')}
            ${_summaryCard('총 입고', _fmt(totalIn) + ' EA', 'input', '#16a34a')}
            ${_summaryCard('총 출고', _fmt(totalOut) + ' EA', 'output', '#dc2626')}
          </div>

          <div class="section-card" style="margin-bottom:20px;">
            <div style="padding:16px 20px;border-bottom:1px solid var(--border-color);font-weight:700;font-size:.97rem;">
              사출명별 잔여 재공품 현황
            </div>
            <div style="padding:16px 20px;">
              ${stock.length === 0
                ? '<p style="color:var(--text-muted);text-align:center;padding:24px 0;">등록된 잔여 재공품이 없습니다.</p>'
                : `<table class="data-table data-table--content" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;font-size:.9rem;">
                    <thead>
                      <tr style="background:var(--bg-secondary);text-align:left;">
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">차종</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">사출명</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">사출 컬러</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">사출LOT</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">수입검사일</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);text-align:right;white-space:nowrap;">재공수량(EA)</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">상태</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">작업</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${stock.map(function (s) {
                        const lotList = getStockLots(s.carModel, s.partName, s.color);
                        const lotCellHtml = function (pick) {
                            const vals = lotList.map(pick).filter(Boolean);
                            return vals.length
                                ? vals.map(function (v) { return '<div style="font-family:monospace;">' + _esc(v) + '</div>'; }).join('')
                                : '<span style="color:var(--text-muted);">-</span>';
                        };
                        return `<tr style="border-top:1px solid var(--border-color);">
                          <td style="padding:9px 12px;white-space:nowrap;">${_esc(s.carModel || '-')}</td>
                          <td style="padding:9px 12px;font-weight:600;white-space:nowrap;">${_esc(s.partName)}</td>
                          <td style="padding:9px 12px;white-space:nowrap;">${_esc(s.color || '-')}</td>
                          <td style="padding:9px 12px;white-space:nowrap;font-weight:700;">${lotCellHtml(function (l) { return l.injLot; })}</td>
                          <td style="padding:9px 12px;white-space:nowrap;">${lotCellHtml(function (l) { return _ymd6(l.inspDate); })}</td>
                          <td style="padding:9px 12px;text-align:right;font-weight:700;color:${s.qty > 0 ? '#ea580c' : s.qty < 0 ? '#dc2626' : 'var(--text-muted)'};">${_fmt(s.qty)}</td>
                          <td style="padding:9px 12px;white-space:nowrap;">
                            <span style="padding:3px 10px;border-radius:20px;font-size:.78rem;font-weight:600;
                                background:${s.qty > 0 ? '#ffedd5' : s.qty === 0 ? '#f1f5f9' : '#fee2e2'};
                                color:${s.qty > 0 ? '#c2410c' : s.qty === 0 ? '#64748b' : '#dc2626'};">
                              ${s.qty > 0 ? '재고있음' : s.qty === 0 ? '재고없음' : '마이너스'}
                            </span>
                          </td>
                          <td style="padding:9px 12px;white-space:nowrap;">
                            <button class="btn btn-sm btn-outline" style="padding:3px 10px;font-size:.78rem;"
                                onclick="ReworkWipModule.openStockDetailModal('${_esc(s.carModel || '')}','${_esc(s.partName || '')}','${_esc(s.color || '')}')">
                                <span class="material-symbols-outlined" style="font-size:14px;vertical-align:-3px;">visibility</span> 보기
                            </button>
                            ${(s.qty > 0 && _isAdminUser())
                              ? `<button class="btn btn-sm btn-outline" style="padding:3px 10px;font-size:.78rem;margin-left:4px;"
                                    onclick="ReworkWipModule.openAdjustModal('${_esc(s.carModel || '')}','${_esc(s.partName || '')}','${_esc(s.color || '')}')">
                                    <span class="material-symbols-outlined" style="font-size:14px;vertical-align:-3px;">edit</span> 수정
                                 </button>`
                              : ''}
                            ${s.qty > 0
                              ? `<button class="btn btn-sm btn-primary" style="padding:3px 10px;font-size:.78rem;margin-left:4px;"
                                    onclick="ReworkWipModule.openDispatchModal('${_esc(s.carModel || '')}','${_esc(s.partName || '')}','${_esc(s.color || '')}',${s.qty})">
                                    <span class="material-symbols-outlined" style="font-size:14px;vertical-align:-3px;">output</span> 출고 등록
                                 </button>`
                              : ''}
                          </td>
                        </tr>`;
                      }).join('')}
                    </tbody>
                  </table>`}
            </div>
          </div>

          <div class="section-card">
            <div style="padding:16px 20px;border-bottom:1px solid var(--border-color);
                        display:flex;align-items:center;justify-content:space-between;">
              <span style="font-weight:700;font-size:.97rem;">입출고 이력</span>
              <span style="font-size:.82rem;color:var(--text-muted);">총 ${records.length}건</span>
            </div>
            <div style="overflow-x:auto;">
              ${records.length === 0
                ? '<p style="color:var(--text-muted);text-align:center;padding:32px 0;">이력이 없습니다.</p>'
                : `<table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;font-size:.88rem;">
                    <thead>
                      <tr style="background:var(--bg-secondary);text-align:left;">
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">날짜</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">구분</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">차종</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">사출명</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">사출 컬러</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);text-align:right;white-space:nowrap;">수량(EA)</th>
                        ${_lotThHtml('8px 12px')}
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">재공 발생 종류</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">처리자(입고/출고)</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">출처</th>
                        <th style="padding:8px 12px;font-weight:600;color:var(--text-secondary);">비고</th>
                        <th style="padding:8px 12px;"></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${records.map(function (r) {
                        const src = _SOURCE_LABELS[r.source] || r.source || '-';
                        return `<tr style="border-top:1px solid var(--border-color);">
                          <td style="padding:8px 12px;white-space:nowrap;">${_esc(r.date)}</td>
                          <td style="padding:8px 12px;white-space:nowrap;">
                            <span style="padding:2px 10px;border-radius:20px;font-size:.78rem;font-weight:700;
                                background:${r.type === '입고' ? '#dcfce7' : '#fee2e2'};
                                color:${r.type === '입고' ? '#16a34a' : '#dc2626'};">${_esc(r.type)}</span>
                          </td>
                          <td style="padding:8px 12px;white-space:nowrap;">${_esc(r.carModel || '-')}</td>
                          <td style="padding:8px 12px;font-weight:600;white-space:nowrap;">${_esc(_displayPartName(r.carModel, r.partName))}</td>
                          <td style="padding:8px 12px;white-space:nowrap;">${_esc(_displayInjColor(r.carModel, r.partName, r.color) || '-')}</td>
                          <td style="padding:8px 12px;text-align:right;font-weight:700;white-space:nowrap;">${_fmt(r.qty)}</td>
                          ${_lotTdHtml(r, '8px 12px')}
                          <td style="padding:8px 12px;white-space:nowrap;">${_reworkTypeBadge(r.reworkType)}</td>
                          <td style="padding:8px 12px;white-space:nowrap;">${_esc(_actorOf(r) || '-')}${r.approvedBy ? `<div style="font-size:.7rem;color:var(--text-muted);">승인 ${_esc(r.approvedBy)}</div>` : ''}</td>
                          <td style="padding:8px 12px;font-size:.8rem;color:var(--text-muted);white-space:nowrap;">${_esc(src)}</td>
                          <td style="padding:8px 12px;color:var(--text-muted);max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${_esc(r.note || '')}</td>
                          <td style="padding:8px 12px;white-space:nowrap;">
                            <button class="btn btn-sm btn-outline" style="padding:2px 8px;"
                                onclick="ReworkWipModule.openEditModal('${_esc(r.id)}')">수정</button>
                            <button class="btn btn-sm" style="padding:2px 8px;color:#dc2626;border:1px solid #dc2626;background:transparent;margin-left:4px;"
                                onclick="ReworkWipModule.deleteRecord('${_esc(r.id)}')">삭제</button>
                          </td>
                        </tr>`;
                      }).join('')}
                    </tbody>
                  </table>`}
            </div>
          </div>
        </div>`;
    }

    function _productRows() {
        try { return Storage.getAll(DB.STORES.PRODUCTS) || []; } catch (e) { return []; }
    }

    function _uniqueSorted(values) {
        return [...new Set((values || []).map(function (v) { return String(v || '').trim(); }).filter(Boolean))]
            .sort(function (a, b) { return a.localeCompare(b, 'ko'); });
    }

    /** 제품 마스터 + 기존 재공이력에서 차종 목록 */
    function _carModels() {
        const products = _productRows();
        const fromMaster = products.map(function (p) { return p.carModel; });
        const fromWip = _getAll().map(function (r) { return r.carModel; });
        if (typeof UIUtils !== 'undefined' && typeof UIUtils.sortCarModels === 'function') {
            return UIUtils.sortCarModels(fromMaster.concat(fromWip), products);
        }
        return _uniqueSorted(fromMaster.concat(fromWip));
    }

    function _partNames(carModel) {
        const car = String(carModel || '').trim();
        if (!car) return [];
        const fromMats = _injMats()
            .filter(function (m) { return !car || !m.carModel || m.carModel === car; })
            .map(function (m) { return String(m.injPartName || '').trim(); });
        const fromWip = _getAll()
            .filter(function (r) { return String(r.carModel || '').trim() === car; })
            .map(function (r) { return _displayPartName(r.carModel, r.partName); });
        return _uniqueSorted(fromMats.concat(fromWip).filter(Boolean));
    }

    function _colors(carModel, partName) {
        const car = String(carModel || '').trim();
        const part = String(partName || '').trim();
        if (!car || !part) return [];
        const fromMats = _masterInjColors(car, part);
        if (fromMats.length) return _uniqueSorted(fromMats);
        const fromWip = _getAll()
            .filter(function (r) { return String(r.carModel || '').trim() === car && _partsMatch(r.partName, part, car); })
            .map(function (r) { return _displayInjColor(r.carModel, r.partName, r.color); })
            .filter(_isInjColorToken);
        return _uniqueSorted(fromWip);
    }

    function _selectOpts(list, selected, emptyLabel) {
        const sel = String(selected || '').trim();
        const items = (list || []).slice();
        let extra = '';
        if (sel && items.indexOf(sel) < 0) {
            extra = `<option value="${_esc(sel)}" selected>${_esc(sel)} (기존)</option>`;
        }
        return `<option value="">${emptyLabel}</option>` + extra +
            items.map(function (v) {
                return `<option value="${_esc(v)}" ${v === sel ? 'selected' : ''}>${_esc(v)}</option>`;
            }).join('');
    }

    function _partSelectHtml(carModel, selected) {
        const car = String(carModel || '').trim();
        if (!car) return '<option value="">-- 차종 먼저 선택 --</option>';
        return _selectOpts(_partNames(car), selected, '-- 사출명 선택 --');
    }

    function _colorSelectHtml(carModel, partName, selected) {
        const car = String(carModel || '').trim();
        const part = String(partName || '').trim();
        if (!car || !part) return '<option value="">-- 사출명 먼저 선택 --</option>';
        const colors = _colors(car, part);
        const sel = _isInjColorToken(selected) ? String(selected || '').trim() : (_displayInjColor(car, part, selected) || '');
        return _selectOpts(colors, sel, '-- 선택 --');
    }

    function onCarModelChange() {
        const car = ((document.getElementById('rwCarModel') || {}).value || '').trim();
        const partEl = document.getElementById('rwPartName');
        const colorEl = document.getElementById('rwColor');
        const parts = _partNames(car);
        if (partEl) {
            partEl.innerHTML = _partSelectHtml(car, parts.length === 1 ? parts[0] : '');
        }
        const part = partEl ? String(partEl.value || '').trim() : '';
        if (colorEl) {
            if (car && part) {
                const colors = _colors(car, part);
                colorEl.innerHTML = _colorSelectHtml(car, part, colors.length === 1 ? colors[0] : '');
            } else {
                colorEl.innerHTML = '<option value="">-- 사출명 먼저 선택 --</option>';
            }
        }
    }

    function onPartNameChange() {
        const car = ((document.getElementById('rwCarModel') || {}).value || '').trim();
        const part = ((document.getElementById('rwPartName') || {}).value || '').trim();
        const colorEl = document.getElementById('rwColor');
        if (!colorEl) return;
        if (car && part) {
            const colors = _colors(car, part);
            colorEl.innerHTML = _colorSelectHtml(car, part, colors.length === 1 ? colors[0] : '');
        } else {
            colorEl.innerHTML = '<option value="">-- 사출명 먼저 선택 --</option>';
        }
    }

    function _formHtml(r) {
        r = r || {};
        var lots = _lotFieldsOf(r);
        return `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;">
          <div>
            <label class="form-label">날짜 *</label>
            <input id="rwDate" type="date" class="form-input" value="${_esc(r.date || _today())}">
          </div>
          <div>
            <label class="form-label">구분 *</label>
            <select id="rwType" class="form-input">
              <option value="입고" ${(r.type || '입고') === '입고' ? 'selected' : ''}>입고</option>
              <option value="출고" ${r.type === '출고' ? 'selected' : ''}>출고</option>
            </select>
          </div>
          <div>
            <label class="form-label">차종 *</label>
            <select id="rwCarModel" class="form-input" onchange="ReworkWipModule.onCarModelChange()">
              ${_selectOpts(_carModels(), r.carModel || '', '-- 차종 선택 --')}
            </select>
          </div>
          <div>
            <label class="form-label">사출명 *</label>
            <select id="rwPartName" class="form-input" onchange="ReworkWipModule.onPartNameChange()">
              ${_partSelectHtml(r.carModel || '', _displayPartName(r.carModel, r.partName) || r.partName || '')}
            </select>
          </div>
          <div>
            <label class="form-label">사출 컬러</label>
            <select id="rwColor" class="form-input">
              ${_colorSelectHtml(r.carModel || '', _displayPartName(r.carModel, r.partName) || r.partName || '', _displayInjColor(r.carModel, r.partName, r.color) || r.color || '')}
            </select>
          </div>
          <div>
            <label class="form-label">수량 (EA) *</label>
            <input id="rwQty" type="number" class="form-input" min="1" value="${r.qty != null ? r.qty : ''}">
          </div>
          <div style="grid-column:1/-1;padding:10px 12px;border-radius:8px;border:1px solid rgba(37,99,235,.25);
                      background:rgba(37,99,235,.04);">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
              <div style="font-size:0.78rem;font-weight:700;color:var(--accent-blue);">
                LOT 계보 (사출 · 수입검사일)
              </div>
              <button type="button" class="btn btn-sm btn-outline" onclick="ReworkWipModule.openInjLotLookup()"
                  title="사출 수입검사 이력에서 LOT·검사일을 찾아 채웁니다">
                <span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">manage_search</span>
                사출 이력에서 찾기
              </button>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
              <div>
                <label class="form-label">사출LOT <span style="font-weight:400;color:var(--text-muted);">(조회로만 선택)</span></label>
                <input id="rwInjLot" type="text" class="form-input" readonly style="width:auto;min-width:8em;font-family:monospace;background:var(--bg-secondary);cursor:pointer;"
                    value="${_esc(lots.injLot)}" placeholder="조회로 선택" onclick="ReworkWipModule.openInjLotLookup()">
              </div>
              <div>
                <label class="form-label">수입검사일 <span style="font-weight:400;color:var(--text-muted);">(YYMMDD · 자동)</span></label>
                <input id="rwInspDateView" type="text" class="form-input" readonly style="width:auto;min-width:8em;font-family:monospace;background:var(--bg-secondary);"
                    value="${_esc(_ymd6(lots.inspDate))}" placeholder="LOT 선택 시 자동">
                <input id="rwInspDate" type="hidden" value="${_esc(lots.inspDate)}">
                <button type="button" class="btn btn-sm btn-outline" style="margin-left:6px;padding:2px 8px;" onclick="ReworkWipModule.clearInjLot()">지우기</button>
              </div>
            </div>
            <div id="rwLotMsg" style="display:none;margin-top:6px;font-size:.8rem;font-weight:600;color:#dc2626;"></div>
            <input id="rwPaintLot" type="hidden" value="${_esc(lots.paintLot)}">
          </div>
          <div>
            <label class="form-label">보관위치</label>
            <select id="rwLocation" class="form-input">
              <option value="">-- 선택 --</option>
              ${LOCATIONS.map(function (loc) {
                return `<option value="${_esc(loc)}" ${r.location === loc ? 'selected' : ''}>${_esc(loc)}</option>`;
              }).join('')}
              ${r.location && LOCATIONS.indexOf(r.location) < 0
                ? `<option value="${_esc(r.location)}" selected>${_esc(r.location)} (기존)</option>`
                : ''}
            </select>
          </div>
          <div>
            <label class="form-label">재공 발생 종류</label>
            <select id="rwReworkType" class="form-input">
              <option value="">-- 선택 --</option>
              ${REWORK_TYPES.map(function (t) {
                return `<option value="${_esc(t)}" ${r.reworkType === t ? 'selected' : ''}>${_esc(t)}</option>`;
              }).join('')}
              ${r.reworkType && REWORK_TYPES.indexOf(r.reworkType) < 0
                ? `<option value="${_esc(r.reworkType)}" selected>${_esc(r.reworkType)} (기존)</option>`
                : ''}
            </select>
          </div>
          <div style="grid-column:1/-1;">
            <label class="form-label">비고</label>
            <input id="rwNote" type="text" class="form-input" value="${_esc(r.note || '')}">
          </div>
          ${r.id ? '' : `<div style="grid-column:1/-1;padding:10px 12px;border-radius:8px;background:rgba(37,99,235,.06);">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:.88rem;font-weight:700;color:var(--accent-blue);">
              <input id="rwReport" type="checkbox" style="width:16px;height:16px;"> 이 내용이 생산관리자에게 보고됨을 확인했습니다 *
            </label>
            <div style="margin-top:6px;font-size:.8rem;color:var(--text-secondary);line-height:1.5;">송신자: <strong>${_esc(_currentUserName() || '로그인 필요')}</strong> (로그인 사용자)</div>
            <div id="rwReportTargets" style="font-size:.8rem;color:var(--text-secondary);line-height:1.5;">${_esc(_reportTargetsText())}</div>
            <div style="margin-top:2px;font-size:.74rem;color:var(--text-muted);">※ 저장하면 위 대상에게 보고가 자동 전달됩니다. 확인 체크가 있어야 저장할 수 있습니다.</div>
          </div>`}
        </div>`;
    }

    /** 보고 수신 대상 문구 — MES 관리자가 지정한 수신자, 없으면 생산관리자 역할 사용자. */
    function _reportTargetsText() {
        try {
            if (typeof AuthModule === 'undefined') return '수신 대상: 생산관리자';
            var users = (typeof AuthModule.getUsers === 'function' ? AuthModule.getUsers() : []) || [];
            var nameOf = function (u) { return String(u.displayName || u.username || u.id || '').trim(); };
            var ids = (typeof AuthModule.getIncomingInspNotifyRecipientIds === 'function')
                ? AuthModule.getIncomingInspNotifyRecipientIds('rework_inbound') : [];
            var hasChannel = (ids || []).indexOf(AuthModule.SLACK_CHANNEL_ID) >= 0;
            ids = (ids || []).filter(function (id) { return id !== AuthModule.SLACK_CHANNEL_ID; });
            var channelText = hasChannel ? ' + Slack 채널' : '';
            if (ids.length) {
                var names = users.filter(function (u) { return u && ids.indexOf(String(u.id)) >= 0; }).map(nameOf).filter(Boolean);
                return '수신 대상 (관리자 지정): ' + (names.length ? names.join(', ') : '지정된 사용자 ' + ids.length + '명') + channelText;
            }
            var mgrs = users.filter(function (u) {
                if (!u || u.active === false) return false;
                var roles = [].concat(Array.isArray(u.roles) ? u.roles : [], u.role).map(String);
                return roles.indexOf('prod_manager') >= 0;
            }).map(nameOf).filter(Boolean);
            return '수신 대상 (생산관리자 전체): ' + (mgrs.length ? mgrs.join(', ') : '등록된 생산관리자 없음') + channelText;
        } catch (e) {
            return '수신 대상: 생산관리자';
        }
    }

    function _refreshReportTargets() {
        var apply = function () {
            var el = document.getElementById('rwReportTargets');
            if (el) el.textContent = _reportTargetsText();
        };
        var loading = (typeof AuthModule !== 'undefined' && typeof AuthModule.ensureIncomingInspNotifyRecipients === 'function')
            ? AuthModule.ensureIncomingInspNotifyRecipients() : null;
        Promise.resolve(loading).then(apply, apply);
    }

    function openAddModal() {
        UIUtils.showModal('잔여 재공품 입출고 등록', _formHtml(), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="ReworkWipModule.saveRecord(null)">저장</button>
        `);
        setTimeout(_refreshReportTargets, 30);
    }

    /** 사출LOT·수입검사일을 손으로 옮겨 적다 생기는 오타를 막기 위해, 폼에 선택된
     *  차종·부품명(+색상)과 일치하는 LOT를 이력에서 찾아 골라 채울 수 있게 한다.
     *  ① 사출 수입검사 이력(검사일 있음) + ② 사출 창고 입고 이력(사내 사출품은 수입검사가 없어 검사일 없이 LOT만). */
    function openInjLotLookup() {
        const carModel = ((document.getElementById('rwCarModel') || {}).value || '').trim();
        const partName = ((document.getElementById('rwPartName') || {}).value || '').trim();
        const color = ((document.getElementById('rwColor') || {}).value || '').trim();
        if (!carModel || !partName) {
            UIUtils.toast('차종·사출명을 먼저 선택하세요.', 'warning');
            return;
        }
        const colorOk = function (c) {
            return !color || !c || _sameStockColor(carModel, partName, c, color);
        };

        // ① 수입검사 이력 — 색상 일치 우선, 없으면 색상 무시
        const inspections = (Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [])
            .filter(function (i) {
                return String(i.carModel || '').trim() === carModel && _partsMatch(i.partName, partName, carModel);
            })
            .sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
        const byColor = inspections.filter(function (i) { return colorOk(i.color); });
        const filtered = byColor.length ? byColor : inspections;

        const rows = [];
        const seen = {};
        filtered.slice(0, 30).forEach(function (insp) {
            const lots = (insp.lots && insp.lots.length) ? insp.lots : (insp.lotNo ? [{ lotNo: insp.lotNo, qty: insp.passQty }] : []);
            const dateOnly = String(insp.date || '').slice(0, 10);
            lots.forEach(function (l) {
                const lotNo = String(l.lotNo || '').trim();
                if (!lotNo || seen[lotNo]) return;
                seen[lotNo] = true;
                rows.push({ lotNo: lotNo, date: dateOnly, color: insp.color || '', supplier: insp.supplierName || '',
                    qty: Number(l.qty) || 0, kind: '수입검사' });
            });
        });

        // ② 사출 창고 입고 이력 — 수입검사가 없는 사내 사출품은 여기서 LOT를 고른다(검사일 없음).
        const invAll = (Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [])
            .filter(function (r) {
                return r && r.type === '입고' && String(r.carModel || '').trim() === carModel
                    && _partsMatch(r.partName, partName, carModel) && colorOk(r.color);
            })
            .sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
        invAll.forEach(function (r) {
            const lots = (r.lots && r.lots.length) ? r.lots : (r.lotNo ? [{ lotNo: r.lotNo, qty: r.quantity }] : []);
            lots.forEach(function (l) {
                const lotNo = String(l.lotNo || '').trim();
                if (!lotNo || lotNo === '무표기' || seen[lotNo]) return;
                seen[lotNo] = true;
                const insp = String(r.inspDate || l.inspDate || '').slice(0, 10);
                rows.push({ lotNo: lotNo, date: insp, color: r.color || '', supplier: r.supplier || '',
                    qty: Number(l.qty) || 0, kind: insp ? '창고 입고' : '창고 입고(검사 없음)' });
            });
        });

        if (!rows.length) {
            UIUtils.toast('일치하는 사출 수입검사·창고 입고 이력이 없습니다.', 'info');
            return;
        }

        const rowsHtml = rows.slice(0, 60).map(function (row) {
            return `<tr style="cursor:pointer;border-top:1px solid var(--border-color);"
                    onmouseover="this.style.background='rgba(37,99,235,0.06)'" onmouseout="this.style.background=''"
                    onclick="ReworkWipModule._pickInjLot('${_esc(row.lotNo)}','${_esc(row.date)}')">
                <td style="padding:6px 10px;font-family:monospace;font-weight:700;">${_esc(row.lotNo)}</td>
                <td style="padding:6px 10px;font-family:monospace;">${row.date ? _esc(_ymd6(row.date)) : '<span style="color:var(--text-muted);">없음</span>'}</td>
                <td style="padding:6px 10px;color:var(--text-muted);font-size:0.82rem;">${_esc(row.color || '-')}</td>
                <td style="padding:6px 10px;color:var(--text-muted);font-size:0.82rem;">${_esc(row.supplier || '-')}</td>
                <td style="padding:6px 10px;color:var(--text-muted);font-size:0.78rem;">${_esc(row.kind)}</td>
                <td style="padding:6px 10px;text-align:right;">${_fmt(row.qty)} EA</td>
            </tr>`;
        }).join('');

        UIUtils.showModal('사출 LOT 선택 (수입검사·창고 입고 이력)',
            `<div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:8px;">
                ${_esc(carModel)} / ${_esc(partName)}${color ? ' / ' + _esc(color) : ''} — 행을 클릭하면 사출LOT이 입력됩니다.
                수입검사가 있는 LOT은 수입검사일도 함께 채워지고, 사내 사출품(수입검사 없음)은 LOT만 채워집니다.
            </div>
            <div style="max-height:360px;overflow-y:auto;">
            <table style="width:100%;border-collapse:collapse;font-size:0.85rem;">
                <thead><tr style="text-align:left;color:var(--text-secondary);font-size:0.78rem;">
                    <th style="padding:6px 10px;">LOT</th><th style="padding:6px 10px;">수입검사일</th>
                    <th style="padding:6px 10px;">색상</th><th style="padding:6px 10px;">생산처</th>
                    <th style="padding:6px 10px;">출처</th>
                    <th style="padding:6px 10px;text-align:right;">수량</th>
                </tr></thead>
                <tbody>${rowsHtml}</tbody>
            </table>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`,
            '720px'
        );
    }

    /** 위 조회창에서 행 클릭 시 호출 — 폼의 사출LOT·수입검사일 입력칸을 채운다 */
    function _pickInjLot(lotNo, dateOnly) {
        // 조회창을 닫으면 등록 폼이 스냅샷으로 복원(DOM 재생성)되므로, 반드시 닫은 뒤에 값을 채운다.
        UIUtils.closeModal();
        const lotEl = document.getElementById('rwInjLot');
        const dateEl = document.getElementById('rwInspDate');
        const viewEl = document.getElementById('rwInspDateView');
        if (lotEl) lotEl.value = lotNo;
        if (dateEl) dateEl.value = dateOnly || '';
        if (viewEl) viewEl.value = dateOnly ? _ymd6(dateOnly) : '';
        if (viewEl) viewEl.placeholder = dateOnly ? '' : '수입검사 없음 (사내 사출품)';
        onLotFieldInput();
        UIUtils.toast(dateOnly ? '사출LOT · 수입검사일을 채웠습니다.' : '사출LOT을 채웠습니다. (수입검사 없음)', 'success');
    }

    function clearInjLot() {
        ['rwInjLot', 'rwInspDate', 'rwInspDateView'].forEach(function (id) {
            var el = document.getElementById(id);
            if (el) el.value = '';
        });
        onLotFieldInput();
    }

    // 「보기」 상세 모달에서 수정을 마친 뒤 그 상세 모달을 새 데이터로 다시 열기 위한 예약값.
    // 일반 경로(입출고 이력 표)로 수정할 땐 재오픈이 필요 없으므로 매번 openEditModal에서 비운다.
    let _reopenDetailAfterSave = null;

    function openEditModal(id) {
        _reopenDetailAfterSave = null;
        const rec = _getAll().find(function (r) { return r.id === id; });
        if (!rec) return;
        UIUtils.showModal('잔여 재공품 수정', _formHtml(rec), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="ReworkWipModule.saveRecord('${id}')">저장</button>
        `);
    }

    /** 재공현황 「보기」 상세 모달 안에서 여는 수정 — 저장 후 그 상세 모달을 새로고침해 재오픈한다. */
    function openEditFromDetail(id, carModel, partName, color) {
        _reopenDetailAfterSave = { carModel: carModel, partName: partName, color: color };
        const rec = _getAll().find(function (r) { return r.id === id; });
        if (!rec) return;
        UIUtils.showModal('잔여 재공품 수정', _formHtml(rec), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="ReworkWipModule.saveRecord('${id}')">저장</button>
        `);
    }

    /** 잔여 재공품 보고 쪽지 발송 — MES 관리자가 지정한 수신자('rework_inbound')에게, 없으면 생산관리자 역할 전체에게. */
    function _sendReport(title, body) {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return;
        var send = function () {
            try {
                var ids = (typeof AuthModule.getIncomingInspNotifyRecipientIds === 'function')
                    ? AuthModule.getIncomingInspNotifyRecipientIds('rework_inbound') : [];
                var people = (ids || []).filter(function (id) { return id !== AuthModule.SLACK_CHANNEL_ID; });
                var message = {
                    title: title, body: body, category: 'rework-wip', priority: 'normal',
                    senderName: _currentUserName() || '시스템'
                };
                var target = people.length
                    ? { targetType: 'user', targetIds: ids }
                    : { targetType: 'role', targetIds: ['prod_manager'] };
                AuthModule.sendInternalMessage(Object.assign(target, message));
                // 채널만 지정한 경우: 생산관리자 역할에 보내고 채널에도 게시
                if (!people.length && ids && ids.length) {
                    AuthModule.sendInternalMessage(Object.assign({ targetType: 'user', targetIds: ids }, message));
                }
            } catch (e) {
                console.warn('[ReworkWipModule] 생산관리자 보고 실패:', e);
            }
        };
        var loading = (typeof AuthModule.ensureIncomingInspNotifyRecipients === 'function')
            ? AuthModule.ensureIncomingInspNotifyRecipients() : null;
        Promise.resolve(loading).then(send, send);
    }

    /** 리워크 재공 입출고 등록(신규 건) 시 생산관리자에게 통보 — 잔여 재공품 흐름을
     *  생산관리자가 화면을 직접 열어보지 않아도 실시간으로 파악할 수 있게 한다. */
    function _notifyProdManagerOfRework(rec) {
        try {
            const lots = _lotFieldsOf(rec);
            _sendReport(
                rec.approvalStatus === 'pending'
                    ? '[생산관리자 보고·승인 요청] 잔여 재공품 입고 — ' + rec.partName
                    : '[생산관리자 보고] 잔여 재공품 ' + rec.type + ' — ' + rec.partName,
                [
                    '이 내용은 생산 관리자에게 보고됩니다.',
                    rec.approvalStatus === 'pending'
                        ? '잔여 재공품 입고 승인이 요청되었습니다. 잔여 재공품 화면의 「입고 승인 대기」에서 승인해야 재고에 반영됩니다.'
                        : '잔여 재공품이 ' + rec.type + ' 등록되었습니다.',
                    rec.requestedBy ? ('요청자: ' + rec.requestedBy) : '',
                    '',
                    '일자: ' + (rec.date || '-'),
                    '차종: ' + (rec.carModel || '-'),
                    '사출명: ' + (rec.partName || '-') + (rec.color ? ' (' + rec.color + ')' : ''),
                    '수량: ' + _fmt(rec.qty) + ' EA',
                    rec.reworkType ? ('재공 발생 종류: ' + rec.reworkType) : '',
                    rec.location ? ('보관위치: ' + rec.location) : '',
                    lots.injLot ? ('사출LOT: ' + lots.injLot) : '',
                    lots.inspDate ? ('수입검사일: ' + _ymd6(lots.inspDate)) : '',
                    lots.paintLot ? ('도장LOT: ' + lots.paintLot) : '',
                    rec.note ? ('비고: ' + rec.note) : ''
                ].filter(Boolean).join('\n')
            );
        } catch (e) {
            console.warn('[ReworkWipModule] 생산관리자 통보 실패:', e);
        }
    }

    /** 자동 경로(현장 반납·레이져 대기 이관·외관검사 적립)로 잔여 재공품이 입고될 때 생산관리자·관리자에게 통보.
     *  한 번에 여러 LOT이 들어와도 메시지는 1건으로 묶는다. 통보 실패가 입고 처리를 막지 않는다. */
    function _notifyInbound(recs, how) {
        const list = (Array.isArray(recs) ? recs : [recs]).filter(function (r) { return r && r.type === '입고'; });
        if (!list.length) return;
        try {
            const f = list[0];
            const total = list.reduce(function (sum, r) { return sum + (Number(r.qty) || 0); }, 0);
            const lotLines = list.map(function (r) {
                const l = _lotFieldsOf(r);
                return '  · ' + (l.injLot || '(LOT 없음)') + ' — ' + _fmt(r.qty) + ' EA' + (l.inspDate ? ' (수입검사일 ' + _ymd6(l.inspDate) + ')' : '');
            });
            const who = _actorOf(f);
            _sendReport(
                '[생산관리자 보고] 잔여 재공품 입고 (' + how + ') — ' + f.partName + ' ' + _fmt(total) + ' EA',
                [
                    '이 내용은 생산 관리자에게 보고됩니다.',
                    '잔여 재공품이 입고되었습니다.',
                    who ? ('처리자: ' + who) : '',
                    '',
                    '일자: ' + (f.date || '-'),
                    '차종: ' + (f.carModel || '-'),
                    '사출명: ' + (f.partName || '-') + (f.color ? ' (' + f.color + ')' : ''),
                    '총 수량: ' + _fmt(total) + ' EA',
                    '사출LOT:',
                    lotLines.join('\n'),
                    f.location ? ('보관위치: ' + f.location) : '',
                    f.note ? ('비고: ' + f.note) : ''
                ].filter(function (x) { return x !== ''; }).join('\n')
            );
        } catch (e) {
            console.warn('[ReworkWipModule] 입고 통보 실패:', e);
        }
    }

    async function saveRecord(id) {
        const date = (document.getElementById('rwDate') || {}).value || '';
        const type = (document.getElementById('rwType') || {}).value || '';
        const carModel = ((document.getElementById('rwCarModel') || {}).value || '').trim();
        const partName = _toInjPartName(carModel, ((document.getElementById('rwPartName') || {}).value || '').trim());
        const color = _displayInjColor(carModel, partName, ((document.getElementById('rwColor') || {}).value || '').trim());
        const qty = parseInt((document.getElementById('rwQty') || {}).value, 10);
        const location = ((document.getElementById('rwLocation') || {}).value || '').trim();
        const note = ((document.getElementById('rwNote') || {}).value || '').trim();
        const reworkType = ((document.getElementById('rwReworkType') || {}).value || '').trim();
        const lotFields = _readLotFieldsFromForm('rw');

        if (!date || !type || !partName || !carModel || isNaN(qty) || qty < 1) {
            UIUtils.toast('날짜, 구분, 차종, 사출명, 수량은 필수입니다.', 'error');
            return;
        }
        if (!id) {
            var ackEl = document.getElementById('rwReport');
            if (ackEl && !ackEl.checked) {
                UIUtils.toast('생산관리자에게 보고됨을 확인(체크)해 주세요.', 'warning');
                ackEl.focus();
                return;
            }
        }
        var lotErr = _lotFieldsError(lotFields);
        if (lotErr) {
            UIUtils.toast(lotErr, 'error');
            var lotEl = document.getElementById(_lotFormatError(lotFields.injLot) ? 'rwInjLot' : 'rwInspDate');
            if (lotEl) lotEl.focus();
            onLotFieldInput();
            return;
        }

        const existing = id ? _getAll().find(function (r) { return r.id === id; }) : null;
        // 재공 재고는 마이너스가 될 수 없다 — 이 건을 반영한 뒤 재고가 0 미만이면 저장하지 않는다.
        const baseQty = getStockQty(carModel, partName, color, id || '');
        const afterQty = baseQty + (type === '입고' ? qty : -qty);
        if (afterQty < 0) {
            UIUtils.toast('재공 재고(' + _fmt(baseQty) + ' EA)보다 많이 출고할 수 없습니다.', 'error');
            return;
        }
        const rec = {
            date, type, carModel, partName, color, qty, location, note, reworkType,
            updatedAt: new Date().toISOString()
        };
        _applyLotFieldsToRec(rec, lotFields, existing && existing.trace);

        try {
            if (id) {
                // 출처(source)·외관검사 연동 ID는 건드리지 않는다 — 외관검사 자동 적립 건을
                // 수정해도 "외관검사" 배지가 사라지지 않게.
                await Storage.update(WIP_STORE, id, rec);
            } else {
                rec.source = 'manual';
                rec.createdAt = new Date().toISOString();
                // 입고는 생산관리자 승인 후 재고 반영 — 승인 권한자가 직접 등록하면 바로 반영한다.
                const needsApproval = type === '입고' && !_canApprove();
                rec.reportAcknowledged = true;
                rec.reportAcknowledgedBy = _currentUserName();
                if (needsApproval) {
                    rec.approvalStatus = 'pending';
                    rec.requestedBy = _currentUserName();
                    rec.requestedAt = rec.createdAt;
                }
                await Storage.add(WIP_STORE, _stampActor(rec));
                _notifyProdManagerOfRework(rec);
                if (needsApproval) {
                    UIUtils.toast('승인 요청되었습니다. 생산관리자 승인 후 재고에 반영됩니다.', 'success');
                    const elp = document.getElementById('contentArea');
                    if (elp) render(elp);
                    UIUtils.closeModal();
                    return;
                }
            }
            UIUtils.toast(id ? '수정되었습니다.' : '등록되었습니다.', 'success');
            const el = document.getElementById('contentArea');
            if (el) render(el);

            if (_reopenDetailAfterSave) {
                const d = _reopenDetailAfterSave;
                _reopenDetailAfterSave = null;
                UIUtils.closeModal();
                UIUtils.closeModal();
                setTimeout(function () { openStockDetailModal(d.carModel, d.partName, d.color); }, 80);
            } else {
                UIUtils.closeModal();
            }
        } catch (e) {
            UIUtils.toast('저장 실패: ' + (e.message || e), 'error');
        }
    }

    async function deleteRecord(id) {
        if (!confirm('이 이력을 삭제하시겠습니까?')) return;
        try {
            await Storage.remove(WIP_STORE, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            const el = document.getElementById('contentArea');
            if (el) render(el);
        } catch (e) {
            UIUtils.toast('삭제 실패: ' + (e.message || e), 'error');
        }
    }

    // ── 잔여 재공품 → 도장현장 출고 ──────────────────────────────
    // 재공품 재고(WIP_STORE)에서 출고로 차감한다.
    // 도장현장 입고는 자동 확정하지 않는다 — 해당 라인 「현장 사출 입고」에서
    // 입고 처리를 해야 투입 LOT으로 쓸 수 있다(사출 창고 생산출고와 동일).
    function _normDispatchLine(v) {
        const s = String(v || '').trim();
        if (/-?b$/i.test(s) || s === '도장(B)') return '도장-B';
        return '도장-A';
    }

    /** 이 품목 입고분에서 계보를 찾아 출고 폼 기본값으로 쓴다 (FIFO: 가장 오래된 입고) */
    function _defaultLotsForStock(carModel, partName, color) {
        try {
            const src = _getAll()
                .filter(function (rec) {
                    return rec.type === '입고' &&
                        (rec.carModel || '') === carModel && _partsMatch(rec.partName, partName, carModel)
                        && _sameStockColor(carModel, partName, rec.color, color);
                })
                .sort(function (a, b) { return String(a.date || '').localeCompare(String(b.date || '')); });
            if (!src.length) return { injLot: '', inspDate: '', paintLot: '', trace: undefined };
            const f = _lotFieldsOf(src[0]);
            return { injLot: f.injLot, inspDate: f.inspDate, paintLot: f.paintLot, trace: src[0].trace };
        } catch (e) {
            return { injLot: '', inspDate: '', paintLot: '', trace: undefined };
        }
    }

    function openDispatchModal(carModel, partName, color, availableQty) {
        const max = Math.max(0, Number(availableQty) || 0);
        if (max <= 0) { UIUtils.toast('출고할 재공 재고가 없습니다.', 'warning'); return; }
        const defs = _defaultLotsForStock(carModel, partName, color);
        UIUtils.showModal('잔여 재공품 → 도장현장 출고',
            `<div style="padding:4px 0;">
                <div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;line-height:1.6;">
                    <div><strong>${_esc(carModel || '-')} · ${_esc(partName)}</strong>${color ? ' · ' + _esc(color) : ''}</div>
                    <div style="color:var(--text-muted);">현재 재공 재고 <strong>${_fmt(max)} EA</strong></div>
                </div>
                <div style="margin-top:10px;padding:9px 11px;border-radius:8px;border:1px solid rgba(234,88,12,.35);
                            background:rgba(234,88,12,.06);font-size:0.81rem;line-height:1.55;">
                    출고하면 재공 재고에서 빠지고, 선택한 라인의 <strong>「현장 사출 입고」</strong>에
                    <strong style="color:#ea580c;">미입고</strong>로 표시됩니다.
                    도장 현장에서 <strong>입고 처리</strong>를 해야 실적 투입에 사용할 수 있습니다.
                    (사출 창고 생산출고와 동일한 확인 절차)
                </div>
                <div class="form-group" style="margin-top:12px;">
                    <label class="form-label">도착 라인 <span style="color:var(--accent-red)">*</span></label>
                    <select id="rwDispLine" class="form-input">
                        <option value="도장-A">도장-A</option>
                        <option value="도장-B">도장-B</option>
                    </select>
                </div>
                <div class="form-group" style="margin-top:10px;">
                    <label class="form-label">출고 수량 (EA) <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="rwDispQty" value="${max}" min="1" max="${max}"
                        style="max-width:180px;text-align:right;font-weight:700;">
                    <div style="margin-top:4px;font-size:0.76rem;color:var(--text-muted);">최대 ${_fmt(max)} EA</div>
                </div>
                <div style="margin-top:12px;padding:10px 12px;border-radius:8px;border:1px solid var(--border-color);background:var(--bg-secondary);">
                    <div style="font-size:0.78rem;font-weight:700;margin-bottom:8px;color:var(--text-secondary);">
                        LOT 계보 (사출 · 수입검사일)
                    </div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                        <div>
                            <label class="form-label">사출LOT</label>
                            <input type="text" class="form-input" id="rwDispInjLot" style="width:auto;min-width:7em;font-family:monospace;"
                                value="${_esc(defs.injLot)}" placeholder="비우면 자동(RST)">
                        </div>
                        <div>
                            <label class="form-label">수입검사일</label>
                            <input type="date" class="form-input" id="rwDispInspDate" value="${_esc(defs.inspDate)}">
                        </div>
                    </div>
                    <input type="hidden" id="rwDispPaintLot" value="${_esc(defs.paintLot)}">
                </div>
                <div class="form-group" style="margin-top:10px;">
                    <label class="form-label">비고</label>
                    <input type="text" class="form-input" id="rwDispNote" placeholder="예: 리워크 완료품 도장현장 재투입">
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary"
                onclick="ReworkWipModule.submitDispatch('${_esc(carModel || '')}','${_esc(partName)}','${_esc(color || '')}',${max})">
                출고 처리</button>`,
            '640px');
    }

    async function submitDispatch(carModel, partName, color, availableQty) {
        const max = Math.max(0, Number(availableQty) || 0);
        const lineEl = document.getElementById('rwDispLine');
        const qtyEl = document.getElementById('rwDispQty');
        const noteEl = document.getElementById('rwDispNote');

        const line = _normDispatchLine(lineEl ? lineEl.value : '도장-A');
        const qty = Math.floor(Number(qtyEl && qtyEl.value) || 0);
        if (!(qty > 0)) { UIUtils.toast('출고 수량을 입력하세요.', 'warning'); qtyEl && qtyEl.focus(); return; }
        if (qty > max) { UIUtils.toast(`재공 재고(${_fmt(max)} EA)를 초과할 수 없습니다.`, 'warning'); qtyEl && qtyEl.focus(); return; }

        const lotFields = _readLotFieldsFromForm('rwDisp');
        const dispLotErr = _lotFieldsError(lotFields);
        if (dispLotErr) { UIUtils.toast(dispLotErr, 'error'); return; }
        let injLot = lotFields.injLot;
        if (!injLot) {
            // 사출 LOT 형식(YYMMDD)과 겹치지 않도록 RST 접두어로 자동 생성 — 사출창고 화면의
            // LOT 형식 검증(_isValidLotFormat)이 RST+숫자도 정상 LOT으로 인정한다.
            injLot = 'RST' + Date.now().toString().slice(-8);
            lotFields.injLot = injLot;
        }
        const note = String((noteEl && noteEl.value) || '').trim() || '잔여 재공품 도장현장 출고';

        // 계보 승계 — 입고 원본 trace + 폼에서 고친 LOT를 합친다
        const defs = _defaultLotsForStock(carModel, partName, color);
        const outRec = {
            date: _today(),
            type: '출고',
            carModel, partName, color,
            qty,
            line: line,
            paintLine: line,
            note: note + ' (' + line + ')',
            source: 'dispatch_to_line',
            createdAt: new Date().toISOString()
        };
        _applyLotFieldsToRec(outRec, lotFields, defs.trace);

        try {
            // ① 재공 재고 차감만 수행.
            // ② 도장현장 입고는 자동 확정하지 않는다 — 해당 라인 「현장 사출 입고」에서
            //    입고 처리해야 투입 LOT으로 쓸 수 있다(사출 생산출고와 동일).
            await Storage.add(WIP_STORE, _stampActor(outRec));
            if (typeof PaintingInputModule !== 'undefined' && typeof PaintingInputModule.notifyTodaySiteInbound === 'function') {
                PaintingInputModule.notifyTodaySiteInbound([Object.assign({}, outRec, {
                    outgoingType: '생산출고',
                    quantity: qty
                })]);
            }

            UIUtils.closeModal();
            UIUtils.toast(`${_fmt(qty)} EA를 ${line}으로 출고했습니다. 현장에서 입고 처리해 주세요.`, 'success');
            const el = document.getElementById('contentArea');
            if (el) render(el);
        } catch (e) {
            UIUtils.toast('출고 처리 실패: ' + (e && e.message ? e.message : e), 'error');
        }
    }

    /** 도장 실적 등에서 넘어온 컬러를 사출 컬러로 맞춘다. BK+CLEAR 같은 도장 표기는
     *  사출자재 마스터 injColor(BLACK 등)로 통일해, 현황·이력·출고가 같은 색으로 묶이게 한다. */
    function _resolveStockColor(carModel, partName, color) {
        const want = String(color || '').trim();
        if (!want) return want;
        const wantInj = _displayInjColor(carModel, partName, want) || want;
        const match = _getAll().find(function (r) {
            return r.type === '입고' && (r.carModel || '') === carModel && _partsMatch(r.partName, partName, carModel)
                && _sameStockColor(carModel, partName, r.color, wantInj);
        });
        if (match) return _displayInjColor(match.carModel, match.partName, match.color) || String(match.color || '').trim();
        return wantInj;
    }

    /** 도장 작업 실적 입력 화면에서 "잔여 재공품 사용"을 적용했을 때 호출 — 별도 출고 모달
     *  없이 즉시 재공 재고를 차감한다. 재공 재고가 모자라도 막지 않는다(부품별 리워크 재공
     *  현황 표에 음수/마이너스로 표시되어 리워크 담당자에게 출고가 밀렸다는 신호가 된다 —
     *  기존 표시 로직 그대로 재사용). 도장현장 입고 확정(현장 입고 처리)은 호출한 쪽에서
     *  PaintingInputModule.receiveFromWarehouseOut로 이어서 처리한다(사출 창고 생산출고
     *  확인과 동일한 구조를 재사용). */
    async function dispatchFromPaintingWork(opts) {
        opts = opts || {};
        const carModel = String(opts.carModel || '').trim();
        const partName = _toInjPartName(carModel, opts.partName) || String(opts.partName || '').trim();
        const color = _resolveStockColor(carModel, partName, String(opts.color || '').trim());
        const wantQty = Math.max(0, Math.floor(Number(opts.qty) || 0));
        // 재공 재고를 넘겨 출고하지 않는다(마이너스 방지)
        const qty = Math.min(wantQty, getStockQty(carModel, partName, color));
        if (!partName || qty <= 0) return null;
        const line = _normDispatchLine(opts.line || '도장-A');

        const defs = _defaultLotsForStock(carModel, partName, color);
        const lotFields = {
            injLot: String(opts.injLot || defs.injLot || '').trim(),
            inspDate: String(opts.inspDate || defs.inspDate || '').trim(),
            paintLot: String(opts.paintLot || defs.paintLot || '').trim()
        };
        if (!lotFields.injLot) {
            // submitDispatch와 동일한 RST 접두어 규칙 — 사출 LOT 형식(YYMMDD)과 겹치지 않게.
            lotFields.injLot = 'RST' + Date.now().toString().slice(-8);
        }
        const note = String(opts.note || '').trim() || '도장 실적 입력 — 잔여 재공품 사용';
        const outRec = {
            date: _today(),
            type: '출고',
            carModel, partName, color,
            qty,
            line: line,
            paintLine: line,
            note: note + ' (' + line + ')',
            source: 'dispatch_to_line',
            createdAt: new Date().toISOString()
        };
        _applyLotFieldsToRec(outRec, lotFields, defs.trace);

        const rec = await Storage.add(WIP_STORE, _stampActor(outRec));
        const el = document.getElementById('contentArea');
        if (el && document.querySelector('[data-rework-wip-page]')) { try { render(el); } catch (e) {} }
        return rec;
    }

    /**
     * 도장 실적 저장 시 「잔여 재공품 사용」으로 잡은 LOT만큼 재공 재고를 차감한다.
     * 실적 id(refWorkId)로 묶어 두므로 수정 저장 때는 기존 차감을 지우고 다시 만들고(중복 차감 방지),
     * 실적 삭제 때는 restoreForWork로 되돌린다.
     * work.lots 중 lotSource가 'site_rework'(또는 optionKey가 'rework:')인 행만 대상이다.
     */
    async function deductForWork(work) {
        if (!work || !work.id) return 0;
        await restoreForWork(work.id, true);
        const lots = (Array.isArray(work.lots) ? work.lots : []).filter(function (l) {
            return l && Number(l.qty) > 0 &&
                (l.lotSource === 'site_rework' || String(l.optionKey || '').indexOf('rework:') === 0);
        });
        if (!lots.length) return 0;
        const carModel = String(work.carModel || '').trim();
        let total = 0;
        for (let i = 0; i < lots.length; i++) {
            const l = lots[i];
            const rawPart = String(l.partName || String(work.injPartName || '').split(',')[0] || work.partName || '').trim();
            const partName = _toInjPartName(carModel, rawPart) || rawPart;
            const color = _resolveStockColor(carModel, partName,
                String(l.color || String(work.injColor || '').split(',')[0] || work.color || '').trim());
            const injLot = String(l.lotNo || '').trim();
            // 재공 재고를 넘겨 차감하지 않는다(마이너스 방지) — 앞 행에서 이미 뺀 만큼 반영
            const qty = Math.min(Math.floor(Number(l.qty) || 0), getStockQty(carModel, partName, color));
            if (qty <= 0) continue;
            // 같은 사출LOT의 입고 이력에서 수입검사일·도장LOT 계보를 이어받는다
            const src = getStockLots(carModel, partName, color).find(function (s) { return s.injLot === injLot; });
            const defs = _defaultLotsForStock(carModel, partName, color);
            const outRec = {
                date: String(work.date || _today()).slice(0, 10),
                type: '출고',
                carModel, partName, color,
                qty,
                line: work.line || '',
                paintLine: work.line || '',
                note: '도장 실적 저장 — 잔여 재공품 사용' + (work.line ? ' (' + work.line + ')' : ''),
                source: 'painting_work_use',
                refWorkId: work.id,
                createdAt: new Date().toISOString()
            };
            _applyLotFieldsToRec(outRec, {
                injLot: injLot,
                inspDate: src ? src.inspDate : '',
                paintLot: src ? src.paintLot : ''
            }, src ? undefined : defs.trace);
            await Storage.add(WIP_STORE, _stampActor(outRec));
            total += qty;
        }
        const el = document.getElementById('contentArea');
        if (el && document.querySelector('[data-rework-wip-page]')) { try { render(el); } catch (e) {} }
        return total;
    }

    /** 실적 삭제·재저장 시 그 실적이 차감했던 재공 출고를 지워 재고를 되돌린다. */
    async function restoreForWork(workId, silent) {
        const id = String(workId || '');
        if (!id) return 0;
        const targets = _getAll().filter(function (r) {
            return r && r.type === '출고' && r.source === 'painting_work_use' && String(r.refWorkId || '') === id;
        });
        for (let i = 0; i < targets.length; i++) {
            await Storage.remove(WIP_STORE, targets[i].id);
        }
        if (!silent) {
            const el = document.getElementById('contentArea');
            if (el && document.querySelector('[data-rework-wip-page]')) { try { render(el); } catch (e) {} }
        }
        return targets.length;
    }

    /** 도장현장 반납(사출 창고 물류담당자의 「입고 처리」)에서 호출 — 리워크 재공 재고를
     *  다시 늘린다. IL 등 리워크 투입품은 애초에 사출 창고 재고가 아니므로, 반납분을 사출
     *  창고(INJECTION_INVENTORY)로 입고시키면 엉뚱한 품목이 그 창고에 쌓이고 리워크 재공
     *  재고는 영영 복구되지 않는다(이 실적에서 도장현장 출고로 빠진 만큼 재공 재고가
     *  줄어든 채 그대로 남는 버그) — 반드시 이 재공 재고로 돌아와야 한다.
     *  opts.lots가 있으면 LOT별로(원래 계보 재사용) 각각 입고 기록을 만들고,
     *  없으면 opts.quantity 전체를 단일 건으로 처리한다. */
    async function receiveSiteReturn(opts) {
        opts = opts || {};
        const carModel = String(opts.carModel || '').trim();
        const partName = _toInjPartName(carModel, opts.partName) || String(opts.partName || '').trim();
        const color = _resolveStockColor(carModel, partName, String(opts.color || '').trim());
        const lotsIn = (Array.isArray(opts.lots) ? opts.lots : [])
            .map(function (l) {
                return { lotNo: String((l && l.lotNo) || '').trim(), qty: Math.max(0, Math.floor(Number(l && l.qty) || 0)) };
            })
            .filter(function (l) { return l.qty > 0; });
        const totalQty = Math.max(0, Math.floor(Number(opts.quantity != null ? opts.quantity : opts.qty) || 0));
        const list = lotsIn.length ? lotsIn : (totalQty > 0 ? [{ lotNo: '', qty: totalQty }] : []);
        if (!partName || !list.length) return null;

        const note = String(opts.note || '').trim() || '도장현장 반납 입고';
        const created = [];
        for (let i = 0; i < list.length; i++) {
            const l = list[i];
            let injLot = l.lotNo;
            let inspDate = '';
            let paintLot = '';
            let trace;
            if (injLot) {
                // 반납분은 원래 출고됐던 것과 같은 물리적 자재이므로, 같은 사출LOT을 쓴 기존
                // 입고분에서 계보(수입검사일·도장LOT)를 그대로 이어받는다.
                const src = _getAll().find(function (rec) {
                    return rec.type === '입고' && _partsMatch(rec.partName, partName, rec.carModel) && _lotFieldsOf(rec).injLot === injLot;
                });
                if (src) {
                    const f = _lotFieldsOf(src);
                    inspDate = f.inspDate;
                    paintLot = f.paintLot;
                    trace = src.trace;
                }
            }
            if (!injLot) {
                const defs = _defaultLotsForStock(carModel, partName, color);
                injLot = defs.injLot;
                inspDate = defs.inspDate;
                paintLot = defs.paintLot;
                trace = defs.trace;
            }
            const rec = {
                date: _today(),
                type: '입고',
                carModel, partName, color,
                qty: l.qty,
                location: '도장현장',
                note: note,
                source: 'site_return',
                // 어느 반납 건에서 온 입고인지 남긴다 — 목적지가 잘못 판정돼 여기로 잘못
                // 들어온 경우 그 건만 정확히 찾아 되돌릴 수 있어야 한다.
                refReturnId: String(opts.refReturnId || ''),
                receivedBy: String(opts.receivedBy || '').trim(),
                createdAt: new Date().toISOString()
            };
            _applyLotFieldsToRec(rec, { injLot: injLot, inspDate: inspDate, paintLot: paintLot }, trace);
            created.push(await Storage.add(WIP_STORE, _stampActor(rec)));
        }
        _notifyInbound(created, '현장 반납');
        const el = document.getElementById('contentArea');
        if (el && document.querySelector('[data-rework-wip-page]')) { try { render(el); } catch (e) {} }
        return created;
    }

    /**
     * 도장현장 반납 입고를 잔여 재공품 재고에서 제거한다.
     * 목적지 판정이 잘못돼(사출창고 자재인데 잔여 재공품로 입고) 생긴 기록을 되돌리는 용도.
     * refReturnId가 있으면 그 건만, 없으면 차종·품명·컬러·LOT·수량이 모두 맞는 site_return
     * 입고만 지운다 — 조건을 느슨하게 잡으면 멀쩡한 반납 입고까지 지워지므로 좁게 매칭한다.
     */
    function findSiteReturnReceipt(opts) {
        opts = opts || {};
        const returnId = String(opts.refReturnId || '').trim();
        const carModel = String(opts.carModel || '').trim();
        const partName = _toInjPartName(carModel, opts.partName) || String(opts.partName || '').trim();
        const lotQty = {};
        (opts.lots || []).forEach(function (l) {
            const n = String((l && l.lotNo) || '').trim();
            if (n) lotQty[n] = (lotQty[n] || 0) + (Math.max(0, Math.floor(Number(l && l.qty) || 0)));
        });

        return _getAll().filter(function (rec) {
            if (!rec || rec.type !== '입고' || String(rec.source || '') !== 'site_return') return false;
            if (returnId && String(rec.refReturnId || '') === returnId) return true;
            if (rec.refReturnId) return false;   // 다른 반납 건에 이미 귀속된 기록은 건드리지 않는다
            if (carModel && String(rec.carModel || '').trim() !== carModel) return false;
            if (partName && !_partsMatch(rec.partName, partName, rec.carModel)) return false;
            const lot = _lotFieldsOf(rec).injLot;
            if (!lot || lotQty[lot] == null) return false;
            return Math.max(0, Math.floor(Number(rec.qty) || 0)) === lotQty[lot];
        });
    }

    async function removeSiteReturnReceipt(opts) {
        const targets = findSiteReturnReceipt(opts);
        for (let i = 0; i < targets.length; i++) {
            await Storage.remove(WIP_STORE, targets[i].id);
        }
        const el = document.getElementById('contentArea');
        if (el && document.querySelector('[data-rework-wip-page]')) { try { render(el); } catch (e) {} }
        return targets.length;
    }

    function _reworkTypeBadge(t) {
        if (!t) return '<span style="color:var(--text-muted);">-</span>';
        return `<span style="padding:1px 8px;border-radius:20px;font-size:.72rem;font-weight:700;
                    background:#ede9fe;color:#6d28d9;">${_esc(t)}</span>`;
    }

    /**
     * 재공현황 「보기」 — 이 품목(차종·부품명·색상)의 재공수량을 이루는 개별 입고 건마다
     * 사출LOT·수입검사일·도장LOT와 재공 발생 종류를 나열한다.
     */
    function openStockDetailModal(carModel, partName, color) {
        const all = _getAll().filter(function (r) {
            return (r.carModel || '') === carModel && _partsMatch(r.partName, partName, carModel)
                && _sameStockColor(carModel, partName, r.color, color);
        }).sort(function (a, b) {
            return String(b.date || '').localeCompare(String(a.date || ''));
        });
        const totalQty = all.reduce(function (s, r) {
            return s + (r.type === '입고' ? (Number(r.qty) || 0) : -(Number(r.qty) || 0));
        }, 0);
        const inboundRows = all;   // 입고·출고 전체 이력 (마이너스 원인 추적용)

        const rowsHtml = inboundRows.length
            ? `<div style="overflow-x:auto;"><table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;font-size:.86rem;">
                <thead>
                  <tr style="background:var(--bg-secondary);text-align:left;">
                    <th style="padding:7px 10px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">일자</th>
                    <th style="padding:7px 10px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">구분</th>
                    <th style="padding:7px 10px;font-weight:600;color:var(--text-secondary);text-align:right;white-space:nowrap;">수량</th>
                    ${_lotThHtml('7px 10px')}
                    <th style="padding:7px 10px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">재공 발생 종류</th>
                    <th style="padding:7px 10px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">처리자</th>
                    <th style="padding:7px 10px;font-weight:600;color:var(--text-secondary);white-space:nowrap;">출처</th>
                    <th style="padding:7px 10px;"></th>
                  </tr>
                </thead>
                <tbody>
                  ${inboundRows.map(function (r) {
                    const src = _SOURCE_LABELS[r.source] || r.source || '-';
                    const isOut = r.type === '출고';
                    return `<tr style="border-top:1px solid var(--border-color);">
                      <td style="padding:7px 10px;white-space:nowrap;">${_esc(r.date)}</td>
                      <td style="padding:7px 10px;white-space:nowrap;font-weight:700;color:${isOut ? '#dc2626' : '#16a34a'};">${_esc(r.type)}</td>
                      <td style="padding:7px 10px;text-align:right;font-weight:700;white-space:nowrap;color:${isOut ? '#dc2626' : 'inherit'};">${isOut ? '-' : ''}${_fmt(r.qty)}</td>
                      ${_lotTdHtml(r, '7px 10px')}
                      <td style="padding:7px 10px;white-space:nowrap;">${_reworkTypeBadge(r.reworkType)}</td>
                      <td style="padding:7px 10px;white-space:nowrap;">${_esc(_actorOf(r) || '-')}</td>
                      <td style="padding:7px 10px;font-size:.8rem;color:var(--text-muted);white-space:nowrap;">${_esc(src)}</td>
                      <td style="padding:7px 10px;white-space:nowrap;">
                        <button class="btn btn-sm btn-outline" style="padding:2px 8px;"
                            onclick="ReworkWipModule.openEditFromDetail('${_esc(r.id)}','${_esc(carModel || '')}','${_esc(partName)}','${_esc(color || '')}')">수정</button>
                        ${_isAdminUser() ? `<button class="btn btn-sm" style="padding:2px 8px;color:#dc2626;border:1px solid #dc2626;background:transparent;margin-left:4px;"
                            onclick="ReworkWipModule.deleteFromDetail('${_esc(r.id)}','${_esc(carModel || '')}','${_esc(partName)}','${_esc(color || '')}')">삭제</button>` : ''}
                      </td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table></div>`
            : '<p style="color:var(--text-muted);text-align:center;padding:20px 0;">입고 이력이 없습니다.</p>';

        UIUtils.showModal(`${carModel || '-'} · ${partName}${color ? ' · ' + color : ''}`,
            `<div style="padding:4px 0;">
                <div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;font-size:0.86rem;margin-bottom:12px;">
                    현재 재공수량 <strong style="color:${totalQty > 0 ? '#ea580c' : 'var(--text-muted)'};">${_fmt(totalQty)} EA</strong>
                    · 입출고 이력 ${inboundRows.length}건
                </div>
                ${rowsHtml}
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`,
            '960px');
    }

    // ── MES 관리자: 사출LOT별 재공 수량 직접 보정 ─────────────────────
    // 기존 이력은 건드리지 않고, LOT별 현재 수량과 입력값의 차이만큼 보정 입고/출고 기록을 추가한다.
    let _adjustCtx = null;
    let _adjustBusy = false;

    function _isAdminUser() {
        const u = _currentUser();
        if (!u) return false;
        return [].concat(Array.isArray(u.roles) ? u.roles : [], u.role).map(String).indexOf('admin') >= 0;
    }

    function openAdjustModal(carModel, partName, color) {
        if (!_isAdminUser()) { UIUtils.toast('MES 관리자만 수량을 보정할 수 있습니다.', 'warning'); return; }
        const lots = getStockLots(carModel, partName, color);
        _adjustCtx = { carModel: carModel, partName: partName, color: color, lots: lots };
        if (!lots.length) { UIUtils.toast('보정할 재공 LOT이 없습니다.', 'info'); return; }
        const th = 'padding:7px 10px;font-weight:600;color:var(--text-secondary);white-space:nowrap;';
        const body = `<div style="padding:4px 0;">
            <div style="padding:10px 12px;background:var(--bg-secondary);border-radius:8px;font-size:.84rem;margin-bottom:12px;">
                ${_esc(carModel || '-')} · <strong>${_esc(partName)}</strong>${color ? ' · ' + _esc(color) : ''}<br>
                <span style="color:var(--text-muted);">LOT별 "보정 후 수량"을 입력하세요. 차이만큼 보정 입고/출고 기록이 이력에 남습니다. 0을 입력하면 해당 LOT 재공이 모두 빠집니다.</span>
            </div>
            <table class="data-table data-table--content" style="width:100%;border-collapse:collapse;font-size:.88rem;">
                <thead><tr style="background:var(--bg-secondary);text-align:left;">
                    <th style="${th}">사출LOT</th><th style="${th}">수입검사일</th>
                    <th style="${th}text-align:right;">현재 수량</th><th style="${th}text-align:right;">보정 후 수량</th>
                </tr></thead>
                <tbody>${lots.map(function (l, i) {
                    return `<tr style="border-top:1px solid var(--border-color);">
                        <td style="padding:7px 10px;white-space:nowrap;font-family:monospace;font-weight:700;">${_esc(l.injLot || '-')}</td>
                        <td style="padding:7px 10px;white-space:nowrap;">${_esc(l.inspDate || '-')}</td>
                        <td style="padding:7px 10px;text-align:right;white-space:nowrap;">${_fmt(l.qty)}</td>
                        <td style="padding:7px 10px;text-align:right;"><input type="number" min="0" step="1" id="rwAdj${i}" value="${l.qty}"
                            style="width:110px;text-align:right;padding:5px 8px;border:1px solid var(--border-color);border-radius:6px;"></td>
                    </tr>`;
                }).join('')}</tbody>
            </table>
            <div style="margin-top:12px;">
                <label style="font-size:.82rem;color:var(--text-secondary);white-space:nowrap;">사유</label>
                <input type="text" id="rwAdjReason" placeholder="예) 중복 입고 정정" style="width:100%;padding:6px 10px;border:1px solid var(--border-color);border-radius:6px;margin-top:4px;">
            </div>
        </div>`;
        UIUtils.showModal('잔여 재공품 수량 보정 (관리자)', body, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="ReworkWipModule.saveAdjust()">보정 저장</button>
        `, '640px');
    }

    async function saveAdjust() {
        if (!_isAdminUser()) { UIUtils.toast('MES 관리자만 수량을 보정할 수 있습니다.', 'warning'); return; }
        if (!_adjustCtx || _adjustBusy) return;
        const ctx = _adjustCtx;
        const reason = ((document.getElementById('rwAdjReason') || {}).value || '').trim();
        const changes = [];
        for (let i = 0; i < ctx.lots.length; i++) {
            const raw = (document.getElementById('rwAdj' + i) || {}).value;
            const next = Math.floor(Number(raw));
            if (raw === '' || !Number.isFinite(next) || next < 0) {
                UIUtils.toast('보정 후 수량은 0 이상의 숫자로 입력하세요.', 'error');
                return;
            }
            const diff = next - ctx.lots[i].qty;
            if (diff !== 0) changes.push({ lot: ctx.lots[i], from: ctx.lots[i].qty, to: next, diff: diff });
        }
        if (!changes.length) { UIUtils.toast('변경된 수량이 없습니다.', 'info'); return; }
        _adjustBusy = true;
        try {
            const nowIso = new Date().toISOString();
            for (const c of changes) {
                const rec = {
                    date: _today(),
                    type: c.diff > 0 ? '입고' : '출고',
                    carModel: ctx.carModel,
                    partName: ctx.partName,
                    color: ctx.color,
                    qty: Math.abs(c.diff),
                    location: '',
                    note: '관리자 수량 보정 (' + _fmt(c.from) + '→' + _fmt(c.to) + ')' + (reason ? ' · ' + reason : ''),
                    source: 'admin_adjust',
                    requestedBy: _currentUserName(),
                    createdAt: nowIso
                };
                // 이 LOT의 입고 계보(수입검사일 등)를 이어받아야 LOT 합산에서 같은 LOT으로 묶인다.
                _applyLotFieldsToRec(rec, { injLot: c.lot.injLot, inspDate: c.lot.inspDate, paintLot: '' });
                await Storage.add(WIP_STORE, _stampActor(rec));
            }
            UIUtils.closeModal();
            UIUtils.toast('수량 보정 ' + changes.length + '건을 반영했습니다.', 'success');
            const el = document.getElementById('contentArea');
            if (el) render(el);
        } catch (e) {
            UIUtils.toast('보정 실패: ' + (e.message || e), 'error');
        } finally {
            _adjustBusy = false;
        }
    }

    /** 「보기」 상세 모달에서 건 삭제 (MES 관리자 전용) — 삭제 후 상세를 새 데이터로 다시 연다. */
    async function deleteFromDetail(id, carModel, partName, color) {
        if (!_isAdminUser()) { UIUtils.toast('MES 관리자만 삭제할 수 있습니다.', 'warning'); return; }
        const rec = _getAll().find(function (r) { return r.id === id; });
        if (!rec) { UIUtils.toast('이미 삭제되었거나 찾을 수 없는 건입니다.', 'warning'); return; }
        const lot = _lotFieldsOf(rec).injLot || '-';
        if (!confirm('[' + rec.type + '] ' + (rec.date || '') + ' · 사출LOT ' + lot + ' · ' + _fmt(rec.qty) + ' EA 건을 삭제하시겠습니까?\n재공 수량이 바로 달라집니다.')) return;
        try {
            await Storage.remove(WIP_STORE, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            const el = document.getElementById('contentArea');
            if (el) render(el);
            UIUtils.closeModal();
            setTimeout(function () { openStockDetailModal(carModel, partName, color); }, 80);
        } catch (e) {
            UIUtils.toast('삭제 실패: ' + (e.message || e), 'error');
        }
    }

    /** 도장 검사 저장 시 리워크 입고 적립 */
    async function addFromPaintingInspection(payload) {
        const qty = Math.max(0, Number(payload && payload.qty) || 0);
        if (qty <= 0) return null;

        // 계보 정리 — work.trace 승계 + 도장LOT(없으면 도장작업일 YYMMDD) 보강
        var parentTrace = (payload.trace && typeof payload.trace === 'object') ? payload.trace : undefined;
        var injLot = '';
        var inspDate = '';
        var paintLot = '';
        try {
            var t = (typeof Trace !== 'undefined') ? Trace.of({ trace: parentTrace }) : (parentTrace || {});
            injLot = String((t.inj && t.inj.lot) || '').trim();
            inspDate = (t.inj && t.inj.inspDate) ? String(t.inj.inspDate).slice(0, 10) : '';
            paintLot = String((t.paint && t.paint.lot) || '').trim();
        } catch (e) { /* ignore */ }
        if (!injLot) injLot = String(payload.lotNo || '').trim();
        if (!paintLot) paintLot = _paintLotFromDate(payload.paintingDate || payload.date);

        const rec = {
            date: payload.date || _today(),
            type: '입고',
            carModel: payload.carModel || '',
            partName: _toInjPartName(payload.carModel, payload.partName) || payload.partName || '',
            color: _displayInjColor(payload.carModel, payload.partName, payload.color || payload.injColor) || payload.color || '',
            qty: qty,
            location: payload.location || '',
            note: payload.note || '도장 외관검사 리워크',
            source: 'painting_inspection',
            paintingWorkId: payload.paintingWorkId || '',
            inspectionId: payload.inspectionId || '',
            createdAt: new Date().toISOString()
        };
        _applyLotFieldsToRec(rec, { injLot: injLot, inspDate: inspDate, paintLot: paintLot }, parentTrace);
        const saved = await Storage.add(WIP_STORE, _stampActor(rec));
        _notifyInbound(saved || rec, '도장 외관검사');
        return saved;
    }

    /** 사출 LOT의 수입검사일 조회 — 수입검사일지 → 사출창고 입고 기록 순. 없으면 ''. */
    function _findInjInspDate(carModel, partName, injLot) {
        try {
            const insps = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];
            for (let i = 0; i < insps.length; i++) {
                const insp = insps[i];
                if (!insp || !insp.date || !_partsMatch(insp.partName, partName, carModel || insp.carModel)) continue;
                const lots = (insp.lots && insp.lots.length) ? insp.lots : (insp.lotNo ? [{ lotNo: insp.lotNo }] : []);
                if (lots.some(function (x) { return String((x && x.lotNo) || '').trim() === injLot; })) {
                    return String(insp.date).slice(0, 10);
                }
            }
            const inv = (Storage.getAll(DB.STORES.INJECTION_INVENTORY) || []).find(function (r) {
                return r && r.type === '입고' && r.inspDate && String(r.lotNo || '').trim() === injLot &&
                    _partsMatch(r.partName, partName, carModel || r.carModel);
            });
            if (inv) return String(inv.inspDate).slice(0, 10);
        } catch (e) { /* 표시용 — 무시 */ }
        return '';
    }

    /**
     * 레이져 대기품 → 잔여 재공품 이관 입고 (MES 관리자 전용 흐름에서 호출).
     * lots: [{ lotNo(사출LOT), qty }], paintLot: 이관하는 도장 LOT.
     * 같은 사출LOT의 기존 입고분에서 수입검사일·계보를 이어받는다. 승인 절차 없이 즉시 반영.
     * 생성된 레코드 배열을 반환(호출 측이 실패 시 롤백할 수 있게).
     */
    async function receiveFromLaserStandby(opts) {
        opts = opts || {};
        const carModel = String(opts.carModel || '').trim();
        const partName = _toInjPartName(carModel, opts.partName) || String(opts.partName || '').trim();
        const color = _resolveStockColor(carModel, partName, String(opts.color || '').trim());
        const paintLot = String(opts.paintLot || '').trim();
        const list = (Array.isArray(opts.lots) ? opts.lots : [])
            .map(function (l) { return { lotNo: String((l && l.lotNo) || '').trim(), qty: Math.max(0, Math.floor(Number(l && l.qty) || 0)) }; })
            .filter(function (l) { return l.qty > 0; });
        if (!partName || !list.length) return [];
        const created = [];
        for (let i = 0; i < list.length; i++) {
            const l = list[i];
            let injLot = l.lotNo;
            let inspDate = '';
            let trace;
            if (injLot && injLot !== '(미확인)') {
                const src = _getAll().find(function (rec) {
                    return rec.type === '입고' && _partsMatch(rec.partName, partName, rec.carModel) && _lotFieldsOf(rec).injLot === injLot;
                });
                if (src) {
                    inspDate = _lotFieldsOf(src).inspDate;
                    trace = src.trace;
                }
                // 잔여 재공품에 없던 LOT은 사출 수입검사일지 / 사출창고 입고 기록에서 수입검사일을 찾는다.
                if (!inspDate) inspDate = _findInjInspDate(carModel, partName, injLot);
            } else {
                injLot = '';
            }
            const rec = {
                date: _today(),
                type: '입고',
                carModel, partName, color,
                qty: l.qty,
                location: '레이져 대기',
                note: String(opts.note || '').trim() || ('레이져 대기품 이관' + (paintLot ? ' (도장LOT ' + paintLot + ')' : '')),
                source: 'laser_standby_transfer',
                createdAt: new Date().toISOString()
            };
            // 잔여 재공품은 사출 LOT(+수입검사일)만 기억한다 — 도장 LOT은 저장하지 않는다.
            _applyLotFieldsToRec(rec, { injLot: injLot, inspDate: inspDate, paintLot: '' }, trace);
            created.push(await Storage.add(WIP_STORE, _stampActor(rec)));
        }
        _notifyInbound(created, '레이져 대기 이관');
        const el = document.getElementById('contentArea');
        if (el && document.querySelector('[data-rework-wip-page]')) { try { render(el); } catch (e) {} }
        return created;
    }

    return {
        render,
        init: render,
        onLotFieldInput,
        clearInjLot,
        receiveFromLaserStandby,
        openAddModal,
        openEditModal,
        openEditFromDetail,
        openInjLotLookup,
        _pickInjLot,
        onCarModelChange,
        onPartNameChange,
        saveRecord,
        deleteRecord,
        openDispatchModal,
        submitDispatch,
        dispatchFromPaintingWork,
        deductForWork,
        openNegativeCleanup,
        applyNegativeCleanup,
        restoreForWork,
        receiveSiteReturn,
        approveRecord,
        rejectRecord,
        removeSiteReturnReceipt,
        findSiteReturnReceipt,
        openStockDetailModal,
        openAdjustModal,
        saveAdjust,
        deleteFromDetail,
        addFromPaintingInspection,
        getStockQty,
        getStockLots,
        toInjPartName: _toInjPartName,
        partsMatch: _partsMatch
    };
})();
