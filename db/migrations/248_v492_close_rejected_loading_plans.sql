-- A rejected pre-approval loading order closes its matched plan without deleting the match.
CREATE FUNCTION copper_rejected_loading_releases_plan(load_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(
  SELECT 1 FROM loading_orders l
  WHERE l.id=load_id AND l.status='CANCELLED' AND l.workflow_state='REJECTED'
    AND l.reviewed_at IS NOT NULL AND l.reviewed_by IS NOT NULL
    AND l.completed_at IS NULL AND l.actual_departed_at IS NULL AND l.manager_at IS NULL
    AND EXISTS(SELECT 1 FROM workflow_reviews r
     WHERE r.loading_id=l.id AND r.action='REJECT' AND r.actor_id=l.reviewed_by)
    AND NOT EXISTS(SELECT 1 FROM loading_items i WHERE i.loading_id=l.id AND i.active)
    AND NOT EXISTS(SELECT 1 FROM outbound_corrections q WHERE q.loading_id=l.id
     AND q.kind IN('CANCEL_LOAD','RETURN_OUTBOUND')
     AND q.status IN('REQUESTED','AUTHORIZED','RETURN_VERIFIED','APPLIED'))
 );
$$;

CREATE FUNCTION copper_close_rejected_loading_plan(load_id uuid) RETURNS void
 LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prior loading_plan_documents; result loading_plan_documents; reviewer uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(21004);
 IF NOT copper_rejected_loading_releases_plan(load_id) THEN RETURN; END IF;
 SELECT d.* INTO prior FROM loading_plan_matches m JOIN loading_plan_documents d ON d.id=m.document_id
 WHERE m.loading_id=load_id AND d.cancelled_at IS NULL FOR UPDATE OF d;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT reviewed_by INTO reviewer FROM loading_orders WHERE id=load_id;
 PERFORM set_config('musonoi.copper_rejected_load_close_plan',load_id::text,true);
 UPDATE loading_plan_documents SET cancelled_at=clock_timestamp(),cancelled_by=reviewer,
  cancel_reason='装车审核驳回',version=version+1,updated_at=clock_timestamp()
 WHERE id=prior.id RETURNING * INTO result;
 PERFORM set_config('musonoi.copper_rejected_load_close_plan','',true);
 INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,before_data,after_data)
 VALUES(reviewer,'copper_rejected_loading_plan_closed','loading_plan_documents',prior.id::text,to_jsonb(prior),
  to_jsonb(result)||jsonb_build_object('loading_id',load_id));
END;
$$;

REVOKE ALL ON FUNCTION copper_rejected_loading_releases_plan(uuid),copper_close_rejected_loading_plan(uuid) FROM PUBLIC,musonoi_app;

DO $migration$
DECLARE definition text; anchor text;
BEGIN
 definition:=pg_get_functiondef('v31_plan_guard()'::regprocedure);
 anchor:='IF NEW.cancelled_at IS NOT NULL AND EXISTS(SELECT 1 FROM loading_plan_matches WHERE document_id=OLD.id)';
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION '248: unexpected copper loading plan guard'; END IF;
 EXECUTE replace(definition,anchor,$patch$IF current_user='musonoi_owner' AND NEW.cancelled_at IS NOT NULL
  AND (to_jsonb(NEW)-ARRAY['cancelled_at','cancelled_by','cancel_reason','version','updated_at'])=
      (to_jsonb(OLD)-ARRAY['cancelled_at','cancelled_by','cancel_reason','version','updated_at']) THEN
  IF EXISTS(SELECT 1 FROM loading_plan_matches m JOIN loading_orders l ON l.id=m.loading_id
   WHERE m.document_id=OLD.id AND l.reviewed_by=NEW.cancelled_by
     AND m.loading_id::text=current_setting('musonoi.copper_rejected_load_close_plan',true)
     AND copper_rejected_loading_releases_plan(m.loading_id)) THEN
   RETURN NEW;
  END IF;
 END IF;
 $patch$||anchor);

 definition:=pg_get_functiondef('v26_load_action(uuid,uuid,int,text,jsonb)'::regprocedure);
 anchor:='PERFORM copper_resume_preparations_after_release(doc);';
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION '248: unexpected copper loading action'; END IF;
 EXECUTE replace(definition,anchor,'PERFORM copper_close_rejected_loading_plan(doc);'||chr(10)||'  '||anchor);
END;
$migration$;

-- Close plans displayed as cancelled by older releases while their occupancy remained active.
DO $repair$
DECLARE load_id uuid;
BEGIN
 PERFORM v24_revision();
 PERFORM pg_advisory_xact_lock(21004);
 FOR load_id IN
  SELECT m.loading_id FROM loading_plan_matches m JOIN loading_plan_documents d ON d.id=m.document_id
  WHERE d.cancelled_at IS NULL AND copper_rejected_loading_releases_plan(m.loading_id)
  ORDER BY m.loading_id
 LOOP
  PERFORM copper_close_rejected_loading_plan(load_id);
 END LOOP;
END;
$repair$;
