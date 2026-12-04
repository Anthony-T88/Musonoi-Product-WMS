-- Reuse the audited preparation reopening action after a verified return.
CREATE FUNCTION copper_preparation_reopen_mode(lot_id uuid) RETURNS text
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE
  WHEN NOT EXISTS(
   SELECT 1 FROM allocation_items i JOIN loading_items li ON li.bundle_id=i.bundle_id
   WHERE i.allocation_id=a.id
  ) THEN 'UNLOADED'
  WHEN EXISTS(
   SELECT 1 FROM copper_outbound_return_preparations r
   JOIN outbound_corrections q ON q.id=r.correction_id
   WHERE a.id=ANY(r.allocation_ids) AND q.status='APPLIED'
     AND q.kind IN('CANCEL_LOAD','RETURN_OUTBOUND') AND q.proposed_data->>'return_target'='PREPARED'
  ) AND EXISTS(
   SELECT 1 FROM reservations r WHERE r.allocation_id=a.id AND r.released_at IS NULL
  ) AND NOT EXISTS(
   SELECT 1 FROM reservations r JOIN bundles b ON b.id=r.bundle_id
   WHERE r.allocation_id=a.id AND r.released_at IS NULL AND (
    b.physical_status<>'IN_STOCK' OR EXISTS(SELECT 1 FROM loading_items li WHERE li.bundle_id=b.id AND li.active)
   )
  ) THEN 'RETURNED'
 END
 FROM allocations a
 WHERE a.id=lot_id AND a.workflow_version='2.6.1' AND a.workflow_state='PREPARED'
   AND NOT EXISTS(
    SELECT 1 FROM loading_plan_lot_locks k WHERE k.allocation_id=a.id AND NOT (
     NOT EXISTS(SELECT 1 FROM loading_plan_matches m WHERE m.document_id=k.document_id)
     AND EXISTS(
      SELECT 1 FROM copper_outbound_return_preparations r
      JOIN outbound_corrections q ON q.id=r.correction_id
      JOIN loading_plan_match_history h ON h.loading_id=q.loading_id
      WHERE a.id=ANY(r.allocation_ids) AND q.kind='CANCEL_LOAD' AND q.status='APPLIED'
        AND q.proposed_data->>'return_target'='PREPARED' AND h.document_id=k.document_id
        AND h.action='UNMATCH' AND strpos(h.note,q.code||'；')>0
     )
    )
   )
   AND NOT EXISTS(SELECT 1 FROM preparation_reversals r WHERE r.allocation_id=a.id AND r.state='PENDING');
$$;

REVOKE ALL ON FUNCTION copper_preparation_reopen_mode(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION copper_preparation_reopen_mode(uuid) TO musonoi_app;

DO $migration$
DECLARE
 definition text:=pg_get_functiondef('v262_prior_lot_action(uuid,uuid,int,text,jsonb)'::regprocedure);
 start_action text:='PERFORM v24_revision();SELECT * INTO a FROM allocations';
 old_guard text:=$guard$IF a.workflow_state<>'PREPARED' OR note='' OR EXISTS(SELECT 1 FROM loading_items z JOIN allocation_items ai ON ai.bundle_id=z.bundle_id WHERE ai.allocation_id=doc) THEN RAISE EXCEPTION '授权更正仅限尚未产生装车记录的已备货Lot，原因必填' USING ERRCODE='23514';END IF;$guard$;
 new_guard text:=$guard$IF note='' THEN RAISE EXCEPTION '授权更正原因必填' USING ERRCODE='23514'; END IF;
 IF copper_preparation_reopen_mode(doc) IS NULL THEN
  RAISE EXCEPTION '备货单暂不可授权更正，请核对装车占用和退回记录' USING ERRCODE='23514';
 END IF;$guard$;
BEGIN
 IF strpos(definition,start_action)=0 OR strpos(definition,old_guard)=0 THEN
  RAISE EXCEPTION '245: unexpected copper preparation action definition';
 END IF;
 definition:=replace(definition,start_action,
  'PERFORM v24_revision();IF action=''reopen'' THEN PERFORM pg_advisory_xact_lock(21004); END IF;SELECT * INTO a FROM allocations');
 EXECUTE replace(definition,old_guard,new_guard);
END;
$migration$;
