/**
 * MES 사용자 인증 / 접근 권한 모듈 (AuthModule)
 *
 * 동작 방식:
 *  - 모든 메뉴는 로그인 없이 조회 가능
 *  - 쓰기(등록·수정·삭제) 동작은 로그인 필요
 *  - 역할 viewer 는 로그인 후에도 쓰기 불가
 *  - 전역 클릭 인터셉터로 모든 모듈에서 일괄 제어
 */
const AuthModule = (function () {
    const USERS_KEY   = 'mes_users';
    const PERMS_KEY   = 'mes_role_permissions';
    const SESSION_KEY = 'mes_current_user';
    const MESSAGES_KEY = 'mes_internal_messages_v1';
    const POPUP_STATE_PREFIX = 'mes_inbox_popup_seen_';
    const AUTH_USERS_CONFIG_KEY = 'auth_users';
    const AUTH_PERMS_CONFIG_KEY = 'auth_role_permissions';
    const AUTH_MESSAGES_CONFIG_KEY = 'auth_internal_messages';
    const AUTH_ROLES_CONFIG_KEY    = 'auth_roles';
    const PROD_NOTIFY_RECIPIENTS_KEY = 'prod_notify_recipients_v1';
    const INCOMING_INSP_NOTIFY_KEY = 'incoming_insp_notify_recipients_v1';
    const INCOMING_INSP_NOTIFY_INTERVAL_KEY = 'incoming_insp_notify_interval_v1';
    const KIND_NOTIFY_SENT_KEY = 'unentered_work_notify_sent_v1';
    // 알림 수신자 목록에 섞어 저장하는 특수 ID — 사용자가 아니라 Slack 채널(전체)을 뜻한다.
    const SLACK_CHANNEL_ID = '__slack_channel__';
    let _usersCache = null;
    let _permissionsCache = null;
    let _messagesCache = null;
    let _rolesCache = null; /* null = 하드코딩 ROLES 사용 */
    let _prodNotifyIds = [];
    let _prodNotifyLoaded = false;
    const INCOMING_INSP_NOTIFY_KEYS = [
        'injection', 'paint', 'site_return',
        'site_inbound_a', 'site_inbound_b', 'paint_insp', 'insp_waiting',
        'missing_inbound_a', 'missing_inbound_b',
        'unentered_work_a', 'unentered_work_b',
        'overdue_inbound_a', 'overdue_inbound_b',
        'laser_inbound', 'paint_out', 'paint_concession', 'paint_concession_req',
        'paint_mix_a', 'paint_mix_b',
        'quality_cs', 'laser_jig', 'rework_inbound', 'ship_standby'
    ];
    function _emptyIncomingInspNotify() {
        const o = {};
        INCOMING_INSP_NOTIFY_KEYS.forEach(function (k) { o[k] = []; });
        return o;
    }
    let _incomingInspNotify = _emptyIncomingInspNotify();
    let _incomingInspNotifyLoaded = false;
    let _incomingInspNotifyInterval = {};
    let _incomingInspNotifyIntervalLoaded = false;
    let _kindNotifySent = null;
    let _kindNotifySentLoading = null;
    let _notifyCollectors = {};
    let _notifyWatchTimer = null;

    /* ── 역할 정의 ─────────────────────────────────────────── */
    const ROLES = [
        { key: 'admin',           label: '관리자',         color: '#dc2626', bg: '#fee2e2', canWrite: true },
        { key: 'prod_worker',     label: '생산 작업자',    color: '#2563eb', bg: '#dbeafe', canWrite: true },
        { key: 'logistics_worker',label: '물류작업자',     color: '#0891b2', bg: '#cffafe', canWrite: true },
        { key: 'prod_manager',    label: '생산관리자',     color: '#d97706', bg: '#fef3c7', canWrite: true },
        { key: 'quality_manager', label: '품질 관리자',    color: '#16a34a', bg: '#dcfce7', canWrite: true },
        { key: 'sales_manager',   label: '영업관리자',     color: '#7c3aed', bg: '#ede9fe', canWrite: true },
        { key: 'paint_line_op',   label: '도장라인운영자', color: '#0369a1', bg: '#e0f2fe', canWrite: true },
        { key: 'self_inspector',  label: '자주검사자',     color: '#059669', bg: '#d1fae5', canWrite: true },
        { key: 'laser_op',        label: '레이져운영자',   color: '#6d28d9', bg: '#ddd6fe', canWrite: true },
        { key: 'laser_inspector', label: '레이져검사자',   color: '#9333ea', bg: '#fae8ff', canWrite: true },
        { key: 'injection_op',    label: '사출운영자',     color: '#c2410c', bg: '#ffedd5', canWrite: true },
    ];

    /* ── 전체 페이지 목록 ────────────────────────────────────── */
    const ALL_PAGES = [
        { id:'dashboard',                label:'대시보드',          group:'공용' },
        { id:'status-monitor',           label:'현황 모니터',        group:'공용' },
        { id:'status-monitor-config',    label:'현황 모니터 구성',    group:'공용' },
        { id:'document-library',          label:'문서 자료함',        group:'공정품질' },
        { id:'board',                    label:'게시판',            group:'공용' },
        { id:'incoming-overview',         label:'수입검사 현황',      group:'수입검사' },
        { id:'injection-incoming',        label:'사출 입고',          group:'수입검사' },
        { id:'paint-incoming-inspection', label:'도료 입고',          group:'수입검사' },
        { id:'inj-incoming-std',          label:'사출 수입검사 기준서', group:'수입검사' },
        { id:'paint-incoming-std',        label:'도료 수입검사 기준서', group:'수입검사' },
        { id:'inj-insp-std-photo',        label:'수입검사 표준서',     group:'수입검사' },
        { id:'sampling-table',            label:'샘플링 테이블',        group:'수입검사' },
        { id:'incoming-delete-log',       label:'수입검사 이력변경 관리', group:'수입검사' },
        { id:'warehouse-overview',        label:'자재 창고 현황',     group:'창고' },
        { id:'long-stock',                label:'장기 재고',          group:'창고' },
        { id:'injection-warehouse',       label:'사출 창고',          group:'창고' },
        { id:'paint-inventory',           label:'도료 창고',          group:'창고' },
        { id:'paint-demand-plan',         label:'도료 소요 계획',     group:'창고' },
        { id:'paint-layout',              label:'도료 창고 레이아웃', group:'창고' },
        { id:'raw-material-inventory',    label:'원재료입출고',       group:'사출공정' },
        { id:'injection-process',         label:'사출 공정',          group:'사출공정' },
        { id:'injection-work',            label:'사출 작업일지',      group:'사출공정' },
        { id:'injection-layout',          label:'보관창고 레이아웃',  group:'창고' },
        { id:'injection-wip',             label:'사출 재공품 현황',   group:'사출공정' },
        { id:'injection-room-layout',     label:'사출실 레이아웃',    group:'사출공정' },
        { id:'production-plan',           label:'생산 계획 지시서',   group:'도장공정' },
        { id:'painting-process',          label:'도장 작업',          group:'도장공정' },
        { id:'painting-work-a',           label:'도장-A 작업',        group:'도장공정' },
        { id:'painting-work-b',           label:'도장-B 작업',        group:'도장공정' },
        { id:'painting-inspection',       label:'도장 검사일지',      group:'도장공정' },
        { id:'painting-rework-wip',       label:'잔여 재공품',      group:'도장공정' },
        { id:'paint-mix',                 label:'배합작업',           group:'도장공정' },
        { id:'laser-process',             label:'레이저 작업',        group:'레이저공정' },
        { id:'laser-standby',             label:'레이져 대기품',      group:'레이져공정' },
        { id:'laser-wip',                 label:'재공품 현황',       group:'레이져공정' },
        { id:'laser-work',                label:'레이져 작업일지',    group:'레이져공정' },
        { id:'laser-inspection',          label:'외관 검사 일지',     group:'레이져공정' },
        { id:'laser-layout',              label:'레이저 레이아웃',    group:'레이져공정' },
        { id:'laser-jig-master',          label:'레이져 지그대장',    group:'레이져공정' },
        { id:'laser-jig-disposal',        label:'폐기 대장',          group:'레이져공정' },
        { id:'laser-jig-cleaning',        label:'지그 세척일지',      group:'레이져공정' },
        { id:'laser-equipment-history',   label:'장비 점검/수리 내역', group:'레이져공정' },
        { id:'shipping-overview',         label:'출하검사 현황',      group:'출하/제품' },
        { id:'shipping-standby',          label:'출하검사(외관)',     group:'출하/제품' },
        { id:'shipping-inspection',       label:'출하검사 일지',      group:'출하/제품' },
        { id:'shipping-reliability',      label:'출하검사(신뢰성)',   group:'출하/제품' },
        { id:'shipping-certificate',      label:'출하성적서 발행',    group:'출하/제품' },
        { id:'shipping-standard',         label:'출하검사 기준서',    group:'출하/제품' },
        { id:'shipping-std-photo',        label:'출하검사 표준서',    group:'출하/제품' },
        { id:'product-warehouse',         label:'제품 창고',          group:'출하/제품' },
        { id:'as-warehouse',              label:'A/S 창고',           group:'출하/제품' },
        { id:'as-layout',                 label:'A/S 창고 레이아웃', group:'출하/제품' },
        { id:'sales-delivery-plan',       label:'영업 계획',          group:'영업' },
        { id:'sales-planning-materials',  label:'생산계획 자료',       group:'영업' },
        { id:'sales-today-shipment',      label:'납품 출하(금일)',    group:'영업' },
        { id:'sales-delivery',            label:'출고 이력',          group:'영업' },
        { id:'sales-analytics',           label:'영업관리(매출분석)', group:'영업' },
        { id:'sales-outsourcing',         label:'외주처관리',         group:'영업' },
        { id:'painting-jig',              label:'도장지그',           group:'생산관리' },
        { id:'jig-management',            label:'JIG 수명 관리',      group:'생산관리' },
        { id:'jig-life-standard',         label:'지그 수명 기준',     group:'생산관리' },
        { id:'jig-master',                label:'도장 지그 대장',     group:'생산관리' },
        { id:'jig-disposal',              label:'지그 폐기 대장',     group:'생산관리' },
        { id:'jig-change-history',        label:'교체 이력',          group:'생산관리' },
        { id:'jig-repair-history',        label:'지그수리/개선 이력', group:'생산관리' },
        { id:'jig-layout',                label:'지그 레이아웃',      group:'생산관리' },
        { id:'jig-ordering',              label:'지그 발주 관리',     group:'생산관리' },
        { id:'prod-standards',            label:'제조 관리 표준',     group:'생산관리' },
        { id:'work-standard',             label:'작업 표준서',        group:'생산관리' },
        { id:'robot-pg-std',              label:'로봇 프로그램 기준', group:'생산관리' },
        { id:'paint-robot',               label:'도장로봇',           group:'생산관리' },
        { id:'drying-std',                label:'건조 조건 기준',     group:'생산관리' },
        { id:'customer-return-nc-std',    label:'고객 반송 기준',     group:'생산관리' },
        { id:'prod-conditions',           label:'작업조건 관리',      group:'생산관리' },
        { id:'prod-sub-materials',        label:'부자재 관리',        group:'생산관리' },
        { id:'prod-equipment',            label:'설비관리',           group:'생산관리' },
        { id:'five-s',                    label:'3정5S 관리',         group:'생산관리' },
        { id:'equipment-oee',             label:'설비종합효율',       group:'생산관리' },
        { id:'daily-report',              label:'일일 생산 보고서',   group:'생산관리' },
        { id:'daily-manpower',            label:'인원·공수 입력',     group:'생산관리' },
        { id:'prod-quality',              label:'초중종물 · 기준 양식 발행', group:'공정품질' },
        { id:'pq-standard',               label:'초중종물 · 관리 기준서',    group:'공정품질' },
        { id:'pq-color-gloss',            label:'초중종물 · 색차/광택 이력', group:'공정품질' },
        { id:'pq-film',                   label:'초중종물 · 도막 이력',      group:'공정품질' },
        { id:'pq-items',                  label:'초중종물 · 품목별 기준',    group:'공정품질' },
        { id:'pq-item-list',              label:'초중종물 · 관리 항목',      group:'공정품질' },
        { id:'prod-spc',                  label:'SPC 관리',           group:'공정품질' },
        { id:'spc-color',                 label:'색차 SPC',           group:'공정품질' },
        { id:'spc-film',                  label:'도막두께 SPC',       group:'공정품질' },
        { id:'spc-gloss',                 label:'광택 SPC',           group:'공정품질' },
        { id:'quality-performance',       label:'품질 실적',          group:'공정품질' },
        { id:'improvement-activity',      label:'개선활동',           group:'공정품질' },
        { id:'limit-samples',             label:'한도 견본',          group:'공정품질' },
        { id:'work-training',             label:'작업교육',           group:'공정품질' },
        { id:'certifications-mgmt',       label:'자격인증 관리',      group:'공정품질' },
        { id:'cert-standard',             label:'자격인증 기준',      group:'공정품질' },
        { id:'cert-eval',                 label:'자격인증 평가',      group:'공정품질' },
        { id:'cert-ledger',               label:'자격인증 대장',      group:'공정품질' },
        { id:'cert-multiskill-eval',      label:'다기능 평가',        group:'공정품질' },
        { id:'cert-multiskill-analysis',  label:'다기능 분석',        group:'공정품질' },
        { id:'gauge-rr-variable',         label:'Gauge R&R 계량',     group:'공정품질' },
        { id:'gauge-rr-attribute',        label:'Gauge R&R 계수',     group:'공정품질' },
        { id:'cert-status',               label:'자격 현황',          group:'공정품질' },
        { id:'inspectors-mgmt',           label:'검사자 관리',        group:'공정품질' },
        { id:'operators-mgmt',            label:'작업자 관리',        group:'공정품질' },
        { id:'safety-hub',                label:'안전관리',           group:'안전관리' },
        { id:'safety-standard',           label:'안전 표준',          group:'안전관리' },
        { id:'safety-msds',               label:'MSDS',               group:'안전관리' },
        { id:'safety-checklist',          label:'안전 체크리스트',    group:'안전관리' },
        { id:'safety-ppe',                label:'보호구 기준',        group:'안전관리' },
        { id:'safety-rules',              label:'안전 수칙',          group:'안전관리' },
        { id:'fire-safety-hub',           label:'소방관리',           group:'소방관리' },
        { id:'fire-ext-check',            label:'소화기 점검',        group:'소방관리' },
        { id:'fire-edu',                  label:'소방 교육',          group:'소방관리' },
        { id:'settings',                  label:'관리 / 설정',        group:'시스템' },
    ];

    /* ── 페이지 그룹 (권한 관리 단위) ──────────────────────────── */
    const PAGE_GROUPS = [
        { key:'sales_menu',       label:'\uc601\uc5c5 \uad00\ub9ac',     pages:['sales-delivery-plan','sales-planning-materials','sales-today-shipment','sales-delivery','sales-analytics','sales-outsourcing'] },
        { key:'board',            label:'\uac8c\uc2dc\ud310',            pages:['board'] },
        { key:'incoming',         label:'\uc218\uc785\uac80\uc0ac',      pages:['incoming-overview','injection-incoming','paint-incoming-inspection','inj-incoming-std','paint-incoming-std','inj-insp-std-photo','sampling-table','incoming-delete-log'] },
        { key:'material_wh',      label:'\uc790\uc7ac \ucc3d\uace0',     pages:['warehouse-overview','long-stock','injection-warehouse','paint-inventory','paint-demand-plan','paint-layout','injection-layout'] },
        { key:'product_wh',       label:'\uc644\uc81c\ud488 \ucc3d\uace0', pages:['product-warehouse','injection-layout'] },
        { key:'as_wh',            label:'A/S 창고', pages:['as-warehouse','as-layout'] },
        { key:'shipping',         label:'\ucd9c\ud558\uac80\uc0ac',      pages:['shipping-overview','shipping-standby','shipping-inspection','shipping-reliability','shipping-certificate','shipping-standard','shipping-std-photo'] },
        { key:'injection',        label:'\uc0ac\ucd9c \uacf5\uc815',     pages:['injection-process','injection-work','raw-material-inventory','injection-wip','injection-room-layout'] },
        { key:'production_plan',  label:'\uc0dd\uc0b0 \uacc4\ud68d \uc9c0\uc2dc\uc11c', pages:['production-plan'] },
        { key:'painting_work',    label:'\ub3c4\uc7a5 \uc791\uc5c5',       pages:['painting-process','painting-work-a','painting-work-b','painting-inspection','painting-rework-wip'] },
        { key:'paint_mix',        label:'\ubc30\ud569\uc791\uc5c5',       pages:['paint-mix'] },
        { key:'laser',            label:'\ub808\uc774\uc800 \uc791\uc5c5', pages:['laser-process','laser-standby','laser-wip','laser-work','laser-inspection','laser-layout','laser-jig-master','laser-jig-disposal','laser-jig-cleaning','laser-equipment-history'] },
        { key:'painting_jig',     label:'\ub3c4\uc7a5\uc9c0\uadf8',      pages:['painting-jig','jig-management','jig-life-standard','jig-master','jig-disposal','jig-change-history','jig-repair-history','jig-layout','jig-ordering'] },
        { key:'paint_robot',      label:'도장로봇', pages:['paint-robot'] },
        { key:'prod_standards',   label:'\uc81c\uc870 \uad00\ub9ac \ud45c\uc900', pages:['prod-standards','work-standard','robot-pg-std','drying-std','customer-return-nc-std'] },
        { key:'prod_conditions',  label:'\uc791\uc5c5\uc870\uac74 \uad00\ub9ac', pages:['prod-conditions'] },
        { key:'prod_submat',      label:'\ubd80\uc790\uc7ac \uad00\ub9ac', pages:['prod-sub-materials'] },
        { key:'prod_equipment',   label:'\uc124\ube44\uad00\ub9ac',      pages:['prod-equipment'] },
        { key:'daily_report',     label:'일일 생산 보고서', pages:['daily-report'] },
        { key:'daily_manpower',   label:'인원·공수 입력', pages:['daily-manpower'] },
        { key:'equipment_oee',    label:'설비종합효율', pages:['equipment-oee'] },
        { key:'five_s',           label:'3\uc8155S \uad00\ub9ac',       pages:['five-s'] },
        { key:'quality_prod',     label:'\ucd08\uc911\uc885\ubb3c \uad00\ub9ac', pages:['prod-quality','pq-standard','pq-color-gloss','pq-film','pq-items','pq-item-list'] },
        { key:'quality_spc',      label:'SPC \uad00\ub9ac',            pages:['prod-spc','spc-color','spc-film','spc-gloss'] },
        { key:'quality_perf',     label:'\ud488\uc9c8 \uc2e4\uc801',    pages:['quality-performance'] },
        { key:'quality_improve',  label:'\uac1c\uc120\ud65c\ub3d9',     pages:['improvement-activity'] },
        { key:'quality_limit',    label:'\ud55c\ub3c4 \uacac\ubcf8',    pages:['limit-samples'] },
        { key:'quality_cert',     label:'\uc790\uaca9\uc778\uc99d \uad00\ub9ac', pages:['certifications-mgmt','cert-standard','cert-eval','cert-ledger','cert-multiskill-eval','cert-multiskill-analysis','gauge-rr-variable','gauge-rr-attribute','cert-status','inspectors-mgmt','operators-mgmt'] },
        { key:'quality_training', label:'작업교육', pages:['work-training'] },
        { key:'safety',           label:'\uc548\uc804\uad00\ub9ac',     pages:['safety-hub','safety-standard','safety-msds','safety-checklist','safety-ppe','safety-rules'] },
        { key:'fire',             label:'\uc18c\ubc29\uad00\ub9ac',     pages:['fire-safety-hub','fire-ext-check','fire-edu'] },
        { key:'system',           label:'\uad00\ub9ac / \uc124\uc815', pages:['settings'] },
    ];

    /* ── 내부 스토리지 ───────────────────────────────────────── */
    const MENU_PERMISSION_SCOPES = {
        'board': ['board'],
        'sales-delivery-plan': ['sales-delivery-plan','sales-planning-materials','sales-today-shipment','sales-delivery','sales-analytics','sales-outsourcing'],
        'sales-planning-materials': ['sales-delivery-plan','sales-planning-materials','sales-today-shipment','sales-delivery','sales-analytics','sales-outsourcing'],
        'sales-today-shipment': ['sales-delivery-plan','sales-planning-materials','sales-today-shipment','sales-delivery','sales-analytics','sales-outsourcing'],
        'incoming-overview': ['incoming-overview','injection-incoming','paint-incoming-inspection','inj-incoming-std','paint-incoming-std','inj-insp-std-photo','sampling-table','incoming-delete-log'],
        'warehouse-overview': ['warehouse-overview','long-stock','injection-warehouse','paint-inventory','paint-demand-plan','paint-layout','injection-layout'],
        'product-warehouse': ['product-warehouse','injection-layout'],
        'as-warehouse': ['as-warehouse','as-layout'],
        'injection-process': ['injection-process','injection-work','injection-wip','injection-room-layout'],
        'laser-process': ['laser-process','laser-standby','laser-wip','laser-work','laser-inspection','laser-layout','laser-jig-master','laser-jig-disposal','laser-jig-cleaning','laser-equipment-history'],
        'shipping-overview': ['shipping-overview','shipping-standby','shipping-inspection','shipping-reliability','shipping-certificate','shipping-standard','shipping-std-photo'],
        'shipping-standby': ['shipping-overview','shipping-standby','shipping-inspection','shipping-reliability','shipping-certificate','shipping-standard','shipping-std-photo'],
        'shipping-inspection': ['shipping-overview','shipping-standby','shipping-inspection','shipping-reliability','shipping-certificate','shipping-standard','shipping-std-photo'],
        'shipping-reliability': ['shipping-overview','shipping-standby','shipping-inspection','shipping-reliability','shipping-certificate','shipping-standard','shipping-std-photo'],
        'shipping-certificate': ['shipping-overview','shipping-standby','shipping-inspection','shipping-reliability','shipping-certificate','shipping-standard','shipping-std-photo'],
        'shipping-standard': ['shipping-overview','shipping-standby','shipping-inspection','shipping-reliability','shipping-certificate','shipping-standard','shipping-std-photo'],
        'shipping-std-photo': ['shipping-overview','shipping-standby','shipping-inspection','shipping-reliability','shipping-certificate','shipping-standard','shipping-std-photo'],
        'painting-process': ['painting-process','painting-work-a','painting-work-b','painting-inspection','painting-rework-wip'],
        'painting-work': ['painting-process','painting-work-a','painting-work-b'],
        'painting-work-a': ['painting-process','painting-work-a','painting-work-b'],
        'painting-work-b': ['painting-process','painting-work-a','painting-work-b'],
        'painting-jig': ['painting-jig','jig-management','jig-life-standard','jig-master','jig-disposal','jig-change-history','jig-repair-history','jig-layout','jig-ordering'],
        'prod-spc': ['prod-spc','spc-color','spc-film','spc-gloss'],
        'prod-standards': ['prod-standards','work-standard','robot-pg-std','drying-std','customer-return-nc-std'],
        // 로봇 프로그램 기준서 접근 권한이 있는 역할은 도장로봇 메뉴 접근도 받는다 (_syncMenuAccessPages)
        'paint-robot': ['paint-robot','robot-pg-std'],
        'quality-performance': ['quality-performance'],
        'certifications-mgmt': ['certifications-mgmt','cert-standard','cert-eval','cert-ledger','cert-multiskill-eval','cert-multiskill-analysis','gauge-rr-variable','gauge-rr-attribute','cert-status','inspectors-mgmt','operators-mgmt'],
        'safety-hub': ['safety-hub','safety-standard','safety-msds','safety-checklist','safety-ppe','safety-rules'],
        'fire-safety-hub': ['fire-safety-hub','fire-ext-check','fire-edu']
    };

    async function _readPersistedJson(key, fallback) {
        try {
            const raw = await DB.getConfig(key);
            return raw == null ? fallback : raw;
        } catch {
            return fallback;
        }
    }
    async function _writePersistedJson(key, value) {
        try { await DB.setConfig(key, value); } catch {}
    }
    async function _loadAuthStateFromServer() {
        try {
            const localUsers = await _readPersistedJson(USERS_KEY, []);
            const localPerms = _migratePerms(await _readPersistedJson(PERMS_KEY, _defaultPerms()));
            const localMessages = await _readPersistedJson(MESSAGES_KEY, []);
            const [users, perms, messages, savedRoles] = await Promise.all([
                Storage.getConfigValue(AUTH_USERS_CONFIG_KEY).catch(() => null),
                Storage.getConfigValue(AUTH_PERMS_CONFIG_KEY).catch(() => null),
                Storage.getConfigValue(AUTH_MESSAGES_CONFIG_KEY).catch(() => null),
                Storage.getConfigValue(AUTH_ROLES_CONFIG_KEY).catch(() => null),
            ]);
            _usersCache = Array.isArray(users) && users.length ? users : localUsers;
            _permissionsCache = perms && typeof perms === 'object' ? _migratePerms(perms) : localPerms;
            _messagesCache = Array.isArray(messages) && messages.length ? messages : localMessages;
            _rolesCache = Array.isArray(savedRoles) && savedRoles.length ? savedRoles : null;
            await Promise.all([
                _writePersistedJson(USERS_KEY, _usersCache),
                _writePersistedJson(PERMS_KEY, _permissionsCache),
                _writePersistedJson(MESSAGES_KEY, _messagesCache),
            ]);
            if ((!Array.isArray(users) || users.length === 0) && localUsers.length) {
                await Storage.setConfigValue(AUTH_USERS_CONFIG_KEY, _usersCache);
            }
            if ((!perms || typeof perms !== 'object') && localPerms) {
                await Storage.setConfigValue(AUTH_PERMS_CONFIG_KEY, _permissionsCache);
            }
            if ((!Array.isArray(messages) || messages.length === 0) && localMessages.length) {
                await Storage.setConfigValue(AUTH_MESSAGES_CONFIG_KEY, _messagesCache);
            }
            return true;
        } catch (e) {
            console.warn('[AuthModule] server auth state load failed:', e);
            _usersCache = await _readPersistedJson(USERS_KEY, []);
            _permissionsCache = _migratePerms(await _readPersistedJson(PERMS_KEY, _defaultPerms()));
            _messagesCache = await _readPersistedJson(MESSAGES_KEY, []);
            return false;
        }
    }
    function _getDynamicRoles() {
        return Array.isArray(_rolesCache) && _rolesCache.length ? _rolesCache : ROLES;
    }
    function _primeLocalAuthCache() {
        if (_usersCache === null) _usersCache = [];
        if (_permissionsCache === null) _permissionsCache = _defaultPerms();
        if (_messagesCache === null) _messagesCache = [];
    }
    async function _persistAuthState(configKey, value, localKey) {
        await _writePersistedJson(localKey, value);
        if (typeof Storage === 'undefined' || !Storage.setConfigValue) return;
        try {
            await Storage.setConfigValue(configKey, value);
        } catch (e) {
            console.warn('[AuthModule] auth state persist failed:', configKey, e);
        }
    }
    function _getUsers() {
        _primeLocalAuthCache();
        return Array.isArray(_usersCache) ? _usersCache : [];
    }
    function _saveUsers(u) {
        _usersCache = Array.isArray(u) ? u : [];
        return _persistAuthState(AUTH_USERS_CONFIG_KEY, _usersCache, USERS_KEY);
    }

    /* ── 권한 매트릭스 정의 (2026-07-15 재확립) ─────────────────────────────
       구조: { access:[pageIds], write:[pageIds] }, admin은 null (전체 접근+쓰기)

       접근(access) 권한: 데이터를 변경하지 않는 한도 내에서 해당 페이지를 전부 볼 수 있는 권한.
         - 접근이 없으면 그 페이지에 아예 들어갈 수 없다(router.js에서 렌더링 자체를 막음).
         - 접근이 있으면 조회·검색·필터 등 데이터를 바꾸지 않는 동작은 전부 허용된다.
         - 예외: 비로그인 사용자는 이 매트릭스와 무관하게 모든 페이지를 조회만 할 수 있다
           (로그인 사용자에게만 역할별 접근 제한이 적용된다 — router.js의 접근 게이트 참고).

       입력(write) 권한: 접근을 전제로, 데이터에 영향을 주는 수정·등록·삭제·입력(키 입력, 선택 등)을
         할 수 있는 권한. 입력이 없으면 페이지는 정상적으로 보이되, 저장·추가·수정·삭제 등
         데이터를 바꾸는 개별 동작은 각 모듈에서 canWritePage()로 막아야 한다.
       ──────────────────────────────────────────────────────────────────── */
    /* 페이지별 입력(write) 허용 역할 — 설정 화면·실제 동작·상단 표시의 단일 기준
       (paint-mix 전용 강제 제한 제거됨 — 관리/설정 > 역할별 접근 권한에서 자유롭게 설정) */
    const PAGE_WRITE_POLICY = {};

    function _defaultPerms() {
        const all = ALL_PAGES.map(p => p.id);
        const noSettings = all.filter(id => id !== 'settings');
        const rw = pages => ({ access: pages, write: pages });  // 접근+입력 동일
        const prodWorkerPages = [
            'dashboard',
            'incoming-overview','injection-incoming','paint-incoming-inspection','incoming-delete-log',
            'warehouse-overview','long-stock','injection-warehouse','paint-inventory','paint-demand-plan','raw-material-inventory',
            'injection-process','injection-work',
            'production-plan','painting-process','painting-work-a','painting-work-b','painting-inspection','painting-rework-wip','paint-mix',
            'laser-standby','laser-wip','laser-work','laser-inspection',
            'shipping-standby','product-warehouse',
        ];

        return _grantChildPages({
            admin: null,  /* null = 전체 접근 + 전체 쓰기 */

            /* 생산 작업자 — 작업일지·입고·창고 중심 (배합작업은 조회만) */
            prod_worker: {
                access: prodWorkerPages,
                write: prodWorkerPages.filter(id => id !== 'paint-mix'),
            },

            /* 물류작업자 — 입고/창고/출하/제품 이동 전담 */
            logistics_worker: rw([
                'dashboard',
                'incoming-overview','injection-incoming','paint-incoming-inspection','incoming-delete-log',
                'warehouse-overview','long-stock','injection-warehouse','paint-inventory','paint-demand-plan','raw-material-inventory',
                'shipping-standby','shipping-inspection',
                'product-warehouse',
            ]),

            /* 생산관리자 — 생산 전반 + 관리 표준 (설정 제외, 배합작업은 조회만) */
            prod_manager: {
                access: noSettings,
                write: noSettings.filter(id => id !== 'paint-mix'),
            },

            /* 품질 관리자 — 검사·품질 관련 전체 + 입고·출하 */
            quality_manager: rw([
                'dashboard',
                'incoming-overview','injection-incoming','paint-incoming-inspection','incoming-delete-log',
                'warehouse-overview','long-stock',
                'painting-inspection','painting-rework-wip','laser-inspection',
                'shipping-overview','shipping-standby','shipping-reliability','product-warehouse',
                'prod-standards','prod-conditions','prod-quality','pq-standard','pq-color-gloss','pq-film','pq-items','pq-item-list','prod-spc','spc-color','spc-film','spc-gloss',
                'quality-performance','improvement-activity','limit-samples',
            ]),

            /* 영업관리자 — 영업·납품·제품창고 + 생산계획 조회 */
            sales_manager: rw([
                'dashboard',
                'production-plan',
                'shipping-standby','product-warehouse',
                'sales-delivery','sales-planning-materials','sales-outsourcing',
                'incoming-overview','incoming-delete-log','warehouse-overview','long-stock',
            ]),

            /* 도장라인운영자 — 도장 공정 전담 */
            paint_line_op: rw([
                'dashboard',
                'incoming-overview','paint-incoming-inspection','incoming-delete-log',
                'warehouse-overview','long-stock','paint-inventory','paint-demand-plan',
                'production-plan','painting-process','painting-work-a','painting-work-b','painting-inspection','painting-rework-wip','paint-mix',
            ]),

            /* 자주검사자 — 공정 자주 검사 담당 */
            self_inspector: rw([
                'dashboard',
                'production-plan',
                'painting-process','painting-work-a','painting-work-b','painting-inspection','painting-rework-wip',
                'prod-quality','pq-standard','pq-color-gloss','pq-film','pq-items','pq-item-list','quality-performance',
                'laser-inspection',
            ]),

            /* 레이져운영자 — 레이져 공정 전담 */
            laser_op: rw([
                'dashboard',
                'laser-standby','laser-wip','laser-work','laser-inspection',
                'laser-jig-master','laser-jig-cleaning',
            ]),

            /* 레이져검사자 — 레이져 검사 담당 */
            laser_inspector: rw([
                'dashboard',
                'laser-standby','laser-wip','laser-inspection',
                'quality-performance',
            ]),

            /* 사출운영자 — 사출 공정 전담 */
            injection_op: rw([
                'dashboard',
                'incoming-overview','injection-incoming','incoming-delete-log',
                'warehouse-overview','long-stock','injection-warehouse','raw-material-inventory',
                'injection-process','injection-work',
            ]),
        });
    }

    function _mockUserForRole(roleKey) {
        return { role: roleKey, roles: [roleKey] };
    }

    function _rolePassesPageWritePolicy(roleKey, pageId) {
        const allowed = PAGE_WRITE_POLICY[pageId];
        if (!Array.isArray(allowed) || !allowed.length) return null;
        if (roleKey === 'admin') return false;
        return allowed.includes(roleKey);
    }

    function _userPassesPageWritePolicy(user, pageId) {
        const allowed = PAGE_WRITE_POLICY[pageId];
        if (!Array.isArray(allowed) || !allowed.length) return null;
        return _roleKeys(user).some(key => allowed.includes(key));
    }

    function _syncPageWritePolicies(perms) {
        Object.keys(PAGE_WRITE_POLICY).forEach(pageId => {
            const writeRoles = PAGE_WRITE_POLICY[pageId] || [];
            Object.keys(perms).forEach(roleKey => {
                if (roleKey === 'admin') return;
                let rp = perms[roleKey];
                if (rp === null || rp === undefined) return;
                if (!rp || typeof rp !== 'object') {
                    rp = { access: [], write: [] };
                    perms[roleKey] = rp;
                }
                if (!Array.isArray(rp.access)) rp.access = [];
                if (!Array.isArray(rp.write)) rp.write = [];
                if (writeRoles.includes(roleKey)) {
                    if (!rp.access.includes(pageId)) rp.access.push(pageId);
                    if (!rp.write.includes(pageId)) rp.write.push(pageId);
                } else {
                    rp.write = rp.write.filter(id => id !== pageId);
                }
            });
        });
        return perms;
    }

    /* 구버전(array) → 신버전({access,write}) 자동 변환 */
    function _syncMenuAccessPages(perms) {
        Object.keys(MENU_PERMISSION_SCOPES).forEach(menuPageId => {
            ROLES.forEach(role => {
                if (role.key === 'admin') return;
                const rp = perms[role.key];
                if (!rp || rp === null || Array.isArray(rp)) return;
                const access = Array.isArray(rp.access) ? rp.access : [];
                const hasScopedAccess = MENU_PERMISSION_SCOPES[menuPageId].some(scopePageId => access.includes(scopePageId));
                if (hasScopedAccess && !access.includes(menuPageId)) {
                    access.push(menuPageId);
                }
                rp.access = access;
            });
        });
        return perms;
    }

    function _migratePerms(raw) {
        if (!raw || typeof raw !== 'object') return _defaultPerms();
        const defaults = _defaultPerms();
        const result = { admin: (raw.admin !== undefined ? raw.admin : null) };
        /* 하드코딩 역할 처리 */
        const processedKeys = new Set(['admin']);
        ROLES.forEach(r => {
            if (r.key === 'admin') return;
            processedKeys.add(r.key);
            const existing = raw[r.key];
            if (existing === undefined || existing === null) {
                result[r.key] = defaults[r.key] || { access: [], write: [] };
            } else if (Array.isArray(existing)) {
                /* 구버전 array → access/write 동일하게 변환 */
                result[r.key] = { access: existing, write: existing };
            } else if (existing && typeof existing === 'object' && Array.isArray(existing.access)) {
                result[r.key] = existing;
            } else {
                result[r.key] = defaults[r.key] || { access: [], write: [] };
            }
        });
        /* 동적 역할(커스텀 추가 역할) 권한 보존 */
        Object.keys(raw).forEach(key => {
            if (processedKeys.has(key)) return;
            const existing = raw[key];
            if (existing && typeof existing === 'object' && Array.isArray(existing.access)) {
                result[key] = existing;
            } else if (Array.isArray(existing)) {
                result[key] = { access: existing, write: existing };
            } else if (existing === null) {
                result[key] = null;
            } else {
                result[key] = { access: [], write: [] };
            }
        });
        return _backfillAdjustPerms(_syncPageWritePolicies(_syncMenuAccessPages(_expandIncomingDeleteLogPage(_expandLegacyPaintingWorkPages(result)))));
    }

    /* "수량 보정" 3단계 권한 도입 — 기존에 저장된 권한엔 adjust 배열이 없으므로, write를
       그대로 복사해 채워 넣는다(처음 도입 시 기존 동작이 그대로 유지되게). 이후 관리/설정
       화면에서 개별적으로 껐다 켰다 하면 write와 갈라진다. */
    function _backfillAdjustPerms(perms) {
        Object.keys(perms || {}).forEach(function(roleKey) {
            const rp = perms[roleKey];
            if (!rp || rp === null || Array.isArray(rp)) return;
            if (!Array.isArray(rp.adjust)) {
                rp.adjust = Array.isArray(rp.write) ? [...rp.write] : [];
            }
        });
        return perms;
    }

    /* 나중에 권한 목록에 따로 올라온 화면은, 원래 그 화면을 열어 주던 페이지의 권한을 물려받는다.
       [원본 페이지, 새 페이지들, 복사할 권한] */
    const CHILD_PAGE_GRANTS = [
        ['product-warehouse', ['as-warehouse', 'as-layout'], ['access', 'write']],
        ['paint-inventory',   ['paint-layout'],              ['access', 'write', 'adjust']],
        ['painting-jig',      ['jig-ordering'],              ['access', 'write', 'adjust']],
    ];
    function _grantChildPages(perms) {
        Object.keys(perms || {}).forEach(function (roleKey) {
            const rp = perms[roleKey];
            if (roleKey === 'admin' || !rp || Array.isArray(rp)) return;
            CHILD_PAGE_GRANTS.forEach(function ([source, children, fields]) {
                fields.forEach(function (field) {
                    if (!Array.isArray(rp[field]) || !rp[field].includes(source)) return;
                    children.forEach(function (id) {
                        if (!rp[field].includes(id)) rp[field].push(id);
                    });
                });
            });
        });
        return perms;
    }

    /* 수입검사 그룹에 속한 역할은 이력변경 관리(incoming-delete-log)도 함께 연다.
       페이지가 나중에 추가돼 저장된 권한에 빠져 있으면 품질 검사자가 허브 버튼을 눌러도
       접근 거부 화면만 보게 된다. */
    function _expandIncomingDeleteLogPage(perms) {
        const incomingPages = [
            'incoming-overview', 'injection-incoming', 'paint-incoming-inspection',
            'inj-incoming-std', 'paint-incoming-std', 'inj-insp-std-photo'
        ];
        Object.keys(perms || {}).forEach(function (roleKey) {
            if (roleKey === 'admin') return;
            const rp = perms[roleKey];
            if (!rp || rp === null || Array.isArray(rp)) return;
            ['access', 'write', 'adjust'].forEach(function (field) {
                if (!Array.isArray(rp[field])) return;
                const hasIncoming = incomingPages.some(function (id) { return rp[field].indexOf(id) !== -1; });
                if (hasIncoming && rp[field].indexOf('incoming-delete-log') === -1) {
                    rp[field].push('incoming-delete-log');
                }
                if (field === 'access' && rp[field].indexOf('incoming-overview') !== -1 && rp[field].indexOf('sampling-table') === -1) {
                    rp[field].push('sampling-table');
                }
            });
        });
        return perms;
    }

    /* 구 페이지 ID painting-work → painting-work-a/b 로 권한 확장 */
    function _expandLegacyPaintingWorkPages(perms) {
        Object.keys(perms || {}).forEach(function(roleKey) {
            if (roleKey === 'admin') return;
            var rp = perms[roleKey];
            if (!rp || rp === null || Array.isArray(rp)) return;
            ['access', 'write'].forEach(function(field) {
                if (!Array.isArray(rp[field])) return;
                var set = new Set(rp[field]);
                if (set.has('painting-work') || set.has('painting-work-a') || set.has('painting-work-b')
                    || set.has('painting-process') || set.has('painting-input')
                    || set.has('painting-input-a') || set.has('painting-input-b')) {
                    set.add('painting-process');
                    set.add('painting-work-a');
                    set.add('painting-work-b');
                    set.delete('painting-work');
                    set.delete('painting-input');
                    set.delete('painting-input-a');
                    set.delete('painting-input-b');
                }
                rp[field] = Array.from(set);
            });
        });
        return perms;
    }

    function _getPermissions() {
        _primeLocalAuthCache();
        return _permissionsCache || _defaultPerms();
    }

    /* 역할 × 페이지 접근 허용 여부 */
    function isPageAccessGranted(roleKey, pageId) {
        if (pageId === 'dashboard' || pageId === 'status-monitor' || pageId === 'status-monitor-config' || pageId === 'document-library') return true;
        // 구 도장작업 페이지 → A/B 중 하나라도 있으면 허용
        if (pageId === 'painting-work') {
            return isPageAccessGranted(roleKey, 'painting-work-a') || isPageAccessGranted(roleKey, 'painting-work-b');
        }
        if (pageId === 'painting-process') {
            return isPageAccessGranted(roleKey, 'painting-work-a') || isPageAccessGranted(roleKey, 'painting-work-b');
        }
        if (pageId === 'painting-input' || pageId === 'painting-input-a' || pageId === 'painting-input-b') {
            return isPageAccessGranted(roleKey, 'painting-process');
        }
        if (Array.isArray(roleKey)) return roleKey.some(key => isPageAccessGranted(key, pageId));
        if (roleKey === 'admin') return true;
        const perms = _getPermissions();
        const rp = perms[roleKey];
        if (rp === null) return true;
        if (!rp) return false;
        if (Array.isArray(rp)) return rp.includes(pageId);
        return Array.isArray(rp.access) && rp.access.includes(pageId);
    }

    /* 역할 × 페이지 입력/등록 허용 여부 */
    function isPageWriteGranted(roleKey, pageId) {
        if (pageId === 'dashboard') return true;
        if (pageId === 'painting-work') {
            return isPageWriteGranted(roleKey, 'painting-work-a') || isPageWriteGranted(roleKey, 'painting-work-b');
        }
        if (Array.isArray(roleKey)) return roleKey.some(key => isPageWriteGranted(key, pageId));
        if (roleKey === 'admin') return true;
        const perms = _getPermissions();
        const rp = perms[roleKey];
        if (rp === null) return true;
        if (!rp) return false;
        if (Array.isArray(rp)) return rp.includes(pageId);
        return Array.isArray(rp.write) && rp.write.includes(pageId);
    }

    /* 입력(등록)과 별개로 "수량 보정"(이미 있는 재고 수량을 보정하는 것)을
       세 번째 단계로 가른다. write는 있는데 adjust가 아직 없는(마이그레이션 전) 역할은
       _migratePerms에서 write를 그대로 복사해 초기값으로 채워, 이 권한을 도입해도 기존
       사용자의 동작이 갑자기 막히지 않게 한다. */
    function isPageAdjustGranted(roleKey, pageId) {
        if (pageId === 'dashboard') return true;
        if (Array.isArray(roleKey)) return roleKey.some(key => isPageAdjustGranted(key, pageId));
        if (roleKey === 'admin') return true;
        const perms = _getPermissions();
        const rp = perms[roleKey];
        if (rp === null) return true;
        if (!rp) return false;
        if (Array.isArray(rp)) return rp.includes(pageId);
        return Array.isArray(rp.adjust) && rp.adjust.includes(pageId);
    }

    /* ── 페이지 안 탭(하위 화면) 권한 ─────────────────────────────
       탭 권한은 페이지 권한을 "좁히기만" 한다. 저장 구조는 rp.tabDeny = { access:[], write:[], adjust:[] }
       (값: '페이지ID/탭키')로 막은 탭만 기록한다 — 기록이 없으면 페이지 권한을 그대로 따르므로
       기존 역할 설정은 바뀌지 않고, 새 탭이 생겨도 자동으로 열린다.
       write/adjust 표시는 해당 탭에 실제로 그 권한을 검사하는 동작이 있는 경우에만 true. */
    const TAB_PAGES = {
        'paint-mix': [
            { key:'history',  label:'도료사용등록',     write:true },
            { key:'mixhist',  label:'도료사용 이력',    write:true },
            { key:'residual', label:'배합실 도료재고',  write:true },
            { key:'analysis', label:'도료 사용 분석' },
        ],
        'paint-inventory': [
            { key:'stock',    label:'도료 재고 현황',   write:true },
            { key:'incoming', label:'입고이력' },
            { key:'outgoing', label:'출고 이력' },
            { key:'demand',   label:'도료 소요계획' },
        ],
        'injection-warehouse': [
            { key:'stock',    label:'사출품현황',       write:true, adjust:true },
            { key:'incoming', label:'입고이력' },
            { key:'outgoing', label:'출고 이력' },
        ],
        'product-warehouse': [
            { key:'stock',    label:'재고 현황',        write:true },
            { key:'incoming', label:'입고 이력' },
            { key:'outgoing', label:'출고 이력' },
        ],
        'prod-conditions': [
            { key:'cs-form',  label:'공정 C/S 기록', write:true },
            { key:'records',  label:'기록 조회', write:true },
            { key:'presets',  label:'C/S 프리셋', write:true },
        ],
        'five-s': [
            { key:'main',               label:'메인' },
            { key:'inspection',         label:'점검일지 작성', write:true },
            { key:'inspection-history', label:'점검일지 이력', write:true },
            { key:'issue',              label:'지적사항', write:true },
            { key:'plan',               label:'점검계획' },
            { key:'assignment',         label:'업무 분담', write:true },
            { key:'standard',           label:'관리 기준서', write:true },
        ],
        'work-training': [
            { key:'status',    label:'교육 현황', write:true },
            { key:'materials', label:'교육 자료', write:true },
            { key:'records',   label:'교육 기록', write:true },
        ],
        'improvement-activity': [
            { key:'suggestion', label:'개선제안 활동' },
            { key:'quality',    label:'품질개선 활동', write:true },
        ],
    };
    // 수정(adjust)은 조회 전용 탭을 뺀 모든 탭에서 따로 끌 수 있다 (수정 동작 검사는 edit-guard.js)
    const VIEW_ONLY_TABS = ['paint-mix/analysis', 'paint-inventory/demand', 'five-s/main', 'five-s/plan'];
    Object.keys(TAB_PAGES).forEach(pageId => TAB_PAGES[pageId].forEach(tab => {
        tab.adjust = !VIEW_ONLY_TABS.includes(pageId + '/' + tab.key);
    }));
    const PERM_TYPES = ['access', 'write', 'adjust'];
    const PAGE_GRANT_FN = { access: isPageAccessGranted, write: isPageWriteGranted, adjust: isPageAdjustGranted };

    function _isTabDenied(roleKey, pageId, tabKey, type) {
        if (roleKey === 'admin') return false;
        const deny = _getPermissions()[roleKey]?.tabDeny;
        if (!deny) return false;
        const id = pageId + '/' + tabKey;
        const has = t => Array.isArray(deny[t]) && deny[t].includes(id);
        // 접근이 막힌 탭은 입력·보정도 막힌다
        return has('access') || (type !== 'access' && has(type));
    }

    /* 역할(또는 역할 배열) × 페이지 × 탭 허용 여부 */
    function isTabGranted(roleKey, pageId, tabKey, type) {
        if (Array.isArray(roleKey)) return roleKey.some(key => isTabGranted(key, pageId, tabKey, type));
        return PAGE_GRANT_FN[type](roleKey, pageId) && !_isTabDenied(roleKey, pageId, tabKey, type);
    }

    /* 화면에서 쓰는 "이 탭을 볼 수 있나". 비로그인(전체 조회)과, 페이지 권한 없이 다른 경로로
       들어온 화면(예: 도료 소요 계획 → 도료 창고 탭)은 여기서 제한하지 않는다. */
    function canAccessTab(pageId, tabKey) {
        const user = getCurrentUser();
        if (!user) return true;
        const roleKeys = _roleKeys(user);
        if (!isPageAccessGranted(roleKeys, pageId)) return true;
        return isTabGranted(roleKeys, pageId, tabKey, 'access');
    }

    let _activeTab = null; // { pageId, tabKey } — 지금 열려 있는 탭
    let _editDepth = 0;

    /* 등록된 기록을 고치는 동작을 실행하는 동안에는 "입력" 검사를 "수정" 권한으로 판정한다 (edit-guard.js) */
    function runAsEdit(fn) {
        _editDepth++;
        try { return fn(); } finally { _editDepth--; }
    }

    /* 탭을 열기 직전에 호출: 볼 수 없는 탭이면 볼 수 있는 첫 탭을 돌려주고, 현재 탭으로 기록한다.
       이후 canWritePage/canAdjustPage(pageId)가 이 탭의 권한까지 함께 본다. */
    function guardTab(pageId, wanted) {
        let tabKey = wanted;
        if (!canAccessTab(pageId, wanted)) {
            const first = (TAB_PAGES[pageId] || []).find(t => canAccessTab(pageId, t.key));
            if (first) tabKey = first.key;
        }
        _activeTab = { pageId, tabKey };
        if (typeof Router !== 'undefined' && Router.refreshTopbarPermissions) {
            setTimeout(() => Router.refreshTopbarPermissions(), 0);
        }
        return tabKey;
    }

    /* 지금 그 페이지를 보고 있을 때만 열려 있는 탭 키를 돌려준다 */
    function _currentTabOf(pageId) {
        if (!_activeTab || _activeTab.pageId !== pageId) return null;
        const page = (typeof Router !== 'undefined' && Router.getCurrentPage) ? Router.getCurrentPage() : '';
        return page === pageId ? _activeTab.tabKey : null;
    }

    /* 탭 체크박스 변경 (rp를 직접 수정) — 페이지 권한과 막은 탭 목록을 함께 맞춘다 */
    function setTabPerm(rp, pageId, tabKey, type, checked) {
        const tabs = TAB_PAGES[pageId] || [];
        PERM_TYPES.forEach(t => { if (!Array.isArray(rp[t])) rp[t] = []; });
        if (!rp.tabDeny) rp.tabDeny = {};
        PERM_TYPES.forEach(t => { if (!Array.isArray(rp.tabDeny[t])) rp.tabDeny[t] = []; });
        const id = pageId + '/' + tabKey;
        const idsFor = t => tabs.filter(x => t === 'access' || x[t]).map(x => pageId + '/' + x.key);
        const add = (list, v) => { if (!list.includes(v)) list.push(v); };
        const drop = (list, v) => { const i = list.indexOf(v); if (i >= 0) list.splice(i, 1); };

        if (checked) {
            const types = type === 'access' ? ['access'] : ['access', type];
            types.forEach(t => {
                if (!rp[t].includes(pageId)) {
                    // 페이지가 꺼져 있던 상태에서 탭 하나를 켜면 나머지 탭은 막아 둔다
                    rp[t].push(pageId);
                    idsFor(t).forEach(v => add(rp.tabDeny[t], v));
                }
                drop(rp.tabDeny[t], id);
            });
        } else {
            const types = type === 'access' ? PERM_TYPES : [type];
            types.forEach(t => {
                if (!rp[t].includes(pageId)) return;
                const ids = idsFor(t);
                if (ids.includes(id)) add(rp.tabDeny[t], id);
                // 남은 탭이 하나도 없으면 페이지 권한 자체를 끈다
                if (ids.every(v => rp.tabDeny[t].includes(v))) {
                    drop(rp[t], pageId);
                    ids.forEach(v => drop(rp.tabDeny[t], v));
                }
            });
        }
        return rp;
    }

    /* 페이지·그룹 단위로 권한을 켜고 끌 때는 그 페이지들의 탭 제한을 지운다 */
    function clearTabDeny(rp, pageIds, types) {
        if (!rp || !rp.tabDeny) return rp;
        (types || PERM_TYPES).forEach(t => {
            if (!Array.isArray(rp.tabDeny[t])) return;
            rp.tabDeny[t] = rp.tabDeny[t].filter(v => !pageIds.includes(v.split('/')[0]));
        });
        return rp;
    }

    function _savePermissions(p) {
        _permissionsCache = _migratePerms(p);
        return _persistAuthState(AUTH_PERMS_CONFIG_KEY, _permissionsCache, PERMS_KEY);
    }

    /* 일회성 데이터 정리 — 출하검사(외관) 등 "출하검사" 그룹 8개 페이지의 입력(write) 권한이
       관리/설정 화면에서 레이져운영자·레이져검사자에게까지 잘못 부여돼 있던 걸 되돌린다.
       코드에 강제 정책(PAGE_WRITE_POLICY)으로 다시 고정하지 않고, 저장된 값만 한 번 바로잡아
       이후에도 관리/설정 화면에서 자유롭게 켜고 끌 수 있게 둔다. 한 번 실행되면 플래그를
       저장해 다시 실행하지 않는다(관리자가 이후 의도적으로 다시 켜도 되돌리지 않음). */
    const SHIP_WRITE_FIX_KEY = 'auth_ship_write_fix_v1';

    /* 실제 정리 로직 — 몇 건이 바뀌었는지, 정리 후에도 남아있는 역할이 있는지 반환한다.
       (perms가 defaults-fallback일 가능성을 없애기 위해 저장된 값이 로드된 뒤에만 호출할 것) */
    function _stripShippingWriteFromLaserRoles() {
        const shipPages = [
            'shipping-overview', 'shipping-standby', 'shipping-inspection',
            'shipping-reliability', 'shipping-certificate',
            'shipping-standard', 'shipping-std-photo'
        ];
        const rolesToStrip = ['laser_op', 'laser_inspector'];
        const perms = _getPermissions();
        let changedCount = 0;
        const skippedNullRoles = [];
        rolesToStrip.forEach(roleKey => {
            const rp = perms[roleKey];
            if (rp === null) { skippedNullRoles.push(roleKey); return; } // null = 전체 접근+쓰기(admin급) — 이 함수로는 못 건드림
            if (!rp || Array.isArray(rp)) return;
            shipPages.forEach(pageId => {
                if (Array.isArray(rp.write) && rp.write.includes(pageId)) {
                    rp.write = rp.write.filter(id => id !== pageId);
                    changedCount++;
                }
                if (Array.isArray(rp.adjust) && rp.adjust.includes(pageId)) {
                    rp.adjust = rp.adjust.filter(id => id !== pageId);
                }
            });
        });
        if (changedCount) _savePermissions(perms);
        return { changedCount, skippedNullRoles };
    }

    async function _fixShippingWritePermsOnce() {
        try {
            if (typeof Storage === 'undefined' || !Storage.getConfigValue) return;
            const done = await Storage.getConfigValue(SHIP_WRITE_FIX_KEY);
            if (done) return;
        } catch (e) { return; }
        _stripShippingWriteFromLaserRoles();
        try { await Storage.setConfigValue(SHIP_WRITE_FIX_KEY, true); } catch (e) { /* ignore */ }
    }

    /** 관리/설정 화면에서 수동으로 다시 실행할 수 있는 진입점 — 자동 1회 실행이 이런저런
     *  이유(배포 시점에 이미 로그인돼 있던 세션 등)로 아직 안 걸렸을 때 즉시 반영하기 위함. */
    function fixShippingWritePermsNow() {
        const result = _stripShippingWriteFromLaserRoles();
        return result;
    }

    /* 초중종물 관리 탭별 권한 분리 — 기존엔 'prod-quality' 하나로 6개 탭을 모두 제어했다.
       이미 prod-quality 권한(접근/입력/수량 보정)이 있는 역할엔 새 탭 권한을 한 번 복사해 기존 동작을
       유지하고, 이후엔 관리/설정에서 탭별로 자유롭게 바꾼다(1회성이라 의도적으로 끈 권한은 되살리지 않음). */
    const PQ_TAB_SPLIT_KEY = 'auth_pq_tabs_split_v1';
    const PQ_TAB_PAGES = ['prod-quality', 'pq-standard', 'pq-color-gloss', 'pq-film', 'pq-items', 'pq-item-list'];
    async function _splitProdQualityTabPermsOnce() {
        try {
            if (typeof Storage === 'undefined' || !Storage.getConfigValue) return;
            if (await Storage.getConfigValue(PQ_TAB_SPLIT_KEY)) return;
        } catch (e) { return; }
        const perms = JSON.parse(JSON.stringify(_getPermissions()));
        let changed = false;
        Object.keys(perms).forEach(roleKey => {
            const rp = perms[roleKey];
            if (!rp || Array.isArray(rp)) return;
            ['access', 'write', 'adjust'].forEach(field => {
                if (!Array.isArray(rp[field]) || !rp[field].includes('prod-quality')) return;
                PQ_TAB_PAGES.forEach(id => {
                    if (!rp[field].includes(id)) { rp[field].push(id); changed = true; }
                });
            });
        });
        if (changed) await _savePermissions(perms);
        try { await Storage.setConfigValue(PQ_TAB_SPLIT_KEY, true); } catch (e) { /* ignore */ }
    }

    /* 메뉴 진입 판정 — 초중종물 관리는 탭 중 하나라도 접근 가능하면 페이지에 들어갈 수 있다
       (비로그인은 기존 설계대로 router에서 별도 처리). 각 탭은 canAccessPage(탭 id)로 개별 판정. */
    function canEnterPage(pageId) {
        if (pageId === 'prod-quality') return PQ_TAB_PAGES.some(id => canAccessPage(id));
        return canAccessPage(pageId);
    }

    function _getMessages() {
        _primeLocalAuthCache();
        return Array.isArray(_messagesCache) ? _messagesCache : [];
    }
    function getAllMessages() {
        return _getMessages().slice();
    }
    async function refreshMessages() {
        try {
            if (typeof Storage !== 'undefined' && Storage.refresh && DB.STORES.CONFIG) {
                await Storage.refresh(DB.STORES.CONFIG);
            }
            const rows = await Storage.getConfigValue(AUTH_MESSAGES_CONFIG_KEY).catch(() => null);
            if (Array.isArray(rows)) {
                _messagesCache = rows;
                await _writePersistedJson(MESSAGES_KEY, rows);
            }
        } catch (e) {}
        return getAllMessages();
    }
    function _saveMessages(rows) {
        _messagesCache = Array.isArray(rows) ? rows : [];
        return _persistAuthState(AUTH_MESSAGES_CONFIG_KEY, _messagesCache, MESSAGES_KEY);
    }

    function _formatSlackRecipientLabel(recipients) {
        const rows = Array.isArray(recipients) ? recipients : [];
        if (rows.some(function(rec) { return rec && rec.type === 'all'; })) return '전체 사용자';
        const labels = rows.map(function(rec) {
            if (!rec) return '';
            if (rec.type === 'role') return rec.label ? ('역할:' + rec.label) : rec.id;
            return rec.label || rec.id || '';
        }).filter(Boolean);
        return labels.length ? [...new Set(labels)].join(', ') : '';
    }

    let _notifyMirrorQueue = [];
    let _notifyMirrorTimer = null;

    function _queueNotifyMirrors(message) {
        if (!message) return;
        _notifyMirrorQueue.push(message);
        if (_notifyMirrorTimer) clearTimeout(_notifyMirrorTimer);
        _notifyMirrorTimer = setTimeout(function() {
            _notifyMirrorTimer = null;
            const batch = _notifyMirrorQueue.splice(0);
            _flushSlackMirrors(batch);
            _flushTelegramMirrors(batch);
        }, 500);
    }

    function _queueSlackMirror(message) {
        _queueNotifyMirrors(message);
    }

    function _telegramRecipientsForMessages(batch) {
        const seen = {};
        const out = [];
        (batch || []).forEach(function(msg) {
            const users = _getUsers().filter(function(u) { return u && u.active !== false; });
            users.forEach(function(u) {
                if (!_messageTargetsUser(msg, u)) return;
                const chatId = String(u.chatId || '').trim();
                if (!chatId || seen[chatId]) return;
                seen[chatId] = true;
                out.push({
                    chatId: chatId,
                    name: String(u.displayName || u.username || chatId)
                });
            });
        });
        return out;
    }

    /* Slack 발송 대상 = 수신 대상(사용자·역할·전체)을 활성 사용자로 펼친 목록.
       ID가 없는 사람도 포함해야 서버가 채널 게시가 필요한지 판단할 수 있다. */
    function _slackTargetsForMessages(batch) {
        return _getUsers()
            .filter(function(u) {
                return u && u.active !== false
                    && (batch || []).some(function(msg) { return _messageTargetsUser(msg, u); });
            })
            .map(function(u) {
                return {
                    slackId: String(u.slackId || '').trim(),
                    name: String(u.displayName || u.username || u.id || '')
                };
            });
    }

    /* Slack 수신 구분: 전체 > 역할 > 개인 */
    function _slackAudienceOf(recipients) {
        const rows = (recipients || []).filter(Boolean);
        if (rows.some(function(r) { return r.type === 'all'; })) return { audience: 'all', audienceLabel: '' };
        const roles = rows.filter(function(r) { return r.type === 'role'; })
            .map(function(r) { return r.label || r.id; });
        if (roles.length) return { audience: 'role', audienceLabel: [...new Set(roles)].join(', ') };
        return { audience: 'user', audienceLabel: '' };
    }

    function _flushTelegramMirrors(batch) {
        if (!batch || !batch.length) return;
        if (typeof ApiClient === 'undefined' || typeof ApiClient.sendNotify !== 'function') return;
        const groups = {};
        batch.forEach(function(msg) {
            const key = String(msg.title || '') + '\n' + String(msg.body || '');
            if (!groups[key]) {
                groups[key] = {
                    title: msg.title,
                    body: msg.body,
                    senderName: msg.senderName,
                    messages: []
                };
            }
            groups[key].messages.push(msg);
        });
        Object.keys(groups).forEach(function(key) {
            const g = groups[key];
            const recipients = _telegramRecipientsForMessages(g.messages);
            if (!recipients.length) {
                console.info('[AuthModule] 텔레그램 Chat ID 없음 — 쪽지만 저장했습니다.');
                return;
            }
            ApiClient.sendNotify('internal_note', recipients, {
                templateKey: 'internal_note',
                title: g.title,
                body: g.body,
                senderName: g.senderName
            }).then(function(result) {
                if (result && result.skipped) {
                    console.info('[AuthModule] 텔레그램 미설정 — 쪽지만 저장했습니다.');
                } else if (result && result.success === false) {
                    console.warn('[AuthModule] 텔레그램 쪽지 발송 실패:', result.results || result.error);
                }
            }).catch(function(e) {
                console.warn('[AuthModule] 텔레그램 쪽지 발송 실패:', e);
            });
        });
    }

    function _flushSlackMirrors(batch) {
        if (!batch || !batch.length) return;
        if (typeof ApiClient === 'undefined' || typeof ApiClient.sendSlackNotify !== 'function') return;
        const groups = {};
        batch.forEach(function(msg) {
            const key = String(msg.title || '') + '\n' + String(msg.body || '');
            if (!groups[key]) {
                groups[key] = {
                    title: msg.title,
                    body: msg.body,
                    senderName: msg.senderName,
                    recipients: [],
                    messages: []
                };
            }
            groups[key].messages.push(msg);
            (msg.recipients || []).forEach(function(rec) { groups[key].recipients.push(rec); });
        });
        const send = function(g, audience, audienceLabel, recipientsLabel, targets) {
            ApiClient.sendSlackNotify({
                audience: audience,
                audienceLabel: audienceLabel,
                title: g.title,
                body: g.body,
                senderName: g.senderName,
                recipientsLabel: recipientsLabel,
                targets: targets
            }).then(function(result) {
                if (result && result.failed && result.failed.length) {
                    console.warn('[AuthModule] Slack DM 실패:', result.failed);
                }
                if (result && result.skipped) {
                    console.info('[AuthModule] Slack 발송 대상 없음(설정 또는 Slack ID 없음) — 쪽지는 저장했습니다.');
                } else if (result && result.success === false) {
                    console.warn('[AuthModule] Slack 알림 실패:', result.detail || result.error);
                }
            }).catch(function(e) {
                console.warn('[AuthModule] Slack 알림 실패:', e);
            });
        };
        Object.keys(groups).forEach(function(key) {
            const g = groups[key];
            const toChannel = g.recipients.some(function(r) { return r && r.type === 'channel'; });
            const people = g.recipients.filter(function(r) { return r && r.type !== 'channel'; });
            const aud = _slackAudienceOf(people);
            // 채널(전체) 지정 또는 전체 공지는 채널에 1건
            if (toChannel || aud.audience === 'all') send(g, 'all', '', '전체 사용자', []);
            // 함께 지정한 역할·사용자에게는 DM
            if (aud.audience !== 'all' && people.length) {
                send(g, aud.audience, aud.audienceLabel, _formatSlackRecipientLabel(people), _slackTargetsForMessages(g.messages));
            }
        });
    }
    async function saveRoles(newRoles) {
        _rolesCache = Array.isArray(newRoles) && newRoles.length ? newRoles : null;
        try { await Storage.setConfigValue(AUTH_ROLES_CONFIG_KEY, _rolesCache || ROLES); } catch(e) {}
    }
    function _roleLabel(roleKey) {
        const role = _getDynamicRoles().find(r => r.key === roleKey);
        return role ? role.label : roleKey;
    }
    function _roleKeys(userOrRole) {
        if (Array.isArray(userOrRole)) return [...new Set(userOrRole.map(String).filter(Boolean))];
        if (userOrRole && typeof userOrRole === 'object') {
            const rows = Array.isArray(userOrRole.roles) ? userOrRole.roles : [];
            return [...new Set([...rows, userOrRole.role].map(String).filter(Boolean))];
        }
        return userOrRole ? [String(userOrRole)] : [];
    }
    function _hasRole(userOrRole, roleKey) {
        return _roleKeys(userOrRole).includes(String(roleKey || ''));
    }
    function _roleLabels(userOrRole) {
        return _roleKeys(userOrRole).map(_roleLabel).filter(Boolean).join(', ');
    }
    function _getPermissionScopePages(pageId) {
        const scope = MENU_PERMISSION_SCOPES[pageId];
        if (!Array.isArray(scope) || !scope.length) return [pageId];
        return [...new Set(scope.concat(pageId).map(String).filter(Boolean))];
    }
    function _hasScopedPermission(roleKey, pageId, permissionType) {
        const checker = permissionType === 'write' ? isPageWriteGranted
            : (permissionType === 'adjust' ? isPageAdjustGranted : isPageAccessGranted);
        return _getPermissionScopePages(pageId).some(scopePageId => checker(roleKey, scopePageId));
    }
    function _pageLabel(pageId) {
        const page = ALL_PAGES.find(row => row.id === pageId);
        if (page && page.label) return page.label;
        const titleEl = document.getElementById('pageTitle');
        const titleText = titleEl ? String(titleEl.textContent || '').trim() : '';
        return titleText || pageId || '페이지';
    }
    function _rolesAllowedForPage(pageId, permissionType) {
        if (permissionType === 'write' && PAGE_WRITE_POLICY[pageId]) {
            return _getDynamicRoles().filter(role => _rolePassesPageWritePolicy(role.key, pageId) === true);
        }
        // "입력 가능"/"수정 가능" 요약은 이 페이지 자체의 권한만 정확히 봐야 한다.
        // 예전엔 같은 메뉴 그룹(예: 출하검사 8개 페이지)의 다른 페이지에만 입력 권한이 있어도
        // "이 페이지도 입력 가능"으로 잘못 표시됐다 — 관리/설정의 역할별 권한(페이지 단위)과
        // 실제 실행 시 canWritePage()/canAdjustPage() 판정(둘 다 페이지 단위)에는 안 맞는 값이었다.
        // "접근"만 메뉴 그룹 단위로 넓게 본다(사이드바 메뉴가 뜨는지와 자연스럽게 대응되므로 유지).
        if (permissionType === 'write') {
            return _getDynamicRoles().filter(role => isPageWriteGranted(role.key, pageId));
        }
        if (permissionType === 'adjust') {
            return _getDynamicRoles().filter(role => isPageAdjustGranted(role.key, pageId));
        }
        return _getDynamicRoles().filter(role => _hasScopedPermission(role.key, pageId, permissionType));
    }
    function _esc(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }
    function _openPageRolePermissionWindow(permissionType) {
        if (!isAdminUser()) {
            UIUtils.toast('MES 관리자만 역할별 권한을 확인할 수 있습니다.', 'warning');
            return;
        }
        const pageId = (typeof Router !== 'undefined' && Router.getCurrentPage) ? Router.getCurrentPage() : '';
        if (!pageId) {
            UIUtils.toast('현재 페이지를 확인할 수 없습니다.', 'warning');
            return;
        }
        const type = permissionType === 'write' ? 'write' : (permissionType === 'adjust' ? 'adjust' : 'access');
        const roles = _rolesAllowedForPage(pageId, type);
        const pageLabel = _pageLabel(pageId);
        const permLabel = type === 'write' ? '입력 가능' : (type === 'adjust' ? '수정 가능' : '접근 가능');
        const permColor = type === 'write' ? '#16a34a' : (type === 'adjust' ? '#d97706' : '#2563eb');
        const emptyMessage = `${permLabel}한 역할이 없습니다.`;
        const rowsHtml = roles.length
            ? roles.map(role => `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border:1px solid #e5e7eb;border-radius:10px;background:#ffffff;">
                    <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                        <span style="width:10px;height:10px;border-radius:999px;background:${_esc(role.color || '#2563eb')};flex-shrink:0;"></span>
                        <strong style="font-size:14px;color:#111827;">${_esc(role.label || role.key)}</strong>
                    </div>
                    <span style="font-size:11px;color:#64748b;background:${_esc(role.bg || '#eff6ff')};padding:4px 8px;border-radius:999px;">${_esc(role.key)}</span>
                </div>
            `).join('')
            : `<div style="padding:18px 14px;border:1px dashed #cbd5e1;border-radius:12px;background:#f8fafc;color:#64748b;text-align:center;">${emptyMessage}</div>`;

        const popup = window.open('', `mesPagePerm_${pageId}_${permissionType}`, 'width=480,height=640,resizable=yes,scrollbars=yes');
        if (!popup) {
            UIUtils.toast('새창이 차단되었습니다. 팝업 허용 후 다시 시도해 주세요.', 'warning');
            return;
        }
        popup.document.title = `${pageLabel} - ${permLabel}`;
        popup.document.body.innerHTML = `
            <div style="font-family:'Segoe UI',sans-serif;background:#f8fafc;min-height:100vh;margin:0;padding:20px;box-sizing:border-box;">
                <div style="max-width:420px;margin:0 auto;">
                    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:18px 18px 16px;box-shadow:0 12px 28px rgba(15,23,42,0.08);">
                        <div style="font-size:12px;font-weight:700;color:${permColor};margin-bottom:8px;">${permLabel}</div>
                        <h1 style="margin:0 0 6px;font-size:20px;color:#0f172a;">${_esc(pageLabel)}</h1>
                        <div style="font-size:12px;color:#64748b;margin-bottom:14px;">페이지 ID: ${_esc(pageId)}</div>
                        <div style="display:grid;gap:10px;">${rowsHtml}</div>
                        <div id="mesPermAutoClose" style="margin-top:14px;font-size:11px;color:#94a3b8;text-align:center;">
                            10초 후 자동으로 닫힙니다.
                        </div>
                    </div>
                </div>
            </div>
        `;

        // 10초 후 자동 닫기 (마우스를 올리면 취소 — 내용을 읽는 중이면 닫지 않는다)
        let remain = 10;
        const notice = popup.document.getElementById('mesPermAutoClose');
        const timer = popup.setInterval(function() {
            remain -= 1;
            if (remain <= 0) {
                popup.clearInterval(timer);
                try { popup.close(); } catch (e) {}
                return;
            }
            if (notice) notice.textContent = remain + '초 후 자동으로 닫힙니다.';
        }, 1000);
        popup.document.body.addEventListener('mouseenter', function() {
            popup.clearInterval(timer);
            if (notice) notice.textContent = '자동 닫기가 취소되었습니다.';
        }, { once: true });
    }
    function _newMessageId() {
        return `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    }
    function _cloneRecipients(targetType, targetId) {
        if (targetType === 'all') return [{ type: 'all', id: 'all', label: '전체 사용자' }];
        if (targetType === 'role') return [{ type: 'role', id: targetId, label: _roleLabel(targetId) }];
        const user = _getUsers().find(u => String(u.id) === String(targetId) || String(u.username) === String(targetId));
        return [{ type: 'user', id: String(targetId || ''), label: user ? user.displayName : String(targetId || '') }];
    }
    function _messageTargetsUser(message, user) {
        if (!message || !user) return false;
        return (message.recipients || []).some(rec => {
            if (!rec) return false;
            if (rec.type === 'all') return true;
            if (rec.type === 'role') return _hasRole(user, rec.id);
            return String(rec.id) === String(user.id) || String(rec.id) === String(user.username);
        });
    }
    function _messageReadByUser(message, user) {
        if (!message || !user) return false;
        return Array.isArray(message.readBy) && message.readBy.some(row => String(row.userId) === String(user.id));
    }
    function _inboxMessagesForUser(user, options) {
        const opts = options || {};
        return _getMessages()
            .filter(msg => _messageTargetsUser(msg, user))
            .filter(msg => !opts.unreadOnly || !_messageReadByUser(msg, user))
            .sort((a, b) => String(b.sentAt || '').localeCompare(String(a.sentAt || '')));
    }
    function _sentMessagesForUser(user) {
        if (!user) return [];
        return _getMessages()
            .filter(msg => String(msg.senderId || '') === String(user.id))
            .sort((a, b) => String(b.sentAt || '').localeCompare(String(a.sentAt || '')));
    }
    function getUnreadInboxCount(user) {
        const targetUser = user || getCurrentUser();
        if (!targetUser) return 0;
        return _inboxMessagesForUser(targetUser, { unreadOnly: true }).length;
    }
    function markMessageRead(messageId, user) {
        const targetUser = user || getCurrentUser();
        if (!targetUser || !messageId) return;
        const rows = _getMessages();
        let changed = false;
        const next = rows.map(msg => {
            if (msg.id !== messageId) return msg;
            const readBy = Array.isArray(msg.readBy) ? [...msg.readBy] : [];
            if (!readBy.some(row => String(row.userId) === String(targetUser.id))) {
                readBy.push({ userId: String(targetUser.id), readAt: new Date().toISOString() });
                changed = true;
            }
            return { ...msg, readBy };
        });
        if (changed) {
            _saveMessages(next);
            _updateTopbar();
        }
    }
    function sendInternalMessage(payload) {
        const current = getCurrentUser();
        if (!current) {
            if (payload?.senderName !== '시스템') {
                UIUtils.toast('로그인 후 쪽지를 보낼 수 있습니다.', 'warning');
            }
            return false;
        }
        const targetType = String(payload?.targetType || 'user');
        const targetId = String(payload?.targetId || '');
        const title = String(payload?.title || '').trim();
        const body = String(payload?.body || '').trim();
        if (!title || !body) {
            UIUtils.toast('제목과 내용을 입력하세요.', 'warning');
            return false;
        }
        if (targetType !== 'all' && !targetId) {
            UIUtils.toast('수신 대상을 선택하세요.', 'warning');
            return false;
        }
        const rows = _getMessages();
        rows.push({
            id: _newMessageId(),
            title,
            body,
            category: String(payload?.category || 'general'),
            priority: String(payload?.priority || 'normal'),
            senderId: String(current.id || ''),
            senderName: String(current.displayName || current.username || ''),
            recipients: _cloneRecipients(targetType, targetId),
            sentAt: new Date().toISOString(),
            readBy: []
        });
        _saveMessages(rows);
        _updateTopbar();
        return true;
    }
    // 로그인 사용자가 보내는 게 아니라, 시스템(자동 검증 로직 등)이 특정 사용자에게 보내는
    // 쪽지. sendInternalMessage는 getCurrentUser()가 없으면 실패하는데, 백그라운드 자동
    // 발송은 그 시점에 누가 로그인해 있는지와 무관해야 하므로 별도 경로로 둔다.
    function sendSystemMessage(payload) {
        const targetType = String(payload?.targetType || 'user');
        const targetId = String(payload?.targetId || '');
        const title = String(payload?.title || '').trim();
        const body = String(payload?.body || '').trim();
        if (!title || !body) return false;
        if (targetType !== 'all' && !targetId) return false;
        const rows = _getMessages();
        rows.push({
            id: _newMessageId(),
            title,
            body,
            category: String(payload?.category || 'system'),
            priority: String(payload?.priority || 'normal'),
            senderId: 'system',
            senderName: '시스템',
            recipients: _cloneRecipients(targetType, targetId),
            sentAt: new Date().toISOString(),
            readBy: []
        });
        _saveMessages(rows);
        _updateTopbar();
        _queueNotifyMirrors(rows[rows.length - 1]);
        return true;
    }
    function _popupStateKey(user) {
        return `${POPUP_STATE_PREFIX}${user?.id || 'guest'}`;
    }
    function _shouldShowUnreadPopup(user) {
        if (!user) return false;
        const unreadIds = _inboxMessagesForUser(user, { unreadOnly: true }).map(msg => msg.id).join('|');
        if (!unreadIds) return false;
        try {
            const saved = sessionStorage.getItem(_popupStateKey(user)) || '';
            return saved !== unreadIds;
        } catch {
            return true;
        }
    }
    function _rememberUnreadPopup(user) {
        if (!user) return;
        const unreadIds = _inboxMessagesForUser(user, { unreadOnly: true }).map(msg => msg.id).join('|');
        try { sessionStorage.setItem(_popupStateKey(user), unreadIds); } catch {}
    }
    function _messageRecipientText(message) {
        return (message?.recipients || []).map(rec => rec.label || rec.id || '').filter(Boolean).join(', ');
    }
    function _renderInboxList(messages, user, selectedId, emptyText) {
        if (!messages.length) {
            return `<div style="padding:28px 16px;text-align:center;color:var(--text-muted);font-size:.9rem;">${emptyText}</div>`;
        }
        return messages.map(msg => {
            const unread = !_messageReadByUser(msg, user);
            return `<button type="button" onclick="AuthModule.openInboxModal('${msg.id}')" style="width:100%;text-align:left;border:1px solid ${selectedId === msg.id ? 'var(--accent-blue)' : 'var(--border-color)'};background:${selectedId === msg.id ? 'rgba(37,99,235,.06)' : '#fff'};border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:4px;cursor:pointer;">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                            <strong style="font-size:.88rem;color:var(--text-primary);">${_esc(msg.title)}</strong>
                            ${unread ? `<span style="font-size:.7rem;background:#dbeafe;color:#1d4ed8;padding:2px 6px;border-radius:999px;font-weight:700;">NEW</span>` : ''}
                        </div>
                        <div style="font-size:.76rem;color:var(--text-muted);">${_esc(msg.senderName || '시스템')} · ${new Date(msg.sentAt).toLocaleString('ko-KR')}</div>
                        <div style="font-size:.78rem;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${_esc(msg.body || '')}</div>
                    </button>`;
        }).join('');
    }
    function openComposeMessageModal() {
        const current = getCurrentUser();
        if (!current) {
            showLoginModal(() => openComposeMessageModal());
            return;
        }
        const users = _getUsers().filter(u => u.active !== false);
        const roleOptions = ROLES.map(role => `<option value="${role.key}">${role.label}</option>`).join('');
        const userOptions = users.map(user => `<option value="${user.id}">${user.displayName}</option>`).join('');
        UIUtils.showModal(
            '쪽지 보내기',
            `<div style="display:flex;flex-direction:column;gap:12px;">
                <div style="display:grid;grid-template-columns:140px 1fr;gap:10px;">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label">수신 방식</label>
                        <select class="form-select" id="mesMsgTargetType" onchange="AuthModule._toggleComposeTarget()">
                            <option value="user">담당자 지정</option>
                            <option value="role">역할 통보</option>
                            <option value="all">전체 공지</option>
                        </select>
                    </div>
                    <div class="form-group" style="margin:0;" id="mesMsgTargetWrap">
                        <label class="form-label">수신 대상</label>
                        <select class="form-select" id="mesMsgTargetId">${userOptions}</select>
                    </div>
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">제목</label>
                    <input class="form-input" id="mesMsgTitle" placeholder="예: 결재 확인 요청">
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">내용</label>
                    <textarea class="form-textarea" id="mesMsgBody" rows="8" placeholder="전달할 내용을 입력하세요."></textarea>
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="AuthModule._submitComposeMessage()">보내기</button>`
        );
        setTimeout(() => {
            const roleSelect = document.getElementById('mesMsgRoleOptions');
            if (!roleSelect) {
                const wrap = document.getElementById('mesMsgTargetWrap');
                if (wrap) wrap.dataset.roleOptions = roleOptions;
            }
            document.getElementById('mesMsgTitle')?.focus();
        }, 30);
    }
    function _toggleComposeTarget() {
        const type = document.getElementById('mesMsgTargetType')?.value || 'user';
        const wrap = document.getElementById('mesMsgTargetWrap');
        if (!wrap) return;
        if (type === 'all') {
            wrap.innerHTML = `<label class="form-label">수신 대상</label><div class="form-input" style="display:flex;align-items:center;background:#f8fafc;">전체 사용자</div>`;
            return;
        }
        const users = _getUsers().filter(u => u.active !== false);
        const userOptions = users.map(user => `<option value="${user.id}">${user.displayName}</option>`).join('');
        const roleOptions = ROLES.map(role => `<option value="${role.key}">${role.label}</option>`).join('');
        wrap.innerHTML = `<label class="form-label">수신 대상</label><select class="form-select" id="mesMsgTargetId">${type === 'role' ? roleOptions : userOptions}</select>`;
    }
    function _submitComposeMessage() {
        const type = document.getElementById('mesMsgTargetType')?.value || 'user';
        const targetId = type === 'all' ? 'all' : (document.getElementById('mesMsgTargetId')?.value || '');
        const title = document.getElementById('mesMsgTitle')?.value || '';
        const body = document.getElementById('mesMsgBody')?.value || '';
        const ok = sendInternalMessage({ targetType: type, targetId, title, body });
        if (!ok) return;
        UIUtils.closeModal();
        UIUtils.toast('쪽지를 보냈습니다.', 'success');
        openInboxModal();
    }
    function openInboxModal(selectedId) {
        const current = getCurrentUser();
        if (!current) {
            showLoginModal(() => openInboxModal(selectedId));
            return;
        }
        const inbox = _inboxMessagesForUser(current);
        const sent = _sentMessagesForUser(current);
        const selected = inbox.find(msg => msg.id === selectedId) || inbox[0] || null;
        if (selected) markMessageRead(selected.id, current);
        _rememberUnreadPopup(current);
        const freshInbox = _inboxMessagesForUser(current);
        const active = freshInbox.find(msg => msg.id === (selected?.id || selectedId)) || freshInbox[0] || null;
        const unreadCount = getUnreadInboxCount(current);
        UIUtils.showModal(
            `수신함${unreadCount ? ` (${unreadCount})` : ''}`,
            `<div style="display:grid;grid-template-columns:420px minmax(0,1fr);gap:14px;min-height:540px;">
                <div style="display:flex;flex-direction:column;gap:10px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                        <strong style="font-size:.9rem;">받은 메시지</strong>
                        <button class="btn btn-outline btn-sm" onclick="AuthModule.openComposeMessageModal()">새 쪽지</button>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:8px;max-height:620px;overflow:auto;">${_renderInboxList(freshInbox, current, active?.id, '받은 메시지가 없습니다.')}</div>
                </div>
                <div style="border:1px solid var(--border-color);border-radius:12px;padding:14px;background:#fff;">
                    ${active ? `
                        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:10px;">
                            <div>
                                <div style="font-size:1rem;font-weight:800;color:var(--text-primary);">${_esc(active.title)}</div>
                                <div style="font-size:.8rem;color:var(--text-muted);margin-top:4px;">${_esc(active.senderName || '시스템')} · ${new Date(active.sentAt).toLocaleString('ko-KR')}</div>
                                <div style="font-size:.78rem;color:var(--text-muted);margin-top:4px;">수신: ${_esc(_messageRecipientText(active))}</div>
                            </div>
                        </div>
                        <div style="min-height:280px;white-space:pre-wrap;line-height:1.6;font-size:.92rem;color:var(--text-primary);background:#f8fafc;border:1px solid var(--border-color);border-radius:10px;padding:12px;">${_esc(active.body)}</div>
                    ` : `<div style="display:flex;align-items:center;justify-content:center;height:100%;min-height:320px;color:var(--text-muted);">확인할 메시지가 없습니다.</div>`}
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`,
            'xl'
        );
    }
    function showUnreadInboxPopup() {
        const current = getCurrentUser();
        if (!current || !_shouldShowUnreadPopup(current)) return;
        setTimeout(() => openInboxModal(), 120);
    }

    /* ── 세션 ────────────────────────────────────────────────── */
    function getCurrentUser() {
        try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; }
    }

    /* ── 쓰기 권한 ───────────────────────────────────────────── */
    /* 전역 쓰기 허용 (기존 호환성 유지) */
    function canWrite() {
        return true;
    }

    /* 현재 사용자가 특정 페이지에 접근 권한이 있는지 확인 */
    function canAccessPage(pageId) {
        const user = getCurrentUser();
        if (!user) return false;
        return isPageAccessGranted(_roleKeys(user), pageId);
    }

    /* 현재 사용자가 특정 페이지에 입력/등록 권한이 있는지 확인 */
    function canWritePage(pageId) {
        const user = getCurrentUser();
        if (!user) return false;
        if (_editDepth > 0) return canAdjustPage(pageId);
        const policy = _userPassesPageWritePolicy(user, pageId);
        if (policy !== null) return policy;
        const tabKey = _currentTabOf(pageId);
        if (tabKey) return isTabGranted(_roleKeys(user), pageId, tabKey, 'write');
        return isPageWriteGranted(_roleKeys(user), pageId);
    }

    /* 지정한 사용자(현재 로그인 사용자가 아니어도 됨)가 특정 페이지에 입력/등록 권한이 있는지 —
       입·출고자 후보처럼 "이 페이지에 입력할 수 있는 사람" 목록을 만들 때 쓴다. */
    function canUserWritePage(user, pageId) {
        if (!user || user.active === false) return false;
        const policy = _userPassesPageWritePolicy(user, pageId);
        if (policy !== null) return policy;
        return isPageWriteGranted(_roleKeys(user), pageId);
    }

    /* 현재 사용자가 특정 페이지에서 "수량 보정"(재고 수량 보정) 권한이 있는지 */
    function canAdjustPage(pageId) {
        const user = getCurrentUser();
        if (!user) return false;
        const tabKey = _currentTabOf(pageId);
        if (tabKey) return isTabGranted(_roleKeys(user), pageId, tabKey, 'adjust');
        return isPageAdjustGranted(_roleKeys(user), pageId);
    }

    /* 관리자 여부 (roles 배열 + 대표 role 모두 확인) */
    function isAdminUser() {
        const user = getCurrentUser();
        return !!(user && _hasRole(user, 'admin'));
    }

    /* ── 기본 관리자 계정 보장 ───────────────────────────────── */
    async function ensureAdminUser() {
        if (_getUsers().length === 0) {
            await _saveUsers([{
                id: 'user_admin_default',
                username: 'admin',
                displayName: '관리자',
                password: 'admin',
                role: 'admin',
                active: true,
                createdAt: new Date().toISOString(),
            }]);
        }
    }

    /* ── 로그인 ──────────────────────────────────────────────── */
    function doLogin(username, password) {
        const users = _getUsers();
        const user  = users.find(u => u.username === username && u.password === password && u.active !== false);
        if (user) {
            const roles = _roleKeys(user);
            const session = { id: user.id, username: user.username, displayName: user.displayName, role: roles[0] || user.role, roles };
            sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
            return { ok: true, user: session };
        }
        return { ok: false };
    }

    function logout() {
        sessionStorage.removeItem(SESSION_KEY);
        _applyWriteMode();
        _updateTopbar();
    }

    /* ── 로그인 모달 ─────────────────────────────────────────── */
    let _loginCallback = null;

    function showLoginModal(onSuccess) {
        _loginCallback = onSuccess || null;
        UIUtils.showModal(
            '<span class="material-symbols-outlined" style="vertical-align:middle;margin-right:6px;color:var(--accent-blue);">login</span> 로그인',
            `<div style="padding:4px 0 0;">
                <div class="form-group" style="margin-bottom:14px;">
                    <label class="form-label">사용자 ID</label>
                    <input type="text" class="form-input" id="loginUsername" placeholder="사용자 ID" autocomplete="off">
                </div>
                <div class="form-group" style="margin-bottom:4px;">
                    <label class="form-label">비밀번호</label>
                    <input type="password" class="form-input" id="loginPassword" placeholder="비밀번호">
                </div>
                <div id="loginError" style="color:var(--accent-red);font-size:0.84rem;margin-top:8px;display:none;">
                    <span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">error</span>
                    아이디 또는 비밀번호가 올바르지 않습니다.
                </div>
                <p style="font-size:0.78rem;color:var(--text-muted);margin-top:14px;text-align:center;">
                    초기 계정: admin / admin
                </p>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" style="min-width:100px;" onclick="AuthModule._doLoginModal()">로그인</button>`
        );
        setTimeout(() => {
            const u = document.getElementById('loginUsername');
            if (u) {
                u.focus();
                ['loginUsername', 'loginPassword'].forEach(id => {
                    const el = document.getElementById(id);
                    if (el) el.addEventListener('keypress', e => { if (e.key === 'Enter') AuthModule._doLoginModal(); });
                });
            }
        }, 80);
    }

    function _doLoginModal() {
        const username = (document.getElementById('loginUsername') || {}).value || '';
        const password = (document.getElementById('loginPassword') || {}).value || '';
        const errEl    = document.getElementById('loginError');
        const result   = doLogin(username.trim(), password);
        if (result.ok) {
            UIUtils.closeModal();
            UIUtils.toast(`${result.user.displayName}님 로그인되었습니다.`, 'success');
            _applyWriteMode();
            _updateTopbar();
            // 로그인 전에 렌더링된 화면은 이전 권한 기준 그대로라, 로그인 직후 현재 페이지를
            // 다시 그려서 새로 얻은 권한(버튼·메뉴 등)이 새로고침 없이 바로 보이게 한다.
            if (typeof Router !== 'undefined' && Router.getCurrentPage && Router.navigate) {
                Router.navigate(Router.getCurrentPage());
            }
            showUnreadInboxPopup();
            if (typeof _loginCallback === 'function') { _loginCallback(); _loginCallback = null; }
        } else {
            if (errEl) errEl.style.display = 'block';
            const pwEl = document.getElementById('loginPassword');
            if (pwEl) { pwEl.value = ''; pwEl.focus(); }
        }
    }

    /* ── 전역 쓰기 차단 인터셉터 ─────────────────────────────── */
    /* 쓰기 동작 패턴 (onclick 속성) */
    const WRITE_PATTERNS = [
        /open\w*Modal\s*\(/i,
        /\.(save|add|remove|delete|edit|update|create|register)\s*\(/i,
        /Module\.(save|add|remove|delete|edit|update|open)\w*/i,
    ];
    /* 조회 전용 패턴 — 이 패턴 중 하나라도 해당하면 허용 */
    const READ_PATTERNS = [
        /filter|search|조회|switchTab|navigate|export|print|preview|close|cancel|toggle|expand/i,
        /Router\.navigate/i,
    ];
    /* 버튼 텍스트 기반 쓰기 판별 */
    const WRITE_TEXTS  = /^(등록|수정|삭제|저장|추가|입력|확인|기준 등록|행 추가|항목 추가|연결|업로드|import|완료|승인)$/;
    const READ_TEXTS   = /^(조회|검색|닫기|취소|인쇄|내보내기|확인|필터|새로고침|미리보기|전체보기|이동|선택|복사)$/;

    function _isWriteButton(btn) {
        const onclick = btn.getAttribute('onclick') || '';
        const text    = (btn.textContent || '').replace(/\s+/g, ' ').trim();

        if (READ_PATTERNS.some(p => p.test(onclick))) return false;
        if (READ_TEXTS.test(text)) return false;
        if (WRITE_PATTERNS.some(p => p.test(onclick))) return true;
        if (WRITE_TEXTS.test(text)) return true;
        return false;
    }

    function _setupInterceptor() {
        /* 쓰기 제한 비활성화 — 테스트 중 전체 허용 */
        /* 관리/설정 페이지 진입은 router.js에서 checkSettingsAuth()로 별도 처리 */
    }

    /* ── 설정 페이지 인증 ─────────────────────────────────────── */
    /* 관리/설정 페이지는 로그인 필요. admin은 항상 허용, 그 외 역할은
       역할별 접근 권한 화면에서 '관리/설정' 접근이 켜져 있어야 들어갈 수 있다.
       (예전엔 admin만 무조건 통과시키고 나머지는 권한 설정과 무관하게 항상 막았음 —
       역할별 접근 권한 화면에서 '관리/설정' 접근을 켜도 실제로는 반영되지 않던 버그) */
    function _passesSettingsAuth(user) {
        return !!user && (_hasRole(user, 'admin') || isPageAccessGranted(_roleKeys(user), 'settings'));
    }
    function checkSettingsAuth(onPass) {
        const user = getCurrentUser();
        if (_passesSettingsAuth(user)) { onPass(); return; }
        // 이미 로그인은 되어 있는데 권한만 없는 경우, 안내 없이 로그인 모달부터 띄우면
        // "이미 로그인했는데 왜 또 로그인하라는 건지" 헷갈리고, 취소하면 아무 반응도 없어
        // 클릭이 안 먹는 것처럼 보인다(사출 LOT 오류 토스트 "클릭하여 수정"이 이 경로였다).
        // 로그인 안 된 경우에만 로그인 모달을 띄우고, 이미 로그인된 경우는 바로 권한 부족을 알린다.
        // 계정 전환이 필요하면 topbar의 로그아웃으로 하면 된다.
        if (user) {
            UIUtils.toast('설정 페이지 접근 권한이 없습니다. 관리자에게 문의하세요.', 'warning');
            return;
        }
        showLoginModal(function() {
            const u = getCurrentUser();
            if (_passesSettingsAuth(u)) { onPass(); }
            else { UIUtils.toast('설정 페이지 접근 권한이 없습니다. 관리자에게 문의하세요.', 'warning'); }
        });
    }

    /* 진짜 admin 계정만 통과시키는 인증 게이트.
       일부 모듈(사출/도료 수입검사 "관리자 인증 후 삭제")이 이 용도로 checkSettingsAuth를
       빌려 쓰고 있었는데, checkSettingsAuth가 '관리/설정 접근 권한'까지 허용하도록 바뀌면서
       그 삭제 기능도 덩달아 admin이 아닌 역할(예: 생산관리자)에게 뚫릴 뻔했다.
       "관리자 인증"이 필요한 곳은 이 함수를 쓰도록 분리한다. */
    function requireAdminAuth(onPass) {
        const user = getCurrentUser();
        if (user && _hasRole(user, 'admin')) { onPass(); return; }
        showLoginModal(function() {
            const u = getCurrentUser();
            if (u && _hasRole(u, 'admin')) { onPass(); }
            else { UIUtils.toast('관리자 계정으로 로그인해야 합니다.', 'warning'); }
        });
    }

    /* ── body 쓰기 모드 CSS 클래스 ──────────────────────────── */
    function _applyWriteMode() {
        if (canWrite()) {
            document.body.classList.remove('mes-readonly');
        } else {
            document.body.classList.add('mes-readonly');
        }
    }

    /* ── topbar 사용자 배지 ──────────────────────────────────── */
    function _updateTopbar() {
        const badge = document.getElementById('topbarUserBadge');
        if (!badge) return;
        const user = getCurrentUser();
        const roleKeys = _roleKeys(user);
        const role = ROLES.find(r => r.key === (roleKeys[0] || ''));
        if (user) {
            const unreadCount = getUnreadInboxCount(user);
            const fullUser = _getUsers().find(u => u.id === user.id);
            const photo = fullUser && fullUser.photo ? fullUser.photo : null;
            const avatarHtml = photo
                ? `<img src="${photo}" style="width:32px;height:32px;border-radius:50%;object-fit:cover;flex-shrink:0;border:2px solid var(--border-color);">`
                : `<div class="topbar-user-icon"><span class="material-symbols-outlined" style="font-size:20px;">person</span></div>`;

            badge.innerHTML = `
                ${avatarHtml}
                <div style="line-height:1.3;margin:0 6px;white-space:nowrap;">
                    <div style="font-size:12px;font-weight:700;color:var(--text-primary);">${user.displayName}</div>
                    <div style="font-size:10px;color:${role ? role.color : 'var(--text-muted)'};">${_esc(_roleLabels(user))}</div>
                </div>
                <button onclick="AuthModule.openInboxModal()" title="수신함"
                    style="position:relative;background:none;border:none;cursor:pointer;padding:3px;color:var(--text-muted);display:flex;align-items:center;flex-shrink:0;">
                    <span class="material-symbols-outlined" style="font-size:18px;">mail</span>
                    ${unreadCount ? `<span style="position:absolute;right:-2px;top:-2px;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:#2563eb;color:#fff;font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;">${unreadCount > 99 ? '99+' : unreadCount}</span>` : ''}
                </button>
                <button onclick="AuthModule.logout()" title="로그아웃"
                    style="background:none;border:none;cursor:pointer;padding:3px;color:var(--text-muted);display:flex;align-items:center;flex-shrink:0;">
                    <span class="material-symbols-outlined" style="font-size:18px;">logout</span>
                </button>`;
            if (typeof Router !== 'undefined' && typeof Router.refreshTopbarPermissions === 'function') {
                Router.refreshTopbarPermissions();
            }
        } else {
            badge.innerHTML = `
                <button onclick="AuthModule.showLoginModal()" title="로그인"
                    style="background:none;border:1px solid var(--border-color);border-radius:6px;cursor:pointer;padding:4px 10px;display:flex;align-items:center;gap:4px;color:var(--text-secondary);font-size:12px;">
                    <span class="material-symbols-outlined" style="font-size:16px;">login</span> 로그인
                </button>`;
        }
    }

    /* "수정" 권한을 모든 화면에 적용하면서(edit-guard.js) 한 번만 실행: 그동안 "입력"만으로 수정·삭제하던
       화면은 "수정"도 켜서 기존 동작을 유지한다. 이후에 끈 "수정"은 되돌리지 않는다.
       저장에 실패하면 완료 표시를 남기지 않아 다음 실행 때 다시 시도한다. */
    const EDIT_GRANT_KEY = 'auth_edit_from_write_v1';
    async function _grantEditWhereWriteOnce() {
        try {
            if (await Storage.getConfigValue(EDIT_GRANT_KEY)) return;
            // 캐시가 아니라 서버에 저장된 값을 기준으로 한다 (못 읽었을 때 기본값으로 덮어쓰지 않도록)
            const saved = await Storage.getConfigValue(AUTH_PERMS_CONFIG_KEY);
            if (!saved || typeof saved !== 'object') return;
            const perms = _migratePerms(JSON.parse(JSON.stringify(saved)));
            Object.keys(perms).forEach(roleKey => {
                const rp = perms[roleKey];
                if (!rp || Array.isArray(rp) || !Array.isArray(rp.write)) return;
                rp.adjust = [...new Set([...(rp.adjust || []), ...rp.write])];
            });
            await Storage.setConfigValue(AUTH_PERMS_CONFIG_KEY, perms);
            _permissionsCache = perms;
            await _writePersistedJson(PERMS_KEY, perms);
            await Storage.setConfigValue(EDIT_GRANT_KEY, true);
        } catch (e) {
            console.warn('[AuthModule] 수정 권한 1회 보정 실패 — 다음 실행 때 다시 시도:', e);
        }
    }

    /* 저장된 권한에 CHILD_PAGE_GRANTS 를 한 번만 반영한다. 매번 확장하면 관리/설정에서
       끈 권한이 되살아나므로, 반영한 뒤에는 플래그를 남기고 다시 실행하지 않는다.
       저장에 실패하면 플래그를 남기지 않아 다음 실행 때 다시 시도한다. */
    const CHILD_PAGE_GRANT_KEY = 'auth_child_pages_v1';
    async function _grantChildPagesOnce() {
        try {
            if (await Storage.getConfigValue(CHILD_PAGE_GRANT_KEY)) return;
            // 캐시가 아니라 서버에 저장된 값을 기준으로 한다 (못 읽었을 때 기본값으로 덮어쓰지 않도록)
            const saved = await Storage.getConfigValue(AUTH_PERMS_CONFIG_KEY);
            if (!saved || typeof saved !== 'object') return;
            const perms = _grantChildPages(_migratePerms(JSON.parse(JSON.stringify(saved))));
            await Storage.setConfigValue(AUTH_PERMS_CONFIG_KEY, perms);
            _permissionsCache = perms;
            await _writePersistedJson(PERMS_KEY, perms);
            await Storage.setConfigValue(CHILD_PAGE_GRANT_KEY, true);
        } catch (e) {
            console.warn('[AuthModule] 새 화면 권한 1회 이전 실패 — 다음 실행 때 다시 시도:', e);
        }
    }

    async function init() {
        await _loadAuthStateFromServer();
        await _fixShippingWritePermsOnce();
        await _splitProdQualityTabPermsOnce();
        await _grantEditWhereWriteOnce();
        await _grantChildPagesOnce();
        await ensureAdminUser();
        await ensureProdNotifyRecipients();
        await ensureIncomingInspNotifyRecipients();
        await ensureIncomingInspNotifyInterval();
        _setupInterceptor();
        _applyWriteMode();
        _updateTopbar();
        showUnreadInboxPopup();
        startIncomingInspNotifyWatch();
    }

    /** 생산 관련 통보자(계획 미달·수량 보정·특채 등). 한 번 저장하면 다음에도 미리 선택. */
    async function ensureProdNotifyRecipients(forceReload) {
        if (_prodNotifyLoaded && !forceReload) return _prodNotifyIds.slice();
        try {
            const raw = (typeof Storage !== 'undefined' && Storage.getConfigValue)
                ? await Storage.getConfigValue(PROD_NOTIFY_RECIPIENTS_KEY)
                : null;
            _prodNotifyIds = Array.isArray(raw)
                ? [...new Set(raw.map(function (id) { return String(id || '').trim(); }).filter(Boolean))]
                : [];
        } catch (e) {
            _prodNotifyIds = [];
        }
        _prodNotifyLoaded = true;
        return _prodNotifyIds.slice();
    }

    function getProdNotifyRecipientIds() {
        return Array.isArray(_prodNotifyIds) ? _prodNotifyIds.slice() : [];
    }

    async function saveProdNotifyRecipients(ids) {
        _prodNotifyIds = [...new Set((Array.isArray(ids) ? ids : []).filter(function (v) { return v !== SLACK_CHANNEL_ID; })
            .map(function (id) { return String(id || '').trim(); })
            .filter(Boolean))];
        _prodNotifyLoaded = true;
        if (typeof Storage !== 'undefined' && Storage.setConfigValue) {
            try {
                await Storage.setConfigValue(PROD_NOTIFY_RECIPIENTS_KEY, _prodNotifyIds);
            } catch (e) {
                console.warn('[AuthModule] 생산 통보자 저장 실패:', e);
            }
        }
        return _prodNotifyIds.slice();
    }

    function _incomingInspKind(kind) {
        if (kind === 'paint') return 'paint';
        if (kind === 'site_return') return 'site_return';
        if (kind === 'site_inbound_b') return 'site_inbound_b';
        if (kind === 'site_inbound_a' || kind === 'site_inbound') return 'site_inbound_a';
        if (kind === 'paint_insp') return 'paint_insp';
        if (kind === 'insp_waiting') return 'insp_waiting';
        if (kind === 'missing_inbound_b') return 'missing_inbound_b';
        if (kind === 'missing_inbound_a') return 'missing_inbound_a';
        if (kind === 'unentered_work_b') return 'unentered_work_b';
        if (kind === 'unentered_work_a' || kind === 'unentered_work') return 'unentered_work_a';
        if (kind === 'overdue_inbound_b') return 'overdue_inbound_b';
        if (kind === 'overdue_inbound_a' || kind === 'overdue_inbound') return 'overdue_inbound_a';
        if (kind === 'laser_inbound') return 'laser_inbound';
        if (kind === 'laser_jig' || kind === 'laser_jig_life') return 'laser_jig';
        if (kind === 'paint_out') return 'paint_out';
        if (kind === 'paint_concession') return 'paint_concession';
        if (kind === 'paint_concession_req') return 'paint_concession_req';
        if (kind === 'paint_mix_b') return 'paint_mix_b';
        if (kind === 'paint_mix_a' || kind === 'paint_mix' || kind === 'paint_mix_missing') return 'paint_mix_a';
        if (kind === 'quality_cs' || kind === 'pq_data' || kind === 'prod_quality') return 'quality_cs';
        if (kind === 'rework_inbound') return 'rework_inbound';
        if (kind === 'ship_standby') return 'ship_standby';
        return 'injection';
    }

    function _incomingInspKindLabel(kind) {
        const key = _incomingInspKind(kind);
        if (key === 'paint') return '도료 수입검사';
        if (key === 'site_return') return '도장현장 반납 입고 확인';
        if (key === 'site_inbound_b') return '금일 현장 사출 입고 (도장-B)';
        if (key === 'site_inbound_a') return '금일 현장 사출 입고 (도장-A)';
        if (key === 'paint_insp') return '외관 검사 완료';
        if (key === 'insp_waiting') return '외관 검사 대기품';
        if (key === 'missing_inbound_b') return '소재 입고 필요 (도장-B)';
        if (key === 'missing_inbound_a') return '소재 입고 필요 (도장-A)';
        if (key === 'unentered_work_b') return '실적 미입력 계획 (도장-B)';
        if (key === 'unentered_work_a') return '실적 미입력 계획 (도장-A)';
        if (key === 'overdue_inbound_b') return '이전 날짜 미입고 대기 (도장-B)';
        if (key === 'overdue_inbound_a') return '이전 날짜 미입고 대기 (도장-A)';
        if (key === 'laser_inbound') return '레이져 입고 확인 대기';
        if (key === 'laser_jig') return '도장 지그 조치 (레이져 품목)';
        if (key === 'paint_out') return '도료 창고 출고';
        if (key === 'paint_concession') return '만료 도료 특채 승인';
        if (key === 'paint_concession_req') return '만료 도료 특채 승인 요청';
        if (key === 'paint_mix_b') return '도료 사용 미등록 (도장-B)';
        if (key === 'paint_mix_a') return '도료 사용 미등록 (도장-A)';
        if (key === 'quality_cs') return '초중종물 DATA 미입력';
        if (key === 'rework_inbound') return '잔여 재공품 입고 보고 (생산관리자)';
        if (key === 'ship_standby') return '출하검사 대기';
        return '사출 수입검사';
    }

    function _incomingInspKindHint(kind) {
        const key = _incomingInspKind(kind);
        let text = '수입검사 등록 시 쪽지를 받을 사용자를 지정합니다.';
        if (key === 'site_return') {
            text = '도장현장에서 사출 소재를 반납하면 지정한 사용자에게 알림이 갑니다.';
        } else if (key === 'site_inbound_a' || key === 'site_inbound_b') {
            const line = key === 'site_inbound_b' ? '도장-B' : '도장-A';
            text = '사출 창고에서 ' + line + ' 현장으로 생산출고되면 지정한 사용자에게 알림이 갑니다. 도장-A / 도장-B 수신자는 따로 지정합니다.';
        } else if (key === 'paint_insp') {
            text = '외관 검사(부분검사 포함)를 등록하면 지정한 사용자에게 알림이 갑니다.';
        } else if (key === 'insp_waiting') {
            text = '도장 작업 실적이 등록되어 외관 검사 대기품에 오르면 지정한 사용자에게 알림이 갑니다. 레이저 대기로 바로 넘어가는 품목은 제외됩니다.';
        } else if (key === 'missing_inbound_a' || key === 'missing_inbound_b') {
            const line = key === 'missing_inbound_b' ? '도장-B' : '도장-A';
            text = line + ' 생산계획이 시작됐는데 현장 사출 입고 확인이 없으면 지정한 사용자에게 알림이 갑니다. 도장-A / 도장-B 수신자는 따로 지정합니다.';
        } else if (key === 'unentered_work_a' || key === 'unentered_work_b') {
            const line = key === 'unentered_work_b' ? '도장-B' : '도장-A';
            text = '하루 이상 지난 ' + line + ' 계획 중 도장 작업실적이 없으면 지정한 사용자에게 알림이 갑니다. 소재 입고가 없는 건도 함께 포함됩니다. 도장-A / 도장-B 수신자는 따로 지정합니다.';
        } else if (key === 'overdue_inbound_a' || key === 'overdue_inbound_b') {
            const line = key === 'overdue_inbound_b' ? '도장-B' : '도장-A';
            text = '어제 이전 출고 중 ' + line + ' 현장 입고 확인이 없으면 지정한 사용자에게 알림이 갑니다. 도장-A / 도장-B 수신자는 따로 지정합니다.';
        } else if (key === 'laser_inbound') {
            text = '도장 실적 또는 사출→레이져 직행 출고가 「입고 확인 대기」에 오르면 지정한 사용자에게 알림이 갑니다.';
        } else if (key === 'ship_standby') {
            text = '도장 검사·레이져 검사 등록 등으로 「출하검사 대기」에 품목이 오르면 지정한 사용자에게 알림이 갑니다. 반복 알림은 출하검사를 등록할 때까지 이어집니다.';
        } else if (key === 'laser_jig') {
            text = '레이져 공정 품목에 쓰는 도장 지그가 수명 90%에 도달하거나 초과하면 지정한 사용자에게 알림이 갑니다. 도장 지그 수명관리의 「조치 필요」와 같습니다.';
        } else if (key === 'paint_out') {
            text = '도료 창고에서 출고 완료하면 지정한 사용자에게 알림이 갑니다.';
        } else if (key === 'paint_concession_req') {
            text = '유효기한이 만료된 도료 LOT의 특채(조건부 사용) 승인 요청이 등록되면 승인자인 생산관리자 역할 전체와, 여기서 지정한 품질 담당자에게 알림이 갑니다. 품질 담당자를 지정하지 않으면 품질 관리자 역할 전체에게 갑니다.';
        } else if (key === 'paint_concession') {
            text = '유효기한이 만료된 도료 LOT을 특채(조건부 사용) 승인하면 지정한 사용자에게 알림이 갑니다. 특채 사용 기한·사용 조건·품질 확인 내용이 함께 전달됩니다.';
        } else if (key === 'paint_mix_a' || key === 'paint_mix_b') {
            const line = key === 'paint_mix_b' ? '도장-B' : '도장-A';
            text = line + ' 도장 작업 실적이 등록되면 도료사용등록이 필요한 건으로 지정한 사용자에게 알림이 갑니다. 도장-A / 도장-B 수신자는 따로 지정합니다.';
        } else if (key === 'quality_cs') {
            text = '어제 이전 작업 중 초중종물 DATA가 없으면 지정한 사용자에게 알림이 갑니다. 당일 건은 알림하지 않습니다.';
        } else if (key === 'paint') {
            text = '도료 수입검사 등록 시 쪽지를 받을 사용자를 지정합니다.';
        } else if (key === 'rework_inbound') {
            return '잔여 재공품이 입고(수기 등록·현장 반납·레이져 대기 이관·외관검사 적립)되면 지정한 사용자에게 쪽지로 보고됩니다. 아무도 지정하지 않으면 생산관리자 역할 전체에게 갑니다. 이 화면은 관리자만 볼 수 있습니다.';
        }
        return text + ' 알림 주기는 이 화면에서 지정합니다. 첫 알림은 쪽지이고, 같은 건의 반복은 텔레그램만 갑니다. 이 화면은 관리자만 볼 수 있습니다.';
    }

    function missingInboundNotifyKindForLine(line) {
        const s = String(line || '').trim();
        if (s === '도장-B' || s === '도장(B)') return 'missing_inbound_b';
        if (s === '도장-A' || s === '도장(A)') return 'missing_inbound_a';
        return '';
    }

    function siteInboundNotifyKindForLine(line) {
        const s = String(line || '').trim();
        if (s === '도장-B' || s === '도장(B)') return 'site_inbound_b';
        if (s === '도장-A' || s === '도장(A)') return 'site_inbound_a';
        return '';
    }

    function paintMixNotifyKindForLine(line) {
        const s = String(line || '').trim();
        if (s === '도장-B' || s === '도장(B)') return 'paint_mix_b';
        if (s === '도장-A' || s === '도장(A)') return 'paint_mix_a';
        return '';
    }

    function unenteredWorkNotifyKindForLine(line) {
        const s = String(line || '').trim();
        if (s === '도장-B' || s === '도장(B)') return 'unentered_work_b';
        if (s === '도장-A' || s === '도장(A)') return 'unentered_work_a';
        return '';
    }

    function overdueInboundNotifyKindForLine(line) {
        const s = String(line || '').trim();
        if (s === '도장-B' || s === '도장(B)') return 'overdue_inbound_b';
        if (s === '도장-A' || s === '도장(A)') return 'overdue_inbound_a';
        return '';
    }

    function _snapshotIncomingInspNotify() {
        const src = _incomingInspNotify && typeof _incomingInspNotify === 'object' ? _incomingInspNotify : {};
        const out = _emptyIncomingInspNotify();
        INCOMING_INSP_NOTIFY_KEYS.forEach(function (k) {
            out[k] = Array.isArray(src[k]) ? src[k].slice() : [];
        });
        return out;
    }

    function _normalizeIncomingInspIdList(raw) {
        return [...new Set((Array.isArray(raw) ? raw : [])
            .map(function (id) { return String(id || '').trim(); })
            .filter(Boolean))];
    }

    function _normalizeIncomingInspNotify(raw) {
        if (Array.isArray(raw)) {
            const ids = _normalizeIncomingInspIdList(raw);
            const o = _emptyIncomingInspNotify();
            o.injection = ids.slice();
            o.paint = ids.slice();
            return o;
        }
        const src = raw && typeof raw === 'object' ? raw : {};
        const o = _emptyIncomingInspNotify();
        INCOMING_INSP_NOTIFY_KEYS.forEach(function (k) {
            o[k] = _normalizeIncomingInspIdList(src[k]);
        });
        return o;
    }

    async function ensureIncomingInspNotifyRecipients(forceReload) {
        if (_incomingInspNotifyLoaded && !forceReload) {
            return _snapshotIncomingInspNotify();
        }
        try {
            const raw = (typeof Storage !== 'undefined' && Storage.getConfigValue)
                ? await Storage.getConfigValue(INCOMING_INSP_NOTIFY_KEY)
                : null;
            _incomingInspNotify = _normalizeIncomingInspNotify(raw);
        } catch (e) {
            _incomingInspNotify = _emptyIncomingInspNotify();
        }
        _incomingInspNotifyLoaded = true;
        return _snapshotIncomingInspNotify();
    }

    function getIncomingInspNotifyRecipientIds(kind) {
        const key = _incomingInspKind(kind);
        const ids = (_incomingInspNotify && _incomingInspNotify[key]) || [];
        return Array.isArray(ids) ? ids.slice() : [];
    }

    async function saveIncomingInspNotifyRecipients(kind, ids) {
        const key = _incomingInspKind(kind);
        _incomingInspNotify = _normalizeIncomingInspNotify(_incomingInspNotify);
        _incomingInspNotify[key] = _normalizeIncomingInspIdList(ids);
        _incomingInspNotifyLoaded = true;
        if (typeof Storage !== 'undefined' && Storage.setConfigValue) {
            try {
                await Storage.setConfigValue(INCOMING_INSP_NOTIFY_KEY, _snapshotIncomingInspNotify());
            } catch (e) {
                console.warn('[AuthModule] 수입검사 알림 수신자 저장 실패:', e);
            }
        }
        return getIncomingInspNotifyRecipientIds(key);
    }

    function _incomingInspKindSupportsInterval(kind) {
        if (_incomingInspKind(kind) === 'rework_inbound') return false; // 입고 즉시 1회 보고 — 반복 주기 없음
        return INCOMING_INSP_NOTIFY_KEYS.indexOf(_incomingInspKind(kind)) >= 0;
    }

    function _clampNotifyMinutes(rawMinutes, rawHours) {
        let m = Number(rawMinutes);
        if (!isFinite(m) || m <= 0) {
            const h = Number(rawHours);
            if (isFinite(h) && h > 0) m = h * 60;
            else m = 15;
        }
        return Math.min(60, Math.max(5, Math.round(m)));
    }

    // 당일 건 알림 제외 — 기본 체크는 '미등록' 류(당일은 아직 등록할 시간이 남음)만.
    // 금일 현장 입고처럼 당일 건 자체를 알리는 알림에 기본으로 켜면 알림이 아예 안 간다.
    const EXCLUDE_TODAY_DEFAULT_KEYS = ['paint_mix_a', 'paint_mix_b'];

    function _normalizeIncomingInspInterval(raw, kind) {
        const src = raw && typeof raw === 'object' ? raw : {};
        const excludeToday = typeof src.excludeToday === 'boolean'
            ? src.excludeToday
            : EXCLUDE_TODAY_DEFAULT_KEYS.indexOf(_incomingInspKind(kind)) >= 0;
        let mode = String(src.mode || '').trim();
        // 기본값은 '알림 발생 시 1회'. 반복 발송은 명시적으로 고른 경우에만 한다 —
        // 기본이 반복이면 설정을 건드린 적 없는 알림까지 텔레그램을 계속 보낸다.
        if (mode !== 'interval' && mode !== 'daily') {
            mode = 'once';
        }
        const minutes = _clampNotifyMinutes(src.minutes, src.hours);
        return { mode: mode, minutes: minutes, hours: minutes, excludeToday: excludeToday };
    }

    function _emptyIncomingInspInterval() {
        const o = {};
        INCOMING_INSP_NOTIFY_KEYS.forEach(function (k) {
            o[k] = _normalizeIncomingInspInterval(null, k);
        });
        return o;
    }

    function _normalizeIncomingInspIntervalMap(raw) {
        const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        const o = _emptyIncomingInspInterval();
        INCOMING_INSP_NOTIFY_KEYS.forEach(function (k) {
            o[k] = _normalizeIncomingInspInterval(src[k], k);
        });
        return o;
    }

    function _snapshotIncomingInspInterval() {
        return _normalizeIncomingInspIntervalMap(_incomingInspNotifyInterval);
    }

    async function ensureIncomingInspNotifyInterval(forceReload) {
        if (_incomingInspNotifyIntervalLoaded && !forceReload) {
            return _snapshotIncomingInspInterval();
        }
        try {
            const raw = (typeof Storage !== 'undefined' && Storage.getConfigValue)
                ? await Storage.getConfigValue(INCOMING_INSP_NOTIFY_INTERVAL_KEY)
                : null;
            _incomingInspNotifyInterval = _normalizeIncomingInspIntervalMap(raw);
        } catch (e) {
            _incomingInspNotifyInterval = _emptyIncomingInspInterval();
        }
        _incomingInspNotifyIntervalLoaded = true;
        return _snapshotIncomingInspInterval();
    }

    function getIncomingInspNotifyInterval(kind) {
        const key = _incomingInspKind(kind);
        if (!_incomingInspKindSupportsInterval(key)) return null;
        const src = _incomingInspNotifyInterval && _incomingInspNotifyInterval[key];
        return _normalizeIncomingInspInterval(src, key);
    }

    async function saveIncomingInspNotifyInterval(kind, interval) {
        const key = _incomingInspKind(kind);
        if (!_incomingInspKindSupportsInterval(key)) return null;
        _incomingInspNotifyInterval = _normalizeIncomingInspIntervalMap(_incomingInspNotifyInterval);
        _incomingInspNotifyInterval[key] = _normalizeIncomingInspInterval(interval, key);
        _incomingInspNotifyIntervalLoaded = true;
        if (typeof Storage !== 'undefined' && Storage.setConfigValue) {
            try {
                await Storage.setConfigValue(INCOMING_INSP_NOTIFY_INTERVAL_KEY, _snapshotIncomingInspInterval());
            } catch (e) {
                console.warn('[AuthModule] 알림 주기 저장 실패:', e);
            }
        }
        return getIncomingInspNotifyInterval(key);
    }

    function incomingInspNotifyIntervalLabel(interval) {
        const iv = _normalizeIncomingInspInterval(interval);
        const suffix = iv.excludeToday ? ' (당일 제외)' : '';
        if (iv.mode === 'once') return '알림 발생 시 1회' + suffix;
        if (iv.mode === 'daily') return '해소될 때까지 1일 1회' + suffix;
        return '해소될 때까지 매 ' + iv.minutes + '분' + suffix;
    }

    function _parseNotifySentAt(raw) {
        const s = String(raw || '').trim();
        if (!s) return null;
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
            const d = new Date(s + 'T00:00:00');
            return isNaN(d.getTime()) ? null : d;
        }
        const n = Number(s);
        if (String(n) === s && isFinite(n) && n > 0) {
            const d = new Date(n);
            return isNaN(d.getTime()) ? null : d;
        }
        const d = new Date(s);
        return isNaN(d.getTime()) ? null : d;
    }

    function shouldRepeatIncomingInspNotify(kind, lastSentAt, now) {
        if (!_incomingInspKindSupportsInterval(kind)) return !lastSentAt;
        const iv = getIncomingInspNotifyInterval(kind) || _normalizeIncomingInspInterval(null);
        const at = now instanceof Date ? now : new Date();
        const last = _parseNotifySentAt(lastSentAt);
        if (!last) return true;
        if (iv.mode === 'once') return false;
        if (iv.mode === 'daily') {
            // 날짜(로컬)가 바뀌었으면 발송 — 마지막 발송 뒤 24시간이 아니라 '오늘 아직 안 보냈는지' 기준
            const ymd = function (d) { return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };
            return ymd(at) !== ymd(last);
        }
        return (at.getTime() - last.getTime()) >= (iv.minutes * 60000);
    }

    function collectIncomingInspNotifyInterval(kind) {
        const safe = _incomingInspKind(kind);
        const modeEl = document.querySelector('input[name="incoming-insp-interval-mode-' + safe + '"]:checked');
        const minutesEl = document.getElementById('incoming-insp-interval-minutes-' + safe)
            || document.getElementById('incoming-insp-interval-hours-' + safe);
        let mode = modeEl ? modeEl.value : 'once';
        if (mode !== 'interval' && mode !== 'daily') mode = 'once';
        const excludeTodayEl = document.getElementById('incoming-insp-exclude-today-' + safe);
        return _normalizeIncomingInspInterval({
            mode: mode,
            minutes: minutesEl ? minutesEl.value : 15,
            excludeToday: excludeTodayEl ? !!excludeTodayEl.checked : undefined
        }, safe);
    }

    function toggleIncomingInspIntervalHours(kind, enable) {
        const safe = _incomingInspKind(kind);
        const el = document.getElementById('incoming-insp-interval-minutes-' + safe)
            || document.getElementById('incoming-insp-interval-hours-' + safe);
        if (el) el.disabled = !enable;
    }

    function buildIncomingInspNotifyIntervalHtml(kind) {
        const safe = _incomingInspKind(kind);
        if (!_incomingInspKindSupportsInterval(safe)) return '';
        const iv = getIncomingInspNotifyInterval(safe) || _normalizeIncomingInspInterval(null, safe);
        const name = 'incoming-insp-interval-mode-' + safe;
        const minutesId = 'incoming-insp-interval-minutes-' + safe;
        const radio = function (mode, label, extra) {
            const checked = iv.mode === mode ? ' checked' : '';
            return '<label style="display:flex;align-items:center;gap:8px;padding:6px 0;cursor:pointer;font-size:0.82rem;">' +
                '<input type="radio" name="' + _esc(name) + '" value="' + _esc(mode) + '"' + checked +
                ' onchange="AuthModule.toggleIncomingInspIntervalHours(\'' + safe + '\',' + (mode === 'interval' ? 'true' : 'false') + ')"' +
                ' style="width:15px;height:15px;accent-color:#dc2626;">' +
                '<span>' + label + '</span>' + (extra || '') + '</label>';
        };
        const minutesExtra = '<span style="display:inline-flex;align-items:center;gap:6px;margin-left:4px;">' +
            '<input type="number" class="form-input" id="' + minutesId + '" min="5" max="60" step="5" value="' + iv.minutes + '"' +
            (iv.mode === 'interval' ? '' : ' disabled') +
            ' style="width:64px;padding:3px 6px;font-size:0.82rem;">' +
            '<span style="font-size:0.78rem;color:var(--text-muted);">분 (5~60) 간격 발송</span></span>';
        return '<div style="margin-bottom:12px;padding:10px 12px;border:1px solid rgba(220,38,38,0.25);border-radius:8px;background:#fff;">' +
            '<div style="font-size:0.8rem;font-weight:700;color:#dc2626;margin-bottom:4px;">알림 주기</div>' +
            '<div style="font-size:0.74rem;color:var(--text-muted);margin-bottom:6px;line-height:1.45;">첫 알림은 쪽지입니다. 해소될 때까지 반복(1일 1회·분 간격)할 때는 텔레그램만 보냅니다. MES가 열려 있으면 약 1분마다 주기를 검사합니다.</div>' +
            radio('once', '알림 발생 시 1회 <span style="font-size:0.72rem;color:var(--text-muted);font-weight:400;">(기본)</span>') +
            radio('daily', '해소될 때까지 1일 1회 <span style="font-size:0.72rem;color:var(--text-muted);font-weight:400;">(날짜가 바뀌면 다시 발송)</span>') +
            radio('interval', '해소될 때까지', minutesExtra) +
            '<label style="display:flex;align-items:center;gap:8px;padding:8px 0 2px;margin-top:4px;border-top:1px dashed rgba(220,38,38,0.25);cursor:pointer;font-size:0.82rem;">' +
                '<input type="checkbox" id="incoming-insp-exclude-today-' + _esc(safe) + '"' + (iv.excludeToday ? ' checked' : '') +
                ' style="width:15px;height:15px;accent-color:#dc2626;">' +
                '<span>당일 건은 알림 제외 <span style="font-size:0.72rem;color:var(--text-muted);font-weight:400;">(날짜가 오늘인 건은 다음 날부터 알림)</span></span>' +
            '</label>' +
            '</div>';
    }

    function collectIncomingInspNotifySelection(checkboxClass) {
        const cls = String(checkboxClass || '').trim();
        if (!cls) return [];
        return Array.from(document.querySelectorAll('.' + cls + ':checked'))
            .map(function (el) { return String(el.value || '').trim(); })
            .filter(Boolean);
    }

    function resolveIncomingInspNotifyRecipientIds(kind, checkboxClass) {
        if (isAdminUser() && checkboxClass) {
            const checks = document.querySelectorAll('.' + checkboxClass);
            if (checks.length) return collectIncomingInspNotifySelection(checkboxClass);
        }
        return getIncomingInspNotifyRecipientIds(kind);
    }

    function toggleIncomingInspNotifyUsers(checkboxClass, forceCheck) {
        const cls = String(checkboxClass || '').trim();
        if (!cls) return;
        const checks = Array.from(document.querySelectorAll('.' + cls + ':not([data-slack-channel])'));
        if (!checks.length) return;
        const shouldCheck = typeof forceCheck === 'boolean'
            ? forceCheck
            : checks.some(function (check) { return !check.checked; });
        checks.forEach(function (check) { check.checked = shouldCheck; });
    }

    /* 알림 대상 선택 목록에 넣는 「Slack 채널(전체)」 항목. cls는 그 화면의 수신자 체크박스 클래스라서
       선택값이 수신자 ID와 함께 수집된다. 「전체 선택」류는 [data-slack-channel]을 빼고 골라야 한다. */
    function slackChannelOptionHtml(cls, checked) {
        return '<label style="grid-column:1/-1;display:flex;align-items:center;gap:8px;padding:6px 9px;border:1px solid rgba(74,21,75,0.35);border-radius:8px;background:#fff;cursor:pointer;">' +
            '<input type="checkbox" data-slack-channel="1" class="' + _esc(cls) + '" value="' + SLACK_CHANNEL_ID + '"' + (checked ? ' checked' : '') +
            ' style="width:14px;height:14px;flex:0 0 auto;accent-color:#4A154B;">' +
            '<span style="font-size:0.8rem;font-weight:700;color:var(--text-primary);white-space:nowrap;">Slack 채널(전체)</span></label>';
    }

    function incomingInspNotifyAdminButtonHtml(kind, opts) {
        if (!isAdminUser()) return '';
        opts = opts || {};
        const safe = _incomingInspKind(kind);
        const btnLabel = String(opts.label || '알림 수신자') + ' 지정';
        return '<button type="button" class="btn btn-outline" title="' + _esc(btnLabel) + '"' +
            ' style="width:26px;height:26px;padding:0;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;"' +
            ' onclick="AuthModule.openIncomingInspNotifyModal(\'' + safe + '\')">' +
            '<span class="material-symbols-outlined" style="font-size:15px;">notifications</span></button>';
    }

    function buildIncomingInspNotifyAdminHtml(kind, checkboxClass, opts) {
        if (!isAdminUser()) return '';
        opts = opts || {};
        const cls = String(checkboxClass || ('incoming-insp-notify-' + _incomingInspKind(kind))).trim();
        const users = _getUsers().filter(function (u) { return u && u.active !== false; });
        const saved = new Set(getIncomingInspNotifyRecipientIds(kind).map(String));
        const roles = _getDynamicRoles ? _getDynamicRoles() : ROLES;
        if (!users.length) {
            return '<div style="margin-top:12px;padding:10px 12px;border:1px dashed rgba(220,38,38,0.3);border-radius:8px;font-size:0.8rem;color:var(--text-muted);">' +
                '선택 가능한 사용자가 없습니다.</div>';
        }
        const grouped = {};
        const leftover = [];
        users.forEach(function (u) {
            const roleKey = String(u.role || '');
            const role = (roles || []).find(function (r) { return r.key === roleKey; });
            const item = {
                id: String(u.id || ''),
                name: String(u.displayName || u.username || u.id || ''),
                roleLabel: role ? role.label : (roleKey || '기타'),
                roleColor: role ? role.color : 'var(--text-muted)'
            };
            if (!item.id) return;
            if (role) {
                if (!grouped[role.key]) grouped[role.key] = { label: item.roleLabel, color: item.roleColor, items: [] };
                grouped[role.key].items.push(item);
            } else leftover.push(item);
        });
        const blocks = (roles || []).filter(function (r) { return grouped[r.key]; }).map(function (r) {
            const g = grouped[r.key];
            return '<div style="display:flex;flex-direction:column;gap:6px;">' +
                '<div style="font-size:0.78rem;font-weight:700;color:' + _esc(g.color) + ';">' + _esc(g.label) + '</div>' +
                '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;">' +
                g.items.map(function (u) {
                    const checked = saved.has(u.id) ? ' checked' : '';
                    return '<label style="display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid rgba(220,38,38,0.2);border-radius:8px;background:#fff;cursor:pointer;">' +
                        '<input type="checkbox" class="' + _esc(cls) + '" value="' + _esc(u.id) + '"' + checked +
                        ' style="width:15px;height:15px;accent-color:#dc2626;">' +
                        '<span style="font-size:0.82rem;font-weight:600;">' + _esc(u.name) + '</span></label>';
                }).join('') +
                '</div></div>';
        }).join('');
        const extra = leftover.length
            ? '<div style="display:flex;flex-direction:column;gap:6px;"><div style="font-size:0.78rem;font-weight:700;color:var(--text-muted);">기타</div>' +
                '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;">' +
                leftover.map(function (u) {
                    const checked = saved.has(u.id) ? ' checked' : '';
                    return '<label style="display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid rgba(220,38,38,0.2);border-radius:8px;background:#fff;cursor:pointer;">' +
                        '<input type="checkbox" class="' + _esc(cls) + '" value="' + _esc(u.id) + '"' + checked +
                        ' style="width:15px;height:15px;accent-color:#dc2626;">' +
                        '<span style="font-size:0.82rem;font-weight:600;">' + _esc(u.name) + '</span></label>';
                }).join('') + '</div></div>'
            : '';
        const recHint = _incomingInspKindSupportsInterval(kind)
            ? '체크한 사용자만 알림을 받습니다. 지정하지 않으면 보내지 않습니다. 반복은 Chat ID가 있는 수신자 텔레그램으로만 갑니다.'
            : '체크한 사용자만 쪽지를 받습니다. 지정하지 않으면 알림을 보내지 않습니다.';
        const channelRow = '<label style="display:flex;align-items:center;gap:8px;padding:7px 9px;margin-bottom:12px;border:1px solid rgba(74,21,75,0.35);border-radius:8px;background:#fff;cursor:pointer;">' +
            '<input type="checkbox" data-slack-channel="1" class="' + _esc(cls) + '" value="' + SLACK_CHANNEL_ID + '"' + (saved.has(SLACK_CHANNEL_ID) ? ' checked' : '') +
            ' style="width:15px;height:15px;flex:0 0 auto;accent-color:#4A154B;">' +
            '<span style="font-size:0.82rem;font-weight:700;white-space:nowrap;">Slack 채널(전체)</span>' +
            '<span style="font-size:0.72rem;color:var(--text-muted);">채널에 1건 게시 (반복 알림은 제외)</span></label>';
        const inner = '<div style="font-size:0.8rem;font-weight:700;color:#dc2626;margin-bottom:8px;">' + _esc(_incomingInspKindLabel(kind)) + ' 알림 수신자</div>' +
            '<div style="font-size:0.76rem;color:var(--text-muted);margin-bottom:10px;">' + recHint + '</div>' +
            channelRow +
            '<div style="display:flex;flex-direction:column;gap:12px;max-height:240px;overflow:auto;">' + blocks + extra + '</div>';
        if (opts.alwaysExpanded) {
            return '<div style="border:1px solid rgba(220,38,38,0.25);border-radius:8px;background:#fff7f7;padding:10px 12px;">' + inner + '</div>';
        }
        return '<details style="margin-top:14px;border:1px dashed rgba(220,38,38,0.4);border-radius:8px;padding:8px 12px;background:#fff7f7;">' +
            '<summary style="cursor:pointer;font-size:0.8rem;font-weight:700;color:#dc2626;">알림 수신자 지정 (관리자만 표시)</summary>' +
            '<div style="margin-top:10px;">' + inner + '</div></details>';
    }

    function openIncomingInspNotifyModal(kind) {
        if (!isAdminUser()) {
            UIUtils.toast('관리자만 수신자를 지정할 수 있습니다.', 'warning');
            return;
        }
        const safe = _incomingInspKind(kind);
        const cls = 'incoming-insp-notify-modal-' + safe;
        const label = _incomingInspKindLabel(safe);
        const open = function () {
            UIUtils.showModal(label + ' 알림 수신자',
                '<p style="font-size:0.85rem;color:var(--text-secondary);margin:0 0 12px;">' +
                _esc(_incomingInspKindHint(safe)) + '</p>' +
                buildIncomingInspNotifyIntervalHtml(safe) +
                buildIncomingInspNotifyAdminHtml(safe, cls, { alwaysExpanded: true }),
                '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>' +
                '<button class="btn btn-primary" onclick="AuthModule.saveIncomingInspNotifyFromForm(\'' + safe + '\',\'' + cls + '\')">저장</button>',
                '720px'
            );
        };
        const load = function () {
            const rec = _incomingInspNotifyLoaded
                ? Promise.resolve()
                : ensureIncomingInspNotifyRecipients();
            const iv = (_incomingInspNotifyIntervalLoaded || !_incomingInspKindSupportsInterval(safe))
                ? Promise.resolve()
                : ensureIncomingInspNotifyInterval();
            Promise.all([rec, iv]).then(open).catch(open);
        };
        load();
    }

    async function saveIncomingInspNotifyFromForm(kind, checkboxClass) {
        if (!isAdminUser()) {
            UIUtils.toast('관리자만 수신자를 지정할 수 있습니다.', 'warning');
            return;
        }
        const ids = collectIncomingInspNotifySelection(checkboxClass);
        await saveIncomingInspNotifyRecipients(kind, ids);
        let intervalNote = '';
        if (_incomingInspKindSupportsInterval(kind)) {
            const interval = collectIncomingInspNotifyInterval(kind);
            await saveIncomingInspNotifyInterval(kind, interval);
            intervalNote = ' · 주기 ' + incomingInspNotifyIntervalLabel(interval);
        }
        UIUtils.closeModal();
        const peopleCount = ids.filter(function (id) { return id !== SLACK_CHANNEL_ID; }).length;
        UIUtils.toast(
            ids.length
                ? ([peopleCount ? '수신자 ' + peopleCount + '명' : '', peopleCount < ids.length ? 'Slack 채널' : '']
                    .filter(Boolean).join(' · ') + '을(를) 저장했습니다.' + intervalNote)
                : '수신자를 비웠습니다. 등록 알림을 보내지 않습니다.',
            'success'
        );
    }

    function persistIncomingInspNotifyIfAdmin(kind, checkboxClass) {
        if (!isAdminUser() || !checkboxClass) return;
        const checks = document.querySelectorAll('.' + checkboxClass);
        if (!checks.length) return;
        saveIncomingInspNotifyRecipients(kind, collectIncomingInspNotifySelection(checkboxClass));
    }

    // force: 다른 PC(같은 알림 감시를 켜 둔 다른 사용자 화면)가 방금 보낸 기록을 반영하려면
    // 캐시를 쓰지 않고 서버 값을 다시 읽어야 한다. 캐시만 쓰면 PC마다 같은 건을 따로 보낸다.
    function _loadKindNotifySent(force) {
        if (_kindNotifySent && !force) return Promise.resolve(_kindNotifySent);
        if (_kindNotifySentLoading) return _kindNotifySentLoading;
        if (typeof Storage === 'undefined' || !Storage.getConfigValue) {
            _kindNotifySent = {};
            return Promise.resolve(_kindNotifySent);
        }
        _kindNotifySentLoading = Promise.resolve(Storage.getConfigValue(KIND_NOTIFY_SENT_KEY))
            .then(function (raw) {
                _kindNotifySent = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
                return _kindNotifySent;
            })
            .catch(function () {
                // 읽기 실패를 '보낸 기록 없음'으로 보면 전부 다시 발송된다 — 직전 기록을 유지한다.
                if (!_kindNotifySent) _kindNotifySent = {};
                return _kindNotifySent;
            })
            .then(function (map) {
                _kindNotifySentLoading = null;
                return map;
            });
        return _kindNotifySentLoading;
    }

    function sendKindNotify(kind, list, opts) {
        opts = opts || {};
        const key = _incomingInspKind(kind);
        const interval = getIncomingInspNotifyInterval(key) || _normalizeIncomingInspInterval(null, key);
        let rows = Array.isArray(list) ? list.filter(Boolean) : [];
        if (interval && interval.excludeToday) {
            // 날짜(date)가 오늘(로컬)인 건은 생략 — 날짜 없는 건은 판단 불가라 그대로 보낸다
            const now = new Date();
            const todayYmd = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
            rows = rows.filter(function (r) {
                return String((r && r.date) || '').slice(0, 10) !== todayYmd;
            });
        }
        if (!rows.length || !key) return;
        const recipients = getIncomingInspNotifyRecipientIds(key);
        if (!recipients.length) return;
        const mode = interval && interval.mode ? interval.mode : 'interval';
        const idOf = typeof opts.idOf === 'function'
            ? opts.idOf
            : function (r) {
                return String((r && (r.id || r.sourceId || r.key)) || '').trim();
            };
        const logLabel = opts.logLabel || _incomingInspKindLabel(key);
        _loadKindNotifySent(true).then(function () {
            const sentMap = _kindNotifySent && typeof _kindNotifySent === 'object' ? _kindNotifySent : {};
            const byKind = (sentMap[key] && typeof sentMap[key] === 'object') ? sentMap[key] : {};
            const due = function (id) {
                return shouldRepeatIncomingInspNotify(key, byKind[id]);
            };
            const fresh = rows.filter(function (r) {
                const id = idOf(r);
                if (!id) return false;
                return due(id);
            });
            if (!fresh.length) return;
            const first = [];
            const repeats = [];
            fresh.forEach(function (r) {
                if (!byKind[idOf(r)]) first.push(r);
                else repeats.push(r);
            });
            const buildBody = function (part) {
                if (typeof opts.buildBody === 'function') return opts.buildBody(part);
                const lines = part.map(opts.formatLine || function () { return ''; }).filter(Boolean);
                return [opts.intro, '', lines.join('\n')].filter(Boolean).join('\n');
            };
            const payloadBase = {
                targetType: 'user',
                targetIds: recipients,
                title: opts.title || _incomingInspKindLabel(key),
                category: key,
                priority: opts.priority || 'high',
                senderName: '시스템'
            };
            const sentIds = [];
            try {
                if (first.length) {
                    const ok = sendInternalMessage(Object.assign({}, payloadBase, { body: buildBody(first) }));
                    if (ok) first.forEach(function (r) { sentIds.push(idOf(r)); });
                }
                if (repeats.length) {
                    const ok = sendTelegramNotify(Object.assign({}, payloadBase, { body: buildBody(repeats) }));
                    if (ok) repeats.forEach(function (r) { sentIds.push(idOf(r)); });
                }
            } catch (e) {
                console.warn('[AuthModule] ' + logLabel + ' 통보 실패:', e);
                return;
            }
            if (!sentIds.length) return;
            const next = sentMap;
            const nextKind = Object.assign({}, byKind);
            const liveIds = {};
            rows.forEach(function (r) {
                const id = idOf(r);
                if (id) liveIds[id] = true;
            });
            Object.keys(nextKind).forEach(function (id) {
                if (liveIds[id]) return;
                const ts = Date.parse(nextKind[id]);
                if (!isFinite(ts) || (Date.now() - ts) > 48 * 3600000) delete nextKind[id];
            });
            const sentAt = new Date().toISOString();
            sentIds.forEach(function (id) {
                if (id) nextKind[id] = sentAt;
            });
            next[key] = nextKind;
            _kindNotifySent = next;
            if (typeof Storage !== 'undefined' && Storage.setConfigValue) {
                Storage.setConfigValue(KIND_NOTIFY_SENT_KEY, next).catch(function (e) {
                    console.warn('[AuthModule] ' + logLabel + ' 통보 기록 저장 실패:', e);
                });
            }
        }).catch(function (e) {
            console.warn('[AuthModule] ' + logLabel + ' 통보 실패:', e);
        });
    }

    function registerNotifyCollector(kind, collectFn) {
        const key = _incomingInspKind(kind);
        if (!key || typeof collectFn !== 'function') return;
        _notifyCollectors[key] = collectFn;
    }

    function _runNotifyCollectors() {
        Object.keys(_notifyCollectors).forEach(function (kind) {
            try {
                if (!getIncomingInspNotifyRecipientIds(kind).length) return;
                const pack = _notifyCollectors[kind]();
                if (!pack || !pack.list || !pack.list.length) return;
                sendKindNotify(kind, pack.list, pack.opts || {});
            } catch (e) {
                console.warn('[AuthModule] 알림 주기 검사 실패:', kind, e);
            }
        });
    }

    function startIncomingInspNotifyWatch() {
        if (_notifyWatchTimer) return;
        _notifyWatchTimer = setInterval(_runNotifyCollectors, 60000);
        setTimeout(_runNotifyCollectors, 8000);
    }

    function shouldPrecheckProdNotify(userId, opts) {
        opts = opts || {};
        const id = String(userId || '').trim();
        if (!id) return false;
        const explicit = Array.isArray(opts.explicitIds)
            ? opts.explicitIds.map(function (v) { return String(v || '').trim(); }).filter(Boolean)
            : [];
        if (explicit.length) return explicit.indexOf(id) >= 0;
        const saved = getProdNotifyRecipientIds();
        if (saved.length) return saved.indexOf(id) >= 0;
        return opts.defaultChecked === true;
    }

    function _normalizeMessageTargetIds(payload) {
        const raw = Array.isArray(payload?.targetIds)
            ? payload.targetIds
            : (payload?.targetId ? [payload.targetId] : []);
        return [...new Set(raw.map(value => String(value || '').trim()).filter(Boolean))];
    }

    function _cloneRecipients(targetType, targetIds) {
        if (targetType === 'all') {
            return [{ type: 'all', id: 'all', label: '전체 사용자' }];
        }
        const ids = Array.isArray(targetIds) ? targetIds : [targetIds];
        if (targetType === 'role') {
            return ids.map(function(targetId) {
                const id = String(targetId || '').trim();
                if (!id) return null;
                return { type: 'role', id: id, label: _roleLabel(id) };
            }).filter(Boolean);
        }
        const users = _getUsers().filter(user => user.active !== false);
        const recipients = ids.map(targetId => {
            if (targetId === SLACK_CHANNEL_ID) {
                return { type: 'channel', id: SLACK_CHANNEL_ID, label: 'Slack 채널(전체)' };
            }
            const user = users.find(row =>
                String(row.id) === String(targetId) ||
                String(row.username) === String(targetId)
            );
            if (!user) return null;
            return {
                type: 'user',
                id: String(user.id),
                label: String(user.displayName || user.username || user.id || ''),
                role: String(user.role || ''),
                roles: _roleKeys(user)
            };
        }).filter(Boolean);
        return recipients;
    }

    function sendInternalMessage(payload) {
        const current = getCurrentUser();
        if (!current) {
            // 시스템 자동 알림은 비로그인 시 조용히 건너뜀 (화면 열 때마다 경고 반복 방지)
            if (payload?.senderName !== '시스템') {
                UIUtils.toast('로그인 후 메시지를 보낼 수 있습니다.', 'warning');
            }
            return false;
        }
        const targetType = String(payload?.targetType || 'user');
        const targetIds = _normalizeMessageTargetIds(payload);
        const title = String(payload?.title || '').trim();
        const body = String(payload?.body || '').trim();
        if (!title || !body) {
            UIUtils.toast('제목과 내용을 입력해 주세요.', 'warning');
            return false;
        }
        if (targetType !== 'all' && !targetIds.length) {
            UIUtils.toast('수신 대상을 선택해 주세요.', 'warning');
            return false;
        }
        const recipients = _cloneRecipients(targetType, targetIds);
        if (targetType !== 'all' && !recipients.length) {
            UIUtils.toast('선택한 수신자를 찾을 수 없습니다.', 'warning');
            return false;
        }
        // 자동 알림(senderName '시스템')은 마침 화면을 켜 둔 로그인 사용자 이름으로 나가면 안 된다.
        const isSystem = payload?.senderName === '시스템';
        const rows = _getMessages();
        rows.push({
            id: _newMessageId(),
            title,
            body,
            category: String(payload?.category || 'general'),
            priority: String(payload?.priority || 'normal'),
            senderId: isSystem ? 'system' : String(current.id || ''),
            senderName: isSystem ? '시스템' : String(current.displayName || current.username || ''),
            recipients,
            sentAt: new Date().toISOString(),
            readBy: []
        });
        _saveMessages(rows);
        _updateTopbar();
        _queueNotifyMirrors(rows[rows.length - 1]);
        return true;
    }

    function sendTelegramNotify(payload) {
        const targetType = String(payload?.targetType || 'user');
        const targetIds = _normalizeMessageTargetIds(payload);
        const title = String(payload?.title || '').trim();
        const body = String(payload?.body || '').trim();
        if (!title || !body) return false;
        if (targetType !== 'all' && !targetIds.length) return false;
        const recipients = _cloneRecipients(targetType, targetIds);
        if (targetType !== 'all' && !recipients.length) return false;
        _flushTelegramMirrors([{
            title: title,
            body: body,
            senderName: String(payload?.senderName || '시스템'),
            recipients: recipients
        }]);
        return true;
    }

    function _renderComposeTargetChecklist(type) {
        const users = _getUsers().filter(user => user.active !== false);
        if (type === 'all') {
            return `
                <label class="form-label">수신 대상</label>
                <div class="form-input" style="display:flex;align-items:center;background:#f8fafc;">전체 사용자</div>
            `;
        }
        if (!users.length) {
            return `
                <label class="form-label">수신 대상</label>
                <div class="form-input" style="display:flex;align-items:center;background:#f8fafc;color:var(--text-muted);">선택 가능한 사용자가 없습니다.</div>
            `;
        }
        const renderOption = (user) => `
            <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border-color);border-radius:8px;background:#fff;cursor:pointer;">
                <input type="checkbox" class="mes-msg-target-check" value="${_esc(user.id)}" style="width:16px;height:16px;">
                <span style="font-size:.9rem;color:var(--text-primary);">${_esc(user.displayName || user.username || user.id)}</span>
                <span style="margin-left:auto;font-size:.72rem;color:var(--text-muted);">${_esc(_roleLabels(user))}</span>
            </label>
        `;
        if (type === 'role') {
            const roleGroups = ROLES.map(role => {
                const members = users.filter(user => _hasRole(user, role.key));
                if (!members.length) return '';
                return `
                    <div style="display:flex;flex-direction:column;gap:8px;">
                        <div style="font-size:.78rem;font-weight:700;color:${role.color || 'var(--text-secondary)'};">${_esc(role.label)}</div>
                        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;">
                            ${members.map(renderOption).join('')}
                        </div>
                    </div>
                `;
            }).filter(Boolean).join('');
            return `
                <label class="form-label">통보 대상</label>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <span style="font-size:.75rem;color:var(--text-muted);">역할별로 필요한 담당자를 여러 명 선택하세요.</span>
                    <button type="button" class="btn btn-outline btn-sm" id="mesMsgToggleChecks" onclick="AuthModule._toggleComposeChecks(true)">전체 선택</button>
                </div>
                <div id="mesMsgTargetChecks" style="display:flex;flex-direction:column;gap:12px;max-height:220px;overflow:auto;padding:2px;">
                    ${roleGroups}
                </div>
            `;
        }
        return `
            <label class="form-label">수신 대상</label>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <span style="font-size:.75rem;color:var(--text-muted);">메시지를 받을 사용자를 여러 명 선택하세요.</span>
                <button type="button" class="btn btn-outline btn-sm" id="mesMsgToggleChecks" onclick="AuthModule._toggleComposeChecks(true)">전체 선택</button>
            </div>
            <div id="mesMsgTargetChecks" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;max-height:220px;overflow:auto;padding:2px;">
                ${users.map(renderOption).join('')}
            </div>
        `;
    }

    function _toggleComposeChecks(forceCheck) {
        const checks = Array.from(document.querySelectorAll('.mes-msg-target-check'));
        if (!checks.length) return;
        const shouldCheck = typeof forceCheck === 'boolean'
            ? forceCheck
            : checks.some(check => !check.checked);
        checks.forEach(check => { check.checked = shouldCheck; });
        const actionButton = document.getElementById('mesMsgToggleChecks');
        if (actionButton) {
            actionButton.textContent = shouldCheck ? '전체 해제' : '전체 선택';
            actionButton.setAttribute('onclick', `AuthModule._toggleComposeChecks(${shouldCheck ? 'false' : 'true'})`);
        }
    }

    function _getComposeTargetIds() {
        return Array.from(document.querySelectorAll('.mes-msg-target-check:checked'))
            .map(check => String(check.value || '').trim())
            .filter(Boolean);
    }

    function openComposeMessageModal() {
        const current = getCurrentUser();
        if (!current) {
            showLoginModal(() => openComposeMessageModal());
            return;
        }
        UIUtils.showModal(
            '쪽지 보내기',
            `<div style="display:flex;flex-direction:column;gap:12px;">
                <div style="display:grid;grid-template-columns:140px 1fr;gap:10px;">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label">수신 방식</label>
                        <select class="form-select" id="mesMsgTargetType" onchange="AuthModule._toggleComposeTarget()">
                            <option value="user">이름 선택</option>
                            <option value="role">역할별 통보</option>
                            <option value="all">전체 공지</option>
                        </select>
                    </div>
                    <div class="form-group" style="margin:0;" id="mesMsgTargetWrap"></div>
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">제목</label>
                    <input class="form-input" id="mesMsgTitle" placeholder="예: 결재 확인 요청">
                </div>
                <div class="form-group" style="margin:0;">
                    <label class="form-label">내용</label>
                    <textarea class="form-textarea" id="mesMsgBody" rows="8" placeholder="전달할 내용을 입력해 주세요."></textarea>
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="AuthModule._submitComposeMessage()">보내기</button>`
        );
        setTimeout(() => {
            _toggleComposeTarget();
            document.getElementById('mesMsgTitle')?.focus();
        }, 30);
    }

    function _toggleComposeTarget() {
        const type = document.getElementById('mesMsgTargetType')?.value || 'user';
        const wrap = document.getElementById('mesMsgTargetWrap');
        if (!wrap) return;
        wrap.innerHTML = _renderComposeTargetChecklist(type);
        const actionButton = document.getElementById('mesMsgToggleChecks');
        if (actionButton) {
            actionButton.textContent = '전체 선택';
            actionButton.setAttribute('onclick', 'AuthModule._toggleComposeChecks(true)');
        }
    }

    function _submitComposeMessage() {
        const type = document.getElementById('mesMsgTargetType')?.value || 'user';
        const targetIds = type === 'all' ? ['all'] : _getComposeTargetIds();
        const title = document.getElementById('mesMsgTitle')?.value || '';
        const body = document.getElementById('mesMsgBody')?.value || '';
        const ok = sendInternalMessage({ targetType: type, targetIds, title, body });
        if (!ok) return;
        UIUtils.closeModal();
        UIUtils.toast('쪽지를 보냈습니다.', 'success');
        openInboxModal();
    }

    return {
        ROLES,
        ALL_PAGES,
        PAGE_GROUPS,
        TAB_PAGES,
        isTabGranted,
        canAccessTab,
        guardTab,
        setTabPerm,
        clearTabDeny,
        runAsEdit,
        getRoles: _getDynamicRoles,
        saveRoles,
        getUsers:             _getUsers,
        saveUsers:            _saveUsers,
        getPermissions:       _getPermissions,
        savePermissions:      _savePermissions,
        fixShippingWritePermsNow,
        isPageAccessGranted,
        isPageWriteGranted,
        isPageAdjustGranted,
        getCurrentUser,
        canWrite,
        canAccessPage,
        canEnterPage,
        canWritePage,
        canUserWritePage,
        canAdjustPage,
        PAGE_WRITE_POLICY,
        isAdminUser,
        ensureAdminUser,
        doLogin,
        logout,
        showLoginModal,
        checkSettingsAuth,
        requireAdminAuth,
        getUnreadInboxCount,
        getAllMessages,
        refreshMessages,
        sendInternalMessage,
        sendTelegramNotify,
        sendKindNotify,
        registerNotifyCollector,
        startIncomingInspNotifyWatch,
        sendSystemMessage,
        openInboxModal,
        openComposeMessageModal,
        openPageRolePermissionWindow: _openPageRolePermissionWindow,
        markMessageRead,
        showUnreadInboxPopup,
        _toggleComposeChecks,
        _toggleComposeTarget,
        _submitComposeMessage,
        _doLoginModal,
        _updateTopbar,
        updateTopbar: _updateTopbar,
        _applyWriteMode,
        init,
        ensureProdNotifyRecipients,
        getProdNotifyRecipientIds,
        saveProdNotifyRecipients,
        shouldPrecheckProdNotify,
        ensureIncomingInspNotifyRecipients,
        getIncomingInspNotifyRecipientIds,
        SLACK_CHANNEL_ID,
        slackChannelOptionHtml,
        saveIncomingInspNotifyRecipients,
        ensureIncomingInspNotifyInterval,
        getIncomingInspNotifyInterval,
        saveIncomingInspNotifyInterval,
        shouldRepeatIncomingInspNotify,
        incomingInspNotifyIntervalLabel,
        toggleIncomingInspIntervalHours,
        resolveIncomingInspNotifyRecipientIds,
        collectIncomingInspNotifySelection,
        toggleIncomingInspNotifyUsers,
        incomingInspNotifyAdminButtonHtml,
        buildIncomingInspNotifyAdminHtml,
        openIncomingInspNotifyModal,
        saveIncomingInspNotifyFromForm,
        persistIncomingInspNotifyIfAdmin,
        siteInboundNotifyKindForLine,
        missingInboundNotifyKindForLine,
        paintMixNotifyKindForLine,
        unenteredWorkNotifyKindForLine,
        overdueInboundNotifyKindForLine,
    };
})();

window.AuthModule = AuthModule;
