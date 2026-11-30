-- Keep physically verified returns in the original prepared lot when requested.
CREATE FUNCTION copper_prepared_return_check(p_actor uuid,p_loading uuid,p_permission text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l loading_orders;item record;found_item boolean:=false;
BEGIN
 SELECT * INTO l FROM loading_orders WHERE id=p_loading;
 FOR item IN
  SELECT i.bundle_id,loc.warehouse_id,
   a.workflow_version='2.6.1' AND a.reviewed_at IS NOT NULL
    AND a.workflow_state IN('PREPARED','PARTIAL','FULFILLED')
    AND p.status='OPEN' AND p.project_id=l.project_id AND p.customer_id=l.customer_id
    AND loc.id=a.planned_location_id AND loc.project_id=l.project_id AND loc.active
    AND loc.map_usage='FORMAL' AND wh.active
    AND r.bundle_id=b.id AND b.net_weight=i.original_weight AND r.weight=i.original_weight
    AND i.seal_no_snapshot=b.seal_no AND w.final_weighed AND w.seal_valid
    AND (l.workflow_state='OUTBOUND' AND r.released_at IS NOT NULL OR l.status='CANCELLED'
     OR r.released_at IS NULL AND a.status='LOCKED' AND a.workflow_state IN('PREPARED','PARTIAL'))
    AND NOT EXISTS(SELECT 1 FROM loading_items other JOIN reservations prior ON prior.id=other.reservation_id
     WHERE prior.allocation_id=a.id AND other.loading_id<>l.id AND other.active AND NOT other.plan_removed)
    AND NOT EXISTS(SELECT 1 FROM lot_location_claims claim WHERE claim.location_id=loc.id
     AND claim.released_at IS NULL AND claim.allocation_id<>a.id)
    AND NOT EXISTS(SELECT 1 FROM bundles other WHERE other.location_id=loc.id AND other.physical_status='IN_STOCK'
     AND other.id<>b.id AND NOT EXISTS(SELECT 1 FROM reservations held WHERE held.bundle_id=other.id
      AND held.allocation_id=a.id AND held.released_at IS NULL)
     AND NOT EXISTS(SELECT 1 FROM loading_items returned JOIN reservations prior ON prior.id=returned.reservation_id
      WHERE returned.loading_id=l.id AND returned.bundle_id=other.id AND NOT returned.plan_removed
       AND prior.allocation_id=a.id)) AS eligible
  FROM loading_items i JOIN bundles b ON b.id=i.bundle_id JOIN reservations r ON r.id=i.reservation_id
  JOIN allocations a ON a.id=r.allocation_id JOIN sales_plans p ON p.id=a.plan_id
  JOIN locations loc ON loc.id=i.original_location_id JOIN warehouses wh ON wh.id=loc.warehouse_id
  LEFT JOIN lot_work_items w ON w.allocation_id=a.id AND w.bundle_id=b.id
  WHERE i.loading_id=l.id AND NOT i.plan_removed
 LOOP
  found_item:=true;
  IF item.eligible IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'V27_RETURN_PREPARED_BLOCKED' USING ERRCODE='23514';
  END IF;
  PERFORM v23_require(p_actor,p_permission,l.project_id,l.customer_id,item.warehouse_id);
 END LOOP;
 IF NOT found_item THEN RAISE EXCEPTION 'V27_RETURN_PREPARED_BLOCKED' USING ERRCODE='23514'; END IF;
END $$;
REVOKE ALL ON FUNCTION copper_prepared_return_check(uuid,uuid,text) FROM PUBLIC,musonoi_app;

-- Earlier full unloads can be recovered only from the precise, unchanged
-- stock and reservation records of that correction.
CREATE FUNCTION copper_prepared_return_stock(p_doc uuid,p_old_unload boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 WITH checked AS (
  SELECT snap->>'bundle_no' bundle_no,
   CASE
    WHEN posted.id IS NULL OR i.reservation_id IS NULL THEN 'RETURN_EVIDENCE_MISSING'
    WHEN b.physical_status IS DISTINCT FROM 'IN_STOCK' THEN 'STOCK_NOT_ON_SITE'
    WHEN b.location_id IS DISTINCT FROM loc.id THEN 'RETURN_LOCATION_CHANGED'
    WHEN EXISTS(SELECT 1 FROM reservations held WHERE held.bundle_id=b.id AND held.released_at IS NULL)
     THEN 'ACTIVE_RESERVATION'
    WHEN EXISTS(SELECT 1 FROM loading_items loaded WHERE loaded.bundle_id=b.id AND loaded.active AND NOT loaded.plan_removed)
     THEN 'ACTIVE_LOADING'
    WHEN EXISTS(SELECT 1 FROM adjustment_lines al JOIN stock_adjustments adj ON adj.id=al.adjustment_id
     WHERE al.bundle_no=b.bundle_no AND adj.project_id=b.project_id AND adj.status IN('DRAFT','PENDING'))
     THEN 'STOCK_ADJUSTMENT_PENDING'
    WHEN EXISTS(SELECT 1 FROM inventory_events later WHERE later.bundle_id=b.id AND later.id>posted.id)
     OR EXISTS(SELECT 1 FROM reservations later WHERE later.bundle_id=b.id
      AND (later.locked_at>q.applied_at OR later.released_at>q.applied_at)) THEN 'SUBSEQUENT_STOCK_ACTIVITY'
    WHEN b.version IS DISTINCT FROM (snap->>'version')::int+1
     OR b.net_weight IS DISTINCT FROM i.original_weight OR b.seal_no IS DISTINCT FROM i.seal_no_snapshot
     THEN 'BUNDLE_DATA_CHANGED'
   END reason
  FROM outbound_corrections q CROSS JOIN LATERAL jsonb_array_elements(q.bundle_snapshot) snap
  LEFT JOIN bundles b ON b.id=(snap->>'bundle_id')::uuid
  LEFT JOIN loading_items i ON i.loading_id=q.loading_id AND i.bundle_id=b.id AND NOT i.plan_removed
   AND NOT i.active AND i.reservation_id=(snap->>'reservation_id')::uuid
  LEFT JOIN reservations r ON r.id=i.reservation_id
  LEFT JOIN locations loc ON loc.id=CASE WHEN p_old_unload THEN (q.proposed_data->>'return_location_id')::uuid
   ELSE i.original_location_id END
  LEFT JOIN inventory_events posted ON posted.bundle_id=b.id AND posted.revision_id=q.applied_revision
   AND posted.actor_id=q.applied_by AND posted.after_data @> jsonb_build_object('correction_id',q.id,'location_id',loc.id)
   AND posted.before_data @> jsonb_build_object('version',snap->'version','net_weight',snap->'net_weight')
   AND (p_old_unload AND posted.event_type='UNLOAD' AND posted.physical_delta=0 AND r.released_at=q.applied_at
    AND r.released_by=q.applied_by AND r.release_reason='Authorized cancellation '||q.code
    OR NOT p_old_unload AND posted.event_type='REVERSAL' AND posted.physical_delta=b.net_weight)
  WHERE q.id=p_doc AND q.status='APPLIED'
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('bundle_no',bundle_no,'reason',reason) ORDER BY bundle_no),'[]'::jsonb)
 FROM checked WHERE reason IS NOT NULL
$$;
REVOKE ALL ON FUNCTION copper_prepared_return_stock(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION copper_prepared_return_stock(uuid,boolean) TO musonoi_app;

DO $$
DECLARE definition text;signature text;anchor text;replacement text;definitions jsonb:='{}';
BEGIN
 FOR signature,anchor,replacement IN VALUES
  ('v27_correction_create(uuid,uuid,int,text,text,jsonb)',
   $old$ INSERT INTO outbound_corrections(loading_id,kind,reason$old$,
   $new$
 IF coalesce(payload->>'return_target','TEMPORARY') NOT IN('TEMPORARY','PREPARED') THEN
  RAISE EXCEPTION 'V27_RETURN_LOCATION_REQUIRED' USING ERRCODE='23514';
 END IF;
 IF kind IN('CANCEL_LOAD','RETURN_OUTBOUND') AND payload->>'return_target'='PREPARED' THEN
  PERFORM copper_prepared_return_check(actor,loadid,'load:write');
 END IF;
 INSERT INTO outbound_corrections(loading_id,kind,reason$new$),
  ('v32_prior_correction_action(uuid,uuid,int,text,text)',
   $old$IF q.kind<>'VEHICLE' THEN SELECT * INTO destination$old$,
   $new$IF q.kind<>'VEHICLE' AND q.proposed_data->>'return_target' IS DISTINCT FROM 'PREPARED' THEN SELECT * INTO destination$new$),
  ('v32_prior_correction_action(uuid,uuid,int,text,text)',
   $old$ UPDATE reservations SET released_at=v24_posting_time(),released_by=actor,release_reason='Authorized cancellation '||q.code WHERE id=i.reservation_id AND released_at IS NULL;
 END IF;
 UPDATE bundles SET physical_status='IN_STOCK',location_id=destination.id$old$,
   $new$ IF q.proposed_data->>'return_target' IS DISTINCT FROM 'PREPARED' THEN
  UPDATE reservations SET released_at=v24_posting_time(),released_by=actor,release_reason='Authorized cancellation '||q.code WHERE id=i.reservation_id AND released_at IS NULL;
 END IF;
 END IF;
 IF q.proposed_data->>'return_target'='PREPARED' THEN destination.id:=i.original_location_id; END IF;
 UPDATE bundles SET physical_status='IN_STOCK',location_id=destination.id$new$),
  ('v490_return_correction_action(uuid,uuid,int,text,text)',
   $old$l loading_orders;destination locations;BEGIN$old$,
   $new$l loading_orders;destination locations;recovery jsonb;prepared boolean;BEGIN$new$),
  ('v490_return_correction_action(uuid,uuid,int,text,text)',
   $old$  IF q.kind='RETURN_OUTBOUND' THEN
   SELECT * INTO l$old$,
   $new$  prepared:=q.proposed_data->>'return_target' IS NOT DISTINCT FROM 'PREPARED';
  IF prepared AND q.kind<>'VEHICLE' THEN
   PERFORM pg_advisory_xact_lock(21004);
   PERFORM copper_prepared_return_check(actor,q.loading_id,CASE WHEN action='verify-return' THEN 'load:review' ELSE 'outbound:approve' END);
  END IF;
  IF q.kind='RETURN_OUTBOUND' OR q.kind='CANCEL_LOAD' AND prepared THEN
   SELECT * INTO l$new$),
  ('v490_return_correction_action(uuid,uuid,int,text,text)',
   $old$   IF coalesce(q.proposed_data->>'return_location_id','') !~*$old$,
   $new$   IF NOT prepared THEN
   IF coalesce(q.proposed_data->>'return_location_id','') !~*$new$),
  ('v490_return_correction_action(uuid,uuid,int,text,text)',
   $old$    l.project_id,l.customer_id,destination.warehouse_id);
  END IF;$old$,
   $new$    l.project_id,l.customer_id,destination.warehouse_id);
   END IF;
  END IF;$new$),
  ('v490_return_correction_action(uuid,uuid,int,text,text)',
   $old$  PERFORM copper_apply_return_preparation(actor,q.id,q.version,reason);$old$,
   $new$  recovery:=copper_apply_return_preparation(actor,q.id,q.version,reason);
  IF prepared AND recovery->>'state' IS DISTINCT FROM 'RESTORED' THEN
   RAISE EXCEPTION 'V27_RETURN_PREPARED_BLOCKED' USING ERRCODE='23514';
  END IF;$new$),
  ('v490_return_correction_action(uuid,uuid,int,text,text)',
   $old$ SELECT document_id INTO lp FROM loading_plan_matches WHERE loading_id=q.loading_id;$old$,
   $new$ IF prepared THEN
  INSERT INTO copper_outbound_return_preparations(correction_id,allocation_ids,actor_id,reason,restore_txid)
   SELECT q.id,array_agg(DISTINCT r.allocation_id ORDER BY r.allocation_id),actor,trim(reason),txid_current()
   FROM loading_items i JOIN reservations r ON r.id=i.reservation_id WHERE i.loading_id=q.loading_id AND NOT i.plan_removed;
  PERFORM v261_check_ready(r.allocation_id)
  FROM (SELECT DISTINCT r.allocation_id FROM loading_items i JOIN reservations r ON r.id=i.reservation_id
    WHERE i.loading_id=q.loading_id AND NOT i.plan_removed) r;
  UPDATE allocations SET workflow_state='PREPARED',version=version+1
   WHERE workflow_state IS DISTINCT FROM 'PREPARED' AND id IN(SELECT r.allocation_id
    FROM loading_items i JOIN reservations r ON r.id=i.reservation_id WHERE i.loading_id=q.loading_id AND NOT i.plan_removed);
  PERFORM v24_capture_bundle(i.bundle_id) FROM loading_items i WHERE i.loading_id=q.loading_id AND NOT i.plan_removed;
  INSERT INTO outbound_correction_steps(correction_id,action,actor_id,reason) VALUES(q.id,'return-prepared',actor,reason);
 END IF;
 SELECT document_id INTO lp FROM loading_plan_matches WHERE loading_id=q.loading_id;$new$),
  ('copper_return_preparation_state(uuid,uuid[])',
   $old$ return_area_unavailable boolean;$old$,
   $new$ return_area_unavailable boolean;
 prepared boolean;
 old_unload boolean;$new$),
  ('copper_return_preparation_state(uuid,uuid[])',
   $old$ IF q.kind IS DISTINCT FROM 'RETURN_OUTBOUND' OR q.status IS DISTINCT FROM 'APPLIED'$old$,
   $new$ IF q.kind IS NULL OR q.kind NOT IN('RETURN_OUTBOUND','CANCEL_LOAD') OR q.status IS DISTINCT FROM 'APPLIED'$new$),
  ('copper_return_preparation_state(uuid,uuid[])',
   $old$IF FOUND THEN RETURN jsonb_build_object('state','RESTORED','allocation_ids',source_lots); END IF;$old$,
   $new$IF FOUND THEN RETURN jsonb_build_object('state',CASE WHEN q.kind='CANCEL_LOAD'
    AND q.proposed_data->>'return_target'='PREPARED' THEN 'PRESERVED' ELSE 'RESTORED' END,'allocation_ids',source_lots); END IF;$new$),
  ('copper_return_preparation_state(uuid,uuid[])',
   $old$ target:=nullif(q.proposed_data->>'return_location_id','')::uuid;
 stock_blockers:=copper_return_stock_blockers(p_doc,p_rechecked_bundles);$old$,
   $new$ old_unload:=q.kind='CANCEL_LOAD';
 prepared:=NOT old_unload AND q.proposed_data->>'return_target' IS NOT DISTINCT FROM 'PREPARED';
 target:=nullif(q.proposed_data->>'return_location_id','')::uuid;
 stock_blockers:=CASE WHEN prepared OR old_unload THEN copper_prepared_return_stock(p_doc,old_unload)
  ELSE copper_return_stock_blockers(p_doc,p_rechecked_bundles) END;$new$),
  ('copper_return_preparation_state(uuid,uuid[])',
   $old$INTO return_area_unavailable;$old$,
   $new$INTO return_area_unavailable;
 IF prepared THEN return_area_unavailable:=false; END IF;$new$),
  ('copper_return_preparation_state(uuid,uuid[])',
   $old$OR a.workflow_state NOT IN('FULFILLED','PARTIAL','PREPARED') OR a.status NOT IN('FULFILLED','LOCKED')))$old$,
   $new$OR NOT (a.workflow_state IN('FULFILLED','PARTIAL','PREPARED') AND a.status IN('FULFILLED','LOCKED')
    OR old_unload AND a.workflow_state='CANCELLED' AND a.status='RELEASED' AND a.cancelled_at IS NULL)
   OR (prepared OR old_unload) AND (a.reviewed_at IS NULL OR NOT v262_lot_approval_active(a.id))))$new$),
  ('copper_return_preparation_state(uuid,uuid[])',
   $old$AND NOT EXISTS(SELECT 1 FROM loading_plan_matches m WHERE m.document_id=k.document_id AND m.loading_id=q.loading_id)$old$,
   $new$AND NOT EXISTS(SELECT 1 FROM loading_plan_matches m WHERE m.document_id=k.document_id AND m.loading_id=q.loading_id)
   AND NOT (old_unload AND EXISTS(SELECT 1 FROM loading_plan_match_history h
    WHERE h.document_id=k.document_id AND h.loading_id=q.loading_id AND h.action='UNMATCH'
     AND strpos(h.note,q.code)>0))$new$),
  ('copper_return_preparation_state(uuid,uuid[])',
   $old$AND NOT EXISTS(SELECT 1 FROM reservations r WHERE r.bundle_id=b.id AND r.allocation_id=a.id AND r.released_at IS NULL)))$old$,
   $new$AND NOT EXISTS(SELECT 1 FROM reservations r WHERE r.bundle_id=b.id AND r.allocation_id=a.id AND r.released_at IS NULL)
     AND NOT (prepared AND EXISTS(SELECT 1 FROM loading_items i JOIN reservations r ON r.id=i.reservation_id
      WHERE i.loading_id=q.loading_id AND i.bundle_id=b.id AND NOT i.plan_removed AND r.allocation_id=a.id))))$new$),
  ('reservation_guard()',
   $old$q.status='APPLIED' AND q.kind='RETURN_OUTBOUND'$old$,
   $new$q.status='APPLIED' AND q.kind IN('RETURN_OUTBOUND','CANCEL_LOAD')$new$),
  ('reservation_guard()',
   $old$AND prior.released_at IS NOT NULL AND b.location_id=(q.proposed_data->>'return_location_id')::uuid$old$,
   $new$AND prior.released_at IS NOT NULL AND b.location_id=CASE
     WHEN q.kind='CANCEL_LOAD' OR q.proposed_data->>'return_target'='PREPARED' THEN i.original_location_id
     ELSE (q.proposed_data->>'return_location_id')::uuid END$new$),
  ('copper_apply_return_preparation(uuid,uuid,int,text,uuid[])',
   $old$ active_reservation uuid;$old$,
   $new$ active_reservation uuid;
 prepared boolean;
 old_unload boolean;
 stock bundles;$new$),
  ('copper_apply_return_preparation(uuid,uuid,int,text,uuid[])',
   $old$ IF q.kind IS DISTINCT FROM 'RETURN_OUTBOUND' OR q.status IS DISTINCT FROM 'APPLIED'$old$,
   $new$ IF q.kind IS NULL OR q.kind NOT IN('RETURN_OUTBOUND','CANCEL_LOAD') OR q.status IS DISTINCT FROM 'APPLIED'$new$),
  ('copper_apply_return_preparation(uuid,uuid,int,text,uuid[])',
   $old$ SELECT * INTO loc FROM locations WHERE id=(q.proposed_data->>'return_location_id')::uuid;
 PERFORM v23_require(p_actor,'outbound:approve',l.project_id,l.customer_id,loc.warehouse_id);$old$,
   $new$ old_unload:=q.kind='CANCEL_LOAD';
 prepared:=old_unload OR q.proposed_data->>'return_target' IS NOT DISTINCT FROM 'PREPARED';
 IF NOT prepared OR old_unload THEN
  SELECT * INTO loc FROM locations WHERE id=(q.proposed_data->>'return_location_id')::uuid;
  PERFORM v23_require(p_actor,'outbound:approve',l.project_id,l.customer_id,loc.warehouse_id);
 END IF;
 PERFORM 1 FROM bundles b JOIN loading_items i ON i.bundle_id=b.id
  WHERE i.loading_id=l.id AND NOT i.plan_removed ORDER BY b.id FOR UPDATE OF b;$new$),
  ('copper_apply_return_preparation(uuid,uuid,int,text,uuid[])',
   $old$ BEGIN
  INSERT INTO copper_outbound_return_preparations$old$,
   $new$ BEGIN
  IF prepared THEN PERFORM copper_prepared_return_check(p_actor,l.id,'outbound:approve'); END IF;
  INSERT INTO copper_outbound_return_preparations$new$),
  ('copper_prepared_return_check(uuid,uuid,text)',
   $old$AND a.workflow_state IN('PREPARED','PARTIAL','FULFILLED')$old$,
   $new$AND (a.workflow_state IN('PREPARED','PARTIAL','FULFILLED') OR a.workflow_state='CANCELLED'
     AND a.status='RELEASED' AND a.cancelled_at IS NULL AND l.status='CANCELLED')$new$),
  ('copper_apply_return_preparation(uuid,uuid,int,text,uuid[])',
   $old$   SELECT a.id,'RETURN_REOPEN',p_actor$old$,
   $new$   SELECT a.id,CASE WHEN prepared THEN 'RETURN_PREPARED' ELSE 'RETURN_REOPEN' END,p_actor$new$),
  ('copper_apply_return_preparation(uuid,uuid,int,text,uuid[])',
   $old$SELECT b.id bundle_id,b.net_weight,r.id prior_id,r.allocation_id FROM loading_items i$old$,
   $new$SELECT b.id bundle_id,b.net_weight,r.id prior_id,r.allocation_id,i.original_location_id FROM loading_items i$new$),
  ('copper_apply_return_preparation(uuid,uuid,int,text,uuid[])',
   $old$   INSERT INTO reservations(allocation_id,bundle_id,weight,locked_by)$old$,
   $new$   IF old_unload THEN
    SELECT * INTO stock FROM bundles WHERE id=item.bundle_id;
    UPDATE bundles SET location_id=item.original_location_id,version=version+1 WHERE id=stock.id;
    INSERT INTO inventory_events(bundle_id,event_type,physical_delta,actor_id,before_data,after_data)
    VALUES(stock.id,'MOVE',0,p_actor,to_jsonb(stock),jsonb_build_object('correction_id',p_doc,
     'loading_id',l.id,'location_id',item.original_location_id,'basis','VERIFIED_PREPARED_RETURN'));
   END IF;
   INSERT INTO reservations(allocation_id,bundle_id,weight,locked_by)$new$),
  ('copper_apply_return_preparation(uuid,uuid,int,text,uuid[])',
   $old$  PERFORM v261_assert_plan(a.planned_location_id)$old$,
   $new$  IF prepared THEN
   PERFORM v261_check_ready(a.id) FROM allocations a WHERE a.id=ANY(lots) ORDER BY a.id;
   UPDATE allocations SET workflow_state='PREPARED' WHERE id=ANY(lots);
   PERFORM v24_capture_bundle(i.bundle_id) FROM loading_items i WHERE i.loading_id=l.id AND NOT i.plan_removed;
  END IF;
  PERFORM v261_assert_plan(a.planned_location_id)$new$),
  ('copper_apply_return_preparation(uuid,uuid,int,text,uuid[])',
   $old$VALUES(p_doc,'restore-preparation',p_actor,trim(p_reason));$old$,
   $new$VALUES(p_doc,CASE WHEN prepared THEN 'restore-prepared' ELSE 'restore-preparation' END,p_actor,trim(p_reason));$new$)
 LOOP
  definition:=coalesce(definitions->>signature,pg_get_functiondef(signature::regprocedure));
  IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Missing prepared return guard: % (%)',signature,anchor; END IF;
  definitions:=jsonb_set(definitions,ARRAY[signature],to_jsonb(replace(definition,anchor,replacement)));
 END LOOP;
 FOR definition IN SELECT value FROM jsonb_each_text(definitions) LOOP
  EXECUTE definition;
 END LOOP;
END $$;
