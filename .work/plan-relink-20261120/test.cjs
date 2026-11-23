const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const {JSDOM} = require('jsdom');
const root = String.raw`F:\AI\생산일보`;
const workDir = path.join(root, '.work', 'plan-relink-20261120');
const text = fs.readFileSync(path.join(root, 'js/modules/painting.js'), 'utf8').replace(/\r\n/g, '\n');
const start = text.indexOf('const PaintingWorkModule = (function() {');
const end = text.indexOf('const PaintingInspectionModule =', start);
assert(start >= 0 && end > start, '실제 모듈 경계');
let moduleSource = text.slice(start, end).replace('const PaintingWorkModule =', 'window.TestedPaintingWorkModule =');
moduleSource = moduleSource.replace(/    _registerPaintNotifyCollectors\(\);\s+return \{/, `    _registerPaintNotifyCollectors();
    return {
        __test: {
            candidates: _workPlanCandidates, defaultId: _workPlanDefaultId, html: _workEditPlanSectionHtml,
            patch: _workUncancelPatch, save: _saveWorkEditWithPlan, row: _buildWorkListRowHtml,
            installStubs: function () {
                _collectLots = function () { return [{ lotNo: '261117', qty: 2592, partName: 'RAIL COVER BEZEL - RH', color: 'CROM' }]; };
                _confirmUnverifiedLots = async function () { return true; };
                _findLineTimeOverlap = function () { return null; };
                _getSelectedNotifyUsers = function () { return []; };
                _deductReworkWip = async function () {};
                _attachQualityIssueToWork = function () {};
                _showInspectionSyncModal = function () {};
                loadAll = function () {};
            }
            , installRenderStubs: function () {
                _buildWorkAlerts = function () { return ''; };
                _buildEditLotOptionsHtml = function () { return '<option value="261117">261117</option>'; };
                _buildLotRow = function () { return '<div class="pw-lot-row"><select class="pw-lot-sel"><option value="261117">261117</option></select></div>'; };
                _resolveInjPartNameForWork = function () { return 'RAIL COVER BEZEL - RH'; };
                _buildNotifySelectorHtml = function () { return ''; };
                _buildUnmatchedInboundWarningHtml = function () { return ''; };
                _lotFlowStepHeaderHtml = function () { return ''; };
                _workQtys = function (work) { return {inputQty:work.inputQty,productionQty:work.productionQty}; };
                _updateLotSummary = function () {};
                checkQtyDiff = function () {};
                checkPlanQtyDiff = function () {};
                checkOverPlanQty = function () {};
                _workStdTime = function () { return {stdMin:108,actualMin:120,qty:2592,cvt:16,ct:40,eff:90}; };
                _workGapBefore = function () { return 0; };
            }
        },`);
assert(moduleSource.includes('__test: {'), '테스트 훅 삽입');
const workBase = {id:'w1', date:'2026-11-19', line:'도장-B', carModel:'RIVN', partName:'RAIL COVER BEZEL - RH [BB]', color:'B.B', inputQty:2592, productionQty:2592, workers:10, startTime:'09:00', endTime:'11:00', lots:[{lotNo:'261117',qty:2592}], cancelled:true, type:'취소', cancelReason:'생산계획 변경', cancelledAt:'2026-11-20T10:00:00', inspectionStatus:'completed'};
const planBase = {id:'p-new', date:'2026-11-19', line:'도장-B', carModel:'RIVN', partName:workBase.partName, color:'B.B', startTime:'14:55', endTime:'16:43', planQty:3000, status:'대기', updatedAt:'2026-11-20T11:00:00'};
function setup(plans, work=workBase, admin=true) {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {runScripts:'outside-only', url:'https://isolated.invalid/'});
    const w = dom.window;
    const stores = {production_plans: structuredClone(plans), painting_work:[structuredClone(work)], painting_inspections:[{id:'inspection1',workId:work.id,quantity:2592}], injection_inventory:[{id:'stock',quantity:2592,type:'取引保持'}], painting_input_inventory:[{id:'input',quantity:2592}]};
    const writes=[], messages=[];
    const keys={PRODUCTION_PLANS:'production_plans', PAINTING_WORK:'painting_work', PAINTING_INSPECTIONS:'painting_inspections', INJECTION_INVENTORY:'injection_inventory', PAINTING_INPUT_INVENTORY:'painting_input_inventory', PRODUCTS:'products', INJECTION_MATERIALS:'injection_materials'};
    w.DB={STORES:new Proxy(keys,{get:(t,k)=>t[k]||String(k).toLowerCase()})};
    w.AuthModule={isAdminUser:()=>admin, getCurrentUser:()=>({role:admin?'admin':'paint_line_op',displayName:admin?'관리자':'작업자'}),canWritePage:()=>true};
    w.UIUtils={sameCarModel:(a,b)=>String(a).trim().toLowerCase()===String(b).trim().toLowerCase(),formatNumber:n=>Number(n).toLocaleString('en-US'),now:()=> '2026-11-20T14:00:00',toast:(m,t)=>messages.push({m,t}),closeAllModals:()=>{},carModelLabel:x=>x,sortCarModels:x=>x};
    w.Storage={
        getAll:store=>stores[store]||[],getById:(store,id)=>(stores[store]||[]).find(r=>String(r.id)===String(id))||null,
        update:async(store,id,patch)=>{writes.push({store,id,patch:JSON.parse(JSON.stringify(patch))});if(w.__failStore===store)throw new Error('격리 API 실패');const index=(stores[store]||[]).findIndex(r=>r.id===id);if(index<0)throw new Error('missing row');const row=Object.assign({},stores[store][index],structuredClone(patch));stores[store][index]=row;return row;},
        refresh:async()=>{},
    };
    w.fetch=()=>{throw new Error('테스트에서 네트워크 연결 금지');};
    w.confirm=()=>true;
    w.eval(moduleSource);
    const module = w.TestedPaintingWorkModule;
    module.__test.installStubs();
    return {dom,w,module,t:module.__test,stores,writes,messages};
}
function form(env, selected) {
    const {w}=env;
    const vals={editPwCarModel:workBase.carModel, editPwPartName:workBase.partName, editPwColor:workBase.color,editPwInputQty:2592,editPwProdQty:2592,editPwWorkers:10,editPwStartTime:'09:00',editPwEndTime:'11:00',editPwNote:'확인한 수정 계획'};
    w.document.body.innerHTML=Object.entries(vals).map(([id,value])=>`<input id="${id}" value="${value}">`).join('')+env.t.html(env.stores.painting_work[0])+`<button onclick="PaintingWorkModule.saveEdit('w1')">저장</button>`;
    const select=w.document.getElementById('editPwLinkedPlanId');
    if(select && selected!==undefined)select.value=selected;
}
const results=[];
async function test(name, run){await run();results.push(name);console.log('PASS',name);}
(async()=>{
 await test('실제 시간·수량이 다른 정상 수정 계획을 후보로 찾고 초기 선택',async()=>{const e=setup([planBase]);assert.equal(e.t.candidates(workBase).length,1);assert.equal(e.t.defaultId(workBase,e.t.candidates(workBase)),'p-new');form(e);assert.equal(e.w.document.getElementById('editPwLinkedPlanId').value,'p-new');e.dom.window.close();});
 await test('정상 계획 재연결 저장: planId 저장 + 실적 취소 해제 + 외관검사/재고 불변',async()=>{const e=setup([planBase]);const before=structuredClone([e.stores.painting_inspections,e.stores.injection_inventory,e.stores.painting_input_inventory,e.stores.production_plans]);form(e);await e.module.saveEdit('w1');const row=e.stores.painting_work[0];assert.equal(row.planId,'p-new');assert.equal(row.cancelled,false);assert.notEqual(row.type,'취소');assert.equal(row.inspectionStatus,'completed');assert.deepEqual([e.stores.painting_inspections,e.stores.injection_inventory,e.stores.painting_input_inventory,e.stores.production_plans],before);assert(e.messages.some(x=>x.m.includes('실적의 계획 취소를 해제')));assert.equal(e.writes.length,1);e.dom.window.close();});
 await test('이미 정상인 계획 ID에 연결된 취소 실적도 복구',async()=>{const e=setup([planBase],{...workBase,planId:'p-new',status:'취소'});form(e);await e.module.saveEdit('w1');assert.equal(e.stores.painting_work[0].cancelled,false);assert.equal(e.stores.painting_work[0].status,'완료');e.dom.window.close();});
 await test('삭제된 구 계획 ID를 신규 유효 계획 ID로 교체',async()=>{const e=setup([planBase],{...workBase,planId:'p-removed'});form(e);await e.module.saveEdit('w1');assert.equal(e.stores.painting_work[0].planId,'p-new');assert.equal(e.stores.painting_work[0].cancelled,false);e.dom.window.close();});
 await test('동일 슬롯 구 문서 제외 및 최신 유효 문서 선택',async()=>{const old={...planBase,id:'p-old',cancelled:true,status:'취소',updatedAt:'2026-11-19T10:00:00'};const e=setup([old,planBase]);assert.equal(e.t.candidates(workBase).length,1);assert.equal(e.t.candidates(workBase)[0].id,'p-new');e.dom.window.close();});
 await test('복수 유효 계획이면 임의 연결/복구 금지, 직접 선택 후 저장',async()=>{const p2={...planBase,id:'p2',startTime:'17:00'};const e=setup([planBase,p2]);form(e);assert.equal(e.w.document.getElementById('editPwLinkedPlanId').value,'');await e.module.saveEdit('w1');assert.equal(e.writes.length,0);form(e,'p2');await e.module.saveEdit('w1');assert.equal(e.stores.painting_work[0].planId,'p2');e.dom.window.close();});
 await test('다른 작업일·라인·차종 계획은 선택 대상에서 제외',async()=>{const e=setup([{...planBase,date:'2026-11-20',id:'date'},{...planBase,line:'도장-A',id:'line'},{...planBase,carModel:'OTHER',id:'car'}]);assert.equal(e.t.candidates(workBase).length,0);form(e);await e.module.saveEdit('w1');assert.equal(e.writes.length,0);e.dom.window.close();});
 await test('품명/색상 변경 계획은 자동 연결하지 않으며 수동 선택 시 확인 필요',async()=>{const p={...planBase,partName:'RAIL COVER BEZEL - RH',color:'BB'};const e=setup([p]);form(e);assert.equal(e.w.document.getElementById('editPwLinkedPlanId').value,'');form(e,'p-new');e.w.confirm=()=>false;await e.module.saveEdit('w1');assert.equal(e.writes.length,0);e.w.confirm=()=>true;await e.module.saveEdit('w1');assert.equal(e.stores.painting_work[0].planId,'p-new');e.dom.window.close();});
 await test('취소 계획 직접 선택: 계획 복구 먼저, 실적 한 번 저장',async()=>{const p={...planBase,cancelled:true,status:'취소',cancelledPreviousStatus:'진행'};const e=setup([p]);form(e);assert.equal(e.w.document.getElementById('editPwLinkedPlanId').value,'');form(e,'p-new');await e.module.saveEdit('w1');assert.equal(e.stores.production_plans[0].status,'진행');assert.equal(e.stores.painting_work[0].cancelled,false);assert.deepEqual(e.writes.map(x=>x.store),['production_plans','painting_work']);e.dom.window.close();});
 await test('계획 복구 API 실패 시 실적은 취소 유지, 성공 메시지 없음',async()=>{const e=setup([{...planBase,cancelled:true,status:'취소'}]);form(e,'p-new');e.w.__failStore='production_plans';await e.module.saveEdit('w1');assert.equal(e.stores.painting_work[0].cancelled,true);assert.equal(e.writes.length,1);assert(e.messages.some(x=>x.t==='error'));assert(!e.messages.some(x=>x.t==='success'));assert.equal(e.w.document.querySelector('button[onclick^="PaintingWorkModule.saveEdit"]').disabled,false);e.dom.window.close();});
 await test('실적 API 실패 시 취소 유지, 조회 재확인 안내 및 저장 잠금 해제',async()=>{const e=setup([planBase]);form(e);e.w.__failStore='painting_work';await e.module.saveEdit('w1');assert.equal(e.stores.painting_work[0].cancelled,true);assert.equal(e.stores.painting_work[0].planId,undefined);assert(!e.messages.some(x=>x.t==='success'));assert.equal(e.w.document.querySelector('button[onclick^="PaintingWorkModule.saveEdit"]').disabled,false);e.dom.window.close();});
 await test('관리자 아닌 사용자는 취소 복구/계획 재연결 불가',async()=>{const e=setup([planBase],workBase,false);form(e);assert.equal(e.w.document.getElementById('editPwLinkedPlanId'),null);await e.module.saveEdit('w1');assert.equal(e.writes.length,0);await assert.rejects(e.t.save(workBase,{},'p-new','작업자','now'),/관리자/);e.dom.window.close();});
 await test('연결할 계획 없는 취소 실적은 복구 차단',async()=>{const e=setup([]);await assert.rejects(e.t.save(workBase,{},null,'관리자','now'),/생산계획/);assert.equal(e.writes.length,0);e.dom.window.close();});
 await test('재저장해도 취소 해제 이력 중복 없음',async()=>{const e=setup([planBase]);form(e);await e.module.saveEdit('w1');form(e);await e.module.saveEdit('w1');assert.equal(e.stores.painting_work[0].cancelRestoreHistory.length,1);assert.equal(e.stores.painting_work[0].cancelReason,'');e.dom.window.close();});
 await test('정상 실적의 일반 수정 저장은 기존 계획/검사 상태 유지',async()=>{const e=setup([],{...workBase,cancelled:false,type:null,planId:'p-original',inspectionStatus:'completed'});form(e);await e.module.saveEdit('w1');assert.equal(e.stores.painting_work[0].planId,'p-original');assert.equal(e.stores.painting_work[0].inspectionStatus,'completed');assert(e.messages.some(x=>x.t==='success'));e.dom.window.close();});
 await test('선택 후 삭제된 계획은 저장 차단',async()=>{const e=setup([planBase]);form(e);e.stores.production_plans=[];await e.module.saveEdit('w1');assert.equal(e.writes.length,0);e.dom.window.close();});
 await test('동시 저장 클릭은 쓰기를 한 번만 실행',async()=>{const e=setup([planBase]);form(e);await Promise.all([e.module.saveEdit('w1'),e.module.saveEdit('w1')]);assert.equal(e.writes.length,1);e.dom.window.close();});
 for (const route of ['openWorkEditPage','edit']) {
  await test('실제 수정 화면 '+route+'의 계획 선택 UI 렌더·저장',async()=>{
   const e=setup([planBase]);e.t.installRenderStubs();
   e.w.UIUtils.openModal=opts=>{e.w.document.body.innerHTML=opts.body+opts.footer;};
   e.w.UIUtils.showModal=(title,body,footer)=>{e.w.document.body.innerHTML=body+footer;};
   e.module[route]('w1');
   assert.equal(e.w.document.querySelectorAll('#editPwLinkedPlanId').length,1);
   assert.equal(e.w.document.getElementById('editPwLinkedPlanId').value,'p-new');
   assert.equal(e.w.document.getElementById('editPwPlanWorkId').value,'w1');
   await e.module.saveEdit('w1');assert.equal(e.stores.painting_work[0].cancelled,false);
   assert.equal(e.stores.painting_work[0].planId,'p-new');e.dom.window.close();
  });
 }
 await test('계획 후보 새로고침: 최신 수량 반영 및 선택 유지',async()=>{
  const e=setup([planBase]);form(e);let refreshCount=0;
  e.w.Storage.refresh=async(store)=>{assert.equal(store,'production_plans');refreshCount++;e.stores.production_plans=[{...planBase,planQty:4000}];};
  await e.module.refreshEditPlanCandidates();assert.equal(refreshCount,1);
  const select=e.w.document.getElementById('editPwLinkedPlanId');assert.equal(select.value,'p-new');
  assert(select.textContent.includes('4,000 EA'));assert.equal(select.disabled,false);assert.equal(e.writes.length,0);e.dom.window.close();
 });
 await test('계획 후보 새로고침: 삭제된 선택 대신 새 유효 계획 제시',async()=>{
  const e=setup([planBase]);form(e);e.w.Storage.refresh=async()=>{e.stores.production_plans=[{...planBase,id:'p-replacement'}];};
  await e.module.refreshEditPlanCandidates();assert.equal(e.w.document.getElementById('editPwLinkedPlanId').value,'p-replacement');
  assert.equal(e.writes.length,0);e.dom.window.close();
 });
 await test('계획 후보 조회 실패: 입력 잠금 해제·오류 안내·저장 없음',async()=>{
  const e=setup([planBase]);form(e);e.w.Storage.refresh=async()=>{throw new Error('격리 조회 실패');};
  await e.module.refreshEditPlanCandidates();assert.equal(e.w.document.getElementById('editPwLinkedPlanId').disabled,false);
  assert(e.messages.some(x=>x.t==='error'&&x.m.includes('조회 실패')));assert.equal(e.writes.length,0);e.dom.window.close();
 });
 await test('생산계획 선택 변경: 계획 취소 해제 안내와 미선택 경고',async()=>{
  const e=setup([{...planBase,cancelled:true,status:'취소'}]);form(e,'p-new');e.module.onEditPlanSelectionChange();
  assert(e.w.document.getElementById('editPwPlanLinkHelp').textContent.includes('계획 자체의 취소도 해제'));
  e.w.document.getElementById('editPwLinkedPlanId').value='';e.module.onEditPlanSelectionChange();
  assert(e.w.document.getElementById('editPwPlanLinkHelp').textContent.includes('복구할 수 없습니다'));
  assert.equal(e.writes.length,0);e.dom.window.close();
 });
 await test('실제 실적 목록 행: 재연결 저장 후 계획 취소 배지 제거',async()=>{
  const e=setup([planBase]);e.t.installRenderStubs();
  assert(e.t.row(e.stores.painting_work[0]).includes('>계획 취소</span>'));
  form(e);await e.module.saveEdit('w1');const saved=e.stores.painting_work[0];
  assert.equal(saved.planId,'p-new');assert(!e.t.row(saved).includes('>계획 취소</span>'));
  assert.equal(saved.inspectionStatus,'completed');e.dom.window.close();
 });
 // 두 실제 수정 화면이 신규 선택 UI를 렌더하는지 소스 경로도 검증.
 assert.equal((text.match(/_workEditPlanSectionHtml\(d\) \+/g)||[]).length,2);
 assert(text.includes('onEditPlanSelectionChange,\n        refreshEditPlanCandidates,'));
 assert(!text.includes('_planForEditRestore'));
 fs.writeFileSync(path.join(workDir,'test-results.json'),JSON.stringify({network:'disabled',cases:results.length,passed:results,notes:'jsdom + 실제 PaintingWorkModule, Storage/UI 및 LOT 검증 의존성만 격리 mock. 운영 DB/API 미접속.'},null,2),'utf8');
 console.log('ALL PASS:',results.length,'cases; 운영 API/DB 쓰기 없음');
})().catch(error=>{console.error(error);process.exitCode=1;});
