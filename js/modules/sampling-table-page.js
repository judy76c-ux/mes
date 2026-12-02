/**
 * 샘플링 테이블 (SamplingTablePageModule)
 * 수입검사 검사수량 기준표 — KS Q ISO 2859-1 · 보통검사 · G-II · AQL 0.65
 * 표 값은 sampling-table.js(SamplingTable)의 것을 그대로 쓴다. 이 파일에 값을 복사해 두지 않는다.
 */
var SamplingTablePageModule = (function () {

    function _fmt(n) { return Number(n).toLocaleString('ko-KR'); }

    function _range(row) {
        return row.max === Infinity ? `${_fmt(row.min)} 이상` : `${_fmt(row.min)} ~ ${_fmt(row.max)}`;
    }

    const CELL = 'padding:8px 14px;text-align:center;white-space:nowrap;';

    function _tableHtml(rows, activeCode) {
        return `
            <table class="data-table" style="table-layout:auto;width:auto;min-width:560px;">
                <thead><tr>
                    <th style="${CELL}">입고(LOT) 수량</th>
                    <th style="${CELL}">시료코드</th>
                    <th style="${CELL}">검사수량(n)</th>
                    <th style="${CELL}">합격판정수(Ac)</th>
                    <th style="${CELL}">불합격판정수(Re)</th>
                </tr></thead>
                <tbody>
                    ${rows.map(r => {
                        const on = r.code === activeCode;
                        return `<tr data-code="${r.code}" style="${on ? 'background:rgba(37,99,235,0.1);font-weight:800;' : ''}">
                            <td style="${CELL}">${_range(r)}</td>
                            <td style="${CELL}color:var(--accent-blue);font-weight:700;">${r.code}</td>
                            <td style="${CELL}">${_fmt(r.sampleSize)}</td>
                            <td style="${CELL}color:var(--accent-green);font-weight:700;">${r.ac}</td>
                            <td style="${CELL}color:var(--accent-red);font-weight:700;">${r.re}</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>`;
    }

    function _resultBox(label, value, color) {
        return `<div style="background:var(--bg-secondary);border-radius:8px;padding:12px 8px;text-align:center;min-width:110px;">
            <div style="font-size:0.74rem;color:var(--text-muted);margin-bottom:4px;white-space:nowrap;">${label}</div>
            <div style="font-size:1.4rem;font-weight:800;color:${color};">${value}</div>
        </div>`;
    }

    // 입고수량으로 검사수량을 계산해 결과 칸과 표의 강조 행을 갱신한다.
    function onQtyInput() {
        const input = document.getElementById('smpQty');
        const box = document.getElementById('smpResult');
        const tableHost = document.getElementById('smpTable');
        if (!input || !box || !tableHost) return;
        const qty = Number(String(input.value).replace(/,/g, ''));
        const info = qty > 0 ? SamplingTable.getSamplingInfo(qty) : null;
        if (!info) {
            box.innerHTML = '<div style="color:var(--text-muted);font-size:0.86rem;padding:10px 0;">입고수량을 입력하면 검사수량이 계산됩니다.</div>';
        } else {
            const inspect = Math.min(info.sampleSize, qty);
            box.innerHTML = `
                <div style="display:flex;gap:10px;flex-wrap:wrap;">
                    ${_resultBox('시료코드', info.sampleCode, 'var(--accent-blue)')}
                    ${_resultBox('검사수량', _fmt(inspect), 'var(--text-primary)')}
                    ${_resultBox('합격판정수(Ac)', info.ac, 'var(--accent-green)')}
                    ${_resultBox('불합격판정수(Re)', info.re, 'var(--accent-red)')}
                </div>
                <div style="font-size:0.78rem;color:var(--text-muted);margin-top:8px;">
                    ${inspect < info.sampleSize ? `입고수량이 시료수(${_fmt(info.sampleSize)})보다 적어 전수(${_fmt(inspect)}개)를 검사합니다.` : (info.ac === 0 ? '불량이 1개라도 나오면 불합격입니다.' : `불량 ${info.ac}개 이하면 합격, ${info.re}개 이상이면 불합격입니다.`)}
                </div>`;
        }
        tableHost.innerHTML = _tableHtml(SamplingTable.getTables(), info ? info.sampleCode : '');
    }

    function render(container) {
        container.innerHTML = `
        <div class="fade-in-up">
            ${IncomingUI.renderSection('sampling-table')}
            <div class="card" style="margin-top:8px;">
                <div class="card-header">
                    <h4>샘플링 테이블</h4>
                    <span style="font-size:0.8rem;color:var(--text-muted);">KS Q ISO 2859-1 · 보통검사 · 검사수준 G-II · AQL 0.65</span>
                </div>
                <div class="card-body">
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
                        <label for="smpQty" style="font-weight:700;white-space:nowrap;">입고수량</label>
                        <input type="number" id="smpQty" class="form-input" min="1" placeholder="예: 3168"
                               style="width:160px;" oninput="SamplingTablePageModule.onQtyInput()">
                        <span style="font-size:0.78rem;color:var(--text-muted);">사출 수입검사 등록 화면과 같은 기준으로 계산합니다.</span>
                    </div>
                    <div id="smpResult" style="margin-bottom:18px;"></div>
                    <div id="smpTable" style="overflow-x:auto;"></div>
                    <div style="font-size:0.76rem;color:var(--text-muted);margin-top:10px;line-height:1.6;">
                        · 입고(LOT) 수량이 속한 구간에서 시료코드가 정해지고, 코드로 검사수량과 합격·불합격 판정수가 정해집니다.<br>
                        · 등록 시점의 값이 검사 기록에 저장되므로 기준표를 고쳐도 이미 저장된 기록은 바뀌지 않습니다.
                    </div>
                </div>
            </div>
        </div>`;
        onQtyInput();
    }

    return { render, onQtyInput };
})();
