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
            const injectionRows = buildInjectionRows();
            const laserStandbyRows = await buildLaserStandbyRows();
            const now = new Date();
            await Storage.setConfigValue(KEY, {
                updatedAt: now.toISOString(),
                updatedAtKst: now.toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }),
                count: rows.length,
                rows: rows,
                injectionRows: injectionRows,
                laserStandbyRows: laserStandbyRows
            });
            const nas = await uploadExcelToNas(rows, injectionRows, laserStandbyRows);
            console.log(`[StockSnapshot] ${rows.length}건 업로드, NAS 엑셀:`, nas);
            return { ok: true, count: rows.length, nas };
        } catch (e) {
            console.warn('[StockSnapshot] 업로드 실패:', e);
            return { error: String(e && e.message || e) };
        } finally {
            _busy = false;
        }
    }

    // 현재 재고를 엑셀 통합문서로 만든다 (수량 0인 품목도 모두 포함).
    const SHEETS = [
        ['사출 자재', 'injectionStock'],
        ['완제품 창고', 'finishedStock'],
        ['레이져 대기', 'laserStandby'],
        ['레이져 후 재공품', 'afterLaserWip'],
        ['레이져 포장 잔량', 'laserResidual']
    ];

    // 사출 자재 재고 — 사출 창고 화면과 같은 계산(InjectionWarehouseModule.getStockMap).
    // 사출 창고는 제품 마스터가 아니라 사출 자재 마스터(차종·사출명·컬러) 기준이라 별도 목록이다.
    function buildInjectionRows() {
        try {
            if (typeof InjectionWarehouseModule === 'undefined' || !InjectionWarehouseModule.getStockMap) return [];
            const map = InjectionWarehouseModule.getStockMap() || {};
            return Object.keys(map).map(k => map[k])
                .map(g => ({ customer: '', carModel: g.carModel || '', partName: g.partName || '', color: g.color || '', injectionStock: Number(g.stock) || 0 }))
                .sort((a, b) => String(a.carModel).localeCompare(String(b.carModel), 'ko')
                    || String(a.partName).localeCompare(String(b.partName), 'ko')
                    || String(a.color).localeCompare(String(b.color), 'ko'));
        } catch (e) {
            console.warn('[StockSnapshot] 사출 재고 계산 실패:', e);
            return [];
        }
    }

    // 레이져 대기 재고 — 레이져 대기품 화면과 같은 기준(보정·입고확인 반영한 LaserStandbyModule 스냅샷).
    // 보정/이력리셋 같은 데이터는 비동기로 불러오므로 먼저 서버에서 다시 받아 둔다.
    async function buildLaserStandbyRows() {
        try {
            if (typeof LaserStandbyModule === 'undefined' || !LaserStandbyModule.getStockSnapshotSync) return [];
            if (LaserStandbyModule.reloadSourcesForWork) {
                try { await LaserStandbyModule.reloadSourcesForWork(8000); } catch (e) {}
            }
            return (LaserStandbyModule.getStockSnapshotSync() || []).map(it => ({
                customer: '',
                carModel: it.carModel === '-' ? '' : (it.carModel || ''),
                partName: it.partName || '',
                color: it.color === '-' ? '' : (it.color || ''),
                laserStandby: Number(it.stockQty) || 0
            })).sort((a, b) => String(a.carModel).localeCompare(String(b.carModel), 'ko')
                || String(a.partName).localeCompare(String(b.partName), 'ko')
                || String(a.color).localeCompare(String(b.color), 'ko'));
        } catch (e) {
            console.warn('[StockSnapshot] 레이져 대기 재고 계산 실패:', e);
            return [];
        }
    }

    function buildWorkbook(rows, injectionRows, laserStandbyRows) {
        const wb = XLSX.utils.book_new();
        SHEETS.forEach(([name, field]) => {
            const src = field === 'injectionStock' ? (injectionRows || [])
                : field === 'laserStandby' ? (laserStandbyRows || []) : rows;
            const data = src.map(r => ({
                '납품처': r.customer, '차종': r.carModel, '품명': r.partName, '컬러': r.color,
                '수량': Number(r[field]) || 0
            }));
            const ws = XLSX.utils.json_to_sheet(data);
            ws['!cols'] = [{ wch: 14 }, { wch: 14 }, { wch: 32 }, { wch: 16 }, { wch: 10 }];
            XLSX.utils.book_append_sheet(wb, ws, name);
        });
        // 마지막 시트: 갱신 시각 (엑셀에서 최신 여부 확인용)
        const info = XLSX.utils.aoa_to_sheet([
            ['갱신시각(KST)', new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' })],
            ['품목 수', rows.length]
        ]);
        XLSX.utils.book_append_sheet(wb, info, '갱신정보');
        return wb;
    }

    // 브라우저 다운로드 폴더로 내려받기
    async function downloadExcel() {
        if (typeof XLSX === 'undefined') { alert('엑셀 라이브러리가 로드되지 않았습니다.'); return; }
        if (typeof SalesDeliveryPlanModule === 'undefined' || !SalesDeliveryPlanModule.buildStockSnapshot) {
            alert('재고 계산 모듈이 준비되지 않았습니다.'); return;
        }
        const wb = buildWorkbook(SalesDeliveryPlanModule.buildStockSnapshot(), buildInjectionRows(), await buildLaserStandbyRows());
        const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-:]/g, '').replace(' ', '_').slice(0, 13);
        XLSX.writeFile(wb, `MES_재고현황_${stamp}.xlsx`);
    }

    // 서버(NAS 마운트 폴더)에 엑셀 저장 — 실패해도 스냅샷 업로드에는 영향 없다.
    async function uploadExcelToNas(rows, injectionRows, laserStandbyRows) {
        try {
            if (typeof XLSX === 'undefined' || typeof ApiClient === 'undefined' || !ApiClient.getBase) return { skipped: 'no-lib' };
            const base = ApiClient.getBase();
            if (!base) return { skipped: 'no-base' };
            const bytes = XLSX.write(buildWorkbook(rows, injectionRows, laserStandbyRows), { bookType: 'xlsx', type: 'array' });
            const res = await fetch(`${base}/api/stock-excel`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: bytes
            });
            if (!res.ok) {
                const msg = await res.text().catch(() => '');
                console.warn('[StockSnapshot] NAS 엑셀 저장 실패:', res.status, msg);
                return { error: res.status };
            }
            return { ok: true };
        } catch (e) {
            console.warn('[StockSnapshot] NAS 엑셀 저장 실패:', e);
            return { error: String(e && e.message || e) };
        }
    }

    function start() {
        if (_timer) return;
        // 부팅 직후 무거운 계산과 겹치지 않게 30초 뒤 첫 실행
        setTimeout(() => publish(false), 30 * 1000);
        _timer = setInterval(() => publish(false), INTERVAL_MS);
    }

    window.StockSnapshotSync = { start, publish, downloadExcel, KEY };
})();
