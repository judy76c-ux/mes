/**
 * 사출 공정 모듈
 * - 사출 입고 (수입검사일지)
 * - 사출 창고 (자재 재고관리)
 */

// ===================================================================
// 사출 입고 (수입검사일지)
// ===================================================================
var InjectionIncomingModule = (function() {
            const STORE = DB.STORES.INJECTION_INSPECTIONS;
            const INV_STORE = DB.STORES.INJECTION_INVENTORY;
            let _pendingInjDateChangeSave = null;

            function render(container) {
                container.innerHTML = `
            <div class="fade-in-up">
                <div class="page-header">
                    <div class="page-actions">
                        <button class="btn btn-outline" onclick="InjectionIncomingModule.openStdModal()"
                            style="gap:6px;">
                            <span class="material-symbols-outlined">photo_library</span> 수입검사 표준
                        </button>
                        <button class="btn btn-primary" onclick="InjectionIncomingModule.openAddModal()">
                            <span class="material-symbols-outlined">add</span> 검사 등록
                        </button>
                    </div>
                </div>

                <div class="filter-bar" style="flex-wrap:wrap; gap:10px;">
                    <div class="form-group">
                        <label class="form-label">시작일</label>
                        <input type="date" class="form-input" id="injInspStart" value="${UIUtils.monthAgo()}">
                    </div>
                    <div class="form-group">
                        <label class="form-label">종료일</label>
                        <input type="date" class="form-input" id="injInspEnd" value="${UIUtils.today()}">
                    </div>
                    <div class="form-group">
                        <label class="form-label">차종</label>
                        <select class="form-select" id="injInspCarModel" onchange="InjectionIncomingModule.onFilterCarModelChange()" style="min-width:130px;">
                            <option value="">전체</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">품목</label>
                        <select class="form-select" id="injInspPartName" style="min-width:150px;">
                            <option value="">전체</option>
                        </select>
                    </div>
                    <div class="form-group" style="align-self:flex-end;">
                        <button class="btn btn-outline" onclick="InjectionIncomingModule.search()">
                            <span class="material-symbols-outlined">search</span> 조회
                        </button>
                        <button class="btn btn-secondary" onclick="InjectionIncomingModule.resetFilter()" style="margin-left:6px;">
                            <span class="material-symbols-outlined">refresh</span> 초기화
                        </button>
                    </div>
                </div>

                <div class="stat-cards" id="injInspStats"></div>

                <div class="card">
                    <div class="card-body" style="padding:0;">
                        <div class="data-table-wrapper">
                            <table class="data-table">
                                <thead>
                                    <tr>
                                        <th>검사일자</th>
                                        <th>사출 LOT</th>
                                        <th>성적서 접수</th>
                                        <th>품명</th>
                                        <th>입고수량</th>
                                        <th>시료코드</th>
                                        <th>검사수량</th>
                                        <th>Ac/Re</th>
                                        <th>합격</th>
                                        <th>불합격</th>
                                        <th>사출처</th>
                                        <th>판정</th>
                                        <th>비고</th>
                                        <th>작업</th>
                                    </tr>
                                </thead>
                                <tbody id="injInspTableBody"></tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        `;
                search();
            }

            function _populateFilterDropdowns(allData) {
                // 차종 드롭다운
                const carModelEl = document.getElementById('injInspCarModel');
                if (carModelEl) {
                    const prevCar = carModelEl.value;
                    const carModels = UIUtils.sortCarModels(allData.map(d => d.carModel));
                    carModelEl.innerHTML = '<option value="">전체</option>' +
                        carModels.map(m => `<option value="${m}" ${m === prevCar ? 'selected' : ''}>${m}</option>`).join('');
                }
            }

            function onFilterCarModelChange() {
                const carModel = (document.getElementById('injInspCarModel') || {}).value || '';
                const allData = Storage.getAll(STORE);
                const partNameEl = document.getElementById('injInspPartName');
                if (!partNameEl) return;
                const prevPart = partNameEl.value;
                const parts = [...new Set(
                    allData.filter(d => !carModel || d.carModel === carModel)
                    .map(d => d.partName).filter(Boolean)
                )].sort();
                partNameEl.innerHTML = '<option value="">전체</option>' +
                    parts.map(p => `<option value="${p}" ${p === prevPart ? 'selected' : ''}>${p}</option>`).join('');
            }

            function resetFilter() {
                const startEl = document.getElementById('injInspStart');
                const endEl = document.getElementById('injInspEnd');
                const carEl = document.getElementById('injInspCarModel');
                const partEl = document.getElementById('injInspPartName');
                if (startEl) startEl.value = UIUtils.monthAgo();
                if (endEl) endEl.value = UIUtils.today();
                if (carEl) carEl.value = '';
                if (partEl) {
                    partEl.innerHTML = '<option value="">전체</option>';
                }
                search();
            }

            function search() {
                const start = document.getElementById('injInspStart').value;
                const end = document.getElementById('injInspEnd').value;
                const carModel = (document.getElementById('injInspCarModel') || {}).value || '';
                const partName = (document.getElementById('injInspPartName') || {}).value || '';

                let data = Storage.getByDateRange(STORE, start, end);

                // 차종 필터
                if (carModel) data = data.filter(d => d.carModel === carModel);
                // 품목 필터
                if (partName) data = data.filter(d => d.partName === partName);

                data.sort((a, b) => (b.date || '').localeCompare(a.date || ''));

                // 전체 데이터로 드롭다운 갱신 (날짜 범위 기준)
                const allInRange = Storage.getByDateRange(STORE, start, end);
                _populateFilterDropdowns(allInRange);
                // 차종 선택된 경우 품목 드롭다운도 갱신
                onFilterCarModelChange();
                // 선택값 복원
                if (carModel) {
                    const carEl = document.getElementById('injInspCarModel');
                    if (carEl) carEl.value = carModel;
                }
                if (partName) {
                    const partEl = document.getElementById('injInspPartName');
                    if (partEl) partEl.value = partName;
                }

                renderStats(data);
                renderTable(data);
            }

            function renderStats(data) {
                const totalQty = data.reduce((s, d) => s + (Number(d.incomingQty) || 0), 0);
                const passQty = data.reduce((s, d) => s + (Number(d.passQty) || 0), 0);
                const failQty = data.reduce((s, d) => s + (Number(d.failQty) || 0), 0);

                document.getElementById('injInspStats').innerHTML = `
            <div class="stat-card blue">
                <div class="stat-card-value">${data.length}</div>
                <div class="stat-card-label">검사 건수</div>
            </div>
            <div class="stat-card purple">
                <div class="stat-card-value">${UIUtils.formatNumber(totalQty)}</div>
                <div class="stat-card-label">입고 수량</div>
            </div>
            <div class="stat-card green">
                <div class="stat-card-value">${UIUtils.formatNumber(passQty)}</div>
                <div class="stat-card-label">합격 수량</div>
            </div>
            <div class="stat-card red">
                <div class="stat-card-value">${UIUtils.formatNumber(failQty)}</div>
                <div class="stat-card-label">불합격 수량</div>
            </div>
        `;
            }

            function renderTable(data) {
                const tbody = document.getElementById('injInspTableBody');

                if (data.length === 0) {
                    tbody.innerHTML = `<tr><td colspan="13" style="text-align:center;padding:40px;color:var(--text-muted);">데이터가 없습니다.</td></tr>`;
                    return;
                }

                tbody.innerHTML = data.map(d => {
                    const verdict = (Number(d.failQty) || 0) === 0 ? 'success' : 'danger';
                    const verdictText = (Number(d.failQty) || 0) === 0 ? '합격' : '불합격';
                    // 사출 LOT 목록 (전체)
                    const lotList = (d.lots && d.lots.length > 0) ? d.lots : (d.lotNo ? [{ lotNo: d.lotNo, certReceived: d.certReceived || false }] : []);
                    // 성적서 미접수 여부
                    const certMissing = lotList.some(l => !l.certReceived);
                    // 사출 LOT 컬럼: 전체 LOT 번호 나열
                    const injLotDisplay = lotList.map(l =>
                        `<span style="display:inline-block;background:var(--bg-secondary);border:1px solid var(--border);border-radius:4px;padding:1px 6px;font-size:0.8rem;margin:1px;font-family:monospace;font-weight:600;">${l.lotNo || '-'}</span>`
                    ).join('');
                    // 성적서 접수 컬럼: 접수된 LOT ✓, 미접수 아이콘
                    const certDisplay = lotList.map(l => l.certReceived
                        ? `<span style="display:inline-flex;align-items:center;gap:2px;background:#dcfce7;border:1px solid #86efac;border-radius:4px;padding:1px 6px;font-size:0.78rem;margin:1px;font-family:monospace;color:#16a34a;font-weight:600;">
                             <span class="material-symbols-outlined" style="font-size:0.9rem;">check_circle</span>${l.lotNo || '-'}
                           </span>`
                        : `<span style="display:inline-flex;align-items:center;gap:2px;background:#fee2e2;border:1px solid #fca5a5;border-radius:4px;padding:1px 6px;font-size:0.78rem;margin:1px;font-family:monospace;color:#dc2626;font-weight:600;" title="성적서 미접수">
                             <span class="material-symbols-outlined" style="font-size:0.9rem;">cancel</span>${l.lotNo || '-'}
                           </span>`
                    ).join('');
                    const rowStyle = certMissing ? ' style="background:rgba(220,38,38,0.05);"' : '';
                    return `
                <tr${rowStyle}>
                    <td>${d.date}</td>
                    <td>${injLotDisplay}</td>
                    <td>${certDisplay}</td>
                    <td>${d.partName || '-'}</td>
                    <td style="text-align:right">${UIUtils.formatNumber(d.incomingQty)}</td>
                    <td style="text-align:center;font-weight:600;color:var(--accent-blue)">${d.sampleCode || '-'}</td>
                    <td style="text-align:right">${UIUtils.formatNumber(d.inspectionQty)}</td>
                    <td style="text-align:center;font-size:0.82rem;color:var(--text-secondary)">${d.acCriteria != null ? d.acCriteria + '/' + d.reCriteria : '-'}</td>
                    <td style="text-align:right;color:var(--accent-green)">${UIUtils.formatNumber(d.passQty)}</td>
                    <td style="text-align:right;color:var(--accent-red)">${UIUtils.formatNumber(d.failQty)}</td>
                    <td>${d.supplierName || '-'}</td>
                    <td>${UIUtils.badge(verdictText, verdict)}</td>
                    <td>
                        <div style="font-size:0.8rem;color:var(--accent-red);margin-bottom:2px;">
                            ${Object.entries(d.defectDetails || {}).map(([k, v]) => `${k}(${v})`).join(', ')}
                        </div>
                        ${d.note || '-'}
                    </td>
                    <td>
                        <button class="btn btn-sm btn-outline" onclick="InjectionIncomingModule.edit('${d.id}')">수정</button>
                    </td>
                </tr>
            `;
                }).join('');
            }

            function openAddModal() {
                const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);
                const carModels = UIUtils.sortCarModels(materials.map(m => m.carModel), materials);
                const carModelOptions = carModels.map(c => `<option value="${c}">${c}</option>`).join('');

                const inspectors = Storage.getAll(DB.STORES.INSPECTORS);
                const inspectorOptions = inspectors.map(i => `<option value="${i.name}">${i.name}</option>`).join('');

                UIUtils.showModal('수입검사 등록', `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">검사일자</label>
                    <div style="display:flex; gap:8px;">
                        <input type="date" class="form-input" id="addInjDate" value="${UIUtils.today()}">
                        <input type="time" class="form-input" id="addInjTime" value="${new Date().toTimeString().slice(0, 5)}">
                    </div>
                </div>
                <div class="form-group">
                    <label class="form-label">검사자</label>
                    <select class="form-input" id="addInjInspector">
                        <option value="">-- 검사자 선택 --</option>
                        ${inspectorOptions}
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">차종 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-input" id="addInjCarModel" onchange="InjectionIncomingModule.onCarModelSelect()">
                        <option value="">-- 차종 선택 --</option>
                        ${carModelOptions}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">품명 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-input" id="addInjPart" onchange="InjectionIncomingModule.onPartNameSelect()">
                        <option value="">-- 차종 먼저 선택 --</option>
                    </select>
                </div>
            </div>
            <!-- 수입검사 기준 사진 미리보기 -->
            <div id="injStdPhotoPreview" style="display:none;margin:-8px 0 14px;
                background:var(--bg-secondary);border:1px solid var(--border-color);
                border-radius:8px;padding:10px 12px;">
                <div style="font-size:0.78rem;font-weight:600;color:var(--accent-blue);
                            margin-bottom:8px;display:flex;align-items:center;gap:4px;">
                    <span class="material-symbols-outlined" style="font-size:15px;">photo_library</span>
                    수입검사 기준 사진
                </div>
                <div id="injStdPhotoGrid"
                     style="display:flex;flex-wrap:wrap;gap:8px;"></div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">컬러 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-input" id="addInjColor" onchange="InjectionIncomingModule.onColorSelect()">
                        <option value="">-- 품명 먼저 선택 --</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">사출처</label>
                    <input type="text" class="form-input" id="addInjSupplier" placeholder="자동 입력" readonly style="background:var(--bg-secondary);">
                </div>
            </div>
            <div style="margin-bottom:16px;">
                <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px;">
                    <label class="form-label" style="margin:0; font-weight:600;">
                        LOT 목록 <span style="color:var(--accent-red)">*</span>
                        <span style="font-size:0.75rem; color:var(--text-muted); font-weight:400; margin-left:6px;">☑ 성적서 접수된 LOT 체크</span>
                    </label>
                    <button type="button" class="btn btn-sm btn-outline" onclick="InjectionIncomingModule.addInjLotRow()" style="display:flex; align-items:center; gap:4px;">
                        <span class="material-symbols-outlined" style="font-size:1rem;">add</span> LOT 추가
                    </button>
                </div>
                <div style="background:var(--bg-secondary); border:1px solid var(--border); border-radius:8px; padding:10px 12px; margin-bottom:8px;">
                    <div style="display:grid; grid-template-columns:36px 1fr 90px 34px; gap:8px; align-items:center; font-size:0.78rem; color:var(--text-muted); padding-bottom:6px; border-bottom:1px solid var(--border); margin-bottom:6px;">
                        <span style="text-align:center; font-size:1rem;">✓</span>
                        <span>LOT번호 (YYMMDD)</span>
                        <span style="text-align:right;">수량 (EA)</span>
                        <span></span>
                    </div>
                    <div id="injLotRows"></div>
                </div>
                <div style="display:flex; align-items:center; gap:10px; background:rgba(59,130,246,0.06); border:1px solid var(--accent-blue); border-radius:6px; padding:8px 14px;">
                    <span style="font-size:0.85rem; color:var(--text-secondary); font-weight:600;">총 입고수량</span>
                    <span id="injLotTotalQty" style="font-size:1.15rem; font-weight:700; color:var(--accent-blue);">0</span>
                    <span style="font-size:0.85rem; color:var(--text-muted);">EA</span>
                </div>
                <input type="hidden" id="addInjInQty" value="0">
            </div>
            <div id="injSamplingInfo" style="display:none;margin-bottom:16px;background:var(--bg-primary);border:1.5px solid var(--accent-blue);border-radius:var(--border-radius);padding:12px 16px;">
                <div style="font-size:0.78rem;font-weight:700;color:var(--accent-blue);margin-bottom:10px;">
                    <span class="material-symbols-outlined" style="font-size:15px;vertical-align:middle;margin-right:4px;">science</span>
                    샘플링 검사 기준 (KS Q ISO 2859-1 · 보통검사 · G-II · AQL 0.65)
                </div>
                <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;text-align:center;">
                    <div style="background:var(--bg-secondary);border-radius:6px;padding:8px 4px;">
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:4px;">시료코드</div>
                        <div id="injSampleCode" style="font-size:1.2rem;font-weight:700;color:var(--accent-blue);"></div>
                    </div>
                    <div style="background:var(--bg-secondary);border-radius:6px;padding:8px 4px;">
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:4px;">검사수량(n)</div>
                        <div id="injSampleSize" style="font-size:1.2rem;font-weight:700;color:var(--text-primary);"></div>
                    </div>
                    <div style="background:var(--bg-secondary);border-radius:6px;padding:8px 4px;">
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:4px;">합격판정수(Ac)</div>
                        <div id="injSampleAc" style="font-size:1.2rem;font-weight:700;color:var(--accent-green);"></div>
                    </div>
                    <div style="background:var(--bg-secondary);border-radius:6px;padding:8px 4px;">
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:4px;">불합격판정수(Re)</div>
                        <div id="injSampleRe" style="font-size:1.2rem;font-weight:700;color:var(--accent-red);"></div>
                    </div>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">검사수량 <span style="font-size:0.75rem;color:var(--accent-blue);font-weight:400;">(샘플링 자동)</span></label>
                    <input type="number" class="form-input" id="addInjInspQty" min="0" placeholder="자동입력"
                           readonly style="background:var(--bg-secondary);border-color:var(--accent-blue);color:var(--accent-blue);font-weight:600;">
                </div>
                <div class="form-group">
                    <label class="form-label">합격수량 <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="addInjPassQty" min="0" placeholder="0">
                </div>
            </div>

            <!-- 불량 상세 입력 별도 (사출 불량 목록 호출) -->
            <div style="font-weight:600;color:var(--text-primary);margin:16px 0 12px;padding-bottom:8px;border-bottom:2px solid var(--accent-red);">
                <span class="material-symbols-outlined" style="vertical-align:middle;font-size:18px;">warning</span>
                불량 상세 (사출 불량)
            </div>
            <div id="addInjDefectBreakdown" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:12px;">
                <!-- JavaScript 통해서 동적 렌더링됨 -->
            </div>

            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">총 불합격수량 <span style="font-size:0.75rem;color:var(--text-muted);font-weight:400;">(자동합산)</span></label>
                    <input type="number" class="form-input" id="addInjFailQty" min="0" placeholder="0">
                </div>
                <div class="form-group">
                    <label class="form-label">비고</label>
                    <textarea class="form-textarea" id="addInjNote" placeholder="검사 상세 내용" style="height:38px;resize:none;"></textarea>
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="InjectionIncomingModule.saveNew()">등록</button>
        `, '1050px');

                setTimeout(() => {
                    addInjLotRow(); // 첫 LOT 행 초기화
                    const defects = Storage.getAll(DB.STORES.DEFECT_TYPES).filter(d => d.type === 'injection' || !d.type);
                    const container = document.getElementById('addInjDefectBreakdown');
                    if (defects.length === 0) {
                        container.innerHTML = '<div style="grid-column:1/-1;color:var(--text-muted);font-size:0.85rem;">등록된 사출 불량 유형이 없습니다. (관리/설정에서 등록 요망)</div>';
                    } else {
                        container.innerHTML = defects.map(d => `
                    <div style="background:var(--bg-secondary);padding:8px;border-radius:6px;border:1px solid var(--border);">
                        <label style="font-size:0.8rem;color:var(--text-secondary);display:block;margin-bottom:4px;white-space:normal;overflow-wrap:anywhere;word-break:break-word;line-height:1.25;" title="${d.name}">${d.name}</label>
                        <input type="number" class="form-input defect-input-new" data-defect-id="${d.id}" data-defect-name="${d.name}" min="0" placeholder="0" style="padding:4px 8px;font-size:0.85rem;" oninput="InjectionIncomingModule.calcTotalAddFailQty()">
                    </div>
                `).join('');
                    }
                }, 100);
            }

            function calcTotalAddFailQty() {
                const inputs = document.querySelectorAll('.defect-input-new');
                let total = 0;
                inputs.forEach(input => {
                    total += (Number(input.value) || 0);
                });
                document.getElementById('addInjFailQty').value = total || '';
            }

            function addInjLotRow() {
                const container = document.getElementById('injLotRows');
                if (!container) return;
                const div = document.createElement('div');
                div.className = 'inj-lot-row';
                div.style.cssText = 'display:grid; grid-template-columns:36px 1fr 90px 34px; gap:8px; align-items:center; margin-bottom:6px;';
                div.innerHTML = `
                    <label style="display:flex; align-items:center; justify-content:center; cursor:pointer; padding:4px;" title="성적서 접수 여부">
                        <input type="checkbox" class="inj-lot-cert" style="width:16px;height:16px;cursor:pointer;">
                    </label>
                    <input type="text" class="form-input inj-lot-no" placeholder="YYMMDD" maxlength="6"
                           style="font-family:monospace; letter-spacing:1px;"
                           oninput="this.value=this.value.replace(/[^0-9]/g,'');"
                           onblur="InjectionIncomingModule._validateInjLotFormat(this)">
                    <input type="number" class="form-input inj-lot-qty" min="0" placeholder="0"
                           style="text-align:right;"
                           oninput="InjectionIncomingModule.calcInjLotTotal()">
                    <button type="button" onclick="InjectionIncomingModule.removeInjLotRow(this)"
                            style="background:none;border:none;cursor:pointer;color:var(--accent-red);padding:4px;display:flex;align-items:center;justify-content:center;" title="행 삭제">
                        <span class="material-symbols-outlined" style="font-size:1.2rem;">remove_circle</span>
                    </button>`;
                container.appendChild(div);
            }

            function removeInjLotRow(btn) {
                const row = btn.closest('.inj-lot-row');
                if (!row) return;
                const container = document.getElementById('injLotRows');
                if (container && container.querySelectorAll('.inj-lot-row').length <= 1) {
                    UIUtils.toast('최소 1개의 LOT 행이 필요합니다.', 'warning');
                    return;
                }
                row.remove();
                calcInjLotTotal();
            }

            function calcInjLotTotal() {
                const qtyInputs = document.querySelectorAll('#injLotRows .inj-lot-qty');
                let total = 0;
                qtyInputs.forEach(inp => { total += (Number(inp.value) || 0); });
                const totalEl = document.getElementById('injLotTotalQty');
                if (totalEl) totalEl.textContent = UIUtils.formatNumber(total);
                const hiddenEl = document.getElementById('addInjInQty');
                if (hiddenEl) hiddenEl.value = total;
                // 합격수량이 비어있으면 LOT 합계로 자동 동기화
                const passEl = document.getElementById('addInjPassQty');
                if (passEl && (passEl.value === '' || passEl.value === '0' || Number(passEl.value) === 0)) {
                    passEl.value = total;
                }
                onIncomingQtyInput();
            }

            function onCarModelSelect() {
                const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);
                const carModel = document.getElementById('addInjCarModel').value;
                const partSelect = document.getElementById('addInjPart');
                const colorSelect = document.getElementById('addInjColor');

                partSelect.innerHTML = '<option value="">-- 품명 선택 --</option>';
                colorSelect.innerHTML = '<option value="">-- 컬러 선택 --</option>';
                document.getElementById('addInjSupplier').value = '';

                if (!carModel) return;

                const filtered = materials.filter(m => m.carModel === carModel);
                const partNames = [...new Set(filtered.map(m => m.injPartName).filter(Boolean))].sort();
                partSelect.innerHTML = '<option value="">-- 품명 선택 --</option>' +
                    partNames.map(p => `<option value="${p}">${p}</option>`).join('');

                if (partNames.length === 1) {
                    partSelect.value = partNames[0];
                    onPartNameSelect();
                }
            }

            function onPartNameSelect() {
                const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);
                const carModel = document.getElementById('addInjCarModel').value;
                const partName = document.getElementById('addInjPart').value;
                const colorSelect = document.getElementById('addInjColor');

                colorSelect.innerHTML = '<option value="">-- 컬러 선택 --</option>';
                document.getElementById('addInjSupplier').value = '';

                _refreshStdPreview(carModel, partName);

                if (!partName) return;

                const filtered = materials.filter(m => m.carModel === carModel && m.injPartName === partName);
                const colors = [...new Set(filtered.map(m => m.injColor).filter(Boolean))].sort();
                colorSelect.innerHTML = '<option value="">-- 컬러 선택 --</option>' +
                    colors.map(c => `<option value="${c}">${c}</option>`).join('');

                if (colors.length === 1) {
                    colorSelect.value = colors[0];
                    onColorSelect();
                }
            }

            /* 검사기준 사진 미리보기 갱신 */
            function _refreshStdPreview(carModel, partName) {
                const wrap = document.getElementById('injStdPhotoPreview');
                const grid = document.getElementById('injStdPhotoGrid');
                if (!wrap || !grid) return;

                if (!carModel || !partName) { wrap.style.display = 'none'; return; }

                const stds = (Storage.getAll(DB.STORES.INJ_INSP_STANDARDS) || [])
                    .filter(s => s.carModel === carModel && s.partName === partName);

                if (!stds.length) { wrap.style.display = 'none'; return; }

                const TYPE_LABEL = { product:'제품', box:'박스/용기', other:'기타' };
                grid.innerHTML = stds.map(s => `
                    <div style="text-align:center;">
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:3px;font-weight:600;">
                            ${TYPE_LABEL[s.photoType] || s.photoType}</div>
                        <img src="${s.imageData}" alt="${s.photoType}"
                             style="width:120px;height:90px;object-fit:cover;border-radius:6px;
                                    border:2px solid var(--border-color);cursor:pointer;"
                             onclick="InjectionIncomingModule._enlargePhoto(this.src, '${s.photoType}')">
                        ${s.note ? `<div style="font-size:0.7rem;color:var(--text-muted);margin-top:2px;
                                               max-width:120px;overflow:hidden;text-overflow:ellipsis;
                                               white-space:nowrap;" title="${s.note}">${s.note}</div>` : ''}
                    </div>`).join('');
                wrap.style.display = 'block';
            }

            /* 사진 확대 보기 */
            function _enlargePhoto(src, label) {
                const TYPE_LABEL = { product:'제품', box:'박스/용기', other:'기타' };
                const old = document.getElementById('injPhotoEnlarge');
                if (old) old.remove();
                const div = document.createElement('div');
                div.id = 'injPhotoEnlarge';
                div.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:99999;' +
                    'display:flex;flex-direction:column;align-items:center;justify-content:center;cursor:pointer;';
                div.innerHTML = `
                    <div style="color:#fff;font-size:0.85rem;margin-bottom:10px;">
                        ${TYPE_LABEL[label]||label} — 클릭하면 닫힙니다</div>
                    <img src="${src}" style="max-width:90vw;max-height:80vh;border-radius:8px;
                                           box-shadow:0 8px 32px rgba(0,0,0,.6);">`;
                div.onclick = () => div.remove();
                document.body.appendChild(div);
            }

            function onColorSelect() {
                const materials = Storage.getAll(DB.STORES.INJECTION_MATERIALS);
                const carModel = document.getElementById('addInjCarModel').value;
                const partName = document.getElementById('addInjPart').value;
                const color = document.getElementById('addInjColor').value;

                if (!color) {
                    document.getElementById('addInjSupplier').value = '';
                    return;
                }
                const material = materials.find(m =>
                    m.carModel === carModel && m.injPartName === partName && m.injColor === color
                );
                document.getElementById('addInjSupplier').value = material ? (material.supplier || '') : '';
            }

            function onIncomingQtyInput() {
                const qty = Number(document.getElementById('addInjInQty').value);
                const infoBox = document.getElementById('injSamplingInfo');
                const inspEl = document.getElementById('addInjInspQty');

                if (!qty || qty <= 0) {
                    infoBox.style.display = 'none';
                    inspEl.value = '';
                    return;
                }

                const info = SamplingTable.getSamplingInfo(qty);
                if (!info) {
                    infoBox.style.display = 'none';
                    inspEl.value = '';
                    return;
                }

                document.getElementById('injSampleCode').textContent = info.sampleCode;
                document.getElementById('injSampleSize').textContent = info.sampleSize;
                document.getElementById('injSampleAc').textContent = info.ac;
                document.getElementById('injSampleRe').textContent = info.re;
                infoBox.style.display = 'block';

                inspEl.value = Math.min(info.sampleSize, qty);
            }

            async function saveNew() {
                const dateVal = document.getElementById('addInjDate').value;
                const timeVal = document.getElementById('addInjTime').value;

                // LOT 목록 수집
                const lotRows = document.querySelectorAll('#injLotRows .inj-lot-row');
                const lots = [];
                lotRows.forEach(row => {
                    const lotNo = ((row.querySelector('.inj-lot-no') || {}).value || '').trim();
                    const qty = Number((row.querySelector('.inj-lot-qty') || {}).value) || 0;
                    const certReceived = ((row.querySelector('.inj-lot-cert') || {}).checked) || false;
                    if (lotNo || qty > 0) {
                        lots.push({ lotNo, qty, certReceived });
                    }
                });

                if (lots.length === 0) {
                    UIUtils.toast('LOT 정보를 입력하세요.', 'warning');
                    return;
                }

                const incomingQty = lots.reduce((s, l) => s + l.qty, 0);

                const data = {
                    date: `${dateVal} ${timeVal}`,
                    inspector: document.getElementById('addInjInspector') ? document.getElementById('addInjInspector').value.trim() : '',
                    carModel: document.getElementById('addInjCarModel').value.trim(),
                    partName: document.getElementById('addInjPart').value.trim(),
                    color: document.getElementById('addInjColor').value.trim(),
                    incomingQty,
                    lots,
                    lotNo: lots.length > 0 ? lots[0].lotNo : '',
                    sampleCode: document.getElementById('injSampleCode')?.textContent.trim() || '',
                    acCriteria: document.getElementById('injSampleAc')?.textContent.trim() !== '' ?
                        Number(document.getElementById('injSampleAc').textContent.trim()) : null,
                    reCriteria: document.getElementById('injSampleRe')?.textContent.trim() !== '' ?
                        Number(document.getElementById('injSampleRe').textContent.trim()) : null,
                    inspectionQty: Number(document.getElementById('addInjInspQty').value) || 0,
                    passQty: Number(document.getElementById('addInjPassQty').value) || 0,
                    failQty: Number(document.getElementById('addInjFailQty').value) || 0,
                    defectDetails: {},
                    supplierName: document.getElementById('addInjSupplier').value.trim(),
                    note: document.getElementById('addInjNote').value.trim()
                };

                const defectInputs = document.querySelectorAll('.defect-input-new');
                defectInputs.forEach(input => {
                    const qty = Number(input.value) || 0;
                    if (qty > 0) {
                        const name = input.getAttribute('data-defect-name');
                        data.defectDetails[name] = qty;
                    }
                });

                if (!data.date || !data.partName) {
                    UIUtils.toast('날짜와 품명은 필수입니다.', 'warning');
                    return;
                }

                await Storage.add(STORE, data);
                // 자동 창고 입고 처리 없음 → 사출 창고 "입고 대기품" 섹션에서 LOT별 수동 처리

                UIUtils.closeModal();
                UIUtils.toast('수입검사가 등록되었습니다.', 'success');
                search();
            }

            function edit(id) {
                const d = Storage.getById(STORE, id);
                if (!d) return;

                const fullDate = d.date || '';
                const [datePart, timePart] = fullDate.split(' ');

                UIUtils.showModal('수입검사 수정', `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">검사일자</label>
                    <div style="display:flex; gap:8px;">
                        <input type="date" class="form-input" id="editInjDate" value="${datePart || UIUtils.today()}">
                        <input type="time" class="form-input" id="editInjTime" value="${timePart || '00:00'}">
                    </div>
                </div>
                <div class="form-group">
                    <label class="form-label">성적서 접수 LOT번호</label>
                    <input type="text" class="form-input" id="editInjLot" value="${d.lotNo || ''}" maxlength="6"
                           oninput="this.value = this.value.replace(/[^0-9]/g, '');"
                           onblur="InjectionIncomingModule._validateInjLotFormat(this)">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">품명</label>
                    <input type="text" class="form-input" id="editInjPart" value="${d.partName || ''}">
                </div>
                <div class="form-group">
                    <label class="form-label">업체명</label>
                    <input type="text" class="form-input" id="editInjSupplier" value="${d.supplierName || ''}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">입고수량</label>
                    <input type="number" class="form-input" id="editInjInQty" value="${d.incomingQty || 0}">
                </div>
                <div class="form-group">
                    <label class="form-label">검사수량</label>
                    <input type="number" class="form-input" id="editInjInspQty" value="${d.inspectionQty || 0}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">합격수량</label>
                    <input type="number" class="form-input" id="editInjPassQty" value="${d.passQty || 0}">
                </div>
            </div>

            <!-- 불량 상세 입력 별도 (사출 불량 목록 호출) -->
            <div style="font-weight:600;color:var(--text-primary);margin:16px 0 12px;padding-bottom:8px;border-bottom:2px solid var(--accent-red);">
                <span class="material-symbols-outlined" style="vertical-align:middle;font-size:18px;">warning</span>
                불량 상세 (사출 불량)
            </div>
            <div id="editInjDefectBreakdown" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:12px;">
                <!-- JavaScript 통해서 동적 렌더링됨 -->
            </div>

            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">총 불합격수량</label>
                    <input type="number" class="form-input" id="editInjFailQty" value="${d.failQty || 0}">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">비고</label>
                <textarea class="form-textarea" id="editInjNote">${d.note || ''}</textarea>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="InjectionIncomingModule.saveEdit('${id}')">저장</button>
        `, '1050px');

                setTimeout(() => {
                    const defects = Storage.getAll(DB.STORES.DEFECT_TYPES).filter(df => df.type === 'injection' || !df.type);
                    const container = document.getElementById('editInjDefectBreakdown');
                    const details = d.defectDetails || {};

                    if (defects.length === 0) {
                        container.innerHTML = '<div style="grid-column:1/-1;color:var(--text-muted);font-size:0.85rem;">등록된 사출 불량 유형이 없습니다.</div>';
                    } else {
                        container.innerHTML = defects.map(function(df) {
                            const val = details[df.name] || '';
                            return '<div style="background:var(--bg-secondary);padding:8px;border-radius:6px;border:1px solid var(--border);">'
                                + '<label style="font-size:0.8rem;color:var(--text-secondary);display:block;margin-bottom:4px;white-space:normal;overflow-wrap:anywhere;word-break:break-word;line-height:1.25;" title="' + df.name + '">' + df.name + '</label>'
                                + '<input type="number" class="form-input defect-input-edit" data-defect-id="' + df.id + '" data-defect-name="' + df.name + '" min="0" placeholder="0" value="' + val + '" style="padding:4px 8px;font-size:0.85rem;" oninput="InjectionIncomingModule.calcTotalEditFailQty()">'
                                + '</div>';
                        }).join('');
                    }
                }, 100);
            }

    function calcTotalEditFailQty() {
        const inputs = document.querySelectorAll('.defect-input-edit');
        let total = 0;
        inputs.forEach(input => {
            total += (Number(input.value) || 0);
        });
        document.getElementById('editInjFailQty').value = total || 0;
    }

    async function saveEdit(id) {
        const original = Storage.getById(STORE, id);
        const dateVal = document.getElementById('editInjDate').value;
        const timeVal = document.getElementById('editInjTime').value;

        const updateData = {
            date: `${dateVal} ${timeVal}`,
            lotNo: document.getElementById('editInjLot').value.trim(),
            partName: document.getElementById('editInjPart').value.trim(),
            supplierName: document.getElementById('editInjSupplier').value.trim(),
            incomingQty: Number(document.getElementById('editInjInQty').value) || 0,
            inspectionQty: Number(document.getElementById('editInjInspQty').value) || 0,
            passQty: Number(document.getElementById('editInjPassQty').value) || 0,
            failQty: Number(document.getElementById('editInjFailQty').value) || 0,
            defectDetails: {},
            note: document.getElementById('editInjNote').value.trim()
        };

        const defectInputs = document.querySelectorAll('.defect-input-edit');
        defectInputs.forEach(input => {
            const qty = Number(input.value) || 0;
            if (qty > 0) {
                const name = input.getAttribute('data-defect-name');
                updateData.defectDetails[name] = qty;
            }
        });

        const dateChanged = !!(original && original.date && original.date !== updateData.date);

        const doSave = async (recipientIds, hasCandidates) => {
            await Storage.update(STORE, id, updateData);
            UIUtils.closeModal();
            UIUtils.toast('수정되었습니다.', 'success');
            search();
            if (dateChanged) _notifyInjDateChange(original, updateData, recipientIds, hasCandidates);
        };

        if (dateChanged) {
            _pendingInjDateChangeSave = doSave;
            UIUtils.showModal(
                '수입검사 일자 수정 확인',
                '<p style="margin:4px 0 0;font-size:0.85rem;color:var(--text-primary);line-height:1.5;">' +
                    '수입검사 일자/시간을 수정하면 생산을 먼저 한 자재에 대한 재고 수량 NG가 발생할 수 있습니다.<br>' +
                    '통보받을 담당자를 선택한 뒤 저장하세요.</p>' +
                    _buildInjDateChangeNotifyHtml(),
                '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>' +
                '<button class="btn btn-primary" onclick="InjectionIncomingModule._confirmInjDateChangeSave()">저장</button>'
            );
        } else {
            await doSave([], false);
        }
    }

    /** 수입검사 일자 수정 통보 대상 후보 — 생산관리자·품질관리자 역할의 활성 사용자 */
    function _getInjDateChangeNotifyUsers() {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.getUsers !== 'function') return [];
        const roleMap = (AuthModule.ROLES || []).reduce(function(map, role) { map[role.key] = role; return map; }, {});
        return (AuthModule.getUsers() || [])
            .filter(function(u) { return u && u.active !== false && (u.role === 'prod_manager' || u.role === 'quality_manager'); })
            .map(function(u) {
                const role = roleMap[u.role] || null;
                return {
                    id: String(u.id || ''),
                    name: String(u.displayName || u.username || u.id || ''),
                    role: String(u.role || ''),
                    roleLabel: role ? role.label : String(u.role || ''),
                    roleColor: role ? role.color : 'var(--text-muted)'
                };
            });
    }

    /** 통보 대상(생산관리자/품질관리자)을 역할별로 묶어 보여주는 체크리스트. 선택은 저장돼 다음에도 미리 선택된다. */
    function _buildInjDateChangeNotifyHtml() {
        const users = _getInjDateChangeNotifyUsers();
        if (!users.length) {
            return '<div style="margin-top:10px;padding:10px 12px;border:1px dashed rgba(239,68,68,0.35);border-radius:6px;font-size:0.8rem;color:var(--text-muted);">선택 가능한 통보 대상(생산관리자·품질관리자)이 없어, 저장 시 해당 역할 전체에게 통보됩니다.</div>';
        }
        const groups = {};
        users.forEach(function(u) {
            const key = u.role || '__none__';
            if (!groups[key]) groups[key] = { label: u.roleLabel, color: u.roleColor, items: [] };
            groups[key].items.push(u);
        });
        const roleBlocks = Object.keys(groups).map(function(key) {
            const group = groups[key];
            return '<div style="display:flex;flex-direction:column;gap:4px;">' +
                '<div style="font-size:0.72rem;font-weight:700;color:' + group.color + ';">' + group.label + '</div>' +
                '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:5px;">' +
                group.items.map(function(u) {
                    const checked = (typeof AuthModule !== 'undefined' && AuthModule.shouldPrecheckProdNotify)
                        ? AuthModule.shouldPrecheckProdNotify(u.id, { defaultChecked: true })
                        : true;
                    return '<label style="display:flex;align-items:center;gap:5px;padding:4px 7px;border:1px solid rgba(220,38,38,0.18);border-radius:6px;background:var(--bg-primary);cursor:pointer;">' +
                        '<input type="checkbox" class="injDateChangeNotifyUser" value="' + u.id + '"' +
                        (checked ? ' checked' : '') +
                        ' style="width:13px;height:13px;accent-color:#dc2626;flex-shrink:0;">' +
                        '<span style="font-size:0.76rem;color:var(--text-primary);font-weight:600;">' + u.name + '</span>' +
                        '</label>';
                }).join('') +
                '</div></div>';
        }).join('');
        return '<div style="margin-top:12px;border:1px solid rgba(220,38,38,0.25);border-radius:8px;background:rgba(220,38,38,0.03);padding:9px 10px;">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">' +
            '<div style="font-size:0.78rem;font-weight:700;color:#dc2626;">통보 대상 선택</div>' +
            '<button type="button" class="btn btn-outline btn-sm" onclick="InjectionIncomingModule._toggleInjDateChangeNotifyUsers()">전체 선택</button>' +
            '</div>' +
            '<div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:6px;">체크한 담당자에게만 쪽지가 발송됩니다. 선택은 저장되어 다음에도 미리 선택됩니다.</div>' +
            '<div style="display:flex;flex-direction:column;gap:6px;max-height:160px;overflow:auto;">' + (typeof AuthModule !== 'undefined' && AuthModule.slackChannelOptionHtml ? AuthModule.slackChannelOptionHtml('injDateChangeNotifyUser') : '') + roleBlocks + '</div>' +
            '</div>';
    }

    function _toggleInjDateChangeNotifyUsers() {
        const checks = Array.from(document.querySelectorAll('.injDateChangeNotifyUser:not([data-slack-channel])'));
        if (!checks.length) return;
        const shouldCheck = checks.some(function(c) { return !c.checked; });
        checks.forEach(function(c) { c.checked = shouldCheck; });
    }

    function _confirmInjDateChangeSave() {
        const allBoxes = Array.from(document.querySelectorAll('.injDateChangeNotifyUser'));
        const recipientIds = allBoxes.filter(function(c) { return c.checked; })
            .map(function(c) { return String(c.value || '').trim(); })
            .filter(Boolean);
        const save = _pendingInjDateChangeSave;
        _pendingInjDateChangeSave = null;
        if (typeof save === 'function') save(recipientIds, allBoxes.length > 0);
    }

    /** 사출 수입검사 일자/시간 수정 시 지정한 담당자에게 통보 — 검사일 변경으로 인한 재고 수량 NG 가능성 안내.
     *  통보 대상을 고를 수 없었던 경우(후보 없음 등)에만 기존처럼 역할 전체 통보로 폴백한다 — 사용자가
     *  체크리스트에서 일부러 전체 해제했다면(hasCandidates=true, recipientIds=[]) 그 선택을 존중해 보내지 않는다. */
    function _notifyInjDateChange(original, updateData, recipientIds, hasCandidates) {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.sendInternalMessage !== 'function') return;
        try {
            const title = '사출 수입검사 일자 수정 — ' + (updateData.partName || original.partName || '');
            const body = [
                '수입검사 일자가 수정되었습니다.',
                '',
                'LOT번호: ' + (updateData.lotNo || original.lotNo || '-'),
                '품명: ' + (updateData.partName || original.partName || '-'),
                '기존 검사일자: ' + (original.date || '-'),
                '변경 검사일자: ' + (updateData.date || '-'),
                '',
                '수입검사 일자 수정시 생산을 먼저 한 자재에 대한 재고 수량 NG가 발생함. 이에 해당 담당자들에게 쪽지를 발송합니다.',
                '재고 및 이력을 확인해 주세요.'
            ].join('\n');
            const ids = Array.isArray(recipientIds) ? recipientIds.filter(Boolean) : [];
            if (hasCandidates) {
                if (!ids.length) return;
                AuthModule.sendInternalMessage({
                    targetType: 'user',
                    targetIds: ids,
                    title: title,
                    body: body,
                    category: 'injection-inspection-date-change',
                    priority: 'high'
                });
                if (typeof AuthModule.saveProdNotifyRecipients === 'function') {
                    AuthModule.saveProdNotifyRecipients(ids);
                }
            } else {
                AuthModule.sendInternalMessage({
                    targetType: 'role',
                    targetIds: ['prod_manager', 'quality_manager'],
                    title: title,
                    body: body,
                    category: 'injection-inspection-date-change',
                    priority: 'high'
                });
            }
        } catch (e) {
            console.warn('[InjectionIncomingModule] 검사일자 수정 통보 실패:', e);
        }
    }

    function remove(id) {
        UIUtils.confirm('삭제하시겠습니까?', async () => {
            await Storage.remove(STORE, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            search();
        });
    }

    function exportData() {
        const data = Storage.getAll(STORE);
        if (!data.length) {
            UIUtils.toast('데이터가 없습니다.', 'warning');
            return;
        }
        const headers = ['검사일자', '성적서 접수 LOT번호', '품명', '업체명', '입고수량', '시료코드', '검사수량', '합격판정수(Ac)', '불합격판정수(Re)', '합격', '불합격', '비고'];
        const rows = data.map(d => [d.date, d.lotNo, d.partName, d.supplierName, d.incomingQty, d.sampleCode || '', d.inspectionQty, d.acCriteria ?? '', d.reCriteria ?? '', d.passQty, d.failQty, d.note || '']);
        Storage.exportToCSV(headers, rows, '수입검사일지');
        UIUtils.toast('내보내기 완료', 'success');
    }

    // LOT 번호 형식 검증 (YYMMDD)
    function _validateInjLotFormat(input) {
        const value = input.value.trim();
        if (!value) return; // 빈 값은 허용

        if (value.length !== 6) {
            UIUtils.toast('LOT번호는 YYMMDD 형식으로 6자리여야 합니다 (예: 250625)', 'warning');
            input.focus();
            input.select();
            return;
        }

        const yy = parseInt(value.substring(0, 2));
        const mm = parseInt(value.substring(2, 4));
        const dd = parseInt(value.substring(4, 6));

        // 월 범위 검증 (01~12)
        if (mm < 1 || mm > 12) {
            UIUtils.toast('월(MM)은 01~12 범위여야 합니다', 'warning');
            input.focus();
            input.select();
            return;
        }

        // 일 범위 검증 (01~31)
        if (dd < 1 || dd > 31) {
            UIUtils.toast('일(DD)은 01~31 범위여야 합니다', 'warning');
            input.focus();
            input.select();
            return;
        }
    }

    /* ══════════════════════════════════════════════════════════
       수입검사 표준 (기준 사진 관리)
    ══════════════════════════════════════════════════════════ */
    const STD_STORE = DB.STORES.INJ_INSP_STANDARDS;
    const PHOTO_TYPE_LABELS = { product:'제품', box:'박스/용기', other:'기타' };

    function openStdModal() {
        /* 기존 오버레이 제거 */
        const old = document.getElementById('injStdOverlay');
        if (old) old.remove();

        const overlay = document.createElement('div');
        overlay.id = 'injStdOverlay';
        overlay.style.cssText =
            'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:9999;' +
            'display:flex;flex-direction:column;overflow:auto;padding:16px;';
        overlay.innerHTML = `
            <div style="max-width:1000px;margin:0 auto;width:100%;background:var(--bg-primary);
                        border-radius:10px;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,.3);">
                <!-- 툴바 -->
                <div style="background:var(--bg-tertiary);padding:12px 16px;
                            display:flex;align-items:center;justify-content:space-between;
                            border-bottom:1px solid var(--border-color);">
                    <span style="font-weight:700;font-size:1rem;">
                        <span class="material-symbols-outlined"
                              style="vertical-align:middle;font-size:18px;margin-right:4px;">photo_library</span>
                        수입검사 기준 사진 관리
                    </span>
                    <button class="btn btn-secondary btn-sm"
                        onclick="document.getElementById('injStdOverlay').remove()">✕ 닫기</button>
                </div>
                <!-- 필터 + 등록 -->
                <div style="padding:12px 16px;background:var(--bg-secondary);
                            display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;
                            border-bottom:1px solid var(--border-color);">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.78rem;">차종</label>
                        <select class="form-select" id="stdFilterCar" style="min-width:110px;"
                            onchange="InjectionIncomingModule._stdFilterPartUpdate()">
                            <option value="">전체</option>
                            ${[...new Set((Storage.getAll(DB.STORES.INJECTION_MATERIALS)||[])
                                .map(m=>m.carModel).filter(Boolean))].sort()
                                .map(c=>`<option value="${c}">${c}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:0.78rem;">품명</label>
                        <select class="form-select" id="stdFilterPart" style="min-width:130px;">
                            <option value="">전체</option>
                        </select>
                    </div>
                    <button class="btn btn-outline btn-sm"
                        onclick="InjectionIncomingModule._renderStdList()">
                        <span class="material-symbols-outlined" style="font-size:14px;">search</span> 조회
                    </button>
                    <button class="btn btn-primary btn-sm" style="margin-left:auto;"
                        onclick="InjectionIncomingModule._openStdAddForm()">
                        <span class="material-symbols-outlined" style="font-size:14px;">add_photo_alternate</span>
                        사진 등록
                    </button>
                </div>
                <!-- 등록 폼 (숨김) -->
                <div id="stdAddFormWrap" style="display:none;padding:14px 16px;
                    background:#f8fafd;border-bottom:2px solid var(--accent-blue);">
                    <div style="font-weight:600;margin-bottom:10px;color:var(--accent-blue);font-size:0.9rem;">
                        새 기준 사진 등록
                    </div>
                    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:10px;">
                        <div class="form-group" style="margin:0;">
                            <label class="form-label" style="font-size:0.78rem;">차종 *</label>
                            <select class="form-select" id="stdNewCar"
                                onchange="InjectionIncomingModule._stdNewCarChange()">
                                <option value="">-- 선택 --</option>
                                ${[...new Set((Storage.getAll(DB.STORES.INJECTION_MATERIALS)||[])
                                    .map(m=>m.carModel).filter(Boolean))].sort()
                                    .map(c=>`<option value="${c}">${c}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group" style="margin:0;">
                            <label class="form-label" style="font-size:0.78rem;">품명 *</label>
                            <select class="form-select" id="stdNewPart">
                                <option value="">-- 차종 먼저 선택 --</option>
                            </select>
                        </div>
                        <div class="form-group" style="margin:0;">
                            <label class="form-label" style="font-size:0.78rem;">사진 유형 *</label>
                            <select class="form-select" id="stdNewType">
                                <option value="product">제품</option>
                                <option value="box">박스/용기</option>
                                <option value="other">기타</option>
                            </select>
                        </div>
                        <div class="form-group" style="margin:0;">
                            <label class="form-label" style="font-size:0.78rem;">메모</label>
                            <input type="text" class="form-input" id="stdNewNote" placeholder="간단 메모">
                        </div>
                    </div>
                    <div style="display:flex;gap:12px;align-items:flex-end;">
                        <div class="form-group" style="margin:0;flex:1;">
                            <label class="form-label" style="font-size:0.78rem;">사진 파일 *</label>
                            <input type="file" class="form-input" id="stdNewFile"
                                accept="image/*" style="padding:4px;"
                                onchange="InjectionIncomingModule._stdPreviewNew(this)">
                        </div>
                        <div id="stdNewThumb" style="width:80px;height:60px;border-radius:6px;
                            border:1px dashed var(--border-color);display:flex;align-items:center;
                            justify-content:center;overflow:hidden;background:var(--bg-secondary);
                            flex-shrink:0;">
                            <span class="material-symbols-outlined" style="color:var(--text-muted);">image</span>
                        </div>
                        <button class="btn btn-primary btn-sm"
                            onclick="InjectionIncomingModule._saveStd()">저장</button>
                        <button class="btn btn-secondary btn-sm"
                            onclick="document.getElementById('stdAddFormWrap').style.display='none'">취소</button>
                    </div>
                </div>
                <!-- 목록 -->
                <div id="stdListWrap" style="padding:14px 16px;min-height:200px;"></div>
            </div>`;
        document.body.appendChild(overlay);
        _renderStdList();
    }

    function _stdFilterPartUpdate() {
        const car  = document.getElementById('stdFilterCar')?.value || '';
        const sel  = document.getElementById('stdFilterPart');
        if (!sel) return;
        const parts = [...new Set(
            (Storage.getAll(DB.STORES.INJECTION_MATERIALS)||[])
            .filter(m => !car || m.carModel === car)
            .map(m => m.injPartName).filter(Boolean)
        )].sort();
        sel.innerHTML = '<option value="">전체</option>' +
            parts.map(p=>`<option value="${p}">${p}</option>`).join('');
    }

    function _stdNewCarChange() {
        const car = document.getElementById('stdNewCar')?.value || '';
        const sel = document.getElementById('stdNewPart');
        if (!sel) return;
        const parts = [...new Set(
            (Storage.getAll(DB.STORES.INJECTION_MATERIALS)||[])
            .filter(m => m.carModel === car)
            .map(m => m.injPartName).filter(Boolean)
        )].sort();
        sel.innerHTML = '<option value="">-- 품명 선택 --</option>' +
            parts.map(p=>`<option value="${p}">${p}</option>`).join('');
    }

    function _stdPreviewNew(input) {
        const thumb = document.getElementById('stdNewThumb');
        if (!thumb || !input.files || !input.files[0]) return;
        const reader = new FileReader();
        reader.onload = e => {
            thumb.innerHTML = `<img src="${e.target.result}"
                style="width:100%;height:100%;object-fit:cover;border-radius:5px;">`;
        };
        reader.readAsDataURL(input.files[0]);
    }

    function _openStdAddForm() {
        const wrap = document.getElementById('stdAddFormWrap');
        if (wrap) wrap.style.display = 'block';
    }

    async function _saveStd() {
        const car   = document.getElementById('stdNewCar')?.value?.trim();
        const part  = document.getElementById('stdNewPart')?.value?.trim();
        const type  = document.getElementById('stdNewType')?.value || 'product';
        const note  = document.getElementById('stdNewNote')?.value?.trim() || '';
        const file  = document.getElementById('stdNewFile')?.files?.[0];

        if (!car)  { UIUtils.toast('차종을 선택하세요', 'warning'); return; }
        if (!part) { UIUtils.toast('품명을 선택하세요', 'warning'); return; }
        if (!file) { UIUtils.toast('사진 파일을 선택하세요', 'warning'); return; }

        /* 이미지 → base64 */
        const imageData = await new Promise((res, rej) => {
            const reader = new FileReader();
            reader.onload  = e => res(e.target.result);
            reader.onerror = rej;
            reader.readAsDataURL(file);
        });

        try {
            await Storage.add(STD_STORE, {
                carModel:  car,
                partName:  part,
                photoType: type,
                imageData,
                note,
                updatedAt: new Date().toISOString()
            });
            UIUtils.toast('기준 사진이 등록되었습니다', 'success');
            /* 폼 초기화 */
            ['stdNewCar','stdNewNote','stdNewFile'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.value = '';
            });
            const partSel = document.getElementById('stdNewPart');
            if (partSel) partSel.innerHTML = '<option value="">-- 차종 먼저 선택 --</option>';
            const thumb = document.getElementById('stdNewThumb');
            if (thumb) thumb.innerHTML =
                '<span class="material-symbols-outlined" style="color:var(--text-muted);">image</span>';
            document.getElementById('stdAddFormWrap').style.display = 'none';
            _renderStdList();
        } catch(e) {
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    function _renderStdList() {
        const wrap = document.getElementById('stdListWrap');
        if (!wrap) return;

        const car  = document.getElementById('stdFilterCar')?.value  || '';
        const part = document.getElementById('stdFilterPart')?.value || '';

        const items = (Storage.getAll(STD_STORE) || [])
            .filter(s => !car  || s.carModel === car)
            .filter(s => !part || s.partName === part)
            .sort((a,b) => (a.carModel+a.partName+a.photoType)
                         .localeCompare(b.carModel+b.partName+b.photoType, 'ko'));

        if (!items.length) {
            wrap.innerHTML = `<div style="text-align:center;padding:40px;color:var(--text-muted);">
                <span class="material-symbols-outlined" style="font-size:40px;display:block;margin-bottom:8px;">
                    photo_library</span>
                등록된 기준 사진이 없습니다.<br>
                <small>상단 "사진 등록" 버튼으로 추가하세요.</small></div>`;
            return;
        }

        /* 차종+품명별 그룹핑 */
        const groups = {};
        items.forEach(s => {
            const key = s.carModel + '||' + s.partName;
            if (!groups[key]) groups[key] = { carModel:s.carModel, partName:s.partName, photos:[] };
            groups[key].photos.push(s);
        });

        wrap.innerHTML = Object.values(groups).map(g => `
            <div style="margin-bottom:20px;border:1px solid var(--border-color);
                        border-radius:8px;overflow:hidden;">
                <div style="background:var(--bg-tertiary);padding:8px 12px;font-weight:600;
                            font-size:0.88rem;border-bottom:1px solid var(--border-color);">
                    <span class="badge badge-blue" style="margin-right:6px;">${g.carModel}</span>
                    ${g.partName}
                    <span style="color:var(--text-muted);font-weight:400;font-size:0.78rem;
                                 margin-left:6px;">(${g.photos.length}장)</span>
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:12px;padding:12px;">
                    ${g.photos.map(s => `
                    <div style="position:relative;text-align:center;">
                        <div style="font-size:0.72rem;font-weight:600;color:var(--text-muted);
                                    margin-bottom:4px;">${PHOTO_TYPE_LABELS[s.photoType]||s.photoType}</div>
                        <img src="${s.imageData}" alt="${s.photoType}"
                             style="width:140px;height:105px;object-fit:cover;border-radius:6px;
                                    border:2px solid var(--border-color);cursor:pointer;"
                             onclick="InjectionIncomingModule._enlargePhoto(this.src,'${s.photoType}')">
                        ${s.note ? `<div style="font-size:0.7rem;color:var(--text-muted);margin-top:3px;
                                               max-width:140px;overflow:hidden;text-overflow:ellipsis;
                                               white-space:nowrap;">${s.note}</div>` : ''}
                        <button class="btn btn-sm btn-danger"
                            style="position:absolute;top:20px;right:2px;padding:1px 5px;font-size:0.7rem;
                                   opacity:.8;"
                            onclick="InjectionIncomingModule._removeStd('${s.id}')">×</button>
                    </div>`).join('')}
                </div>
            </div>`).join('');
    }

    async function _removeStd(id) {
        if (!confirm('이 기준 사진을 삭제하시겠습니까?')) return;
        try {
            await Storage.remove(STD_STORE, id);
            UIUtils.toast('삭제되었습니다', 'success');
            _renderStdList();
        } catch(e) {
            UIUtils.toast('삭제 실패: ' + e.message, 'error');
        }
    }

    return {
        render,
        search,
        resetFilter,
        onFilterCarModelChange,
        openAddModal,
        onCarModelSelect,
        onPartNameSelect,
        onColorSelect,
        onIncomingQtyInput,
        addInjLotRow,
        removeInjLotRow,
        calcInjLotTotal,
        saveNew,
        edit,
        saveEdit,
        _confirmInjDateChangeSave,
        _toggleInjDateChangeNotifyUsers,
        calcTotalAddFailQty,
        calcTotalEditFailQty,
        remove,
        exportData,
        _validateInjLotFormat,
        /* 수입검사 표준 */
        openStdModal,
        _stdFilterPartUpdate,
        _stdNewCarChange,
        _stdPreviewNew,
        _openStdAddForm,
        _saveStd,
        _renderStdList,
        _removeStd,
        _refreshStdPreview,
        _enlargePhoto,
    };
})();

// ===================================================================
// 사출 창고 (자재 재고관리)
// ===================================================================
// InjectionWarehouseModule 관련 코드는 injection_part2.js로 이관되었습니다.
