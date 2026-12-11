ALTER TABLE preparation_plan_month_changes
 ADD COLUMN source_sales_plan_id uuid,
 ADD COLUMN target_sales_plan_id uuid,
 DROP CONSTRAINT preparation_plan_month_changes_check,
 ADD CONSTRAINT preparation_plan_month_changes_assignment_check CHECK(old_month<>new_month OR (
  source_sales_plan_id IS NOT NULL AND target_sales_plan_id IS NOT NULL AND source_sales_plan_id<>target_sales_plan_id
 ));

DO $migration$
DECLARE body text:=pg_get_functiondef('allocation_history_guard()'::regprocedure);
BEGIN
 IF strpos(body,'IF current_user=')=0 THEN RAISE EXCEPTION 'Missing allocation history guard'; END IF;
 EXECUTE replace(body,'IF current_user=', 'IF TG_OP=''UPDATE'' AND current_user=''musonoi_owner''
  AND NEW.plan_id<>OLD.plan_id AND NEW.version=OLD.version+1 AND OLD.status NOT IN(''RELEASED'',''FULFILLED'')
  AND (to_jsonb(NEW)-ARRAY[''plan_id'',''version''])=(to_jsonb(OLD)-ARRAY[''plan_id'',''version''])
  THEN RETURN NEW; END IF; IF current_user=');
END $migration$;

CREATE FUNCTION reassign_copper_preparation_month(batch uuid, target uuid, change_id uuid, actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE prep preparation_plans; lot allocations; src sales_plans; dst sales_plans; change preparation_plan_month_changes; limit_weight numeric; occupied_weight numeric;
BEGIN
 SELECT * INTO prep FROM preparation_plans WHERE id=batch AND product_code='CU_CATHODE' AND state='APPROVED' FOR UPDATE;
 SELECT * INTO change FROM preparation_plan_month_changes WHERE id=change_id AND plan_id=batch AND state='PENDING' FOR UPDATE;
 IF prep.id IS NULL OR change.id IS NULL OR prep.shipment_month<>change.old_month THEN
  RAISE EXCEPTION 'PREPARATION_MONTH_STALE' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM sales_plans WHERE id IN (prep.cu_sales_plan_id,target) ORDER BY id FOR UPDATE;
 SELECT * INTO src FROM sales_plans WHERE id=prep.cu_sales_plan_id;
 SELECT * INTO dst FROM sales_plans WHERE id=target;
 IF dst.id IS NULL OR dst.status<>'OPEN' OR dst.preparation_month IS DISTINCT FROM change.new_month OR
  (change.source_sales_plan_id IS NOT NULL AND change.source_sales_plan_id<>src.id) OR
  (change.target_sales_plan_id IS NOT NULL AND change.target_sales_plan_id<>dst.id) OR
  dst.project_id<>src.project_id OR dst.customer_id<>src.customer_id OR dst.contract_id IS DISTINCT FROM src.contract_id
  OR NOT ux10_sales_ready('CU_CATHODE',target)
  OR NOT EXISTS (SELECT 1 FROM users u JOIN role_permissions rp ON rp.role_code=u.role_code
   JOIN user_scopes s ON s.user_id=u.id WHERE u.id=actor AND u.active AND u.deleted_at IS NULL
   AND rp.permission_code='preparation-plan:review' AND s.project_id=prep.project_id
   AND (s.customer_id IS NULL OR s.customer_id=prep.customer_id))
 THEN RAISE EXCEPTION 'PREPARATION_MONTH_TARGET_INVALID' USING ERRCODE='23514'; END IF;
 IF prep.allocation_id IS NULL THEN
  UPDATE preparation_plans SET shipment_month=change.new_month,cu_sales_plan_id=target,version=version+1 WHERE id=batch;
  RETURN;
 END IF;
 SELECT * INTO lot FROM allocations WHERE id=prep.allocation_id FOR UPDATE;
 IF lot.plan_id<>src.id OR lot.workflow_state NOT IN('WORKING','PENDING','REJECTED','RECTIFY','PREPARED') OR
  EXISTS (SELECT 1 FROM loading_plan_lots l JOIN loading_plan_documents d ON d.id=l.document_id
   WHERE l.allocation_id=lot.id AND d.cancelled_at IS NULL) OR
  EXISTS (SELECT 1 FROM loading_orders l WHERE l.status NOT IN('CANCELLED','REVERSED')
   AND coalesce(l.workflow_state,'') NOT IN('REJECTED','CANCELLED') AND
   (l.allocation_id=lot.id OR EXISTS (SELECT 1 FROM loading_order_lots x WHERE x.loading_id=l.id AND x.allocation_id=lot.id)))
 THEN RAISE EXCEPTION 'PREPARATION_MONTH_WORK_LOCKED' USING ERRCODE='23514'; END IF;
 IF dst.id=src.id THEN
  UPDATE preparation_plans SET shipment_month=change.new_month,version=version+1 WHERE id=batch;
  RETURN;
 END IF;
 IF dst.planned_lot_count IS NOT NULL AND (v265_plan_progress(dst.id)->>'used_lot_count')::int>=dst.planned_lot_count
 THEN RAISE EXCEPTION 'PREPARATION_MONTH_TARGET_CAPACITY' USING ERRCODE='23514'; END IF;
 UPDATE allocations SET plan_id=target,version=version+1 WHERE id=lot.id;
 SELECT (v265_plan_progress(dst.id)->>'maximum_weight')::numeric,
  (v265_plan_progress(dst.id)->>'effective_net_weight')::numeric+
   (SELECT coalesce(sum(net_mt),0) FROM sales_invoice_shipments
    WHERE product_code='CU_CATHODE' AND plan_id=dst.id AND historical_source_id IS NOT NULL)
  INTO limit_weight,occupied_weight;
 IF limit_weight IS NOT NULL AND occupied_weight>limit_weight
 THEN RAISE EXCEPTION 'PREPARATION_MONTH_TARGET_CAPACITY' USING ERRCODE='23514'; END IF;
 UPDATE preparation_plans SET shipment_month=change.new_month,cu_sales_plan_id=target,version=version+1 WHERE id=batch;
END $$;
REVOKE ALL ON FUNCTION reassign_copper_preparation_month(uuid,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reassign_copper_preparation_month(uuid,uuid,uuid,uuid) TO musonoi_app;
