'use strict';
const messages={V27_RETURN_ALREADY_APPLIED:['本装车单已返厂冲销，请查阅原更正记录。','This loading order was already reversed. View the existing correction.'],V27_CORRECTION_STATE_CONFLICT:['更正单或关联装车业务状态已变化，请重新核对。','The correction or related loading state has changed; please check again.'],V27_INDEPENDENT_CORRECTION_REVIEWER_REQUIRED:['更正申请必须由其他授权人员审批核查。','The correction requires independent authorized review.'],V27_CORRECTION_EVIDENCE_REQUIRED:['请提供实物退回核验依据。','Provide evidence that the goods were physically returned.'],V27_RETURN_LOCATION_REQUIRED:['退回货物须明确进入本项目启用的临时堆存区。','Returned goods require an active temporary storage area in this project.'],V27_PLAN_REOPEN_REQUIRED:['请核对正式出库状态，并先由授权人员重新开放已关闭的销售计划。','Check the posted stock issue state and have an authorized user reopen a closed sales plan.'],V27_COUNT_STATE_CONFLICT:['盘点阶段或版本已变化，请重新核对。','The stocktaking phase or version has changed; please check again.'],V27_INVALID_COUNT_SCOPE:['盘点范围、负责人或截止时间无效。','Invalid stocktaking scope, assignee or cutoff time.'],V27_DUPLICATE_OR_INVALID_COUNT_ROW:['盘点编号重复或录入无效；更正请关联原观察记录。','Duplicate or invalid count entry; corrections must reference the original observation.'],V27_INVALID_OBSERVATION_TIME:['清点时间须在快照开始后，且不能晚于当前时间。','The observation time must be after the snapshot and not in the future.'],V27_INVALID_GROSS_WEIGHT:['实盘毛重须大于0.0025吨，最多4位小数。','Actual gross weight must exceed 0.0025 MT with at most four decimal places.'],V27_INVALID_OBSERVATION_CORRECTION:['原观察记录已更正或更正依据缺失。','The original observation has already been corrected or the correction reason is missing.'],V27_INDEPENDENT_COUNT_REVIEWER_REQUIRED:['必须由未参与创建或清点的授权人员复核审批。','An authorized person independent of creation and counting must review this task.'],V27_COUNT_DIFFERENCES_REQUIRE_REVIEW:['请完成清点、处理重复与流转核查，并填写差异原因。','Complete counting, resolve duplicates and movement checks, and provide difference reasons.'],V27_COUNT_ADJUSTMENTS_PENDING:['差异处理尚未完成或调整单尚未审批生效。','Difference resolution or adjustment approval is still pending.'],V27_GAIN_DOCUMENT_REQUIRED:['盘盈须提供合法入库或来源单据依据。','Inventory gain requires a valid inbound or source document.'],V27_GROSS_BASIS_REQUIRED:['重量调整必须提供实测毛重并按0.0025吨扣重计算净重。','Weight adjustment requires measured gross weight and a 0.0025 MT packaging deduction.'],V27_USE_RELATED_WORKFLOW:['状态差异须在原业务流程核查，不得通过盘点强制改状态。','Investigate status differences in their original workflow; stocktaking cannot override business states.'],V27_USE_ADJUSTMENT_OR_RECOUNT:['数量、货位及重量差异须通过正式调整或有记录的复盘处理。','Quantity, location and weight differences require formal adjustment or an audited recount.'],V27_USE_STOCKTAKE_API:['本任务须使用新版盘点复核流程。','This task requires the current stocktaking review workflow.'],V27_DIFFERENCE_NOT_FOUND:['找不到对应的已审批差异。','The corresponding approved difference was not found.']};
Object.assign(messages,{
 V27_VEHICLE_CORRECTION_RETIRED:['车辆信息关联更正已停用。如有待处理的旧申请，请由有权人员驳回后再继续。',
  'Linked vehicle information correction has been discontinued. Ask an authorized reviewer to reject any open legacy request before proceeding.',
  'La correction des informations du véhicule est désactivée. Demandez à une personne habilitée de rejeter toute ancienne demande en cours avant de continuer.'],
 V27_RETURN_PREPARED_BLOCKED:['原备货货位、捆包重量、铅封或库存占用未通过核验，无法退回已备货待装车。','The original storage location, weights, seals or stock assignments could not be verified for a return to prepared stock.'],
 V27_RETURN_PREPARED_CONFIRMATION:['请确认实物已退回原备货货位，且净重及铅封与原单一致。','Confirm that the goods are back in their original preparation locations with matching net weights and seals.'],
 V27_RETURN_RECHECK_PENDING:['已有重新核验待审批，请刷新更正记录。','A reverification is awaiting approval. Refresh the correction.'],
 V27_RETURN_RECHECK_STALE:['库存流水、货位或原备货单已变化，请刷新后重新核验。','The stock history, location or original preparation changed. Refresh and reverify.'],
 V27_RETURN_RECHECK_MEASUREMENTS:['请确认核验，并逐捆填写与退回记录一致的实物货位和净重。','Confirm the verification and enter the recorded return location and matching physical net weight for each bundle.'],
 V27_RETURN_RECHECK_RESTORE_BLOCKED:['恢复时发现库存或销售计划约束冲突，请核对原备货单后重试。','A stock or sales plan constraint prevented restoration. Check the original preparation and retry.'],
 V27_RETURN_RECHECK_SCOPE:['该更正记录超出你的仓库或客户授权范围。','This correction is outside your warehouse or customer scope.']
});
const preparedReturnChecks={
 "WEIGHT": [
  "系统净重或原备货占用重量与装车时记录不一致。",
  "The net weight or reserved weight differs from the loading record.",
  "Le poids net ou réservé diffère du poids enregistré au chargement."
 ],
 "SEAL": [
  "铅封与装车记录不一致，或检斤、铅封核验未完成。",
  "The seal differs from the loading record, or final weighing or seal verification is incomplete.",
  "Le scellé diffère du relevé de chargement, ou la pesée finale ou sa vérification reste incomplète."
 ],
 "LOCATION": [
  "原备货货位已变更或停用。",
  "The original preparation location has changed or is inactive.",
  "L’emplacement de préparation d’origine a changé ou est désactivé."
 ],
 "PREPARATION": [
  "请核对原备货单或销售计划的状态。",
  "Check the status of the original preparation or sales plan.",
  "Vérifiez le statut de la préparation d’origine ou du plan de vente."
 ],
 "OCCUPANCY": [
  "原备货货位、批次或捆包的占用状态不符合退回条件。",
  "The location, lot or bundle assignment does not allow return to prepared stock.",
  "L’occupation de l’emplacement, du lot ou de la botte empêche le retour au stock préparé."
 ]
};
module.exports=(e,req)=>{const code=Object.keys(messages).find(k=>String(e.message).includes(k));if(!code)return null;
 const language=req.user?.language_code,index=language==='fr'&&messages[code][2]?2:language==='en'?1:0;
 const rawDetail=e.detail||e.cause?.detail;
 if(code==='V27_RETURN_PREPARED_BLOCKED'&&rawDetail){
  try{
   const detail=JSON.parse(rawDetail),check=Object.hasOwn(preparedReturnChecks,detail.check)&&preparedReturnChecks[detail.check];
   if(check&&typeof detail.bundle_no==='string'&&detail.bundle_no.length<=100)
    return {code,error:detail.bundle_no+' · '+check[language==='fr'?2:index]};
  }catch{}
 }
 return {code,error:messages[code][index]};
};
