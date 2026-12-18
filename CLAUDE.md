# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 프로젝트 개요

사출 → 도장 → 레이저 → 출하까지 관리하는 MES. 브라우저 SPA(바닐라 JS, 번들러 없음) + Express API(`api-server/`) + MariaDB. NAS는 사진과 DB 백업 파일 보관용이다. 운영 서버는 Ubuntu `192.168.10.2`(웹 :80, API :3000).

```
생산계획 → 사출 입고검사 → 사출 창고/사출 작업 → 도장 작업 → 도장 검사 → 도장 출고
        → 레이저 대기/작업/검사 → 출하검사 대기 → 출하검사 → 제품 창고 → 제품 출고
```

## 명령어

```powershell
python -m http.server 8080          # 프런트 (start-local.bat)
cd api-server; npm install; npm start   # API :3000 (start-api-server.bat). DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME(기본 mes_db) 필요
node --check js/modules/<파일>.js    # 문법 검사
node scripts/verify-residual-lot-adjust.js   # 레이저 잔량 LOT 보정 검증 (laser-wip.js 로직의 복제본을 검사하므로 원본 수정 시 함께 갱신)
node scripts/verify-as-labels.js   # A/S 표기 회귀 검사 (위반 시 종료 코드 1). A/S 관련 코드를 고쳤으면 실행
.\deploy.ps1 -DryRun                # 배포 패키지 생성 (업로드 안 함)
.\deploy.ps1 [-SkipRestart] [-Message "..."]   # 실제 배포. 프런트만 바꿨으면 -SkipRestart
```

빌드·린트·테스트 프레임워크는 없다. 설치·systemd 설정은 `DEPLOY.md` 참고.

**`deploy.ps1`은 `-DryRun`을 포함해 실행 즉시 `git add -A` + 커밋부터 한다.** 작업 트리의 미추적 폴더·임시 파일까지 커밋되므로 `git status`를 먼저 확인한다. 배포는 사용자가 지시할 때만 실행한다. `git push`만으로는 서버에 반영되지 않는다.

**로컬 실행 시 어느 DB에 붙는지 확인한다.** API 주소는 `window.__MES_API_BASE__` → `localStorage.__mes_api_base__` → 접속 호스트의 `:3000` 순이고, `file://`로 열면 운영 서버(`192.168.10.2:3000`)에 붙는다. 앱은 시작할 때 마이그레이션·임시계획 해제·재고 스냅샷 업로드로 **데이터를 쓰므로**, 운영 API에 연결한 채 개발 코드를 열지 않는다.

기준 브랜치는 `korea`다 (`main`은 오래전에 멈췄다). 원격 이름은 `sunyoung`.

## 아키텍처

### 로드와 라우팅

- ES 모듈을 쓰지 않는다. `index.html`의 `<script>` 순서가 의존 관계이고, 각 파일은 IIFE로 감싸 전역 상수 하나(또는 몇 개)만 노출한다.
- `app.js`: `Storage.init` → `registerModules()` → 초기 데이터 대기 → `AuthModule.init` → 1회성 마이그레이션 → `Router.init`.
- 페이지 모듈 계약은 **`render(container)`** 이다. 다른 창의 저장을 반영할 때 탭 상태를 유지해야 하면 `refreshInPlace(container)`도 구현한다.
- `production_mgmt_v91.js`는 `Router.registerLazy`로 지연 로드한다. `production_mgmt.js`, `injection.js` 등 `index.html`/`app.js`에서 참조되지 않는 파일은 **죽은 코드**이므로, 수정 전에 실제 로드되는 파일인지 확인한다.
- 한 영역이 여러 파일로 나뉘어 있다 (예: 사출은 `injection_part1~3.js`, `injection_work.js` 등). 파일 대부분이 수천~수만 줄이므로 검색으로 위치를 찾고 부분만 읽는다.
- **화면 모듈은 대시보드를 띄운 뒤 로드한다.** `index.html`에는 코어(라이브러리·`auth`·`router`·`dashboard`·`status-monitor`·`board` 등)만 `<script>`로 두고, 나머지 화면 모듈은 `app.js`의 `BUNDLE_SCRIPTS`(원래 `<script>` 순서 그대로)를 `Router.registerLazyFallback`으로 로드한다. 등록되지 않은 페이지를 열면 라우터가 번들을 먼저 받고, 부팅 후 한가할 때 미리 받아 둔다. 번들 로드 직후 `_onBundleLoaded`가 모듈 등록과 시작 작업(품질 이슈 감시·재고 스냅샷·임시계획 해제)을 한다. 코어(대시보드 등)에서 번들 모듈을 부를 때는 `typeof X !== 'undefined'` 가드를 두고 `Router.ensureLazyLoaded('<페이지id>')`로 먼저 받는다.
- 새 페이지: `js/modules/`에 파일 → `app.js`의 `BUNDLE_SCRIPTS`에 `'js/modules/x.js?v=1'`(의존하는 파일 뒤에)와 사이드바 `data-page` → `registerBundleModules()`에 등록. 코어에 넣어야 하는 경우에만 `index.html`에 `<script>`.

### 데이터 레이어

모듈 → `Storage`(`storage.js`, 메모리 캐시) → `ApiClient`(`api-client.js`) → `server.js` → MariaDB. 모듈은 `Storage`만 쓴다. IndexedDB는 꺼져 있고(`USE_INDEXEDDB = false`) `db.js`는 **`DB.STORES` 스토어 목록의 원본**으로 남아 있다.

- 서버는 범용 문서 저장소다. 레코드는 `mes_documents(id, store_name, data JSON)`, 설정은 `mes_config(key, value)`. 필드 추가에는 서버 변경이 필요 없다.
- 읽기(`getAll`, `getById`)는 동기 캐시 조회, 쓰기(`add`/`update`/`remove`)는 async이며 API 성공 후 캐시에 반영한다. 항상 `await`한다. 쓰기가 연결 문제로 실패하면 새로고침 전까지 모든 쓰기가 차단된다.
- `executeTransaction`은 DB 트랜잭션이 **아니다**. API를 순차 호출하고 실패 시 캐시만 롤백하므로 앞서 성공한 쓰기는 서버에 남는다. `saveAll`(`/bulk`)은 해당 스토어를 전부 지우고 다시 넣는다.
- 우선순위 스토어 외에는 백그라운드로 로드된다. 빈 배열이 "데이터 없음"을 뜻하지 않을 수 있으므로, 차이 계산이나 자동 보정 전에는 `Storage.isStoreReady` / `areStoresReady`를 확인한다.
- 설정은 `app_config` 문서 하나에 몰려 있다. 키 하나는 `getConfigValue`/`setConfigValue`로 다루고, 큰 값(이미지 등)은 `getConfigDoc`/`setConfigDoc`로 별도 행에 저장한다.
- 사진 필드는 목록 조회에서 빠진다(`server.js`의 `PHOTO_FIELDS`). 사진을 쓰는 화면은 `router.js`의 `_photoStoresForPage`에 등록해야 한다.
- 파생 데이터 동기화는 `storage:changed` 이벤트(수정·삭제 시 발생, 추가는 발생 안 함)를 사용한다.
- `add`는 내용이 같은 연속 요청을 합친다. 저장 버튼은 `UIUtils.guardClick`으로 감싼다.
- `defect_types`는 설정 화면 외에서 쓰면 `Storage`가 차단한다.

## 코드 규칙

- 권한은 접근 / 입력(신규 등록, `AuthModule.canWritePage(pageId)`) / 수정(등록된 기록의 수정·삭제·수량 보정, `AuthModule.canAdjustPage(pageId)`) 3가지다. 수정·삭제·보정 버튼을 새로 만들면 그 함수를 `js/edit-guard.js` 목록에 추가한다. 관리자 확인은 삭제, 일괄 초기화, 권한 관리 같은 파괴적 작업에만 둔다.
- 재고·잔량·LOT 계산을 바꿀 때는 특정 표시 품목만 고치지 말고 모든 제품·컬러·LOT·진입 경로에 적용한다. 요약, LOT 상세, 이력, 선택 대화상자, 저장 검증이 같은 계산 원천과 단위를 써야 한다.
- **A/S 품목구분은 `'A/S품'` 하나로만 저장·표시하고, 판정은 `ItemType.isAs(값)`(`js/item-type.js`)으로만 한다.** `'A/S'`, `'A/S용'`, `'AS'` 문자열 비교나 `startsWith('A')` 판정을 새로 쓰지 않는다. 예전 표기는 읽을 때만 `isAs`/`norm`이 받아 준다. A/S품은 `as-warehouse`(A/S 창고) 화면에서 모아 보고, 완제품 창고·사출 창고에서는 뺀다(재고 계산은 같은 모듈을 필터로 재사용).
- LOT를 특정할 수 없는 수동 조정은 "LOT 미지정"으로 드러낸다. 실제 LOT에 임의 배정하지 않는다.
- CSS 변수(`--accent-*`, `--bg-*`)를 사용한다. Chart.js 인스턴스는 다시 그리기 전에 `.destroy()`한다.
- 표를 만들거나 고칠 때는 `table-layout` 스킬, 한글 깨짐은 `coding` 스킬을 따른다. 소스는 UTF-8이다 (PowerShell 5.1의 `Set-Content` 기본 인코딩 주의).

## 캐시 갱신

`index.html`/`js/app.js`의 `?v=` 숫자는 수동 관리하지 않는다. `deploy.ps1`이 배포 사본에서 파일 내용 해시로 덮어쓰고(`scripts/stamp-asset-versions.ps1`), `version.json` + `js/version-check.js`가 열려 있는 화면에 새 버전 배너를 띄운다. 새 `<script>`에는 `?v=1` 같은 임시 값만 붙이면 된다.
