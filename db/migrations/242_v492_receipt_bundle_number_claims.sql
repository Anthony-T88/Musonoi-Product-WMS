-- A number held only by a removed receipt draft line can be used again.
LOCK TABLE receipt_lines, bundle_number_registry IN SHARE ROW EXCLUSIVE MODE;

CREATE FUNCTION v492_unused_receipt_number(k bundle_number_registry) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN k.conflicted OR k.owner_id IS NULL OR jsonb_typeof(k.sources)<>'array' THEN false
 ELSE jsonb_array_length(k.sources)>0
  AND EXISTS(SELECT 1 FROM public.receipts r WHERE r.id=k.owner_id)
  AND NOT EXISTS(SELECT 1 FROM public.receipt_lines l WHERE public.v265_bundle_key(l.bundle_no)=k.number_key)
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

CREATE FUNCTION v492_release_receipt_number() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE old_key text:=public.v265_bundle_key(OLD.bundle_no);
BEGIN
 IF TG_OP='UPDATE' AND public.v265_bundle_key(NEW.bundle_no)=old_key THEN RETURN NULL; END IF;
 DELETE FROM public.bundle_number_registry k
 WHERE k.number_key=old_key AND k.owner_id=OLD.receipt_id AND public.v492_unused_receipt_number(k);
 RETURN NULL;
END $$;

-- Saving a draft replaces its lines in one transaction. Check the final set.
CREATE CONSTRAINT TRIGGER v492_release_receipt_number
 AFTER DELETE OR UPDATE OF bundle_no ON receipt_lines
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION v492_release_receipt_number();

REVOKE ALL ON FUNCTION v492_unused_receipt_number(bundle_number_registry),v492_release_receipt_number()
 FROM PUBLIC,musonoi_app;

DELETE FROM bundle_number_registry k WHERE v492_unused_receipt_number(k);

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

 IF EXISTS(SELECT 1 FROM public.receipt_lines l WHERE public.v265_bundle_key(l.bundle_no)=identity_key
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
