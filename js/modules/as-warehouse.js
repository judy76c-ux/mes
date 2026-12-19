/**
 * A/S 창고 (AsWarehouseModule)
 * A/S품(사출 소재 + 반제품 + 완제품)을 한 화면에서 본다. 보관 위치가 따로 있고 사출·완제품이 같은 공간에 있어
 * 사출 창고 / 완제품 창고에서 A/S품을 빼고 이 화면에서 모아 관리한다.
 *
 * 재고 계산은 새로 만들지 않는다.
 *  - 완제품: ProductWarehouseModule 의 재고 화면을 A/S 필터('as')로 그대로 띄운다.
 *  - 사출 소재: InjectionWarehouseModule 의 차종 카드를 A/S 차종만으로 그린다.
 *  - 반제품: LaserStandbyModule 의 대기품 화면(도장 완료·레이저 미작업 재공품)을 A/S품만으로 그린다.
 * 생산·검사·출고 흐름은 양산품과 같은 데이터를 쓰므로 이 화면은 보는 위치만 따로 둔다.
 * A/S 판정은 ItemType.isAs 하나만 쓴다.
 */
var AsWarehouseModule = (function () {

    const TABS = [
        { id: 'fp',  icon: 'inventory_2', title: '완제품',  sub: 'A/S 완제품 재고' },
        { id: 'inj', icon: 'view_in_ar',  title: '사출 소재', sub: 'A/S 사출품 재고' },
        { id: 'semi', icon: 'hourglass_top', title: '반제품', sub: '도장 완료 · 레이저 작업 전 대기품' }
    ];
    let _tab = 'fp';

    function _canWrite() {
        return typeof AuthModule !== 'undefined' && AuthModule.canWritePage
            ? !!AuthModule.canWritePage('as-warehouse') : false;
    }

    function _tabButton(t) {
        const on = t.id === _tab;
        return `<button type="button" data-as-tab="${t.id}" onclick="AsWarehouseModule.switchTab('${t.id}')"
            style="display:flex;align-items:center;gap:12px;padding:12px 18px;border-radius:14px;min-width:160px;text-align:left;cursor:pointer;
                   border:${on ? '2px solid var(--accent-blue)' : '1.5px solid var(--border-color)'};
                   background:var(--bg-primary);color:var(--text-primary);box-shadow:0 1px 4px rgba(0,0,0,.06);">
            <span style="display:inline-flex;align-items:center;justify-content:center;width:42px;height:42px;border-radius:10px;flex-shrink:0;
                         background:${on ? 'var(--accent-blue)' : 'var(--bg-secondary)'};">
                <span class="material-symbols-outlined" style="font-size:24px;color:${on ? '#fff' : 'var(--text-muted)'};">${t.icon}</span>
            </span>
            <span style="display:flex;flex-direction:column;gap:2px;">
                <span style="font-size:0.92rem;font-weight:700;">${t.title}</span>
                <span style="font-size:0.73rem;color:var(--text-muted);">${t.sub}</span>
            </span>
        </button>`;
    }

    function _actionCards() {
        const cards = [
            ProdAppleMenu.card({ label: 'A/S 창고 레이아웃', subtitle: 'A/S 보관 배치도', icon: 'map', accent: '#d97706', onClick: 'AsWarehouseModule.openLayout()' })
        ];
        // 완제품 입고·출고는 완제품 창고와 같은 화면 로직을 쓴다(권한도 완제품 창고 기준).
        // 재고 수정은 각 탭 목록의 수량 보정·LOT 수정 버튼(MES 관리자)으로 한다. 엑셀 실사 업로드는 A/S 창고에 두지 않는다.
        if (_tab === 'fp') {
            cards.push(
                ProdAppleMenu.card({ label: '수동 입고', subtitle: 'A/S 완제품 입고', icon: 'move_to_inbox', accent: '#10b981', onClick: 'ProductWarehouseModule.openManualInModal()' }),
                ProdAppleMenu.card({ label: '수동 출고', subtitle: 'A/S 완제품 출고', icon: 'outbox', accent: '#f59e0b', onClick: 'ProductWarehouseModule.openManualOutModal()' })
            );
        } else if (_tab === 'semi') {
            // 기존 A/S 반제품(도장 완료 · 레이져 전)을 도장 LOT별로 초기 등록 — 권한은 레이져 대기품 입력 권한.
            cards.push(
                ProdAppleMenu.card({ label: '반제품 초기 재고', subtitle: '도장 LOT별 수동 입력', icon: 'playlist_add', accent: '#10b981', onClick: 'LaserStandbyModule.openAsInitialStockModal()' })
            );
        }
        return `<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-left:auto;">${cards.join('')}</div>`;
    }

    function _renderBody() {
        const body = document.getElementById('asWhBody');
        if (!body) return;
        if (_tab === 'fp') {
            // 완제품 창고 재고 화면이 쓰는 요소 id(pwStats, pwBlocks)를 그대로 제공한다.
            // 출하검사 합격 A/S품 입고 확인 대기 — 완제품 창고와 같은 흐름(물류작업자 확인)으로 여기서 처리한다.
            body.innerHTML = '<div id="asWhReceiptPending"></div><div class="stat-cards" id="pwStats"></div><div id="pwBlocks"></div>';
            ProductWarehouseModule.setSectionFilter('as');
            if (typeof ShippingReceiptModule !== 'undefined') ShippingReceiptModule.renderReceiptCard('asWhReceiptPending');
            ProductWarehouseModule.loadData();
        } else if (_tab === 'semi') {
            ProductWarehouseModule.setSectionFilter('noAs');
            LaserStandbyModule.renderAsOnlyInto(body);
        } else {
            ProductWarehouseModule.setSectionFilter('noAs');
            InjectionWarehouseModule.renderAsOnlyInto(body);
        }
    }

    function _renderStrip() {
        const strip = document.getElementById('asWhNavStrip');
        if (!strip) return;
        strip.innerHTML = `
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">${TABS.map(_tabButton).join('')}</div>
            ${_actionCards()}`;
    }

    function switchTab(id) {
        if (!TABS.some(t => t.id === id)) return;
        _tab = id;
        _renderStrip();
        _renderBody();
    }

    function openLayout() {
        Router.navigate('as-layout');
    }

    function render(container) {
        container.innerHTML = `
            <div class="fade-in-up">
                <div id="asWhNavStrip" class="mes-apple-menu-hero"
                     style="padding:16px 20px;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;"></div>
                <div style="font-size:0.78rem;color:var(--text-muted);margin:0 4px 14px;line-height:1.6;">
                    A/S품만 모아 보는 창고입니다. 품목이 A/S품(제품 기초정보 · 사출자재 품목구분)인 재고가 자동으로 이곳에 표시되고,
                    사출 창고 · 완제품 창고에서는 빠집니다. 도장·레이저 작업과 출하는 양산품과 같은 화면에서 진행합니다.
                </div>
                <div id="asWhBody"></div>
            </div>`;
        _renderStrip();
        _renderBody();
    }

    return { render, switchTab, openLayout };
})();
