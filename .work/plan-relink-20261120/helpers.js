    // 계획 변경은 실적을 취소하지만 새 계획은 정상일 수 있다. 계획 상태와 실적 상태를 따로 다룬다.
    function _workPlanCancelled(record) {
        return !!(record && (record.cancelled || record.status === '취소' || record.type === '취소'));
    }
    function _workPlanText(value) {
        return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }
    function _workPlanSameProduct(plan, work) {
        return _workPlanText(plan.partName) === _workPlanText(work.partName) &&
            _workPlanText(plan.color) === _workPlanText(work.color);
    }
    function _workPlanCandidates(work) {
        if (!work || !work.date || !work.line || !work.carModel) return [];
        const day = String(work.date).slice(0, 10);
        const rows = (Storage.getAll(PLAN_STORE) || []).filter(function (plan) {
            if (!plan || !plan.id || String(plan.date || '').slice(0, 10) !== day) return false;
            if (_normalizePaintLine(plan.line) !== _normalizePaintLine(work.line)) return false;
            return typeof UIUtils.sameCarModel === 'function'
                ? UIUtils.sameCarModel(plan.carModel, work.carModel)
                : _workPlanText(plan.carModel) === _workPlanText(work.carModel);
        });
        // 같은 일자·라인·시작 슬롯의 구 문서를 제외한다. 저장 시도 같은 후보로 검증한다.
        return _dedupePlanDocs(rows).sort(function (a, b) {
            const cancelled = Number(_workPlanCancelled(a)) - Number(_workPlanCancelled(b));
            if (cancelled) return cancelled;
            return String(a.startTime || a.slot || '').localeCompare(String(b.startTime || b.slot || ''));
        });
    }
    function _workPlanDefaultId(work, candidates) {
        const active = candidates.filter(function (p) { return !_workPlanCancelled(p) && _workPlanSameProduct(p, work); });
        const linked = active.find(function (p) { return String(p.id) === String(work.planId || ''); });
        if (linked) return String(linked.id);
        // 시각·수량은 계획 변경으로 달라진다. 유효한 동일 품목이 하나면 초기 선택하고 여러 건은 직접 선택한다.
        return active.length === 1 ? String(active[0].id) : '';
    }
    function _workPlanSelectionHtml(work, selectedId) {
        const admin = _isPaintAdmin();
        const candidates = _workPlanCandidates(work);
        if (selectedId === undefined) selectedId = _workPlanDefaultId(work, candidates);
        const linked = work.planId ? Storage.getById(PLAN_STORE, work.planId) : null;
        if (!admin) {
            return '<div style="margin-bottom:14px;color:var(--text-muted);font-size:0.82rem;">생산계획 재연결·취소 해제는 관리자만 할 수 있습니다.</div>';
        }
        const options = candidates.map(function (p) {
            const label = [
                _workPlanCancelled(p) ? '[취소 계획]' : '[현재 계획]',
                p.orderNo || '', p.date || '', p.line || '', p.carModel || '', p.partName || '', p.color || '',
                (p.startTime || p.slot || '-') + '~' + (p.endTime || '-'),
                UIUtils.formatNumber(Number(p.planQty) || 0) + ' EA',
                _workPlanSameProduct(p, work) ? '' : '(품명/색상 변경 확인 필요)'
            ].filter(Boolean).join(' · ');
            return '<option value="' + _pwEsc(p.id) + '"' + (String(p.id) === String(selectedId) ? ' selected' : '') + '>' + _pwEsc(label) + '</option>';
        }).join('');
        let help = '수정된 생산계획을 확인한 뒤 저장하면 해당 계획과 연결하고 이 실적의 계획 취소를 해제합니다. 외관검사·LOT·재고 기록은 그대로 유지합니다.';
        if (!candidates.length) help = '같은 작업일·라인·차종의 계획을 찾지 못했습니다. 생산계획을 등록/조회한 뒤 후보 새로고침을 눌러 주세요. 취소 실적은 계획 없이 복구하지 않습니다.';
        else if (!selectedId) help = '연결할 계획을 직접 선택해 주세요. 여러 계획 또는 품명/색상 변경이 있으면 임의로 연결하지 않습니다. ' + help;
        const previous = linked ? '기존 연결: ' + _pwEsc(linked.partName || '') + ' / ' + _pwEsc(linked.status || '-')
            : (work.planId ? '기존 계획이 삭제되었거나 교체되어 다시 연결해야 합니다.' : '현재 실적에 저장된 생산계획 연결이 없습니다.');
        return '<div class="card" style="margin-bottom:14px;border:1px solid rgba(37,99,235,.25);">' +
            '<div class="card-header" style="padding:10px 14px;font-weight:700;">생산계획 확인 · 재연결</div>' +
            '<div class="card-body" style="padding:12px 14px;">' +
            '<div style="font-size:.78rem;color:var(--text-muted);margin-bottom:8px;">' + previous + '</div>' +
            '<label class="form-label" for="editPwLinkedPlanId">저장할 생산계획</label>' +
            '<select class="form-select" id="editPwLinkedPlanId" style="width:100%;max-width:100%;" onchange="PaintingWorkModule.onEditPlanSelectionChange()">' +
            '<option value=""' + (!selectedId ? ' selected' : '') + '>-- 생산계획 선택 (연결 없음) --</option>' + options + '</select>' +
            '<button type="button" class="btn btn-sm btn-outline" style="margin-top:8px;" onclick="PaintingWorkModule.refreshEditPlanCandidates()">계획 후보 새로고침</button>' +
            '<div id="editPwPlanLinkHelp" style="margin-top:8px;font-size:.8rem;line-height:1.5;color:var(--text-secondary);">' + help + '</div></div></div>';
    }
    function _workEditPlanSectionHtml(work) {
        return '<input type="hidden" id="editPwPlanWorkId" value="' + _pwEsc(work.id) + '">' +
            '<div id="editPwPlanLinkWrap">' + _workPlanSelectionHtml(work) + '</div>';
    }
    function _editPlanWorkContext(originalWork) {
        return Object.assign({}, originalWork, {
            carModel: ((document.getElementById('editPwCarModel') || {}).value || originalWork.carModel || '').trim(),
            partName: ((document.getElementById('editPwPartName') || {}).value || originalWork.partName || '').trim(),
            color: ((document.getElementById('editPwColor') || {}).value || '').trim()
        });
    }
    function onEditPlanSelectionChange() {
        const select = document.getElementById('editPwLinkedPlanId');
        const help = document.getElementById('editPwPlanLinkHelp');
        if (!select || !help) return;
        const plan = select.value ? Storage.getById(PLAN_STORE, select.value) : null;
        help.textContent = plan
            ? '저장 시 선택한 계획과 실적을 연결하고 실적의 취소를 해제합니다. ' + (_workPlanCancelled(plan) ? '선택한 계획 자체의 취소도 해제합니다. ' : '') + '외관검사·LOT·재고 기록은 유지됩니다.'
            : '계획을 선택하지 않으면 취소 실적을 복구할 수 없습니다.';
    }
    async function refreshEditPlanCandidates() {
        const select = document.getElementById('editPwLinkedPlanId');
        if (!select || select.disabled) return;
        const workId = ((document.getElementById('editPwPlanWorkId') || {}).value || '').trim();
        const work = Storage.getById(STORE, workId);
        if (!work) return;
        const selected = select.value;
        select.disabled = true;
        try {
            if (typeof Storage.refresh === 'function') await Storage.refresh(PLAN_STORE);
            const context = _editPlanWorkContext(work);
            const candidates = _workPlanCandidates(context);
            const keep = candidates.some(function (p) { return String(p.id) === selected; }) ? selected : undefined;
            const wrap = document.getElementById('editPwPlanLinkWrap');
            if (wrap) wrap.innerHTML = _workPlanSelectionHtml(context, keep);
        } catch (error) {
            UIUtils.toast('생산계획 조회 실패: ' + (error && error.message || error), 'error');
        } finally {
            select.disabled = false;
        }
    }
    function _workUncancelPatch(work, planId, actor, now) {
        const patch = { planId: planId };
        if (!_workPlanCancelled(work)) return patch;
        const history = Array.isArray(work.cancelRestoreHistory) ? work.cancelRestoreHistory.slice() : [];
        history.push({ cancelledAt: work.cancelledAt || null, cancelledBy: work.cancelledBy || '', cancelReason: work.cancelReason || '', restoredAt: now, restoredBy: actor, previousPlanId: work.planId || null, planId: planId });
        Object.assign(patch, { cancelled: false, cancelledAt: null, cancelledBy: '', cancelReason: '', restoredAt: now, restoredBy: actor, cancelRestoreHistory: history });
        if (work.type === '취소') patch.type = work.originalType && work.originalType !== '취소' ? work.originalType : null;
        if (work.status === '취소') patch.status = work.originalStatus && work.originalStatus !== '취소' ? work.originalStatus : '완료';
        return patch;
    }
    async function _saveWorkEditWithPlan(work, patch, planId, actor, now) {
        const plan = planId ? Storage.getById(PLAN_STORE, planId) : null;
        if (planId && !plan) throw new Error('선택한 생산계획이 없습니다. 후보를 새로고침해 주세요.');
        if (plan && !_isPaintAdmin()) throw new Error('생산계획 재연결·취소 해제는 관리자만 할 수 있습니다.');
        if (_workPlanCancelled(work) && !plan) throw new Error('취소 실적은 수정된 생산계획을 선택한 뒤 저장해 주세요.');
        if (plan && !_workPlanCandidates(Object.assign({}, work, patch)).some(function (p) { return String(p.id) === String(plan.id); })) {
            throw new Error('계획이 변경되었거나 작업일·라인·차종이 다릅니다. 후보를 새로고침해 주세요.');
        }
        // 일반 Storage.update는 API 성공 뒤 캐시를 갱신한다. executeTransaction은 서버 원자성을 보장하지 않는다.
        // 계획 복구가 실패하면 실적의 취소는 해제하지 않는다. 입출고·후공정은 이 경로에서 쓰지 않는다.
        if (_workPlanCancelled(plan)) {
            await Storage.update(PLAN_STORE, plan.id, {
                cancelled: false,
                status: plan.cancelledPreviousStatus && plan.cancelledPreviousStatus !== '취소' ? plan.cancelledPreviousStatus : '완료',
                restoredAt: now, restoredBy: actor
            });
        }
        const linkPatch = plan ? _workUncancelPatch(work, plan.id, actor, now) : {};
        return await Storage.update(STORE, work.id, Object.assign({}, patch, linkPatch));
    }
