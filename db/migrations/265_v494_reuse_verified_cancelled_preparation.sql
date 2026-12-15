-- Reuse an old lot number only when a verified cancellation and released occupancy agree.
CREATE FUNCTION copper_reusable_cancelled_correction(lot_id uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT q.id
 FROM allocations a JOIN reservations r ON r.allocation_id=a.id
 JOIN loading_items i ON i.reservation_id=r.id AND NOT i.plan_removed
 JOIN loading_orders l ON l.id=i.loading_id
 JOIN outbound_corrections q ON q.loading_id=l.id
 WHERE a.id=lot_id AND a.workflow_state='CANCELLED' AND a.status='RELEASED'
   AND l.status='CANCELLED' AND q.kind='CANCEL_LOAD' AND q.status='APPLIED'
   AND q.verified_by IS NOT NULL AND q.applied_by IS NOT NULL AND q.applied_at IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM reservations held WHERE held.allocation_id=a.id AND held.released_at IS NULL)
   AND NOT EXISTS(SELECT 1 FROM reservations prior JOIN loading_items li ON li.reservation_id=prior.id
     JOIN loading_orders lo ON lo.id=li.loading_id
     WHERE prior.allocation_id=a.id AND NOT li.plan_removed AND (li.active OR v31_load_posted(lo.id)
       OR lo.status NOT IN('CANCELLED','REVERSED')
       OR EXISTS(SELECT 1 FROM outbound_corrections pending WHERE pending.loading_id=lo.id
         AND pending.status IN('REQUESTED','AUTHORIZED','RETURN_VERIFIED'))))
   AND NOT EXISTS(SELECT 1 FROM loading_plan_lot_locks k WHERE k.allocation_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM loading_plan_lots k JOIN loading_plan_documents d ON d.id=k.document_id
     JOIN loading_plan_groups g ON g.id=d.group_id WHERE k.allocation_id=a.id
     AND d.cancelled_at IS NULL AND g.cancelled_at IS NULL)
   AND NOT EXISTS(SELECT 1 FROM export_license_allocations x WHERE x.product_code='CU_CATHODE'
     AND x.batch_id=a.id AND x.state='RESERVED')
   AND NOT EXISTS(SELECT 1 FROM preparation_reversals pr WHERE pr.allocation_id=a.id AND pr.state='PENDING')
 ORDER BY q.applied_at DESC,q.id LIMIT 1;
$$;
REVOKE ALL ON FUNCTION copper_reusable_cancelled_correction(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION copper_reusable_cancelled_correction(uuid) TO musonoi_app;

CREATE OR REPLACE FUNCTION copper_preparation_batch_reusable(workflow text,stock_state text,observation jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
 SELECT public.copper_preparation_batch_released(workflow,stock_state,observation)
  OR coalesce(workflow='CANCELLED' AND stock_state='RELEASED'
   AND observation->'physical_state_verified'='true'::jsonb
   AND coalesce(observation->>'reversal_id',observation->>'released_correction_id')
    ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false);
$$;
REINDEX INDEX allocations_reserved_lot_no;

CREATE FUNCTION copper_claim_cancelled_preparation_number(p_actor uuid,p_lot_no text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a allocations; correction uuid; old_plan preparation_plans;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM allocations w WHERE w.lot_no=p_lot_no
   AND w.workflow_state='CANCELLED' AND w.status='RELEASED'
   AND NOT copper_preparation_batch_reusable(w.workflow_state,w.status,w.cancellation_observation)) THEN RETURN; END IF;
 PERFORM v24_revision();
 PERFORM pg_advisory_xact_lock(21004);
 SELECT w.* INTO a FROM allocations w JOIN sales_plans p ON p.id=w.plan_id
 WHERE w.lot_no=p_lot_no AND w.workflow_state='CANCELLED' AND w.status='RELEASED'
   AND NOT copper_preparation_batch_reusable(w.workflow_state,w.status,w.cancellation_observation)
   AND EXISTS(SELECT 1 FROM users u JOIN role_permissions rp ON rp.role_code=u.role_code
     JOIN user_scopes s ON s.user_id=u.id LEFT JOIN locations loc ON loc.id=w.planned_location_id
     WHERE u.id=p_actor AND u.active AND u.deleted_at IS NULL AND rp.permission_code='preparation-plan:write'
      AND s.project_id=p.project_id AND (s.customer_id IS NULL OR s.customer_id=p.customer_id)
      AND (s.warehouse_id IS NULL OR s.warehouse_id=loc.warehouse_id))
 FOR UPDATE OF w;
 IF NOT FOUND THEN RETURN; END IF;
 correction:=copper_reusable_cancelled_correction(a.id);
 IF correction IS NULL THEN RETURN; END IF;
 UPDATE allocations SET cancellation_observation=coalesce(cancellation_observation,'{}'::jsonb)||
   jsonb_build_object('physical_state_verified',true,'released_correction_id',correction),version=version+1
 WHERE id=a.id;
 UPDATE preparation_plans SET state='CANCELLED',version=version+1
 WHERE allocation_id=a.id AND state='APPROVED' RETURNING * INTO old_plan;
 IF old_plan.id IS NOT NULL THEN
  INSERT INTO preparation_plan_events(plan_id,action,actor_id,reason,allocation_id)
  VALUES(old_plan.id,'CANCEL',p_actor,'已核实撤销后的备货与装车占用均释放',a.id);
 END IF;
 INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data)
 VALUES(p_actor,'copper_cancelled_preparation_number_released','allocations',a.id::text,
  jsonb_build_object('lot_no',a.lot_no,'correction_id',correction));
END $$;
REVOKE ALL ON FUNCTION copper_claim_cancelled_preparation_number(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION copper_claim_cancelled_preparation_number(uuid,text) TO musonoi_app;

CREATE FUNCTION copper_reclaimed_preparation_number_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF OLD.cancellation_observation ? 'released_correction_id'
    AND NOT copper_preparation_batch_reusable(NEW.workflow_state,NEW.status,NEW.cancellation_observation)
    AND EXISTS(SELECT 1 FROM preparation_plans p WHERE p.product_code='CU_CATHODE' AND p.batch_no=OLD.lot_no
      AND p.state<>'CANCELLED' AND p.allocation_id IS DISTINCT FROM OLD.id) THEN
  RAISE EXCEPTION '备货批次号已用于新计划，不能恢复原备货作业' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER copper_reclaimed_preparation_number_guard BEFORE UPDATE OF workflow_state,status ON allocations
FOR EACH ROW EXECUTE FUNCTION copper_reclaimed_preparation_number_guard();
