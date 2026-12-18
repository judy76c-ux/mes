/**
 * 메인 앱 초기화
 * 모든 모듈을 라우터에 등록하고 시스템을 부트스트랩
 */

const App = (function() {
    const API_BASE_CONFIG_KEY = 'mes_api_base';
    const API_BASE_LS_KEY = '__mes_api_base__';
    const MIGRATION_FLAGS = {
        CAR_MODEL_UPPERCASE: 'mig_carModelUppercase_done_v1',
        PAINT_PROCESS_ALIAS: 'mig_paintProcessAlias_done_v1',
        LASER_RESIDUAL_PREV_BACKFILL: 'mig_laserResidualPrevBackfill_done_v1',
        ITEM_TYPE_AS_UNIFY: 'mig_itemTypeAsUnify_done_v1'
    };

    function installImeDoneBlurHandler() {
        if (window.__MES_IME_DONE_BLUR_INSTALLED__) return;
        window.__MES_IME_DONE_BLUR_INSTALLED__ = true;

        document.addEventListener('keydown', function(event) {
            if (event.key !== 'Enter') return;
            const target = event.target;
            if (!(target instanceof HTMLElement)) return;
            if (!target.matches('input, textarea')) return;

            const shouldDismiss =
                target.getAttribute('enterkeyhint') === 'done' ||
                target.dataset.imeDismiss === 'true';

            if (!shouldDismiss) return;

            requestAnimationFrame(function() {
                try { target.blur(); } catch (e) {}
            });
        }, true);
    }

    function primeApiBaseOverride() {
        try {
            const saved = localStorage.getItem(API_BASE_LS_KEY);
            if (saved && String(saved).trim()) {
                window.__MES_API_BASE__ = String(saved).trim().replace(/\/$/, '');
                return;
            }
            delete window.__MES_API_BASE__;
            // localStorage 미설정 시 file://·http 등 protocol별 기본 URL을 부트스트랩 전에 확정
            if (typeof ApiClient !== 'undefined' && ApiClient.getBase) {
                const resolved = ApiClient.getBase();
                if (resolved) window.__MES_API_BASE__ = resolved;
            }
        } catch (error) {
            console.warn('[App] API base override preload skipped:', error);
        }
    }

    function showInitialDashboardShell() {
        const contentArea = document.getElementById('contentArea');
        if (!contentArea || contentArea.children.length) return;
        contentArea.innerHTML = `
            <div class="fade-in-up" style="display:flex;flex-direction:column;gap:10px;">
                <div style="padding:18px 20px;border:1px solid var(--border-color);border-radius:10px;background:var(--bg-secondary);color:var(--text-secondary);">
                    화면을 준비하고 있습니다…
                </div>
            </div>`;
    }

    async function init() {
        primeApiBaseOverride();
        installImeDoneBlurHandler();
        console.log('🏭 생산 공정 관리 시스템 (MES) 시작...');
        showInitialDashboardShell();

        try {
            // 1. 스토리지 초기화 (MariaDB API)
            // API 연결만 먼저 확인하고 데이터 목록은 백그라운드에서 채운다.
            await Storage.init({ deferInitialData: true });
            console.log('✅ 스토리지 초기화 완료');

            // 2. 모듈·라우터를 먼저 시작해 대시보드 요약 화면을 즉시 표시한다.
            registerModules();
            Router.registerLazy(
                ['prod-standards', 'prod-conditions', 'paint-mix', 'prod-sub-materials',
                 'prod-quality', 'quality-performance', 'limit-samples', 'prod-spc',
                 'spc-color', 'spc-film', 'spc-gloss', 'prod-equipment'],
                'js/modules/production_mgmt_v91.js?v=415',
                function() {
                    Router.registerModule('prod-standards',
                        (typeof ProdStandardsModule !== 'undefined') ? ProdStandardsModule
                        : { render: function(c) { c.innerHTML = '<div class="empty-state"><h4>제조 관리 표준 모듈 로드 실패</h4></div>'; } });
                    Router.registerModule('prod-conditions',
                        (typeof ProdConditionsModule !== 'undefined') ? ProdConditionsModule
                        : { render: function(c) { c.innerHTML = '<div class="empty-state"><h4>작업조건 관리 모듈 로드 실패</h4></div>'; } });
                    Router.registerModule('paint-mix', PaintMixModule);
                    Router.registerModule('prod-sub-materials', ProdSubMaterialsModule);
                    Router.registerModule('prod-quality', ProdQualityModule);
                    Router.registerModule('quality-performance', QualityPerformanceModule);
                    Router.registerModule('limit-samples', LimitSamplesModule);
                    Router.registerModule('prod-spc', ProdSpcModule);
                    Router.registerModule('spc-color', { render: function(c) { ProdSpcModule.renderCategory(c, 'color'); } });
                    Router.registerModule('spc-film', { render: function(c) { ProdSpcModule.renderCategory(c, 'film'); } });
                    Router.registerModule('spc-gloss', { render: function(c) { ProdSpcModule.renderCategory(c, 'gloss'); } });
                    Router.registerModule('prod-equipment', ProdEquipmentModule);
                }
            );
            // 인증 전에는 대시보드만 직접 표시한다. 정식 라우터는 인증 완료 후 시작해
            // 권한에 따른 메뉴 표시가 잠시 잘못 보이는 것을 막는다.
            // 단, 다른 페이지에서 새로고침(F5)한 경우엔 대시보드를 먼저 그리면
            // 대시보드 → 원래 페이지로 화면이 한 번 튀므로(대시보드 데이터도 쓸데없이 계산),
            // 복원할 페이지가 대시보드일 때만 미리 그리고 그 외엔 로딩 표시만 둔다.
            const _restorePage = (() => {
                try {
                    const q = new URLSearchParams(window.location.search || '');
                    if (q.get('page') || q.get('open')) return q.get('page') || '__intent__';
                    return sessionStorage.getItem('mes_last_page') || 'dashboard';
                } catch (e) { return 'dashboard'; }
            })();
            const _contentArea = document.getElementById('contentArea');
            // index.html 기본값이 대시보드(제목·사이드바 활성)라 새로고침 직후 대시보드로 보이므로,
            // 복원할 페이지가 따로 있으면 활성 메뉴·제목을 먼저 맞춰 둔다.
            if (_restorePage !== 'dashboard' && _restorePage !== '__intent__') {
                const _nav = document.querySelector('.nav-item[data-page="' + _restorePage.replace(/"/g, '') + '"]');
                if (_nav) {
                    document.querySelectorAll('.nav-item.active').forEach(function (n) { n.classList.remove('active'); });
                    _nav.classList.add('active');
                    const _label = _nav.querySelector('.nav-label');
                    const _title = document.getElementById('pageTitle');
                    if (_label && _title) _title.textContent = _label.textContent;
                }
            }
            if (_restorePage === 'dashboard') {
                if (typeof DashboardModule !== 'undefined' && DashboardModule.render) {
                    DashboardModule.render(_contentArea);
                }
            } else if (_contentArea) {
                _contentArea.innerHTML =
                    '<div style="display:flex;align-items:center;justify-content:center;gap:8px;padding:80px 0;color:var(--text-muted);">' +
                    '<span class="material-symbols-outlined" style="animation:spin 1s linear infinite;">progress_activity</span>' +
                    '페이지 불러오는 중...</div>';
            }

            // 화면은 이미 표시한 상태에서 초기 데이터만 완료시킨 뒤
            // 인증·마이그레이션이 빈 캐시를 보지 않도록 순서를 보장한다.
            if (Storage.waitForInitialData) await Storage.waitForInitialData();

            if (typeof DataManager !== 'undefined' && DataManager.init) {
                await DataManager.init();
            }

            // 2. 인증 모듈 초기화 (기본 계정 보장 + 전역 인터셉터 등록)
            await AuthModule.init();

            // 2-1. 기존 차종(carModel) 데이터 대문자 변환 (최초 1회)
            await _runOnceMigration(MIGRATION_FLAGS.CAR_MODEL_UPPERCASE, _migrateCarModelUppercase);

            // 2-2. 제품 제조공정 '도장(A)'/'도장(B)' 오표기 → '도장-A'/'도장-B' 자동 교정
            await _runOnceMigration(MIGRATION_FLAGS.PAINT_PROCESS_ALIAS, _migratePaintProcessAlias);

            // 2-3. 레이저 잔량 원장 소급 정리 — prevResidualQty 미저장으로 기존 잔량이
            // 차감되지 않고 계속 누적되던 과거 작업일지를 역산해 한 번만 보정
            await _runOnceMigration(MIGRATION_FLAGS.LASER_RESIDUAL_PREV_BACKFILL, _migrateLaserResidualPrevBackfill);

            // 2-4. 품목구분 A/S 표기 통일 — 'A/S', 'A/S용', 'AS' 등 저장값을 'A/S품'으로 한 번만 교정
            await _runOnceMigration(MIGRATION_FLAGS.ITEM_TYPE_AS_UNIFY, _migrateItemTypeAs);

            // 3. (임시 생산계획 자동 해제·품질 이슈 감시·재고 스냅샷·LOT 오류 감지는
            //    번들 로드 직후 _onBundleLoaded 에서 한다)
            Router.init();
            console.log('✅ 모듈·라우터 초기화 완료');
            if (typeof MesZoomFit !== 'undefined' && MesZoomFit.install) MesZoomFit.install();

            // 5. 첫 방문 체크
            checkFirstVisit();

            // 6. 나머지 화면 모듈 번들을 한가할 때 미리 받아 둔다 (이동 시 대기 없도록).
            //    복원할 페이지가 번들 안에 있으면 Router.init 이 이미 로드를 시작했다.
            const _prefetchBundle = () => {
                Router.ensureLazyLoaded('__bundle__').catch(e => console.warn('[Bundle] 미리 로드 실패:', e));
            };
            if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(_prefetchBundle, { timeout: 3000 });
            else setTimeout(_prefetchBundle, 1500);

        } catch (error) {
            console.error('❌ 초기화 실패:', error);
            const contentArea = document.getElementById('contentArea');
            if (!contentArea) return;

            const msg = (error && error.message) || String(error);

            // ── API 서버 연결 실패 ──────────────────────────────────
            const isApiError = (error && (error.isApiError || error.isNasError)) ||
                               /API 서버|연결 실패|연결 시간 초과|fetch/i.test(msg);

            if (isApiError) {
                const apiBase = (typeof ApiClient !== 'undefined' && ApiClient.getBase)
                    ? ApiClient.getBase() : '';
                const healthUrl = apiBase ? apiBase + '/health' : '';
                // ── API 서버 연결 불가 전용 화면 (주황색 테마) ─────────
                contentArea.innerHTML = `
                    <div style="margin-top:60px;display:flex;flex-direction:column;align-items:center;padding:0 20px;">
                        <div style="
                            width:96px;height:96px;border-radius:50%;
                            background:linear-gradient(135deg,#ff6b35,#f7931e);
                            display:flex;align-items:center;justify-content:center;
                            box-shadow:0 8px 24px rgba(255,107,53,0.3);margin-bottom:24px;
                        ">
                            <span class="material-symbols-outlined" style="font-size:54px;color:#fff;">cloud_off</span>
                        </div>
                        <h2 style="margin:0 0 8px;color:#ff6b35;">API 서버 연결 불가</h2>
                        <p style="color:var(--text-secondary);max-width:520px;text-align:center;margin:0 0 20px;">
                            MES API 서버${apiBase ? `(<code style="background:var(--bg-secondary);padding:2px 6px;border-radius:4px;">${apiBase}</code>)` : ''}에<br>
                            연결할 수 없습니다. MariaDB 데이터를 불러올 수 없어 앱을 시작할 수 없습니다.
                        </p>

                        <div style="
                            width:100%;max-width:560px;background:#fff7ed;border:1px solid #fdba74;
                            border-radius:10px;padding:18px 22px;margin-bottom:20px;
                            color:#7c2d12;font-size:0.9rem;line-height:1.7;
                        ">
                            <div style="font-weight:600;margin-bottom:10px;display:flex;align-items:center;gap:6px;">
                                <span class="material-symbols-outlined" style="font-size:20px;">checklist</span>
                                서버 연결 점검 순서
                            </div>
                            <ol style="margin:0;padding-left:22px;">
                                <li><strong>MES 서버 전원</strong> 켜져 있는지 확인</li>
                                <li><strong>같은 사내 네트워크</strong>(공유기/Wi-Fi)에 접속되어 있는지 확인</li>
                                <li>외부에서 접속 중이면 <strong>VPN 연결</strong> 확인</li>
                                <li>서버의 <strong>MES API 서비스(Node.js)</strong>가 실행 중인지 확인</li>
                                ${healthUrl ? `<li>브라우저에서 <a href="${healthUrl}" target="_blank" style="color:#0369a1;text-decoration:underline;">${healthUrl}</a> 직접 열어서 응답 확인</li>` : '<li>관리/설정 > 시스템 탭에서 <strong>API 서버 URL</strong>이 올바르게 설정되어 있는지 확인</li>'}
                            </ol>
                        </div>

                        <div style="
                            width:100%;max-width:560px;background:var(--bg-secondary);
                            border-radius:8px;padding:12px 16px;margin-bottom:20px;
                            font-family:monospace;font-size:0.78rem;color:var(--text-muted);
                            white-space:pre-wrap;word-break:break-all;
                        ">
                            <strong style="color:var(--text-secondary);font-family:Inter,sans-serif;">상세 오류:</strong><br>${msg}
                        </div>

                        <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;">
                            <button class="btn btn-primary" style="background:#ff6b35;border-color:#ff6b35;" onclick="location.reload()">
                                <span class="material-symbols-outlined">refresh</span> 재연결 시도
                            </button>
                            ${healthUrl ? `<button class="btn btn-secondary" onclick="window.open('${healthUrl}','_blank')">
                                <span class="material-symbols-outlined">open_in_new</span> 서버 직접 확인
                            </button>` : ''}
                        </div>
                    </div>
                `;
                return;
            }

            // ── 기타 에러 ────────────────────────────────────────────
            const troubleshooting = `<strong>💡 해결 방법:</strong><br>
                   1. MES API 서버(Node.js)가 실행 중인지 확인<br>
                   2. 같은 사내 네트워크에 연결되어 있는지 확인<br>
                   3. 관리/설정 > 시스템 탭에서 <strong>API 서버 URL</strong> 확인<br>
                   4. <strong>Ctrl+Shift+R</strong> (강제 새로고침) 후 재시도`;

            contentArea.innerHTML = `
                <div class="empty-state" style="margin-top:80px;">
                    <span class="material-symbols-outlined" style="font-size:48px;color:var(--accent-red);">error</span>
                    <h4>시스템 초기화 실패</h4>
                    <p style="color:var(--text-secondary);max-width:480px;text-align:center;white-space:pre-line;">${msg}</p>
                    <div style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap;margin-top:20px;">
                        <button class="btn btn-primary" onclick="location.reload()">
                            <span class="material-symbols-outlined">refresh</span> 새로고침
                        </button>
                    </div>
                    <div style="margin-top:24px;padding:16px;background:var(--bg-secondary);border-radius:8px;max-width:480px;font-size:0.82rem;color:var(--text-muted);text-align:left;">
                        ${troubleshooting}
                    </div>
                </div>
            `;
        }
    }

    async function _runOnceMigration(flagKey, fn) {
        try {
            const done = await Storage.getConfigValue(flagKey).catch(() => null);
            if (done) return;
        } catch (_) {
            // 플래그 확인 실패 시에도 본 기능은 계속 진행 (마이그레이션은 best-effort)
        }

        try {
            await fn();
        } catch (e) {
            console.warn('[Migration] failed (ignored):', e);
            return;
        }

        try {
            await Storage.setConfigValue(flagKey, true);
        } catch (_) {}
    }

    // 대시보드를 먼저 띄운 뒤 로드하는 화면 모듈 묶음 (원래 index.html 의 <script> 순서 그대로 — 순서가 의존 관계다).
    // deploy.ps1 이 ?v= 를 파일 해시로 덮어쓴다.
    const BUNDLE_SCRIPTS = [
        'js/modules/production-plan.js?v=73',
        'js/modules/equipment-oee.js?v=1',
        'js/modules/daily-report-calc.js?v=1',
        'js/modules/daily-report.js?v=5',
        'js/modules/injection_part1.js?v=41',
        'js/modules/injection_part2.js?v=143',
        'js/modules/injection-process.js?v=5',
        'js/modules/injection_work.js?v=5',
        'js/modules/raw-material-inventory.js?v=3',
        'js/modules/injection_part3.js?v=34',
        'js/modules/paint-inventory.js?v=64',
        'js/modules/paint-demand-plan.js?v=3',
        'js/modules/paint-usage-analysis.js?v=8',
        'js/modules/paint-layout.js?v=14',
        'js/modules/injection-layout.js?v=13',
        'js/modules/as-layout.js?v=1',
        'js/modules/as-warehouse.js?v=1',
        'js/modules/injection-wip.js?v=3',
        'js/modules/injection-room-layout.js?v=5',
        'js/modules/painting-input.js?v=59',
        'js/modules/painting.js?v=267',
        'js/modules/rework-wip.js?v=21',
        'js/modules/laser.js?v=236',
        'js/modules/laser-wip.js?v=105',
        'js/modules/laser-hub.js?v=20',
        'js/modules/laser-layout.js?v=5',
        'js/modules/sales.js?v=63',
        'js/stock-snapshot-sync.js?v=1',
        'js/modules/improvement.js?v=20',
        'js/modules/shipping.js?v=122',
        'js/modules/shipping-hub.js?v=15',
        'js/modules/jig.js?v=89',
        'js/modules/jig-layout.js?v=6',
        'js/modules/5s-management.js?v=7',
        'js/modules/certification-hub.js?v=4',
        'js/modules/work-training.js?v=1',
        'js/modules/safety-mgmt.js?v=12',
        'js/modules/fire-safety.js?v=7',
        'js/modules/settings.js?v=127',
        'js/modules/settings-backup-extension.js?v=5',
        'js/modules/incoming-overview.js?v=23',
        'js/modules/inj-incoming-std.js?v=15',
        'js/modules/paint-incoming-std.js?v=1',
        'js/modules/inj-insp-std-photo.js?v=1',
        'js/modules/sampling-table-page.js?v=1',
        'js/modules/warehouse-overview.js?v=28',
        'js/modules/work-standard.js?v=5',
        'js/modules/robot-pg-std.js?v=9',
        'js/jbi-diff.js?v=1',
        'js/modules/robot-pg-files.js?v=1',
        'js/modules/paint-robot.js?v=1',
        'js/modules/paint-controller.js?v=1',
        'js/modules/drying-std.js?v=1',
        'js/modules/customer-return-nc-std.js?v=3'
    ];

    // 모듈을 라우터에 등록 — 대시보드와 번들 밖 화면은 바로 등록하고, 나머지는 번들 로드 후 등록한다.
    function registerModules() {
        Router.registerModule('dashboard', DashboardModule);
        Router.registerModule('status-monitor', StatusMonitorModule);
        Router.registerModule('status-monitor-config', StatusMonitorConfigModule);
        Router.registerModule('document-library', DocumentLibraryModule);
        Router.registerModule('board', BoardModule);
        // 나머지 화면은 BUNDLE_SCRIPTS 에 있다. 등록되지 않은 페이지를 열면 라우터가 번들을 먼저 로드한다.
        Router.registerLazyFallback(BUNDLE_SCRIPTS, _onBundleLoaded);
    }

    // 번들 로드 직후: 모듈 등록 → 번들 모듈이 필요한 시작 작업 → 대시보드에 알림.
    // (예전에는 부팅 중 순서대로 하던 일이다. 라우터는 이 함수가 끝난 뒤 요청된 페이지를 연다.)
    function _onBundleLoaded() {
        registerBundleModules();
        try {
            if (typeof PaintingWorkModule !== 'undefined' && PaintingWorkModule.startQualityIssueWatch) {
                PaintingWorkModule.startQualityIssueWatch();
            }
        } catch (e) { console.warn('품질 이슈 감시 시작 실패:', e); }
        // 엑셀 재고현황 연동용 재고 스냅샷 (1시간마다 서버 config 에 업로드)
        try { if (typeof StockSnapshotSync !== 'undefined') StockSnapshotSync.start(); } catch (e) { console.warn(e); }
        // 사출 LOT 번호 형식 오류 자동 감지 (백그라운드)
        setTimeout(() => _checkLotErrors(), 1500);
        try { window.dispatchEvent(new CustomEvent('mes:bundle-loaded')); } catch (e) {}

        // 임시 생산계획(재고 검증 없이 등록) — 생산일이 지난 건은 정식 계획으로 자동 전환.
        // 데이터가 다 들어온 뒤여야 하므로 기다리되, 화면이 멈추지 않게 15초까지만 기다린다.
        const release = (async () => {
            if (Storage.waitForInitialData) await Storage.waitForInitialData();
            if (typeof ProductionPlanModule !== 'undefined' && ProductionPlanModule.releasePastTemporaryPlans) {
                await ProductionPlanModule.releasePastTemporaryPlans();
            }
        })().catch(e => console.warn('임시 계획 자동 해제 실패:', e));
        return Promise.race([release, new Promise(resolve => setTimeout(resolve, 15000))]);
    }

    function registerBundleModules() {
        Router.registerModule('production-plan', ProductionPlanModule);
        Router.registerModule('equipment-oee', EquipmentOeeModule);
        Router.registerModule('daily-report', DailyReportModule);
        Router.registerModule('daily-manpower', DailyManpowerModule);
        Router.registerModule('injection-incoming', InjectionIncomingModule);
        Router.registerModule('injection-warehouse', InjectionWarehouseModule);
        Router.registerModule('paint-incoming-inspection', PaintIncomingInspectionModule);
        Router.registerModule('injection-process', InjectionProcessModule);
        Router.registerModule('injection-work', InjectionWorkLogModule);
        Router.registerModule('raw-material-inventory', RawMaterialInventoryModule);
        Router.registerModule('paint-inventory', PaintInventoryModule);
        Router.registerModule('paint-demand-plan', {
            render: function (container) {
                // 도료 창고 내 탭으로 통합 — 진입 시 도료 창고 + 소요계획 탭 오픈
                if (container) container.dataset.paintTab = 'demand';
                PaintInventoryModule.render(container);
                setTimeout(function () {
                    if (typeof PaintInventoryModule._switchTab === 'function') {
                        PaintInventoryModule._switchTab('demand');
                    }
                }, 50);
            }
        });
        Router.registerModule('paint-layout', PaintLayoutModule);
        Router.registerModule('injection-layout', InjectionLayoutModule);
        Router.registerModule('as-layout', AsLayoutModule);
        Router.registerModule('as-warehouse', AsWarehouseModule);
        Router.registerModule('injection-wip', InjectionWipModule);
        Router.registerModule('injection-room-layout', InjectionRoomLayoutModule);
        Router.registerModule('painting-process', PaintingProcessModule);
        Router.registerModule('painting-input', {
            render: function(c) { PaintingProcessModule.render(c); }
        });
        // 라인별 현장 자재 화면은 폐지. 화면에서 임의로 과거 생산분을 반납하면 이미 다른
        // 곳에서 소진된 자재를 되돌리는 등 데이터 오류의 원인이 된다. 반납은 그 자재를 실제로
        // 사용한 도장 실적의 「보기」에서 그 실적 몫으로만 처리한다.
        // (구 북마크/링크가 남아 있어도 깨지지 않도록 도장 작업 메인으로 보낸다)
        Router.registerModule('painting-input-a', {
            render: function(c) { PaintingProcessModule.render(c); }
        });
        Router.registerModule('painting-input-b', {
            render: function(c) { PaintingProcessModule.render(c); }
        });
        Router.registerModule('painting-work', {
            render: function(c) { PaintingWorkModule.renderForLine(c, '도장-A'); }
        });
        Router.registerModule('painting-work-a', {
            render: function(c) { PaintingWorkModule.renderForLine(c, '도장-A'); }
        });
        Router.registerModule('painting-work-b', {
            render: function(c) { PaintingWorkModule.renderForLine(c, '도장-B'); }
        });
        Router.registerModule('painting-inspection', PaintingInspectionModule);
        Router.registerModule('painting-rework-wip', ReworkWipModule);
        Router.registerModule('laser-process', LaserHubModule);
        Router.registerModule('laser-wip', LaserWipModule);
        // 개별 페이지 라우트도 유지 (내부 링크 호환)
        Router.registerModule('laser-standby', LaserStandbyModule);
        Router.registerModule('laser-work', LaserWorkModule);
        Router.registerModule('laser-inspection', LaserInspectionModule);
        Router.registerModule('laser-layout', LaserLayoutModule);
        Router.registerModule('laser-jig-master', LaserJigMasterModule);
        Router.registerModule('laser-jig-disposal', LaserJigDisposalModule);
        Router.registerModule('laser-jig-cleaning', LaserJigCleaningModule);
        Router.registerModule('laser-equipment-history', LaserEquipmentHistoryModule);
        Router.registerModule('shipping-overview', ShippingOverviewModule);
        Router.registerModule('shipping-standby', ShippingStandbyModule);
        Router.registerModule('shipping-inspection', ShippingInspectionModule);
        Router.registerModule('shipping-reliability', ShippingReliabilityModule);
        Router.registerModule('shipping-certificate', ShippingCertificateModule);
        Router.registerModule('shipping-standard', ShippingStandardPageModule);
        Router.registerModule('shipping-std-photo', ShippingStdPhotoModule);
        Router.registerModule('product-warehouse', ProductWarehouseModule);
        Router.registerModule('sales-delivery', SalesDeliveryModule);
        Router.registerModule('sales-delivery-plan', SalesDeliveryPlanModule);
        Router.registerModule('sales-planning-materials', SalesPlanningMaterialsModule);
        Router.registerModule('sales-today-shipment', SalesTodayShipmentModule);
        Router.registerModule('sales-analytics', SalesAnalyticsModule);
        Router.registerModule('sales-outsourcing', SalesOutsourcingModule);
        Router.registerModule('painting-jig', {
            render: function(container) {
                JigModule.renderHub(container);
            }
        });
        Router.registerModule('jig-management', JigModule);
        Router.registerModule('jig-life-standard', {
            render: function(container) {
                JigModule.renderLifeStandardPage(container);
            }
        });
        Router.registerModule('jig-master', {
            render: function(container) {
                JigModule.renderMasterPage(container);
            }
        });
        Router.registerModule('jig-disposal', {
            render: function(container) {
                JigModule.renderHistoryPage(container, 'disposal');
            }
        });
        Router.registerModule('jig-ordering', {
            render: function(container) {
                JigModule.renderOrderingPage(container);
            }
        });
        Router.registerModule('jig-change-history', {
            render: function(container) {
                JigModule.renderHistoryPage(container, 'change');
            }
        });
        Router.registerModule('jig-repair-history', {
            render: function(container) {
                JigModule.renderHistoryPage(container, 'repair');
            }
        });
        Router.registerModule('jig-layout', JigLayoutModule);
        Router.registerModule('five-s', FiveSModule);
        Router.registerModule('robot-pg-std', RobotPgStdModule);
        Router.registerModule('paint-robot', PaintRobotModule);
        Router.registerModule('drying-std', DryingStdModule);
        Router.registerModule('customer-return-nc-std',
            (typeof CustomerReturnNcStdModule !== 'undefined' && CustomerReturnNcStdModule)
                ? CustomerReturnNcStdModule
                : { render: function(c) { c.innerHTML = '<div class="empty-state"><h4>고객 반송품 부적합품 처리 기준서 모듈 로드 실패</h4></div>'; } }
        );
        Router.registerModule('improvement-activity', ImprovementActivityModule);
        Router.registerModule('settings', SettingsModule);
        Router.registerModule('incoming-overview', IncomingOverviewModule);
        Router.registerModule('incoming-delete-log', IncomingDeleteLogModule);
        Router.registerModule('inj-incoming-std', InjIncomingStdModule);
        Router.registerModule('paint-incoming-std', PaintIncomingStdModule);
        Router.registerModule('inj-insp-std-photo', InjInspStdPhotoModule);
        Router.registerModule('sampling-table', SamplingTablePageModule);
        Router.registerModule('warehouse-overview', WarehouseOverviewModule);
        Router.registerModule('long-stock', WarehouseLongStockModule);
        Router.registerModule('work-standard', WorkStandardModule);
        // ── 자격인증 관리 허브 + 서브 문서 ──────────────────────────────
        Router.registerModule('certifications-mgmt', CertHubModule);
        Router.registerModule('work-training', WorkTrainingModule);
        // ── 안전 관리 허브 + 서브 문서 ──────────────────────────────────
        Router.registerModule('safety-hub', SafetyHubModule);
        Router.registerModule('safety-standard', SafetyStandardModule);
        Router.registerModule('safety-msds', MSDSModule);
        Router.registerModule('safety-checklist', SafetyChecklistModule);
        Router.registerModule('safety-ppe', PPEStandardModule);
        Router.registerModule('safety-rules', SafetyRulesModule);
        Router.registerModule('fire-safety-hub', FireSafetyHubModule);
        Router.registerModule('fire-facility-check', FireFacilityCheckModule);
        Router.registerModule('fire-ext-check', FireExtCheckModule);
        Router.registerModule('fire-edu', FireEduModule);
        Router.registerModule('cert-standard', CertStandardModule);
        Router.registerModule('cert-eval', CertEvalModule);
        Router.registerModule('cert-ledger', CertLedgerModule);
        Router.registerModule('cert-multiskill-eval', CertMultiskillEvalModule);
        Router.registerModule('cert-multiskill-analysis', CertMultiskillAnalysisModule);
        Router.registerModule('gauge-rr-variable', GaugeRRVariableModule);
        Router.registerModule('gauge-rr-attribute', GaugeRRAttributeModule);

        // 자격인증 현황 / 검사자 / 작업자 — 허브 네비게이션 + 설정 탭 재사용
        Router.registerModule('cert-status', {
            render(container) {
                container.innerHTML = '<div class="fade-in-up">'
                    + CertProcessUI.renderSection('cert-status')
                    + '<div id="settingsContent"></div></div>';
                SettingsModule.renderCertificationTab(document.getElementById('settingsContent'));
            }
        });
        Router.registerModule('inspectors-mgmt', {
            render(container) {
                container.innerHTML = '<div class="fade-in-up">'
                    + CertProcessUI.renderSection('inspectors-mgmt')
                    + '<div id="settingsContent"></div></div>';
                SettingsModule.renderInspectorsTab(document.getElementById('settingsContent'));
            }
        });
        Router.registerModule('operators-mgmt', {
            render(container) {
                container.innerHTML = '<div class="fade-in-up">'
                    + CertProcessUI.renderSection('operators-mgmt')
                    + '<div id="settingsContent"></div></div>';
                SettingsModule.renderOperatorsTab(document.getElementById('settingsContent'));
            }
        });
    }

    // 첫 방문 시 환영 메시지
    function checkFirstVisit() {
        const products = Storage.getAll(DB.STORES.PRODUCTS);
        const defects = Storage.getAll(DB.STORES.DEFECT_TYPES);

        if (products.length === 0 && defects.length === 0) {
            setTimeout(() => {
                UIUtils.showModal('환영합니다! 🏭', `
                    <div style="padding:10px 0;">
                        <p style="margin-bottom:16px;">
                            <strong>생산 공정 관리 시스템 (MES)</strong>에 오신 것을 환영합니다!
                        </p>
                        <p style="margin-bottom:16px;">
                            이 시스템은 생산 계획부터 제품 출고까지 전 공정을 관리합니다.
                        </p>
                        <div style="background:var(--bg-primary);padding:16px;border-radius:8px;margin-bottom:16px;">
                            <h5 style="margin-bottom:8px;">시작하기:</h5>
                            <ol style="padding-left:18px;color:var(--text-secondary);">
                                <li style="margin-bottom:6px;"><strong>관리/설정</strong>에서 제품과 불량 유형을 등록하세요.</li>
                                <li style="margin-bottom:6px;"><strong>생산 계획 지시서</strong>에서 생산 계획을 등록하세요.</li>
                                <li style="margin-bottom:6px;">각 공정 메뉴에서 데이터를 입력하세요.</li>
                                <li><strong>대시보드</strong>에서 전체 현황을 확인하세요.</li>
                            </ol>
                        </div>
                        <p style="color:var(--text-muted);font-size:0.85rem;">
                            💡 샘플 데이터(제품·생산계획)를 추가하면 빠르게 시작할 수 있습니다.<br>
                            불량 유형은 <strong>관리/설정</strong>에서만 등록·수정하세요.
                        </p>
                    </div>
                `, `
                    <button class="btn btn-secondary" onclick="UIUtils.closeModal()">나중에</button>
                    <button class="btn btn-primary" onclick="App.loadSampleData()">샘플 데이터 추가</button>
                    <button class="btn btn-outline" onclick="UIUtils.closeModal(); Router.navigate('settings');">설정으로 이동</button>
                `);
            }, 800);
        }
    }

    // 샘플 데이터 로드
    async function loadSampleData() {
        // 제품
        const sampleProducts = [{
                carModel: 'HMG-A',
                partName: '프론트 범퍼',
                color: '화이트',
                code: 'FB-WHT-001'
            },
            {
                carModel: 'HMG-A',
                partName: '프론트 범퍼',
                color: '블랙',
                code: 'FB-BLK-002'
            },
            {
                carModel: 'HMG-A',
                partName: '리어 범퍼',
                color: '화이트',
                code: 'RB-WHT-001'
            },
            {
                carModel: 'HMG-A',
                partName: '리어 범퍼',
                color: '블랙',
                code: 'RB-BLK-002'
            },
            {
                carModel: 'HMG-B',
                partName: '사이드 미러',
                color: '실버',
                code: 'SM-SIL-001'
            },
            {
                carModel: 'HMG-B',
                partName: '도어 트림',
                color: '그레이',
                code: 'DT-GRY-001'
            }
        ];

        for (const p of sampleProducts) {
            p.displayName = `${p.carModel} ${p.partName} ${p.color}`;
            await Storage.add(DB.STORES.PRODUCTS, p);
        }

        // 불량 유형(defect_types)은 관리/설정에서만 등록·수정 — 샘플 데이터에 포함하지 않음

        // 샘플 생산 계획
        const today = UIUtils.today();
        await Storage.add(DB.STORES.PRODUCTION_PLANS, {
            orderNo: `PP-${today.replace(/-/g, '')}-001`,
            date: today,
            carModel: 'HMG-A',
            partName: '프론트 범퍼',
            color: '화이트',
            planQty: 500,
            productionQty: 0,
            status: '진행',
            note: '샘플 계획'
        });

        UIUtils.closeModal();
        UIUtils.toast('샘플 제품·생산계획이 추가되었습니다. (불량 유형은 설정에서 등록)', 'success');
        Router.navigate('dashboard');
    }

    // DB 초기화 (손상/잠금 복구)
    async function resetDB() {
        if (!confirm(
            '⚠️ DB 초기화 경고\n\n' +
            '모든 생산 데이터(검사일지, 창고, 계획 등)가 영구 삭제됩니다.\n\n' +
            '시스템이 정상 실행되지 않을 때만 사용하세요.\n\n' +
            '계속하시겠습니까?'
        )) return;

        try {
            await DB.deleteDatabase();
            alert('DB가 초기화되었습니다. 페이지를 새로고침합니다.');
            location.reload();
        } catch (e) {
            alert(
                'DB 초기화 실패: ' + e.message + '\n\n' +
                '수동 초기화 방법:\n' +
                'Chrome DevTools(F12) → Application 탭 → Storage → Clear site data'
            );
        }
    }

    // ── 커스텀 시간 피커 ────────────────────────────────────────────
    function openTimePicker(el, iconEl) {
        // 이미 열린 피커 닫기
        document.querySelectorAll('.time-picker-dropdown').forEach(p => p.remove());

        const wrapper = el.closest('.time-input-wrapper');

        // 현재 값 또는 현재 시각 파싱
        const now = new Date();
        let curH = now.getHours(), curM = now.getMinutes();
        const mv = el.value.match(/^(\d{2}):(\d{2})$/);
        if (mv) { curH = parseInt(mv[1], 10); curM = parseInt(mv[2], 10); }

        // ── 피커 DOM 생성 ──
        const picker = document.createElement('div');
        picker.className = 'time-picker-dropdown';

        // 헤더 라벨
        const header = document.createElement('div');
        header.className = 'time-picker-header';
        header.innerHTML = '<span>시</span><span></span><span>분</span>';
        picker.appendChild(header);

        // 컬럼 영역
        const cols = document.createElement('div');
        cols.className = 'time-picker-cols';

        // 시 컬럼 (00~23)
        const hoursCol = document.createElement('div');
        hoursCol.className = 'time-picker-col';
        for (let h = 0; h < 24; h++) {
            const item = document.createElement('div');
            item.className = 'time-picker-item' + (h === curH ? ' selected' : '');
            item.textContent = String(h).padStart(2, '0');
            item.dataset.val = h;
            item.addEventListener('click', function () {
                hoursCol.querySelectorAll('.time-picker-item').forEach(i => i.classList.remove('selected'));
                this.classList.add('selected');
            });
            hoursCol.appendChild(item);
        }

        // 구분자
        const sep = document.createElement('div');
        sep.className = 'time-picker-sep';
        sep.textContent = ':';

        // 분 컬럼 (00~59)
        const minsCol = document.createElement('div');
        minsCol.className = 'time-picker-col';
        for (let m = 0; m < 60; m++) {
            const item = document.createElement('div');
            item.className = 'time-picker-item' + (m === curM ? ' selected' : '');
            item.textContent = String(m).padStart(2, '0');
            item.dataset.val = m;
            item.addEventListener('click', function () {
                minsCol.querySelectorAll('.time-picker-item').forEach(i => i.classList.remove('selected'));
                this.classList.add('selected');
            });
            minsCol.appendChild(item);
        }

        cols.appendChild(hoursCol);
        cols.appendChild(sep);
        cols.appendChild(minsCol);
        picker.appendChild(cols);

        // 확인 버튼
        const footer = document.createElement('div');
        footer.className = 'time-picker-footer';
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'time-picker-confirm';
        confirmBtn.textContent = '확인';
        confirmBtn.addEventListener('click', function () {
            const selH = hoursCol.querySelector('.time-picker-item.selected');
            const selM = minsCol.querySelector('.time-picker-item.selected');
            if (selH && selM) {
                el.value = String(parseInt(selH.dataset.val)).padStart(2, '0') + ':' +
                            String(parseInt(selM.dataset.val)).padStart(2, '0');
                // oninput, onchange 핸들러 모두 트리거
                el.dispatchEvent(new Event('input',  { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            }
            picker.remove();
        });
        footer.appendChild(confirmBtn);
        picker.appendChild(footer);

        // body에 붙여 overflow 제한 무력화
        document.body.appendChild(picker);

        // wrapper 기준 fixed 좌표 계산
        function positionPicker() {
            const rect = wrapper.getBoundingClientRect();
            const pickerH = picker.offsetHeight || 280;
            const spaceBelow = window.innerHeight - rect.bottom;
            const spaceAbove = rect.top;

            picker.style.position = 'fixed';
            picker.style.left     = rect.left + 'px';
            picker.style.width    = Math.max(rect.width, 180) + 'px';

            // 아래 공간이 부족하면 위로
            if (spaceBelow < pickerH && spaceAbove > pickerH) {
                picker.style.top    = '';
                picker.style.bottom = (window.innerHeight - rect.top + 4) + 'px';
            } else {
                picker.style.top    = (rect.bottom + 4) + 'px';
                picker.style.bottom = '';
            }
        }

        // 선택 항목이 컬럼 중앙에 오도록 스크롤
        function scrollToSelected(col) {
            const sel = col.querySelector('.time-picker-item.selected');
            if (sel) col.scrollTop = sel.offsetTop - col.clientHeight / 2 + sel.offsetHeight / 2;
        }

        requestAnimationFrame(() => {
            positionPicker();
            scrollToSelected(hoursCol);
            scrollToSelected(minsCol);
        });

        // 스크롤/리사이즈 시 위치 재계산
        function onScroll() { positionPicker(); }
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', onScroll);

        // 피커 외부 클릭 시 닫기
        setTimeout(() => {
            function onOutside(e) {
                if (!picker.contains(e.target) && e.target !== iconEl) {
                    picker.remove();
                    window.removeEventListener('scroll', onScroll, true);
                    window.removeEventListener('resize', onScroll);
                    document.removeEventListener('mousedown', onOutside);
                }
            }
            document.addEventListener('mousedown', onOutside);
        }, 0);
    }

    // ── 24시간제 텍스트 입력 변환 ──────────────────────────────────
    function convertTimeInput(el) {
        if (el._timeConverted) return;
        el._timeConverted = true;

        el.type = 'text';
        el.setAttribute('placeholder', 'HH:MM');
        el.setAttribute('maxlength', '5');
        el.setAttribute('autocomplete', 'off');
        el.setAttribute('inputmode', 'numeric');

        // 기존 HH:MM 값 유지
        if (/^\d{2}:\d{2}$/.test(el.value || '')) { /* 유지 */ }

        // 숫자 입력 시 자동 ':' 삽입
        el.addEventListener('input', function () {
            let v = this.value.replace(/[^\d]/g, '').slice(0, 4);
            if (v.length >= 3) v = v.slice(0, 2) + ':' + v.slice(2);
            this.value = v;
        });

        // 포커스 아웃 시 범위 보정
        el.addEventListener('blur', function () {
            const m = this.value.match(/^(\d{1,2}):(\d{2})$/);
            if (m) {
                const h = Math.min(parseInt(m[1], 10), 23);
                const min = Math.min(parseInt(m[2], 10), 59);
                this.value = String(h).padStart(2, '0') + ':' + String(min).padStart(2, '0');
            } else if (this.value && !/^\d{2}:\d{2}$/.test(this.value)) {
                this.value = '';
            }
        });

        // 이미 래퍼가 있으면 스킵
        if (el.parentElement && el.parentElement.classList.contains('time-input-wrapper')) return;

        const wrapper = document.createElement('div');
        wrapper.className = 'time-input-wrapper';
        el.parentNode.insertBefore(wrapper, el);
        wrapper.appendChild(el);

        // 기본값: 현재 시각 설정 (빈 값인 경우)
        if (!el.value) {
            const now = new Date();
            el.value = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
        }

        // 시계 아이콘
        const icon = document.createElement('span');
        icon.className = 'material-symbols-outlined time-clock-icon';
        icon.textContent = 'schedule';
        icon.title = '시간 선택';
        icon.addEventListener('mousedown', function (e) {
            e.preventDefault();
            // 피커가 이미 열려 있으면 닫기만
            if (wrapper.querySelector('.time-picker-dropdown')) {
                wrapper.querySelector('.time-picker-dropdown').remove();
                return;
            }
            openTimePicker(el, icon);
        });
        wrapper.appendChild(icon);
    }

    function applyTimeInputConversion(root) {
        root.querySelectorAll('input[type="time"]').forEach(convertTimeInput);
    }

    // MutationObserver: 동적으로 생성되는 time 입력에도 자동 적용
    const _timeInputObserver = new MutationObserver(mutations => {
        mutations.forEach(mutation => {
            mutation.addedNodes.forEach(node => {
                if (node.nodeType !== Node.ELEMENT_NODE) return;
                if (node.matches && node.matches('input[type="time"]')) {
                    convertTimeInput(node);
                } else if (node.querySelectorAll) {
                    applyTimeInputConversion(node);
                }
                // 차종 입력 대문자 적용
                if (node.matches && _isCarModelInput(node)) {
                    _applyCarModelUppercase(node);
                } else if (node.querySelectorAll) {
                    applyCarModelUppercaseAll(node);
                }
            });
        });
    });

    // ── 차종 입력 자동 대문자 ─────────────────────────────────────
    function _isCarModelInput(el) {
        if (el.tagName !== 'INPUT') return false;
        const id = (el.id || '').toLowerCase();
        const name = (el.name || '').toLowerCase();
        const placeholder = (el.placeholder || '').toLowerCase();
        return id.includes('carmodel') || name.includes('carmodel') ||
               id.includes('car_model') || name.includes('car_model') ||
               placeholder === '차종' || placeholder.includes('차종 입력') ||
               (el.list && (el.list.id || '').toLowerCase().includes('car'));
    }

    function _applyCarModelUppercase(el) {
        if (el._carUpperApplied) return;
        el._carUpperApplied = true;
        el.style.textTransform = 'uppercase';
        el.addEventListener('input', function () {
            const pos = this.selectionStart;
            const upper = this.value.toUpperCase();
            if (this.value !== upper) {
                this.value = upper;
                try { this.setSelectionRange(pos, pos); } catch (_) {}
            }
        });
        el.addEventListener('change', function () {
            this.value = this.value.toUpperCase();
        });
        // 기존 값도 대문자 변환
        if (el.value) el.value = el.value.toUpperCase();
    }

    function applyCarModelUppercaseAll(root) {
        root.querySelectorAll('input').forEach(el => {
            if (_isCarModelInput(el)) _applyCarModelUppercase(el);
        });
    }

    // ── 기존 DB 데이터 carModel 대문자 일괄 변환 ────────────────────
    async function _migrateCarModelUppercase() {
        const stores = Object.values(DB.STORES);
        let updated = 0;
        for (const storeName of stores) {
            try {
                const records = Storage.getAll(storeName) || [];
                for (const rec of records) {
                    if (rec.carModel && rec.carModel !== rec.carModel.toUpperCase()) {
                        await Storage.update(storeName, rec.id, { ...rec, carModel: rec.carModel.toUpperCase() });
                        updated++;
                    }
                }
            } catch (_) { /* 해당 스토어 미지원 시 무시 */ }
        }
        if (updated > 0) console.log(`[CarModel 대문자 변환] ${updated}건 업데이트 완료`);
    }

    // ── 제품 마스터 제조공정 '도장(A)'/'도장(B)' → '도장-A'/'도장-B' 자동 교정 ──
    // 도료 자동매핑·재공품 LOT 판정·PFMEA 그룹핑 등 다수 기능이 하이픈 표기('도장-A'/'도장-B')에
    // 의존하고 있어, 공정 마스터 관리에서 실수로 괄호 표기로 바뀐 값을 원복한다.
    // ── 품목구분 A/S 표기 통일 ───────────────────────────────────────
    // 제품은 'A/S품', 사출자재는 'A/S', 도료는 'A/S용'처럼 스토어마다 저장값이 달랐다.
    // 읽는 쪽은 ItemType.isAs 로 모두 받아들이므로, 저장값만 'A/S품'으로 맞춘다.
    // 스토어가 아직 로드 전이면(빈 배열일 수 있음) 예외를 던져 완료 표시를 남기지 않고 다음에 다시 시도한다.
    async function _migrateItemTypeAs() {
        const stores = [
            DB.STORES.PRODUCTS,
            DB.STORES.INJECTION_MATERIALS,
            DB.STORES.PAINT_MATERIALS,
            DB.STORES.INJ_INCOMING_STD
        ].filter(Boolean);
        if (Storage.areStoresReady && !Storage.areStoresReady(stores)) {
            throw new Error('품목구분 통일: 스토어 로드 전 — 다음 실행에서 재시도');
        }
        let updated = 0;
        for (const store of stores) {
            for (const rec of (Storage.getAll(store) || [])) {
                const t = rec && rec.itemType;
                if (!t || !ItemType.isAs(t) || t === ItemType.AS) continue;
                await Storage.update(store, rec.id, { ...rec, itemType: ItemType.AS });
                updated++;
            }
        }
        if (updated > 0) console.log(`[품목구분 통일] ${updated}건을 'A/S품'으로 교정했습니다.`);
    }

    async function _migratePaintProcessAlias() {
        const ALIAS = { '도장(A)': '도장-A', '도장(B)': '도장-B' };
        let updated = 0;
        try {
            const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
            for (const p of products) {
                let changed = false;
                const next = { ...p };
                for (const n of [1, 2, 3, 4]) {
                    const key = `process${n}`;
                    const alias = ALIAS[next[key]];
                    if (alias) { next[key] = alias; changed = true; }
                }
                if (changed) { await Storage.update(DB.STORES.PRODUCTS, p.id, next); updated++; }
            }
        } catch (_) { /* 무시 */ }
        if (updated > 0) console.log(`[제조공정 표기 교정] ${updated}건 업데이트 완료 (도장(A)→도장-A, 도장(B)→도장-B)`);
    }

    // ── 레이저 잔량 원장 소급 정리 ──────────────────────────────────
    // laser.js가 검사 저장 시 "이번에 소진한 기존 잔량(prevResidualQty)"을 작업일지에
    // 저장하지 않던 버그가 있었다(laser-wip.js의 LOT 원장이 이 값을 읽어 옛 LOT을 차감).
    // 그래서 신규 잔량(+laserResidualQty)만 계속 새 LOT으로 쌓이고 옛 LOT은 영원히
    // 안 빠져 잔량이 끝없이 누적됐다. prevResidualQty = laserResidualQty − inspectionGoodQty
    // + shippingEligibleQty 로 역산 가능(포장 계산식의 역함수)하므로, 이미 저장된 과거
    // 작업일지도 한 번만 되짚어 보정한다. 이 값이 채워지면 다음 원장 재계산부터 옛 LOT이
    // FIFO로 정상 차감된다(코드 수정만으로는 재계산 시점이 없는 이미 저장된 레코드에는
    // 소급 적용되지 않아 별도 마이그레이션이 필요했다).
    async function _migrateLaserResidualPrevBackfill() {
        let updated = 0;
        try {
            const works = Storage.getAll(DB.STORES.LASER_WORK_LOG) || [];
            for (const w of works) {
                if (!w || w.isManualOut || w.isResidualManualIn || w.isResidualManualOut) continue;
                const resQty = Number(w.laserResidualQty) || 0;
                if (resQty <= 0) continue;
                if (w.prevResidualQty != null) continue; // 이미 값이 있으면(수정 후 재저장 등) 건드리지 않음
                const goodQty = Number(w.inspectionGoodQty) || 0;
                const packQty = Number(w.shippingEligibleQty) || 0;
                const derivedPrev = Math.max(0, resQty - goodQty + packQty);
                if (derivedPrev <= 0) continue;
                await Storage.update(DB.STORES.LASER_WORK_LOG, w.id, { prevResidualQty: derivedPrev });
                updated++;
            }
        } catch (e) {
            console.warn('[레이저 잔량 원장 소급 정리] 실패:', e);
        }
        if (updated > 0) console.log(`[레이저 잔량 원장 소급 정리] ${updated}건 prevResidualQty 보정 완료`);
    }

    // DOMContentLoaded
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            applyTimeInputConversion(document);
            applyCarModelUppercaseAll(document);
            _timeInputObserver.observe(document.body, { childList: true, subtree: true });
            init();
        });
    } else {
        applyTimeInputConversion(document);
        applyCarModelUppercaseAll(document);
        _timeInputObserver.observe(document.body, { childList: true, subtree: true });
        init();
    }

    // ── 사출 LOT 번호 형식 오류 자동 감지 ──────────────────────────
    // 설정 화면(system 탭)의 LOT 수정 카드로 이동 + 스캔 결과가 보이도록 스크롤.
    // 대시보드의 오류 카드도 같은 목적지로 가야 하므로 공용 함수로 분리했다.
    async function goToLotRepairTab() {
        try { await Router.ensureLazyLoaded('settings'); } catch (e) { /* navigate 가 오류 화면을 보여 준다 */ }
        // Router.navigate('settings')가 내부적으로 AuthModule.checkSettingsAuth로 로그인/권한을
        // 확인한 뒤(비로그인 시 로그인 모달 완료까지 비동기 대기) 페이지를 그린다. 그 결과를
        // 기다리지 않고 고정 300ms 뒤에 탭 전환을 하면, 로그인 모달이 뜬 경우 탭 전환이 아무
        // 효과 없이 씹혀 "클릭해도 안 되는" 것처럼 보인다. 여기서 별도로 checkSettingsAuth를
        // 먼저 부르지 않는 이유도 같다 — Router.navigate가 이미 그 확인을 하므로, 밖에서
        // 한 번 더 부르면 이미 로그인된 사용자에게 사유 설명 없는 로그인 모달이 불필요하게
        // 뜰 수 있다(권한만 없는 경우는 auth.js의 checkSettingsAuth가 바로 토스트로 안내한다).
        Router.navigate('settings');
        setTimeout(() => {
            if (typeof SettingsModule !== 'undefined' && SettingsModule.switchTab) {
                SettingsModule.switchTab('system');
                setTimeout(() => {
                    const btn = document.querySelector('#lotRepairResult')?.parentElement?.querySelector('.btn-primary');
                    if (btn) btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 400);
            }
        }, 300);
    }

    // 대시보드 "사출 LOT 형식 오류" 카드의 개별 항목(또는 오류가 1건뿐일 때 헤더 바로가기)에서
    // 스캐너(설정 화면)가 아니라 문제가 실제로 발생한 원본 기록으로 바로 이동시킨다.
    async function goToLotErrorSource(src, id) {
        try { await Router.ensureLazyLoaded('settings'); } catch (e) { /* navigate 가 오류 화면을 보여 준다 */ }
        const s = String(src || '');
        const recordId = String(id || '').trim();
        if (!recordId) { goToLotRepairTab(); return; }
        if (s.indexOf('수입검사') === 0) {
            if (typeof InjectionIncomingModule !== 'undefined' && typeof InjectionIncomingModule.view === 'function') {
                InjectionIncomingModule.view(recordId);
            } else {
                goToLotRepairTab();
            }
            return;
        }
        if (s.indexOf('재고') === 0) {
            // 재고 오류 → 사출 자재 창고로 이동한 뒤, 해당 제품의 LOT 상세 팝업을 연다.
            // 팝업의 문제 LOT 행에 '보정 수정' 버튼이 있어 빈/잘못된 LOT을 바로 고칠 수 있다.
            var rec = recordId ? Storage.getById(DB.STORES.INJECTION_INVENTORY, recordId) : null;
            Router.navigate('injection-warehouse');
            if (rec && typeof InjectionWarehouseModule !== 'undefined'
                    && typeof InjectionWarehouseModule.showPartDetail === 'function') {
                setTimeout(function () {
                    InjectionWarehouseModule.showPartDetail(rec.carModel || '', rec.partName || '', rec.color || '');
                }, 150);
            } else {
                goToLotRepairTab();
            }
            return;
        }
        goToLotRepairTab();
    }

    function _escHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function(ch) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
        });
    }

    // 오류 1건이면 어느 기록인지(품명·경로·원본값) 바로 알 수 있게 메시지에 위치를 밝힌다.
    // 토스트는 클릭해서 이동하는 링크가 아니라 단순 알림 — 상세는 대시보드에서 확인하도록 안내한다.
    function _lotErrorSummaryHtml(errors) {
        if (errors.length === 1) {
            const e = errors[0];
            return `사출 LOT 번호 형식 오류 발견 — <strong>${_escHtml(e.partName || '-')}</strong> · ${_escHtml(e.src || '-')}
                · LOT "${_escHtml(e.original || '(없음)')}" — 대시보드에서 확인하세요`;
        }
        return `사출 LOT 번호 형식 오류 <strong>${errors.length}건</strong> 발견 — 대시보드에서 확인하세요`;
    }

    function _checkLotErrors() {
        try {
            if (typeof SettingsModule === 'undefined' || !SettingsModule.scanInjLotErrorsData) return;

            const errors = SettingsModule.scanInjLotErrorsData();
            if (!errors.length) return; // 오류 없음 → 알림 불필요

            // 토스트 알림 표시 (클릭 이동 없음 — 닫기(×)로만 닫는다)
            const toastEl = document.getElementById('toastContainer');
            if (toastEl) {
                const div = document.createElement('div');
                div.className = 'toast warning';
                div.style.cssText = 'position:relative;padding-right:34px;';
                div.innerHTML = `
                    <span class="material-symbols-outlined">warning</span>
                    <span>${_lotErrorSummaryHtml(errors)}</span>
                    <span class="material-symbols-outlined" title="닫기"
                        style="position:absolute;top:6px;right:6px;font-size:16px;opacity:0.75;cursor:pointer;">close</span>`;
                const dismiss = () => { if (div.parentNode) div.parentNode.removeChild(div); };
                div.querySelector('.material-symbols-outlined[title="닫기"]').onclick = dismiss;
                toastEl.appendChild(div);
                setTimeout(dismiss, 5000);
            }

            // 담당 검사자에게 쪽지 자동 발송 (사출 수입검사 소스, 최초 1회만)
            _notifyLotErrorInspectors(errors);
        } catch(e) {
            console.warn('[LOT Check]', e);
        }
    }

    // 담당 검사자(inspector)에게 LOT 형식 오류를 쪽지로 통보한다.
    // 앱을 여는 사용자마다(본인과 무관하게) 매번 실행되므로, 같은 오류(기록id+항목)는
    // Config에 발송 기록을 남겨 딱 한 번만 보낸다. 오류가 수정되면 스캔 결과에서
    // 빠지므로 자연히 재발송 대상에서도 제외된다.
    const LOT_ERROR_NOTIFIED_KEY = 'inj_lot_error_notified_v1';
    async function _notifyLotErrorInspectors(errors) {
        try {
            if (typeof AuthModule === 'undefined' || typeof AuthModule.sendSystemMessage !== 'function') return;
            if (typeof DB === 'undefined' || typeof Storage === 'undefined' || typeof Storage.getById !== 'function') return;

            const injErrors = errors.filter(e => String(e.src || '').indexOf('수입검사') === 0);
            if (!injErrors.length) return;

            let notifiedList = [];
            try { notifiedList = (await Storage.getConfigValue(LOT_ERROR_NOTIFIED_KEY)) || []; } catch (e) { /* 무시 */ }
            const notifiedSet = new Set(Array.isArray(notifiedList) ? notifiedList : []);

            const users = (AuthModule.getUsers && AuthModule.getUsers()) || [];
            let changed = false;

            injErrors.forEach(e => {
                const key = `${e.id}::${e.src}`;
                if (notifiedSet.has(key)) return;
                const insp = Storage.getById(DB.STORES.INJECTION_INSPECTIONS, e.id);
                const inspectorName = String((insp && insp.inspector) || '').trim();
                if (!inspectorName) return;
                const user = users.find(u => String(u.displayName || '') === inspectorName || String(u.username || '') === inspectorName);
                if (!user) return; // 검사자명이 사용자 계정과 매칭 안 되면 발송 대상 없음 — 조용히 건너뜀

                AuthModule.sendSystemMessage({
                    targetType: 'user',
                    targetId: user.id,
                    title: '사출 LOT 번호 형식 오류 확인 요청',
                    body: `${e.partName || '-'} · ${e.src}\n검사일자: ${e.date || '-'}\nLOT 값: ${e.original || '(없음)'}\n\n입력하신 사출 수입검사 기록의 LOT 번호 형식에 문제가 있습니다. 확인 후 수정해 주세요.`,
                    category: 'lot_error',
                    priority: 'high'
                });
                notifiedSet.add(key);
                changed = true;
            });

            if (changed) {
                try { await Storage.setConfigValue(LOT_ERROR_NOTIFIED_KEY, Array.from(notifiedSet)); } catch (e) { /* 무시 */ }
            }
        } catch (e) {
            console.warn('[LOT 오류 쪽지 발송]', e);
        }
    }

    return {
        init,
        loadSampleData,
        resetDB,
        applyCarModelUppercaseAll,
        goToLotRepairTab,
        goToLotErrorSource
    };
})();
