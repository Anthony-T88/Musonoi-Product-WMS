-- Lock receipt writes while changing the number claim lifecycle.
LOCK TABLE receipts, receipt_lines, bundle_number_registry IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE receipts
 DROP CONSTRAINT receipts_status_check,
 ADD CONSTRAINT receipts_status_check CHECK(status IN('DRAFT','PENDING','CONFIRMED','REJECTED','CANCELLED')),
 ADD COLUMN cancelled_by uuid REFERENCES users(id),
 ADD COLUMN cancelled_at timestamptz,
 ADD COLUMN cancel_reason text,
 ADD CONSTRAINT receipts_cancellation_fields CHECK(
  (status='CANCELLED' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL
   AND cancel_reason IS NOT NULL AND length(btrim(cancel_reason)) BETWEEN 1 AND 500)
  OR (status<>'CANCELLED' AND num_nonnulls(cancelled_by,cancelled_at,cancel_reason)=0));

CREATE OR REPLACE FUNCTION guard_receipt_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE state text;
BEGIN
 IF TG_TABLE_NAME='receipts' THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Receipt history cannot be deleted' USING ERRCODE='23514'; END IF;
  IF OLD.status='CONFIRMED' THEN RAISE EXCEPTION 'Confirmed receipt is immutable; authorized reversal is not available in this version' USING ERRCODE='23514'; END IF;
  IF OLD.status='CANCELLED' THEN RAISE EXCEPTION 'Cancelled receipt is immutable' USING ERRCODE='23514'; END IF;
  IF NEW.project_id<>OLD.project_id OR NEW.created_by<>OLD.created_by OR NEW.code<>OLD.code
  THEN RAISE EXCEPTION 'Receipt identity is immutable' USING ERRCODE='23514'; END IF;
  IF NEW.status='CANCELLED' AND current_user<>'musonoi_owner'
  THEN RAISE EXCEPTION 'Cancellation must use the authorized database function' USING ERRCODE='23514'; END IF;
  IF NOT ((OLD.status IN('DRAFT','REJECTED') AND NEW.status IN('DRAFT','PENDING','CANCELLED'))
       OR (OLD.status='PENDING' AND NEW.status IN('CONFIRMED','REJECTED')))
  THEN RAISE EXCEPTION 'Invalid receipt transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND NEW.receipt_id IS DISTINCT FROM OLD.receipt_id
 THEN RAISE EXCEPTION 'Receipt line identity is immutable' USING ERRCODE='23514'; END IF;
 SELECT r.status INTO state FROM receipts r WHERE r.id=coalesce(NEW.receipt_id,OLD.receipt_id) FOR UPDATE;
 IF state NOT IN('DRAFT','REJECTED') THEN RAISE EXCEPTION 'Only editable drafts may change lines' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;

CREATE VIEW v492_active_receipt_number_lines AS
 SELECT l.id,l.receipt_id,l.bundle_no FROM receipt_lines l JOIN receipts r ON r.id=l.receipt_id
 WHERE r.status IN('DRAFT','PENDING','CONFIRMED');

CREATE FUNCTION v492_lock_bundle_number(label text, holder uuid, evidence jsonb) RETURNS bundle_number_registry
 LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE k text:=public.v265_bundle_key(label); claim bundle_number_registry;
BEGIN
 INSERT INTO public.bundle_number_registry(number_key,owner_id,conflicted,sources)
 VALUES(k,holder,false,jsonb_build_array(evidence)) ON CONFLICT DO NOTHING;
 SELECT * INTO claim FROM public.bundle_number_registry WHERE number_key=k FOR UPDATE;
 IF NOT FOUND OR claim.conflicted OR claim.owner_id IS DISTINCT FROM holder THEN
  RAISE EXCEPTION 'DUPLICATE_BUNDLE_NO' USING ERRCODE='23514',
   DETAIL=jsonb_build_object('bundle_no',label,'sources',claim.sources)::text;
 END IF;
 RETURN claim;
END $$;

CREATE OR REPLACE FUNCTION v265_number_guard() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE k text:=public.v265_bundle_key(NEW.bundle_no); holder uuid; claim bundle_number_registry;
BEGIN
 IF TG_TABLE_NAME='receipt_lines' AND EXISTS(
  SELECT 1 FROM public.receipts r WHERE r.id=NEW.receipt_id AND r.status='REJECTED'
 ) THEN RETURN NEW; END IF;
 holder:=CASE WHEN TG_TABLE_NAME='bundles' THEN coalesce(NEW.receipt_id,NEW.id) ELSE NEW.receipt_id END;
 claim:=public.v492_lock_bundle_number(NEW.bundle_no,holder,
  jsonb_build_object('table',TG_TABLE_NAME,'id',NEW.id,'bundle_no',NEW.bundle_no));
 IF TG_TABLE_NAME='receipt_lines' AND EXISTS(
  SELECT 1 FROM public.v492_active_receipt_number_lines l WHERE public.v265_bundle_key(l.bundle_no)=k AND l.id<>NEW.id
 ) OR TG_TABLE_NAME='bundles' AND EXISTS(
  SELECT 1 FROM public.bundles b WHERE public.v265_bundle_key(b.bundle_no)=k AND b.id<>NEW.id
 ) THEN
  RAISE EXCEPTION 'DUPLICATE_BUNDLE_NO' USING ERRCODE='23514',
   DETAIL=jsonb_build_object('bundle_no',NEW.bundle_no,'sources',claim.sources)::text;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION v265_receipt_identity_guard() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE item receipt_lines; k text; claim bundle_number_registry;
BEGIN
 IF NEW.status NOT IN('PENDING','CONFIRMED') THEN RETURN NEW; END IF;
 IF NEW.status='PENDING' THEN PERFORM pg_advisory_xact_lock(477189); END IF;
 FOR item IN SELECT l.* FROM public.receipt_lines l WHERE l.receipt_id=NEW.id
             ORDER BY public.v265_bundle_key(l.bundle_no),l.id LOOP
  k:=public.v265_bundle_key(item.bundle_no);
  IF NEW.status='PENDING' THEN
   claim:=public.v492_lock_bundle_number(item.bundle_no,NEW.id,
    jsonb_build_object('table','receipt_lines','id',item.id,'bundle_no',item.bundle_no));
   IF EXISTS(SELECT 1 FROM public.v492_active_receipt_number_lines l
      WHERE public.v265_bundle_key(l.bundle_no)=k AND l.receipt_id<>NEW.id)
   OR EXISTS(SELECT 1 FROM public.receipt_lines l WHERE l.receipt_id=NEW.id
      AND public.v265_bundle_key(l.bundle_no)=k AND l.id<>item.id)
   OR EXISTS(SELECT 1 FROM public.bundles b WHERE public.v265_bundle_key(b.bundle_no)=k)
   OR EXISTS(SELECT 1 FROM public.bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
      AND public.v265_bundle_key(q.original->>'bundle_no')=k)
   OR EXISTS(SELECT 1 FROM public.historical_stock_units h WHERE h.active AND h.product_code='CU_CATHODE'
      AND h.unit_key=public.historical_stock_key(item.bundle_no))
   THEN RAISE EXCEPTION 'DUPLICATE_BUNDLE_NO' USING ERRCODE='23514',
    DETAIL=jsonb_build_object('bundle_no',item.bundle_no)::text; END IF;
  ELSE
   SELECT * INTO claim FROM public.bundle_number_registry WHERE number_key=k FOR UPDATE;
   IF NOT FOUND OR claim.conflicted OR claim.owner_id IS DISTINCT FROM NEW.id
   THEN RAISE EXCEPTION 'DUPLICATE_BUNDLE_NO' USING ERRCODE='23514',
    DETAIL=jsonb_build_object('bundle_no',item.bundle_no)::text; END IF;
  END IF;
 END LOOP;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION v492_unused_receipt_number(k bundle_number_registry) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN k.conflicted OR k.owner_id IS NULL OR jsonb_typeof(k.sources)<>'array' THEN false
 ELSE jsonb_array_length(k.sources)>0
  AND EXISTS(SELECT 1 FROM public.receipts r WHERE r.id=k.owner_id)
  AND NOT EXISTS(SELECT 1 FROM public.v492_active_receipt_number_lines l WHERE public.v265_bundle_key(l.bundle_no)=k.number_key)
  AND NOT EXISTS(SELECT 1 FROM public.bundles b WHERE public.v265_bundle_key(b.bundle_no)=k.number_key)
  AND NOT EXISTS(SELECT 1 FROM public.bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
    AND public.v265_bundle_key(q.original->>'bundle_no')=k.number_key)
  AND NOT EXISTS(
   SELECT 1 FROM jsonb_array_elements(k.sources) AS s(source)
   WHERE (public.v265_bundle_key(s.source->>'bundle_no')=k.number_key AND NOT s.source?'bundle_id'
    AND CASE WHEN s.source?'table' THEN s.source->>'table'='receipt_lines' AND s.source->>'id' IS NOT NULL
             ELSE s.source->>'line_id' IS NOT NULL AND s.source->>'receipt_id'=k.owner_id::text END
   ) IS NOT TRUE)
 END;
$$;

CREATE FUNCTION v492_release_inactive_receipt_numbers() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 DELETE FROM public.bundle_number_registry k USING public.receipt_lines l
 WHERE l.receipt_id=NEW.id AND k.owner_id=NEW.id AND k.number_key=public.v265_bundle_key(l.bundle_no)
  AND public.v492_unused_receipt_number(k);
 RETURN NULL;
END $$;
CREATE TRIGGER v492_release_inactive_receipt_numbers AFTER UPDATE OF status ON receipts
 FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN('REJECTED','CANCELLED'))
 EXECUTE FUNCTION v492_release_inactive_receipt_numbers();

-- Existing returned receipts keep their lines and history. Remove their unused claims.
DELETE FROM bundle_number_registry k USING receipts r
WHERE r.id=k.owner_id AND r.status='REJECTED' AND v492_unused_receipt_number(k);

CREATE OR REPLACE FUNCTION bundle_number_correction_values(b bundles, label text)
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
 OR EXISTS(SELECT 1 FROM public.bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
           AND public.v265_bundle_key(q.original->>'bundle_no')=identity_key AND q.bundle_id<>b.id)
 THEN RAISE EXCEPTION 'DUPLICATE_BUNDLE_NO' USING ERRCODE='23514'; END IF;

 IF EXISTS(SELECT 1 FROM public.historical_stock_units h WHERE h.active AND h.product_code='CU_CATHODE'
           AND h.unit_key=public.historical_stock_key(number))
 THEN RAISE EXCEPTION 'HISTORICAL_UNIT_CONFLICT' USING ERRCODE='23505'; END IF;

 IF EXISTS(SELECT 1 FROM public.v492_active_receipt_number_lines l WHERE public.v265_bundle_key(l.bundle_no)=identity_key
           AND NOT (l.receipt_id=b.receipt_id AND
            (public.v265_bundle_key(b.bundle_no)=identity_key OR EXISTS (
             SELECT 1 FROM public.bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
              AND public.v265_bundle_key(q.original->>'bundle_no')=identity_key AND q.bundle_id=b.id))))
 THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_RECEIPT_CONFLICT' USING ERRCODE='23514'; END IF;

 IF EXISTS(SELECT 1 FROM public.bundle_number_registry k WHERE k.number_key=identity_key
           AND (k.conflicted OR k.owner_id IS DISTINCT FROM b.receipt_id))
 THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_REGISTRY_CONFLICT' USING ERRCODE='23514'; END IF;

 IF EXISTS(SELECT 1 FROM public.batches t WHERE t.project_id=b.project_id AND t.code=batch_code AND NOT t.active)
 THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_INACTIVE_BATCH' USING ERRCODE='23514'; END IF;
 RETURN NEXT;
END $$;

CREATE FUNCTION v492_cancel_receipt(actor uuid, document uuid, expected int, reason text, operation_id text)
 RETURNS receipts LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r receipts; saved receipts; warehouse uuid;
BEGIN
 PERFORM public.v24_revision();
 SELECT * INTO r FROM public.receipts WHERE id=document FOR UPDATE;
 IF NOT FOUND OR r.version IS DISTINCT FROM expected OR r.status NOT IN('DRAFT','REJECTED')
 THEN RAISE EXCEPTION 'RECEIPT_CANCEL_STATE' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=actor AND u.active AND u.deleted_at IS NULL
  AND (u.id=r.created_by OR u.role_code='admin'))
 THEN RAISE EXCEPTION 'RECEIPT_CANCEL_ROLE' USING ERRCODE='42501'; END IF;
 FOR warehouse IN SELECT DISTINCT l.warehouse_id FROM public.receipt_lines rl
                  JOIN public.locations l ON l.id=rl.location_id WHERE rl.receipt_id=r.id LOOP
  PERFORM public.v23_require(actor,'receipt:write',r.project_id,r.customer_id,warehouse);
 END LOOP;
 IF NOT FOUND THEN PERFORM public.v23_require(actor,'receipt:write',r.project_id,r.customer_id,NULL); END IF;
 IF coalesce(length(btrim(reason)),0) NOT BETWEEN 1 AND 500
 THEN RAISE EXCEPTION 'RECEIPT_CANCEL_REASON' USING ERRCODE='23514'; END IF;
 UPDATE public.receipts SET status='CANCELLED',cancelled_by=actor,cancelled_at=now(),
  cancel_reason=btrim(reason),version=version+1,updated_at=now() WHERE id=r.id RETURNING * INTO saved;
 INSERT INTO public.audit_logs(actor_id,action,entity_type,entity_id,before_data,after_data,request_id)
 VALUES(actor,'receipt_cancelled','receipts',r.id::text,to_jsonb(r),to_jsonb(saved),operation_id);
 RETURN saved;
END $$;

REVOKE ALL ON FUNCTION v492_lock_bundle_number(text,uuid,jsonb),v492_release_inactive_receipt_numbers(),
 v492_cancel_receipt(uuid,uuid,int,text,text) FROM PUBLIC,musonoi_app;
GRANT EXECUTE ON FUNCTION v492_cancel_receipt(uuid,uuid,int,text,text) TO musonoi_app;

INSERT INTO role_permission_caps(role_code,permission_code)
 VALUES('admin','inventory:correct-number-review') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_code,permission_code)
 VALUES('admin','inventory:correct-number-review') ON CONFLICT DO NOTHING;

-- Allow the administrator to review number changes through the same guarded approval.
DO $migration$
DECLARE definition text:=pg_get_functiondef('bundle_correction_review(uuid,uuid,uuid,text,text)'::regprocedure);
 anchor text:=$sql$u.role_code='production_manager' AND p.permission_code='inventory:correct-number-review'$sql$;
BEGIN
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Expected the bundle number approval role guard'; END IF;
 EXECUTE replace(definition,anchor,$sql$u.role_code IN('production_manager','admin') AND p.permission_code='inventory:correct-number-review'$sql$);
END $migration$;
