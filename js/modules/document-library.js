/**
 * 기준서 외 문서를 보관하는 PDF 자료함.
 * 파일은 MES 업로드 저장소에, 폴더·파일 메타데이터는 MES 설정 문서에 저장한다.
 */
const DocumentLibraryModule = (function() {
    const KEY = 'mes_document_library_v1';
    let _state = { folders: [], files: [] };
    let _folderId = '';
    let _container = null;

    function _esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    }
    function _id(prefix) { return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7); }
    function _folder() { return _state.folders.find(folder => folder.id === _folderId) || _state.folders[0]; }
    function _bytes(size) { const n = Number(size) || 0; return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }

    async function _load() {
        try {
            const saved = await Storage.getConfigValue(KEY);
            if (saved && Array.isArray(saved.folders)) _state = { folders:saved.folders, files:Array.isArray(saved.files) ? saved.files : [] };
        } catch (e) { console.warn('[DocumentLibrary] load failed:', e); }
        _folderId = _folderId || (_state.folders[0] && _state.folders[0].id) || '';
    }
    async function _save() {
        await Storage.setConfigValue(KEY, _state);
    }
    function _renderFolderList() {
        const el = document.getElementById('dlFolders'); if (!el) return;
        el.innerHTML = _state.folders.length ? _state.folders.map(folder => {
            const active = folder.id === _folderId;
            const count = _state.files.filter(file => file.folderId === folder.id).length;
            return `<button type="button" class="dl-folder${active ? ' is-active' : ''}" data-folder-id="${_esc(folder.id)}"><span class="material-symbols-outlined">folder</span><span><strong>${_esc(folder.name)}</strong><small>${count}개 문서</small></span></button>`;
        }).join('') : '<div class="dl-empty">폴더가 없습니다.<br>오른쪽 위의 폴더 추가 버튼으로 만들어 주세요.</div>';
    }
    function _renderFiles() {
        const folder = _folder(); const title = document.getElementById('dlFolderTitle'); const list = document.getElementById('dlFiles'); const upload = document.getElementById('dlUploadBtn');
        if (title) title.textContent = folder ? folder.name : '폴더를 선택하세요';
        if (upload) upload.disabled = !folder;
        if (!list) return;
        const files = folder ? _state.files.filter(file => file.folderId === folder.id) : [];
        list.innerHTML = files.length ? files.map(file => `<div class="dl-file-row"><span class="material-symbols-outlined dl-pdf-icon">picture_as_pdf</span><div class="dl-file-info"><strong>${_esc(file.name)}</strong><small>${_bytes(file.size)} · ${_esc(String(file.uploadedAt || '').slice(0, 16).replace('T',' '))}</small></div><button type="button" class="btn btn-outline btn-sm" data-open-file="${_esc(file.id)}"><span class="material-symbols-outlined">visibility</span> 미리보기</button><button type="button" class="btn btn-outline btn-sm dl-delete" data-delete-file="${_esc(file.id)}"><span class="material-symbols-outlined">delete</span></button></div>`).join('') : '<div class="dl-empty">이 폴더에 등록된 PDF 문서가 없습니다.</div>';
    }
    function _render() { _renderFolderList(); _renderFiles(); }

    async function _addFolder() {
        const name = (window.prompt('추가할 폴더 이름을 입력하세요.') || '').trim();
        if (!name) return;
        if (_state.folders.some(folder => folder.name === name)) { UIUtils.toast('같은 이름의 폴더가 이미 있습니다.', 'warning'); return; }
        const folder = { id:_id('folder'), name, createdAt:new Date().toISOString() };
        _state.folders.push(folder); _folderId = folder.id; await _save(); _render();
    }
    async function _deleteFolder() {
        const folder = _folder(); if (!folder) return;
        const files = _state.files.filter(file => file.folderId === folder.id);
        if (!window.confirm(`'${folder.name}' 폴더와 안의 PDF ${files.length}개를 삭제하시겠습니까?`)) return;
        for (const file of files) { try { await ApiClient.deletePhoto(file.url); } catch (e) {} }
        _state.folders = _state.folders.filter(item => item.id !== folder.id); _state.files = _state.files.filter(file => file.folderId !== folder.id); _folderId = _state.folders[0]?.id || '';
        await _save(); _render(); UIUtils.toast('폴더를 삭제했습니다.', 'success');
    }
    async function _upload(input) {
        const folder = _folder(); const file = input && input.files && input.files[0]; input.value = '';
        if (!folder || !file) return;
        if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) { UIUtils.toast('PDF 파일만 등록할 수 있습니다.', 'warning'); return; }
        try {
            const base = file.name.replace(/[^\w가-힣.-]+/g, '_').replace(/\.pdf$/i, '') || 'document';
            const url = await ApiClient.uploadPhoto(file, 'document-library/' + folder.id, { noAutoYearMonth:true, forceContentType:'application/pdf', filename:Date.now() + '_' + base + '.pdf' });
            _state.files.push({ id:_id('file'), folderId:folder.id, name:file.name, url, size:file.size, uploadedAt:new Date().toISOString() });
            await _save(); _render(); UIUtils.toast('PDF를 자료함에 등록했습니다.', 'success');
        } catch (e) { console.error(e); UIUtils.toast('PDF 업로드에 실패했습니다.', 'error'); }
    }
    async function _deleteFile(id) {
        const file = _state.files.find(item => item.id === id); if (!file) return;
        if (!window.confirm(`'${file.name}' 문서를 삭제하시겠습니까?`)) return;
        try { await ApiClient.deletePhoto(file.url); } catch (e) { UIUtils.toast('서버 파일 삭제에 실패했습니다.', 'error'); return; }
        _state.files = _state.files.filter(item => item.id !== id); await _save(); _render(); UIUtils.toast('문서를 삭제했습니다.', 'success');
    }
    function _openFile(id) {
        const file = _state.files.find(item => item.id === id); if (!file) return;
        const src = ApiClient.photoUrl(file.url);
        UIUtils.showModal(file.name, `<iframe src="${_esc(src)}" title="${_esc(file.name)}" style="width:100%;height:min(75vh,820px);border:0;background:#f8fafc;"></iframe>`, '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>', 'xl');
    }
    async function render(container) {
        _container = container; await _load();
        container.innerHTML = `<div class="dl-page fade-in-up"><div class="page-header"><div><h3 style="margin:0;">문서 자료함</h3><p class="page-description">기준서 외 PDF 문서를 폴더별로 보관하고 현장에서 미리 볼 수 있습니다.</p></div><div class="page-actions"><button class="btn btn-outline" type="button" id="dlAddFolder"><span class="material-symbols-outlined">create_new_folder</span> 폴더 추가</button><button class="btn btn-primary" type="button" id="dlUploadBtn"><span class="material-symbols-outlined">upload_file</span> PDF 추가</button><input type="file" id="dlFileInput" accept="application/pdf,.pdf" style="display:none;"></div></div><div class="dl-layout"><section class="card dl-folder-card"><div class="card-header"><h4>저장 폴더</h4><button class="btn btn-outline btn-sm" type="button" id="dlDeleteFolder" title="선택 폴더 삭제"><span class="material-symbols-outlined">delete</span></button></div><div class="card-body" id="dlFolders"></div></section><section class="card"><div class="card-header"><h4 id="dlFolderTitle">폴더를 선택하세요</h4><span style="font-size:.75rem;color:var(--text-muted);">PDF 문서 목록</span></div><div class="card-body" id="dlFiles"></div></section></div></div>`;
        _render();
        document.getElementById('dlAddFolder').onclick = _addFolder;
        document.getElementById('dlDeleteFolder').onclick = _deleteFolder;
        document.getElementById('dlUploadBtn').onclick = () => document.getElementById('dlFileInput').click();
        document.getElementById('dlFileInput').onchange = event => _upload(event.target);
        document.getElementById('dlFolders').onclick = event => { const button = event.target.closest('[data-folder-id]'); if (button) { _folderId = button.dataset.folderId; _render(); } };
        document.getElementById('dlFiles').onclick = event => { const open = event.target.closest('[data-open-file]'); if (open) _openFile(open.dataset.openFile); const del = event.target.closest('[data-delete-file]'); if (del) _deleteFile(del.dataset.deleteFile); };
    }
    return { render, load: _load, getFiles: async function() { await _load(); return _state.files.map(file => ({ ...file, folderName: _state.folders.find(folder => folder.id === file.folderId)?.name || '자료함' })); } };
})();
