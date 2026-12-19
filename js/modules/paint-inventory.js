/**
 * 도료창고(입출고/재고현황) 모듈
 * 도료의 입출고 내역을 관리하고, 선입선출(FIFO)을 위한 재고 집계 및 경고 기능을 포함합니다.
 */

const PaintInventoryModule = (function() {
    // 최종 판정값. 예전 기록의 '특채'도 같은 판정으로 읽는다.
    const SHORT_USE = '단기소진 조건 입고';
    function _isShortUse(v) {
        return v === SHORT_USE || v === '특채';
    }

    const STORE          = DB.STORES.PAINT_INVENTORY;
    const MATERIALS_STORE = DB.STORES.PAINT_MATERIALS;
    // 출고 레코드 destination — 비어 있으면 내부 배합실 출고, '외주처'면 외주처로 나간 도료(배합실 잔량에 안 잡힘)
    const OUTSOURCING_DEST = '외주처';

    // 입고 대기 목록 진단 스냅샷 — renderPaintInspStandby가 갱신, diagnosePaintStandby()로 조회
    let _lastPaintStandbyDiag = null;

    // 입고 대기 "의심 누락" 진단 적용 기준일 — 이 날짜 이전 검사분은 과거 데이터로 보고 배너에서 제외
    const STANDBY_DIAG_SINCE = '2026-09-02';

    // 이 페이지의 작성 책임자(작성 담당자) — 서버 config에 사용자 id 배열로 저장
    const AUTHOR_CONFIG_KEY = 'page_authors_paint-inventory';

    // ── 페이지네이션·탭 상태 ──────────────────────────────────────────
    let _activeTab  = 'stock';
    let _pageIn     = 1;
    let _pageSizeIn = 50;
    let _pageOut    = 1;
    let _pageSizeOut = 50;
    let _outListupManualRows = [];
    // A/S용 도료는 기본적으로 공급사별 재고 현황에서 숨기고, 확인할 때만 표시한다.
    let _showAsPaint = false;

    function _historyDateValue(date) {
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }

    function _defaultHistoryFilter() {
        const today = new Date();
        const to = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        const targetMonth = to.getMonth() - 1;
        const targetYear = to.getFullYear() + Math.floor(targetMonth / 12);
        const normalizedMonth = ((targetMonth % 12) + 12) % 12;
        const lastDayOfTargetMonth = new Date(targetYear, normalizedMonth + 1, 0).getDate();
        const from = new Date(targetYear, normalizedMonth, Math.min(to.getDate(), lastDayOfTargetMonth));
        return { from: _historyDateValue(from), to: _historyDateValue(to), manufacturer: '', supplier: '', materialName: '' };
    }

    const _historyFilters = {
        incoming: _defaultHistoryFilter(),
        outgoing: _defaultHistoryFilter()
    };
    const MIX_STORE = DB.STORES.PROD_CONDITIONS;
    const PAINT_MIX_DOC_KIND = 'paint_mix';

    // 다양한 날짜 형식 → YYYY-MM-DD 변환 (date input value용)
    function _toIsoDate(value) {
        if (!value) return '';
        const s = String(value).trim().replace(/[./]/g, '-');
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;          // 이미 YYYY-MM-DD
        if (/^\d{8}$/.test(s))                                  // YYYYMMDD
            return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
        if (/^\d{6}$/.test(s)) return _dateFromProdLot(s);     // YYMMDD
        return '';
    }

    function _parseShelfLifeMonths(value) {
        if (!value) return null;
        const s = String(value).trim();
        const year = s.match(/(\d+)\s*년/);
        const month = s.match(/(\d+)\s*개월/);
        const number = s.match(/^(\d+)$/);
        if (year) return parseInt(year[1], 10) * 12;
        if (month) return parseInt(month[1], 10);
        if (number) return parseInt(number[1], 10);
        return null;
    }

    function _dateFromProdLot(value) {
        const lot = String(value || '').trim();
        if (!/^\d{6}$/.test(lot)) return '';
        const yy = parseInt(lot.slice(0, 2), 10);
        const mm = parseInt(lot.slice(2, 4), 10);
        const dd = parseInt(lot.slice(4, 6), 10);
        if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return '';

        const date = new Date(2000 + yy, mm - 1, dd);
        if (date.getFullYear() !== 2000 + yy || date.getMonth() !== mm - 1 || date.getDate() !== dd) return '';
        return `${date.getFullYear()}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }

    function _addMonths(dateStr, months) {
        if (!dateStr || !months) return '';
        const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) return '';
        const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        date.setMonth(date.getMonth() + months);
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }

    function _resolveLotDates(record, material) {
        const mfgDate = _toIsoDate(record.mfgDate) || _dateFromProdLot(record.prodLot || record.lotNo);
        const expDate = _toIsoDate(record.expDate) || _addMonths(mfgDate, _parseShelfLifeMonths(material && material.shelfLife));
        return { mfgDate, expDate };
    }

    // 도료 LOT별 잔량(개) + 제조일 — 선입선출(FIFO)은 입고 순서가 아니라 **제조일** 기준.
    // 제조일 오름차순(오래 전에 만든 것 먼저), 제조일을 모르는 LOT은 뒤로.
    function _paintLotMfgMap(matId) {
        const materials = Storage.getAll(MATERIALS_STORE) || [];
        const mat = materials.find(m => m.id === matId);
        const map = {};
        (Storage.getAll(STORE) || []).forEach(d => {
            if (d.materialId !== matId) return;
            const key = InvCalc.paintLotKey(d);
            const mfg = _resolveLotDates(d, mat).mfgDate || '';
            if (mfg && (!map[key] || mfg < map[key])) map[key] = mfg;
        });
        return map;
    }

    function _lotMfgDate(key, mfgMap) {
        return (mfgMap && mfgMap[key]) || _dateFromProdLot(key) || '';
    }

    function _activePaintLots(matId) {
        const qtyMap = InvCalc.paintBalance(Storage.getAll(STORE) || [], matId).lots;
        const mfgMap = _paintLotMfgMap(matId);
        return Object.entries(qtyMap)
            .filter(([, qty]) => qty > 0)
            .map(([prodLot, qty]) => ({ prodLot, qty, mfgDate: _lotMfgDate(prodLot, mfgMap) }))
            .sort((a, b) => {
                if (a.mfgDate && b.mfgDate && a.mfgDate !== b.mfgDate) return a.mfgDate.localeCompare(b.mfgDate);
                if (a.mfgDate && !b.mfgDate) return -1;
                if (!a.mfgDate && b.mfgDate) return 1;
                return a.prodLot.localeCompare(b.prodLot);
            });
    }

    /** 선택 LOT보다 제조일이 빠른 재고 LOT(가장 오래된 것) — 없으면 null */
    function _olderMfgLot(matId, selectedKey) {
        const lots = _activePaintLots(matId);
        const cur = lots.find(l => l.prodLot === selectedKey);
        const curMfg = cur ? cur.mfgDate : _lotMfgDate(selectedKey, _paintLotMfgMap(matId));
        if (!curMfg) return null;
        const older = lots.find(l => l.prodLot !== selectedKey && l.mfgDate && l.mfgDate < curMfg);
        return older ? { prodLot: older.prodLot, mfgDate: older.mfgDate, curMfg: curMfg } : null;
    }

    function _fifoMfgWarnText(selectedLot, older) {
        return `이 LOT(${_escapeHtml(selectedLot)}, 제조 ${_escapeHtml(older.curMfg)})보다 <strong>제조일이 빠른 LOT(${_escapeHtml(older.prodLot)}, 제조 ${_escapeHtml(older.mfgDate)})</strong>의 재고가 남아 있습니다.<br>선입선출을 위해 제조일이 빠른 LOT부터 출고하는 것을 권장합니다.`;
    }

    function _historyCard(tab) {
        const isIn = tab === 'incoming';
        const suffix = isIn ? 'In' : 'Out';
        const title = isIn ? '입고 이력' : '출고 이력';
        const icon = isIn ? 'move_to_inbox' : 'outbox';
        const dateHeader = isIn ? '입고 일자' : '출고 일자';
        const filter = _historyFilters[tab];
        const materials = Storage.getAll(MATERIALS_STORE) || [];
        const filterOptions = function (field, label) {
            const sourceMaterials = field === 'materialName' && filter.supplier
                ? materials.filter(function (m) {
                    return String(m && m.supplier || '').trim() === filter.supplier;
                })
                : materials;
            const values = [...new Set(sourceMaterials.map(function (m) {
                const value = field === 'materialName' ? (m && m.name) : (m && m[field]);
                return String(value || '').trim();
            }).filter(Boolean))].sort(function (a, b) { return a.localeCompare(b, 'ko'); });
            const idPart = field === 'manufacturer' ? 'Manufacturer'
                : field === 'supplier' ? 'Supplier' : 'MaterialName';
            const changeHandler = field === 'supplier'
                ? ` onchange="PaintInventoryModule.syncHistoryMaterialFilter('${tab}')"`
                : '';
            return `<select class="form-select" id="paintInv${idPart}${suffix}"
                        aria-label="${title} ${label}" style="width:150px;font-size:0.82rem;padding:5px 8px;"${changeHandler}>
                        <option value="">${label} 전체</option>
                        ${values.map(function (v) { return `<option value="${_escapeHtml(v)}"${filter[field] === v ? ' selected' : ''}>${_escapeHtml(v)}</option>`; }).join('')}
                    </select>`;
        };
        return `
                <div class="card">
                    <div class="card-header">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                            <h4 style="margin:0;"><span class="material-symbols-outlined">${icon}</span> ${title}</h4>
                            <span id="paintInvFilterSummary${suffix}" style="font-size:0.76rem;color:var(--text-muted);"></span>
                        </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 14px;border-bottom:1px solid var(--border-color);background:var(--bg-secondary);">
                        <span style="font-size:0.8rem;font-weight:600;white-space:nowrap;">기간 조회</span>
                        <input type="date" class="form-input" id="paintInvDateFrom${suffix}" value="${filter.from}"
                            aria-label="${title} 시작일" style="width:145px;font-size:0.82rem;padding:5px 8px;">
                        <span style="color:var(--text-muted);">~</span>
                        <input type="date" class="form-input" id="paintInvDateTo${suffix}" value="${filter.to}"
                            aria-label="${title} 종료일" style="width:145px;font-size:0.82rem;padding:5px 8px;">
                        ${filterOptions('manufacturer', '도료사')}
                        ${filterOptions('supplier', '구매처')}
                        ${filterOptions('materialName', '도료 품목')}
                        <button type="button" class="btn btn-sm btn-primary" onclick="PaintInventoryModule.applyHistoryFilter('${tab}')">조회</button>
                        <button type="button" class="btn btn-sm btn-outline" onclick="PaintInventoryModule.resetHistoryFilter('${tab}')">전체</button>
                    </div>
                    <div class="card-body" style="padding:0;">
                        <div class="data-table-wrapper">
                            <table class="data-table" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;">
                                <thead>
                                    <tr>
                                        <th style="white-space:nowrap;">${dateHeader}</th>
                                        <th style="white-space:nowrap;">수입검사일</th>
                                        <th style="white-space:nowrap;">구매처</th>
                                        <th style="white-space:nowrap;">도료명</th>
                                        <th style="white-space:nowrap;">포장 단위</th>
                                        <th style="white-space:nowrap;text-align:right;">수량</th>
                                        <th style="white-space:nowrap;">제조 LOT</th>
                                        <th style="white-space:nowrap;">제조일자</th>
                                        <th style="white-space:nowrap;">유효기간</th>
                                        <th style="white-space:nowrap;">잔여 유효기간</th>
                                        <th style="white-space:nowrap;">유형</th>
                                        ${isIn ? '<th style="white-space:nowrap;">입고경로</th>' : '<th style="white-space:nowrap;">출고자</th>'}
                                        <th style="white-space:nowrap;">작업</th>
                                    </tr>
                                </thead>
                                <tbody id="paintInvTableBody${suffix}"></tbody>
                            </table>
                        </div>
                        <div id="paintInvPagination${suffix}"></div>
                    </div>
                </div>`;
    }

    function _fmtDateCell(raw) {
        const stamp = (typeof InvCalc !== 'undefined' && InvCalc.normDate)
            ? (InvCalc.normDate(raw).stamp || String(raw || '').trim())
            : String(raw || '').trim();
        const sp = (stamp || '').split(' ');
        const pp = (sp[0] || '').split('-');
        const tt = sp[1] ? sp[1].slice(0, 5) : '';
        if (pp.length !== 3) return stamp || '-';
        return '<span style="font-size:0.68rem;color:var(--text-muted);display:block;line-height:1;white-space:nowrap;">' + pp[0] + '</span>' +
               '<span style="font-weight:600;white-space:nowrap;">' + pp[1] + '-' + pp[2] + '</span>' +
               (tt && tt !== '00:00'
                    ? '<span style="font-size:0.68rem;color:var(--text-muted);display:block;line-height:1.4;white-space:nowrap;">' + tt + '</span>'
                    : '');
    }

    /** 입·출고 일시 — date에 시각이 없으면 createdAt에서 복원 */
    function _fmtRecordDateCell(rec) {
        const stamp = (typeof InvCalc !== 'undefined' && InvCalc.recordStamp)
            ? InvCalc.recordStamp(rec)
            : (rec && rec.date) || '';
        return _fmtDateCell(stamp);
    }

    function _recordDateIso(rec) {
        const stamp = (typeof InvCalc !== 'undefined' && InvCalc.recordStamp)
            ? InvCalc.recordStamp(rec)
            : (rec && rec.date) || '';
        const raw = String(stamp || '').trim();
        return _toIsoDate(raw.slice(0, 10)) || _toIsoDate(rec && rec.date);
    }

    function _filterSummary(tab) {
        const f = _historyFilters[tab] || {};
        const parts = [];
        if (f.from || f.to) parts.push(`${f.from || '전체'} ~ ${f.to || '전체'}`);
        if (f.manufacturer) parts.push(`도료사: ${f.manufacturer}`);
        if (f.supplier) parts.push(`구매처: ${f.supplier}`);
        if (f.materialName) parts.push(`도료 품목: ${f.materialName}`);
        return parts.length ? `(${parts.join(' · ')})` : '';
    }

    function applyHistoryFilter(tab) {
        if (tab !== 'incoming' && tab !== 'outgoing') return;
        const suffix = tab === 'incoming' ? 'In' : 'Out';
        const from = document.getElementById('paintInvDateFrom' + suffix);
        const to = document.getElementById('paintInvDateTo' + suffix);
        const manufacturer = document.getElementById('paintInvManufacturer' + suffix);
        const supplier = document.getElementById('paintInvSupplier' + suffix);
        const materialName = document.getElementById('paintInvMaterialName' + suffix);
        const next = {
            from: from ? from.value : '',
            to: to ? to.value : '',
            manufacturer: manufacturer ? manufacturer.value : '',
            supplier: supplier ? supplier.value : '',
            materialName: materialName ? materialName.value : ''
        };
        if (next.from && next.to && next.from > next.to) {
            UIUtils.toast('시작일은 종료일보다 늦을 수 없습니다.', 'warning');
            return;
        }
        _historyFilters[tab] = next;
        if (tab === 'incoming') _pageIn = 1;
        else _pageOut = 1;
        const summary = document.getElementById('paintInvFilterSummary' + suffix);
        if (summary) summary.textContent = _filterSummary(tab);
        _renderHistoryTable(tab);
    }

    /** 구매처 선택값에 맞춰 도료 품목 필터의 후보를 즉시 좁힌다. */
    function syncHistoryMaterialFilter(tab) {
        if (tab !== 'incoming' && tab !== 'outgoing') return;
        const suffix = tab === 'incoming' ? 'In' : 'Out';
        const supplierEl = document.getElementById('paintInvSupplier' + suffix);
        const materialEl = document.getElementById('paintInvMaterialName' + suffix);
        if (!supplierEl || !materialEl) return;

        const supplier = String(supplierEl.value || '').trim();
        const current = String(materialEl.value || '').trim();
        const materials = Storage.getAll(MATERIALS_STORE) || [];
        const names = [...new Set(materials
            .filter(function (m) {
                return !supplier || String(m && m.supplier || '').trim() === supplier;
            })
            .map(function (m) { return String(m && m.name || '').trim(); })
            .filter(Boolean))]
            .sort(function (a, b) { return a.localeCompare(b, 'ko'); });

        materialEl.innerHTML = '<option value="">도료 품목 전체</option>' + names.map(function (name) {
            return `<option value="${_escapeHtml(name)}">${_escapeHtml(name)}</option>`;
        }).join('');
        if (names.indexOf(current) !== -1) materialEl.value = current;
    }

    function resetHistoryFilter(tab) {
        if (tab !== 'incoming' && tab !== 'outgoing') return;
        _historyFilters[tab] = { from: '', to: '', manufacturer: '', supplier: '', materialName: '' };
        const suffix = tab === 'incoming' ? 'In' : 'Out';
        ['DateFrom', 'DateTo', 'Manufacturer', 'Supplier', 'MaterialName'].forEach(function (part) {
            const el = document.getElementById('paintInv' + part + suffix);
            if (el) el.value = '';
        });
        syncHistoryMaterialFilter(tab);
        if (tab === 'incoming') _pageIn = 1;
        else _pageOut = 1;
        const summary = document.getElementById('paintInvFilterSummary' + suffix);
        if (summary) summary.textContent = '';
        _renderHistoryTable(tab);
    }

    /** 수입검사일 — 기록의 inspDate, 연동 검사, 동일 LOT 입고에서 복원 */
    function _resolveInspDate(d) {
        if (!d) return '';
        if (d.inspDate) return d.inspDate;
        try {
            if (d.sourceInspectionId && typeof Storage !== 'undefined') {
                const insp = Storage.getById(DB.STORES.PAINT_INCOMING_INSPECTIONS, d.sourceInspectionId);
                if (insp && insp.date) return insp.date;
            }
        } catch (e) { /* ignore */ }

        const matId = d.materialId || '';
        const lotKey = String(d.prodLot || d.lotNo || '').trim();
        if (!matId) return '';
        const inbounds = (Storage.getAll(STORE) || [])
            .filter(function(r) {
                if (!r || r.type === '출고' || r.materialId !== matId) return false;
                if (lotKey && String(r.prodLot || r.lotNo || '').trim() !== lotKey) return false;
                return !!(r.inspDate || r.sourceInspectionId);
            })
            .sort(function(a, b) {
                const sa = (typeof InvCalc !== 'undefined' && InvCalc.recordStamp) ? InvCalc.recordStamp(a) : (a.date || '');
                const sb = (typeof InvCalc !== 'undefined' && InvCalc.recordStamp) ? InvCalc.recordStamp(b) : (b.date || '');
                return String(sb).localeCompare(String(sa));
            });
        for (let i = 0; i < inbounds.length; i++) {
            const r = inbounds[i];
            if (r.inspDate) return r.inspDate;
            try {
                if (r.sourceInspectionId) {
                    const insp = Storage.getById(DB.STORES.PAINT_INCOMING_INSPECTIONS, r.sourceInspectionId);
                    if (insp && insp.date) return insp.date;
                }
            } catch (e) { /* ignore */ }
        }
        return '';
    }

    /** 도료명 정규화 — 수입검사 paintName ↔ 마스터 name 매칭 */
    function _normPaintName(name) {
        return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
    }

    /** 제조 LOT(YYMMDD) 여부 — 유효한 날짜 형식만 인정 */
    /** 제조 LOT 형식 오류(YYMMDD 아님) 표시/차단 — 리스트업 출고 드롭다운·저장 공통 */
    function _invalidProdLotBadge() {
        return `<span title="제조 LOT은 제조일자 6자리(YYMMDD) 형식이어야 합니다. 배합실 도료재고의 '조정'으로 올바른 LOT로 옮겨 주세요." style="margin-left:4px;background:#dc2626;color:#fff;font-size:0.6rem;font-weight:700;padding:1px 5px;border-radius:999px;white-space:nowrap;">수정 필요</span>`;
    }

    function _toastInvalidProdLot(prodLot) {
        UIUtils.toast(`제조 LOT "${prodLot}"은(는) YYMMDD 형식이 아니어서 출고할 수 없습니다. 배합실 도료재고의 '조정'으로 올바른 LOT로 정정한 뒤 출고하세요.`, 'error');
    }

    function _isPaintProdLot(value) {
        const s = String(value || '').trim();
        if (!/^\d{6}$/.test(s)) return false;
        const yy = 2000 + parseInt(s.slice(0, 2), 10);
        const mm = parseInt(s.slice(2, 4), 10);
        const dd = parseInt(s.slice(4, 6), 10);
        if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return false;
        const d = new Date(yy, mm - 1, dd);
        return d.getFullYear() === yy && d.getMonth() === mm - 1 && d.getDate() === dd;
    }

    function _prodLotFromMfgDate(mfgDate) {
        const iso = _toIsoDate(mfgDate);
        const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
        return m ? (m[1].slice(2) + m[2] + m[3]) : '';
    }

    /**
     * 제조 LOT(prodLot=YYMMDD) / 제조사 표기 LOT(lotNo) 표시 분리.
     * 과거 데이터에서 lotNo만 있거나 둘이 뒤섞인 경우에도 컬럼을 바로잡는다.
     */
    function _normalizeLotDisplayFields(meta, balanceKey) {
        meta = meta || {};
        let prodLot = String(meta.prodLot || '').trim();
        let lotNo = String(meta.lotNo || '').trim();
        const key = String(balanceKey || '').trim();
        const mfgDate = _toIsoDate(meta.mfgDate) || '';
        const fromMfg = _prodLotFromMfgDate(mfgDate);

        // 비-YYMMDD 값이 prodLot에 들어 있으면 제조사 LOT로 이동
        if (prodLot && !_isPaintProdLot(prodLot)) {
            if (!lotNo) lotNo = prodLot;
            prodLot = '';
        }

        if (!prodLot && fromMfg) prodLot = fromMfg;
        if (!prodLot && _isPaintProdLot(key)) prodLot = key;
        if (!prodLot && _isPaintProdLot(lotNo)) {
            prodLot = lotNo;
        }

        // 잔고 키가 제조사 LOT(비 YYMMDD)인 경우
        if (key && key !== '무표기' && !_isPaintProdLot(key)) {
            if (!lotNo) lotNo = key;
        }

        // 제조 LOT와 동일하면 제조사 표기 칸은 비움(중복 표기 오류 방지)
        if (lotNo && prodLot && lotNo === prodLot) lotNo = '';

        return {
            prodLot: prodLot,
            lotNo: lotNo,
            mfgDate: mfgDate,
            expDate: _toIsoDate(meta.expDate) || meta.expDate || ''
        };
    }

    /** LOT의 유효기한 — 입고 기록 → 연결된 수입검사 순으로 조회. 없으면 ''. */
    function _lotExpDate(matId, lotKey) {
        const key = String(lotKey || '').trim();
        if (!matId || !key) return '';
        const recs = (Storage.getAll(STORE) || []).filter(function(r) {
            return r && r.materialId === matId && String(r.prodLot || r.lotNo || '').trim() === key;
        });
        let exp = '';
        recs.forEach(function(r) {
            const e = _toIsoDate(r.expDate) || '';
            if (e && (!exp || e < exp)) exp = e;
        });
        if (exp) return exp;
        const mat = (Storage.getAll(MATERIALS_STORE) || []).find(function(m) { return m.id === matId; });
        const ref = recs.find(function(r) { return r.type !== '출고'; }) || recs[0] || {};
        const inspId = ref.sourceInspectionId
            || _findLinkedPaintInspectionId(matId, ref.prodLot || key, ref.lotNo || key, mat, ref.mfgDate);
        const insp = inspId ? Storage.getById(DB.STORES.PAINT_INCOMING_INSPECTIONS, inspId) : null;
        return insp ? (_toIsoDate(insp.expDate) || '') : '';
    }

    function _todayIso() {
        return (UIUtils.today && UIUtils.today()) || new Date().toISOString().slice(0, 10);
    }

    // ── 만료 LOT 특채·승인 요청 저장소 ────────────────────────────────────
    // 재고 원장(입고 기록)은 수정하면 안 된다 — 날짜에 시각이 없는 입고 기록은 InvCalc가
    // updatedAt으로 정렬 시각을 잡아, 수정 순간 기존 출고보다 뒤로 밀려 출고 차감이 빠지고 재고가 늘어난다.
    // 그래서 특채 승인·요청은 별도 설정 문서에 'materialId|LOT' 키로 보관한다.
    const CONCESSION_DOC_KEY = 'paint_expiry_concessions_v1';
    let _concessionDoc = {};      // { 'matId|lot': { concession, history: [], request } }
    let _concessionLoaded = false;
    let _concessionLoading = null;

    function _concessionKey(matId, lotKey) { return matId + '|' + String(lotKey || '').trim(); }
    function _normConcessionDoc(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }

    function _loadConcessions() {
        if (_concessionLoaded) return Promise.resolve(_concessionDoc);
        if (_concessionLoading) return _concessionLoading;
        _concessionLoading = Storage.getConfigDoc(CONCESSION_DOC_KEY)
            .then(function(v) { _concessionDoc = _normConcessionDoc(v); })
            .catch(function(e) { console.warn('[PaintInventory] 특채 정보 로드 실패:', e); })
            .then(function() { _concessionLoaded = true; _concessionLoading = null; return _concessionDoc; });
        return _concessionLoading;
    }

    /** 저장 직전 서버 최신본을 받아 한 LOT 항목만 고쳐 다시 쓴다 (다른 기기의 변경 보존). */
    async function _updateConcessionEntry(matId, lotKey, mutate) {
        const doc = Object.assign({}, _normConcessionDoc(await Storage.getConfigDoc(CONCESSION_DOC_KEY)));
        const k = _concessionKey(matId, lotKey);
        // 첫 저장이면 예전 버전이 입고 기록에 남긴 승인·요청을 이어받는다
        const legacy = doc[k] ? {} : {
            concession: _ledgerLatest(matId, lotKey, 'expiryConcession', 'approvedAt'),
            request: _ledgerLatest(matId, lotKey, 'expiryConcessionRequest', 'requestedAt')
        };
        const entry = Object.assign({ history: legacy.concession ? [legacy.concession] : [] }, legacy, doc[k] || {});
        mutate(entry);
        doc[k] = entry;
        await Storage.setConfigDoc(CONCESSION_DOC_KEY, doc);
        _concessionDoc = doc;
        _concessionLoaded = true;
        return entry;
    }

    /** 예전 버전이 LOT 입고 기록에 남긴 특채 필드 중 가장 최근 값 (읽기 전용) */
    function _ledgerLatest(matId, lotKey, field, stampField) {
        const key = String(lotKey || '').trim();
        let best = null;
        (Storage.getAll(STORE) || []).forEach(function(r) {
            if (!r || r.type === '출고' || r.materialId !== matId) return;
            if (String(r.prodLot || r.lotNo || '').trim() !== key) return;
            const v = r[field];
            if (v && (!best || String(v[stampField] || '') > String(best[stampField] || ''))) best = v;
        });
        return best;
    }

    /** 만료 LOT 특채(조건부 사용 승인) — 가장 최근 승인. 없으면 null.
     *  (예전 버전이 입고 기록에 남긴 expiryConcession 은 설정 문서에 항목이 없을 때만 읽는다) */
    function _lotConcession(matId, lotKey) {
        const key = String(lotKey || '').trim();
        if (!matId || !key) return null;
        const entry = _concessionDoc[_concessionKey(matId, key)];
        if (entry && entry.concession) return entry.concession;
        let best = null;
        (Storage.getAll(STORE) || []).forEach(function(r) {
            if (!r || r.type === '출고' || r.materialId !== matId) return;
            if (String(r.prodLot || r.lotNo || '').trim() !== key) return;
            const c = r.expiryConcession;
            if (c && c.until && (!best || String(c.approvedAt || '') > String(best.approvedAt || ''))) best = c;
        });
        return best;
    }

    /** 특채 승인이 오늘 기준 유효하면 승인 정보, 아니면 null */
    function _activeConcession(matId, lotKey) {
        const c = _lotConcession(matId, lotKey);
        return c && String(c.until) >= _todayIso() ? c : null;
    }

    /** 유효기한이 지난 LOT이면 만료일(YYYY-MM-DD), 아니면 ''. 만료 도료는 배합실로 출고할 수 없다(유효한 특채 승인 시 허용). */
    function _expiredLotDate(matId, lotKey) {
        const exp = _lotExpDate(matId, lotKey);
        if (!exp) return '';
        if (exp >= _todayIso()) return '';
        return _activeConcession(matId, lotKey) ? '' : exp;
    }

    function _toastExpiredBlocked(lotKey, exp) {
        UIUtils.toast(`유효기한이 만료된 LOT(${lotKey}, 만료일 ${exp})은 배합실로 출고할 수 없습니다. 도료 상세의 보관 LOT 표에서 [폐기] 또는 [특채]로 처리하세요.`, 'error');
    }

    /** LOT 키에 연결된 수입검사 ID — 입고 스탬프 → LOT/제조일 매칭 */
    function _findLinkedPaintInspectionId(matId, prodLot, lotNo, mat, mfgDate) {
        const lotKeys = [prodLot, lotNo].map(function(v) { return String(v || '').trim(); }).filter(Boolean);
        const mfgIso = _toIsoDate(mfgDate) || '';
        const prodFromMfg = _prodLotFromMfgDate(mfgIso);
        if (prodFromMfg && lotKeys.indexOf(prodFromMfg) < 0) lotKeys.push(prodFromMfg);

        const inbounds = (Storage.getAll(STORE) || [])
            .filter(function(r) {
                if (!r || r.type === '출고' || r.materialId !== matId) return false;
                if (!r.sourceInspectionId) return false;
                const rk = String(r.prodLot || r.lotNo || '').trim();
                const rLot = String(r.lotNo || '').trim();
                const rMfg = _toIsoDate(r.mfgDate) || '';
                if (!lotKeys.length && !mfgIso) return true;
                if (lotKeys.indexOf(rk) >= 0 || lotKeys.indexOf(rLot) >= 0) return true;
                if (mfgIso && rMfg && mfgIso === rMfg) return true;
                return false;
            })
            .sort(function(a, b) {
                return String(b.date || '').localeCompare(String(a.date || ''));
            });
        if (inbounds.length && inbounds[0].sourceInspectionId) return String(inbounds[0].sourceInspectionId);

        const paintName = mat ? mat.name : '';
        const supplier = mat ? (mat.supplier || '') : '';
        if (!paintName) return '';
        const nameKey = _normPaintName(paintName);
        const inspections = (Storage.getAll(DB.STORES.PAINT_INCOMING_INSPECTIONS) || [])
            .filter(function(insp) {
                if (_normPaintName(insp.paintName) !== nameKey) return false;
                if (supplier && insp.supplier && String(insp.supplier).trim() !== String(supplier).trim()) return false;
                const inspLot = String(insp.lotNo || '').trim();
                const inspMfg = _toIsoDate(insp.mfgDate) || '';
                const inspProd = _prodLotFromMfgDate(inspMfg);
                if (!lotKeys.length && !mfgIso) return true;
                if (inspLot && lotKeys.indexOf(inspLot) >= 0) return true;
                if (inspProd && lotKeys.indexOf(inspProd) >= 0) return true;
                if (mfgIso && inspMfg && mfgIso === inspMfg) return true;
                return false;
            })
            .sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
        return inspections[0] ? String(inspections[0].id) : '';
    }

    function openLinkedPaintInspection(inspId) {
        const id = String(inspId || '').trim();
        if (!id) {
            UIUtils.toast('연결된 도료 수입검사가 없습니다.', 'warning');
            return;
        }
        if (typeof PaintIncomingInspectionModule === 'undefined' || typeof PaintIncomingInspectionModule.view !== 'function') {
            UIUtils.toast('도료 수입검사 모듈을 불러올 수 없습니다.', 'error');
            return;
        }
        const insp = Storage.getById(DB.STORES.PAINT_INCOMING_INSPECTIONS, id);
        if (!insp) {
            UIUtils.toast('도료 수입검사 기록을 찾을 수 없습니다.', 'error');
            return;
        }
        // 상세 팝업이 이미 열린 상태면 자식 모달로 검사 상세를 연다
        if (typeof UIUtils.isPrimaryModalOpen === 'function' && UIUtils.isPrimaryModalOpen()
            && typeof UIUtils.showChildModal === 'function') {
            // view()는 showModal을 쓰므로, 직접 열기 전에 안내만 — view가 기본 모달을 교체하면 상세가 닫힘.
            // 따라서 asChild 경로에서는 view 대신 간단한 링크용 래퍼를 쓴다.
            PaintIncomingInspectionModule.view(id);
            return;
        }
        PaintIncomingInspectionModule.view(id);
    }

    function _inspDateLinkHtml(inspDate, inspId) {
        const dateHtml = inspDate ? _fmtDateCell(inspDate) : '<span style="color:var(--text-muted);">-</span>';
        if (!inspId) return dateHtml;
        const escId = String(inspId).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        return `<a href="javascript:void(0)"
            onclick="event.preventDefault();event.stopPropagation();PaintInventoryModule.openLinkedPaintInspection('${escId}')"
            style="color:var(--accent-blue);text-decoration:underline;cursor:pointer;display:inline-block;"
            title="도료 수입검사 보기">${dateHtml}
            <span style="font-size:0.72rem;font-weight:600;margin-left:4px;white-space:nowrap;">보기</span>
        </a>`;
    }

    /**
     * 도료 수입검사 이력 — 현재 보관 중인 LOT에 연결된 검사·입고만 표시
     * (소진·대기·타 LOT 검사는 제외)
     */
    function _buildPaintInspHistorySection(mat, matId, records, activeLots) {
        const paintName = mat ? mat.name : '';
        if (!paintName) return '';
        const nameKey = _normPaintName(paintName);
        const supplier = mat ? String(mat.supplier || '').trim() : '';
        activeLots = Array.isArray(activeLots) ? activeLots : [];

        const activeKeys = new Set();
        const activeInspIds = new Set();
        activeLots.forEach(function(l) {
            [l.prodLot, l.lotNo].forEach(function(k) {
                const s = String(k || '').trim();
                if (s && s !== '무표기') activeKeys.add(s);
            });
            const fromMfg = _prodLotFromMfgDate(l.mfgDate);
            if (fromMfg) activeKeys.add(fromMfg);
            if (l.sourceInspectionId) activeInspIds.add(String(l.sourceInspectionId));
        });

        // 현재 보관 LOT에 속하는 입고 원장 (검사 ID 승계용)
        const linkedById = {};
        const inboundInspIds = new Set();
        (records || []).forEach(function(r) {
            if (!r || r.type === '출고' || r.materialId !== matId) return;
            const rk = String(r.prodLot || r.lotNo || '').trim();
            const rLot = String(r.lotNo || '').trim();
            const rProd = String(r.prodLot || '').trim();
            const rMfgProd = _prodLotFromMfgDate(r.mfgDate);
            const onActiveLot = (rk && activeKeys.has(rk))
                || (rLot && activeKeys.has(rLot))
                || (rProd && activeKeys.has(rProd))
                || (rMfgProd && activeKeys.has(rMfgProd));
            if (!onActiveLot && !(r.sourceInspectionId && activeInspIds.has(String(r.sourceInspectionId)))) {
                return;
            }
            if (r.sourceInspectionId) {
                const sid = String(r.sourceInspectionId);
                inboundInspIds.add(sid);
                if (!linkedById[sid]) linkedById[sid] = r;
            }
        });

        function _inspOnActiveLot(insp) {
            if (!insp) return false;
            if (activeInspIds.has(String(insp.id)) || inboundInspIds.has(String(insp.id))) return true;
            const inspLot = String(insp.lotNo || '').trim();
            const inspProd = _prodLotFromMfgDate(insp.mfgDate);
            if (inspLot && activeKeys.has(inspLot)) return true;
            if (inspProd && activeKeys.has(inspProd)) return true;
            return false;
        }

        let inspections = [];
        if (activeKeys.size || activeInspIds.size || inboundInspIds.size) {
            inspections = (Storage.getAll(DB.STORES.PAINT_INCOMING_INSPECTIONS) || [])
                .filter(function(insp) {
                    if (_normPaintName(insp.paintName) !== nameKey) return false;
                    if (supplier && insp.supplier && String(insp.supplier).trim() !== supplier) return false;
                    return _inspOnActiveLot(insp);
                })
                .sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
        }

        const emptyHint = !activeLots.length
            ? '현재 보관 중인 LOT이 없어 표시할 수입검사 이력이 없습니다.'
            : '현재 보관 LOT에 연결된 수입검사 이력이 없습니다.';

        if (!inspections.length) {
            return `
            <div style="margin-top:16px;">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-blue);">fact_check</span>
                    <strong style="font-size:0.9rem;">도료 수입검사 이력</strong>
                    <span style="font-size:0.75rem;color:var(--text-muted);">0건 · 현재 보관 LOT</span>
                </div>
                <div style="padding:14px;text-align:center;color:var(--text-muted);font-size:0.82rem;
                            background:var(--bg-secondary);border-radius:8px;border:1px solid var(--border-color);">
                    ${emptyHint}
                </div>
            </div>`;
        }

        const rows = inspections.map(function(insp) {
            const verdict = insp.verdict || '-';
            const verdictLabel = _isShortUse(verdict) ? SHORT_USE : verdict;
            const vColor = verdict === '합격' ? 'var(--accent-green)'
                : _isShortUse(verdict) ? 'var(--accent-orange,#f59e0b)'
                : verdict === '불합격' ? 'var(--accent-red)' : 'var(--text-muted)';
            const linked = linkedById[String(insp.id)] || null;
            const whStatus = insp.warehouseStatus === '입고완료' || linked
                ? '<span style="color:var(--accent-green);font-weight:700;white-space:nowrap;">창고입고</span>'
                : '<span style="color:var(--text-muted);white-space:nowrap;">대기</span>';
            const escId = String(insp.id || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            // 제조 LOT(YYMMDD)도 함께 표기 — 현재 보관 LOT과 대조하기 쉽게
            const inspProd = _prodLotFromMfgDate(insp.mfgDate);
            const lotLabel = insp.lotNo
                ? _escapeHtml(insp.lotNo) + (inspProd ? ' <span style="color:var(--text-muted);font-weight:500;font-size:0.75rem;">/ ' + _escapeHtml(inspProd) + '</span>' : '')
                : _escapeHtml(inspProd || '-');
            return `<tr style="cursor:pointer;" onclick="PaintInventoryModule.openLinkedPaintInspection('${escId}')"
                        onmouseover="this.style.background='rgba(37,99,235,0.05)'" onmouseout="this.style.background=''"
                        title="수입검사 상세 보기">
                <td style="white-space:nowrap;">${_fmtDateCell(insp.date)}</td>
                <td style="white-space:nowrap;">${_escapeHtml(insp.inspector || '-')}</td>
                <td style="font-family:monospace;font-weight:700;white-space:nowrap;">${lotLabel}</td>
                <td style="text-align:right;white-space:nowrap;">${UIUtils.formatNumber(insp.incomingQty || 0)}</td>
                <td style="white-space:nowrap;">${_escapeHtml(insp.mfgDate || '-')}</td>
                <td style="white-space:nowrap;">${_escapeHtml(insp.expDate || '-')}</td>
                <td style="white-space:nowrap;font-weight:700;color:${vColor};">${_escapeHtml(verdictLabel)}</td>
                <td style="white-space:nowrap;">${whStatus}</td>
                <td style="text-align:center;white-space:nowrap;">
                    <span style="font-size:0.72rem;color:var(--accent-blue);font-weight:600;">보기</span>
                </td>
            </tr>`;
        }).join('');

        return `
            <div style="margin-top:16px;">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-blue);">fact_check</span>
                    <strong style="font-size:0.9rem;">도료 수입검사 이력</strong>
                    <span style="font-size:0.75rem;color:var(--text-muted);">${inspections.length}건 · 현재 보관 LOT 기준</span>
                </div>
                <div class="data-table-wrapper" style="overflow-x:auto;border:1px solid var(--border-color);border-radius:8px;">
                    <table class="data-table data-table--content" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;">
                        <thead>
                            <tr>
                                <th style="white-space:nowrap;padding:8px 10px;">검사일</th>
                                <th style="white-space:nowrap;padding:8px 10px;">검사자</th>
                                <th style="white-space:nowrap;padding:8px 10px;">제조사 LOT</th>
                                <th style="text-align:right;white-space:nowrap;padding:8px 10px;">수량</th>
                                <th style="white-space:nowrap;padding:8px 10px;">제조일</th>
                                <th style="white-space:nowrap;padding:8px 10px;">유효기한</th>
                                <th style="white-space:nowrap;padding:8px 10px;">판정</th>
                                <th style="white-space:nowrap;padding:8px 10px;">창고</th>
                                <th style="white-space:nowrap;padding:8px 10px;"></th>
                            </tr>
                        </thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </div>`;
    }

    function _outWorkerName(d) {
        if (!d) return '-';
        return String(d.issuedBy || d.processedBy || '').trim() || '-';
    }

    function _buildTxRow(d, materials, isIn) {
        const typeBadge = d.type === '출고' ? 'danger' : 'success';
        const mat = materials.find(m => m.id === d.materialId);
        const path = isIn ? _paintInvRoute(d) : null;
        const mName = mat ? mat.name : '-';
        const mPackUnit = mat ? (mat.packUnit ? mat.packUnit + ' KG' : '-') : '-';
        const mSupplier = mat ? (mat.supplier || '-') : '-';
        const lotDates = _resolveLotDates(d, mat);
        const inspDate = _resolveInspDate(d);

        let remainHtml = '-';
        if (lotDates.expDate) {
            const today = new Date(); today.setHours(0, 0, 0, 0);
            const exp = new Date(lotDates.expDate); exp.setHours(0, 0, 0, 0);
            const diffDays = Math.round((exp - today) / 86400000);
            if (diffDays < 0) {
                remainHtml = `<span style="color:var(--accent-red);font-weight:700;">만료 (${Math.abs(diffDays)}일 경과)</span>`;
            } else if (diffDays === 0) {
                remainHtml = `<span style="color:var(--accent-red);font-weight:700;">오늘 만료</span>`;
            } else if (diffDays <= 30) {
                remainHtml = `<span style="color:var(--accent-orange,#f59e0b);font-weight:700;">${diffDays}일 남음</span>`;
            } else {
                remainHtml = `<span style="color:var(--accent-green);">${diffDays}일 남음</span>`;
            }
        }

        return `
            <tr>
                <td style="line-height:1.3;white-space:nowrap;">${_fmtRecordDateCell(d)}</td>
                <td style="line-height:1.3;white-space:nowrap;">${_fmtDateCell(inspDate)}</td>
                <td style="white-space:nowrap;">${mSupplier}</td>
                <td style="white-space:nowrap;"><strong>${mName}</strong></td>
                <td style="white-space:nowrap;">${mPackUnit}</td>
                <td style="text-align:right;white-space:nowrap;">${UIUtils.formatNumber(d.quantity)}</td>
                <td style="font-family:monospace;color:var(--text-secondary);white-space:nowrap;">${d.prodLot || '-'}</td>
                <td style="font-size:0.82rem;white-space:nowrap;">${lotDates.mfgDate || '-'}</td>
                <td style="font-size:0.82rem;white-space:nowrap;">${lotDates.expDate || '-'}</td>
                <td style="font-size:0.82rem;white-space:nowrap;">${remainHtml}</td>
                <td style="white-space:nowrap;">${UIUtils.badge(d.type || '입고', typeBadge)}</td>
                ${isIn ? `<td style="white-space:nowrap;">
                    <span style="font-size:0.75rem;font-weight:700;padding:2px 8px;border-radius:999px;
                        border:1px solid ${path.color}44;background:${path.color}12;color:${path.color};">${path.label}</span>
                </td>` : `<td style="white-space:nowrap;">${_outWorkerName(d)}</td>`}
                <td style="white-space:nowrap;">
                    <button class="btn btn-sm btn-outline" onclick="PaintInventoryModule.edit('${d.id}')">수정</button>
                    ${_isAdminUser() ? `<button onclick="PaintInventoryModule.remove('${d.id}')"
                        title="관리자 이력 삭제"
                        style="margin-left:6px;padding:2px 6px;font-size:0.72rem;border:1px solid var(--border-color);border-radius:4px;background:transparent;color:var(--text-muted);opacity:0.35;cursor:pointer;transition:opacity 0.2s;"
                        onmouseenter="this.style.opacity='1';this.style.color='var(--accent-red)';this.style.borderColor='var(--accent-red)';"
                        onmouseleave="this.style.opacity='0.35';this.style.color='var(--text-muted)';this.style.borderColor='var(--border-color)';">
                        <span class="material-symbols-outlined" style="font-size:13px;vertical-align:middle;">delete</span>
                    </button>` : ''}
                </td>
            </tr>`;
    }

    function _renderHistoryTable(tab) {
        const isIn = tab === 'incoming';
        const suffix = isIn ? 'In' : 'Out';
        const emptyMsg = isIn ? '입고 이력이 없습니다.' : '출고 이력이 없습니다.';
        const tbody = document.getElementById('paintInvTableBody' + suffix);
        const paginationEl = document.getElementById('paintInvPagination' + suffix);
        if (!tbody) return;

        const materials = Storage.getAll(MATERIALS_STORE);
        let arr = (Storage.getAll(STORE) || []).filter(function (d) {
            return isIn ? d.type !== '출고' : d.type === '출고';
        });
        const filter = _historyFilters[tab] || {};
        const materialsById = {};
        (Storage.getAll(MATERIALS_STORE) || []).forEach(function (m) {
            if (m && m.id) materialsById[m.id] = m;
        });
        arr = arr.filter(function (d) {
            const date = _recordDateIso(d);
            const mat = materialsById[d.materialId] || {};
            if (filter.from && (!date || date < filter.from)) return false;
            if (filter.to && (!date || date > filter.to)) return false;
            if (filter.manufacturer && String(mat.manufacturer || '').trim() !== filter.manufacturer) return false;
            if (filter.supplier && String(mat.supplier || '').trim() !== filter.supplier) return false;
            if (filter.materialName && String(mat.name || '').trim() !== filter.materialName) return false;
            return true;
        });
        arr.sort(function (a, b) {
            const sa = (typeof InvCalc !== 'undefined' && InvCalc.recordStamp) ? InvCalc.recordStamp(a) : (a.date || '');
            const sb = (typeof InvCalc !== 'undefined' && InvCalc.recordStamp) ? InvCalc.recordStamp(b) : (b.date || '');
            return String(sb).localeCompare(String(sa));
        });

        let page = isIn ? _pageIn : _pageOut;
        let pageSize = isIn ? _pageSizeIn : _pageSizeOut;
        const total = arr.length;
        const totalQty = arr.reduce(function (sum, d) {
            return sum + (Number(d.quantity) || 0);
        }, 0);
        const summary = document.getElementById('paintInvFilterSummary' + suffix);
        if (summary) {
            const qtyLabel = isIn ? '총 입고 수량' : '총 출고 수량';
            summary.textContent = `${_filterSummary(tab)}${_filterSummary(tab) ? ' · ' : ''}${qtyLabel}: ${UIUtils.formatNumber(totalQty)}캔 · ${total}건`;
        }
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const safePage = Math.min(Math.max(1, page), totalPages);
        if (isIn) _pageIn = safePage;
        else _pageOut = safePage;

        if (total === 0) {
            tbody.innerHTML = `<tr><td colspan="13" style="text-align:center;padding:40px;color:var(--text-muted);">${emptyMsg}</td></tr>`;
            if (paginationEl) paginationEl.innerHTML = '';
            return;
        }

        const data = arr.slice((safePage - 1) * pageSize, safePage * pageSize);
        tbody.innerHTML = data.map(function (d) { return _buildTxRow(d, materials, isIn); }).join('');

        if (paginationEl) {
            UIUtils.renderPagination(paginationEl, {
                total: total,
                page: safePage,
                pageSize: pageSize,
                id: 'paintInv' + suffix,
                pageSizes: [20, 50, 100, 200],
                onChange: function (newPage, newPageSize) {
                    if (isIn) {
                        _pageIn = newPage;
                        _pageSizeIn = newPageSize;
                    } else {
                        _pageOut = newPage;
                        _pageSizeOut = newPageSize;
                    }
                    _renderHistoryTable(tab);
                }
            });
        }
    }

    function _switchTab(tab) {
        // 도료 소요 계획 페이지에서 여는 소요계획 탭은 그 페이지 권한을 따른다
        const fromDemandPage = tab === 'demand' && typeof Router !== 'undefined' && Router.getCurrentPage && Router.getCurrentPage() === 'paint-demand-plan';
        if (!fromDemandPage) tab = AuthModule.guardTab('paint-inventory', tab);
        _activeTab = tab;
        ['stock', 'incoming', 'outgoing', 'demand'].forEach(function (t) {
            const panelEl = document.getElementById('paintTab' + t.charAt(0).toUpperCase() + t.slice(1));
            if (panelEl) panelEl.style.display = t === tab ? '' : 'none';
        });
        document.querySelectorAll('.paint-tab-btn').forEach(function (btn) {
            const isActive = btn.dataset.tab === tab;
            btn.style.border = isActive ? '2px solid var(--accent-blue)' : '1.5px solid var(--border-color)';
            const iconBox = btn.querySelector('span[style*="border-radius:10px"]');
            const icon = btn.querySelector('.material-symbols-outlined');
            if (iconBox) iconBox.style.background = isActive ? 'var(--accent-blue)' : 'var(--bg-secondary)';
            if (icon) icon.style.color = isActive ? '#fff' : 'var(--text-muted)';
        });
        if (tab === 'incoming') _renderHistoryTable('incoming');
        if (tab === 'outgoing') _renderHistoryTable('outgoing');
        if (tab === 'demand') {
            const el = document.getElementById('paintTabDemand');
            if (el && typeof PaintDemandPlanModule !== 'undefined') {
                PaintDemandPlanModule.render(el, { embedded: true });
            }
        }
    }

    function render(container) {
        const firstTab = AuthModule.guardTab('paint-inventory', 'stock');
        _showAsPaint = false;
        _loadConcessions();
        const actionCards = `
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-left:auto;">
                ${ProdAppleMenu.card({ label: '도료입고', subtitle: '도료 자재 입고', icon: 'move_to_inbox', accent: '#10b981', onClick: 'PaintInventoryModule.openIncomingModal()' })}
                ${ProdAppleMenu.card({ label: '도료 출고', subtitle: '도료 자재 출고', icon: 'outbox', accent: '#f59e0b', onClick: 'PaintInventoryModule.openOutgoingModal()' })}
                ${ProdAppleMenu.card({ label: '온도기준서', subtitle: '보관 온도 관리 기준', icon: 'device_thermostat', accent: '#8b5cf6', onClick: 'PaintInventoryModule.openTemperatureStandard()' })}
                ${ProdAppleMenu.card({ label: '레이아웃', subtitle: '도료 창고 배치도', icon: 'map', accent: '#06b6d4', onClick: "Router.navigate('paint-layout')" })}
            </div>`;

        container.innerHTML = `
            <div class="fade-in-up">
                <div id="paintNavStrip" class="mes-apple-menu-hero" style="padding:16px 20px;margin-bottom:20px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                    ${[
                        { tab:'stock',    icon:'palette',       title:'도료 재고 현황', sub:'공급사별 재고·입고대기', active:true  },
                        { tab:'incoming', icon:'move_to_inbox', title:'입고이력',       sub:'도료 입고 기록',         active:false },
                        { tab:'outgoing', icon:'outbox',        title:'출고 이력',      sub:'도료 출고 기록',         active:false },
                        { tab:'demand',   icon:'calculate',     title:'도료 소요계획',  sub:'영업계획·부족·발주',     active:false }
                    ].filter(m => AuthModule.canAccessTab('paint-inventory', m.tab)).map(m => `
                        <button type="button" class="paint-tab-btn${m.active?' paint-tab-active':''}" data-tab="${m.tab}"
                            onclick="PaintInventoryModule._switchTab('${m.tab}')"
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

                <div id="paintTabStock">
                    <div class="card" style="margin-bottom:20px; border-left:3px solid var(--accent-purple,#8b5cf6);">
                        <div class="card-header" style="display:flex; align-items:center; justify-content:space-between;">
                            <h4 style="display:flex; align-items:center; gap:8px;">
                                <span class="material-symbols-outlined" style="color:var(--accent-purple,#8b5cf6);">move_to_inbox</span>
                                도료 창고 입고 대기품
                                <span style="font-size:0.75rem; color:var(--text-muted); font-weight:400;">(도료 수입 검사 완료품)</span>
                                <span id="paintInspStandbyBadge" style="font-size:0.78rem; background:var(--accent-orange,#f59e0b); color:#fff; padding:2px 8px; border-radius:12px; font-weight:600; display:none;"></span>
                            </h4>
                            <button class="btn btn-sm btn-outline" onclick="PaintInventoryModule.renderPaintInspStandby()">
                                <span class="material-symbols-outlined" style="font-size:1rem;">refresh</span>
                            </button>
                        </div>
                        <div class="card-body" id="paintInspStandbyBody" style="padding:0;"></div>
                    </div>
                    <div class="card" style="margin-bottom:20px; border-left:3px solid var(--accent-red);">
                        <div class="card-header" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
                            <h4 style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                <span class="material-symbols-outlined" style="color:var(--accent-red);">checklist</span>
                                도료 창고 출고 리스트업
                                <span id="paintOutListupBadge" style="font-size:0.78rem; background:var(--accent-red); color:#fff; padding:2px 8px; border-radius:12px; font-weight:600; display:none;"></span>
                            </h4>
                            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                ${(typeof AuthModule !== 'undefined' && AuthModule.incomingInspNotifyAdminButtonHtml)
                                    ? AuthModule.incomingInspNotifyAdminButtonHtml('paint_out', { small: true })
                                    : ''}
                                <input type="date" class="form-input" id="paintOutListupDate" value="${UIUtils.today()}"
                                    style="width:140px;font-size:0.82rem;padding:4px 8px;"
                                    onchange="PaintInventoryModule.onOutgoingListupDateChange()">
                                <button class="btn btn-sm btn-outline" onclick="PaintInventoryModule.renderPaintOutgoingListup()">
                                    <span class="material-symbols-outlined" style="font-size:1rem;">refresh</span>
                                </button>
                            </div>
                        </div>
                        <div class="card-body" id="paintOutListupBody" style="padding:0;"></div>
                    </div>
                    <div class="card" style="margin-bottom:20px;">
                        <div class="card-header" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                            <h4><span class="material-symbols-outlined">palette</span> 공급사별 재고 현황</h4>
                            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                                <label style="display:inline-flex;align-items:center;gap:5px;font-size:0.8rem;color:var(--text-muted);cursor:pointer;white-space:nowrap;">
                                    <input type="checkbox" id="paintShowAsChk" onchange="PaintInventoryModule.toggleAsPaintVisibility(this.checked)" style="width:16px;height:16px;cursor:pointer;">
                                    A/S품 도료 표시
                                </label>
                                <button class="btn btn-sm btn-outline" onclick="PaintInventoryModule.renderSupplierTiles()" title="재고 새로고침">
                                    <span class="material-symbols-outlined" style="font-size:1rem;">refresh</span>
                                </button>
                            </div>
                        </div>
                        <div class="card-body">
                            <div id="paintSupplierTiles" style="display:flex; gap:12px; align-items:flex-start;"></div>
                        </div>
                    </div>
                </div>
                <div id="paintTabIncoming" style="display:none;">
                    ${_historyCard('incoming')}
                </div>
                <div id="paintTabOutgoing" style="display:none;">
                    ${_historyCard('outgoing')}
                </div>
                <div id="paintTabDemand" style="display:none;"></div>
            </div>
        `;
        _activeTab = 'stock';
        renderAuthorBar();
        loadData();
        if (firstTab !== 'stock') _switchTab(firstTab);
        // 딥링크: paint-inventory?tab=demand 또는 별도 라우트에서 탭 지정
        if (container && container.dataset && container.dataset.paintTab === 'demand') {
            setTimeout(function () { _switchTab('demand'); }, 0);
        }
    }

    function _isAsPaintMaterial(material) {
        return ItemType.isAs(material && material.itemType);
    }

    function toggleAsPaintVisibility(checked) {
        _showAsPaint = !!checked;
        renderSupplierTiles();
    }

    // ── 작성 담당자(작성 책임자) 표시 바 ──────────────────────────────
    function _authorAvatar(u, size) {
        const s = size || 24;
        if (u && u.photo) {
            return `<img src="${u.photo}" style="width:${s}px;height:${s}px;border-radius:50%;object-fit:cover;border:1px solid var(--border-color);flex-shrink:0;">`;
        }
        return `<span style="width:${s}px;height:${s}px;border-radius:50%;background:var(--bg-primary);border:1px solid var(--border-color);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;">
                    <span class="material-symbols-outlined" style="font-size:${Math.round(s * 0.7)}px;color:var(--text-muted);">person</span>
                </span>`;
    }

    function _authorChip(u) {
        return `<span style="display:inline-flex;align-items:center;gap:5px;background:var(--bg-primary);border:1px solid var(--border-color);border-radius:999px;padding:2px 10px 2px 3px;">
            ${_authorAvatar(u, 24)}
            <span style="font-size:0.83rem;font-weight:600;color:var(--text-primary);white-space:nowrap;">${_escapeHtml(u.displayName || u.username || '')}</span>
        </span>`;
    }

    async function renderAuthorBar() {
        const el = document.getElementById('topbarCenter');
        if (!el) return;

        let ids = [];
        try { ids = await Storage.getConfigValue(AUTHOR_CONFIG_KEY) || []; } catch (e) { ids = []; }
        if (!Array.isArray(ids)) ids = [];

        const users = (typeof AuthModule !== 'undefined' && AuthModule.getUsers) ? AuthModule.getUsers() : [];
        const selected = ids.map(id => users.find(u => String(u.id) === String(id))).filter(Boolean);

        const chips = selected.length
            ? selected.map(u => _authorChip(u)).join('')
            : `<span style="color:var(--text-muted);font-size:0.85rem;">미지정</span>`;

        const editBtn = _isAdminUser()
            ? `<button class="btn btn-sm btn-outline" onclick="PaintInventoryModule.openAuthorModal()">
                   <span class="material-symbols-outlined" style="font-size:0.95rem;">manage_accounts</span> 담당자 지정
               </button>`
            : '';

        el.innerHTML = `
            <div class="topbar-author-bar">
                <span class="topbar-author-label">
                    <span class="material-symbols-outlined" style="font-size:1.05rem;color:var(--accent-blue);">edit_note</span>작성 담당자
                </span>
                <span style="color:var(--text-muted);">:</span>
                <span class="topbar-author-chips">${chips}</span>
                ${editBtn}
            </div>`;
        el.style.display = 'flex';
    }

    async function openAuthorModal() {
        if (!_isAdminUser()) { UIUtils.toast('작성 담당자 지정은 관리자만 가능합니다.', 'warning'); return; }

        let ids = [];
        try { ids = await Storage.getConfigValue(AUTHOR_CONFIG_KEY) || []; } catch (e) { ids = []; }
        if (!Array.isArray(ids)) ids = [];
        const idSet = new Set(ids.map(String));

        const users = ((typeof AuthModule !== 'undefined' && AuthModule.getUsers) ? AuthModule.getUsers() : [])
            .filter(u => u.active !== false);

        if (!users.length) { UIUtils.toast('등록된 사용자가 없습니다.', 'warning'); return; }

        const rows = users.map(u => `
            <label style="display:flex;align-items:center;gap:10px;padding:7px 10px;border:1px solid var(--border-color);border-radius:8px;cursor:pointer;">
                <input type="checkbox" class="paintAuthorChk" value="${_escapeHtml(String(u.id))}" ${idSet.has(String(u.id)) ? 'checked' : ''} style="width:16px;height:16px;flex-shrink:0;">
                ${_authorAvatar(u, 30)}
                <span style="display:flex;flex-direction:column;line-height:1.2;min-width:0;">
                    <span style="font-weight:600;font-size:0.88rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${_escapeHtml(u.displayName || u.username || '')}</span>
                    <span style="font-size:0.72rem;color:var(--text-muted);">${_escapeHtml(u.username || '')}</span>
                </span>
            </label>`).join('');

        UIUtils.showModal(
            '<span class="material-symbols-outlined" style="vertical-align:middle;color:var(--accent-blue);">manage_accounts</span> 작성 담당자 지정',
            `<p style="font-size:0.82rem;color:var(--text-muted);margin-bottom:10px;">이 페이지의 작성을 책임지는 담당자를 선택하세요. 상단에 이름과 사진이 표시됩니다.</p>
             <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px;max-height:320px;overflow-y:auto;">${rows}</div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="PaintInventoryModule.saveAuthors()">저장</button>`
        );
    }

    async function saveAuthors() {
        if (!_isAdminUser()) { UIUtils.toast('작성 담당자 지정은 관리자만 가능합니다.', 'warning'); return; }
        const ids = [...document.querySelectorAll('.paintAuthorChk:checked')].map(c => c.value);
        try {
            await Storage.setConfigValue(AUTHOR_CONFIG_KEY, ids);
        } catch (e) {
            UIUtils.toast('저장 중 오류가 발생했습니다.', 'error');
            return;
        }
        UIUtils.toast('작성 담당자가 저장되었습니다.', 'success');
        UIUtils.closeModal();
        renderAuthorBar();
    }

    function loadData() {
        // ── 전체 데이터 (통계·재고 카드 계산용) ─────────────────────────
        const allData  = Storage.getAll(STORE);
        const materials = Storage.getAll(MATERIALS_STORE);

        // 품목별 재고 합산 (전체 기준)
        const byMaterial = {};
        allData.forEach(d => {
            const mat = materials.find(m => m.id === d.materialId);
            const key = mat ? (mat.name + ' (' + (mat.color || '-') + ')') : '미분류';
            if (!byMaterial[key]) byMaterial[key] = {
                qty: 0,
                packUnit: mat ? (mat.packUnit || '-') : '-'
            };
            if (d.type === '출고') {
                byMaterial[key].qty -= Number(d.quantity) || 0;
            } else {
                byMaterial[key].qty += Number(d.quantity) || 0;
            }
        });

        let totalStockValue = 0;
        allData.forEach(d => {
            const mat = materials.find(m => m.id === d.materialId);
            const price = Number(mat ? mat.purchasePrice : 0) || 0;
            const qty = Number(d.quantity) || 0;
            const value = qty * price;

            if (d.type === '출고') {
                totalStockValue -= value;
            } else {
                totalStockValue += value;
            }
        });

        const totalStock    = Object.values(byMaterial).reduce((s, v) => s + v.qty, 0);
        const materialCount = Object.keys(byMaterial).length;

        // ★ 입고 대기 섹션 + 공급사 타일은 항상 렌더링
        setTimeout(() => {
            renderPaintInspStandby();
            renderPaintOutgoingListup();
            renderSupplierTiles();
        }, 150);

        if (_activeTab === 'incoming') _renderHistoryTable('incoming');
        else if (_activeTab === 'outgoing') _renderHistoryTable('outgoing');
    }

    // 입·출고 저장 후 서버 재고를 다시 읽고 도료 재고 페이지 전체를 갱신한다.
    // 브라우저 전체 새로고침은 비동기 출고 알림을 중단할 수 있어 SPA 페이지를 재렌더링한다.
    async function _refreshAfterStockChange(listupDate) {
        await Storage.refresh(STORE);
        Router.navigate('paint-inventory');
        if (listupDate) {
            const dateInput = document.getElementById('paintOutListupDate');
            if (dateInput) dateInput.value = listupDate;
            renderPaintOutgoingListup();
        }
    }

    // ── 공급사별 재고 카드 HTML ────────────────────────────────────────
    function _buildSupplierCard(supplier, matItems) {
        const today = new Date(); today.setHours(0, 0, 0, 0);

        const rows = matItems
            .sort((a, b) => (a.paintType || '').localeCompare(b.paintType || '') || a.name.localeCompare(b.name))
            .map(item => {
                // 유효기한 경고 표시
                let expHtml = '';
                if (item.minExpDate) {
                    const exp = new Date(item.minExpDate); exp.setHours(0, 0, 0, 0);
                    const diff = Math.round((exp - today) / 86400000);
                    if (diff < 0) {
                        expHtml = `<span title="유효기한 만료" style="color:var(--accent-red);font-size:0.75rem;font-weight:700;margin-left:4px;">⚠만료</span>`;
                    } else if (diff <= 30) {
                        expHtml = `<span title="${diff}일 남음" style="color:var(--accent-orange,#f59e0b);font-size:0.75rem;font-weight:700;margin-left:4px;">⚠${diff}일</span>`;
                    }
                }
                // 유형 뱃지 (Primer/Color/희석제 등)
                const typeColors = { 'Primer': '#6366f1', 'Color': '#ec4899', '희석제': '#0ea5e9', '경화제': '#f59e0b' };
                const typeBg = typeColors[item.paintType] || '#6b7280';
                const typeBadge = item.paintType
                    ? `<span style="font-size:0.68rem;background:${typeBg};color:#fff;border-radius:3px;padding:1px 5px;margin-right:4px;">${item.paintType}</span>`
                    : '';
                const itRaw = String(item.itemType || '').replace(/품$/, '').trim();
                const itNorm = (itRaw === '개발' || itRaw === '개발용') ? '개발용'
                    : ItemType.isAs(itRaw) ? ItemType.AS
                    : (itRaw === '양산' || itRaw === '양산용') ? '양산' : itRaw;
                const itColors = { '양산': '#059669', '개발용': '#2563eb', 'A/S품': '#d97706', '공용': '#7c3aed' };
                const itColor = itColors[itNorm] || '#9ca3af';
                const _itUsers = ItemType.paintUsers(item.matId);
                const itemTypeBadge = (itNorm
                    ? `<span style="font-size:0.65rem;background:${itColor}18;color:${itColor};border:1px solid ${itColor};border-radius:3px;padding:0 5px;margin-right:4px;font-weight:700;">${itNorm}</span>`
                    : '') + (ItemType.typeMismatch(item.itemType, _itUsers) ? ItemType.mismatchBadge(item.itemType, _itUsers) + ' ' : '');

                // 활성 LOT 인라인 뱃지 (도료명과 같은 행)
                const lotBadges = item.activeLots.map(lot => {
                    const label = lot.prodLot || lot.lotNo || '-';
                    let lotColor = 'var(--text-muted)';
                    let lotBorder = 'var(--border-color)';
                    if (lot.expDate) {
                        const exp = new Date(lot.expDate); exp.setHours(0,0,0,0);
                        const diff = Math.round((exp - today) / 86400000);
                        if (diff < 30) { lotColor = 'var(--accent-red)'; lotBorder = 'var(--accent-red)'; }
                    }
                    return `<span style="font-size:0.68rem; font-family:monospace; background:var(--bg-secondary);
                                border:1px solid ${lotBorder}; border-radius:3px;
                                padding:0 4px; margin-left:4px; color:${lotColor}; white-space:nowrap;">${label}</span>`;
                }).join('');

                return `
                    <tr style="cursor:pointer; border-top:1px solid var(--border-color);"
                        onclick="PaintInventoryModule.showPaintDetail('${item.matId}')"
                        onmouseover="this.style.background='var(--bg-secondary)'"
                        onmouseout="this.style.background=''">
                        <td style="padding:5px 8px; font-size:0.82rem;">
                            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:2px;">
                                ${itemTypeBadge}${typeBadge}<span style="font-weight:600;">${item.name}</span>${expHtml}${lotBadges}
                            </div>
                        </td>
                        <td style="padding:5px 8px; font-size:0.82rem; color:var(--text-muted); text-align:center;">
                            ${item.packUnit ? item.packUnit + 'KG' : '-'}
                        </td>
                        <td style="padding:5px 8px; font-size:0.85rem; font-weight:700; text-align:right;
                                   color:${item.stock > 0 ? 'var(--accent-blue)' : 'var(--accent-red)'};">
                            ${UIUtils.formatNumber(item.stock)}
                        </td>
                    </tr>
                `;
            }).join('');

        const totalStock = matItems.reduce((s, i) => s + i.stock, 0);
        const hasExpWarn = matItems.some(i => i.minExpDate && (() => {
            const d = Math.round((new Date(i.minExpDate) - today) / 86400000);
            return d <= 30;
        })());

        return `
            <div style="border:1px solid var(--border-color); border-radius:6px;
                        overflow:hidden; background:var(--bg-primary); margin-bottom:12px;">
                <div style="background:linear-gradient(135deg,#a78bfa,#7c3aed); padding:7px 10px;
                            display:flex; justify-content:space-between; align-items:center;">
                    <span style="font-weight:700; font-size:0.9rem; color:#fff;">
                        ${hasExpWarn ? '⚠ ' : ''}${supplier}
                    </span>
                    <span style="font-size:0.75rem; color:rgba(255,255,255,0.85); font-weight:600;">
                        ${matItems.length}종
                    </span>
                </div>
                <table style="width:100%; border-collapse:collapse;">
                    <thead>
                        <tr style="background:var(--bg-secondary);">
                            <th style="padding:4px 8px; font-size:0.72rem; color:var(--text-muted); font-weight:500; text-align:left;">도료명 / 제조LOT</th>
                            <th style="padding:4px 8px; font-size:0.72rem; color:var(--text-muted); font-weight:500; text-align:center;">포장</th>
                            <th style="padding:4px 8px; font-size:0.72rem; color:var(--text-muted); font-weight:500; text-align:right;">재고</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
                <div style="padding:5px 8px; background:var(--bg-secondary);
                            border-top:2px solid var(--border-color);
                            display:flex; justify-content:space-between; align-items:center;">
                    <span style="font-size:0.78rem; color:var(--text-muted);">합계</span>
                    <span style="font-size:0.88rem; font-weight:800; color:var(--accent-blue);">
                        ${UIUtils.formatNumber(totalStock)} 개
                    </span>
                </div>
            </div>
        `;
    }

    // ── 공급사별 재고 타일 (Greedy bin-packing) ───────────────────────
    function renderSupplierTiles() {
        const tilesEl = document.getElementById('paintSupplierTiles');
        if (!tilesEl) return;

        const data      = Storage.getAll(STORE);
        const materials = Storage.getAll(MATERIALS_STORE);

        // ── 재료별 재고 + LOT별 잔량 ────────────────────────────────
        // 상세 팝업·입출고 이력과 같은 원장(InvCalc FIFO)으로 계산한다.
        // 단순 입고−출고 합산은 보유분을 넘긴 출고(자동 리셋 대상)까지 빼서
        // 상세(LOT 잔량 2)와 현황(0)이 어긋난다.
        const recordsByMat = {};
        data.forEach(d => {
            if (!d.materialId) return;
            (recordsByMat[d.materialId] = recordsByMat[d.materialId] || []).push(d);
        });

        const matStock = {};  // matId -> { stock, activeLots:[{prodLot,lotNo,qty,expDate}], minExpDate }
        Object.keys(recordsByMat).forEach(mid => {
            const mat = materials.find(m => m.id === mid);
            const records = recordsByMat[mid];
            const balance = InvCalc.lotBalances(_toPaintInvRecords(records));

            // 표시용 LOT 메타(제조 LOT/제조사 LOT/유효기한)는 입고 기록에서 승계
            const lotMeta = {};
            records.forEach(d => {
                const key = String(d.prodLot || d.lotNo || '').trim() || '무표기';
                if (!lotMeta[key]) lotMeta[key] = { prodLot: d.prodLot || '', lotNo: d.lotNo || '', expDate: '' };
                if (d.type !== '출고') {
                    const exp = _resolveLotDates(d, mat).expDate;
                    if (exp && (!lotMeta[key].expDate || exp < lotMeta[key].expDate)) lotMeta[key].expDate = exp;
                }
            });

            const activeLots = balance.lots
                .filter(l => l.lotNo !== InvCalc.UNMATCHED && (Number(l.qty) || 0) > 0)
                .map(l => {
                    const meta = lotMeta[l.lotNo] || {};
                    return {
                        prodLot: meta.prodLot || (l.lotNo === '무표기' ? '' : l.lotNo),
                        lotNo:   meta.lotNo || '',
                        qty:     Number(l.qty) || 0,
                        expDate: meta.expDate || ''
                    };
                })
                .sort((a, b) => (a.prodLot || a.lotNo).localeCompare(b.prodLot || b.lotNo));
            const withExp = activeLots.filter(l => l.expDate);
            matStock[mid] = {
                stock: balance.total,
                activeLots: activeLots,
                minExpDate: withExp.length > 0 ? withExp.map(l => l.expDate).sort()[0] : null
            };
        });

        // ── 공급사별 그룹핑 (도료 마스터 전체, 재고 0 포함) ─────────
        const bySupplier = {};
        materials.filter(mat => _showAsPaint || !_isAsPaintMaterial(mat)).forEach(mat => {
            const ms = matStock[mat.id] || { stock: 0, activeLots: [], minExpDate: null };
            const sup = mat.supplier || '미분류';
            if (!bySupplier[sup]) bySupplier[sup] = [];
            bySupplier[sup].push({
                matId:      mat.id,
                name:       mat.name      || '-',
                paintType:  mat.paintType || mat.type || '',
                itemType:   mat.itemType  || '',
                packUnit:   mat.packUnit  || '',
                stock:      ms.stock,
                activeLots: ms.activeLots || [],
                minExpDate: ms.minExpDate
            });
        });

        const entries = Object.entries(bySupplier);
        if (entries.length === 0) {
            tilesEl.innerHTML = `<p style="color:var(--text-muted); padding:20px;">재고 데이터가 없습니다.</p>`;
            return;
        }

        // 품목 수 내림차순 정렬
        entries.sort(([, a], [, b]) => b.length - a.length || a[0].name.localeCompare(b[0].name));

        // 컬럼 수 결정
        const total = entries.length;
        const COLS = total <= 2 ? total : total <= 6 ? 3 : 4;

        // Greedy bin-packing
        const cols    = Array.from({ length: COLS }, () => []);
        const heights = Array(COLS).fill(0);
        for (const [supplier, items] of entries) {
            const minIdx = heights.indexOf(Math.min(...heights));
            cols[minIdx].push([supplier, items]);
            heights[minIdx] += items.length + 1;
        }

        tilesEl.innerHTML = cols.map(colCards => `
            <div style="flex:1; min-width:0; display:flex; flex-direction:column;">
                ${colCards.map(([supplier, items]) => _buildSupplierCard(supplier, items)).join('')}
            </div>
        `).join('');
    }

    function _paintInvRoute(d) {
        const src = String((d && d.source) || (d && d.memo) || '').trim();
        if (d && d.type === '출고' && d.destination === OUTSOURCING_DEST) {
            return { label: '외주 출고', color: '#0f766e', detail: d.outsourcingName || '외주처' };
        }
        if (d && d.type === '출고') {
            return { label: '도장 출고', color: '#7c3aed', detail: src || '도장 투입' };
        }
        if (d && (d.sourceInspectionId || /수입검사/.test(src))) {
            return { label: '수입검사', color: '#2563eb', detail: src || '도료 수입검사' };
        }
        return { label: '수동입고', color: '#0891b2', detail: src || '수기 등록' };
    }

    function _toPaintInvRecords(records) {
        return (records || []).map(function(d) {
            const lot = d.prodLot || d.lotNo || '';
            const qty = Number(d.quantity) || 0;
            return Object.assign({}, d, {
                lotNo: lot || '무표기',
                lots: lot ? [{ lotNo: lot, qty: qty }] : undefined
            });
        });
    }

    /** 저장용 일시 — 날짜만 있으면 현재 시각을 붙인다. 기존 기록 수정 시 시각은 유지. */
    function _paintInvSaveDate(dateValue, prevDate) {
        const day = InvCalc.normDate(dateValue).day;
        if (!day) return InvCalc.stampFor(dateValue);
        const prev = String(prevDate || '');
        const tm = prev.match(/(\d{2}:\d{2})/);
        if (tm && tm[1] !== '00:00') return day + ' ' + tm[1];
        return InvCalc.stampFor(dateValue);
    }

    function _paintInvSortStamp(a, b) {
        return InvCalc.recordStamp(b).localeCompare(InvCalc.recordStamp(a));
    }

    // ── 도료 품목 상세 팝업 ───────────────────────────────────────────
    function showPaintDetail(matId, opts) {
        opts = opts || {};
        // 특채 정보(설정 문서)를 받은 뒤 그린다 — 받기 전에 그리면 특채 LOT이 만료로 보인다
        if (!_concessionLoaded) { _loadConcessions().then(() => showPaintDetail(matId, opts)); return; }
        // 생산계획 등록 등 기본 모달이 열린 상태에서 열리면 별도 창(asChild)으로 띄워 등록 창을 유지
        // replace:true 는 이력 삭제 후 같은 상세를 다시 그릴 때, 열린 창을 자식 모달로 중첩하지 않기 위함
        const asChild = !opts.replace && !!(opts.asChild || opts.child
            || (typeof UIUtils.isPrimaryModalOpen === 'function' && UIUtils.isPrimaryModalOpen()));
        const materials = Storage.getAll(MATERIALS_STORE);
        const mat = materials.find(m => m.id === matId);
        if (!mat) { UIUtils.toast('도료 정보를 찾을 수 없습니다.', 'error'); return; }

        const canEditStock = _canEditPaintStock() && !asChild;

        const data = Storage.getAll(STORE);
        const records = data
            .filter(d => d.materialId === matId)
            .sort(_paintInvSortStamp);

        // 입출고 이력과 동일 원장(InvCalc FIFO)으로 LOT·총재고를 계산한다.
        // LOT별 단순 합산은 다른 LOT로 표기된 출고가 FIFO로 차감될 때
        // (예: 빈 LOT 출고 → 다른 LOT에서 차감) 보관 LOT(11)와 재고/이력(10)이 어긋난다.
        const invRecords = _toPaintInvRecords(records);
        const balance = InvCalc.lotBalances(invRecords);
        const totalStock = balance.total;

        // 표시용 메타(제조사 LOT, 제조/유효기한, 수입검사)는 원본 입고 기록에서 승계
        const lotMeta = {};
        records.forEach(function(d) {
            const key = String(d.prodLot || d.lotNo || '').trim() || '무표기';
            const lotDates = _resolveLotDates(d, mat);
            if (!lotMeta[key]) {
                lotMeta[key] = {
                    prodLot: d.prodLot || '',
                    lotNo: d.lotNo || '',
                    mfgDate: lotDates.mfgDate || '',
                    expDate: lotDates.expDate || '',
                    inspDate: '',
                    sourceInspectionId: ''
                };
            } else {
                if (d.prodLot && _isPaintProdLot(d.prodLot) && !lotMeta[key].prodLot) {
                    lotMeta[key].prodLot = d.prodLot;
                }
                if (d.lotNo && d.lotNo !== d.prodLot && !lotMeta[key].lotNo) {
                    lotMeta[key].lotNo = d.lotNo;
                }
                if (lotDates.mfgDate && (!lotMeta[key].mfgDate || lotDates.mfgDate < lotMeta[key].mfgDate)) {
                    lotMeta[key].mfgDate = lotDates.mfgDate;
                }
                if (lotDates.expDate && (!lotMeta[key].expDate || lotDates.expDate < lotMeta[key].expDate)) {
                    lotMeta[key].expDate = lotDates.expDate;
                }
            }
            // 입고 건의 수입검사 연동 정보를 LOT에 승계 (출고/보정으로 덮어쓰지 않음)
            if (d.type !== '출고') {
                const inspDate = _resolveInspDate(d);
                if (inspDate && (!lotMeta[key].inspDate || String(inspDate) > String(lotMeta[key].inspDate))) {
                    lotMeta[key].inspDate = inspDate;
                }
                if (d.sourceInspectionId && !lotMeta[key].sourceInspectionId) {
                    lotMeta[key].sourceInspectionId = d.sourceInspectionId;
                }
            }
        });

        const today = new Date(); today.setHours(0, 0, 0, 0);
        const price = Number(mat.purchasePrice || 0);
        const stockValue = totalStock * price;

        // 활성 LOT 행 — InvCalc 잔량 기준 (이력 재생과 동일)
        const activeLots = balance.lots
            .filter(function(l) {
                return l.lotNo !== InvCalc.UNMATCHED && (Number(l.qty) || 0) > 0;
            })
            .map(function(l) {
                const meta = lotMeta[l.lotNo] || {};
                const disp = _normalizeLotDisplayFields(meta, l.lotNo);
                let inspId = meta.sourceInspectionId
                    || _findLinkedPaintInspectionId(matId, disp.prodLot, disp.lotNo, mat, disp.mfgDate);
                let inspDate = meta.inspDate || '';
                let mfgDate = disp.mfgDate;
                let expDate = disp.expDate;
                let lotNo = disp.lotNo;
                let prodLot = disp.prodLot;

                // 수입검사에서 누락된 제조일·유효기한·제조사 LOT·검사일 승계
                if (inspId) {
                    const insp = Storage.getById(DB.STORES.PAINT_INCOMING_INSPECTIONS, inspId);
                    if (insp) {
                        if (!inspDate && insp.date) inspDate = insp.date;
                        if (!mfgDate && insp.mfgDate) mfgDate = _toIsoDate(insp.mfgDate) || insp.mfgDate;
                        if (!expDate && insp.expDate) expDate = _toIsoDate(insp.expDate) || insp.expDate;
                        if (!prodLot) prodLot = _prodLotFromMfgDate(mfgDate || insp.mfgDate);
                        const inspLot = String(insp.lotNo || '').trim();
                        if (inspLot && (!lotNo || lotNo === prodLot)) {
                            // 검사의 제조사 LOT이 제조 LOT(YYMMDD)과 다르면 제조사 표기로 승계
                            if (!_isPaintProdLot(inspLot) || inspLot !== prodLot) {
                                lotNo = (inspLot === prodLot) ? '' : inspLot;
                            }
                        }
                    }
                } else {
                    // 스탬프 없이 검사만 있는 경우 — 제조일/LOT로 재조회
                    inspId = _findLinkedPaintInspectionId(matId, prodLot, lotNo, mat, mfgDate) || '';
                    if (inspId) {
                        const insp = Storage.getById(DB.STORES.PAINT_INCOMING_INSPECTIONS, inspId);
                        if (insp) {
                            inspDate = insp.date || '';
                            if (!mfgDate && insp.mfgDate) mfgDate = _toIsoDate(insp.mfgDate) || insp.mfgDate;
                            if (!expDate && insp.expDate) expDate = _toIsoDate(insp.expDate) || insp.expDate;
                            if (!prodLot) prodLot = _prodLotFromMfgDate(mfgDate || insp.mfgDate);
                            const inspLot = String(insp.lotNo || '').trim();
                            if (inspLot && inspLot !== prodLot) lotNo = lotNo || inspLot;
                        }
                    }
                }

                // 최종 한 번 더 정규화 (검사 승계 후)
                const finalDisp = _normalizeLotDisplayFields({
                    prodLot: prodLot,
                    lotNo: lotNo,
                    mfgDate: mfgDate,
                    expDate: expDate
                }, l.lotNo);

                return {
                    balanceKey: l.lotNo, // 원장 잔량 계산에 쓰이는 실제 LOT 키 (표시용 제조 LOT과 다를 수 있음)
                    prodLot: finalDisp.prodLot,
                    lotNo: finalDisp.lotNo,
                    mfgDate: finalDisp.mfgDate,
                    expDate: finalDisp.expDate,
                    inDate: l.date || '',
                    qty: Number(l.qty) || 0,
                    inspDate: inspDate,
                    sourceInspectionId: inspId || ''
                };
            })
            .sort(function(a, b) {
                return String(a.prodLot || a.lotNo || '').localeCompare(String(b.prodLot || b.lotNo || ''));
            });

        const lotRows = activeLots.length > 0
            ? activeLots.map(l => {
                let expHtml = '-';
                let isExpired = false;
                const concession = _lotConcession(matId, l.balanceKey || l.prodLot);
                const concessionActive = !!(concession && String(concession.until) >= _todayIso());
                if (l.expDate) {
                    const exp = new Date(l.expDate); exp.setHours(0, 0, 0, 0);
                    const diff = Math.round((exp - today) / 86400000);
                    isExpired = diff < 0;
                    const color = diff < 0 ? 'var(--accent-red)' : diff <= 30 ? 'var(--accent-orange,#f59e0b)' : 'var(--accent-green)';
                    expHtml = `<span style="color:${color};font-weight:600;">${l.expDate} (${diff < 0 ? '만료' : diff + '일 남음'})</span>`;
                    if (isExpired && concession) {
                        const cTitle = `특채 승인 ${concession.approvedBy || ''} · ${concession.approvedDate || ''} · ${concession.reason || ''}`.replace(/"/g, '&quot;');
                        expHtml += concessionActive
                            ? `<div title="${cTitle}" style="margin-top:2px;font-size:0.72rem;font-weight:700;color:#c2410c;">특채 ~${concession.until} 사용 가능</div>`
                            : `<div title="${cTitle}" style="margin-top:2px;font-size:0.72rem;color:var(--text-muted);">특채 기한(${concession.until}) 경과</div>`;
                    }
                    const pendingReq = isExpired && !concessionActive ? _lotConcessionRequest(matId, l.balanceKey || l.prodLot) : null;
                    if (pendingReq) {
                        const rTitle = `${pendingReq.requestedBy || ''} · ${pendingReq.reason || ''}`.replace(/"/g, '&quot;');
                        expHtml += `<div title="${rTitle}" style="margin-top:2px;font-size:0.72rem;font-weight:700;color:#d97706;">특채 승인 요청 중 (${String(pendingReq.requestedAt || '').slice(5, 10)})</div>`;
                    }
                }
                const prodLotEsc = (l.prodLot || '').replace(/'/g, "\\'");
                const lotNoEsc   = (l.lotNo   || '').replace(/'/g, "\\'");
                // 출고는 원장 잔량 키(balanceKey)로 등록해야 재고 검증·차감이 맞는다. 화면 표기는 제조 LOT 그대로.
                const outKeyEsc   = String(l.balanceKey || l.prodLot || '').replace(/'/g, "\\'");
                const outLabelEsc = String(l.prodLot || l.lotNo || '').replace(/'/g, "\\'");
                const adjustBtn = canEditStock
                    ? `<button type="button" title="재고 수량 수정"
                            onclick="event.stopPropagation(); PaintInventoryModule._openDetailAdjust('${matId}','${prodLotEsc}','${lotNoEsc}',${l.qty})"
                            style="font-size:0.7rem;border:1px solid var(--border-color);border-radius:4px;padding:2px 6px;margin-right:4px;background:transparent;color:var(--text-secondary);cursor:pointer;white-space:nowrap;">수정</button>`
                    : '';
                const outCol = asChild
                    ? `<td style="text-align:center;padding:4px 8px;white-space:nowrap;color:var(--text-muted);font-size:0.72rem;">조회</td>`
                    : `<td style="text-align:center;padding:4px 8px;white-space:nowrap;">
                            ${isExpired ? `<button type="button" title="유효기한이 만료된 도료 — 폐기 처리"
                                onclick="event.stopPropagation(); PaintInventoryModule._openDetailDispose('${matId}','${outKeyEsc}','${lotNoEsc}',${l.qty},'${outLabelEsc}')"
                                style="font-size:0.7rem;border:1px solid #b91c1c;border-radius:4px;padding:2px 6px;margin-right:4px;background:#b91c1c;color:#fff;font-weight:700;cursor:pointer;white-space:nowrap;">폐기</button>` : ''}${isExpired && !concessionActive ? `<button type="button" title="유효기한이 만료된 도료 — 품질 확인 후 기한을 정해 조건부 사용 승인"
                                onclick="event.stopPropagation(); PaintInventoryModule._openConcessionEntry('${matId}','${outKeyEsc}','${lotNoEsc}',${l.qty},'${outLabelEsc}')"
                                style="font-size:0.7rem;border:1px solid #d97706;border-radius:4px;padding:2px 6px;margin-right:4px;background:#d97706;color:#fff;font-weight:700;cursor:pointer;white-space:nowrap;">특채</button>` : ''}${adjustBtn}<span style="font-size:0.7rem;background:#fee2e2;color:#dc2626;border-radius:4px;padding:2px 6px;white-space:nowrap;">출고</span>
                        </td>`;
                return `
                    <tr${asChild ? '' : ` style="cursor:pointer;" title="클릭하여 출고 목록에 추가"
                        onclick="PaintInventoryModule._openDetailOutgoing('${matId}','${outKeyEsc}','${lotNoEsc}',${l.qty},'${outLabelEsc}')"
                        onmouseover="this.style.background='rgba(239,68,68,0.07)'"
                        onmouseout="this.style.background=''"`}>
                        <td style="white-space:nowrap;font-size:0.8rem;">${l.inDate || '-'}</td>
                        <td style="white-space:nowrap;" onclick="event.stopPropagation();">${_inspDateLinkHtml(l.inspDate, l.sourceInspectionId)}</td>
                        <td style="font-family:monospace;font-weight:700;white-space:nowrap;">${l.prodLot || '-'}</td>
                        <td style="font-family:monospace;color:var(--text-muted);white-space:nowrap;">${l.lotNo || '-'}</td>
                        <td style="text-align:center;white-space:nowrap;">${l.mfgDate || '-'}</td>
                        <td style="white-space:nowrap;">${expHtml}</td>
                        <td style="text-align:right;font-weight:700;color:var(--accent-blue);white-space:nowrap;">${UIUtils.formatNumber(l.qty)}</td>
                        ${outCol}
                    </tr>`;
            }).join('')
            : `<tr><td colspan="8" style="text-align:center;padding:14px;color:var(--text-muted);">재고 없음</td></tr>`;

        // 입출고 이력 (전체 · 최신순 · 기존/현재 수량)
        // 삭제는 관리자 전용 — 오류 출고/중복 등록을 원장에서 지우고 남은 이력으로 재고를 다시 계산한다.
        const showHistoryActions = _isAdminUser();
        const historySection = StockDetailUI.buildInvHistorySection(invRecords, {
            routeFn: _paintInvRoute,
            lotFn: function(d) {
                const p = d.prodLot || '';
                const l = d.lotNo || '';
                if (p && l && p !== l) return p + ' / ' + l;
                return p || l || '무표기';
            },
            whoFn: function(d) {
                // ✓ 작업자(선택 등록)와 로그인 처리자를 함께 남긴다 — 서로 다르면 둘 다 표시.
                const worker = d.type === '입고' ? (d.receivedBy || '') : (d.issuedBy || '');
                const processedBy = d.processedBy || '';
                if (worker && processedBy && worker !== processedBy) return `${worker} (처리: ${processedBy})`;
                return worker || processedBy || '-';
            },
            showActions: showHistoryActions,
            actionHeader: '관리',
            actionHtmlFn: function(d) {
                if (!d || !d.id) return '';
                const safeId = String(d.id).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                return `<button type="button" class="btn btn-sm btn-outline" style="padding:2px 8px;font-size:0.72rem;white-space:nowrap;color:#dc2626;border-color:#fca5a5;"
                    onclick="PaintInventoryModule.deleteInventoryRecord('${safeId}')">삭제</button>`;
            }
        });

        const inspHistorySection = _buildPaintInspHistorySection(mat, matId, records, activeLots);

        const typeColors = { 'Primer': '#6366f1', 'Color': '#ec4899', '희석제': '#0ea5e9', '경화제': '#f59e0b' };
        const typeBg  = typeColors[mat.paintType || mat.type || ''] || '#6b7280';
        const typeBadge = (mat.paintType || mat.type)
            ? `<span style="font-size:0.75rem;background:${typeBg};color:#fff;border-radius:4px;padding:2px 8px;margin-right:6px;">${mat.paintType || mat.type}</span>`
            : '';
        const itRaw = String(mat.itemType || '').replace(/품$/, '').trim();
        const itNorm = (itRaw === '개발' || itRaw === '개발용') ? '개발용'
            : ItemType.isAs(itRaw) ? ItemType.AS
            : (itRaw === '양산' || itRaw === '양산용') ? '양산' : itRaw;
        const itColors = { '양산': '#059669', '개발용': '#2563eb', 'A/S품': '#d97706', '공용': '#7c3aed' };
        const itColor = itColors[itNorm] || '';
        const _itUsers = ItemType.paintUsers(mat.id);
        const itemTypeBadge = (itNorm
            ? `<span style="font-size:0.72rem;background:${itColor}18;color:${itColor};border:1px solid ${itColor};border-radius:4px;padding:2px 8px;margin-right:6px;font-weight:700;">${itNorm}</span>`
            : '') + (ItemType.typeMismatch(mat.itemType, _itUsers) ? ItemType.mismatchBadge(mat.itemType, _itUsers) + ' ' : '');

        const closeBtn = asChild
            ? `<button class="btn btn-secondary" onclick="UIUtils.closeChildModal()">닫기</button>`
            : `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`;
        const openFn = asChild && typeof UIUtils.showChildModal === 'function'
            ? UIUtils.showChildModal
            : UIUtils.showModal;
        openFn(
            `🎨 ${mat.name}`,
            `
            <!-- 기본 정보 -->
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px;padding:12px 14px;
                        background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;">
                <span>${itemTypeBadge}${typeBadge}<strong>${mat.name}</strong></span>
                <span style="color:var(--text-muted);">|</span>
                <span>공급사: <strong>${mat.supplier || '-'}</strong></span>
                <span style="color:var(--text-muted);">|</span>
                <span>포장: <strong>${mat.packUnit ? mat.packUnit + ' KG' : '-'}</strong></span>
                ${price > 0 ? `<span style="color:var(--text-muted);">|</span><span>단가: <strong>${UIUtils.formatNumber(price)}원</strong></span>` : ''}
            </div>
            <!-- 요약 카드 -->
            <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:18px;">
                <div style="flex:1;min-width:110px;background:var(--bg-secondary);border-radius:8px;padding:12px 16px;text-align:center;">
                    <div style="font-size:1.5rem;font-weight:700;color:var(--accent-blue);">${UIUtils.formatNumber(totalStock)}</div>
                    <div style="font-size:0.78rem;color:var(--text-muted);">현재 재고 (개)</div>
                </div>
                <div style="flex:1;min-width:110px;background:var(--bg-secondary);border-radius:8px;padding:12px 16px;text-align:center;">
                    <div style="font-size:1.5rem;font-weight:700;color:var(--accent-purple,#7c3aed);">${activeLots.length}</div>
                    <div style="font-size:0.78rem;color:var(--text-muted);">활성 LOT 수</div>
                </div>
                ${price > 0 ? `
                <div style="flex:1;min-width:110px;background:var(--bg-secondary);border-radius:8px;padding:12px 16px;text-align:center;">
                    <div style="font-size:1.5rem;font-weight:700;color:var(--accent-green);">${UIUtils.formatNumber(stockValue)}</div>
                    <div style="font-size:0.78rem;color:var(--text-muted);">재고 금액 (₩)</div>
                </div>` : ''}
            </div>
            <!-- 활성 LOT 테이블 -->
            ${StockDetailUI.buildLotTableSection({
                title: '현재 보관 LOT',
                headers: asChild
                    ? ['입고일', '수입검사일', '제조 LOT', '제조사 표기 LOT', '제조일자', '유효기한', '현재 수량', '']
                    : ['입고일', '수입검사일', '제조 LOT', '제조사 표기 LOT', '제조일자', '유효기한', '현재 수량', '출고'],
                colSpan: 8,
                qtyColIndex: 6,
                totalQty: totalStock,
                totalLabel: '보관 합계',
                rowsHtml: lotRows
            })}
            ${inspHistorySection}
            ${historySection}
            `,
            closeBtn,
            'lg'
        );
    }

    function _outListupPendingQty(materialId, prodLot) {
        let total = 0;
        _buildOutgoingListupCandidates(_currentListupDate()).forEach(function(r) {
            if (r.materialId === materialId && r.prodLot === prodLot) {
                total += Math.max(1, Number(r.qty) || 1);
            }
        });
        return total;
    }

    function _scrollToOutgoingListup() {
        if (_activeTab !== 'stock') _switchTab('stock');
        setTimeout(function() {
            const body = document.getElementById('paintOutListupBody');
            const card = body && body.closest('.card');
            if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 120);
    }

    function _addToOutgoingListup(opts) {
        const materialId = opts.materialId;
        const prodLot = opts.prodLot || opts.lotNo || '';
        const lotNo = opts.lotNo || prodLot;
        const qty = Math.max(1, parseInt(opts.qty, 10) || 1);
        const mixTarget = opts.mixTarget || '수동 추가';
        const listupDate = opts.listupDate ? String(opts.listupDate).slice(0, 10) : '';
        // 출고처: 기본은 내부 배합실, 외주처 출고면 외주처명 필수
        const destination = opts.destination === OUTSOURCING_DEST ? OUTSOURCING_DEST : '';
        const outsourcingName = destination ? String(opts.outsourcingName || '').trim() : '';

        if (!materialId) { UIUtils.toast('도료를 선택하세요.', 'warning'); return false; }
        if (destination && !outsourcingName) { UIUtils.toast('외주처를 선택하세요.', 'warning'); return false; }
        if (!prodLot) { UIUtils.toast('제조 LOT를 선택하세요.', 'warning'); return false; }
        if (!_isPaintProdLot(prodLot)) { _toastInvalidProdLot(prodLot); return false; }

        const expiredOn = _expiredLotDate(materialId, prodLot);
        if (expiredOn) { _toastExpiredBlocked(prodLot, expiredOn); return false; }

        const avail = _lotAvailableCans(materialId, prodLot);
        const pending = _outListupPendingQty(materialId, prodLot);
        if (pending + qty > avail) {
            UIUtils.toast(
                `재고 부족 — 가용 ${UIUtils.formatNumber(avail)}캔, 목록 대기 ${UIUtils.formatNumber(pending)}캔, 요청 ${UIUtils.formatNumber(qty)}캔`,
                'error'
            );
            return false;
        }

        if (listupDate) {
            const dateEl = document.getElementById('paintOutListupDate');
            if (dateEl) dateEl.value = listupDate;
        }

        const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === materialId);
        const existing = (_outListupManualRows || []).find(r => r.materialId === materialId && r.prodLot === prodLot
            && (r.destination || '') === destination && (r.outsourcingName || '') === outsourcingName);
        if (existing) {
            existing.qty = (Number(existing.qty) || 0) + qty;
            if (opts.memo) existing.memo = opts.memo;
        } else {
            _outListupManualRows.push({
                key: 'mn__' + Storage.generateId(),
                source: 'manual',
                materialId,
                paintName: opts.paintName || (mat ? mat.name : ''),
                prodLot,
                lotNo,
                qty,
                mixTarget,
                paintMixId: '',
                mixDate: listupDate || _currentListupDate(),
                memo: opts.memo || '',
                destination,
                outsourcingName
            });
        }

        renderPaintOutgoingListup();
        _scrollToOutgoingListup();
        return true;
    }

    // ── 외주처 출고 — 외주처 마스터(영업관리 › 외주처 관리) ────────────────
    function _outsourcingPartnerOptions(selected) {
        return (typeof SalesOutsourcingModule !== 'undefined' && SalesOutsourcingModule.partnerOptionsHtml)
            ? SalesOutsourcingModule.partnerOptionsHtml(selected || '')
            : '<option value="">-- 외주처 선택 --</option>';
    }

    function _onDetailOutDestChange() {
        const destEl = document.querySelector('input[name="detailOutDest"]:checked');
        const isOutsourcing = !!(destEl && destEl.value === OUTSOURCING_DEST);
        const grp = document.getElementById('detailOutOutsourcingGroup');
        if (grp) grp.style.display = isOutsourcing ? '' : 'none';
        // 외주처 출고분은 배합실로 들어가지 않으므로 배합실 잔량 경고는 숨긴다
        const mixWarn = document.getElementById('detailOutMixRoomWarn');
        if (mixWarn) mixWarn.style.display = isOutsourcing ? 'none' : '';
        if (isOutsourcing && typeof SalesOutsourcingModule !== 'undefined' && SalesOutsourcingModule.ensurePartnersLoaded) {
            SalesOutsourcingModule.ensurePartnersLoaded().then(function() {
                const sel = document.getElementById('detailOutOutsourcingName');
                if (sel) sel.innerHTML = _outsourcingPartnerOptions(sel.value);
            });
        }
    }

    // ── 도료 상세 팝업에서 LOT 클릭 → 출고 리스트업에 추가 ────────────────
    async function _openDetailOutgoing(matId, prodLot, lotNo, currentQty, displayLot) {
        const materials = Storage.getAll(MATERIALS_STORE);
        const mat = materials.find(m => m.id === matId);
        if (!mat) { UIUtils.toast('도료 정보를 찾을 수 없습니다.', 'error'); return; }

        const expiredOn = _expiredLotDate(matId, prodLot || lotNo);
        if (expiredOn) { _openExpiredLotAction(matId, prodLot, lotNo, currentQty, displayLot, expiredOn); return; }

        const todayStr = UIUtils.today();
        const qtyMax   = Number(currentQty) || 0;
        const lotLabel = displayLot || prodLot || lotNo || '-';

        // 선입선출(FIFO) 안내 — 이 LOT보다 제조일이 빠른 LOT의 재고가 남아 있으면 경고
        const currentKey = prodLot || lotNo || '무표기';
        const olderLot = _olderMfgLot(matId, currentKey);
        const fifoWarningHtml = olderLot
            ? `<div style="margin-bottom:12px;padding:10px 14px;background:rgba(255,152,0,0.1);border:1px solid var(--accent-orange);border-radius:8px;color:var(--accent-orange);font-size:0.85rem;">
                <div style="display:flex;align-items:center;gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;">warning</span>
                    <strong>선입선출(FIFO) 경고</strong>
                </div>
                <p style="margin:5px 0 0 26px;">${_fifoMfgWarnText(lotLabel, olderLot)}</p>
              </div>`
            : '';

        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;color:var(--accent-red);">output</span> 도료 출고 등록`,
            `${fifoWarningHtml}
            <div id="detailOutMixRoomWarn"></div>
            <div style="margin-bottom:12px;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;">
                <span style="font-weight:700;">${mat.name}</span>
                <span style="color:var(--text-muted);margin:0 8px;">|</span>
                <span>제조 LOT: <strong style="font-family:monospace;">${lotLabel}</strong></span>
                <span style="color:var(--text-muted);margin:0 8px;">|</span>
                <span>현재 재고: <strong style="color:var(--accent-blue);">${UIUtils.formatNumber(qtyMax)} 개</strong></span>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">출고 일자 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="detailOutDate" value="${todayStr}">
                </div>
                <div class="form-group">
                    <label class="form-label">출고 수량 <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="detailOutQty" min="1" max="${qtyMax}"
                           placeholder="최대 ${UIUtils.formatNumber(qtyMax)}"
                           oninput="this.value=Math.min(Math.max(this.value,1),${qtyMax})">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">출고처 <span style="color:var(--accent-red)">*</span></label>
                <div style="display:flex;gap:16px;align-items:center;padding:8px 0;flex-wrap:wrap;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="detailOutDest" value="" checked onchange="PaintInventoryModule._onDetailOutDestChange()">
                        <span style="font-weight:600;color:var(--accent-blue);">내부 배합실</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.9rem;">
                        <input type="radio" name="detailOutDest" value="${OUTSOURCING_DEST}" onchange="PaintInventoryModule._onDetailOutDestChange()">
                        <span style="font-weight:600;color:#0d9488;">외주처 출고</span>
                    </label>
                </div>
            </div>
            <div id="detailOutOutsourcingGroup" class="form-group" style="display:none;">
                <label class="form-label">외주처 <span style="color:var(--accent-red)">*</span></label>
                <select class="form-select" id="detailOutOutsourcingName">${_outsourcingPartnerOptions('')}</select>
                <div style="font-size:0.75rem;color:var(--text-muted);margin-top:4px;">외주처 출고분은 배합실 잔량에 잡히지 않으며, 외주처 입출고 이력(영업관리 › 외주처 관리)에 별도로 기록됩니다.</div>
            </div>
            <div class="form-group">
                <label class="form-label">비고 (선택)</label>
                <input type="text" class="form-input" id="detailOutMemo" placeholder="출고 용도 또는 메모">
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="PaintInventoryModule._saveDetailOutgoing('${matId}','${prodLot}','${lotNo}')">출고 목록에 추가</button>`
        );

        setTimeout(() => {
            const qtyInput = document.getElementById('detailOutQty');
            if (qtyInput) qtyInput.focus();
        }, 100);

        _fillMixRoomWarning(matId);
    }

    // ── 배합실 잔량 경고 — 배합실에 이미 남아 있는 도료를 또 출고하려 할 때 ──────────
    // 배합실 재고 계산은 도장 공정 모듈(PaintMixModule, 지연 로드)에 있다.
    async function _getMixRoomSummary(matId, waitReady) {
        try {
            if (typeof PaintMixModule === 'undefined' && typeof Router !== 'undefined' && Router.ensureLazyLoaded) {
                await Router.ensureLazyLoaded('paint-mix');
            }
            if (typeof PaintMixModule === 'undefined' || !PaintMixModule.getMixRoomSummary) return null;
            // 배합 기록 스토어는 백그라운드로 늦게 로드될 수 있다 — 비어 있는 상태를 "잔량 없음"으로 오판하지 않게 기다린다.
            for (let i = 0; waitReady && i < 20; i++) {
                const sm = PaintMixModule.getMixRoomSummary(matId);
                if (sm.ready) return sm;
                await new Promise(function(r) { setTimeout(r, 500); });
            }
            return PaintMixModule.getMixRoomSummary(matId);
        } catch (e) {
            console.warn('[PaintInventory] 배합실 잔량 조회 실패:', e);
            return null;
        }
    }

    async function _fillMixRoomWarning(matId) {
        const boxId = 'detailOutMixRoomWarn';
        const box = document.getElementById(boxId);
        if (!box) return;
        box.innerHTML = '<div style="margin-bottom:12px;font-size:0.8rem;color:var(--text-muted);">배합실 잔량 확인 중…</div>';
        const sm = await _getMixRoomSummary(matId, true);
        const el = document.getElementById(boxId);
        if (!el) return;  // 그 사이 팝업이 닫힘
        if (!sm) { el.innerHTML = ''; return; }
        if (!sm.ready) {
            el.innerHTML = '<div style="margin-bottom:12px;font-size:0.8rem;color:var(--text-muted);">배합실 잔량을 확인하지 못했습니다(데이터 로딩 중). 잠시 후 다시 열어 주세요.</div>';
            return;
        }
        if (sm.totalG <= 0) { el.innerHTML = ''; return; }
        const f = UIUtils.formatNumber;
        const cans = sm.packKg > 0 ? ' (약 ' + (Math.round(sm.totalG / (sm.packKg * 1000) * 10) / 10) + '캔)' : '';
        const lotTxt = sm.lots.map(function(l) { return l.lotNo + ' ' + f(l.balanceG) + 'g'; }).join(' · ');
        const heavy = sm.diffG > 0 && sm.inG >= sm.useG * 3;
        el.innerHTML = '<div style="margin-bottom:12px;padding:10px 14px;background:rgba(220,38,38,0.08);border:1px solid #dc2626;border-radius:8px;color:#b91c1c;font-size:0.85rem;">'
            + '<div style="display:flex;align-items:center;gap:8px;"><span class="material-symbols-outlined" style="font-size:18px;">warning</span><strong>배합실 잔량 경고</strong></div>'
            + '<p style="margin:5px 0 0 26px;">이 도료는 배합실에 이미 <b>' + f(sm.totalG) + 'g' + cans + '</b> 남아 있습니다. 잔량을 먼저 사용한 뒤 출고하세요.</p>'
            + '<p style="margin:3px 0 0 26px;font-size:0.8rem;">LOT별 잔량: ' + lotTxt + '</p>'
            + '<p style="margin:3px 0 0 26px;font-size:0.8rem;">최근 ' + sm.days + '일 배합실 입고 ' + f(sm.inG) + 'g · 사용 ' + f(sm.useG) + 'g'
            + (heavy ? ' — <b>입고가 사용량보다 훨씬 많습니다. 사용 기록 누락 여부를 확인하세요.</b>' : '') + '</p>'
            + '</div>';
    }

    async function _saveDetailOutgoing(matId, prodLot, lotNo) {
        const date  = (document.getElementById('detailOutDate') || {}).value || '';
        const qty   = Number((document.getElementById('detailOutQty') || {}).value) || 0;
        const memo  = (document.getElementById('detailOutMemo') || {}).value?.trim() || '';
        const destEl = document.querySelector('input[name="detailOutDest"]:checked');
        const destination = destEl && destEl.value === OUTSOURCING_DEST ? OUTSOURCING_DEST : '';
        const outsourcingName = destination
            ? ((document.getElementById('detailOutOutsourcingName') || {}).value || '').trim() : '';

        if (!date) { UIUtils.toast('출고 일자를 선택하세요.', 'warning'); return; }
        if (qty <= 0) { UIUtils.toast('출고 수량을 입력하세요.', 'warning'); return; }
        if (destination && !outsourcingName) { UIUtils.toast('외주처를 선택하세요.', 'warning'); return; }

        const materials = Storage.getAll(MATERIALS_STORE);
        const mat = materials.find(m => m.id === matId);

        const targetBase = destination ? `외주 · ${outsourcingName}` : '재고 선택';
        const ok = _addToOutgoingListup({
            materialId: matId,
            prodLot: prodLot || lotNo,
            lotNo: lotNo || prodLot,
            qty,
            paintName: mat ? mat.name : '',
            mixTarget: memo ? `${targetBase} · ${memo}` : targetBase,
            memo,
            listupDate: date,
            destination,
            outsourcingName
        });
        if (!ok) return;

        UIUtils.toast('출고 목록에 추가되었습니다. 출고자 선택 후 출고 완료를 누르세요.', 'success');
        UIUtils.closeModal();
        UIUtils.closeModal();
        loadData();
    }

    // ── 유효기한 만료 LOT 처리 선택 (폐기 / 특채) ───────────────────────────
    // 만료 LOT 행을 클릭하면 출고 대신 처리 방법을 고르게 한다.
    function _openExpiredLotAction(matId, prodLot, lotNo, currentQty, displayLot, expiredOn) {
        const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === matId);
        const lotLabel = displayLot || prodLot || lotNo || '-';
        const esc = v => String(v || '').replace(/'/g, "\\'");
        const args = `'${matId}','${esc(prodLot)}','${esc(lotNo)}',${Number(currentQty) || 0},'${esc(lotLabel)}'`;
        const last = _lotConcession(matId, prodLot || lotNo);
        const pending = _lotConcessionRequest(matId, prodLot || lotNo);
        const canEdit = _canEditPaintStock();
        const canApprove = _canApproveConcession();
        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;color:#b91c1c;">event_busy</span> 유효기한 만료 LOT 처리`,
            `<div style="margin-bottom:12px;padding:10px 14px;background:rgba(185,28,28,0.08);border:1px solid #fca5a5;border-radius:8px;font-size:0.85rem;color:#7f1d1d;">
                <strong>${mat ? mat.name : ''}</strong> · 제조 LOT <strong style="font-family:monospace;">${lotLabel}</strong> · 만료일 <strong>${expiredOn}</strong>
                <div style="margin-top:4px;font-size:0.78rem;">만료 LOT은 그대로 배합실·외주처로 출고할 수 없습니다. 아래 중 하나로 처리하세요.</div>
                ${last ? `<div style="margin-top:4px;font-size:0.78rem;">이전 특채: ~${last.until} (${last.approvedBy || '-'}) — 기한 경과</div>` : ''}
            </div>
            ${pending ? `<div style="margin-bottom:12px;padding:8px 12px;background:rgba(217,119,6,0.08);border:1px solid #fcd34d;border-radius:8px;font-size:0.8rem;color:#7c2d12;">
                <strong>특채 승인 요청 중</strong> — ${pending.requestedBy || '-'} · ${String(pending.requestedAt || '').slice(0, 10)} · 희망 기한 ${pending.wantUntil || '-'}<br>${pending.reason || ''}</div>` : ''}
            <div style="display:flex;flex-direction:column;gap:8px;font-size:0.85rem;">
                <div><strong style="color:#b91c1c;">폐기</strong> — 재고에서 차감하고 폐기 사유를 입출고 이력에 남깁니다.</div>
                <div><strong style="color:#d97706;">특채 승인 요청</strong> — 생산관리자(승인자)와 품질 담당자에게 조건부 사용 승인을 요청합니다. 누구나 요청할 수 있습니다.</div>
                <div><strong style="color:#d97706;">특채 승인</strong> — 품질 확인(점도·도막 시험 등) 결과를 근거로 사용 기한을 정해 승인하면, 그 기한까지 출고할 수 있습니다. <strong>승인자: 생산관리자</strong> — 승인 전에는 출고할 수 없습니다.</div>
            </div>
            ${canEdit ? '' : `<div style="margin-top:12px;padding:8px 12px;background:var(--bg-secondary);border-radius:8px;font-size:0.8rem;color:var(--text-secondary);">
                폐기는 <strong>도료 창고 입력 권한</strong>이 있는 사용자(관리자 등)만 처리할 수 있습니다.</div>`}`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
             <button class="btn btn-outline" style="border-color:#d97706;color:#d97706;" onclick="UIUtils.closeModal(); PaintInventoryModule._openConcessionRequest(${args})">특채 승인 요청</button>
             ${canApprove ? `<button class="btn btn-primary" style="background:#d97706;border-color:#d97706;" onclick="UIUtils.closeModal(); PaintInventoryModule._openExpiryConcession(${args})">특채 승인</button>` : ''}
             ${canEdit ? `<button class="btn btn-primary" style="background:#b91c1c;border-color:#b91c1c;" onclick="UIUtils.closeModal(); PaintInventoryModule._openDetailDispose(${args})">폐기</button>` : ''}`
        );
    }

    // 특채 승인 권한: 생산관리자 역할만 (MES 관리자는 전체 권한이라 포함).
    // 도료 창고 입력 권한·품질 관리자는 요청만 할 수 있다 — 승인 전에는 만료 LOT 출고가 막힌다.
    const CONCESSION_APPROVER_ROLE = 'prod_manager';
    function _canApproveConcession() {
        if (_isAdminUser()) return true;
        const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? AuthModule.getCurrentUser() : null;
        if (!user) return false;
        const roles = [...(Array.isArray(user.roles) ? user.roles : []), user.role].filter(Boolean).map(String);
        return roles.includes(CONCESSION_APPROVER_ROLE);
    }

    /** LOT에 대기 중인 특채 승인 요청 (가장 최근). 없으면 null. */
    function _lotConcessionRequest(matId, lotKey) {
        const key = String(lotKey || '').trim();
        if (!matId || !key) return null;
        const entry = _concessionDoc[_concessionKey(matId, key)];
        if (entry) return entry.request && entry.request.status === '요청' ? entry.request : null;
        let best = null;
        (Storage.getAll(STORE) || []).forEach(function(r) {
            if (!r || r.type === '출고' || r.materialId !== matId) return;
            if (String(r.prodLot || r.lotNo || '').trim() !== key) return;
            const q = r.expiryConcessionRequest;
            if (q && q.status === '요청' && (!best || String(q.requestedAt || '') > String(best.requestedAt || ''))) best = q;
        });
        return best;
    }

    function _lotInRecords(matId, key) {
        return (Storage.getAll(STORE) || []).filter(r => r && r.type !== '출고' && r.materialId === matId
            && String(r.prodLot || r.lotNo || '').trim() === key);
    }

    function _plusDaysIso(days) {
        const d = new Date(_todayIso()); d.setDate(d.getDate() + days);
        return d.toISOString().slice(0, 10);
    }

    // [특채] 버튼: 승인 권한자는 승인 창, 그 외는 승인 요청 창
    function _openConcessionEntry(matId, prodLot, lotNo, currentQty, displayLot) {
        if (_canApproveConcession()) _openExpiryConcession(matId, prodLot, lotNo, currentQty, displayLot);
        else _openConcessionRequest(matId, prodLot, lotNo, currentQty, displayLot);
    }

    // ── 특채 승인 요청 → 생산관리자(승인자)·품질 담당자 통보 ──────────────────────────────────
    // 요청은 특채 설정 문서(CONCESSION_DOC_KEY)에 남기고, 승인되면 상태가 '승인'으로 바뀐다.
    function _openConcessionRequest(matId, prodLot, lotNo, currentQty, displayLot) {
        const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === matId);
        if (!mat) { UIUtils.toast('도료 정보를 찾을 수 없습니다.', 'error'); return; }
        const key = prodLot || lotNo || '';
        const pending = _lotConcessionRequest(matId, key);
        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;color:#d97706;">outgoing_mail</span> 특채 승인 요청`,
            `<div style="margin-bottom:12px;padding:10px 14px;background:rgba(217,119,6,0.08);border:1px solid #fcd34d;border-radius:8px;font-size:0.85rem;color:#7c2d12;">
                <strong>${mat.name}</strong> · 제조 LOT <strong style="font-family:monospace;">${displayLot || key || '-'}</strong> · 현재 재고 <strong>${UIUtils.formatNumber(Number(currentQty) || 0)} 개</strong> · 원 유효기한 <strong>${_lotExpDate(matId, key) || '-'}</strong>
                <div style="margin-top:4px;font-size:0.78rem;">생산관리자가 승인해야 출고할 수 있습니다. 품질 담당자에게도 요청이 함께 갑니다.</div>
                ${pending ? `<div style="margin-top:4px;font-size:0.78rem;font-weight:700;">이미 요청 중입니다 (${pending.requestedBy || '-'} · ${String(pending.requestedAt || '').slice(0, 10)}). 다시 요청하면 내용이 갱신되고 알림이 다시 갑니다.</div>` : ''}
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">희망 사용 기한</label>
                    <input type="date" class="form-input" id="concessionReqUntil" value="${(pending && pending.wantUntil) || _plusDaysIso(30)}" min="${_todayIso()}">
                </div>
                <div class="form-group">
                    <label class="form-label">사용 예정 (선택)</label>
                    <input type="text" class="form-input" id="concessionReqUse" value="${String((pending && pending.use) || '').replace(/"/g, '&quot;')}" placeholder="예: 도장-A 11월 생산분">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">요청 사유 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="concessionReqReason" value="${String((pending && pending.reason) || '').replace(/"/g, '&quot;')}" placeholder="예: 잔량 소진 필요, 외관 이상 없음 — 점도 확인 요청">
            </div>
            <div id="concessionNotifyRow" data-kind="paint_concession_req" style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--bg-secondary);border-radius:8px;font-size:0.82rem;">
                ${_concessionNotifyRowHtml('paint_concession_req')}
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" style="background:#d97706;border-color:#d97706;" onclick="PaintInventoryModule._saveConcessionRequest('${matId}','${String(key).replace(/'/g, "\\'")}')">승인 요청</button>`
        );
        _refreshConcessionNotifyRow();
    }

    async function _saveConcessionRequest(matId, lotKey) {
        const val = id => ((document.getElementById(id) || {}).value || '').trim();
        const reason = val('concessionReqReason');
        if (!reason) { UIUtils.toast('요청 사유를 입력하세요.', 'warning'); return; }
        const key = String(lotKey || '').trim();
        if (!_lotInRecords(matId, key).length) { UIUtils.toast('이 LOT의 입고 기록을 찾을 수 없어 요청을 저장할 수 없습니다.', 'error'); return; }
        const loginUser = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};
        const request = {
            status: '요청',
            wantUntil: val('concessionReqUntil'),
            use: val('concessionReqUse'),
            reason,
            requestedBy: loginUser.displayName || loginUser.username || '',
            requestedById: String(loginUser.id || ''),
            requestedAt: new Date().toISOString()
        };
        try {
            await _updateConcessionEntry(matId, key, e => { e.request = request; });
        } catch (err) {
            console.error('[PaintInventory] 특채 요청 저장 실패:', err);
            UIUtils.toast('특채 승인 요청을 저장하지 못했습니다. 네트워크를 확인하세요.', 'error');
            return;
        }
        const sent = _notifyConcessionRequest(matId, key, request, _lotAvailableCans(matId, key));
        UIUtils.toast(sent ? '특채 승인 요청을 생산관리자·품질 담당자에게 보냈습니다.' : '요청을 저장했지만 알림을 보내지 못했습니다. 로그인 상태와 수신자를 확인하세요.', sent ? 'success' : 'warning');
        UIUtils.closeModal(); // 요청 모달
        UIUtils.closeModal(); // 상세 팝업
        loadData();
        setTimeout(() => showPaintDetail(matId), 150);
    }

    // 요청 알림은 건마다 새로 보낸다. 승인자인 생산관리자 역할 전체에게 항상 보내고,
    // 품질 담당자는 [알림 지정]으로 고른 사용자(미지정이면 품질 관리자 역할 전체)에게 함께 보낸다.
    function _notifyConcessionRequest(matId, lotKey, request, qty) {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return false;
        try {
            const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === matId) || {};
            const ids = AuthModule.getIncomingInspNotifyRecipientIds
                ? AuthModule.getIncomingInspNotifyRecipientIds('paint_concession_req') : [];
            const base = {
                title: '만료 도료 특채 승인 요청 — ' + (mat.name || '-'),
                body: [
                    '유효기한이 만료된 도료 LOT의 특채(조건부 사용) 승인을 요청합니다.',
                    '요청자: ' + (request.requestedBy || '-'),
                    '',
                    '- ' + (mat.name || '-') + (mat.supplier ? ' (' + mat.supplier + ')' : '') +
                        ' · LOT ' + (lotKey || '-') + ' · 재고 ' + UIUtils.formatNumber(qty) + '캔',
                    '- 원 유효기한 ' + (_lotExpDate(matId, lotKey) || '-') + (request.wantUntil ? ' → 희망 사용 기한 ' + request.wantUntil : ''),
                    request.use ? '- 사용 예정: ' + request.use : null,
                    '- 요청 사유: ' + request.reason,
                    '',
                    '도료 창고 › 도료 상세 › 보관 LOT [특채]에서 승인 또는 [폐기]로 처리하세요. 승인자는 생산관리자이며, 승인 전에는 출고할 수 없습니다.'
                ].filter(function(v) { return v !== null; }).join('\n'),
                category: 'paint_concession_req',
                priority: 'high'
            };
            const toApprover = AuthModule.sendInternalMessage(Object.assign({}, base, {
                targetType: 'role', targetIds: [CONCESSION_APPROVER_ROLE]
            }));
            const people = ids.filter(id => id !== AuthModule.SLACK_CHANNEL_ID);
            const toQuality = AuthModule.sendInternalMessage(Object.assign({}, base, people.length
                ? { targetType: 'user', targetIds: ids }
                : { targetType: 'role', targetIds: ['quality_manager'] }));
            // 채널만 지정한 경우: 품질 관리자 역할에 보내고 채널에도 게시
            if (!people.length && ids.length) {
                AuthModule.sendInternalMessage(Object.assign({}, base, { targetType: 'user', targetIds: ids }));
            }
            return !!(toApprover || toQuality);
        } catch (e) {
            console.warn('[PaintInventory] 특채 승인 요청 통보 실패:', e);
            return false;
        }
    }

    // ── 유효기한 만료 도료 특채 (조건부 사용 승인) ──────────────────────────
    // 승인 정보는 특채 설정 문서(CONCESSION_DOC_KEY)에 남긴다. 재고 원장은 건드리지 않는다.
    // 승인 기한까지는 _expiredLotDate()가 만료로 보지 않아 출고 리스트업·출고 완료가 허용된다.
    function _openExpiryConcession(matId, prodLot, lotNo, currentQty, displayLot) {
        if (!_canApproveConcession()) { UIUtils.toast('특채 승인은 생산관리자만 할 수 있습니다. [특채 승인 요청]으로 요청하세요.', 'warning'); return; }
        const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === matId);
        if (!mat) { UIUtils.toast('도료 정보를 찾을 수 없습니다.', 'error'); return; }
        const key = prodLot || lotNo || '';
        const exp = _lotExpDate(matId, key) || '-';
        const today = _todayIso();
        const pending = _lotConcessionRequest(matId, key);
        const defUntil = (pending && pending.wantUntil && pending.wantUntil >= today) ? pending.wantUntil : _plusDaysIso(30);
        const loginUser = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};
        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;color:#d97706;">verified</span> 만료 도료 특채 승인`,
            `<div style="margin-bottom:12px;padding:10px 14px;background:rgba(217,119,6,0.08);border:1px solid #fcd34d;border-radius:8px;font-size:0.85rem;color:#7c2d12;">
                <strong>${mat.name}</strong> · 제조 LOT <strong style="font-family:monospace;">${displayLot || key || '-'}</strong> · 현재 재고 <strong>${UIUtils.formatNumber(Number(currentQty) || 0)} 개</strong> · 원 유효기한 <strong>${exp}</strong>
                <div style="margin-top:4px;font-size:0.78rem;">품질 확인 결과 사용 가능한 경우에만 승인하세요. 승인 기한이 지나면 다시 출고가 막힙니다.</div>
                ${pending ? `<div style="margin-top:6px;padding-top:6px;border-top:1px dashed #fcd34d;font-size:0.78rem;">
                    <strong>승인 요청</strong> ${pending.requestedBy || '-'} · ${String(pending.requestedAt || '').slice(0, 10)} · 희망 기한 ${pending.wantUntil || '-'}${pending.use ? ' · ' + pending.use : ''}<br>요청 사유: ${pending.reason || '-'}</div>` : ''}
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">승인 일자 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="concessionDate" value="${today}">
                </div>
                <div class="form-group">
                    <label class="form-label">특채 사용 기한 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="concessionUntil" value="${defUntil}" min="${today}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">승인자 (생산관리자 · 로그인 사용자)</label>
                    <input type="text" class="form-input" id="concessionBy" readonly style="background:var(--bg-secondary);" value="${(loginUser.displayName || loginUser.username || '').replace(/"/g, '&quot;')}">
                </div>
                <div class="form-group">
                    <label class="form-label">사용 조건 (선택)</label>
                    <input type="text" class="form-input" id="concessionCond" placeholder="예: 하도 전용, 신규 LOT과 혼합 금지">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">품질 확인 내용 / 특채 사유 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="concessionReason" placeholder="예: 점도·도막 외관·밀착 시험 이상 없음, 공급사 사용 가능 회신">
            </div>
            <div id="concessionNotifyRow" data-kind="paint_concession" style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--bg-secondary);border-radius:8px;font-size:0.82rem;">
                ${_concessionNotifyRowHtml('paint_concession')}
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" style="background:#d97706;border-color:#d97706;" onclick="PaintInventoryModule._saveExpiryConcession('${matId}','${String(key).replace(/'/g, "\\'")}')">특채 승인</button>`
        );
        _refreshConcessionNotifyRow();
    }

    // 특채 알림 줄 — kind: 'paint_concession'(승인 알림) / 'paint_concession_req'(승인 요청 → 생산관리자·품질 담당자).
    // 수신자는 관리자가 [알림 지정]으로 고른다.
    function _concessionNotifyRowHtml(kind) {
        const isReq = kind === 'paint_concession_req';
        const hasAuth = typeof AuthModule !== 'undefined';
        const ids = hasAuth && AuthModule.getIncomingInspNotifyRecipientIds
            ? AuthModule.getIncomingInspNotifyRecipientIds(kind) : [];
        const people = ids.filter(id => id !== AuthModule.SLACK_CHANNEL_ID);
        const channelText = people.length < ids.length ? ' Slack 채널에도 게시됩니다.' : '';
        const btn = hasAuth && AuthModule.isAdminUser && AuthModule.isAdminUser()
            ? `<button type="button" class="btn btn-outline" title="${isReq ? '특채 승인 요청을 함께 받을 품질 담당자 지정' : '특채 승인 알림 수신자 지정'}" onclick="PaintInventoryModule._openConcessionNotify('${kind}')"
                    style="padding:3px 10px;font-size:0.78rem;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;">
                    <span class="material-symbols-outlined" style="font-size:15px;">notifications</span>알림 지정</button>` : '';
        const status = isReq
            ? (people.length
                ? `<strong>생산관리자</strong>(승인자)와 품질 담당자 <span style="font-weight:700;color:#c2410c;">${people.length}명</span>에게 요청이 갑니다.`
                : `<span style="color:var(--text-secondary);"><strong>생산관리자</strong>(승인자)와 <strong>품질 관리자</strong> 역할 전체에게 요청이 갑니다.</span>`)
            : (ids.length
                ? `<span style="font-weight:700;color:#c2410c;">${people.length ? people.length + '명' : 'Slack 채널'}</span>에게 승인 알림이 갑니다.`
                : `<span style="color:var(--text-muted);">알림 수신자가 지정되지 않았습니다.${btn ? '' : ' 관리자에게 지정을 요청하세요.'}</span>`);
        return `<span class="material-symbols-outlined" style="font-size:18px;color:#d97706;">notifications</span>
                <span style="flex:1;">${isReq ? '승인 요청 알림' : '특채 승인 알림'} — ${status}${channelText}${isReq ? '' : ' 요청자에게도 승인 결과가 갑니다.'}</span>${btn}`;
    }

    // 수신자 지정 창은 특채 창 위에 쌓였다가 닫히면 특채 창(입력값 포함)이 복원된다.
    // 복원된 창의 알림 줄을 새 수신자 기준으로 다시 그린다.
    function _openConcessionNotify(kind) {
        if (typeof AuthModule === 'undefined' || !AuthModule.openIncomingInspNotifyModal) return;
        AuthModule.openIncomingInspNotifyModal(kind || 'paint_concession');
        const startedAt = Date.now();
        let left = false; // 수신자 지정 창이 실제로 뜬(알림 줄이 사라진) 뒤에만 복원을 기다린다
        const timer = setInterval(function() {
            if (Date.now() - startedAt > 10 * 60000) { clearInterval(timer); return; }
            const present = !!document.getElementById('concessionNotifyRow');
            if (!present) { left = true; return; }
            if (!left) return;
            clearInterval(timer);
            _refreshConcessionNotifyRow();
        }, 400);
    }

    function _refreshConcessionNotifyRow() {
        if (typeof AuthModule === 'undefined' || !AuthModule.ensureIncomingInspNotifyRecipients) return;
        AuthModule.ensureIncomingInspNotifyRecipients().then(function() {
            const row = document.getElementById('concessionNotifyRow');
            if (row) row.innerHTML = _concessionNotifyRowHtml(row.getAttribute('data-kind') || 'paint_concession');
        }).catch(function() { /* 무시 */ });
    }

    function _notifyExpiryConcession(matId, lotKey, concession, qty) {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendKindNotify !== 'function') return;
        try {
            const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === matId) || {};
            const row = { id: [matId, lotKey, concession.approvedAt].join('|'), date: concession.approvedDate };
            AuthModule.sendKindNotify('paint_concession', [row], {
                logLabel: '도료 특채 승인',
                title: '만료 도료 특채 승인 — ' + (mat.name || '-'),
                intro: '유효기한이 만료된 도료 LOT이 특채(조건부 사용) 승인되었습니다.' +
                    (concession.approvedBy ? '\n승인자: ' + concession.approvedBy : ''),
                formatLine: function() {
                    return [
                        '- ' + (mat.name || '-') + (mat.supplier ? ' (' + mat.supplier + ')' : '') +
                            ' · LOT ' + (lotKey || '-') + ' · 재고 ' + UIUtils.formatNumber(qty) + '캔',
                        '- 원 유효기한 ' + (concession.originalExpDate || '-') + ' → 특채 사용 기한 ' + concession.until,
                        concession.condition ? '- 사용 조건: ' + concession.condition : '',
                        '- 품질 확인 / 사유: ' + (concession.reason || '-')
                    ].filter(Boolean).join('\n');
                }
            });
        } catch (e) {
            console.warn('[PaintInventory] 특채 승인 통보 실패:', e);
        }
    }

    // 요청자에게 승인 결과를 직접 알린다 (요청 없이 바로 승인한 경우는 생략).
    function _notifyConcessionRequester(matId, lotKey, concession, request) {
        if (!request || !request.requestedById) return;
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return;
        try {
            const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === matId) || {};
            AuthModule.sendInternalMessage({
                targetType: 'user',
                targetIds: [request.requestedById],
                title: '특채 승인 완료 — ' + (mat.name || '-') + ' LOT ' + (lotKey || '-'),
                body: [
                    '요청하신 만료 도료 특채가 승인되었습니다.' + (concession.approvedBy ? ' (승인자: ' + concession.approvedBy + ')' : ''),
                    '- 특채 사용 기한: ' + concession.until + ' 까지 출고 가능',
                    concession.condition ? '- 사용 조건: ' + concession.condition : null,
                    '- 품질 확인 / 사유: ' + (concession.reason || '-')
                ].filter(function(v) { return v !== null; }).join('\n'),
                category: 'paint_concession',
                priority: 'high'
            });
        } catch (e) {
            console.warn('[PaintInventory] 특채 요청자 통보 실패:', e);
        }
    }

    async function _saveExpiryConcession(matId, lotKey) {
        if (!_canApproveConcession()) { UIUtils.toast('특채 승인은 생산관리자만 할 수 있습니다.', 'warning'); return; }
        const val = id => ((document.getElementById(id) || {}).value || '').trim();
        const approvedDate = val('concessionDate');
        const until = val('concessionUntil');
        const reason = val('concessionReason');
        // 승인자는 입력값이 아니라 로그인한 승인 권한자로 기록한다
        const approver = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};
        const approvedBy = approver.displayName || approver.username || val('concessionBy');
        const approvedById = String(approver.id || '');
        const condition = val('concessionCond');
        if (!approvedDate || !until) { UIUtils.toast('승인 일자와 특채 사용 기한을 입력하세요.', 'warning'); return; }
        if (until < _todayIso()) { UIUtils.toast('특채 사용 기한은 오늘 이후여야 합니다.', 'warning'); return; }
        if (!reason) { UIUtils.toast('품질 확인 내용 / 특채 사유를 입력하세요.', 'warning'); return; }
        const key = String(lotKey || '').trim();
        if (!_lotInRecords(matId, key).length) { UIUtils.toast('이 LOT의 입고 기록을 찾을 수 없어 특채를 저장할 수 없습니다.', 'error'); return; }
        const request = _lotConcessionRequest(matId, key);
        const concession = {
            until, approvedDate, approvedBy, approvedById, reason, condition,
            originalExpDate: _lotExpDate(matId, key) || '',
            approvedAt: new Date().toISOString(),
            requestedBy: request ? (request.requestedBy || '') : '',
            requestedAt: request ? (request.requestedAt || '') : ''
        };
        try {
            await _updateConcessionEntry(matId, key, e => {
                e.concession = concession;
                e.history = (Array.isArray(e.history) ? e.history : []).concat([concession]);
                if (e.request && e.request.status === '요청') {
                    e.request = Object.assign({}, e.request, { status: '승인', closedAt: concession.approvedAt });
                }
            });
        } catch (err) {
            console.error('[PaintInventory] 특채 승인 저장 실패:', err);
            UIUtils.toast('특채 승인을 저장하지 못했습니다. 네트워크를 확인하세요.', 'error');
            return;
        }
        const qtyNow = _lotAvailableCans(matId, key);
        _notifyExpiryConcession(matId, key, concession, qtyNow);
        _notifyConcessionRequester(matId, key, concession, request);
        UIUtils.toast(`특채 승인 — ${until}까지 출고할 수 있습니다.`, 'success');
        UIUtils.closeModal(); // 특채 모달
        UIUtils.closeModal(); // 상세 팝업
        loadData();
        setTimeout(() => showPaintDetail(matId), 150);
    }

    // ── 유효기한 만료 도료 폐기 ─────────────────────────────────────────────
    // 폐기 수량만큼 출고(adjust·disposal) 기록을 남겨 재고에서 차감하고 사유를 이력에 보존한다.
    function _openDetailDispose(matId, prodLot, lotNo, currentQty, displayLot) {
        if (!_canEditPaintStock()) { UIUtils.toast('폐기 처리는 도료 창고 입력 권한이 있는 사용자(관리자 등)만 할 수 있습니다. 권한자에게 요청하세요.', 'warning'); return; }
        const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === matId);
        if (!mat) { UIUtils.toast('도료 정보를 찾을 수 없습니다.', 'error'); return; }
        const qtyNow = Number(currentQty) || 0;
        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;color:#b91c1c;">delete_forever</span> 만료 도료 폐기`,
            `<div style="margin-bottom:12px;padding:10px 14px;background:rgba(185,28,28,0.08);border:1px solid #fca5a5;border-radius:8px;font-size:0.85rem;color:#7f1d1d;">
                <strong>${mat.name}</strong> · 제조 LOT <strong style="font-family:monospace;">${displayLot || prodLot || lotNo || '-'}</strong> · 현재 재고 <strong>${UIUtils.formatNumber(qtyNow)} 개</strong>
                <div style="margin-top:4px;font-size:0.78rem;">유효기한이 만료된 LOT입니다. 폐기하면 재고에서 차감되며 복구할 수 없습니다.</div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">폐기 일자 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="detailDisposeDate" value="${UIUtils.today()}">
                </div>
                <div class="form-group">
                    <label class="form-label">폐기 수량 <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="detailDisposeQty" min="1" max="${qtyNow}" value="${qtyNow}"
                           oninput="this.value=Math.min(Math.max(this.value,1),${qtyNow})">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">폐기 사유 / 처리 방법</label>
                <input type="text" class="form-input" id="detailDisposeMemo" value="유효기한 만료" placeholder="예: 유효기한 만료, 업체 반품, 폐기물 업체 인계">
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" style="background:#b91c1c;border-color:#b91c1c;" onclick="PaintInventoryModule._saveDetailDispose('${matId}','${prodLot}','${lotNo}')">폐기 처리</button>`
        );
    }

    async function _saveDetailDispose(matId, prodLot, lotNo) {
        if (!_canEditPaintStock()) { UIUtils.toast('도료 창고 입력 권한이 있는 사용자만 폐기 처리할 수 있습니다.', 'warning'); return; }
        const date = (document.getElementById('detailDisposeDate') || {}).value || '';
        const qty  = Number((document.getElementById('detailDisposeQty') || {}).value) || 0;
        const memo = (document.getElementById('detailDisposeMemo') || {}).value?.trim() || '';
        if (!date) { UIUtils.toast('폐기 일자를 선택하세요.', 'warning'); return; }
        if (qty <= 0) { UIUtils.toast('폐기 수량을 입력하세요.', 'warning'); return; }
        const key = prodLot || lotNo || '무표기';
        const available = _lotAvailableCans(matId, key);
        if (qty > available) { UIUtils.toast(`폐기 수량이 재고(${UIUtils.formatNumber(available)}개)를 초과합니다.`, 'error'); return; }
        const loginUser = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};
        await Storage.executeTransaction([{
            store: STORE, op: 'add', data: {
                date: _paintInvSaveDate(date),
                type: '출고',
                materialId: matId,
                prodLot: prodLot || '',
                lotNo: lotNo || prodLot || '',
                quantity: qty,
                memo: '[폐기] ' + (memo || '유효기한 만료'),
                adjust: true,
                disposal: true,
                processedBy: loginUser.displayName || loginUser.username || ''
            }
        }]);
        UIUtils.toast(`${UIUtils.formatNumber(qty)}개를 폐기 처리했습니다.`, 'success');
        UIUtils.closeModal(); // 폐기 모달
        UIUtils.closeModal(); // 상세 팝업
        loadData();
        setTimeout(() => showPaintDetail(matId), 150);
    }

    // ── 도료 상세 팝업에서 LOT 재고 수량 수정 (도료 창고 입력 권한) ──────────
    // 실제 재고 값을 관리자가 직접 보정한다. 입력한 값과 현재 재고의 차이를
    // 조정(입고/출고) 레코드로 기록해 이력을 보존한다.
    function _openDetailAdjust(matId, prodLot, lotNo, currentQty) {
        if (!_canEditPaintStock()) { UIUtils.toast('도료 창고 입력 권한이 있는 사용자만 재고를 수정할 수 있습니다.', 'warning'); return; }
        const materials = Storage.getAll(MATERIALS_STORE);
        const mat = materials.find(m => m.id === matId);
        if (!mat) { UIUtils.toast('도료 정보를 찾을 수 없습니다.', 'error'); return; }

        const todayStr = UIUtils.today();
        const qtyNow   = Number(currentQty) || 0;
        const lotLabel = prodLot || lotNo || '-';

        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;color:var(--accent-blue);">edit</span> 도료 재고 수정`,
            `<div style="margin-bottom:12px;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;font-size:0.85rem;">
                <span style="font-weight:700;">${mat.name}</span>
                <span style="color:var(--text-muted);margin:0 8px;">|</span>
                <span>제조 LOT: <strong style="font-family:monospace;">${lotLabel}</strong></span>
                <span style="color:var(--text-muted);margin:0 8px;">|</span>
                <span>현재 재고: <strong style="color:var(--accent-blue);">${UIUtils.formatNumber(qtyNow)} 개</strong></span>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수정 일자 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="detailAdjDate" value="${todayStr}">
                </div>
                <div class="form-group">
                    <label class="form-label">수정 후 재고 수량 <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="detailAdjQty" min="0" value="${qtyNow}"
                           oninput="this.value=Math.max(this.value,0)">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">사유 (선택)</label>
                <input type="text" class="form-input" id="detailAdjMemo" placeholder="예: 실사 보정, 파손 폐기 등">
            </div>
            <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;">
                * 현재 재고와의 차이만큼 조정 내역(입고/출고)이 자동 기록됩니다.
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="PaintInventoryModule._saveDetailAdjust('${matId}','${prodLot}','${lotNo}')">저장</button>`
        );

        setTimeout(() => {
            const qtyInput = document.getElementById('detailAdjQty');
            if (qtyInput) { qtyInput.focus(); qtyInput.select(); }
        }, 100);
    }

    async function _saveDetailAdjust(matId, prodLot, lotNo) {
        if (!_canEditPaintStock()) { UIUtils.toast('도료 창고 입력 권한이 있는 사용자만 재고를 수정할 수 있습니다.', 'warning'); return; }
        const date   = (document.getElementById('detailAdjDate') || {}).value || '';
        const newQty = Number((document.getElementById('detailAdjQty') || {}).value);
        const memo   = (document.getElementById('detailAdjMemo') || {}).value?.trim() || '';

        if (!date) { UIUtils.toast('수정 일자를 선택하세요.', 'warning'); return; }
        if (!Number.isFinite(newQty) || newQty < 0) { UIUtils.toast('수정 후 재고 수량을 올바르게 입력하세요.', 'warning'); return; }

        // 현재 재고(해당 LOT) 재계산
        const allLogs = Storage.getAll(STORE);
        const lotLogs = allLogs.filter(l =>
            l.materialId === matId &&
            (l.prodLot || l.lotNo) === (prodLot || lotNo)
        );
        // 상세 팝업과 같은 원장(InvCalc) 잔량 기준
        const available = InvCalc.paintBalance(allLogs, matId).lots[prodLot || lotNo || '무표기'] || 0;

        const diff = newQty - available;
        if (diff === 0) { UIUtils.toast('변경된 수량이 없습니다.', 'info'); return; }

        // 입고 조정 시 LOT의 제조/유효기한·수입검사 연동을 기존 입고 기록에서 승계
        const refIn = lotLogs.find(l => l.type === '입고') || {};
        const loginUser = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};

        const data = {
            date:       _paintInvSaveDate(date),
            type:       diff > 0 ? '입고' : '출고',
            materialId: matId,
            prodLot:    prodLot || '',
            lotNo:      lotNo   || prodLot || '',
            quantity:   Math.abs(diff),
            mfgDate:    diff > 0 ? (refIn.mfgDate || '') : '',
            expDate:    diff > 0 ? (refIn.expDate || '') : '',
            inspDate:   diff > 0 ? (_resolveInspDate(refIn) || refIn.inspDate || '') : '',
            memo:       '[재고수정] ' + (memo || `${UIUtils.formatNumber(available)} → ${UIUtils.formatNumber(newQty)}`),
            adjust:     true,
            processedBy: loginUser.displayName || loginUser.username || '',
            sourceInspectionId: diff > 0 ? (refIn.sourceInspectionId || '') : ''
        };

        await Storage.executeTransaction([
            { store: STORE, op: 'add', data }
        ]);
        UIUtils.toast(`재고가 ${UIUtils.formatNumber(newQty)} 개로 수정되었습니다.`, 'success');
        UIUtils.closeModal(); // 수정 모달
        UIUtils.closeModal(); // 상세 팝업
        loadData();
        setTimeout(() => showPaintDetail(matId), 150);
    }

    // ── 도료 수입 검사 완료품 입고 대기 섹션 ──────────────────────────
    function renderPaintInspStandby() {
        const body  = document.getElementById('paintInspStandbyBody');
        const badge = document.getElementById('paintInspStandbyBadge');
        if (!body) return;

        const inspections = Storage.getAll(DB.STORES.PAINT_INCOMING_INSPECTIONS) || [];
        const inventory   = Storage.getAll(DB.STORES.PAINT_INVENTORY)           || [];
        const materials   = Storage.getAll(DB.STORES.PAINT_MATERIALS)           || [];

        // 합격·특채 검사 목록 (특채 = 예외 입고 허용)
        const _todayStr = (UIUtils.today && UIUtils.today()) || new Date().toISOString().slice(0, 10);
        const _notPassed = [];
        const passed = inspections
            .filter(i => {
                const okVerdict = (i.verdict === '합격' || _isShortUse(i.verdict));
                const okQty = (Number(i.incomingQty) || 0) > 0;
                if (okVerdict && okQty) return true;
                // 오늘 검사분 중 조건 미충족은 진단용으로 남긴다 (누락 추적)
                if ((i.date || '').slice(0, 10) === _todayStr) {
                    _notPassed.push({
                        도료명: i.paintName, LOT: i.lotNo, 검사일: (i.date || '').slice(0, 10),
                        판정: i.verdict || '(없음)', 입고수량: i.incomingQty,
                        사유: !okVerdict ? `판정이 합격/특채가 아님(${i.verdict || '없음'})` : '입고수량이 0 또는 미입력'
                    });
                }
                return false;
            })
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

        if (passed.length === 0) {
            if (badge) badge.style.display = 'none';
            body.innerHTML = `<p style="text-align:center; padding:18px; color:var(--text-muted); font-size:0.88rem;">도료 수입 검사 완료 데이터가 없습니다.</p>`;
            return;
        }

        // 창고 입고 기록: sourceInspectionId 기준 Set (없으면 materialId+lotNo 폴백)
        // 일괄 등록(bulk)으로 입력된 현재고 설정 레코드는 실제 검사 처리로 간주하지 않음
        const processedInspIds = new Set(
            inventory.filter(i => i.sourceInspectionId && !_isCurrentStockEditRecord(i)).map(i => i.sourceInspectionId)
        );
        // materialId||lotNo → 가장 최근 (수기·검사연동X) 입고 재고 날짜
        const legacyStockDates = {};
        inventory
            .filter(i => i.type !== '출고' && !i.sourceInspectionId && !_isCurrentStockEditRecord(i))
            .forEach(i => {
                const k = `${i.materialId}||${i.lotNo}`;
                const d = String(i.date || '').slice(0, 10);
                if (legacyStockDates[k] == null || d > legacyStockDates[k]) legacyStockDates[k] = d;
            });
        // materialId||lotNo → 가장 최근 일괄등록 재고설정 날짜
        const bulkStockDates = {};
        inventory.filter(i => _isCurrentStockEditRecord(i)).forEach(i => {
            const k = `${i.materialId}||${i.lotNo}`;
            const d = String(i.date || '').slice(0, 10);
            if (bulkStockDates[k] == null || d > bulkStockDates[k]) bulkStockDates[k] = d;
        });

        // paintName → materialId 매핑 헬퍼
        function getMaterialId(paintName) {
            const mat = materials.find(m => m.name === paintName);
            return mat ? mat.id : null;
        }

        // 반환: { reason, benign }  benign=true 는 정상(입고완료/취소) → 경고 배너에 안 띄움
        function _standbyExcludeReason(i) {
            if (isPaintInspectionStandbyCanceled(i)) return { reason: '입고취소 처리됨', benign: true };
            if (processedInspIds.has(i.id)) return { reason: '이미 창고 입고 완료', benign: true };
            const mid = getMaterialId(i.paintName);
            if (!mid) return null;
            const inspDay = String(i.date || '').slice(0, 10);
            // 기준일 이전 검사분은 과거 데이터 → 의심 누락으로 띄우지 않는다 (정상 제외 처리)
            if (inspDay && inspDay < STANDBY_DIAG_SINCE) return { reason: '기준일 이전 검사 (진단 제외)', benign: true };
            // LOT 미기재는 자재 단위 오탐이 심해 진단 보류
            if (!String(i.lotNo || '').trim()) return { reason: 'LOT 미기재 — 진단 보류', benign: true };
            const lk = `${mid}||${i.lotNo}`;
            // ✓ 같은 LOT 번호라도 검사일보다 "이전"에 등록된 수기/일괄 재고는 지난 배치이므로
            //   이번 검사(새 납품)를 가리면 안 된다. 검사일 이후(같은날 포함) 등록분만 중복으로 본다.
            if (legacyStockDates[lk] != null && legacyStockDates[lk] >= inspDay) {
                return { reason: '같은 자재·LOT의 수기(검사연동X) 재고가 검사일 이후 등록됨', benign: false };
            }
            if (bulkStockDates[lk] != null && bulkStockDates[lk] >= inspDay) {
                return { reason: '같은 자재·LOT가 일괄등록으로 재고 설정됨', benign: false };
            }
            return null;
        }
        const _excluded = [];
        const pending = passed.filter(i => {
            const r = _standbyExcludeReason(i);
            if (r) { _excluded.push({ insp: i, reason: r.reason, benign: r.benign }); return false; }
            return true;
        });
        const _excludedShow = _excluded.filter(x => !x.benign);
        _lastPaintStandbyDiag = {
            전체검사: inspections.length,
            합격특채: passed.length,
            대기: pending.length,
            의심제외: _excludedShow.map(x => ({
                도료명: x.insp.paintName, LOT: x.insp.lotNo, 검사일: (x.insp.date || '').slice(0, 10),
                입고수량: x.insp.incomingQty, 판정: x.insp.verdict, 사유: x.reason
            })),
            정상제외: _excluded.filter(x => x.benign).length,
            합격특채아님_금일: _notPassed
        };

        if (badge) {
            if (pending.length > 0) {
                badge.textContent = `대기 ${pending.length}건`;
                badge.style.display = '';
            } else {
                badge.style.display = 'none';
            }
        }

        // 검사 완료했지만 대기에 없는 "의심" 항목만 배너로 (정상 입고완료/취소는 제외)
        const _missItems = _excludedShow.map(x => ({ name: x.insp.paintName, lot: x.insp.lotNo, reason: x.reason }))
            .concat(_notPassed.map(x => ({ name: x.도료명, lot: x.LOT, reason: x.사유 })));
        const _missBannerHtml = _missItems.length
            ? `<div style="margin:10px 16px;padding:10px 12px;border-radius:8px;border:1px solid rgba(220,38,38,0.28);background:rgba(220,38,38,0.06);font-size:0.8rem;color:var(--text-secondary);line-height:1.5;">
                    <strong style="color:var(--accent-red,#dc2626);">⚠ 검사 완료했지만 입고 대기에 없는 도료 ${_missItems.length}건</strong>
                    ${_missItems.map(x => `<div>· ${_escapeHtml(x.name || '-')} / LOT ${_escapeHtml(x.lot || '-')} — ${_escapeHtml(x.reason)}</div>`).join('')}
                    <div style="margin-top:4px;color:var(--text-muted);">콘솔에서 <code>PaintInventoryModule.diagnosePaintStandby()</code> 로 상세 확인</div>
                </div>`
            : '';

        // 대기 품목이 없으면 완료 메시지 표시
        if (pending.length === 0) {
            body.innerHTML = _missBannerHtml + `
                <div style="display:flex;align-items:center;gap:10px;padding:18px;color:var(--accent-green);font-size:0.9rem;">
                    <span class="material-symbols-outlined">check_circle</span>
                    <span>입고 대기 품목이 없습니다. 모든 검사 완료품이 입고 처리되었습니다.</span>
                </div>`;
            return;
        }

        // 입고 대기 항목만 렌더링 (입고 완료된 항목 제외)
        body.innerHTML = _missBannerHtml + `
            <div style="display:flex;justify-content:flex-end;padding:10px 16px;border-bottom:1px solid var(--border-color);background:var(--bg-secondary);">
                <button class="btn btn-sm btn-outline" onclick="PaintInventoryModule.cancelAllPaintInspectionStandby()"
                    title="현재 입고 대기 목록을 모두 취소합니다. 검사 기록은 삭제하지 않습니다.">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;">cancel</span> 전체 취소
                </button>
            </div>
            <div class="data-table-wrapper">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>검사일</th>
                            <th>공급처</th>
                            <th>도료명</th>
                            <th>제조사 표기 LOT</th>
                            <th style="text-align:right;">입고수량</th>
                            <th>제조일자</th>
                            <th>유효기한</th>
                            <th style="text-align:center;">상태</th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                        ${pending.map(i => `
                            <tr style="background:rgba(245,158,11,0.06);">
                                <td style="font-size:0.82rem;">${(i.date || '').slice(0, 10)}</td>
                                <td style="font-size:0.82rem;">${i.supplier || '-'}</td>
                                <td><strong>${i.paintName || '-'}</strong></td>
                                <td style="font-family:monospace;">${i.lotNo || '-'}</td>
                                <td style="text-align:right; font-weight:700; color:var(--accent-blue);">${UIUtils.formatNumber(i.incomingQty || 0)}</td>
                                <td style="font-size:0.82rem;">${i.mfgDate || '-'}</td>
                                <td style="font-size:0.82rem;">${i.expDate || '-'}</td>
                                <td style="text-align:center;">
                                    ${_needsProdConfirm(i)
                                        ? (i.prodConfirmed
                                            ? '<span class="badge badge-success" style="background:#16a34a;color:#fff;">생산확인 완료</span>'
                                            : '<span class="badge badge-warning" style="background:#dc2626;color:#fff;">생산확인 대기</span>')
                                        : (_isShortUse(i.verdict)
                                            ? '<span class="badge badge-warning" style="background:#d97706;color:#fff;">단기소진 조건 입고 대기</span>'
                                            : '<span class="badge badge-warning" style="background:var(--accent-orange,#f59e0b);color:#fff;">입고대기</span>')}
                                </td>
                                <td>
                                    ${_needsProdConfirm(i) && !i.prodConfirmed
                                        ? (_canConfirmProdSchedule()
                                            ? `<button class="btn btn-sm btn-primary" onclick="PaintInventoryModule.confirmProdSchedule('${i.id}')">
                                                <span class="material-symbols-outlined" style="font-size:0.9rem;">fact_check</span> 생산 확인
                                               </button>`
                                            : `<span style="font-size:0.78rem;color:var(--text-muted);">생산관리자 확인 대기</span>`)
                                        : `<button class="btn btn-sm btn-primary" onclick="PaintInventoryModule.openIncomingFromInspection('${i.id}')">
                                            <span class="material-symbols-outlined" style="font-size:0.9rem;">add_circle</span> 입고 처리
                                           </button>`}
                                    <button class="btn btn-sm btn-outline" style="margin-left:6px;" onclick="PaintInventoryModule.cancelPaintInspectionStandby('${i.id}')">
                                        <span class="material-symbols-outlined" style="font-size:0.9rem;">cancel</span> 취소
                                    </button>
                                </td>
                            </tr>`).join('')}
                    </tbody>
                </table>
            </div>`;
    }

    // ── 도료 창고 출고 리스트업 (해당 일자 배합 등록 + 수동 추가 → 다중 선택 일괄 출고) ──────
    function _mixesForListupDate(date) {
        return (Storage.getAll(MIX_STORE) || [])
            .filter(m => m._docKind === PAINT_MIX_DOC_KIND && (!date || String(m.date || '').slice(0, 10) === date));
    }

    function _lotAvailableCans(materialId, prodLot) {
        if (!materialId || !prodLot) return 0;
        return Math.max(0, InvCalc.paintBalance(Storage.getAll(STORE) || [], materialId).lots[prodLot] || 0);
    }

    function _outgoingListupAlreadyDone(materialId, prodLot, paintMixId) {
        if (!materialId || !prodLot) return false;
        return (Storage.getAll(STORE) || []).some(r =>
            r.type === '출고' &&
            r.materialId === materialId &&
            (r.prodLot || r.lotNo) === prodLot &&
            (!paintMixId || r.paintMixId === paintMixId)
        );
    }

    function _buildOutgoingListupCandidates(date) {
        const rows = [];
        const materials = Storage.getAll(MATERIALS_STORE) || [];

        (Storage.getAll(DB.STORES.PAINT_OUTGOING_STANDBY) || [])
            .filter(r => r.status === '대기')
            .forEach(r => {
                rows.push({
                    key: 'sb__' + r.id,
                    source: 'standby',
                    standbyId: r.id,
                    materialId: r.materialId,
                    paintName: r.paintName || (materials.find(m => m.id === r.materialId) || {}).name || '',
                    prodLot: r.prodLot || '',
                    lotNo: r.lotNo || r.prodLot || '',
                    qty: Math.max(1, Number(r.quantity) || 1),
                    mixTarget: [r.carModel, r.partName].filter(Boolean).join(' · ') || '-',
                    paintMixId: r.paintMixId || '',
                    mixDate: String(r.date || '').slice(0, 10),
                    note: '이전 출고대기'
                });
            });

        _mixesForListupDate(date).forEach(mix => {
            (mix.usages || []).forEach((u, idx) => {
                if (!u.materialId) return;
                const prodLot = u.warehouseProdLot || u.prodLot || u.residualProdLot || '';
                if (prodLot && _outgoingListupAlreadyDone(u.materialId, prodLot, mix.id)) return;
                const warehouseCans = Number(u.warehouseCans) || 0;
                rows.push({
                    key: 'mx__' + mix.id + '__' + u.materialId + '__' + idx,
                    source: 'mix',
                    materialId: u.materialId,
                    paintName: u.paintName || (materials.find(m => m.id === u.materialId) || {}).name || '',
                    prodLot,
                    lotNo: u.lotNo || prodLot,
                    qty: warehouseCans > 0 ? warehouseCans : 1,
                    mixTarget: [mix.carModel, mix.partName].filter(Boolean).join(' · ') || '-',
                    paintMixId: mix.id,
                    mixDate: String(mix.date || '').slice(0, 10),
                    mixLine: mix.line || '',
                    operator: mix.operator || ''
                });
            });
        });

        (_outListupManualRows || []).forEach(r => rows.push(r));
        return rows;
    }

    function _fmtListupLotLabel(prodLot, avail) {
        if (!prodLot) return '-';
        return `${prodLot} (잔량 ${UIUtils.formatNumber(avail)}캔)`;
    }

    function _fmtListupAvail(avail, hasLot) {
        if (!hasLot) return '-';
        return `${UIUtils.formatNumber(avail)}캔`;
    }

    function _outListupLotOptions(materialId, selectedProdLot) {
        const lots = _activePaintLots(materialId).filter(l => l.qty > 0);
        if (!lots.length) return '<option value="">-- 재고 LOT 없음 --</option>';
        return '<option value="">-- LOT 선택 --</option>' +
            lots.map(l => {
                // 제조 LOT 형식(YYMMDD)이 아닌 버킷(DEV-LOT-001, 제조사 표기 LOT 등)은 잔량이 있다는 것만
                // 보여 주고 선택은 막는다 — 배합실 도료재고의 '조정'으로 올바른 LOT에 옮겨 정정한다.
                if (!_isPaintProdLot(l.prodLot)) {
                    return `<option value="" disabled>${_escapeHtml(l.prodLot)} (잔량 ${UIUtils.formatNumber(l.qty)}캔) · 수정 필요</option>`;
                }
                const sel = l.prodLot === selectedProdLot ? ' selected' : '';
                return `<option value="${_escapeHtml(l.prodLot)}"${sel}>${_escapeHtml(l.prodLot)} (잔량 ${UIUtils.formatNumber(l.qty)}캔)</option>`;
            }).join('');
    }

    function _currentListupDate() {
        const el = document.getElementById('paintOutListupDate');
        return (el && el.value) ? el.value : UIUtils.today();
    }

    function _formatListupDateTimeLabel(dateStr) {
        const d = dateStr || UIUtils.today();
        const now = new Date();
        return `${d} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    }

    function _jsArg(s) {
        return String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
    }

    function onOutgoingListupDateChange() {
        _outListupManualRows = [];
        renderPaintOutgoingListup();
    }

    function renderPaintOutgoingListup() {
        const body = document.getElementById('paintOutListupBody');
        const badge = document.getElementById('paintOutListupBadge');
        if (!body) return;

        const date = _currentListupDate();
        const rows = _buildOutgoingListupCandidates(date);
        const dtLabel = _formatListupDateTimeLabel(date);

        if (badge) {
            if (rows.length > 0) {
                badge.textContent = `${rows.length}건`;
                badge.style.display = '';
            } else {
                badge.style.display = 'none';
            }
        }

        const loginUser = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};
        if (!_workerOrderLoaded) {
            _workerOrderLoaded = true;
            _loadWorkerOrder().then(() => { if (document.getElementById('paintOutListupBody')) renderPaintOutgoingListup(); });
        }
        const workers = _eligibleWorkers();
        const defaultIssuer = loginUser.displayName || loginUser.username || '';
        const issuerOpts = '<option value="">-- 출고자 선택 --</option>' +
            workers.map(u => {
                const name = u.displayName || u.username || '';
                const sel = name === defaultIssuer ? ' selected' : '';
                return `<option value="${_escapeHtml(name)}"${sel}>${_escapeHtml(name)}</option>`;
            }).join('');

        const footerHtml = `
            <div style="padding:12px 16px;border-top:1px solid var(--border-color);background:var(--bg-secondary);display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;">
                <div class="form-group" style="margin:0;min-width:180px;flex:1 1 180px;">
                    <label class="form-label" style="font-size:0.75rem;">출고자 <span style="color:var(--accent-red);">*</span>${_workerOrderBtnHtml()}</label>
                    <select class="form-select" id="paintOutListupIssuer" style="font-size:0.85rem;">${issuerOpts}</select>
                </div>
                <button class="btn btn-primary" onclick="PaintInventoryModule.confirmPaintOutgoingListup()" style="white-space:nowrap;" ${rows.length ? '' : 'disabled'}>
                    <span class="material-symbols-outlined" style="font-size:18px;">logout</span> 출고 완료
                </button>
            </div>`;

        const infoHtml = `
            <div style="padding:12px 16px;background:rgba(37,99,235,0.06);border-bottom:1px solid rgba(37,99,235,0.15);font-size:0.82rem;color:var(--text-secondary);line-height:1.55;">
                <span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;color:var(--accent-blue);">info</span>
                <span style="margin-left:4px;">해당 요일·시간(<strong>${dtLabel}</strong>) 출고 목록입니다. 출고할 도료를 모두 선택한 뒤 <strong>출고 완료</strong>를 누르세요.</span>
            </div>`;

        if (!rows.length) {
            body.innerHTML = infoHtml + `
                <div style="display:flex;align-items:center;gap:10px;padding:18px;color:var(--text-muted);font-size:0.9rem;">
                    <span class="material-symbols-outlined">inventory_2</span>
                    <span>${date} 배합 등록 기준 출고 대상 도료가 없습니다. 아래에서 수동으로 추가하세요.</span>
                </div>
                ${_outListupManualAddBarHtml()}` + footerHtml;
            return;
        }

        body.innerHTML = infoHtml + `
            <div class="data-table-wrapper">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th style="width:42px;text-align:center;">
                                <input type="checkbox" id="paintOutListupCheckAll" checked
                                    onchange="PaintInventoryModule.toggleOutgoingListupAll(this.checked)" title="전체 선택">
                            </th>
                            <th>도료명</th>
                            <th>제조 LOT</th>
                            <th style="text-align:right;width:90px;">출고(캔)</th>
                            <th style="text-align:right;width:80px;">가용재고</th>
                            <th>배합 대상</th>
                            <th>구분</th>
                            <th style="width:48px;"></th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map(r => {
                            const avail = r.prodLot ? _lotAvailableCans(r.materialId, r.prodLot) : 0;
                            const lotCell = !r.prodLot
                                ? `<select class="form-select paint-out-listup-lot" data-key="${_escapeHtml(r.key)}"
                                    style="font-size:0.78rem;padding:4px 6px;min-width:120px;"
                                    onchange="PaintInventoryModule.updateOutgoingListupLot('${_jsArg(r.key)}', this.value)">
                                    ${_outListupLotOptions(r.materialId, r.prodLot)}
                                   </select>`
                                : `<span style="font-family:monospace;font-size:0.82rem;white-space:nowrap;${_isPaintProdLot(r.prodLot) ? '' : 'color:#dc2626;'}">${_escapeHtml(_fmtListupLotLabel(r.prodLot, avail))}</span>${_isPaintProdLot(r.prodLot) ? '' : _invalidProdLotBadge()}`;
                            const srcBadge = r.source === 'standby'
                                ? '<span style="font-size:0.65rem;background:#fee2e2;color:#dc2626;padding:1px 6px;border-radius:4px;">대기이관</span>'
                                : r.source === 'manual'
                                    ? '<span style="font-size:0.65rem;background:#e0e7ff;color:#4338ca;padding:1px 6px;border-radius:4px;">수동</span>'
                                    : '<span style="font-size:0.65rem;background:#dbeafe;color:#2563eb;padding:1px 6px;border-radius:4px;">배합</span>';
                            const removeBtn = r.source === 'manual'
                                ? `<button type="button" class="btn btn-xs btn-outline" title="삭제"
                                    onclick="PaintInventoryModule.removeOutgoingListupManualRow('${_jsArg(r.key)}')">
                                    <span class="material-symbols-outlined" style="font-size:14px;">close</span></button>`
                                : '';
                            return `
                            <tr class="paint-out-listup-row" data-key="${_escapeHtml(r.key)}"
                                data-material-id="${_escapeHtml(r.materialId)}"
                                data-prod-lot="${_escapeHtml(r.prodLot || '')}"
                                data-paint-mix-id="${_escapeHtml(r.paintMixId || '')}"
                                data-standby-id="${_escapeHtml(r.standbyId || '')}"
                                data-destination="${_escapeHtml(r.destination || '')}"
                                data-outsourcing-name="${_escapeHtml(r.outsourcingName || '')}"
                                data-memo="${_escapeHtml(r.memo || '')}"
                                data-source="${_escapeHtml(r.source)}">
                                <td style="text-align:center;">
                                    <input type="checkbox" class="paint-out-listup-chk" data-key="${_escapeHtml(r.key)}" checked>
                                </td>
                                <td><strong>${_escapeHtml(r.paintName || '-')}</strong></td>
                                <td>${lotCell}</td>
                                <td style="text-align:right;">
                                    <input type="number" class="form-input paint-out-listup-qty" data-key="${_escapeHtml(r.key)}"
                                        value="${r.qty || 1}" min="1" step="1"
                                        style="width:72px;text-align:right;font-weight:700;padding:4px 6px;font-size:0.85rem;">
                                </td>
                                <td style="text-align:right;font-size:0.82rem;color:${avail > 0 ? 'var(--accent-green)' : 'var(--accent-red)'};">
                                    ${_fmtListupAvail(avail, !!r.prodLot)}
                                </td>
                                <td style="font-size:0.82rem;">${r.destination === OUTSOURCING_DEST
                                    ? '<span style="font-size:0.68rem;background:#ccfbf1;color:#0f766e;padding:1px 6px;border-radius:4px;font-weight:700;margin-right:4px;">외주출고</span>'
                                    : ''}${_escapeHtml(r.mixTarget || '-')}</td>
                                <td style="font-size:0.78rem;">${srcBadge}<div style="color:var(--text-muted);margin-top:2px;">${r.mixDate || date}</div></td>
                                <td style="text-align:center;">${removeBtn}</td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>
            ${_outListupManualAddBarHtml()}` + footerHtml;
    }

    function _outListupManualAddBarHtml() {
        const materials = Storage.getAll(MATERIALS_STORE) || [];
        const matOpts = '<option value="">-- 도료 선택 --</option>' +
            materials.map(m => `<option value="${m.id}">${_escapeHtml(m.name)} (${_escapeHtml(m.supplier || '-')})</option>`).join('');
        return `
            <div style="padding:10px 16px;border-top:1px dashed var(--border-color);display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;background:var(--bg-primary);">
                <span style="font-size:0.78rem;font-weight:700;color:var(--text-muted);align-self:center;">+ 수동 추가</span>
                <select class="form-select" id="paintOutListupAddMat" style="font-size:0.82rem;min-width:160px;flex:1 1 160px;"
                    onchange="PaintInventoryModule.onOutgoingListupAddMatChange()">${matOpts}</select>
                <select class="form-select" id="paintOutListupAddLot" style="font-size:0.82rem;min-width:130px;width:130px;">
                    <option value="">-- LOT --</option>
                </select>
                <input type="number" class="form-input" id="paintOutListupAddQty" value="1" min="1" step="1"
                    style="width:64px;text-align:right;font-size:0.85rem;padding:4px 6px;" placeholder="캔">
                <button type="button" class="btn btn-sm btn-outline" onclick="PaintInventoryModule.addOutgoingListupManualRow()">
                    <span class="material-symbols-outlined" style="font-size:16px;">add</span> 목록에 추가
                </button>
            </div>`;
    }

    function onOutgoingListupAddMatChange() {
        const matId = (document.getElementById('paintOutListupAddMat') || {}).value || '';
        const lotSel = document.getElementById('paintOutListupAddLot');
        if (!lotSel) return;
        lotSel.innerHTML = _outListupLotOptions(matId, '');
    }

    function toggleOutgoingListupAll(checked) {
        document.querySelectorAll('.paint-out-listup-chk').forEach(el => { el.checked = checked; });
    }

    function updateOutgoingListupLot(key, prodLot) {
        const row = document.querySelector('.paint-out-listup-row[data-key="' + key.replace(/"/g, '\\"') + '"]');
        if (!row) return;
        row.dataset.prodLot = prodLot || '';
        const matId = row.dataset.materialId || '';
        const avail = prodLot ? _lotAvailableCans(matId, prodLot) : 0;
        const availCell = row.querySelector('td:nth-child(5)');
        if (availCell) {
            availCell.textContent = prodLot ? _fmtListupAvail(avail, true) : '-';
            availCell.style.color = avail > 0 ? 'var(--accent-green)' : 'var(--accent-red)';
        }
    }

    function addOutgoingListupManualRow() {
        const matId = (document.getElementById('paintOutListupAddMat') || {}).value || '';
        const prodLot = (document.getElementById('paintOutListupAddLot') || {}).value || '';
        const qty = Math.max(1, parseInt((document.getElementById('paintOutListupAddQty') || {}).value || '1', 10) || 1);
        if (_addToOutgoingListup({ materialId: matId, prodLot, qty, mixTarget: '수동 추가' })) {
            UIUtils.toast('출고 목록에 추가했습니다.', 'info');
        }
    }

    function removeOutgoingListupManualRow(key) {
        _outListupManualRows = (_outListupManualRows || []).filter(r => r.key !== key);
        renderPaintOutgoingListup();
    }

    async function confirmPaintOutgoingListup() {
        await _loadConcessions(); // 만료 LOT 특채 여부 판정에 필요
        const issuer = ((document.getElementById('paintOutListupIssuer') || {}).value || '').trim();
        if (!issuer) {
            UIUtils.toast('출고자 이름을 선택하세요.', 'warning');
            return;
        }

        const checkedRows = [];
        document.querySelectorAll('.paint-out-listup-chk:checked').forEach(chk => {
            const key = chk.dataset.key || '';
            const row = document.querySelector('.paint-out-listup-row[data-key="' + key.replace(/"/g, '\\"') + '"]');
            if (!row) return;
            const lotSel = row.querySelector('.paint-out-listup-lot');
            const prodLot = lotSel ? lotSel.value : (row.dataset.prodLot || '');
            const qtyEl = row.querySelector('.paint-out-listup-qty');
            const qty = Math.max(1, parseInt(qtyEl ? qtyEl.value : '1', 10) || 1);
            checkedRows.push({
                key,
                materialId: row.dataset.materialId || '',
                prodLot,
                qty,
                paintMixId: row.dataset.paintMixId || '',
                standbyId: row.dataset.standbyId || '',
                source: row.dataset.source || '',
                destination: row.dataset.destination === OUTSOURCING_DEST ? OUTSOURCING_DEST : '',
                outsourcingName: row.dataset.outsourcingName || '',
                memo: row.dataset.memo || ''
            });
        });

        if (!checkedRows.length) {
            UIUtils.toast('출고할 도료를 1건 이상 선택하세요.', 'warning');
            return;
        }

        for (const item of checkedRows) {
            if (!item.prodLot) {
                UIUtils.toast('제조 LOT가 선택되지 않은 항목이 있습니다.', 'warning');
                return;
            }
            if (!_isPaintProdLot(item.prodLot)) { _toastInvalidProdLot(item.prodLot); return; }
            const expiredOn = _expiredLotDate(item.materialId, item.prodLot);
            if (expiredOn) { _toastExpiredBlocked(item.prodLot, expiredOn); return; }
            const avail = _lotAvailableCans(item.materialId, item.prodLot);
            if (item.qty > avail) {
                UIUtils.toast(`재고 부족: LOT ${item.prodLot} 가용 ${UIUtils.formatNumber(avail)}캔, 요청 ${UIUtils.formatNumber(item.qty)}캔`, 'error');
                return;
            }
        }

        // 배합실에 잔량이 있는 도료의 출고 — 출고가 반영되기 전에 잔량을 잡아 둔다(관리자 알림·경고용)
        const residualPriors = [];
        for (const item of checkedRows) {
            if (item.paintMixId || item.destination === OUTSOURCING_DEST) continue;
            const sm = await _getMixRoomSummary(item.materialId, false);
            if (!sm || !sm.ready || sm.totalG <= 0) continue;
            const m = (Storage.getAll(MATERIALS_STORE) || []).find(x => x.id === item.materialId);
            residualPriors.push({ materialId: item.materialId, paintName: m ? m.name : '', prodLot: item.prodLot, qty: item.qty, summary: sm });
        }
        if (residualPriors.length && !(await _confirmResidualOutgoing(residualPriors))) return;

        const listupDate = _currentListupDate();
        const date = _paintInvSaveDate(listupDate);
        const loginUser = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};
        const processedBy = loginUser.displayName || loginUser.username || issuer;
        const txOps = [];
        checkedRows.forEach(item => {
            const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === item.materialId);
            const inspDate = _resolveInspDate({
                materialId: item.materialId,
                prodLot: item.prodLot,
                lotNo: item.prodLot,
                type: '출고'
            });
            const isOutsourcing = item.destination === OUTSOURCING_DEST && !!item.outsourcingName;
            const recId = Storage.generateId();
            // 만료 LOT을 특채로 출고하면 이력에 특채 근거를 남긴다
            const lotExp = _lotExpDate(item.materialId, item.prodLot);
            const concession = lotExp && lotExp < _todayIso() ? _activeConcession(item.materialId, item.prodLot) : null;
            const concessionMemo = concession ? `[특채 ~${concession.until}] ${concession.reason || ''}`.trim() : '';
            txOps.push({
                store: STORE,
                op: 'add',
                data: {
                    id: recId,
                    date,
                    destination: isOutsourcing ? OUTSOURCING_DEST : undefined,
                    outsourcingName: isOutsourcing ? item.outsourcingName : undefined,
                    memo: [concessionMemo, item.memo].filter(Boolean).join(' · ') || undefined,
                    expiryConcession: concession || undefined,
                    type: '출고',
                    materialId: item.materialId,
                    lotNo: item.prodLot,
                    prodLot: item.prodLot,
                    quantity: item.qty,
                    unit: 'CAN',
                    warehouseCans: item.qty,
                    packUnit: mat ? (Number(mat.packUnit) || 0) : 0,
                    source: isOutsourcing ? '도료 창고 외주출고' : '도료 창고 리스트업 출고',
                    paintMixId: item.paintMixId || '',
                    inspDate: inspDate || '',
                    issuedBy: issuer,
                    processedBy: processedBy
                }
            });
            if (isOutsourcing && typeof SalesOutsourcingModule !== 'undefined' && SalesOutsourcingModule.ledgerOp) {
                txOps.push(SalesOutsourcingModule.ledgerOp({
                    date: listupDate, dateTime: date, type: '출고', category: '도료',
                    partner: item.outsourcingName,
                    paintName: mat ? mat.name : '', materialId: item.materialId,
                    lotNo: item.prodLot, qty: item.qty, unit: 'CAN', note: item.memo || '',
                    refStore: STORE, refId: recId, processedBy: issuer
                }));
            }
            if (item.standbyId) {
                txOps.push({
                    store: DB.STORES.PAINT_OUTGOING_STANDBY,
                    op: 'update',
                    id: item.standbyId,
                    data: { status: '출고완료', processedBy: processedBy, issuedBy: issuer, processedAt: new Date().toISOString() }
                });
            }
        });

        await Storage.executeTransaction(txOps);
        const doneKeys = new Set(checkedRows.map(r => r.key));
        _outListupManualRows = (_outListupManualRows || []).filter(r => !doneKeys.has(r.key));
        _notifyPaintOutgoing(checkedRows, issuer);
        UIUtils.toast(`출고 ${checkedRows.length}건 완료 (출고자: ${issuer})`, 'success');
        if (residualPriors.length) {
            UIUtils.toast('배합실에 잔량이 남아 있는 도료를 출고했습니다: ' + residualPriors.map(function(r) { return r.paintName; }).join(', ')
                + ' — 관리자에게 알림이 발송됩니다.', 'warning');
            if (typeof PaintMixModule !== 'undefined' && PaintMixModule.notifyOutgoingWithResidual) {
                PaintMixModule.notifyOutgoingWithResidual(residualPriors);
            }
        }
        await _refreshAfterStockChange(listupDate);
    }

    // 출고 완료 직전 확인창 — 배합실에 잔량이 있는 도료가 포함되면 한 번 더 묻는다.
    // UIUtils.confirm 은 X로 닫아도 Enter 키 처리가 남아 나중에 출고될 수 있어, 버튼으로만 진행되는 모달을 쓴다.
    function _confirmResidualOutgoing(priors) {
        return new Promise(function(resolve) {
            const f = UIUtils.formatNumber;
            const rows = priors.map(function(r) {
                const lots = r.summary.lots.map(function(l) { return l.lotNo + ' ' + f(l.balanceG) + 'g'; }).join(' · ');
                return '<li style="margin-bottom:6px;"><strong>' + _escapeHtml(r.paintName || '-') + '</strong> 출고 ' + f(r.qty) + '캔 (LOT ' + _escapeHtml(r.prodLot || '-') + ')'
                    + '<br>배합실 잔량 <b style="color:#b91c1c;">' + f(r.summary.totalG) + 'g</b> <span style="font-size:0.8rem;color:var(--text-muted);">' + _escapeHtml(lots) + '</span></li>';
            }).join('');
            const finish = function(ok) { UIUtils.closeModal(); resolve(ok); };
            UIUtils.showModal({
                title: '배합실 잔량 경고',
                body: '<p style="margin:0 0 8px;font-size:0.9rem;">아래 도료는 배합실에 잔량이 남아 있습니다. 그래도 출고하시겠습니까?</p>'
                    + '<ul style="margin:0;padding-left:18px;font-size:0.85rem;">' + rows + '</ul>'
                    + '<p style="margin:8px 0 0;font-size:0.8rem;color:var(--text-muted);">출고하면 관리자에게 알림이 발송됩니다.</p>',
                buttons: [
                    { label: '그래도 출고', class: 'btn-danger', onClick: function() { finish(true); } },
                    { label: '취소', class: 'btn-secondary', onClick: function() { finish(false); } }
                ]
            });
        });
    }

    function _notifyPaintOutgoing(items, issuer) {
        if (!items || !items.length) return;
        if (typeof AuthModule === 'undefined') return;
        try {
            const materials = Storage.getAll(MATERIALS_STORE) || [];
            const opts = {
                logLabel: '도료 출고',
                title: '도료 창고 출고 ' + items.length + '건',
                intro: '도료 창고에서 출고가 완료되었습니다.' + (issuer ? '\n출고자: ' + issuer : ''),
                idOf: function (item) {
                    return String((item && (item.id || item.key || item.prodLot || item.materialId)) || '');
                },
                formatLine: function (item) {
                    const mat = materials.find(function (m) { return m.id === item.materialId; }) || {};
                    const name = mat.name || item.paintName || '-';
                    return '- ' + name +
                        (mat.supplier ? ' (' + mat.supplier + ')' : '') +
                        ' · LOT ' + (item.prodLot || '-') +
                        ' · ' + UIUtils.formatNumber(item.qty) + '캔' +
                        (item.destination === OUTSOURCING_DEST ? ' → 외주처 ' + (item.outsourcingName || '') : '');
                }
            };
            if (typeof AuthModule.sendKindNotify === 'function') {
                AuthModule.sendKindNotify('paint_out', items, opts);
                return;
            }
            const recipients = AuthModule.getIncomingInspNotifyRecipientIds
                ? AuthModule.getIncomingInspNotifyRecipientIds('paint_out')
                : [];
            if (!recipients.length) return;
            AuthModule.sendInternalMessage({
                targetType: 'user',
                targetIds: recipients,
                title: opts.title,
                body: [opts.intro, '', items.map(opts.formatLine).join('\n')].join('\n'),
                category: 'paint_out',
                priority: 'high'
            });
        } catch (e) {
            console.warn('[PaintInventory] 도료 출고 통보 실패:', e);
        }
    }

    function renderPaintOutgoingStandby() { renderPaintOutgoingListup(); }

    async function confirmPaintOutgoingStandby(id) {
        const chk = document.querySelector('.paint-out-listup-chk[data-key="sb__' + id + '"]');
        if (chk) {
            document.querySelectorAll('.paint-out-listup-chk').forEach(c => { c.checked = false; });
            chk.checked = true;
            await confirmPaintOutgoingListup();
            return;
        }
        renderPaintOutgoingListup();
    }

    function cancelPaintOutgoingStandby(id) {
        UIUtils.confirm('이 출고 대기 항목을 취소하시겠습니까?', async () => {
            const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};
            await Storage.update(DB.STORES.PAINT_OUTGOING_STANDBY, id, {
                status: '취소',
                canceledAt: new Date().toISOString(),
                canceledBy: user.displayName || user.username || ''
            });
            UIUtils.toast('취소되었습니다.', 'info');
            renderPaintOutgoingListup();
        });
    }

    function cancelAllPaintOutgoingStandby() {
        const pending = (Storage.getAll(DB.STORES.PAINT_OUTGOING_STANDBY) || []).filter(r => r.status === '대기');
        if (!pending.length) return;
        UIUtils.confirm(`이전 출고 대기 ${pending.length}건을 목록에서 제외(취소)하시겠습니까?`, async () => {
            for (const r of pending) {
                await Storage.update(DB.STORES.PAINT_OUTGOING_STANDBY, r.id, {
                    status: '취소',
                    canceledAt: new Date().toISOString()
                });
            }
            UIUtils.toast('전체 취소되었습니다.', 'info');
            renderPaintOutgoingListup();
        });
    }

    // ── 특채 도료 — 생산 일정 소모 확인 후 입고 허용 ─────────────────
    function confirmProdSchedule(inspId) {
        if (!_canConfirmProdSchedule()) {
            UIUtils.toast('생산 일정 확인은 생산관리자·품질관리자만 가능합니다.', 'warning');
            return;
        }
        const insp = Storage.getById(DB.STORES.PAINT_INCOMING_INSPECTIONS, inspId);
        if (!insp) { UIUtils.toast('검사 정보를 찾을 수 없습니다.', 'error'); return; }
        if (!_needsProdConfirm(insp)) {
            UIUtils.toast('단기소진 조건 입고(6개월 이상) 건만 생산 확인이 필요합니다.', 'warning');
            return;
        }
        if (insp.prodConfirmed) {
            UIUtils.toast('이미 생산 확인이 완료된 건입니다.', 'info');
            return;
        }

        const user = AuthModule.getCurrentUser();
        const confirmer = user ? (user.displayName || user.username || '') : '';

        UIUtils.showModal(
            '생산 일정 소모 확인',
            `<div style="padding:4px 0;">
                <div style="padding:12px 14px;background:#fff7ed;border:1px solid #fdba74;border-radius:8px;margin-bottom:14px;">
                    <div style="font-weight:700;color:#c2410c;margin-bottom:4px;">단기소진 조건 입고 도료 — 생산 일정 소모 가능 여부 확인</div>
                    <div style="font-size:0.85rem;color:var(--text-secondary);">
                        <strong>${insp.paintName || '-'}</strong> (${insp.supplier || '-'})<br>
                        LOT: ${insp.lotNo || '-'} / 수량: ${UIUtils.formatNumber(insp.incomingQty || 0)}<br>
                        제조일: ${insp.mfgDate || '-'} / 유효기간 확인: ${insp.expDateCheck || '-'}
                    </div>
                </div>
                <div class="form-group">
                    <label class="form-label">확인 내용 <span style="color:var(--accent-red)">*</span></label>
                    <textarea class="form-input" id="piProdConfirmNote" rows="3"
                        placeholder="생산 일정에 소모 가능한지 확인 내용을 입력하세요. (예: 7월 도장 계획에 투입 가능)"
                        style="resize:vertical;min-height:72px;"></textarea>
                </div>
                <div style="font-size:0.78rem;color:var(--text-muted);">확인자: ${confirmer || '-'}</div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="PaintInventoryModule._saveProdConfirm('${inspId}')">생산 확인 완료</button>`,
            '520px'
        );
    }

    async function _saveProdConfirm(inspId) {
        if (!_canConfirmProdSchedule()) {
            UIUtils.toast('생산 일정 확인 권한이 없습니다.', 'warning');
            return;
        }
        const noteEl = document.getElementById('piProdConfirmNote');
        const note = noteEl ? noteEl.value.trim() : '';
        if (!note) {
            UIUtils.toast('생산 일정 소모 확인 내용을 입력하세요.', 'warning');
            return;
        }
        const user = AuthModule.getCurrentUser();
        const confirmer = user ? (user.displayName || user.username || '') : '';
        await Storage.update(DB.STORES.PAINT_INCOMING_INSPECTIONS, inspId, {
            prodConfirmed: true,
            prodConfirmedAt: new Date().toISOString(),
            prodConfirmedBy: confirmer,
            prodConfirmNote: note
        });
        UIUtils.closeModal();
        UIUtils.toast('생산 일정 확인이 완료되었습니다. 입고 처리가 가능합니다.', 'success');
        renderPaintInspStandby();
    }

    // 제조 LOT 실시간 유효성 표시
    function validateProdLot(input) {
        const msg = document.getElementById('addPaintInvProdLotMsg');
        if (!msg) return;
        const val = input.value;
        if (val.length < 6) {
            msg.innerHTML = '';
            input.style.borderColor = '';
            return;
        }
        const mm = parseInt(val.slice(2, 4), 10);
        const dd = parseInt(val.slice(4, 6), 10);
        const yy = val.slice(0, 2);
        if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
            msg.innerHTML = `<span style="color:var(--accent-red);">⚠ 유효하지 않은 날짜입니다 (월: ${mm}, 일: ${dd})</span>`;
            input.style.borderColor = 'var(--accent-red)';
        } else {
            msg.innerHTML = `<span style="color:var(--accent-green);">✓ 20${yy}년 ${String(mm).padStart(2,'0')}월 ${String(dd).padStart(2,'0')}일</span>`;
            input.style.borderColor = 'var(--accent-green)';
        }
    }

    // type="text" date 입력 자동 포맷 (숫자 입력 → YYYY-MM-DD 형식 삽입)
    function _onDateInput(input) {
        let v = input.value.replace(/\D/g, '').slice(0, 8);
        if (v.length >= 5) v = v.slice(0, 4) + '-' + v.slice(4, 6) + '-' + v.slice(6, 8);
        else if (v.length >= 3) v = v.slice(0, 4) + '-' + v.slice(4);
        input.value = v;
    }

    // 제조일자 입력 자동 포맷 + prodLot/유효기한 자동 계산
    function _onMfgDateInput(input) {
        _onDateInput(input);
        if (input.value.length === 10) {
            autoFillProdLot(input.value);
            _autoFillExpDate(input.value);
        }
    }

    // 제조일자(YYYY-MM-DD) → 제조 LOT(YYMMDD) + 유효기한 자동 계산
    function autoFillProdLot(dateVal) {
        const prodLotEl = document.getElementById('addPaintInvProdLot');
        if (!prodLotEl) return;
        if (!dateVal) { prodLotEl.placeholder = '제조 LOT'; return; }
        // YYYY-MM-DD → YYMMDD
        const m = dateVal.match(/^(\d{2})(\d{2})-(\d{2})-(\d{2})$/);
        if (m) {
            prodLotEl.value = m[2] + m[3] + m[4]; // YY + MM + DD
        }
        // 유효기한 자동 계산 (도료 마스터의 shelfLife 기준)
        _autoFillExpDate(dateVal);
    }

    // 선택된 도료의 shelfLife + 제조일자로 유효기한 자동 입력 (항상 덮어씀)
    function _autoFillExpDate(mfgDate) {
        const expEl = document.getElementById('addPaintInvExpDate');
        if (!expEl) return;
        const matId = (document.getElementById('addPaintInvMaterial') || {}).value;
        if (!matId || !mfgDate) return;
        const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === matId);
        if (!mat || !mat.shelfLife) return;
        const months = _parseShelfLifeMonths(mat.shelfLife);
        if (!months) return;
        const expDate = _addMonths(mfgDate, months);
        if (expDate) expEl.value = expDate;
    }

    // 도료 검사 기록으로부터 입고 모달 자동 채움
    function openIncomingFromInspection(inspId) {
        const insp = Storage.getById(DB.STORES.PAINT_INCOMING_INSPECTIONS, inspId);
        if (!insp) { UIUtils.toast('검사 정보를 찾을 수 없습니다.', 'error'); return; }
        if (_needsProdConfirm(insp) && !insp.prodConfirmed) {
            UIUtils.toast('단기소진 조건 입고 도료는 생산 일정 소모 확인 후 입고할 수 있습니다.', 'warning');
            return;
        }

        const inspSupplier = _normalizeText(insp.supplier || insp.supplierName || '');
        const inspPaintName = _normalizeText(insp.paintName || insp.name || '');
        const norm = v => _normalizeText(v).toUpperCase();

        // 검사 기록의 supplier가 마스터와 다를 수 있으므로 paintName 정규화 매칭 우선
        const materials = Storage.getAll(MATERIALS_STORE);
        const mat = materials.find(m => norm(m.name) === norm(inspPaintName) && norm(m.supplier) === norm(inspSupplier))
                 || materials.find(m => norm(m.name) === norm(inspPaintName));

        // 실제 사용할 supplier는 마스터 기준으로 결정
        const resolvedSupplier = mat ? (mat.supplier || inspSupplier || '') : inspSupplier;

        window._sourceInspectionId = inspId;
        showRegistrationModal('입고');
        setTimeout(() => {
            const supplierSel = document.getElementById('addPaintInvSupplier');
            if (supplierSel) {
                if (resolvedSupplier && ![...supplierSel.options].some(opt => opt.value === resolvedSupplier)) {
                    supplierSel.insertAdjacentHTML('beforeend', `<option value="${_escapeHtml(resolvedSupplier)}">${_escapeHtml(resolvedSupplier)}</option>`);
                }
                supplierSel.value = resolvedSupplier;
                PaintInventoryModule.onSupplierChange('입고');
            }
            setTimeout(() => {
                const matSel = document.getElementById('addPaintInvMaterial');
                if (matSel && mat) {
                    if (![...matSel.options].some(opt => opt.value === mat.id)) {
                        matSel.insertAdjacentHTML('beforeend', `<option value="${_escapeHtml(mat.id)}">${_escapeHtml(mat.name || inspPaintName)}</option>`);
                    }
                    matSel.value = mat.id;
                    PaintInventoryModule.onMaterialChange('입고');
                } else if (matSel && inspPaintName) {
                    matSel.innerHTML = `<option value="">마스터 미등록: ${_escapeHtml(inspPaintName)}</option>`;
                    UIUtils.toast(`도료 마스터에서 "${inspPaintName}"을 찾을 수 없습니다. 관리/설정에서 도료를 먼저 등록해주세요.`, 'warning');
                }
                setTimeout(() => {
                    const lotInput = document.getElementById('addPaintInvLot');
                    const qtyInput = document.getElementById('addPaintInvQty');
                    const mfgInput = document.getElementById('addPaintInvMfgDate');
                    const expInput = document.getElementById('addPaintInvExpDate');
                    if (lotInput) lotInput.value = insp.lotNo       || '';
                    if (qtyInput) qtyInput.value = insp.incomingQty || '';
                    if (mfgInput) mfgInput.value = _toIsoDate(insp.mfgDate);
                    if (expInput) expInput.value = _toIsoDate(insp.expDate);
                    autoFillProdLot(_toIsoDate(insp.mfgDate));
                    const inspDateInput = document.getElementById('addPaintInvInspDate');
                    if (inspDateInput) inspDateInput.value = (insp.date || '').slice(0, 10);
                    // ✓ 표시용(type=date)과 별개로, 저장에는 시간 포함 전체 일시를 그대로 넘긴다.
                    const inspDateFullInput = document.getElementById('addPaintInvInspDateFull');
                    if (inspDateFullInput) inspDateFullInput.value = insp.date || '';
                }, 80);
            }, 80);
        }, 80);
    }

    function openIncomingModal() {
        window._sourceInspectionId = null;
        showRegistrationModal('입고');
    }

    function openOutgoingModal() {
        window._sourceInspectionId = null;
        showRegistrationModal('출고');
    }

    function showRegistrationModal(type) {
        const materials = Storage.getAll(MATERIALS_STORE);

        if (materials.length === 0) {
            UIUtils.toast('등록된 도료 정보가 없습니다. 관리/설정에서 도료를 먼저 등록해주세요.', 'warning');
            return;
        }

        const suppliers = [...new Set(materials.map(m => m.supplier).filter(Boolean))].sort();
        const supplierOptions = suppliers.map(s => `<option value="${s}">${s}</option>`).join('');

        UIUtils.showModal(`도료 ${type} 등록`, `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">날짜</label>
                    <input type="date" class="form-input" id="addPaintInvDate" value="${UIUtils.today()}">
                </div>
                ${type === '입고' ? `
                <div class="form-group">
                    <label class="form-label">수입검사일 <span style="font-size:0.75rem;color:var(--text-muted);font-weight:400;">(검사 연동 시 자동)</span></label>
                    <input type="date" class="form-input" id="addPaintInvInspDate" readonly style="background:var(--bg-secondary);cursor:default;">
                    <!-- ✓ type="date" 입력은 시:분을 담을 수 없어 저장 시 시간이 통째로 날아간다.
                         실제 저장에 쓰는 전체 일시(시간 포함)는 이 hidden 필드에 따로 보존한다. -->
                    <input type="hidden" id="addPaintInvInspDateFull" value="">
                </div>` : '<div class="form-group" style="visibility:hidden;"></div>'}
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">구매처 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="addPaintInvSupplier"
                            onchange="PaintInventoryModule.onSupplierChange('${type}')">
                        <option value="">-- 구매처 선택 --</option>
                        ${supplierOptions}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료명 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="addPaintInvMaterial" 
                            onchange="PaintInventoryModule.onMaterialChange('${type}')">
                        <option value="">-- 구매처 먼저 선택 --</option>
                    </select>
                </div>
            </div>
            <div id="stockInfoArea" style="margin-bottom:15px; display:none;">
                <div style="background:var(--bg-primary); padding:12px; border-radius:8px; border:1px solid var(--border-color);">
                    <div style="display:flex; justify-content:space-between; margin-bottom:8px;">
                        <span style="font-weight:600; font-size:0.9rem;">현재고 정보</span>
                        <span id="totalStockDisplay" style="color:var(--accent-blue); font-weight:700;">-</span>
                    </div>
                    <div id="lotStockList" style="font-size:0.8rem; color:var(--text-secondary); max-height:100px; overflow-y:auto;">
                        <!-- LOT별 재고 목록 -->
                    </div>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">포장 용량 (자동)</label>
                    <input type="text" class="form-input" id="addPaintInvPackUnit" readonly style="background:var(--bg-secondary);" placeholder="도료를 선택하세요">
                </div>
                <div class="form-group">
                    <label class="form-label">
                        ${type === '출고'
                            ? '제조 LOT <span style="color:var(--accent-red)">*</span>'
                            : '제조사 표기 LOT <span style="font-size:0.75rem;color:var(--text-muted);font-weight:400;margin-left:4px;">(선택)</span>'}
                    </label>
                    ${type === '출고'
                ? `<select class="form-select" id="addPaintInvLot" onchange="PaintInventoryModule.onLotSelectChange(); PaintInventoryModule.checkStockLive('add');"><option value="">-- 도료 먼저 선택 --</option></select>`
                : `<input type="text" class="form-input" id="addPaintInvLot" placeholder="공급사 LOT 코드 (선택)">`
            }
                    <div id="addPaintInvLotMsg" style="font-size:0.75rem;margin-top:5px;min-height:16px;"></div>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수량 <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="addPaintInvQty" min="0" placeholder="0" oninput="PaintInventoryModule.checkStockLive('add')">
                </div>
                <div class="form-group" style="visibility:hidden;"></div>
            </div>
            ${type === '입고' ? `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">제조일자 <span style="color:var(--accent-red)">*</span> <span style="font-size:0.75rem;color:var(--text-muted);font-weight:400;">— 제조 LOT(YYMMDD) 자동 생성</span></label>
                    <input type="text" class="form-input" id="addPaintInvMfgDate"
                        placeholder="YYYY-MM-DD" maxlength="10" inputmode="numeric"
                        oninput="PaintInventoryModule._onMfgDateInput(this)"
                        onchange="PaintInventoryModule.autoFillProdLot(this.value)">
                </div>
                <div class="form-group">
                    <label class="form-label">유효기한</label>
                    <input type="text" class="form-input" id="addPaintInvExpDate"
                        placeholder="YYYY-MM-DD" maxlength="10" inputmode="numeric"
                        oninput="PaintInventoryModule._onDateInput(this)">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">입고자 <span style="font-size:.78rem;color:var(--text-muted);font-weight:400;">(선택)</span>${_workerOrderBtnHtml()}</label>
                    <select class="form-select" id="addPaintInvReceivedBy">
                        <option value="">-- 선택 --</option>
                    </select>
                </div>
                <div class="form-group" style="visibility:hidden;"></div>
            </div>` : ''}
            ${type === '출고' ? `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">출고자 <span style="font-size:.78rem;color:var(--text-muted);font-weight:400;">(선택)</span>${_workerOrderBtnHtml()}</label>
                    <select class="form-select" id="addPaintInvIssuedBy">
                        <option value="">-- 선택 --</option>
                    </select>
                </div>
                <div class="form-group" style="visibility:hidden;"></div>
            </div>` : ''}
            <div id="addPaintInvStockWarning" style="display:none; margin-top:10px; padding:12px; background:rgba(244, 67, 54, 0.1); border:1px solid var(--accent-red); border-radius:6px; color:var(--accent-red); font-size:0.875rem;">
                <div style="display:flex; align-items:center; gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:20px;">error</span>
                    <strong>재고 부족 주의</strong>
                </div>
                <p id="addPaintInvStockMsg" style="margin:5px 0 0 28px;"></p>
            </div>
            <div id="fifoWarning" style="display:none; margin-top:10px; padding:10px; background:rgba(255, 152, 0, 0.1); border:1px solid var(--accent-orange); border-radius:6px; color:var(--accent-orange); font-size:0.85rem;">
                <div style="display:flex; align-items:center; gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;">warning</span>
                    <strong>선입선출(FIFO) 경고</strong>
                </div>
                <p id="fifoWarningMsg" style="margin:5px 0 0 26px;"></p>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="PaintInventoryModule.saveNew('${type}')">${type === '출고' ? '출고 목록에 추가' : '등록'}</button>
        `);
        // 모달 DOM 삽입 후 작업자 목록 채우기
        setTimeout(() => _fillWorkerSelect(type), 0);
    }

    // ── 입·출고자 후보: 도료 창고 입력 권한자 + MES 관리자가 정한 표시 순서 ──
    const WORKER_ORDER_KEY = 'paint_inv_worker_order';
    let _workerOrder = [];
    let _workerOrderLoaded = false;

    async function _loadWorkerOrder() {
        try {
            const v = await Storage.getConfigValue(WORKER_ORDER_KEY);
            _workerOrder = Array.isArray(v) ? v.map(String) : [];
        } catch (e) { _workerOrder = []; }
    }

    function _workerName(u) { return String((u && (u.displayName || u.username)) || ''); }

    /** 도료 창고에 입력 권한이 있는 사용자 — 저장된 순서대로, 순서가 없는 사용자는 뒤에 */
    function _eligibleWorkers() {
        const users = (typeof AuthModule !== 'undefined' ? AuthModule.getUsers() : []) || [];
        const TARGET_ROLES = ['paint_line_op', 'logistics_worker'];
        const list = users.filter(u => {
            if (u.active === false) return false;
            if (typeof AuthModule !== 'undefined' && typeof AuthModule.canUserWritePage === 'function') {
                return AuthModule.canUserWritePage(u, 'paint-inventory');
            }
            const roles = [...(Array.isArray(u.roles) ? u.roles : []), u.role].filter(Boolean);
            return roles.some(r => TARGET_ROLES.includes(r) || String(r).indexOf('물류') >= 0);
        });
        const rank = u => { const i = _workerOrder.indexOf(_workerName(u)); return i < 0 ? 1e6 : i; };
        return list.map((u, i) => ({ u: u, i: i })).sort((a, b) => (rank(a.u) - rank(b.u)) || (a.i - b.i)).map(x => x.u);
    }

    function _isMesAdmin() {
        return typeof AuthModule !== 'undefined' && typeof AuthModule.isAdminUser === 'function' && AuthModule.isAdminUser();
    }

    function _workerOrderBtnHtml() {
        if (!_isMesAdmin()) return '';
        return ' <button type="button" class="btn btn-sm btn-outline" style="padding:1px 8px;font-size:0.72rem;margin-left:6px;"' +
            ' onclick="PaintInventoryModule.openWorkerOrderEditor()">순서 설정</button>';
    }

    async function _fillWorkerSelect(type) {
        await _loadWorkerOrder();
        const opts = '<option value="">-- 선택 --</option>' +
            _eligibleWorkers().map(u => `<option value="${_escapeHtml(_workerName(u))}">${_escapeHtml(_workerName(u))}</option>`).join('');
        const sel = document.getElementById(type === '입고' ? 'addPaintInvReceivedBy' : 'addPaintInvIssuedBy');
        if (sel) {
            const keep = sel.value;
            sel.innerHTML = opts;
            // 로그인한 사용자를 기본 선택(목록에 있을 때만). 이미 고른 값이 있으면 유지.
            const me = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};
            const meName = String(me.displayName || me.username || '');
            const want = keep || meName;
            if (want && Array.prototype.some.call(sel.options, o => o.value === want)) sel.value = want;
        }
    }

    // MES 관리자 전용: 입·출고자 목록의 표시 순서 편집
    let _orderDraft = [];
    async function openWorkerOrderEditor() {
        if (!_isMesAdmin()) { UIUtils.toast('MES 관리자만 순서를 정할 수 있습니다.', 'warning'); return; }
        await _loadWorkerOrder();
        _orderDraft = _eligibleWorkers().map(_workerName);
        const body = '<div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:8px;">▲▼로 순서를 바꾸고 저장하세요. 입고자·출고자 목록 모두에 적용됩니다.</div>' +
            '<div id="paintWorkerOrderList"></div>';
        const footer = '<button class="btn btn-secondary" onclick="UIUtils.closeChildModal ? UIUtils.closeChildModal() : UIUtils.closeModal()">취소</button>' +
            '<button class="btn btn-primary" onclick="PaintInventoryModule.saveWorkerOrder()">저장</button>';
        if (typeof UIUtils.showChildModal === 'function') UIUtils.showChildModal('입·출고자 표시 순서', body, footer, 'sm');
        else UIUtils.showModal('입·출고자 표시 순서', body, footer, 'sm');
        _renderWorkerOrderList();
    }

    function _renderWorkerOrderList() {
        const el = document.getElementById('paintWorkerOrderList');
        if (!el) return;
        el.innerHTML = _orderDraft.map((n, i) =>
            '<div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-bottom:1px solid var(--border-color);">' +
            '<span style="width:22px;color:var(--text-muted);font-size:0.78rem;">' + (i + 1) + '</span>' +
            '<span style="flex:1;font-weight:600;">' + _escapeHtml(n) + '</span>' +
            '<button type="button" class="btn btn-sm btn-outline" ' + (i === 0 ? 'disabled' : '') + ' onclick="PaintInventoryModule.moveWorkerOrder(' + i + ',-1)">▲</button>' +
            '<button type="button" class="btn btn-sm btn-outline" ' + (i === _orderDraft.length - 1 ? 'disabled' : '') + ' onclick="PaintInventoryModule.moveWorkerOrder(' + i + ',1)">▼</button>' +
            '</div>').join('') || '<div style="color:var(--text-muted);">대상 사용자가 없습니다.</div>';
    }

    function moveWorkerOrder(i, d) {
        const j = i + d;
        if (j < 0 || j >= _orderDraft.length) return;
        const t = _orderDraft[i]; _orderDraft[i] = _orderDraft[j]; _orderDraft[j] = t;
        _renderWorkerOrderList();
    }

    async function saveWorkerOrder() {
        if (!_isMesAdmin()) return;
        try {
            await Storage.setConfigValue(WORKER_ORDER_KEY, _orderDraft.slice());
            _workerOrder = _orderDraft.slice();
        } catch (e) {
            UIUtils.toast('순서 저장에 실패했습니다.', 'error');
            return;
        }
        if (typeof UIUtils.closeChildModal === 'function') UIUtils.closeChildModal(); else UIUtils.closeModal();
        ['입고', '출고'].forEach(t => { if (document.getElementById(t === '입고' ? 'addPaintInvReceivedBy' : 'addPaintInvIssuedBy')) _fillWorkerSelect(t); });
        if (document.getElementById('paintOutListupBody')) renderPaintOutgoingListup();
        UIUtils.toast('입·출고자 표시 순서를 저장했습니다.', 'success');
    }

    function onSupplierChange(type) {
        const supplier = document.getElementById('addPaintInvSupplier').value;
        const nameSelect = document.getElementById('addPaintInvMaterial');
        const materials = Storage.getAll(MATERIALS_STORE);

        nameSelect.innerHTML = '<option value="">-- 도료명 선택 --</option>';
        if (!supplier) return;

        const filtered = materials.filter(m => m.supplier === supplier);
        nameSelect.innerHTML = '<option value="">-- 도료명 선택 --</option>' +
            filtered.map(m => `<option value="${m.id}">${m.name}</option>`).join('');

        if (filtered.length === 1) {
            nameSelect.value = filtered[0].id;
            onMaterialChange(type);
        }
    }

    function onMaterialChange(type) {
        const matId = document.getElementById('addPaintInvMaterial').value;
        const stockArea = document.getElementById('stockInfoArea');
        const lotSelect = document.getElementById('addPaintInvLot');
        const packUnitInput = document.getElementById('addPaintInvPackUnit');

        if (!matId) {
            if (stockArea) stockArea.style.display = 'none';
            if (type === '출고' && lotSelect) lotSelect.innerHTML = '<option value="">-- 도료 먼저 선택 --</option>';
            if (packUnitInput) packUnitInput.value = '';
            return;
        }

        // 포장단위 자동 표시
        const materials = Storage.getAll(MATERIALS_STORE);
        const mat = materials.find(m => m.id === matId);
        if (packUnitInput && mat) {
            packUnitInput.value = mat.packUnit ? (mat.packUnit + ' KG') : '-';
        }
        // 유효기한 자동 계산 (제조일자가 이미 입력된 경우)
        if (type === '입고') {
            const mfgVal = (document.getElementById('addPaintInvMfgDate') || {}).value || '';
            if (mfgVal) _autoFillExpDate(mfgVal);
        }

        const data = Storage.getAll(STORE);

        // 제조LOT(prodLot) 기준 재고 계산 (없으면 lotNo 폴백)
        // 상세 팝업과 같은 원장(InvCalc) 잔량 기준
        const bal = InvCalc.paintBalance(data, matId);
        const prodLotMap = {};  // key = prodLot||lotNo → { qty }
        Object.entries(bal.lots).forEach(([key, qty]) => { prodLotMap[key] = { qty }; });

        const totalStock = bal.total;

        if (stockArea) {
            stockArea.style.display = 'block';
            document.getElementById('totalStockDisplay').textContent = UIUtils.formatNumber(totalStock);

            const lotList = document.getElementById('lotStockList');
            lotList.innerHTML = Object.entries(prodLotMap)
                .filter(([_, v]) => v.qty !== 0)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([lot, v]) => `<div style="display:flex; justify-content:space-between; padding:2px 0;"><span>제조LOT: ${lot}</span><span>${UIUtils.formatNumber(v.qty)}</span></div>`)
                .join('') || '<div style="text-align:center; padding:5px;">재고 없음</div>';
        }

        if (type === '출고' && lotSelect) {
            const activeProdLots = Object.entries(prodLotMap)
                .filter(([_, v]) => v.qty > 0)
                .map(([key, _]) => key)
                .sort();

            lotSelect.innerHTML = '<option value="">-- 제조 LOT 선택 --</option>' +
                activeProdLots.map(l => `<option value="${l}">${l}</option>`).join('');
        }
    }

    function onLotSelectChange() {
        const lotSelect = document.getElementById('addPaintInvLot');
        const selectedLot = lotSelect.value;
        const warningArea = document.getElementById('fifoWarning');
        const warningMsg = document.getElementById('fifoWarningMsg');

        if (!selectedLot) {
            warningArea.style.display = 'none';
            return;
        }

        // 선입선출 체크 — 제조일 기준
        const matId = (document.getElementById('addPaintInvMaterial') || {}).value || '';
        const older = matId ? _olderMfgLot(matId, selectedLot) : null;

        if (older) {
            warningArea.style.display = 'block';
            warningMsg.innerHTML = _fifoMfgWarnText(selectedLot, older);
        } else {
            warningArea.style.display = 'none';
        }
    }

    function onLotInput() {} // 제조사 표기 LOT 형식 제한 없음 — 공급사 자체 코드

    // ── 입고 대기 취소 (단건) ──────────────────────────────────────────
    function isPaintInspectionStandbyCanceled(insp) {
        return (insp && insp.warehouseStatus) === '입고취소';
    }

    function cancelPaintInspectionStandby(id) {
        const insp = Storage.getById(DB.STORES.PAINT_INCOMING_INSPECTIONS, id);
        if (!insp) {
            UIUtils.toast('입고 대기 정보를 찾을 수 없습니다.', 'error');
            return;
        }
        UIUtils.confirm('선택한 입고 대기 항목을 취소하시겠습니까? 검사 기록은 삭제하지 않습니다.', async () => {
            await Storage.update(DB.STORES.PAINT_INCOMING_INSPECTIONS, id, {
                ...insp,
                warehouseStatus: '입고취소',
                warehouseDate: UIUtils.today()
            });
            UIUtils.toast('입고 대기 항목이 취소되었습니다.', 'success');
            renderPaintInspStandby();
        });
    }

    // ── 입고 대기 취소 (전체) ──────────────────────────────────────────
    function cancelAllPaintInspectionStandby() {
        const inspections = Storage.getAll(DB.STORES.PAINT_INCOMING_INSPECTIONS) || [];
        const inventory = Storage.getAll(DB.STORES.PAINT_INVENTORY) || [];
        const materials = Storage.getAll(DB.STORES.PAINT_MATERIALS) || [];
        const processedInspIds = new Set(
            inventory.filter(i => i.sourceInspectionId && !_isCurrentStockEditRecord(i)).map(i => i.sourceInspectionId)
        );
        const legacyStockSet = new Set(
            inventory
                .filter(i => i.type !== '출고' && !i.sourceInspectionId && !_isCurrentStockEditRecord(i))
                .map(i => `${i.materialId}||${i.lotNo}`)
        );
        const pending = inspections.filter(i => {
            if (i.verdict !== '합격' && !_isShortUse(i.verdict)) return false;
            if (isPaintInspectionStandbyCanceled(i) || (Number(i.incomingQty) || 0) <= 0) return false;
            if (processedInspIds.has(i.id)) return false;
            const mat = materials.find(m => m.name === i.paintName);
            if (mat && legacyStockSet.has(`${mat.id}||${i.lotNo}`)) return false;
            return true;
        });

        if (!pending.length) {
            UIUtils.toast('취소할 입고 대기 항목이 없습니다.', 'warning');
            return;
        }

        UIUtils.confirm(`입고 대기 ${pending.length}건을 모두 취소하시겠습니까? 검사 기록은 삭제하지 않습니다.`, async () => {
            await Storage.executeTransaction(pending.map(i => ({
                store: DB.STORES.PAINT_INCOMING_INSPECTIONS,
                op: 'update',
                id: i.id,
                data: {
                    ...i,
                    warehouseStatus: '입고취소',
                    warehouseDate: UIUtils.today()
                }
            })));
            UIUtils.toast(`입고 대기 ${pending.length}건을 취소했습니다.`, 'success');
            renderPaintInspStandby();
        });
    }

    // ── 일괄 등록 유틸리티 함수들 ─────────────────────────────────────
    function _escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function _normalizeText(value) {
        return String(value ?? '').replace(/ /g, ' ').trim();
    }

    function _parseQty(value) {
        const text = _normalizeText(value);
        if (!text || text === '-' || text === '－') return 0;
        const cleaned = text.replace(/,/g, '').replace(/[^\d.-]/g, '');
        if (!cleaned || cleaned === '-' || cleaned === '.') return 0;
        const num = Number(cleaned);
        return Number.isFinite(num) ? num : 0;
    }

    function _isQtyLike(value) {
        const text = _normalizeText(value);
        if (text === '' || text === '-' || text === '－') return true;
        return /^-?[\d,]+(\.\d+)?$/.test(text);
    }

    function _bulkMaterialKey(supplier, name) {
        return [_normalizeText(supplier).toUpperCase(), _normalizeText(name).toUpperCase()].join('||');
    }

    function _isCurrentStockEditRecord(record) {
        return record && (
            record.inventoryMode === 'current_stock_edit' ||
            record.source === '도료 창고 현재 재고 설정' ||
            record.source === '도료 창고 일괄 등록 및 설정'
        );
    }

    function _isAdminUser() {
        if (typeof AuthModule !== 'undefined' && typeof AuthModule.isAdminUser === 'function') {
            return AuthModule.isAdminUser();
        }
        if (typeof AuthModule === 'undefined' || !AuthModule.getCurrentUser) return false;
        const user = AuthModule.getCurrentUser();
        if (!user) return false;
        const roles = [...(Array.isArray(user.roles) ? user.roles : []), user.role].filter(Boolean).map(String);
        return roles.includes('admin');
    }

    // 도료 LOT 재고 보정 권한: 관리자 또는 도료 창고 입력 권한 보유자(생산관리자 등)
    function _canEditPaintStock() {
        if (_isAdminUser()) return true;
        try {
            return typeof AuthModule !== 'undefined' &&
                typeof AuthModule.canWritePage === 'function' &&
                AuthModule.canWritePage('paint-inventory');
        } catch (e) { /* 무시 */ }
        return false;
    }

    // 특채/장기재고 입고 "생산 확인" 권한 — 예전엔 생산관리자/품질관리자 역할 키를 하드코딩해서
    // 역할별 접근 권한 화면에서 다른 역할에 도료 창고 입력 권한을 줘도 이 기능만은 못 열었다.
    // 도료 LOT 재고 보정 권한(_canEditPaintStock)과 동일하게 매트릭스(도료 창고 입력 권한)를 따르게 한다.
    function _canConfirmProdSchedule() {
        return _canEditPaintStock();
    }

    function _needsProdConfirm(insp) {
        return !!(insp && (_isShortUse(insp.verdict) || insp.expDateCheck === '6개월 이상'));
    }

    function _requireBulkAdmin(onPass) {
        if (_canEditPaintStock()) {
            onPass();
            return;
        }
        const user = typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser ? AuthModule.getCurrentUser() : null;
        if (!user && typeof AuthModule !== 'undefined' && AuthModule.showLoginModal) {
            AuthModule.showLoginModal(function() { _requireBulkAdmin(onPass); });
            return;
        }
        UIUtils.toast('도료 창고 입력 권한이 있는 사용자만 일괄 등록·수정할 수 있습니다.', 'warning');
    }

    function _parseBulkRows(text) {
        const rows = String(text || '')
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n')
            .split('\n')
            .map(line => line.split('\t').map(_normalizeText))
            .filter(row => row.some(Boolean));

        return rows
            .filter(row => row.length >= 3)
            .filter(row => {
                const first = _normalizeText(row[0]);
                const second = _normalizeText(row[1]);
                const third = _normalizeText(row[2]);
                if (/납품처|공급|거래처/i.test(first) || /차종/i.test(second) || /제품명|품명|도료/i.test(third)) return false;
                return _isQtyLike(row[2]) || _isQtyLike(row[3]);
            })
            .map((row, idx) => {
                const hasCarModel = !_isQtyLike(row[2]) && _isQtyLike(row[3]);
                const supplier = row[0] || '';
                const carModel = hasCarModel ? row[1] || '' : '';
                const paintName = hasCarModel ? row[2] || '' : row[1] || '';
                const currentQty = hasCarModel ? _parseQty(row[3]) : _parseQty(row[2]);
                const lotStart = hasCarModel ? 4 : 3;
                const lots = [];
                for (let col = lotStart; col < row.length; col += 2) {
                    const lot = row[col] || '';
                    const qty = _parseQty(row[col + 1]);
                    if (!lot && qty <= 0) continue;
                    lots.push({ lot, qty });
                }
                return { rowNo: idx + 1, supplier, carModel, paintName, currentQty, lots };
            })
            .filter(r => r.supplier && r.paintName);
    }

    function _bulkDuplicateLabels(records) {
        const counts = {};
        (records || []).forEach(r => {
            const key = _bulkMaterialKey(r.supplier, r.paintName);
            counts[key] = (counts[key] || 0) + 1;
        });
        const labels = [];
        const seen = new Set();
        (records || []).forEach(r => {
            const key = _bulkMaterialKey(r.supplier, r.paintName);
            if ((counts[key] || 0) <= 1 || seen.has(key)) return;
            seen.add(key);
            labels.push(`${r.supplier} / ${r.paintName}`);
        });
        return labels;
    }

    function _bulkMismatchLabels(records) {
        return (records || [])
            .filter(r => r.lots.length > 0)
            .filter(r => r.lots.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0) !== (Number(r.currentQty) || 0))
            .map(r => `${r.supplier} / ${r.paintName}`);
    }

    function _bulkFindMaterial(materials, supplier, paintName) {
        const supplierNorm = _normalizeText(supplier).toUpperCase();
        const nameNorm = _normalizeText(paintName).toUpperCase();
        return (materials || []).find(m =>
            _normalizeText(m.supplier).toUpperCase() === supplierNorm &&
            _normalizeText(m.name).toUpperCase() === nameNorm
        ) || null;
    }

    function _bulkGetMissingLabels(records, materials) {
        const seen = new Set();
        return (records || [])
            .filter(r => !_bulkFindMaterial(materials, r.supplier, r.paintName))
            .map(r => `${r.supplier} / ${r.paintName}`)
            .filter(label => {
                if (seen.has(label)) return false;
                seen.add(label);
                return true;
            });
    }

    function _bulkCurrentStockMap(materials) {
        const map = {};
        const balances = InvCalc.paintBalances(Storage.getAll(STORE) || []);
        Object.keys(balances).forEach(mid => {
            const mat = (materials || []).find(m => m.id === mid);
            if (!mat) return;
            const key = _bulkMaterialKey(mat.supplier || '', mat.name || '');
            map[key] = (map[key] || 0) + balances[mid].total;
        });
        return map;
    }

    function _bulkStockByMaterialId() {
        const map = {};
        const all = Storage.getAll(STORE) || [];
        const balances = InvCalc.paintBalances(all);
        all.forEach(d => {
            if (!d.materialId) return;
            if (!map[d.materialId]) map[d.materialId] = { total: 0, lots: {}, carModel: '' };
            if (d.carModel && !map[d.materialId].carModel) map[d.materialId].carModel = d.carModel;
        });
        // 수량은 상세 팝업과 같은 원장(InvCalc) 기준
        Object.keys(map).forEach(mid => {
            const bal = balances[mid];
            if (!bal) return;
            map[mid].total = bal.total;
            Object.entries(bal.lots).forEach(([lot, qty]) => {
                const key = _normalizeText(lot === '무표기' ? '' : lot);
                if (!key) return;
                map[mid].lots[key] = (map[mid].lots[key] || 0) + qty;
            });
        });
        return map;
    }

    function _bulkBuildMasterTemplate() {
        const materials = (Storage.getAll(MATERIALS_STORE) || [])
            .slice()
            .sort((a, b) =>
                _normalizeText(a.supplier).localeCompare(_normalizeText(b.supplier), 'ko') ||
                _normalizeText(a.name).localeCompare(_normalizeText(b.name), 'ko')
            );
        const stockMap = _bulkStockByMaterialId();
        const header = ['납품처', '제품명', '현재재고', 'LOT1', '수량', 'LOT2', '수량', 'LOT3', '수량', 'LOT4', '수량'];
        const lines = [header.join('\t')];

        materials.forEach(mat => {
            const stock = stockMap[mat.id] || { total: 0, lots: {}, carModel: '' };
            const activeLots = Object.entries(stock.lots)
                .filter(([_, qty]) => (Number(qty) || 0) > 0)
                .sort(([a], [b]) => a.localeCompare(b))
                .slice(0, 4);
            const row = [
                mat.supplier || '',
                mat.name || '',
                Math.max(0, Number(stock.total) || 0)
            ];
            for (let i = 0; i < 4; i++) {
                row.push(activeLots[i] ? activeLots[i][0] : '');
                row.push(activeLots[i] ? Math.max(0, Number(activeLots[i][1]) || 0) : '');
            }
            lines.push(row.join('\t'));
        });
        return lines.join('\n');
    }

    function _bulkLoadMasterTemplate() {
        const textarea = document.getElementById('paintBulkPasteArea');
        if (!textarea) return;
        const template = _bulkBuildMasterTemplate();
        if (!template.split('\n').slice(1).some(Boolean)) {
            UIUtils.toast('관리/설정의 도료 관리에 등록된 도료가 없습니다.', 'warning');
            return;
        }
        textarea.value = template;
        PaintInventoryModule._bulkRecords = _parseBulkRows(template);
        _bulkRenderPreview();
        UIUtils.toast('도료 마스터 전체 목록을 현재 재고 입력으로 불러왔습니다.', 'success');
    }

    function _bulkClearPaste() {
        const textarea = document.getElementById('paintBulkPasteArea');
        const wrap = document.getElementById('paintBulkPreviewWrap');
        const saveBtn = document.getElementById('paintBulkSaveBtn');
        if (textarea) {
            textarea.value = '';
            textarea.focus();
        }
        if (wrap) wrap.innerHTML = '';
        if (saveBtn) saveBtn.disabled = true;
        PaintInventoryModule._bulkRecords = [];
    }

    function openBulkModal() {
        _requireBulkAdmin(_showBulkModal);
    }

    function _showBulkModal() {
        const masterTemplate = _bulkBuildMasterTemplate();
        PaintInventoryModule._bulkRecords = _parseBulkRows(masterTemplate);
        UIUtils.showModal({
            title: '도료 창고 일괄 등록 및 설정',
            size: '1352px',
            noBackdropClose: true,
            body: `
            <div style="margin-bottom:10px;padding:10px 14px;background:rgba(59,130,246,0.07);
                        border:1px solid rgba(59,130,246,0.25);border-radius:8px;font-size:0.82rem;
                        color:var(--text-secondary);line-height:1.7;">
                <b style="color:var(--accent-blue);">붙여넣기 형식</b><br>
                엑셀에서 <b>납품처 / 제품명 / 현재재고 / LOT1 / 수량 / LOT2 / 수량 / LOT3 / 수량 / LOT4 / 수량</b> 열을 복사하여 붙여넣으세요.<br>
                저장 시 현재 도료 창고 재고를 모두 삭제하고 붙여넣기 현재 시트 내용으로 전체 교체합니다.
            </div>
            <div style="margin-bottom:10px;padding:8px 10px;background:var(--bg-secondary);border-radius:6px;
                        font-family:Consolas,monospace;font-size:0.78rem;line-height:1.45;color:var(--text-secondary);overflow-x:auto;">
                납품처&nbsp;&nbsp;&nbsp;&nbsp;제품명&nbsp;&nbsp;&nbsp;&nbsp;현재재고&nbsp;&nbsp;&nbsp;&nbsp;LOT1&nbsp;&nbsp;&nbsp;&nbsp;수량&nbsp;&nbsp;&nbsp;&nbsp;LOT2&nbsp;&nbsp;&nbsp;&nbsp;수량<br>
                납품처명&nbsp;&nbsp;&nbsp;&nbsp;BLACK(J71E02)&nbsp;&nbsp;&nbsp;&nbsp;5&nbsp;&nbsp;&nbsp;&nbsp;250829&nbsp;&nbsp;&nbsp;&nbsp;1&nbsp;&nbsp;&nbsp;&nbsp;260325&nbsp;&nbsp;&nbsp;&nbsp;4
            </div>
            <div class="form-row" style="margin-bottom:12px;">
                <div class="form-group">
                    <label class="form-label">기준 일자</label>
                    <input type="date" class="form-input" id="paintBulkInvDate" value="${UIUtils.today()}">
                </div>
                <div class="form-group" style="align-self:flex-end;">
                    <label style="display:flex;align-items:center;gap:6px;font-size:0.82rem;color:var(--text-secondary);margin-bottom:8px;">
                        <input type="checkbox" id="paintBulkCreateMissing" onchange="PaintInventoryModule._bulkRenderPreview()">
                        마스터 없는 도료 마스터를 자동 생성 적용
                    </label>
                    <button class="btn btn-outline" onclick="PaintInventoryModule._bulkLoadMasterTemplate()">
                        <span class="material-symbols-outlined">table_view</span> 도료 마스터 목록 불러오기
                    </button>
                    <button class="btn btn-outline" onclick="PaintInventoryModule._bulkClearPaste()">
                        <span class="material-symbols-outlined">backspace</span> 전체 지우기
                    </button>
                    <button class="btn btn-outline" onclick="PaintInventoryModule._bulkParse()">
                        <span class="material-symbols-outlined">preview</span> 미리보기
                    </button>
                </div>
            </div>
            <textarea id="paintBulkPasteArea" class="form-textarea"
                placeholder="엑셀에서 복사한 도료 재고 마스터 시트 내용을 여기에 붙여넣으세요."
                style="height:190px;font-family:Consolas,monospace;font-size:0.78rem;resize:vertical;"
                oninput="document.getElementById('paintBulkPreviewWrap').innerHTML='';
                         var s=document.getElementById('paintBulkSaveBtn');if(s)s.disabled=true;">${_escapeHtml(masterTemplate)}</textarea>
            <div id="paintBulkPreviewWrap" style="margin-top:12px;"></div>
        `,
            footer: `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" id="paintBulkSaveBtn" disabled
                title="미리보기로 데이터를 확인하면 등록할 수 있습니다."
                onclick="PaintInventoryModule._bulkSave()">
                <span class="material-symbols-outlined">save</span> 등록 실행
            </button>
        `
        });
        setTimeout(_bulkRenderPreview, 0);
    }

    function _bulkParse() {
        const raw = (document.getElementById('paintBulkPasteArea') || {}).value || '';
        PaintInventoryModule._bulkRecords = _parseBulkRows(raw);
        _bulkRenderPreview();
    }

    function _bulkRenderPreview() {
        const records = PaintInventoryModule._bulkRecords || [];
        const wrap = document.getElementById('paintBulkPreviewWrap');
        const saveBtn = document.getElementById('paintBulkSaveBtn');
        if (!wrap) return;
        if (!records.length) {
            wrap.innerHTML = '<p style="color:var(--accent-red);font-size:0.83rem;">붙여넣기 입력에서 등록할 도료 재고를 찾을 수 없습니다.</p>';
            if (saveBtn) saveBtn.disabled = true;
            return;
        }

        const materials = Storage.getAll(MATERIALS_STORE) || [];
        const currentMap = _bulkCurrentStockMap(materials);
        const duplicateLabels = _bulkDuplicateLabels(records);
        const mismatchLabels = _bulkMismatchLabels(records);
        const missingLabels = _bulkGetMissingLabels(records, materials);
        const autoCreate = !!document.getElementById('paintBulkCreateMissing')?.checked;
        const hasBlockers = duplicateLabels.length > 0 || mismatchLabels.length > 0 || (!autoCreate && missingLabels.length > 0);
        const lotRecordCount = records.reduce((sum, r) => sum + Math.max(1, r.lots.length), 0);
        const currentTotal = records.reduce((sum, r) => sum + (Number(r.currentQty) || 0), 0);

        const rowsHtml = records.map((r, idx) => {
            const label = `${r.supplier} / ${r.paintName}`;
            const current = currentMap[_bulkMaterialKey(r.supplier, r.paintName)] || 0;
            const lotTotal = r.lots.reduce((sum, lot) => sum + (Number(lot.qty) || 0), 0);
            const isDuplicate = duplicateLabels.includes(label);
            const isMismatch = r.lots.length > 0 && lotTotal !== (Number(r.currentQty) || 0);
            const isMissing = !_bulkFindMaterial(materials, r.supplier, r.paintName);
            const lotsHtml = r.lots.length
                ? r.lots.map(l => `<span style="display:inline-block;margin:2px 3px;padding:2px 6px;border-radius:4px;background:var(--bg-secondary);border:1px solid var(--border-color);font-size:0.72rem;">${_escapeHtml(l.lot || '-')} / ${UIUtils.formatNumber(l.qty)}</span>`).join('')
                : '<span style="color:var(--text-muted);font-size:0.78rem;">LOT 없음</span>';
            const status = [
                isDuplicate ? '<span style="color:var(--accent-red);font-weight:700;">중복</span>' : '',
                isMismatch ? '<span style="color:var(--accent-red);font-weight:700;">LOT합계 불일치</span>' : '',
                isMissing ? `<span style="color:${autoCreate ? 'var(--accent-orange,#f59e0b)' : 'var(--accent-red)'};font-weight:700;">마스터 없음</span>` : ''
            ].filter(Boolean).join('<br>') || '<span style="color:var(--accent-green);font-weight:700;">정상</span>';

            return `
                <tr style="${isDuplicate || isMismatch || (isMissing && !autoCreate) ? 'background:rgba(239,68,68,0.06);' : ''}">
                    <td>${_escapeHtml(r.supplier)}</td>
                    <td><strong>${_escapeHtml(r.paintName)}</strong></td>
                    <td style="text-align:right;color:var(--text-muted);">${UIUtils.formatNumber(current)}</td>
                    <td style="text-align:right;font-weight:700;">${UIUtils.formatNumber(r.currentQty)}</td>
                    <td>${lotsHtml}</td>
                    <td style="text-align:right;">${UIUtils.formatNumber(lotTotal)}</td>
                    <td>${status}</td>
                    <td style="text-align:center;"><button class="btn btn-sm btn-outline" onclick="PaintInventoryModule._bulkRemoveRow(${idx})">제거</button></td>
                </tr>
            `;
        }).join('');

        wrap.innerHTML = `
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="color:${hasBlockers ? 'var(--accent-orange,#f59e0b)' : 'var(--accent-green)'};font-size:18px;">${hasBlockers ? 'warning' : 'check_circle'}</span>
                <span style="font-size:0.85rem;font-weight:600;color:${hasBlockers ? 'var(--accent-orange,#f59e0b)' : 'var(--accent-green)'};">
                    ${records.length}개 항목 / ${lotRecordCount}개 LOT / 합계 현재재고 ${UIUtils.formatNumber(currentTotal)}
                </span>
            </div>
            ${duplicateLabels.length ? `<div style="margin-bottom:8px;padding:8px 10px;border:1px solid rgba(239,68,68,0.35);border-radius:6px;background:rgba(239,68,68,0.06);color:var(--accent-red);font-size:0.8rem;line-height:1.55;">
                <strong>중복 항목 ${duplicateLabels.length}개가 있습니다.</strong> 같은 납품처/제품명은 1개만 있어야 저장할 수 있습니다.
                <div style="margin-top:3px;color:var(--text-secondary);">${duplicateLabels.slice(0, 6).map(_escapeHtml).join('<br>')}${duplicateLabels.length > 6 ? '<br>...' : ''}</div>
            </div>` : ''}
            ${mismatchLabels.length ? `<div style="margin-bottom:8px;padding:8px 10px;border:1px solid rgba(239,68,68,0.35);border-radius:6px;background:rgba(239,68,68,0.06);color:var(--accent-red);font-size:0.8rem;line-height:1.55;">
                <strong>현재재고와 LOT 수량 합계가 다른 항목 ${mismatchLabels.length}개가 있습니다.</strong> 마스터 시트의 현재재고와 LOT 수량을 일치시켜 주세요.
                <div style="margin-top:3px;color:var(--text-secondary);">${mismatchLabels.slice(0, 6).map(_escapeHtml).join('<br>')}${mismatchLabels.length > 6 ? '<br>...' : ''}</div>
            </div>` : ''}
            ${missingLabels.length ? `<div style="margin-bottom:8px;padding:8px 10px;border:1px solid rgba(245,158,11,0.35);border-radius:6px;background:rgba(245,158,11,0.06);color:var(--text-secondary);font-size:0.8rem;line-height:1.55;">
                <strong style="color:var(--accent-orange,#f59e0b);">도료 정보가 없는 항목 ${missingLabels.length}개</strong>가 있습니다.
                먼저 관리/설정 > 도료 관리의 마스터와 붙여넣기 마스터를 동일하게 확인하세요.
                ${autoCreate ? '자동 생성 적용 상태이므로 저장 시 도료 마스터에 자동 추가합니다.' : '마스터 없음 항목은 자동 생성 적용 체크 전에는 저장할 수 없습니다.'}
                <div style="margin-top:3px;color:var(--text-secondary);">${missingLabels.slice(0, 8).map(_escapeHtml).join('<br>')}${missingLabels.length > 8 ? '<br>...' : ''}</div>
            </div>` : ''}
            <div style="max-height:310px;overflow:auto;border:1px solid var(--border-color);border-radius:6px;">
                <table class="data-table" style="min-width:920px;">
                    <thead style="position:sticky;top:0;background:var(--bg-secondary);z-index:1;">
                        <tr>
                            <th>납품처</th>
                            <th>제품명</th>
                            <th style="text-align:right;">현재 재고</th>
                            <th style="text-align:right;">교체 재고</th>
                            <th>LOT / 수량</th>
                            <th style="text-align:right;">LOT 합계</th>
                            <th>상태</th>
                            <th style="text-align:center;">작업</th>
                        </tr>
                    </thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>
        `;

        if (saveBtn) {
            saveBtn.disabled = hasBlockers;
            saveBtn.title = hasBlockers
                ? '중복, LOT 합계 불일치 또는 마스터 누락 항목을 확인하세요.'
                : '미리보기 내용으로 도료 창고 재고를 교체 등록합니다.';
        }
    }

    function _bulkRemoveRow(idx) {
        if (!PaintInventoryModule._bulkRecords) return;
        PaintInventoryModule._bulkRecords.splice(idx, 1);
        _bulkRenderPreview();
    }

    async function _bulkSave() {
        if (!_canEditPaintStock()) {
            UIUtils.toast('도료 창고 입력 권한이 있는 사용자만 일괄 등록·수정할 수 있습니다.', 'warning');
            return;
        }
        const records = PaintInventoryModule._bulkRecords || [];
        if (!records.length) {
            UIUtils.toast('저장할 도료 재고 데이터가 없습니다.', 'warning');
            return;
        }

        let materials = Storage.getAll(MATERIALS_STORE) || [];
        const autoCreate = !!document.getElementById('paintBulkCreateMissing')?.checked;
        const duplicateLabels = _bulkDuplicateLabels(records);
        const mismatchLabels = _bulkMismatchLabels(records);
        const missingLabels = _bulkGetMissingLabels(records, materials);

        if (duplicateLabels.length || mismatchLabels.length || (!autoCreate && missingLabels.length)) {
            UIUtils.toast('저장 전 확인이 필요한 항목이 있습니다. 미리보기에서 중복/불일치 항목을 확인하세요.', 'warning');
            _bulkRenderPreview();
            return;
        }

        let createdMaterials = 0;
        if (autoCreate && missingLabels.length) {
            for (const r of records) {
                if (_bulkFindMaterial(materials, r.supplier, r.paintName)) continue;
                const created = await Storage.add(MATERIALS_STORE, {
                    supplier: r.supplier,
                    carModel: r.carModel || '',
                    name: r.paintName,
                    manufacturer: r.supplier,
                    paintType: '',
                    paintSpec: '',
                    packUnit: '',
                    purchasePrice: 0,
                    shelfLife: ''
                });
                materials = [...materials, created];
                createdMaterials++;
            }
        }

        const date = _paintInvSaveDate((document.getElementById('paintBulkInvDate') || {}).value || UIUtils.today());
        const nowIso = new Date().toISOString();
        const newItems = [];

        records.forEach(r => {
            const mat = _bulkFindMaterial(materials, r.supplier, r.paintName);
            if (!mat) return;
            const lots = r.lots.length ? r.lots : [{ lot: '', qty: Number(r.currentQty) || 0 }];
            lots.forEach(lot => {
                newItems.push({
                    id: Storage.generateId ? Storage.generateId() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`,
                    createdAt: nowIso,
                    date,
                    type: '입고',
                    materialId: mat.id,
                    carModel: r.carModel || '',
                    inventoryMode: 'current_stock_edit',
                    lotNo: lot.lot || '',
                    prodLot: lot.lot || '',
                    quantity: Math.max(0, Number(lot.qty) || 0),
                    source: '도료 창고 현재 재고 설정'
                });
            });
        });

        await Storage.saveAll(STORE, newItems);
        PaintInventoryModule._bulkRecords = [];
        UIUtils.closeModal();
        UIUtils.toast(`기존 도료 창고 재고 삭제 후 ${newItems.length}건 등록 완료${createdMaterials ? `, 도료 마스터 ${createdMaterials}건 생성` : ''}`, 'success');
        await _refreshAfterStockChange();
    }

    async function saveNew(type) {
        // ✓ 실제 작업자(입고자/출고자 드롭다운, 선택)와 별개로, 지금 이 화면에서
        //   처리 버튼을 누른 로그인 사용자를 항상 감사이력용으로 함께 남긴다.
        const loginUser = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? (AuthModule.getCurrentUser() || {}) : {};
        const processedBy = loginUser.displayName || loginUser.username || '';
        const data = {
            date: _paintInvSaveDate(document.getElementById('addPaintInvDate').value),
            type: type,
            materialId: document.getElementById('addPaintInvMaterial').value,
            lotNo: document.getElementById('addPaintInvLot').value.trim(),
            quantity: Number(document.getElementById('addPaintInvQty').value) || 0,
            mfgDate: _toIsoDate((document.getElementById('addPaintInvMfgDate') || {}).value || ''),
            expDate: _toIsoDate((document.getElementById('addPaintInvExpDate') || {}).value || ''),
            // ✓ hidden 필드(시간 포함 전체 일시)가 있으면 그걸 우선 사용 — type="date" 표시값은 시간이 잘려 있다.
            inspDate: (document.getElementById('addPaintInvInspDateFull') || {}).value
                || (document.getElementById('addPaintInvInspDate') || {}).value
                || '',
            receivedBy: type === '입고' ? ((document.getElementById('addPaintInvReceivedBy') || {}).value || '') : '',
            issuedBy: type === '출고' ? ((document.getElementById('addPaintInvIssuedBy') || {}).value || '') : '',
            processedBy,
            sourceInspectionId: (type === '입고' && window._sourceInspectionId) ? window._sourceInspectionId : ''
        };

        if (!data.materialId) {
            UIUtils.toast('도료를 선택하세요.', 'warning');
            return;
        }
        // 입고 시 제조일자 필수 → prodLot 자동 생성 (YYMMDD)
        if (type === '입고') {
            if (!data.mfgDate) {
                UIUtils.toast('제조일자를 입력하세요.', 'warning');
                document.getElementById('addPaintInvMfgDate')?.focus();
                return;
            }
            // YYYY-MM-DD → YYMMDD
            const m = data.mfgDate.match(/^(\d{2})(\d{2})-(\d{2})-(\d{2})$/);
            data.prodLot = m ? (m[2] + m[3] + m[4]) : '';
            if (!data.prodLot) {
                UIUtils.toast('제조일자 형식이 올바르지 않습니다.', 'warning');
                return;
            }
        }
        if (data.quantity <= 0) {
            UIUtils.toast('수량을 입력하세요.', 'warning');
            return;
        }

        // 출고 시 prodLot 기준 재고 검증 + lotNo 역조회
        if (data.type === '출고') {
            const allLogs = Storage.getAll(STORE);
            const selectedProdLot = data.lotNo;
            const lotLogs = allLogs.filter(l =>
                l.materialId === data.materialId &&
                (l.prodLot || l.lotNo) === selectedProdLot
            );
            const expiredOn = _expiredLotDate(data.materialId, selectedProdLot);
            if (expiredOn) { _toastExpiredBlocked(selectedProdLot, expiredOn); return; }
            const available = InvCalc.paintBalance(allLogs, data.materialId).lots[selectedProdLot] || 0;
            const pending = _outListupPendingQty(data.materialId, selectedProdLot);

            if (data.quantity + pending > available) {
                checkStockLive('add');
                const qtyInput = document.getElementById('addPaintInvQty');
                if (qtyInput) qtyInput.focus();
                UIUtils.toast(
                    pending > 0
                        ? `재고 부족 — 가용 ${UIUtils.formatNumber(available)}캔, 목록 대기 ${UIUtils.formatNumber(pending)}캔`
                        : `재고 부족 — 출고 가능 수량: ${UIUtils.formatNumber(available)}캔`,
                    'error'
                );
                return;
            }

            data.prodLot = selectedProdLot;
            const srcRec = lotLogs.find(l => l.type === '입고' && l.lotNo);
            data.lotNo = srcRec ? srcRec.lotNo : selectedProdLot;

            const mat = (Storage.getAll(MATERIALS_STORE) || []).find(m => m.id === data.materialId);
            const ok = _addToOutgoingListup({
                materialId: data.materialId,
                prodLot: data.prodLot,
                lotNo: data.lotNo,
                qty: data.quantity,
                paintName: mat ? mat.name : '',
                mixTarget: '출고 등록',
                listupDate: data.date
            });
            if (!ok) return;

            UIUtils.closeModal();
            UIUtils.toast('출고 목록에 추가되었습니다. 출고자 선택 후 출고 완료를 누르세요.', 'success');
            loadData();
            return;
        }

        // ── executeTransaction: 작업 목록 구성 ──────────────────────────
        const txOps = [{ store: STORE, op: 'add', data }];

        // 수입검사 연동 입고 시: 검사 레코드에 창고입고 완료 상태 원자적 기록
        // (한쪽만 성공하는 불일치 상태 방지)
        const sourceInspId = data.sourceInspectionId;
        if (type === '입고' && sourceInspId) {
            txOps.push({
                store: DB.STORES.PAINT_INCOMING_INSPECTIONS,
                op:    'update',
                id:    sourceInspId,
                data:  { warehouseStatus: '입고완료', warehouseDate: data.date }
            });
        }

        await Storage.executeTransaction(txOps);
        if (type === '입고') window._sourceInspectionId = null;
        UIUtils.closeModal();
        UIUtils.toast('등록되었습니다.', 'success');
        await _refreshAfterStockChange();
    }

    function edit(id) {
        const d = Storage.getById(STORE, id);
        if (!d) return;

        const materials = Storage.getAll(MATERIALS_STORE);
        const mat = materials.find(m => m.id === d.materialId);
        const suppliers = [...new Set(materials.map(m => m.supplier).filter(Boolean))].sort();
        const supplierOptions = suppliers.map(s => `<option value="${s}" ${mat && mat.supplier === s ? 'selected' : ''}>${s}</option>`).join('');

        UIUtils.showModal(`도료 ${d.type} 내역 수정`, `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">날짜</label>
                    <input type="date" class="form-input" id="editPaintInvDate" value="${d.date}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">구매처 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="editPaintInvSupplier"
                            onchange="PaintInventoryModule.onSupplierChange_Edit('${d.type}')">
                        <option value="">-- 구매처 선택 --</option>
                        ${supplierOptions}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료명 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="editPaintInvMaterial" 
                            onchange="PaintInventoryModule.onMaterialChange_Edit('${d.type}')">
                        <option value="">-- 구매처 먼저 선택 --</option>
                    </select>
                </div>
            </div>
            <div id="editStockInfoArea" style="margin-bottom:15px; display:none;">
                <div style="background:var(--bg-primary); padding:12px; border-radius:8px; border:1px solid var(--border-color);">
                    <div style="display:flex; justify-content:space-between; margin-bottom:8px;">
                        <span style="font-weight:600; font-size:0.9rem;">현재고 정보</span>
                        <span id="editTotalStockDisplay" style="color:var(--accent-blue); font-weight:700;">-</span>
                    </div>
                    <div id="editLotStockList" style="font-size:0.8rem; color:var(--text-secondary); max-height:100px; overflow-y:auto;">
                    </div>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">포장 용량 (자동)</label>
                    <input type="text" class="form-input" id="editPaintInvPackUnit" readonly style="background:var(--bg-secondary);" value="${mat && mat.packUnit ? mat.packUnit + ' KG' : '-'}">
                </div>
                <div class="form-group">
                    <label class="form-label">
                        ${d.type === '출고' ? '제조 LOT' : '제조사 표기 LOT'} <span style="color:var(--accent-red)">*</span>
                    </label>
                    ${d.type === '출고'
                ? `<select class="form-select" id="editPaintInvLot" onchange="PaintInventoryModule.onLotSelectChange_Edit(); PaintInventoryModule.checkStockLive('edit');"><option value="">-- 도료 먼저 선택 --</option></select>`
                : `<input type="text" class="form-input" id="editPaintInvLot" placeholder="공급사 LOT 코드 (선택)" value="${d.lotNo}">`
            }
                    <div id="editPaintInvLotMsg" style="font-size:0.75rem;margin-top:5px;min-height:16px;"></div>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수량 <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="editPaintInvQty" min="0" value="${d.quantity}" oninput="PaintInventoryModule.checkStockLive('edit')">
                </div>
                <div class="form-group" style="visibility:hidden;"></div>
            </div>
            <div id="editPaintInvStockWarning" style="display:none; margin-top:10px; padding:12px; background:rgba(244, 67, 54, 0.1); border:1px solid var(--accent-red); border-radius:6px; color:var(--accent-red); font-size:0.875rem;">
                <div style="display:flex; align-items:center; gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:20px;">error</span>
                    <strong>재고 부족 주의</strong>
                </div>
                <p id="editPaintInvStockMsg" style="margin:5px 0 0 28px;"></p>
            </div>
            <div id="editFifoWarning" style="display:none; margin-top:10px; padding:10px; background:rgba(255, 152, 0, 0.1); border:1px solid var(--accent-orange); border-radius:6px; color:var(--accent-orange); font-size:0.85rem;">
                <div style="display:flex; align-items:center; gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;">warning</span>
                    <strong>선입선출(FIFO) 경고</strong>
                </div>
                <p id="editFifoWarningMsg" style="margin:5px 0 0 26px;"></p>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="PaintInventoryModule.saveEdit('${id}', '${d.type}')">저장</button>
        `);

        // 초기값 세팅 및 후속 처리 (출고 모드에서 targetLot = prodLot 우선)
        onSupplierChange_Edit(d.type, mat ? mat.id : null, d.type === '출고' ? (d.prodLot || d.lotNo) : d.lotNo);
    }

    function onSupplierChange_Edit(type, targetMatId, targetLot) {
        const supplier = document.getElementById('editPaintInvSupplier').value;
        const nameSelect = document.getElementById('editPaintInvMaterial');
        const materials = Storage.getAll(MATERIALS_STORE);

        nameSelect.innerHTML = '<option value="">-- 도료명 선택 --</option>';
        if (!supplier) return;

        const filtered = materials.filter(m => m.supplier === supplier);
        nameSelect.innerHTML = '<option value="">-- 도료명 선택 --</option>' +
            filtered.map(m => `<option value="${m.id}">${m.name}</option>`).join('');

        if (targetMatId) {
            nameSelect.value = targetMatId;
            onMaterialChange_Edit(type, targetLot);
        } else if (filtered.length === 1) {
            nameSelect.value = filtered[0].id;
            onMaterialChange_Edit(type);
        }
    }

    function onMaterialChange_Edit(type, targetLot) {
        const matId = document.getElementById('editPaintInvMaterial').value;
        const stockArea = document.getElementById('editStockInfoArea');
        const lotSelect = document.getElementById('editPaintInvLot');
        const packUnitInput = document.getElementById('editPaintInvPackUnit');

        if (!matId) {
            if (stockArea) stockArea.style.display = 'none';
            if (type === '출고' && lotSelect) lotSelect.innerHTML = '<option value="">-- 도료 먼저 선택 --</option>';
            if (packUnitInput) packUnitInput.value = '';
            return;
        }

        // 포장 용량 자동 표시
        const materials = Storage.getAll(MATERIALS_STORE);
        const mat = materials.find(m => m.id === matId);
        if (packUnitInput && mat) {
            packUnitInput.value = mat.packUnit ? (mat.packUnit + ' KG') : '-';
        }

        const data = Storage.getAll(STORE);

        // 제조LOT 기준 그룹핑
        const bal = InvCalc.paintBalance(data, matId);
        const prodLotMap = {};
        Object.entries(bal.lots).forEach(([key, qty]) => { prodLotMap[key] = { qty }; });
        // 수정 중인 기록의 LOT은 잔량이 0이어도 선택지에 남긴다
        if (targetLot && !prodLotMap[targetLot]) prodLotMap[targetLot] = { qty: 0 };

        const totalStock = bal.total;

        if (stockArea) {
            stockArea.style.display = 'block';
            document.getElementById('editTotalStockDisplay').textContent = UIUtils.formatNumber(totalStock);
            const lotList = document.getElementById('editLotStockList');
            lotList.innerHTML = Object.entries(prodLotMap)
                .filter(([_, v]) => v.qty !== 0)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([lot, v]) => `<div style="display:flex; justify-content:space-between; padding:2px 0;"><span>제조LOT: ${lot}</span><span>${UIUtils.formatNumber(v.qty)}</span></div>`)
                .join('') || '<div style="text-align:center; padding:5px;">재고 없음</div>';
        }

        if (type === '출고' && lotSelect) {
            const activeProdLots = Object.entries(prodLotMap)
                .filter(([key, v]) => v.qty > 0 || key === targetLot)
                .map(([key, _]) => key)
                .sort();

            lotSelect.innerHTML = '<option value="">-- 제조 LOT 선택 --</option>' +
                activeProdLots.map(l => `<option value="${l}" ${l === targetLot ? 'selected' : ''}>${l}</option>`).join('');

            if (targetLot) onLotSelectChange_Edit();
        }
    }

    function onLotSelectChange_Edit() {
        const lotSelect = document.getElementById('editPaintInvLot');
        const selectedLot = lotSelect.value;
        const warningArea = document.getElementById('editFifoWarning');
        const warningMsg = document.getElementById('editFifoWarningMsg');

        if (!selectedLot) {
            warningArea.style.display = 'none';
            return;
        }

        // 선입선출 체크 — 제조일 기준
        const matId = (document.getElementById('editPaintInvMaterial') || {}).value || '';
        const older = matId ? _olderMfgLot(matId, selectedLot) : null;

        if (older) {
            warningArea.style.display = 'block';
            warningMsg.innerHTML = _fifoMfgWarnText(selectedLot, older);
        } else {
            warningArea.style.display = 'none';
        }
    }

    async function saveEdit(id, type) {
        const existing = Storage.getById(STORE, id) || {};
        const data = {
            date: _paintInvSaveDate(document.getElementById('editPaintInvDate').value, existing.date),
            type: type,
            materialId: document.getElementById('editPaintInvMaterial').value,
            lotNo: document.getElementById('editPaintInvLot').value.trim(),
            quantity: Number(document.getElementById('editPaintInvQty').value) || 0
        };

        if (!data.materialId) {
            UIUtils.toast('도료를 선택하세요.', 'warning');
            return;
        }
        if (data.quantity <= 0) {
            UIUtils.toast('수량을 입력하세요.', 'warning');
            return;
        }

        // 수정 시 LOT별 재고 검증 (출고 모드는 prodLot 기준)
        if (data.type === '출고') {
            const allLogs = Storage.getAll(STORE);
            const selectedProdLot = data.lotNo; // select value = prodLot
            const available = InvCalc.paintBalance(allLogs, data.materialId, { excludeId: id }).lots[selectedProdLot] || 0;

            if (data.quantity > available) {
                checkStockLive('edit', id);
                const qtyInput = document.getElementById('editPaintInvQty');
                if (qtyInput) qtyInput.focus();
                return;
            }

            // prodLot / lotNo 분리 저장
            data.prodLot = selectedProdLot;
            const srcRec = allLogs.find(l => l.type === '입고' && l.materialId === data.materialId && l.lotNo);
            data.lotNo = srcRec ? srcRec.lotNo : selectedProdLot;
        }

        await Storage.executeTransaction([
            { store: STORE, op: 'update', id, data }
        ]);
        UIUtils.closeModal();
        UIUtils.toast('수정되었습니다.', 'success');
        loadData();
    }

    function checkStockLive(scope, currentId = null) {
        const prefix = scope === 'add' ? 'add' : 'edit';
        const lotEl = document.getElementById(`${prefix}PaintInvLot`);
        const warningArea = document.getElementById(`${prefix}PaintInvStockWarning`);
        const warningMsg = document.getElementById(`${prefix}PaintInvStockMsg`);

        // 입고 모드(LOT 필드가 text input)에서는 재고 부족 체크 불필요
        if (!lotEl || lotEl.tagName === 'INPUT') {
            if (warningArea) warningArea.style.display = 'none';
            return;
        }

        const matId = document.getElementById(`${prefix}PaintInvMaterial`).value;
        const lotNo = lotEl.value;
        const qty = Number(document.getElementById(`${prefix}PaintInvQty`).value) || 0;

        if (!matId || !lotNo || qty <= 0) {
            if (warningArea) warningArea.style.display = 'none';
            return;
        }

        const allLogs = Storage.getAll(STORE);
        // 수정 모드일 경우 현재 항목(currentId)을 제외하고 계산
        // 출고 모드에서 lotNo는 실제 prodLot 값을 담고 있음 — 상세 팝업과 같은 원장(InvCalc) 잔량 기준
        const available = InvCalc.paintBalance(allLogs, matId, { excludeId: currentId || '' }).lots[lotNo] || 0;

        if (qty > available) {
            if (warningArea) {
                warningArea.style.display = 'block';
                warningMsg.innerHTML = `선택하신 LOT의 현재 재고는 <strong>${UIUtils.formatNumber(available)}</strong> 입니다.<br>입력하신 수량(${UIUtils.formatNumber(qty)})이 재고를 초과합니다.`;
            }
        } else {
            if (warningArea) warningArea.style.display = 'none';
        }
    }

    function showStockModal() {
        const data = Storage.getAll(STORE);
        const materials = Storage.getAll(MATERIALS_STORE);

        // materialId 기준으로 현재고 + LOT 집계
        const stockMap = {};
        data.forEach(d => {
            if (!d.materialId) return;
            if (!stockMap[d.materialId]) {
                stockMap[d.materialId] = {
                    qty: 0,
                    lots: []
                };
            }
            if (d.type !== '출고' && d.lotNo && !stockMap[d.materialId].lots.includes(d.lotNo)) {
                stockMap[d.materialId].lots.push(d.lotNo);
            }
        });
        // 수량은 상세 팝업과 같은 원장(InvCalc) 기준
        const balances = InvCalc.paintBalances(data);
        Object.keys(stockMap).forEach(mid => {
            stockMap[mid].qty = balances[mid] ? balances[mid].total : 0;
        });

        // 행 데이터 구성 (구매처 → 제품명 순 정렬)
        const rows = Object.entries(stockMap).map(([matId, stock]) => {
            const mat = materials.find(m => m.id === matId);
            if (!mat) return null;
            const price = Number(mat ? mat.purchasePrice : 0) || 0;
            return {
                supplier: mat ? (mat.supplier || '-') : '-',
                name: mat ? mat.name : '(삭제된 도료)',
                unit: mat ? (mat.packUnit || '') : '',
                price: price,
                qty: stock.qty,
                value: stock.qty * price,
                lots: stock.lots
            };
        }).filter(Boolean)
          .sort((a, b) => a.supplier.localeCompare(b.supplier) || a.name.localeCompare(b.name));

        const totalValue = rows.reduce((sum, r) => sum + r.value, 0);

        const suppliers = [...new Set(rows.map(r => r.supplier).filter(s => s !== '-'))].sort();
        const supplierOptions = suppliers.map(s => `<option value="${s}">${s}</option>`).join('');

        const tableRows = rows.length === 0 ?
            `<tr><td colspan="4" style="text-align:center;padding:30px;color:var(--text-muted);">재고 데이터가 없습니다.</td></tr>` :
            rows.map(r => {
                const qtyColor = r.qty <= 0 ? 'var(--accent-red)' : 'var(--accent-green)';
                const lotBadges = r.lots.length > 0 ?
                    r.lots.map(l => `<span style="display:inline-block;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:4px;padding:1px 7px;margin:2px 2px;font-size:0.78rem;color:var(--text-secondary);">${l}</span>`).join('') :
                    '<span style="color:var(--text-muted)">-</span>';
                return `
                    <tr data-supplier="${r.supplier}">
                        <td>${r.supplier}</td>
                        <td><strong>${r.name}</strong></td>
                        <td style="text-align:right;">${UIUtils.formatNumber(r.price)}</td>
                        <td style="text-align:right;font-weight:700;color:${qtyColor};">
                            ${UIUtils.formatNumber(r.qty)}<span style="font-size:0.8rem;font-weight:400;color:var(--text-muted);margin-left:3px;">${r.unit ? r.unit + ' KG' : ''}</span>
                        </td>
                        <td style="text-align:right;font-weight:700;color:var(--text-primary);">
                            ${UIUtils.formatNumber(r.value)}
                        </td>
                        <td>${lotBadges}</td>
                    </tr>`;
            }).join('') + `
                    <tr style="background:var(--bg-secondary); font-weight:700;">
                        <td colspan="4" style="text-align:center;">합계</td>
                        <td style="text-align:right; color:var(--accent-green); font-size:1.1rem;">
                            ${UIUtils.formatNumber(totalValue)}
                        </td>
                        <td></td>
                    </tr>
            `;

        UIUtils.showModal('도료 현재 재고 현황', `
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">
                <span class="material-symbols-outlined" style="color:var(--accent-blue);">filter_alt</span>
                <select class="form-select" id="stockSupplierFilter" style="max-width:200px;"
                        onchange="PaintInventoryModule.filterStock()">
                    <option value="">전체 구매처</option>
                    ${supplierOptions}
                </select>
                <span style="font-size:0.82rem;color:var(--text-muted);">총 ${rows.length}개 품목</span>
            </div>
            <div class="data-table-wrapper">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>구매처</th>
                            <th>제품명</th>
                            <th style="text-align:right;">단가</th>
                            <th style="text-align:right;">현재고</th>
                            <th style="text-align:right;">재공 금액</th>
                            <th>LOT</th>
                        </tr>
                    </thead>
                    <tbody id="stockTableBody">${tableRows}</tbody>
                </table>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
        `, 'lg');
    }

    function filterStock() {
        const supplier = document.getElementById('stockSupplierFilter').value;
        const rows = document.querySelectorAll('#stockTableBody tr');
        rows.forEach(row => {
            row.style.display = (!supplier || row.dataset.supplier === supplier) ? '' : 'none';
        });
    }

    function remove(id) {
        deleteInventoryRecord(id, { refreshDetail: false });
    }

    /** 입출고 이력 행 삭제 — 오류 출고·중복 등록 등을 관리자가 정리할 때 사용.
     *  잔량은 남은 이력에서 다시 계산되므로 별도 보정 없이 기록만 지운다. */
    function deleteInventoryRecord(id, opts) {
        opts = opts || {};
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 입출고 이력을 삭제할 수 있습니다.', 'warning');
            return;
        }
        const d = Storage.getById(STORE, id);
        if (!d) {
            UIUtils.toast('이력 기록을 찾을 수 없습니다.', 'error');
            return;
        }
        const typeLabel = d.type === '출고' ? '출고' : '입고';
        const lotTxt = d.prodLot || d.lotNo || '-';
        const qty = Number(d.quantity) || 0;
        const refreshDetail = opts.refreshDetail !== false;
        UIUtils.confirm(
            typeLabel + ' 이력 ' + UIUtils.formatNumber(qty) + '캔(LOT ' + lotTxt + ')을 삭제하시겠습니까?\n삭제 후 재고는 남은 이력 기준으로 다시 계산됩니다.',
            async () => {
                await Storage.remove(STORE, id);
                UIUtils.toast('삭제되었습니다. 재고가 남은 이력 기준으로 다시 계산됩니다.', 'success');
                loadData();
                if (refreshDetail && d.materialId) {
                    setTimeout(function() {
                        showPaintDetail(d.materialId, { replace: true });
                    }, 80);
                }
            }
        );
    }

    function clearAllInventory() {
        const data = Storage.getAll(STORE);
        if (!data.length) {
            UIUtils.toast('삭제할 재고 데이터가 없습니다.', 'warning');
            return;
        }
        UIUtils.confirm(
            `도료 창고 입출고 이력 전체(${data.length}건)를 삭제합니다.\n이 작업은 되돌릴 수 없습니다. 계속하시겠습니까?`,
            async () => {
                const count = data.length;
                // N번 루프 대신 saveAll([]) 단일 트랜잭션으로 전체 삭제
                await Storage.executeTransaction([
                    { store: STORE, op: 'saveAll', items: [] }
                ]);
                UIUtils.toast(`도료 재고 ${count}건이 삭제되었습니다.`, 'success');
                loadData();
            }
        );
    }

    function exportData() {
        const data = Storage.getAll(STORE);
        if (!data.length) {
            UIUtils.toast('데이터가 없습니다.', 'warning');
            return;
        }
        const materials = Storage.getAll(MATERIALS_STORE);

        const headers = ['날짜', '구매처', '도료명', '포장 용량', 'LOT', '수량', '유형'];
        const rows = data.map(d => {
            const mat = materials.find(m => m.id === d.materialId);
            return [
                d.date,
                mat ? (mat.supplier || '') : '',
                mat ? mat.name : '',
                mat ? (mat.packUnit ? mat.packUnit + ' KG' : '') : '',
                d.lotNo || '',
                d.quantity,
                d.type
            ];
        });
        Storage.exportToCSV(headers, rows, '도료창고_재고');
        UIUtils.toast('내보내기 완료', 'success');
    }

    const TEMP_STANDARD_CONFIG_KEY = 'paint_temperature_standard';

    function _defaultTemperatureStandard() {
        return {
            deptName: '도장사업부',
            processName: '도료보관창고',
            makerRange: '도료MAKER 보관 권장 범위 ▶ 5℃~35℃',
            kcRange: 'KC케미칼 보관 관리 범위 ▶ 10℃~30℃',
            springRange: '3월~5월<br>5.0 ~ 17℃',
            summerRange: '6월~8월<br>21.0 ~ 30℃',
            autumnRange: '9월~11월<br>28.0 ~ 5℃',
            winterRange: '11월~2월<br>0 ~ -20℃',
            coolRule: '28℃ 이상시<br>냉방',
            heatRule: '10℃ 이하 시<br>난방',
            recordBox: '25.8℃',
            sheetLabel: '월별 온도 일일 CHECK SHEET',
            recordNote: '온도계 체크<br>시트에 기록',
            settingTemp: '셋팅온도',
            heatButton: '난방 가동<br>운전/정지',
            coolButton: '냉방 가동<br>운전/정지',
            step1: '온도계 온도를 확인한다.',
            step2Heat: '온도가 10℃ 미만 일 시 왼쪽의 난방 운전 버튼을 눌러 가동.',
            step2Cool: '온도가 28℃ 이상 일시는 오른쪽의 냉방 운전 버튼을 눌러 가동',
            step3: '셋팅 온도는 난방 16℃~20℃, 냉방 22℃~26℃로 한다.<br><span style="margin-left:20px;">(창고 내부 온도 상황에 맞게 조절한다.)</span>',
            stepNo1: '1.',
            stepNo2: '2.',
            stepNo3: '3.',
            revisionNo: '1',
            revisionDate: '23.08.01',
            revisionReason: '최초 작성',
            revisionWriter: '',
            revisionReviewer: '',
            revisionApprover: '',
            revisionNo2: '2',
            revisionDate2: '',
            revisionReason2: '',
            revisionWriter2: '',
            revisionReviewer2: '',
            revisionApprover2: '',
            revisionNo3: '3',
            revisionDate3: '',
            revisionReason3: '',
            revisionWriter3: '',
            revisionReviewer3: '',
            revisionApprover3: '',
            approvals: window.ApprovalUtils ? ApprovalUtils.normalize() : {},
            images: {},
            objects: {
                settingTemp: { slot: 'controller', x: 77, y: 17, w: 22, h: 13, bg: '#9bbb59', color: '#fff', text: '셋팅온도' },
                heatButton:  { slot: 'controller', x: 10, y: 78, w: 22, h: 18, bg: '#b0443e', color: '#fff', text: '난방 가동<br>운전/정지' },
                coolButton:  { slot: 'controller', x: 80, y: 78, w: 24, h: 18, bg: '#3f6fa6', color: '#fff', text: '냉방 가동<br>운전/정지' },
                recordNote:  { slot: 'recordMethod', x: 72, y: 13, w: 26, h: 55, bg: '#9bbb59', color: '#fff', text: '온도계 체크<br>시트에 기록' }
            },
            boxes: {}
        };
    }

    function _editableField(key, data, extraStyle = '') {
        return `<span data-pts-field="${key}" contenteditable="false" style="${extraStyle}">${data[key] || ''}</span>`;
    }

    function _revisionUsers(data, key) {
        let users = [];
        try {
            users = typeof AuthModule !== 'undefined' && AuthModule.getUsers
                ? (AuthModule.getUsers() || []).filter(u => u && u.active !== false)
                : [];
        } catch (e) {}
        const selected = String(data[key] || '').trim();
        if (selected && !users.some(u => String(u.displayName || u.username || '').trim() === selected)) {
            users.unshift({ displayName: selected, username: selected });
        }
        return users;
    }

    function _revisionStampHtml(name, user) {
        const label = String(name || '').trim();
        if (user && user.seal) {
            return `<img src="${_esc(user.seal)}" alt="${_esc(label)} 날인" style="width:34px;height:34px;object-fit:contain;display:block;margin:0 auto;">`;
        }
        return `<span style="display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:2px solid #dc2626;border-radius:50%;color:#dc2626;font-size:9px;font-weight:800;line-height:1.05;text-align:center;transform:rotate(-8deg);">${_esc(label || '날인')}</span>`;
    }

    function _revisionField(key, data) {
        const selected = String(data[key] || '').trim();
        const users = _revisionUsers(data, key);
        const selectedUser = users.find(u => String(u.displayName || u.username || '').trim() === selected);
        const options = `<option value="">선택</option>` + users.map(u => {
            const name = String(u.displayName || u.username || '').trim();
            return `<option value="${_esc(name)}"${name === selected ? ' selected' : ''}>${_esc(name)}</option>`;
        }).join('');
        return `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-height:34px;">
            <select class="pts-revision-select" data-pts-field="${key}" disabled onchange="PaintInventoryModule.onRevisionUserChange(this)" style="width:100%;border:0;background:transparent;text-align:center;font:inherit;padding:0;color:#111827;">
                ${options}
            </select>
            <span data-pts-stamp="${key}" style="display:block;height:34px;">${_revisionStampHtml(selected, selectedUser)}</span>
        </div>`;
    }

    function onRevisionUserChange(select) {
        if (!select) return;
        const name = String(select.value || '').trim();
        const doc = document.getElementById('paintTempStandardDoc');
        const stamp = doc && doc.querySelector(`[data-pts-stamp="${select.dataset.ptsField}"]`);
        let user = null;
        try {
            user = typeof AuthModule !== 'undefined' && AuthModule.getUsers
                ? (AuthModule.getUsers() || []).find(u => String(u.displayName || u.username || '').trim() === name)
                : null;
        } catch (e) {}
        if (stamp) stamp.innerHTML = _revisionStampHtml(name, user);
    }

    function _photoData(data, key) {
        const value = data.images && data.images[key];
        if (!value) return null;
        if (typeof value === 'string') return { src: value, x: 50, y: 50, scale: 100 };
        return {
            src: value.src || '',
            x: Number(value.x ?? 50),
            y: Number(value.y ?? 50),
            scale: Number(value.scale ?? 100)
        };
    }

    function _boxData(data, key) {
        if (!Object.prototype.hasOwnProperty.call(TEMP_STANDARD_BOX_DEFAULTS, key)) {
            return { x: 0, y: 0, w: 0, h: 0, deleted: false };
        }
        const defaults = TEMP_STANDARD_BOX_DEFAULTS[key];
        const value = data.boxes && data.boxes[key];
        const raw = {
            x: Number(value?.x ?? defaults.x ?? 0),
            y: Number(value?.y ?? defaults.y ?? 0),
            w: Number(value?.w ?? defaults.w ?? 0),
            h: Number(value?.h ?? defaults.h ?? 0)
        };
        const invalid = [raw.x, raw.y, raw.w, raw.h].some(v => !Number.isFinite(v))
            || raw.w > 140 || raw.h > 700 || raw.w < 0 || raw.h < 0
            || raw.x < -50 || raw.x > 150 || raw.y < -50 || raw.y > 250;
        return {
            x: invalid ? Number(defaults.x ?? 0) : raw.x,
            y: invalid ? Number(defaults.y ?? 0) : raw.y,
            w: invalid ? Number(defaults.w ?? 0) : raw.w,
            h: invalid ? Number(defaults.h ?? 0) : raw.h,
            deleted: !!value?.deleted
        };
    }

    function _photoImgHtml(photo) {
        return `<img src="${photo.src}" alt="" draggable="false"
                    style="position:absolute;left:${photo.x}%;top:${photo.y}%;width:${photo.scale}%;height:auto;max-width:none;max-height:none;transform:translate(-50%,-50%);display:block;user-select:none;">`;
    }

    const TEMP_STANDARD_IMAGE_FALLBACKS = {};
    const TEMP_STANDARD_BOX_DEFAULTS = {
        makerRangeBox: { x: 0, y: 0, w: 100, h: 43 },
        operationTitle: { x: 0, y: 0, w: 56, h: 28 },
        recordTitle: { x: 0, y: 0, w: 30, h: 28 },
        kcRangeBox: { x: 0, y: 0, w: 100, h: 43 },
        controllerTitle: { x: 0, y: 0, w: 42, h: 28 },
        operationTable: { x: 0, y: 0, w: 100, h: 164 },
        controller: { x: 0, y: 0, w: 100, h: 278 },
        recordBackground: { x: 0, y: 0, w: 69, h: 185 },
        thermometer: { x: 3, y: 7, w: 32, h: 72 },
        checkSheet: { x: 42, y: 42, w: 52, h: 110 }
    };

    function _objectData(data, key) {
        const base = _defaultTemperatureStandard().objects[key] || {};
        return { ...base, ...((data.objects && data.objects[key]) || {}) };
    }

    function _standardObjectHtml(key, data) {
        const o = _objectData(data, key);
        if (o.deleted) return '';
        const bg = o.bg ?? 'transparent';
        const color = o.color ?? '#111827';
        const z = Number(o.z ?? 4);
        const kind = o.kind || 'box';
        const isLine = kind === 'line' || kind === 'arrow';
        const rot = Number(o.rot || 0);
        const textHtml = isLine
            ? `<span style="display:block;width:100%;height:0;border-top:3px solid ${color};position:relative;">
                    ${kind === 'arrow' ? `<span style="position:absolute;right:-2px;top:-7px;width:0;height:0;border-top:6px solid transparent;border-bottom:6px solid transparent;border-left:10px solid ${color};"></span>` : ''}
               </span>`
            : `<span data-pts-object-text="${key}" contenteditable="false"
                    ondblclick="PaintInventoryModule.editTemperatureStandardObjectText(event, '${key}')"
                    style="display:block;width:100%;padding:2px 4px;box-sizing:border-box;">${o.text || ''}</span>`;
        return `<div class="pts-object" data-pts-object="${key}" data-slot="${o.slot || ''}" data-kind="${o.kind || 'box'}" data-bg="${bg}" data-color="${color}" data-z="${z}" data-x="${o.x}" data-y="${o.y}" data-w="${o.w}" data-h="${o.h}" data-rot="${rot}"
                    onmousedown="PaintInventoryModule.startTemperatureStandardObjectDrag(event, '${key}')"
                    onclick="PaintInventoryModule.selectTemperatureStandardObject('${key}');event.stopPropagation();"
                    style="position:absolute;left:${o.x}%;top:${o.y}%;width:${o.w}%;height:${o.h}%;background:${bg};color:${color};font-weight:800;text-align:center;display:flex;align-items:center;justify-content:center;line-height:1.25;border:${isLine ? '1px dashed rgba(37,99,235,.35)' : '2px solid rgba(15,23,42,.35)'};z-index:${z};user-select:none;transform:rotate(${rot}deg);transform-origin:${isLine ? 'left center' : 'center center'};">
                    ${textHtml}
                    <span class="pts-object-resize" onmousedown="PaintInventoryModule.startTemperatureStandardObjectResize(event, '${key}')"></span>
                </div>`;
    }

    function _standardObjectsHtml(slot, data, keys = []) {
        const rendered = new Set(keys);
        let html = keys.map(key => _standardObjectHtml(key, data)).join('');
        Object.entries(data.objects || {}).forEach(([key, object]) => {
            if (rendered.has(key) || object.slot !== slot) return;
            html += _standardObjectHtml(key, data);
        });
        return html;
    }

    function _photoSlot(key, data, fallbackHtml, style = '', overlayHtml = '') {
        TEMP_STANDARD_IMAGE_FALLBACKS[key] = fallbackHtml;
        const photo = _photoData(data, key);
        const box = _boxData(data, key);
        if (box.deleted) return '';
        const boxStyle = `${box.x || box.y ? `left:${box.x}%;top:${box.y}%;` : ''}${box.w ? `width:${box.w}%;` : ''}${box.h ? `height:${box.h}px;` : ''}`;
        const position = (box.x || box.y || box.w || box.h) ? 'absolute' : 'relative';
        return `<div class="pts-photo-slot" data-pts-image="${key}" tabindex="0"
                    data-x="${photo ? photo.x : 50}" data-y="${photo ? photo.y : 50}" data-scale="${photo ? photo.scale : 100}"
                    data-box-x="${box.x}" data-box-y="${box.y}" data-box-w="${box.w}" data-box-h="${box.h}" data-box-key="${Object.prototype.hasOwnProperty.call(TEMP_STANDARD_BOX_DEFAULTS, key) ? 'true' : 'false'}"
                    onclick="PaintInventoryModule.selectTemperatureStandardImage('${key}', event)"
                    onmousedown="PaintInventoryModule.startTemperatureStandardImageDrag(event, '${key}')"
                    onpaste="PaintInventoryModule.pasteTemperatureStandardImage(event, '${key}')"
                    style="${style};${boxStyle};position:${position};outline:none;overflow:hidden;">
                    ${photo
                        ? _photoImgHtml(photo)
                        : `<div class="pts-photo-fallback" style="width:100%;height:100%;">${fallbackHtml}</div>`}
                    ${overlayHtml}
                    <span class="pts-resize-handle pts-resize-nw" data-pts-resize="nw" title="크기 조절"></span>
                    <span class="pts-resize-handle pts-resize-ne" data-pts-resize="ne" title="크기 조절"></span>
                    <span class="pts-resize-handle pts-resize-sw" data-pts-resize="sw" title="크기 조절"></span>
                    <span class="pts-resize-handle pts-resize-se" data-pts-resize="se" title="크기 조절"></span>
                </div>`;
    }

    function _prepareTemperatureStandardLayout(data) {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc) return;
        const table = doc.querySelector('table');
        if (!table || table.closest('[data-pts-image="operationTable"]')) return;

        const box = _boxData(data, 'operationTable');
        if (box.deleted) {
            table.remove();
            return;
        }

        const surface = document.createElement('div');
        surface.dataset.ptsSurface = 'operationCriteria';
        surface.style.cssText = `position:relative;min-height:${Math.max(180, box.h + 18)}px;margin-top:6px;`;

        const wrapper = document.createElement('div');
        wrapper.className = 'pts-photo-slot';
        wrapper.tabIndex = 0;
        wrapper.dataset.ptsImage = 'operationTable';
        wrapper.dataset.x = '50';
        wrapper.dataset.y = '50';
        wrapper.dataset.scale = '100';
        wrapper.dataset.boxX = String(box.x);
        wrapper.dataset.boxY = String(box.y);
        wrapper.dataset.boxW = String(box.w);
        wrapper.dataset.boxH = String(box.h);
        wrapper.dataset.boxKey = 'true';
        wrapper.setAttribute('onclick', "PaintInventoryModule.selectTemperatureStandardImage('operationTable', event)");
        wrapper.setAttribute('onmousedown', "PaintInventoryModule.startTemperatureStandardImageDrag(event, 'operationTable')");
        wrapper.setAttribute('onpaste', "PaintInventoryModule.pasteTemperatureStandardImage(event, 'operationTable')");
        wrapper.style.cssText = `position:absolute;left:${box.x}%;top:${box.y}%;width:${box.w}%;height:${box.h}px;background:#fff;z-index:2;outline:none;overflow:hidden;`;

        table.parentNode.insertBefore(surface, table);
        surface.appendChild(wrapper);
        wrapper.appendChild(table);
        table.style.marginTop = '0';
        wrapper.insertAdjacentHTML('beforeend', `${_standardObjectsHtml('operationTable', data)}
            <span class="pts-resize-handle pts-resize-nw" data-pts-resize="nw" title="크기 조절"></span>
            <span class="pts-resize-handle pts-resize-ne" data-pts-resize="ne" title="크기 조절"></span>
            <span class="pts-resize-handle pts-resize-sw" data-pts-resize="sw" title="크기 조절"></span>
            <span class="pts-resize-handle pts-resize-se" data-pts-resize="se" title="크기 조절"></span>`);
    }

    function _temperatureStandardState() {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc) return null;
        return {
            html: doc.innerHTML,
            deletedBoxes: doc.dataset.deletedBoxes || '',
            deletedObjects: doc.dataset.deletedObjects || ''
        };
    }

    function _restoreTemperatureStandardState(state) {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc || !state) return;
        window._paintTempStandardRestoring = true;
        doc.innerHTML = state.html;
        doc.dataset.deletedBoxes = state.deletedBoxes || '';
        doc.dataset.deletedObjects = state.deletedObjects || '';
        doc.querySelectorAll('[data-pts-field]').forEach(el => {
            el.contentEditable = doc.dataset.editing === 'true' ? 'true' : 'false';
        });
        doc.querySelectorAll('[data-pts-object-text]').forEach(el => {
            el.contentEditable = 'false';
        });
        const selectedObject = doc.querySelector('[data-pts-object].pts-selected');
        const selectedImage = doc.querySelector('[data-pts-image].pts-selected');
        window._paintTempStandardSelectedObject = selectedObject ? selectedObject.dataset.ptsObject : '';
        window._paintTempStandardSelectedImage = selectedImage ? selectedImage.dataset.ptsImage : '';
        window._paintTempStandardSelectedType = selectedObject ? 'object' : (selectedImage ? 'image' : '');
        window._paintTempStandardRestoring = false;
    }

    function _initTemperatureStandardHistory() {
        const state = _temperatureStandardState();
        window._paintTempStandardHistory = state ? [state] : [];
        window._paintTempStandardHistoryIndex = state ? 0 : -1;
    }

    function _commitTemperatureStandardHistory() {
        if (window._paintTempStandardRestoring) return;
        const state = _temperatureStandardState();
        if (!state) return;
        const stack = window._paintTempStandardHistory || [];
        let index = Number(window._paintTempStandardHistoryIndex ?? -1);
        const prev = stack[index];
        if (prev && prev.html === state.html && prev.deletedBoxes === state.deletedBoxes && prev.deletedObjects === state.deletedObjects) return;
        const nextStack = stack.slice(0, index + 1);
        nextStack.push(state);
        while (nextStack.length > 60) nextStack.shift();
        window._paintTempStandardHistory = nextStack;
        window._paintTempStandardHistoryIndex = nextStack.length - 1;
    }

    function undoTemperatureStandardEdit() {
        const stack = window._paintTempStandardHistory || [];
        let index = Number(window._paintTempStandardHistoryIndex ?? -1);
        if (index <= 0) return;
        index -= 1;
        window._paintTempStandardHistoryIndex = index;
        _restoreTemperatureStandardState(stack[index]);
    }

    function redoTemperatureStandardEdit() {
        const stack = window._paintTempStandardHistory || [];
        let index = Number(window._paintTempStandardHistoryIndex ?? -1);
        if (index < 0 || index >= stack.length - 1) return;
        index += 1;
        window._paintTempStandardHistoryIndex = index;
        _restoreTemperatureStandardState(stack[index]);
    }

    async function _loadTemperatureStandard() {
        try {
            const defaults = _defaultTemperatureStandard();
            const saved = (await Storage.getConfigValue(TEMP_STANDARD_CONFIG_KEY)) || {};
            return {
                ...defaults,
                ...saved,
                approvals: window.ApprovalUtils ? ApprovalUtils.normalize(saved.approvals || defaults.approvals) : (saved.approvals || defaults.approvals || {})
            };
        } catch (err) {
            console.warn('[PaintInventory] 온도관리 기준서 설정 로드 실패', err);
            return _defaultTemperatureStandard();
        }
    }

    async function openTemperatureStandard() {
        const data = await _loadTemperatureStandard();
        window._paintTempStandardApprovals = window.ApprovalUtils ? ApprovalUtils.normalize(data.approvals) : (data.approvals || {});
        const deletedBoxes = Object.keys(TEMP_STANDARD_BOX_DEFAULTS)
            .filter(key => data.boxes && data.boxes[key] && data.boxes[key].deleted)
            .join(',');
        const deletedObjects = Object.keys(_defaultTemperatureStandard().objects)
            .filter(key => data.objects && data.objects[key] && data.objects[key].deleted)
            .join(',');
        UIUtils.showModal('도료 보관창고 온도관리 기준서', `
            <style>
                #paintTempStandardDoc [contenteditable="true"] {
                    outline: 2px dashed #2563eb;
                    outline-offset: 2px;
                    background: rgba(219,234,254,.45);
                    border-radius: 3px;
                }
                #paintTempStandardDoc .pts-photo-slot.pts-editing {
                    box-shadow: inset 0 0 0 3px #2563eb;
                    cursor: copy;
                }
                #paintTempStandardDoc .pts-photo-slot.pts-selected {
                    box-shadow: inset 0 0 0 3px #ef4444;
                }
                #paintTempStandardDoc .pts-photo-slot.pts-editing::after {
                    content: "클릭 후 Ctrl+V";
                    position: absolute;
                    left: 8px;
                    bottom: 8px;
                    background: rgba(15,23,42,.78);
                    color: #fff;
                    font-size: 12px;
                    padding: 4px 7px;
                    border-radius: 4px;
                    pointer-events: none;
                }
                #paintTempStandardDoc .pts-resize-handle {
                    display: none;
                    position: absolute;
                    z-index: 6;
                    width: 12px;
                    height: 12px;
                    border: 2px solid #fff;
                    background: #ef4444;
                    box-shadow: 0 1px 4px rgba(15,23,42,.35);
                    border-radius: 50%;
                }
                #paintTempStandardDoc .pts-photo-slot.pts-editing.pts-selected .pts-resize-handle {
                    display: block;
                }
                #paintTempStandardDoc .pts-resize-nw { left: 6px; top: 6px; cursor: nwse-resize; }
                #paintTempStandardDoc .pts-resize-ne { right: 6px; top: 6px; cursor: nesw-resize; }
                #paintTempStandardDoc .pts-resize-sw { left: 6px; bottom: 6px; cursor: nesw-resize; }
                #paintTempStandardDoc .pts-resize-se { right: 6px; bottom: 6px; cursor: nwse-resize; }
                #paintTempStandardDoc .pts-object.pts-selected {
                    outline: 3px solid #ef4444;
                    outline-offset: 2px;
                }
                #paintTempStandardDoc .pts-object {
                    cursor: move;
                }
                #paintTempStandardDoc .pts-object [contenteditable="true"] {
                    cursor: text;
                    user-select: text;
                }
                #paintTempStandardDoc .pts-object-resize {
                    display: none;
                    position: absolute;
                    right: -7px;
                    bottom: -7px;
                    width: 13px;
                    height: 13px;
                    border-radius: 50%;
                    background: #ef4444;
                    border: 2px solid #fff;
                    cursor: nwse-resize;
                    box-shadow: 0 1px 4px rgba(15,23,42,.35);
                }
                #paintTempStandardDoc .pts-object.pts-selected .pts-object-resize {
                    display: block;
                }
            </style>
            <div style="border:2px solid #1d4ed8;background:#fff;color:#111827;font-family:Inter,'Malgun Gothic',sans-serif;">
                <div id="paintTempStandardDoc" data-deleted-boxes="${deletedBoxes}" data-deleted-objects="${deletedObjects}" style="background:#fff;">
                <div style="display:grid;grid-template-columns:220px 1fr 450px;border-bottom:1px solid #111827;">
                    <div style="border-right:1px solid #111827;display:flex;align-items:center;justify-content:center;padding:5px 10px;min-height:92px;">
                        <img src="assets/viscosity-std/image3.png" alt="KC 케미칼 주식회사"
                            style="width:190px;height:auto;max-height:82px;object-fit:contain;display:block;">
                    </div>
                    <div style="display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:900;">작업기준서</div>
                    <div style="border-left:1px solid #111827;display:flex;align-items:flex-end;">
                        <div style="display:grid;grid-template-columns:48px 90px 1fr 52px 52px 52px;width:100%;font-size:13px;text-align:center;line-height:1.2;">
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_editableField('revisionNo3', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_editableField('revisionDate3', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_editableField('revisionReason3', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_revisionField('revisionWriter3', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_revisionField('revisionReviewer3', data)}</div>
                            <div style="border-bottom:1px solid #111827;padding:3px 4px;">${_revisionField('revisionApprover3', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_editableField('revisionNo2', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_editableField('revisionDate2', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_editableField('revisionReason2', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_revisionField('revisionWriter2', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_revisionField('revisionReviewer2', data)}</div>
                            <div style="border-bottom:1px solid #111827;padding:3px 4px;">${_revisionField('revisionApprover2', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_editableField('revisionNo', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_editableField('revisionDate', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_editableField('revisionReason', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_revisionField('revisionWriter', data)}</div>
                            <div style="border-right:1px solid #111827;border-bottom:1px solid #111827;padding:3px 4px;">${_revisionField('revisionReviewer', data)}</div>
                            <div style="border-bottom:1px solid #111827;padding:3px 4px;">${_revisionField('revisionApprover', data)}</div>
                            <div style="border-right:1px solid #111827;padding:3px 4px;font-weight:800;">NO</div>
                            <div style="border-right:1px solid #111827;padding:3px 4px;font-weight:800;">작성일자</div>
                            <div style="border-right:1px solid #111827;padding:3px 4px;font-weight:800;">개정사유</div>
                            <div style="border-right:1px solid #111827;padding:3px 4px;font-weight:800;">작성</div>
                            <div style="border-right:1px solid #111827;padding:3px 4px;font-weight:800;">검토</div>
                            <div style="padding:3px 4px;font-weight:800;">승인</div>
                        </div>
                    </div>
                </div>

                <div style="display:grid;grid-template-columns:1fr 1fr;">
                    <section style="border-right:1px dotted #6b7280;padding:8px 10px 16px;">
                        <div data-pts-surface="makerRangeSurface" style="position:relative;min-height:52px;">
                            ${_photoSlot('makerRangeBox', data, `
                                <div style="background:#d9d9d9;padding:7px 8px;font-size:20px;color:#111827;box-sizing:border-box;height:100%;display:flex;align-items:center;">
                                    <span style="color:#000;font-weight:900;">■</span>
                                    ${_editableField('makerRange', data, 'margin-left:8px;')}
                                </div>
                            `, 'z-index:2;')}
                        </div>
                        <div data-pts-surface="operationTitleSurface" style="position:relative;min-height:36px;margin-top:20px;">
                            ${_photoSlot('operationTitle', data, `<div style="font-weight:800;height:100%;display:flex;align-items:center;">■ 냉난방기 가동 기준</div>`, 'z-index:2;')}
                        </div>
                        <table style="width:100%;border-collapse:collapse;margin-top:6px;font-size:14px;text-align:center;">
                            <thead>
                                <tr style="background:#c4d79b;">
                                    <th style="border:1px solid #111827;padding:4px;">계절별</th>
                                    <th style="border:1px solid #111827;padding:4px;">외부평균온도</th>
                                    <th style="border:1px solid #111827;padding:4px;">가동구분</th>
                                    <th style="border:1px solid #111827;padding:4px;">온도별</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr>
                                    <td style="border:1px solid #111827;padding:4px;background:#e5e7eb;">봄</td>
                                    <td style="border:1px solid #111827;padding:4px;">${_editableField('springRange', data)}</td>
                                    <td style="border:1px solid #111827;padding:4px;">비가동</td>
                                    <td rowspan="2" style="border:1px solid #111827;padding:4px;background:#5b9bd5;color:#001f3f;font-weight:800;">${_editableField('coolRule', data)}</td>
                                </tr>
                                <tr>
                                    <td style="border:1px solid #111827;padding:4px;background:#5b9bd5;color:#fff;">여름</td>
                                    <td style="border:1px solid #111827;padding:4px;background:#5b9bd5;color:#fff;">${_editableField('summerRange', data)}</td>
                                    <td style="border:1px solid #111827;padding:4px;background:#5b9bd5;color:#fff;">냉방</td>
                                </tr>
                                <tr>
                                    <td style="border:1px solid #111827;padding:4px;background:#e5e7eb;">가을</td>
                                    <td style="border:1px solid #111827;padding:4px;">${_editableField('autumnRange', data)}</td>
                                    <td style="border:1px solid #111827;padding:4px;">비가동</td>
                                    <td rowspan="2" style="border:1px solid #111827;padding:4px;background:#ff0000;color:#fff;font-weight:800;">${_editableField('heatRule', data)}</td>
                                </tr>
                                <tr>
                                    <td style="border:1px solid #111827;padding:4px;background:#ff0000;color:#fff;">겨울</td>
                                    <td style="border:1px solid #111827;padding:4px;background:#ff0000;color:#fff;">${_editableField('winterRange', data)}</td>
                                    <td style="border:1px solid #111827;padding:4px;background:#ff0000;color:#fff;">난방</td>
                                </tr>
                            </tbody>
                        </table>
                        <div data-pts-surface="recordTitleSurface" style="position:relative;min-height:36px;margin-top:20px;">
                            ${_photoSlot('recordTitle', data, `<div style="font-weight:800;height:100%;display:flex;align-items:center;">■ 기록 방법</div>`, 'z-index:2;')}
                        </div>
                        <div data-pts-surface="recordMethod" class="pts-object-surface"
                            style="position:relative;min-height:220px;margin-top:10px;border:1px solid transparent;">
                            ${_photoSlot('recordBackground', data, '', 'background:#f8fafc;border:1px solid #d1d5db;box-sizing:border-box;z-index:1;')}
                            ${_photoSlot('thermometer', data, `<div style="display:inline-block;border:3px dashed #facc15;border-radius:10px;padding:10px 18px;font-size:28px;font-weight:800;color:#64748b;background:#fff;">${data.recordBox}</div>`, 'z-index:2;')}
                            ${_photoSlot('checkSheet', data, `<div style="border:1px solid #111827;background:#fff;height:100%;display:flex;align-items:center;justify-content:center;font-size:12px;color:#475569;box-sizing:border-box;">${data.sheetLabel}</div>`, 'z-index:2;')}
                            ${_standardObjectsHtml('recordMethod', data, ['recordNote'])}
                        </div>
                    </section>

                    <section style="padding:8px 10px 16px;">
                        <div data-pts-surface="kcRangeSurface" style="position:relative;min-height:52px;">
                            ${_photoSlot('kcRangeBox', data, `
                                <div style="background:#d9d9d9;padding:7px 8px;font-size:20px;color:#ff0000;box-sizing:border-box;height:100%;display:flex;align-items:center;">
                                    <span style="font-weight:900;">■</span>
                                    ${_editableField('kcRange', data, 'margin-left:8px;')}
                                </div>
                            `, 'z-index:2;')}
                        </div>
                        <div data-pts-surface="controllerTitleSurface" style="position:relative;min-height:36px;margin-top:20px;">
                            ${_photoSlot('controllerTitle', data, `<div style="font-weight:800;height:100%;display:flex;align-items:center;">■ 냉난방기 작동 방법</div>`, 'z-index:2;')}
                        </div>
                        <div data-pts-surface="controllerSurface" style="position:relative;min-height:300px;margin-top:12px;">
                            ${_photoSlot('controller', data, `
                            <div style="position:relative;background:#e5e7eb;border:1px solid #cbd5e1;height:100%;overflow:hidden;box-sizing:border-box;">
                                <div style="position:absolute;left:72px;right:130px;top:36px;height:72px;background:#1f2937;border-radius:45px 45px 16px 16px;box-shadow:inset 0 0 0 10px #64748b;"></div>
                                <div style="position:absolute;left:205px;top:55px;background:#0f172a;color:#7cff00;font-size:34px;font-family:monospace;padding:8px 30px;border-radius:4px;">16</div>
                                <div style="position:absolute;left:160px;right:160px;top:130px;height:52px;background:#cbd5e1;border-radius:26px;"></div>
                                <div style="position:absolute;left:230px;top:143px;width:34px;height:22px;background:#94a3b8;border-radius:50%;"></div>
                                <div style="position:absolute;left:278px;top:143px;width:50px;height:22px;background:#94a3b8;border-radius:50%;"></div>
                            </div>`, 'z-index:1;',
                            `${_standardObjectsHtml('controller', data, ['settingTemp', 'heatButton', 'coolButton'])}`)}
                        </div>
                        <div style="display:grid;grid-template-columns:28px 1fr;column-gap:6px;row-gap:6px;margin:28px 0 0 0;font-size:16px;line-height:1.65;">
                            <div style="text-align:right;">${_editableField('stepNo1', data)}</div>
                            <div>${_editableField('step1', data)}</div>
                            <div style="text-align:right;">${_editableField('stepNo2', data)}</div>
                            <div><span style="color:#c2410c;">${_editableField('step2Heat', data)}</span><br>
                                <span style="color:#2563eb;">${_editableField('step2Cool', data)}</span></div>
                            <div style="text-align:right;">${_editableField('stepNo3', data)}</div>
                            <div>${_editableField('step3', data)}</div>
                        </div>
                    </section>
                </div>
                </div>
            </div>
        `, `<div id="paintTempStandardFooter">${_temperatureStandardFooter(false)}</div>`, 'xl');
        _prepareTemperatureStandardLayout(data);
        _initTemperatureStandardHistory();
        _renderTemperatureStandardFooter(false);
    }

    function _temperatureStandardFooter(editing) {
        if (!editing) {
            return `
                <button class="btn btn-outline" onclick="PaintInventoryModule.setTemperatureStandardEdit(true)">편집</button>
                <button class="btn btn-secondary" onclick="PaintInventoryModule.printTemperatureStandard()">인쇄</button>
                <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`;
        }
        return `
            <button class="btn btn-outline" onclick="PaintInventoryModule.addTemperatureStandardObject('text')">텍스트</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.addTemperatureStandardObject('box')">사각형</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.startTemperatureStandardLineTool('arrow')">화살표</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.startTemperatureStandardLineTool('line')">선</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.undoTemperatureStandardEdit()">되돌리기</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.redoTemperatureStandardEdit()">다시실행</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.duplicateTemperatureStandardObject()">복제</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.rotateTemperatureStandardObject(-15)">왼쪽 회전</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.rotateTemperatureStandardObject(15)">오른쪽 회전</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.arrangeTemperatureStandardObject('front')">앞으로</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.arrangeTemperatureStandardObject('back')">뒤로</button>
            <button class="btn btn-outline" onclick="PaintInventoryModule.resetTemperatureStandard()">기본값(전 저장 정보)</button>
            <button class="btn btn-primary" onclick="PaintInventoryModule.saveTemperatureStandard()">저장</button>`;
    }

    function _renderTemperatureStandardFooter(editing) {
        const footer = document.getElementById('paintTempStandardFooter');
        if (footer) footer.innerHTML = _temperatureStandardFooter(!!editing);
    }

    function _renderTemperatureStandardApprovals() {
        const box = document.getElementById('paintTempApprovalBox');
        if (!box || !window.ApprovalUtils) return;
        window._paintTempStandardApprovals = ApprovalUtils.collect('paintTempApproval', window._paintTempStandardApprovals || {});
        box.innerHTML = ApprovalUtils.render(window._paintTempStandardApprovals, {
            prefix: 'paintTempApproval',
            editable: true,
            signHandler: 'PaintInventoryModule.signTemperatureStandardApproval',
            clearHandler: 'PaintInventoryModule.clearTemperatureStandardApproval'
        });
    }

    async function _persistTemperatureStandardApprovals() {
        try {
            await Storage.setConfigValue(TEMP_STANDARD_CONFIG_KEY, _collectTemperatureStandard());
        } catch (err) {
            console.error('[PaintInventory] approval save failed', err);
            UIUtils.toast('서명 저장에 실패했습니다. 서버 연결 상태를 확인하세요.', 'error');
        }
    }

    async function signTemperatureStandardApproval(roleKey) {
        if (!window.ApprovalUtils) return;
        window._paintTempStandardApprovals = ApprovalUtils.collect('paintTempApproval', window._paintTempStandardApprovals || {});
        window._paintTempStandardApprovals = ApprovalUtils.sign(window._paintTempStandardApprovals, roleKey);
        _renderTemperatureStandardApprovals();
        await _persistTemperatureStandardApprovals();
    }

    async function clearTemperatureStandardApproval(roleKey) {
        if (!window.ApprovalUtils) return;
        window._paintTempStandardApprovals = ApprovalUtils.collect('paintTempApproval', window._paintTempStandardApprovals || {});
        window._paintTempStandardApprovals = ApprovalUtils.clear(window._paintTempStandardApprovals, roleKey);
        _renderTemperatureStandardApprovals();
        await _persistTemperatureStandardApprovals();
    }

    function setTemperatureStandardEdit(enabled) {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc) return;
        doc.querySelectorAll('[data-pts-field]').forEach(el => {
            if (el.matches('select')) {
                el.disabled = !enabled;
            } else {
                el.contentEditable = enabled ? 'true' : 'false';
            }
        });
        doc.querySelectorAll('[data-pts-image]').forEach(el => {
            el.classList.toggle('pts-editing', !!enabled);
        });
        doc.dataset.editing = enabled ? 'true' : 'false';
        if (window._paintTempStandardPasteHandler) {
            document.removeEventListener('paste', window._paintTempStandardPasteHandler, true);
            window._paintTempStandardPasteHandler = null;
        }
        if (window._paintTempStandardKeyHandler) {
            document.removeEventListener('keydown', window._paintTempStandardKeyHandler, true);
            window._paintTempStandardKeyHandler = null;
        }
        if (window._paintTempStandardPointerHandler) {
            doc.removeEventListener('mousedown', window._paintTempStandardPointerHandler, true);
            window._paintTempStandardPointerHandler = null;
        }
        if (window._paintTempStandardClickHandler) {
            doc.removeEventListener('click', window._paintTempStandardClickHandler, true);
            window._paintTempStandardClickHandler = null;
        }
        if (window._paintTempStandardToolHandler) {
            doc.removeEventListener('click', window._paintTempStandardToolHandler, true);
            window._paintTempStandardToolHandler = null;
        }
        if (enabled) {
            _renderTemperatureStandardFooter(true);
            doc.querySelectorAll('[data-pts-object-text]').forEach(el => {
                el.contentEditable = 'false';
            });
            window._paintTempStandardPasteHandler = (event) => pasteTemperatureStandardImage(event);
            document.addEventListener('paste', window._paintTempStandardPasteHandler, true);
            window._paintTempStandardKeyHandler = (event) => {
                const key = event.key.toLowerCase();
                const active = document.activeElement;
                if ((event.ctrlKey || event.metaKey) && !active?.isContentEditable) {
                    if (key === 'z') {
                        event.preventDefault();
                        if (event.shiftKey) redoTemperatureStandardEdit();
                        else undoTemperatureStandardEdit();
                        return;
                    }
                    if (key === 'y') {
                        event.preventDefault();
                        redoTemperatureStandardEdit();
                        return;
                    }
                    if (key === 'v') {
                        event.preventDefault();
                        pasteTemperatureStandardImage(event);
                        return;
                    }
                }
                if (!['Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                if (active && active.isContentEditable) return;
                event.preventDefault();
                if (event.key === 'Delete') deleteSelectedTemperatureStandardObject();
                else nudgeSelectedTemperatureStandardObject(event.key, event.ctrlKey, event.altKey);
            };
            document.addEventListener('keydown', window._paintTempStandardKeyHandler, true);
            window._paintTempStandardPointerHandler = (event) => {
                if (_handleTemperatureStandardDrawStart(event)) return;
                const editable = event.target.closest('[contenteditable="true"]');
                if (editable) return;

                const objectEl = event.target.closest('[data-pts-object]');
                if (objectEl) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.target.closest('.pts-object-resize')) {
                        startTemperatureStandardObjectResize(event, objectEl.dataset.ptsObject);
                    } else {
                        startTemperatureStandardObjectDrag(event, objectEl.dataset.ptsObject);
                    }
                    return;
                }

                const imageEl = event.target.closest('[data-pts-image]');
                if (imageEl) {
                    event.preventDefault();
                    event.stopPropagation();
                    startTemperatureStandardImageDrag(event, imageEl.dataset.ptsImage);
                }
            };
            doc.addEventListener('mousedown', window._paintTempStandardPointerHandler, true);
            window._paintTempStandardClickHandler = (event) => {
                const editable = event.target.closest('[contenteditable="true"]');
                if (editable) return;

                const objectEl = event.target.closest('[data-pts-object]');
                if (objectEl) {
                    event.preventDefault();
                    event.stopPropagation();
                    selectTemperatureStandardObject(objectEl.dataset.ptsObject);
                    return;
                }

                const imageEl = event.target.closest('[data-pts-image]');
                if (imageEl) {
                    event.preventDefault();
                    event.stopPropagation();
                    selectTemperatureStandardImage(imageEl.dataset.ptsImage);
                }
            };
            doc.addEventListener('click', window._paintTempStandardClickHandler, true);
            const firstSlot = doc.querySelector('[data-pts-image]');
            if (firstSlot && !doc.querySelector('.pts-photo-slot.pts-selected')) {
                selectTemperatureStandardImage(firstSlot.dataset.ptsImage);
            }
            _initTemperatureStandardHistory();
        } else {
            _renderTemperatureStandardFooter(false);
            doc.querySelectorAll('[data-pts-object-text]').forEach(el => {
                el.contentEditable = 'false';
            });
            doc.querySelectorAll('.pts-selected').forEach(el => el.classList.remove('pts-selected'));
            window._paintTempStandardSelectedImage = '';
            window._paintTempStandardSelectedObject = '';
        }
        UIUtils.toast(enabled ? '편집 모드입니다. 사각 객체는 클릭으로 선택하고 더블클릭으로 글자를 수정합니다. Delete는 선택 객체 삭제, Ctrl/Alt+방향키는 이동/크기 조절입니다.' : '편집 모드를 종료했습니다.', 'info');
    }

    function _collectTemperatureStandard() {
        const doc = document.getElementById('paintTempStandardDoc');
        const data = _defaultTemperatureStandard();
        if (!doc) return data;
        data.approvals = window.ApprovalUtils
            ? ApprovalUtils.collect('paintTempApproval', window._paintTempStandardApprovals || data.approvals)
            : (window._paintTempStandardApprovals || data.approvals || {});
        window._paintTempStandardApprovals = data.approvals;
        doc.querySelectorAll('[data-pts-field]').forEach(el => {
            data[el.dataset.ptsField] = el.matches('select')
                ? String(el.value || '').trim()
                : el.innerHTML.trim();
        });
        data.images = {};
        doc.querySelectorAll('[data-pts-image]').forEach(el => {
            const img = el.querySelector('img');
            if (img && img.src) {
                data.images[el.dataset.ptsImage] = {
                    src: img.src,
                    x: Number(el.dataset.x || 50),
                    y: Number(el.dataset.y || 50),
                    scale: Number(el.dataset.scale || 100)
                };
            }
        });
        data.boxes = {};
        const deletedBoxes = new Set((doc.dataset.deletedBoxes || '').split(',').filter(Boolean));
        Object.keys(TEMP_STANDARD_BOX_DEFAULTS).forEach(key => {
            if (deletedBoxes.has(key)) {
                data.boxes[key] = { ..._boxData(data, key), deleted: true };
                return;
            }
            const el = doc.querySelector(`[data-pts-image="${key}"]`);
            if (!el) return;
            data.boxes[key] = {
                x: Number(el.dataset.boxX || 0),
                y: Number(el.dataset.boxY || 0),
                w: Number(el.dataset.boxW || 0),
                h: Number(el.dataset.boxH || 0),
                deleted: false
            };
        });
        data.objects = {};
        const deletedObjects = (doc.dataset.deletedObjects || '').split(',').filter(Boolean);
        deletedObjects.forEach(key => {
            data.objects[key] = { ..._objectData(data, key), deleted: true };
        });
        doc.querySelectorAll('[data-pts-object]').forEach(el => {
            const key = el.dataset.ptsObject;
            const base = _objectData(data, key);
            data.objects[key] = {
                ...base,
                slot: el.dataset.slot || base.slot || '',
                kind: el.dataset.kind || base.kind || 'box',
                bg: el.dataset.bg || base.bg || 'transparent',
                color: el.dataset.color || base.color || '#111827',
                z: Number(el.dataset.z || base.z || 4),
                x: Number(el.dataset.x || base.x || 50),
                y: Number(el.dataset.y || base.y || 50),
                w: Number(el.dataset.w || base.w || 20),
                h: Number(el.dataset.h || base.h || 12),
                rot: Number(el.dataset.rot || base.rot || 0),
                text: (el.querySelector('[data-pts-object-text]') || el).innerHTML.trim()
            };
        });
        return data;
    }

    async function saveTemperatureStandard() {
        try {
            await Storage.setConfigValue(TEMP_STANDARD_CONFIG_KEY, _collectTemperatureStandard());
            setTemperatureStandardEdit(false);
            UIUtils.toast('온도관리 기준서가 저장되었습니다.', 'success');
        } catch (err) {
            console.error('[PaintInventory] 온도관리 기준서 저장 실패', err);
            UIUtils.toast('저장에 실패했습니다. 서버 연결 상태를 확인하세요.', 'error');
        }
    }

    async function resetTemperatureStandard() {
        UIUtils.confirm('온도관리 기준서를 기본값으로 복원하시겠습니까?', async () => {
            try {
                await Storage.setConfigValue(TEMP_STANDARD_CONFIG_KEY, _defaultTemperatureStandard());
                UIUtils.toast('기본값으로 복원되었습니다.', 'success');
                openTemperatureStandard();
            } catch (err) {
                console.error('[PaintInventory] 온도관리 기준서 복원 실패', err);
                UIUtils.toast('복원에 실패했습니다. 서버 연결 상태를 확인하세요.', 'error');
            }
        });
    }

    function selectTemperatureStandardImage(slotKey, event = null) {
        if (event && event.target.closest('[data-pts-object]')) {
            event.stopPropagation();
            return;
        }
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc) return;
        doc.querySelectorAll('.pts-selected').forEach(el => el.classList.remove('pts-selected'));
        const target = doc.querySelector(`[data-pts-image="${slotKey}"]`);
        if (!target) return;
        target.classList.add('pts-selected');
        target.focus();
        window._paintTempStandardSelectedImage = slotKey;
        window._paintTempStandardSelectedObject = '';
        window._paintTempStandardSelectedType = 'image';
    }

    function selectTemperatureStandardObject(objectKey) {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc) return;
        doc.querySelectorAll('[data-pts-object-text][contenteditable="true"]').forEach(el => {
            el.contentEditable = 'false';
        });
        doc.querySelectorAll('.pts-selected').forEach(el => el.classList.remove('pts-selected'));
        const target = doc.querySelector(`[data-pts-object="${objectKey}"]`);
        if (!target) return;
        target.classList.add('pts-selected');
        const slot = target.closest('[data-pts-image]');
        window._paintTempStandardSelectedImage = slot ? slot.dataset.ptsImage : '';
        window._paintTempStandardSelectedObject = objectKey;
        window._paintTempStandardSelectedType = 'object';
    }

    function editTemperatureStandardObjectText(event, objectKey) {
        event.preventDefault();
        event.stopPropagation();
        selectTemperatureStandardObject(objectKey);
        const textEl = document.querySelector(`[data-pts-object-text="${objectKey}"]`);
        if (!textEl) return;
        textEl.contentEditable = 'true';
        textEl.focus();
        const range = document.createRange();
        range.selectNodeContents(textEl);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        textEl.addEventListener('blur', () => {
            textEl.contentEditable = 'false';
            _commitTemperatureStandardHistory();
        }, { once: true });
    }

    function _setObjectGeometry(target, x, y, w, h) {
        target.dataset.x = String(x);
        target.dataset.y = String(y);
        target.dataset.w = String(w);
        target.dataset.h = String(h);
        target.style.left = `${x}%`;
        target.style.top = `${y}%`;
        target.style.width = `${w}%`;
        target.style.height = `${h}%`;
    }

    function _setBoxGeometry(target, x, y, w, h) {
        target.dataset.boxX = String(x);
        target.dataset.boxY = String(y);
        target.dataset.boxW = String(w);
        target.dataset.boxH = String(h);
        target.style.left = `${x}%`;
        target.style.top = `${y}%`;
        if (w > 0) target.style.width = `${w}%`;
        if (h > 0) target.style.height = `${h}px`;
    }

    function nudgeSelectedTemperatureStandardObject(key, ctrlKey, altKey) {
        const step = ctrlKey ? 1 : 3;
        const resize = !!altKey;
        const dir = {
            ArrowLeft: [-step, 0],
            ArrowRight: [step, 0],
            ArrowUp: [0, -step],
            ArrowDown: [0, step]
        }[key];
        if (!dir) return;

        const objectKey = window._paintTempStandardSelectedObject;
        if (objectKey) {
            const target = document.querySelector(`[data-pts-object="${objectKey}"]`);
            if (!target) return;
            const x = Number(target.dataset.x || 50);
            const y = Number(target.dataset.y || 50);
            const w = Number(target.dataset.w || 20);
            const h = Number(target.dataset.h || 12);
            if (resize) _setObjectGeometry(target, x, y, Math.max(6, w + dir[0]), Math.max(5, h + dir[1]));
            else _setObjectGeometry(target, x + dir[0], y + dir[1], w, h);
            _commitTemperatureStandardHistory();
            return;
        }

        const imageKey = window._paintTempStandardSelectedImage;
        const target = imageKey ? document.querySelector(`[data-pts-image="${imageKey}"]`) : null;
        if (!target) return;
        const isBoxSlot = target.dataset.boxKey === 'true';
        const img = target.querySelector('img');
        if (img && !isBoxSlot) {
            let x = Number(target.dataset.x || 50);
            let y = Number(target.dataset.y || 50);
            let scale = Number(target.dataset.scale || 100);
            if (resize) scale = Math.max(20, Math.min(260, scale + dir[0] + dir[1]));
            else { x += dir[0]; y += dir[1]; }
            target.dataset.x = String(x);
            target.dataset.y = String(y);
            target.dataset.scale = String(scale);
            img.style.left = `${x}%`;
            img.style.top = `${y}%`;
            img.style.width = `${scale}%`;
            _commitTemperatureStandardHistory();
            return;
        }
        if (!isBoxSlot) return;
        const bx = Number(target.dataset.boxX || 0);
        const by = Number(target.dataset.boxY || 0);
        const bw = Number(target.dataset.boxW || 0) || Math.round((target.offsetWidth / Math.max(1, target.parentElement.offsetWidth)) * 100);
        const bh = Number(target.dataset.boxH || 0) || target.offsetHeight;
        if (resize) _setBoxGeometry(target, bx, by, Math.max(8, bw + dir[0]), Math.max(24, bh + dir[1] * 3));
        else _setBoxGeometry(target, bx + dir[0], by + dir[1], bw, bh);
        _commitTemperatureStandardHistory();
    }

    function startTemperatureStandardObjectDrag(event, objectKey) {
        const target = document.querySelector(`[data-pts-object="${objectKey}"]`);
        const surface = target && (target.closest('[data-pts-image]') || target.closest('[data-pts-surface]'));
        const doc = document.getElementById('paintTempStandardDoc');
        if (!target || !surface || doc?.dataset.editing !== 'true') return;
        if (event.target.closest('.pts-object-resize')) return;
        event.preventDefault();
        event.stopPropagation();
        selectTemperatureStandardObject(objectKey);
        const rect = surface.getBoundingClientRect();
        const startX = event.clientX;
        const startY = event.clientY;
        const originX = Number(target.dataset.x || 50);
        const originY = Number(target.dataset.y || 50);
        const w = Number(target.dataset.w || 20);
        const h = Number(target.dataset.h || 12);
        const onMove = (moveEvent) => {
            const x = originX + ((moveEvent.clientX - startX) / rect.width) * 100;
            const y = originY + ((moveEvent.clientY - startY) / rect.height) * 100;
            _setObjectGeometry(target, x, y, w, h);
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            _commitTemperatureStandardHistory();
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }

    function startTemperatureStandardObjectResize(event, objectKey) {
        const target = document.querySelector(`[data-pts-object="${objectKey}"]`);
        const surface = target && (target.closest('[data-pts-image]') || target.closest('[data-pts-surface]'));
        const doc = document.getElementById('paintTempStandardDoc');
        if (!target || !surface || doc?.dataset.editing !== 'true') return;
        event.preventDefault();
        event.stopPropagation();
        selectTemperatureStandardObject(objectKey);
        const rect = surface.getBoundingClientRect();
        const startX = event.clientX;
        const startY = event.clientY;
        const x = Number(target.dataset.x || 50);
        const y = Number(target.dataset.y || 50);
        const originW = Number(target.dataset.w || 20);
        const originH = Number(target.dataset.h || 12);
        const onMove = (moveEvent) => {
            const w = Math.max(6, Math.min(60, originW + ((moveEvent.clientX - startX) / rect.width) * 100));
            const h = Math.max(5, Math.min(40, originH + ((moveEvent.clientY - startY) / rect.height) * 100));
            _setObjectGeometry(target, x, y, w, h);
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            _commitTemperatureStandardHistory();
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }

    function _selectedTemperatureStandardContainer() {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc) return null;
        const selectedObject = doc.querySelector('[data-pts-object].pts-selected');
        if (selectedObject) return selectedObject.closest('[data-pts-image]') || selectedObject.closest('[data-pts-surface]');
        const selectedImage = doc.querySelector('[data-pts-image].pts-selected');
        if (selectedImage) return selectedImage;
        return doc.querySelector('[data-pts-image="controller"]') || doc.querySelector('[data-pts-image]');
    }

    function _appendTemperatureStandardObject(container, object) {
        const data = { objects: { [object.key]: object } };
        const firstHandle = container.querySelector('.pts-resize-handle');
        if (firstHandle) firstHandle.insertAdjacentHTML('beforebegin', _standardObjectHtml(object.key, data));
        else container.insertAdjacentHTML('beforeend', _standardObjectHtml(object.key, data));
        selectTemperatureStandardObject(object.key);
        _commitTemperatureStandardHistory();
    }

    function startTemperatureStandardLineTool(type = 'line') {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc) return;
        if (doc.dataset.editing !== 'true') setTemperatureStandardEdit(true);
        doc.dataset.drawTool = type === 'arrow' ? 'arrow' : 'line';
        UIUtils.toast('그릴 영역에서 마우스로 드래그해 선을 그리세요.', 'info');
    }

    function _handleTemperatureStandardDrawStart(event) {
        const doc = document.getElementById('paintTempStandardDoc');
        const tool = doc?.dataset.drawTool;
        if (!tool || doc.dataset.editing !== 'true') return false;
        const surface = event.target.closest('[data-pts-image], [data-pts-surface]');
        if (!surface || event.target.closest('[data-pts-object]')) return false;
        event.preventDefault();
        event.stopPropagation();

        const rect = surface.getBoundingClientRect();
        const startXPct = ((event.clientX - rect.left) / rect.width) * 100;
        const startYPct = ((event.clientY - rect.top) / rect.height) * 100;
        const key = `custom_${Date.now()}`;
        const slot = surface.dataset.ptsImage || surface.dataset.ptsSurface || 'controller';
        const object = {
            key,
            slot,
            kind: tool,
            x: startXPct,
            y: startYPct,
            w: 2,
            h: 5,
            rot: 0,
            z: 9,
            bg: 'rgba(255,255,255,0)',
            color: '#111827',
            text: tool === 'arrow' ? '화살표' : '선'
        };
        _appendTemperatureStandardObject(surface, object);
        const target = surface.querySelector(`[data-pts-object="${key}"]`);

        const onMove = (moveEvent) => {
            if (!target) return;
            const endXPct = ((moveEvent.clientX - rect.left) / rect.width) * 100;
            const endYPct = ((moveEvent.clientY - rect.top) / rect.height) * 100;
            const dx = endXPct - startXPct;
            const dy = endYPct - startYPct;
            const length = Math.max(3, Math.sqrt(dx * dx + dy * dy));
            const angle = Math.atan2(dy, dx) * 180 / Math.PI;
            _setObjectGeometry(target, startXPct, startYPct, length, 5);
            target.dataset.rot = String(angle);
            target.style.transform = `rotate(${angle}deg)`;
            target.style.transformOrigin = 'left center';
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            delete doc.dataset.drawTool;
            _commitTemperatureStandardHistory();
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        return true;
    }

    function rotateTemperatureStandardObject(delta) {
        const target = document.querySelector('[data-pts-object].pts-selected');
        if (!target) return;
        const kind = target.dataset.kind || 'box';
        const current = Number(target.dataset.rot || 0);
        const next = current + Number(delta || 0);
        target.dataset.rot = String(next);
        target.style.transform = `rotate(${next}deg)`;
        target.style.transformOrigin = (kind === 'line' || kind === 'arrow') ? 'left center' : 'center center';
        _commitTemperatureStandardHistory();
    }

    function addTemperatureStandardObject(type = 'text') {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc) return;
        if (doc.dataset.editing !== 'true') setTemperatureStandardEdit(true);
        const container = _selectedTemperatureStandardContainer();
        if (!container) return;
        const key = `custom_${Date.now()}`;
        const slot = container.dataset.ptsImage || container.dataset.ptsSurface || 'controller';
        const isText = type === 'text';
        const isLine = type === 'line' || type === 'arrow';
        _appendTemperatureStandardObject(container, {
            key,
            slot,
            kind: isLine ? type : (isText ? 'text' : 'box'),
            x: 12,
            y: 12,
            w: isLine ? 28 : (isText ? 24 : 22),
            h: isLine ? 6 : (isText ? 12 : 18),
            rot: 0,
            z: isText ? 50 : 8,
            bg: isText || isLine ? 'rgba(255,255,255,0)' : '#2563eb',
            color: isLine ? '#111827' : (isText ? '#111827' : '#ffffff'),
            text: isText ? '텍스트' : (type === 'arrow' ? '화살표' : (type === 'line' ? '선' : '사각형'))
        });
    }

    function duplicateTemperatureStandardObject() {
        const source = document.querySelector('[data-pts-object].pts-selected');
        const container = source && (source.closest('[data-pts-image]') || source.closest('[data-pts-surface]'));
        if (!source || !container) return;
        const key = `custom_${Date.now()}`;
        _appendTemperatureStandardObject(container, {
            key,
            slot: source.dataset.slot || container.dataset.ptsImage || container.dataset.ptsSurface || '',
            kind: source.dataset.kind || 'box',
            x: Number(source.dataset.x || 10) + 3,
            y: Number(source.dataset.y || 10) + 3,
            w: Number(source.dataset.w || 20),
            h: Number(source.dataset.h || 12),
            rot: Number(source.dataset.rot || 0),
            z: Number(source.dataset.z || 4) + 1,
            bg: source.dataset.bg || 'transparent',
            color: source.dataset.color || '#111827',
            text: (source.querySelector('[data-pts-object-text]') || source).innerHTML.trim()
        });
    }

    function arrangeTemperatureStandardObject(direction) {
        const target = document.querySelector('[data-pts-object].pts-selected');
        if (!target) return;
        const current = Number(target.dataset.z || target.style.zIndex || 4);
        const next = direction === 'back' ? Math.max(1, current - 1) : current + 1;
        target.dataset.z = String(next);
        target.style.zIndex = String(next);
        _commitTemperatureStandardHistory();
    }

    function deleteSelectedTemperatureStandardObject() {
        const objectKey = window._paintTempStandardSelectedObject;
        if (objectKey) {
            const doc = document.getElementById('paintTempStandardDoc');
            if (doc) {
                const deleted = new Set((doc.dataset.deletedObjects || '').split(',').filter(Boolean));
                deleted.add(objectKey);
                doc.dataset.deletedObjects = Array.from(deleted).join(',');
            }
            document.querySelector(`[data-pts-object="${objectKey}"]`)?.remove();
            window._paintTempStandardSelectedObject = '';
            _commitTemperatureStandardHistory();
            return;
        }
        const imageKey = window._paintTempStandardSelectedImage;
        if (!imageKey) return;
        if (Object.prototype.hasOwnProperty.call(TEMP_STANDARD_BOX_DEFAULTS, imageKey)) {
            const doc = document.getElementById('paintTempStandardDoc');
            if (doc) {
                const deleted = new Set((doc.dataset.deletedBoxes || '').split(',').filter(Boolean));
                deleted.add(imageKey);
                doc.dataset.deletedBoxes = Array.from(deleted).join(',');
            }
            document.querySelector(`[data-pts-image="${imageKey}"]`)?.remove();
            window._paintTempStandardSelectedImage = '';
            _commitTemperatureStandardHistory();
            return;
        }
        adjustTemperatureStandardImage(imageKey, 'delete');
        _commitTemperatureStandardHistory();
    }

    function _renderTemperatureImage(target, src, meta = {}) {
        const x = Number(meta.x ?? target.dataset.x ?? 50);
        const y = Number(meta.y ?? target.dataset.y ?? 50);
        const scale = Number(meta.scale ?? target.dataset.scale ?? 100);
        target.dataset.x = String(x);
        target.dataset.y = String(y);
        target.dataset.scale = String(scale);
        const handles = Array.from(target.querySelectorAll('.pts-resize-handle')).map(el => el.outerHTML).join('');
        const objects = Array.from(target.querySelectorAll('.pts-object')).map(el => el.outerHTML).join('');
        target.innerHTML = _photoImgHtml({ src, x, y, scale }) + objects + handles;
    }

    function adjustTemperatureStandardImage(slotKey, action) {
        const target = document.querySelector(`[data-pts-image="${slotKey}"]`);
        if (!target) return;
        selectTemperatureStandardImage(slotKey);
        const img = target.querySelector('img');
        if (action === 'delete') {
            img?.remove();
            target.dataset.x = '50';
            target.dataset.y = '50';
            target.dataset.scale = '100';
            const handles = Array.from(target.querySelectorAll('.pts-resize-handle')).map(el => el.outerHTML).join('');
            const objects = Array.from(target.querySelectorAll('.pts-object')).map(el => el.outerHTML).join('');
            target.innerHTML = `<div class="pts-photo-fallback" style="width:100%;height:100%;">${TEMP_STANDARD_IMAGE_FALLBACKS[slotKey] || ''}</div>${objects}${handles}`;
            target.classList.add('pts-selected');
            _commitTemperatureStandardHistory();
            return;
        }
        if (!img) return;
        let x = Number(target.dataset.x || 50);
        let y = Number(target.dataset.y || 50);
        let scale = Number(target.dataset.scale || 100);
        if (action === 'left') x -= 3;
        if (action === 'right') x += 3;
        if (action === 'up') y -= 3;
        if (action === 'down') y += 3;
        if (action === 'smaller') scale = Math.max(20, scale - 10);
        if (action === 'larger') scale = Math.min(260, scale + 10);
        if (action === 'fit') { x = 50; y = 50; scale = 100; }
        target.dataset.x = String(x);
        target.dataset.y = String(y);
        target.dataset.scale = String(scale);
        img.style.left = `${x}%`;
        img.style.top = `${y}%`;
        img.style.width = `${scale}%`;
        _commitTemperatureStandardHistory();
    }

    function startTemperatureStandardImageDrag(event, slotKey) {
        const target = document.querySelector(`[data-pts-image="${slotKey}"]`);
        if (!target || !target.classList.contains('pts-editing')) return;
        if (event.target.closest('.pts-object')) return;
        event.preventDefault();
        selectTemperatureStandardImage(slotKey);
        const rect = target.getBoundingClientRect();
        const parentRect = target.parentElement.getBoundingClientRect();
        const startX = event.clientX;
        const startY = event.clientY;
        const originX = Number(target.dataset.x || 50);
        const originY = Number(target.dataset.y || 50);
        const originScale = Number(target.dataset.scale || 100);
        const originBoxX = Number(target.dataset.boxX || 0);
        const originBoxY = Number(target.dataset.boxY || 0);
        const originBoxW = Number(target.dataset.boxW || 0) || Math.round((target.offsetWidth / Math.max(1, parentRect.width)) * 100);
        const originBoxH = Number(target.dataset.boxH || 0) || target.offsetHeight;
        const resizeHandle = event.target.closest('[data-pts-resize]');
        const isBoxSlot = target.dataset.boxKey === 'true';
        const onMove = (moveEvent) => {
            const img = target.querySelector('img');
            if (resizeHandle) {
                const dx = moveEvent.clientX - startX;
                const dy = moveEvent.clientY - startY;
                if (img && !isBoxSlot) {
                    const dir = resizeHandle.dataset.ptsResize || 'se';
                    const horizontal = (dir.includes('e') ? dx : -dx) / rect.width * 100;
                    const vertical = (dir.includes('s') ? dy : -dy) / rect.height * 100;
                    const scale = Math.max(20, Math.min(260, originScale + horizontal + vertical));
                    target.dataset.scale = String(scale);
                    img.style.width = `${scale}%`;
                } else if (isBoxSlot) {
                    const w = Math.max(8, originBoxW + (dx / Math.max(1, parentRect.width)) * 100);
                    const h = Math.max(24, originBoxH + dy);
                    _setBoxGeometry(target, originBoxX, originBoxY, w, h);
                }
                return;
            }
            if (!img || isBoxSlot) {
                if (!isBoxSlot) return;
                const x = originBoxX + ((moveEvent.clientX - startX) / Math.max(1, parentRect.width)) * 100;
                const y = originBoxY + ((moveEvent.clientY - startY) / Math.max(1, parentRect.height)) * 100;
                _setBoxGeometry(target, x, y, originBoxW, originBoxH);
                return;
            }
            const x = originX + ((moveEvent.clientX - startX) / rect.width) * 100;
            const y = originY + ((moveEvent.clientY - startY) / rect.height) * 100;
            target.dataset.x = String(x);
            target.dataset.y = String(y);
            img.style.left = `${x}%`;
            img.style.top = `${y}%`;
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            _commitTemperatureStandardHistory();
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }

    function _temperaturePasteTarget(slotKey = '') {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc || doc.dataset.editing !== 'true') return null;
        const selectedKey = slotKey
            || window._paintTempStandardSelectedImage
            || doc.querySelector('[data-pts-image].pts-selected')?.dataset.ptsImage
            || doc.querySelector('[data-pts-object].pts-selected')?.closest('[data-pts-image]')?.dataset.ptsImage
            || 'controller';
        const target = selectedKey ? doc.querySelector(`[data-pts-image="${selectedKey}"]`) : null;
        if (target && target.classList.contains('pts-editing')) return target;
        return doc.querySelector('[data-pts-image].pts-editing');
    }

    function _fileFromTemperaturePasteEvent(event) {
        const data = event?.clipboardData;
        if (!data) return null;
        const item = Array.from(data.items || []).find(entry => entry.type && entry.type.startsWith('image/'));
        if (item) return item.getAsFile();
        return Array.from(data.files || []).find(file => file.type && file.type.startsWith('image/')) || null;
    }

    function _readTemperatureImageFile(target, file) {
        if (!target || !file) return false;
        const reader = new FileReader();
        reader.onload = () => {
            selectTemperatureStandardImage(target.dataset.ptsImage);
            _renderTemperatureImage(target, reader.result, { x: 50, y: 50, scale: 100 });
            _commitTemperatureStandardHistory();
            UIUtils.toast('스크린샷을 붙여넣었습니다. 저장을 눌러 반영하세요.', 'success');
        };
        reader.readAsDataURL(file);
        return true;
    }

    async function _pasteTemperatureImageFromClipboard(target) {
        if (!target || !navigator.clipboard || !navigator.clipboard.read) return false;
        try {
            const items = await navigator.clipboard.read();
            for (const item of items) {
                const type = item.types.find(t => t.startsWith('image/'));
                if (!type) continue;
                const blob = await item.getType(type);
                return _readTemperatureImageFile(target, blob);
            }
        } catch (err) {
            console.warn('[PaintInventory] clipboard image read failed', err);
        }
        return false;
    }

    function pasteTemperatureStandardImage(event, slotKey) {
        if (event?._paintTempStandardHandled) return;
        const target = _temperaturePasteTarget(slotKey);
        if (!target) return;
        const file = _fileFromTemperaturePasteEvent(event);
        if (!file) {
            _pasteTemperatureImageFromClipboard(target).then(ok => {
                if (!ok && event?.type === 'keydown') {
                    UIUtils.toast('클립보드에서 이미지 파일을 찾지 못했습니다. 캡처 후 Ctrl+V를 다시 눌러주세요.', 'warning');
                }
            });
            return;
        }
        event._paintTempStandardHandled = true;
        event?.preventDefault?.();
        _readTemperatureImageFile(target, file);
        return;
        event.preventDefault();
        const reader = new FileReader();
        reader.onload = () => {
            selectTemperatureStandardImage(target.dataset.ptsImage);
            _renderTemperatureImage(target, reader.result, { x: 50, y: 50, scale: 100 });
            _commitTemperatureStandardHistory();
            UIUtils.toast('스크린샷이 붙여넣기 되었습니다. 저장을 눌러 반영하세요.', 'success');
        };
        reader.readAsDataURL(file);
    }

    function printTemperatureStandard() {
        const doc = document.getElementById('paintTempStandardDoc');
        if (!doc) return;
        const win = window.open('', '_blank');
        if (!win) {
            UIUtils.toast('인쇄 창을 열 수 없습니다. 팝업 차단 설정을 확인하세요.', 'warning');
            return;
        }
        win.document.write(`
            <!doctype html>
            <html><head><meta charset="utf-8"><title>도료 보관창고 온도관리 기준서</title>
            <style>
                @page { size: A4 landscape; margin: 8mm; }
                body { margin:0; font-family: Inter, 'Malgun Gothic', sans-serif; }
                [contenteditable] { outline: none !important; background: transparent !important; }
                .pts-revision-select { appearance:none !important; -webkit-appearance:none !important; border:0 !important; background:transparent !important; color:#111 !important; opacity:1 !important; pointer-events:none !important; }
                .pts-revision-select::-ms-expand { display:none; }
                .pts-photo-slot::after { display:none !important; }
                .pts-selected { box-shadow:none !important; }
            </style></head><body>${doc.outerHTML}</body></html>
        `);
        win.document.close();
        win.focus();
        setTimeout(() => win.print(), 250);
    }

    // 콘솔 진단: 수입검사 대비 입고 대기에서 빠진 항목과 그 사유를 표로 출력
    function diagnosePaintStandby() {
        try { renderPaintInspStandby(); } catch (e) { /* body 없어도 계산은 됨 */ }
        const d = _lastPaintStandbyDiag;
        if (!d) { console.log('진단 데이터 없음 — 도료 창고 화면을 한 번 연 뒤 다시 실행하세요.'); return null; }
        console.log(`전체 검사 ${d.전체검사} · 합격/특채 ${d.합격특채} · 입고대기 ${d.대기} · 정상제외(입고완료·취소) ${d.정상제외} · 의심제외 ${d.의심제외.length} · (금일)합격특채아님 ${d.합격특채아님_금일.length}`);
        if (d.의심제외.length) { console.log('── 합격/특채인데 대기에서 빠진 의심 항목 ──'); console.table(d.의심제외); }
        if (d.합격특채아님_금일.length) { console.log('── 금일 검사 중 합격/특채·수량 조건 미충족 ──'); console.table(d.합격특채아님_금일); }
        return d;
    }

    return {
        render,
        _switchTab,
        applyHistoryFilter,
        syncHistoryMaterialFilter,
        resetHistoryFilter,
        loadData,
        diagnosePaintStandby,
        renderAuthorBar,
        openAuthorModal,
        saveAuthors,
        renderPaintInspStandby,
        confirmProdSchedule,
        _saveProdConfirm,
        cancelPaintInspectionStandby,
        cancelAllPaintInspectionStandby,
        renderPaintOutgoingListup,
        confirmPaintOutgoingListup,
        onOutgoingListupDateChange,
        toggleOutgoingListupAll,
        updateOutgoingListupLot,
        addOutgoingListupManualRow,
        removeOutgoingListupManualRow,
        onOutgoingListupAddMatChange,
        renderPaintOutgoingStandby,
        confirmPaintOutgoingStandby,
        cancelPaintOutgoingStandby,
        cancelAllPaintOutgoingStandby,
        renderSupplierTiles,
        toggleAsPaintVisibility,
        showPaintDetail,
        openLinkedPaintInspection,
        _openDetailOutgoing,
        _openDetailDispose,
        _saveDetailDispose,
        _openExpiryConcession,
        _saveExpiryConcession,
        _openConcessionNotify,
        _openConcessionEntry,
        _openConcessionRequest,
        _saveConcessionRequest,
        _saveDetailOutgoing,
        _onDetailOutDestChange,
        _openDetailAdjust,
        _saveDetailAdjust,
        openIncomingModal,
        openBulkModal,
        _bulkParse,
        _bulkRenderPreview,
        _bulkLoadMasterTemplate,
        _bulkClearPaste,
        _bulkRemoveRow,
        _bulkSave,
        openIncomingFromInspection,
        autoFillProdLot,
        _onMfgDateInput,
        _onDateInput,
        openWorkerOrderEditor,
        moveWorkerOrder,
        saveWorkerOrder,
        validateProdLot,
        openOutgoingModal,
        onLotInput,
        onSupplierChange,
        onMaterialChange,
        onLotSelectChange,
        edit,
        onSupplierChange_Edit,
        onMaterialChange_Edit,
        onLotSelectChange_Edit,
        saveEdit,
        saveNew,
        checkStockLive,
        showStockModal,
        filterStock,
        remove,
        deleteInventoryRecord,
        clearAllInventory,
        exportData,
        openTemperatureStandard,
        signTemperatureStandardApproval,
        clearTemperatureStandardApproval,
        setTemperatureStandardEdit,
        onRevisionUserChange,
        saveTemperatureStandard,
        resetTemperatureStandard,
        pasteTemperatureStandardImage,
        printTemperatureStandard,
        selectTemperatureStandardImage,
        selectTemperatureStandardObject,
        editTemperatureStandardObjectText,
        adjustTemperatureStandardImage,
        startTemperatureStandardImageDrag,
        startTemperatureStandardObjectDrag,
        startTemperatureStandardObjectResize,
        deleteSelectedTemperatureStandardObject,
        nudgeSelectedTemperatureStandardObject,
        addTemperatureStandardObject,
        startTemperatureStandardLineTool,
        rotateTemperatureStandardObject,
        duplicateTemperatureStandardObject,
        arrangeTemperatureStandardObject,
        undoTemperatureStandardEdit,
        redoTemperatureStandardEdit
    };
})();
