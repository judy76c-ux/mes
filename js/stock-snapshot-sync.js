/**
 * 재고 스냅샷 동기화 — 엑셀(영업계획 재고현황)이 읽어갈 최신 재고를 서버에 1시간마다 올린다.
 *
 * 흐름: MES 화면 계산(SalesDeliveryPlanModule.buildStockSnapshot) → Storage.setConfigValue(KEY)
 *       → 엑셀 Power Query: http://<서버>:3000/api/config/stock_snapshot_v1
 *
 * MES 를 열어 둔 PC 어디서든 동작한다. 여러 PC 가 동시에 올리지 않도록, 서버에 저장된 마지막 갱신이
 * 55분 이내면 건너뛴다.
 */
(function () {
    'use strict';

    const KEY = 'stock_snapshot_v1';
    const INTERVAL_MS = 60 * 60 * 1000;   // 1시간
    const FRESH_MS = 55 * 60 * 1000;      // 이 안에 올라온 스냅샷이 있으면 건너뜀
    let _timer = null;
    let _busy = false;

    async function publish(force) {
        if (_busy) return { skipped: 'busy' };
        _busy = true;
        try {
            if (typeof SalesDeliveryPlanModule === 'undefined' || !SalesDeliveryPlanModule.buildStockSnapshot) {
                return { skipped: 'module' };
            }
            if (!force) {
                const prev = await Storage.getConfigValue(KEY).catch(() => null);
                const prevAt = prev && prev.updatedAt ? Date.parse(prev.updatedAt) : 0;
                if (prevAt && Date.now() - prevAt < FRESH_MS) return { skipped: 'fresh' };
            }
            const rows = SalesDeliveryPlanModule.buildStockSnapshot();
            const now = new Date();
            await Storage.setConfigValue(KEY, {
                updatedAt: now.toISOString(),
                updatedAtKst: now.toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }),
                count: rows.length,
                rows: rows
            });
            console.log(`[StockSnapshot] ${rows.length}건 업로드`);
            return { ok: true, count: rows.length };
        } catch (e) {
            console.warn('[StockSnapshot] 업로드 실패:', e);
            return { error: String(e && e.message || e) };
        } finally {
            _busy = false;
        }
    }

    // 현재 재고를 엑셀 한 파일로 내려받는다 (브라우저 다운로드 폴더에 저장됨).
    const SHEETS = [
        ['사출 자재', 'injectionStock'],
        ['완제품 창고', 'finishedStock'],
        ['레이져 대기', 'laserStandby'],
        ['레이져 후 재공품', 'afterLaserWip'],
        ['레이져 포장 잔량', 'laserResidual']
    ];

    function downloadExcel() {
        if (typeof XLSX === 'undefined') { alert('엑셀 라이브러리가 로드되지 않았습니다.'); return; }
        if (typeof SalesDeliveryPlanModule === 'undefined' || !SalesDeliveryPlanModule.buildStockSnapshot) {
            alert('재고 계산 모듈이 준비되지 않았습니다.'); return;
        }
        const rows = SalesDeliveryPlanModule.buildStockSnapshot();
        const wb = XLSX.utils.book_new();
        SHEETS.forEach(([name, field]) => {
            const data = rows.filter(r => Number(r[field]) !== 0)
                .map(r => ({ '납품처': r.customer, '차종': r.carModel, '품명': r.partName, '컬러': r.color, '수량': Number(r[field]) || 0 }));
            const ws = XLSX.utils.json_to_sheet(data.length ? data : [{ '납품처': '', '차종': '', '품명': '', '컬러': '', '수량': '' }]);
            ws['!cols'] = [{ wch: 14 }, { wch: 14 }, { wch: 32 }, { wch: 16 }, { wch: 10 }];
            XLSX.utils.book_append_sheet(wb, ws, name);
        });
        const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-:]/g, '').replace(' ', '_').slice(0, 13);
        XLSX.writeFile(wb, `MES_재고현황_${stamp}.xlsx`);
    }

    function start() {
        if (_timer) return;
        // 부팅 직후 무거운 계산과 겹치지 않게 30초 뒤 첫 실행
        setTimeout(() => publish(false), 30 * 1000);
        _timer = setInterval(() => publish(false), INTERVAL_MS);
    }

    window.StockSnapshotSync = { start, publish, downloadExcel, KEY };
})();
