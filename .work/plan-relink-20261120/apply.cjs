const fs = require('fs');
const path = require('path');
const root = String.raw`F:\AI\생산일보`;
const dir = path.join(root, '.work', 'plan-relink-20261120');
const target = path.join(root, 'js', 'modules', 'painting.js');
let source = fs.readFileSync(target, 'utf8');
const before = source;
const newline = source.includes('\r\n') ? '\r\n' : '\n';
const normalize = s => s.replace(/\r?\n/g, '\n');
source = normalize(source);
function replaceOne(old, next) {
  if (source.split(old).length !== 2) throw new Error('앵커가 없거나 여러 개입니다: ' + old.slice(0, 130));
  source = source.replace(old, next);
}
if (source.includes('function _saveWorkEditWithPlan(')) throw new Error('재연결 패치가 이미 적용되었습니다.');
const helpers = normalize(fs.readFileSync(path.join(dir, 'helpers.js'), 'utf8'));
replaceOne('    /** 수정 화면에서도 신규 등록과 같은 hidden을 둬 FIFO·LOT 필터가 작업일을 알게 한다. */', helpers + '\n    /** 수정 화면에서도 신규 등록과 같은 hidden을 둬 FIFO·LOT 필터가 작업일을 알게 한다. */');
// 기존 페이지형 수정 화면과 모달형 수정 화면 양쪽에 동일 선택 UI 삽입.
replaceOne("            '<span class=\"material-symbols-outlined\" style=\"font-size:1rem;vertical-align:middle;margin-right:4px;\">edit</span>수정</h4></div>' +\n            '<div class=\"card-body\">' +", "            '<span class=\"material-symbols-outlined\" style=\"font-size:1rem;vertical-align:middle;margin-right:4px;\">edit</span>수정</h4></div>' +\n            '<div class=\"card-body\">' +\n            _workEditPlanSectionHtml(d) +");
replaceOne("        UIUtils.showModal('도장 작업 수정',\n            '<div style=", "        UIUtils.showModal('도장 작업 수정',\n            _workEditPlanSectionHtml(d) +\n            '<div style=");
// 저장 중복 방지. 일반 실적 편집 권한은 기존 검사 그대로, 계획 복구는 관리자만.
replaceOne('    async function saveEdit(id) {\n        const lots = _collectLots();', `    var _workEditSaveInFlight = false;
    async function saveEdit(id) {
        if (_workEditSaveInFlight || !_checkWorkAuth()) return;
        _workEditSaveInFlight = true;
        const buttons = Array.from(document.querySelectorAll('button')).filter(function (button) {
            return String(button.getAttribute('onclick') || '').indexOf('PaintingWorkModule.saveEdit(') === 0;
        });
        buttons.forEach(function (button) { button.disabled = true; });
        try {
            return await _saveEditImpl(id);
        } catch (error) {
            console.error('[PaintingWorkModule] 실적 수정/계획 재연결 실패:', error);
            UIUtils.toast('저장 처리 오류: ' + (error && error.message || error) + ' · 실적과 계획을 다시 조회해 상태를 확인해 주세요.', 'error');
        } finally {
            _workEditSaveInFlight = false;
            buttons.forEach(function (button) { button.disabled = false; });
        }
    }
    async function _saveEditImpl(id) {
        const lots = _collectLots();`);
const start = source.indexOf('        // 수정 실적에 planId가 없더라도 작업 정보와 정확히 일치하는 취소 계획이 하나뿐이면 연결해 복구한다.');
const end = source.indexOf('        // 동일 라인·동일 작업일에 시간이 겹치는 다른 실적이 있으면 저장 차단', start);
if (start < 0 || end < 0) throw new Error('이전 자동 복구 블록을 찾지 못했습니다.');
const planValidation = `        // 현재 정상인 수정 계획도 연결 가능. 계획 취소와 실적 취소를 독립적으로 처리한다.
        const _isAdminForPlanRestore = _isPaintAdmin();
        const _planSelect = document.getElementById('editPwLinkedPlanId');
        const _selectedPlanId = _isAdminForPlanRestore && _planSelect ? String(_planSelect.value || '').trim() : '';
        const _editPlanContext = Object.assign({}, originalWork, { carModel: editCarModel, partName: editPartName, color: editColor });
        const _selectedEditPlan = _selectedPlanId ? _workPlanCandidates(_editPlanContext).find(function (p) { return String(p.id) === _selectedPlanId; }) : null;
        if (_selectedPlanId && !_selectedEditPlan) {
            UIUtils.toast('선택한 계획이 변경되었거나 작업일·라인·차종이 다릅니다. 계획 후보를 새로고침해 주세요.', 'warning');
            return;
        }
        if (_workPlanCancelled(originalWork) && !_selectedEditPlan) {
            UIUtils.toast(_isAdminForPlanRestore ? '취소 실적을 복구하려면 수정된 생산계획을 확인·선택한 뒤 저장해 주세요.' : '관리자가 수정된 생산계획을 연결해야 취소 실적을 복구할 수 있습니다.', 'warning');
            if (_planSelect) _planSelect.focus();
            return;
        }
        if (_selectedEditPlan && (!_workPlanSameProduct(_selectedEditPlan, _editPlanContext) || _workPlanCancelled(_selectedEditPlan))) {
            const message = '선택한 생산계획을 확인해 주세요.\\n\\n' +
                (_selectedEditPlan.date || '') + ' · ' + (_selectedEditPlan.line || '') + '\\n' +
                (_selectedEditPlan.carModel || '') + ' / ' + (_selectedEditPlan.partName || '') + ' / ' + (_selectedEditPlan.color || '') + '\\n' +
                '계획 수량: ' + UIUtils.formatNumber(Number(_selectedEditPlan.planQty) || 0) + ' EA\\n\\n' +
                (_workPlanCancelled(_selectedEditPlan) ? '선택한 계획은 취소 상태이며, 저장하면 계획 자체의 취소도 해제합니다.\\n' : '') +
                (!_workPlanSameProduct(_selectedEditPlan, _editPlanContext) ? '실적과 계획의 품명/색상이 다릅니다. 올바른 수정 계획인지 확인해 주세요.\\n' : '') +
                '이 계획으로 연결하고 실적 취소를 해제할까요? (외관검사·LOT·재고 기록 유지)';
            if (!window.confirm(message)) return;
        }

`;
source = source.slice(0, start) + planValidation + source.slice(end);
replaceOne("        const lotsToSave = lots;\n\n        await Storage.update(STORE, id, {\n            ...(_planForEditRestore ? { planId: _planForEditRestore.id } : {}),", "        const lotsToSave = lots;\n\n        const editWorkPatch = {");
const postStart = source.indexOf("            note: ((document.getElementById('editPwNote') || {}).value || '').trim()", source.indexOf('    async function _saveEditImpl('));
const postEnd = source.indexOf('        var rememberIds = []', postStart);
if (postStart < 0 || postEnd < 0) throw new Error('저장 후처리 경계를 찾지 못했습니다.');
source = source.slice(0, postStart) + `            note: ((document.getElementById('editPwNote') || {}).value || '').trim()
        };
        const _restoreAt = UIUtils.now ? UIUtils.now() : new Date().toISOString();
        const _restoreUser = typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser ? AuthModule.getCurrentUser() : null;
        const _restoreActor = _restoreUser ? (_restoreUser.displayName || _restoreUser.username || '') : '';
        await _saveWorkEditWithPlan(originalWork, editWorkPatch, _selectedEditPlan ? _selectedEditPlan.id : null, _restoreActor, _restoreAt);
` + source.slice(postEnd);
replaceOne(`        if (_planForEditRestore) UIUtils.toast('연결된 생산계획의 취소가 해제되었습니다.', 'success');
        else if (_ambiguousCancelledPlan) UIUtils.toast('같은 조건의 취소 계획이 여러 건이라 자동 해제하지 않았습니다. 생산계획을 확인해 주세요.', 'warning');
        else if (_isAdminForPlanRestore && !originalWork.planId) UIUtils.toast('실적은 수정됐지만 일치하는 취소 생산계획을 찾지 못해 계획 취소는 유지됩니다. 계획일·라인·차종·품명·색상·시간을 확인해 주세요.', 'warning');`, `        if (_selectedEditPlan) UIUtils.toast(_workPlanCancelled(originalWork) ? '수정된 생산계획으로 연결하고 실적의 계획 취소를 해제했습니다.' : '확인한 생산계획으로 연결했습니다.', 'success');`);
replaceOne("                '연동된 생산 계획 지시서가 없습니다. (수기 등록 실적)' +", "                (d.planId || _workPlanCancelled(d)\n                    ? '생산계획 연결이 끊겼거나 저장되지 않았습니다. [수정]에서 현재 생산계획을 확인·연결해 주세요.'\n                    : '연동된 생산 계획 지시서가 없습니다. (수기 등록 실적)') +");
replaceOne('        saveEdit,\n        removeWork,', '        saveEdit,\n        onEditPlanSelectionChange,\n        refreshEditPlanCandidates,\n        removeWork,');
fs.writeFileSync(path.join(dir, 'painting.before.js'), before, 'utf8');
fs.writeFileSync(target, source.replace(/\n/g, newline), 'utf8');
const html = path.join(root, 'index.html');
const originalHtml = fs.readFileSync(html, 'utf8');
const updatedHtml = originalHtml.replace('js/modules/painting.js?v=266', 'js/modules/painting.js?v=267');
if (updatedHtml === originalHtml) throw new Error('index 캐시 버전이 예상과 다릅니다.');
fs.writeFileSync(path.join(dir, 'index.before.html'), originalHtml, 'utf8');
fs.writeFileSync(html, updatedHtml, 'utf8');
console.log('수정된 계획 선택 UI와 저장·취소 해제 흐름 적용 완료');
