INSERT INTO permissions(code) VALUES('inventory:correct-number-review');
INSERT INTO role_permission_caps(role_code,permission_code) VALUES('production_manager','inventory:correct-number-review');
INSERT INTO role_permissions(role_code,permission_code) VALUES('production_manager','inventory:correct-number-review');

CREATE INDEX bundle_correction_approved_original_number
 ON bundle_corrections(v265_bundle_key(original->>'bundle_no'))
 WHERE state='APPROVED' AND changes?'bundle_no';

CREATE FUNCTION bundle_number_correction_available(bid uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT public.bundle_correction_available(bid) AND EXISTS (
  SELECT 1 FROM public.bundles b JOIN public.receipts r ON r.id=b.receipt_id
  WHERE b.id=bid AND r.status='CONFIRMED'
  AND NOT EXISTS (
   SELECT 1 FROM public.stocktake_snapshot s JOIN public.stocktakes t ON t.id=s.stocktake_id
   WHERE s.bundle_id=b.id AND t.phase IN('IN_PROGRESS','REVIEW','APPROVAL','ADJUSTMENTS')
  )
  AND NOT EXISTS (
   SELECT 1 FROM public.loading_items i JOIN public.loading_orders d ON d.id=i.loading_id
   WHERE i.bundle_id=b.id AND NOT i.plan_removed
    AND (d.status IN('DEPARTED','REVERSED') OR d.workflow_state='OUTBOUND'
         OR EXISTS(SELECT 1 FROM public.packing_list_revisions p WHERE p.loading_id=d.id))
  )
 );
$$;

CREATE FUNCTION bundle_number_correction_values(b bundles, label text)
 RETURNS TABLE(number text,batch_code text,production_day date)
 LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE parts text[]; identity_key text;
BEGIN
 parts:=regexp_match(upper(btrim(label)),'^MUS-([0-9]{4})-([0-9]{1,3})-([0-9]+)([A-Z]*)$');
 IF parts IS NULL OR parts[1]='0000' OR parts[2]::integer=0 OR parts[3] !~ '[1-9]'
 THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
 batch_code:='MUS-'||parts[1]||'-'||lpad(parts[2],3,'0');
 number:=batch_code||'-'||lpad(parts[3],greatest(2,length(parts[3])),'0')||parts[4];
 production_day:=make_date(parts[1]::integer,1,1)+parts[2]::integer;
 IF length(number)>512 OR production_day>(b.inbound_at AT TIME ZONE 'Africa/Lubumbashi')::date
 THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
 IF number=b.bundle_no THEN RETURN NEXT; RETURN; END IF;

 identity_key:=public.v265_bundle_key(number);
 IF EXISTS(SELECT 1 FROM public.bundles x WHERE public.v265_bundle_key(x.bundle_no)=identity_key AND x.id<>b.id)
 OR EXISTS(SELECT 1 FROM public.bundle_number_registry k WHERE k.number_key=identity_key
           AND (k.conflicted OR k.owner_id IS DISTINCT FROM b.receipt_id))
 OR EXISTS(SELECT 1 FROM public.bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
           AND public.v265_bundle_key(q.original->>'bundle_no')=identity_key AND q.bundle_id<>b.id)
 OR EXISTS(SELECT 1 FROM public.receipt_lines l WHERE public.v265_bundle_key(l.bundle_no)=identity_key
           AND NOT (l.receipt_id=b.receipt_id AND
            (public.v265_bundle_key(b.bundle_no)=identity_key OR EXISTS (
             SELECT 1 FROM public.bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
              AND public.v265_bundle_key(q.original->>'bundle_no')=identity_key AND q.bundle_id=b.id))))
 OR EXISTS(SELECT 1 FROM public.historical_stock_units h WHERE h.active AND h.product_code='CU_CATHODE'
           AND h.unit_key=public.historical_stock_key(number))
 THEN RAISE EXCEPTION 'DUPLICATE_BUNDLE_NO' USING ERRCODE='23514'; END IF;

 IF EXISTS(SELECT 1 FROM public.batches t WHERE t.project_id=b.project_id AND t.code=batch_code AND NOT t.active)
 THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_INACTIVE_BATCH' USING ERRCODE='23514'; END IF;
 RETURN NEXT;
END $$;

-- Approve only the exact number, batch and metadata recorded in this transaction.
-- Keep the existing guards for every other writer.
DO $migration$
DECLARE definition text; updated text;
BEGIN
 SELECT pg_get_functiondef('confirmed_bundle_guard()'::regprocedure) INTO definition;
 updated:=regexp_replace(definition,'BEGIN', $guard$BEGIN
 IF TG_OP='UPDATE' AND current_user='musonoi_owner' AND NEW.version=OLD.version+1
  AND NEW.bundle_no IS DISTINCT FROM OLD.bundle_no
  AND (to_jsonb(NEW)-ARRAY['version','bundle_no','batch_id','sheets_per_bundle','seal_no','production_date'])=
      (to_jsonb(OLD)-ARRAY['version','bundle_no','batch_id','sheets_per_bundle','seal_no','production_date'])
  AND EXISTS(
   SELECT 1 FROM bundle_corrections q JOIN batches t ON t.id=NEW.batch_id
   WHERE q.bundle_id=OLD.id AND q.bundle_version=OLD.version AND q.state='APPROVED'
    AND q.applied_txid=txid_current() AND q.original->>'bundle_no'=OLD.bundle_no
    AND q.changes->>'bundle_no'=NEW.bundle_no AND t.project_id=OLD.project_id AND t.active
    AND t.code=coalesce(q.changes->>'batch_code',q.original->>'batch_code')
    AND NEW.sheets_per_bundle IS NOT DISTINCT FROM coalesce((q.changes->>'sheets_per_bundle')::integer,OLD.sheets_per_bundle)
    AND NEW.seal_no IS NOT DISTINCT FROM coalesce(q.changes->>'seal_no',OLD.seal_no)
    AND NEW.production_date IS NOT DISTINCT FROM coalesce((q.changes->>'production_date')::date,OLD.production_date)
  ) THEN RETURN NEW; END IF;
 $guard$);
 IF updated=definition THEN RAISE EXCEPTION 'Bundle immutability guard could not be extended'; END IF;
 EXECUTE updated;
END $migration$;

CREATE OR REPLACE FUNCTION bundle_correction_request(actor uuid,bid uuid,expected integer,proposed jsonb,note text)
 RETURNS bundle_corrections LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b bundles; q bundle_corrections; before_values jsonb; effective jsonb; replacement record;
BEGIN
 PERFORM v24_revision();
 SELECT * INTO b FROM bundles WHERE id=bid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_NOT_FOUND' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM users WHERE id=actor AND active AND deleted_at IS NULL)
 THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_ROLE' USING ERRCODE='42501'; END IF;
 PERFORM v23_require(actor,'inventory:read',b.project_id,b.customer_id,(SELECT warehouse_id FROM locations WHERE id=b.location_id));
 PERFORM v23_require(actor,'inventory:correct-request',b.project_id,b.customer_id,(SELECT warehouse_id FROM locations WHERE id=b.location_id));
 IF expected IS DISTINCT FROM b.version OR NOT bundle_correction_available(b.id)
 THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_STALE_OR_LOCKED' USING ERRCODE='23514'; END IF;
 IF jsonb_typeof(proposed) IS DISTINCT FROM 'object'
  OR proposed-ARRAY['sheets_per_bundle','seal_no','production_date','bundle_no']<>'{}'::jsonb
  OR coalesce(length(btrim(note)),0) NOT BETWEEN 1 AND 1000
 THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
 IF proposed?'sheets_per_bundle' AND (jsonb_typeof(proposed->'sheets_per_bundle')<>'number'
  OR (proposed->>'sheets_per_bundle') !~ '^[1-9][0-9]{0,9}$' OR (proposed->>'sheets_per_bundle')::numeric>2147483647)
  OR proposed?'seal_no' AND (jsonb_typeof(proposed->'seal_no')<>'string'
    OR length(btrim(proposed->>'seal_no')) NOT BETWEEN 1 AND 512 OR btrim(proposed->>'seal_no')<>proposed->>'seal_no')
  OR proposed?'production_date' AND (jsonb_typeof(proposed->'production_date')<>'string'
    OR (proposed->>'production_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR (proposed->>'production_date')::date>(b.inbound_at AT TIME ZONE 'Africa/Lubumbashi')::date)
 THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;

 before_values:=jsonb_build_object('sheets_per_bundle',b.sheets_per_bundle,'seal_no',b.seal_no,'production_date',b.production_date);
 IF proposed?'bundle_no' THEN
  IF jsonb_typeof(proposed->'bundle_no') IS DISTINCT FROM 'string'
   OR length(proposed->>'bundle_no') NOT BETWEEN 1 AND 512
  THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
  IF proposed->>'bundle_no'=b.bundle_no THEN proposed:=proposed-'bundle_no';
  ELSE
   SELECT * INTO replacement FROM bundle_number_correction_values(b,proposed->>'bundle_no');
   IF replacement.number=b.bundle_no THEN proposed:=proposed-'bundle_no';
   ELSE
    IF NOT bundle_number_correction_available(b.id)
    THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    IF proposed?'production_date' AND (proposed->>'production_date')::date IS DISTINCT FROM replacement.production_day
    THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_DATE_MISMATCH' USING ERRCODE='23514'; END IF;
    before_values:=before_values||jsonb_build_object('bundle_no',b.bundle_no,'batch_code',
     (SELECT code FROM batches WHERE id=b.batch_id));
    proposed:=proposed||jsonb_build_object('bundle_no',replacement.number,'batch_code',replacement.batch_code,
     'production_date',replacement.production_day);
   END IF;
  END IF;
 END IF;
 SELECT coalesce(jsonb_object_agg(key,value),'{}'::jsonb) INTO effective FROM jsonb_each(proposed)
  WHERE value IS DISTINCT FROM before_values->key;
 IF effective='{}'::jsonb THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_NO_CHANGE' USING ERRCODE='23514'; END IF;
 INSERT INTO bundle_corrections(bundle_id,bundle_version,original,changes,reason,requester_id)
  VALUES(b.id,b.version,before_values,effective,btrim(note),actor) RETURNING * INTO q;
 RETURN q;
END $$;

CREATE OR REPLACE FUNCTION bundle_correction_review(actor uuid,bid uuid,rid uuid,decision text,note text)
 RETURNS bundle_corrections LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b bundles; q bundle_corrections; after_values jsonb; new_batch batches; warehouse uuid; number_change boolean;
BEGIN
 PERFORM v24_revision();
 SELECT * INTO b FROM bundles WHERE id=bid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_NOT_FOUND' USING ERRCODE='23514'; END IF;
 SELECT * INTO q FROM bundle_corrections WHERE id=rid AND bundle_id=bid FOR UPDATE;
 IF NOT FOUND OR q.state<>'PENDING' THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_ALREADY_REVIEWED' USING ERRCODE='23514'; END IF;
 IF
  (actor=q.requester_id AND NOT EXISTS(SELECT 1 FROM users u JOIN role_permissions p ON p.role_code=u.role_code
   WHERE u.id=actor AND p.permission_code='inventory:correct-request')) OR NOT EXISTS(SELECT 1 FROM users WHERE id=actor AND active AND deleted_at IS NULL)
 THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_ROLE' USING ERRCODE='42501'; END IF;
 warehouse:=(SELECT warehouse_id FROM locations WHERE id=b.location_id);
 number_change:=q.changes?'bundle_no';
 PERFORM v23_require(actor,'inventory:read',b.project_id,b.customer_id,warehouse);
 IF number_change THEN
  IF NOT EXISTS(SELECT 1 FROM users u JOIN role_permissions p ON p.role_code=u.role_code
   WHERE u.id=actor AND u.role_code='production_manager' AND p.permission_code='inventory:correct-number-review')
  THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_ROLE' USING ERRCODE='42501'; END IF;
  PERFORM v23_require(actor,'inventory:correct-number-review',b.project_id,b.customer_id,warehouse);
 ELSE
  PERFORM v23_require(actor,'inventory:correct-review',b.project_id,b.customer_id,warehouse);
 END IF;
 IF decision IS NULL OR decision NOT IN('APPROVED','REJECTED') OR length(coalesce(note,''))>1000
  OR decision='REJECTED' AND coalesce(length(btrim(note)),0)=0
 THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
 IF decision='APPROVED' AND (b.version<>q.bundle_version OR NOT bundle_correction_available(b.id) OR
    EXISTS(SELECT 1 FROM reservations r WHERE r.bundle_id=b.id AND r.locked_at>=q.requested_at))
 THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_STALE_OR_LOCKED' USING ERRCODE='23514'; END IF;
 after_values:=q.original||q.changes;
 IF decision='APPROVED' AND number_change THEN
  IF NOT bundle_number_correction_available(b.id)
  THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  PERFORM bundle_number_correction_values(b,after_values->>'bundle_no');
  INSERT INTO batches(project_id,code) VALUES(b.project_id,after_values->>'batch_code')
   ON CONFLICT(project_id,code) DO NOTHING;
  SELECT * INTO STRICT new_batch FROM batches
   WHERE project_id=b.project_id AND code=after_values->>'batch_code' FOR SHARE;
  IF NOT new_batch.active THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_INACTIVE_BATCH' USING ERRCODE='23514'; END IF;
 END IF;

 UPDATE bundle_corrections SET state=decision,reviewer_id=actor,reviewed_at=clock_timestamp(),review_note=coalesce(btrim(note),''),
  applied_txid=CASE WHEN decision='APPROVED' THEN txid_current() END WHERE id=q.id RETURNING * INTO q;
 IF decision='APPROVED' THEN
  INSERT INTO bundle_metadata_history(bundle_id,actor_id,kind,before_data,after_data,reason)
   VALUES(b.id,actor,'BUNDLE_CORRECTION',q.original,after_values,q.reason);
  IF number_change THEN
   -- Mention only the changed columns so the existing seal guard runs only for a seal change.
   EXECUTE 'UPDATE bundles SET version=version+1,bundle_no=$2,batch_id=$3,sheets_per_bundle=$4,production_date=$5'
    ||CASE WHEN q.changes?'seal_no' THEN ',seal_no=$6' ELSE '' END||' WHERE id=$1'
    USING b.id,after_values->>'bundle_no',new_batch.id,(after_values->>'sheets_per_bundle')::integer,
      (after_values->>'production_date')::date,after_values->>'seal_no';
  ELSIF q.changes?'seal_no' THEN
   UPDATE bundles SET version=version+1,sheets_per_bundle=(after_values->>'sheets_per_bundle')::integer,
    production_date=(after_values->>'production_date')::date,seal_no=after_values->>'seal_no' WHERE id=b.id;
  ELSE
   UPDATE bundles SET version=version+1,sheets_per_bundle=(after_values->>'sheets_per_bundle')::integer,
    production_date=(after_values->>'production_date')::date WHERE id=b.id;
  END IF;
  PERFORM v24_capture_bundle(b.id);
 END IF;
 RETURN q;
END $$;

REVOKE ALL ON FUNCTION bundle_number_correction_available(uuid),bundle_number_correction_values(bundles,text) FROM PUBLIC,musonoi_app;
GRANT EXECUTE ON FUNCTION bundle_number_correction_available(uuid) TO musonoi_app;
