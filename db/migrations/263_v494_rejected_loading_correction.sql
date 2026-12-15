-- Allow a fresh correction on a genuinely rejected, unposted loading order.
GRANT EXECUTE ON FUNCTION copper_rejected_loading_releases_plan(uuid) TO musonoi_app;

DO $migration$
DECLARE definition text; anchor text;
BEGIN
 definition:=pg_get_functiondef('v27_correction_create(uuid,uuid,int,text,text,jsonb)'::regprocedure);
 anchor:=$old$OR l.status IN('CANCELLED','REVERSED') THEN$old$;
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION '263: unexpected correction creation guard'; END IF;
 EXECUTE replace(definition,anchor,$new$OR l.status IN('CANCELLED','REVERSED') AND NOT (kind='CANCEL_LOAD' AND copper_rejected_loading_releases_plan(l.id)) THEN$new$);

 definition:=pg_get_functiondef('v32_prior_correction_action(uuid,uuid,int,text,text)'::regprocedure);
 anchor:=$old$IF action='authorize' AND q.status='REQUESTED' THEN$old$;
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION '263: unexpected correction approval guard'; END IF;
 definition:=replace(definition,anchor,$new$IF action IN('authorize','verify-return') AND l.version IS DISTINCT FROM(q.original_snapshot->>'version')::int THEN
  RAISE EXCEPTION 'V27_CORRECTION_STATE_CONFLICT' USING ERRCODE='23514';
 END IF;
 IF action='authorize' AND q.status='REQUESTED' THEN$new$);
 EXECUTE definition;

 definition:=pg_get_functiondef('v27_correction_action(uuid,uuid,int,text,text)'::regprocedure);
 anchor:=$old$ q:=v490_return_correction_action(actor,doc,expected,action,reason);$old$;
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION '263: unexpected correction action delegate'; END IF;
 EXECUTE replace(definition,anchor,$new$ -- Take the plan lock before the delegate locks the loading row.
 IF action='reject' THEN
  PERFORM v24_revision();
  PERFORM pg_advisory_xact_lock(21004);
 END IF;
 q:=v490_return_correction_action(actor,doc,expected,action,reason);
 IF action='reject' AND q.kind='CANCEL_LOAD' AND copper_rejected_loading_releases_plan(q.loading_id) THEN
  PERFORM copper_close_rejected_loading_plan(q.loading_id);
  PERFORM copper_resume_preparations_after_release(q.loading_id);
 END IF;$new$);
END
$migration$;
