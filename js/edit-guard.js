/**
 * 수정 권한 검사 — 권한은 접근 / 입력(신규 등록) / 수정(등록된 기록의 수정·삭제·수량 보정) 3가지다.
 *
 * 화면마다 검사를 흩어 넣지 않고, "등록된 기록을 고치는 동작"을 아래 목록 한 곳에 모아
 * 해당 모듈 함수를 감싼다. 수정·삭제·보정 버튼을 새로 만들면 여기에 함수 이름을 추가한다.
 * 입력 중인 폼의 줄 삭제·취소·임시저장 삭제처럼 저장된 기록을 바꾸지 않는 동작은 넣지 않는다.
 */
const EditGuard = (() => {
    /* 항상 수정인 동작 (공백 구분) */
    const ALWAYS = {
        AsLayoutModule: '_delArrow delBox',
        InjectionLayoutModule: '_delArrow delBox',
        LaserLayoutModule: '_delArrow delBox',
        PaintLayoutModule: '_delArrow delBox',
        JigLayoutModule: 'delBox',
        InjectionRoomLayoutModule: '_rackRowDelete delBox editRackItems',
        BoardModule: '_deletePost _deleteReply openEditModal',
        CertEvalModule: 'remove',
        CertLedgerModule: 'remove',
        CertMultiskillAnalysisModule: 'remove removeProcess',
        CertMultiskillEvalModule: 'remove',
        CertStandardModule: 'remove',
        DailyManpowerModule: 'removeOutsourcing saveOutsourcingEdit toggleOutsourcingActive',
        GaugeRRAttributeModule: 'remove',
        GaugeRRVariableModule: 'remove',
        DischargeFacilityModule: '_delete _openMaster',
        DryingStdModule: 'deleteHistory editDocInfo',
        RobotPgStdModule: 'deleteHistory toggleEditMode',
        EquipmentOeeModule: 'remove',
        FireEduModule: '_del _edit',
        FireFacilityCheckModule: '_del _edit',
        FiveSModule: 'editInsp removeInsp removeIssue',
        ImprovementActivityModule: 'remove',
        InjIncomingStdModule: 'deleteStd',
        InjectionIncomingModule: '_confirmPartChangeSave _doDelete _finalizeDeleteInspection _persistInspEditOnly _persistInspEditWithStock confirmDelete saveEdit',
        InjectionWarehouseModule: '_confirmRemoveDismissedPendingLot _runBulkCleanup cancelSiteReturn clearTestInspections confirmBulkDeletePending confirmDeleteDuplicateInbound confirmDeleteLot deleteAliasColorRecords deleteBaselineRecord deleteInvalidColorRecords deleteInventoryRecord deleteProductColorRecords discardMisroutedReturn dismissPendingLot editReservedPlan fixCorruptedQtyFields fixPartNameMismatch openBulkDeletePendingModal openColorCleanupModal openDeleteLotModal openEditBaselineModal openInspectionForLot openLotEditModal openPartNameMismatchModal openStockCountModal remove removeDismissedPendingLot removeReservedPlan revertSiteReturnBadRecords saveEdit saveEditBaseline saveLotEdit',
        InjectionWipModule: 'deleteRecord openEditModal',
        InjectionWorkLogModule: 'edit editMold editRawMat remove removeMold removeRawMat saveEdit saveMoldEdit saveRawMatEdit',
        JigModule: 'clearJigMasterPhoto editOrdering enableJigMasterEdit fixUnmatchedJigPartNames openPreMesBaselineBulkModal remove removeHistory removeLog removeOrdering saveEdit syncFromPaintingWork',
        LaserEquipmentHistoryModule: 'remove',
        LaserJigCleaningModule: 'remove',
        LaserJigMasterModule: 'remove',
        LimitSamplesModule: 'remove',
        LaserInspectionModule: '_confirmDeleteStandbyWork _deleteStandbyWork edit remove',
        LaserStandbyModule: 'deleteFlowRecord deleteUnmatchedAction openInboundConfirmModal saveAdjustModal saveBulkStocktake saveEditHistoryRecord saveUnmatchedActionEdit',
        LaserWipModule: 'confirmDeleteUnassignedResidual deleteUnmatchedAction openEditManualEntry openEditResidualManualEntry openResidualBulkCleanup removeManualEntry removeResidualManualEntry saveAdjustAfterLaserLotModal saveAdjustAfterLaserModal saveAdjustResidualLotModal saveAdjustResidualModal saveAdjustResidualSingleLotModal saveEditLaserWorkIdentity saveEditManualEntry saveEditResidualManualEntry saveResidualBulkCleanup saveUnmatchedActionEdit',
        LaserWorkModule: 'remove',
        MSDSModule: '_deleteFile _edit',
        PPEStandardModule: '_edit',
        SafetyStandardModule: '_edit',
        SafetyRulesModule: '_del _edit',
        PaintIncomingInspectionModule: '_doDelete confirmDelete saveEdit',
        PaintInventoryModule: '_openDetailAdjust _saveDetailAdjust cancelAllPaintInspectionStandby cancelPaintInspectionStandby deleteInventoryRecord edit remove saveEdit setTemperatureStandardEdit',
        PaintMixModule: 'deleteAsResidual deleteMixResidual edit remove removeAllWork removeFormula removeUsage removeWork saveEdit saveMixResidualAdjust saveResidualAdjust',
        PaintingInputModule: 'cancelPendingShipment openSiteStocktake saveSiteStocktake',
        PaintingInspectionModule: '_submitEditInspection removeFromInspectionWaiting',
        PaintingOutgoingModule: 'remove',
        PaintingWorkModule: '_matHistDelete _matHistEdit _matHistSaveEdit confirmDeletePlan deletePlan openLotActualQtyModal openWorkEditPage removeWork revertConfirmedSiteReturnsForWork saveEdit',
        ProdConditionsModule: 'edit editPreset openTemplateItemsModal remove removeColorStd removeCsMapping removePreset saveEdit',
        ProdEquipmentModule: 'deleteEquip deleteEquipManual deleteEquipProfile deleteRepair editEquip openSQStdModal openSpecModal removeActivatedCarbon removeAirFilter removeCheckItem removeCheckRec removeConveyorSection removeDowntime removeDryerClean removeIllumination removeIssue removeSQLog removeSpare removeSupplyFilter removeTempProfile toggleConveyorEdit toggleEquipEditMode toggleLayoutEdit',
        ProdQualityModule: 'applySameColorConflictsToAll deleteCheckedMasterItems deleteCheckedPresetItems deleteCheckedTemplateItems deleteOrphanSameColorTemplates deleteUserPreset remove removeWorkLog saveEdit savePresetEdit',
        ProdStandardsModule: '_deleteTdsInModal _openCustomDbStdEditor _openCustomWebStdEditor _removeProcessStandardByTemplate _removeProcessStandardProcess _removeProcessStandardStation _saveCustomStandardEdit _smShowForm _toggleProcessStandardMoveEdit deletePfmeaTemplate deleteProcessFlowPreset deleteProcessFlowStationCard deleteStandardRow openPaintTdsEdit',
        ProdSubMaterialsModule: 'edit editType openSelectionStandardEditModal remove removeType saveEdit saveTypeEdit',
        ProductOutgoingModule: 'edit remove saveEdit',
        ProductWarehouseModule: '_auditApply _auditRevert _openLotAdjust _openLotEdit _saveLotAdjust saveStockAdjustment',
        ProductionPlanModule: 'removeSlot',
        QualityPerformanceModule: 'edit remove saveEdit',
        RawMaterialInventoryModule: 'remove',
        ReworkWipModule: 'applyNegativeCleanup deleteFromDetail deleteRecord openAdjustModal openEditFromDetail openEditModal saveAdjust',
        SalesDeliveryModule: 'edit remove saveEdit',
        SalesDeliveryPlanModule: '_deleteCurrentPreset _deletePresetByKey deleteOrphanPlanGroup deleteOrphanPlans remove saveEdit',
        SalesOutsourcingModule: 'removePartner',
        SalesPurchaseModule: 'edit remove saveEdit',
        SalesTodayShipmentModule: 'openCustomerEdit remove saveCustomerEdit',
        SettingsModule: 'applyInvPartNameEdit bulkSetSharedPaintItemType deleteRole deleteUnlinkedPaintFromValidation deleteUser editInjectMat editInspector editOperator editPaint editProcess editProduct editSubProcess openBulkFixPaintRefModal openInvPartNameEditModal removeCertification removeDefect removeDocumentDesign removeDocumentElement removeInjectMat removeInspector removeOperator removePaint removePhotoDir removeProcess removeProduct removeRawMat removeSubProcess repairInjLotNumbers updateSubProcess',
        ShippingCertificateModule: 'openStandardManager removeManual removeStandard',
        ShippingInspectionModule: 'deleteHistory openHistoryEdit saveHistoryEdit',
        ShippingReliabilityModule: 'remove',
        ShippingStandbyModule: 'auditRemoveDup deleteShippingStandard removeStandby',
        WastewaterModule: '_deleteCell _deleteDaily _editDaily',
        WorkStandardModule: 'remove',
        WorkTrainingModule: 'removeMaterial removeRecord',
    };

    /* 신규와 수정이 같은 함수 — n번째 인자(대상 ID)가 있을 때만 수정 */
    const BY_ARG = {
        CertEvalModule: { openModal: 0 },
        CertLedgerModule: { openModal: 0 },
        CertMultiskillAnalysisModule: { openModal: 0 },
        CertMultiskillEvalModule: { openModal: 0 },
        CertStandardModule: { openModal: 0 },
        GaugeRRAttributeModule: { openModal: 0 },
        GaugeRRVariableModule: { openModal: 0 },
        LaserEquipmentHistoryModule: { openModal: 0 },
        LaserJigCleaningModule: { openModal: 0 },
        LaserJigMasterModule: { openModal: 0 },
        LimitSamplesModule: { openModal: 0 },
        FireExtCheckModule: { _openUnit: 0 },
        FiveSModule: { openIssueModal: 0 },
        ImprovementActivityModule: { openProposalModal: 0 },
        ShippingReliabilityModule: { openTest: 0 },
        ShippingStandbyModule: { openShippingStandardEditor: 0 },
        SalesOutsourcingModule: { openPartnerModal: 0 },
        SalesTodayShipmentModule: { openForm: 0 },
        WorkTrainingModule: { openMaterial: 0 },
        WorkStandardModule: { openEditor: 0 },
        PaintMixModule: { openFormulaModal: 0, openUsageModal: 0, openMixResidualAdjust: 0 },
        ProdEquipmentModule: {
            openCheckItemModal: 0, openCheckRecModal: 0, openDowntimeModal: 0, openEquipProfileModal: 0,
            openIssueModal: 0, openRepairModal: 0, openSQLogModal: 0, openSpareModal: 0, openTempProfileModal: 0,
        },
        ProdStandardsModule: { openProcessFlowPresetModal: 0, openPfmeaEditor: 0 },
        ProdQualityModule: { openPresetEditModal: 0 },
        SettingsModule: { openRoleModal: 0, openUserModal: 0, openCertificationModal: 2 },
    };

    /* 지금 화면에서 수정할 수 있는가 (막히면 안내를 띄운다) */
    function allowed() {
        const page = (typeof Router !== 'undefined' && Router.getCurrentPage) ? Router.getCurrentPage() : '';
        // 권한 목록에 없는 화면은 설정할 방법이 없으므로 막지 않는다
        if (!AuthModule.ALL_PAGES.some(p => p.id === page)) return true;
        if (AuthModule.canAdjustPage(page)) return true;
        UIUtils.toast('수정 권한이 없습니다.', 'warning');
        return false;
    }

    function _wrap(mod, fn, isEdit) {
        const original = mod[fn];
        if (typeof original !== 'function' || original.__editGuarded) return;
        const guarded = function (...args) {
            if (!isEdit(args)) return original.apply(this, args);
            if (!allowed()) return undefined;
            // 수정 동작 안의 기존 "입력" 검사는 수정 권한으로 판정한다
            return AuthModule.runAsEdit(() => original.apply(this, args));
        };
        guarded.__editGuarded = true;
        mod[fn] = guarded;
    }

    function _module(name) {
        try { return new Function(`return typeof ${name} !== 'undefined' ? ${name} : null;`)(); }
        catch (e) { return null; }
    }

    /* 로드된 모듈을 감싼다. 지연 로드 모듈이 있어 클릭할 때마다 다시 확인한다(이미 감싼 함수는 건너뜀). */
    function apply() {
        Object.keys(ALWAYS).forEach(name => {
            const mod = _module(name);
            if (mod) ALWAYS[name].split(' ').forEach(fn => _wrap(mod, fn, () => true));
        });
        Object.keys(BY_ARG).forEach(name => {
            const mod = _module(name);
            if (!mod) return;
            Object.entries(BY_ARG[name]).forEach(([fn, i]) => _wrap(mod, fn, args => {
                if (!args[i]) return false;
                return !(fn === 'openPresetEditModal' && args[1] === 'view');
            }));
        });
    }

    // 캡처 단계라 버튼의 onclick보다 먼저 실행된다
    if (typeof document !== 'undefined') {
        document.addEventListener('click', apply, true);
        document.addEventListener('dblclick', apply, true);
    }

    return { apply, allowed, ALWAYS, BY_ARG };
})();
