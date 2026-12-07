-- Keep confirmed receipt lines as evidence while using the corrected bundle identity for new claims.
SELECT pg_advisory_xact_lock(24000);
LOCK TABLE receipts, receipt_lines, bundles, bundle_corrections, bundle_number_registry IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE VIEW v492_active_receipt_number_lines AS
 SELECT l.id,l.receipt_id,l.bundle_no FROM receipt_lines l JOIN receipts r ON r.id=l.receipt_id
 WHERE r.status IN('DRAFT','PENDING','CONFIRMED')
  AND NOT (r.status='CONFIRMED' AND EXISTS (
   SELECT 1 FROM bundles b JOIN bundle_corrections q ON q.bundle_id=b.id
   WHERE b.receipt_id=r.id AND b.receipt_line_id=l.id
    AND v265_bundle_key(b.bundle_no)<>v265_bundle_key(l.bundle_no)
    AND q.state='APPROVED' AND q.changes?'bundle_no'
    AND v265_bundle_key(q.original->>'bundle_no')=v265_bundle_key(l.bundle_no)
  ));

-- Release only claims traceable to this bundle or its exact receipt line.
CREATE FUNCTION v493_releasable_bundle_claim(k bundle_number_registry, b bundles) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN k.conflicted OR k.owner_id IS DISTINCT FROM b.receipt_id
                  OR jsonb_typeof(k.sources) IS DISTINCT FROM 'array' THEN false
 ELSE jsonb_array_length(k.sources)>0
  AND NOT EXISTS(SELECT 1 FROM public.bundles current_bundle
   WHERE public.v265_bundle_key(current_bundle.bundle_no)=k.number_key)
  AND NOT EXISTS(SELECT 1 FROM public.v492_active_receipt_number_lines l
   WHERE public.v265_bundle_key(l.bundle_no)=k.number_key)
  AND NOT EXISTS(SELECT 1 FROM public.historical_stock_units h WHERE h.active AND h.product_code='CU_CATHODE'
   AND h.unit_key=public.historical_stock_key(k.number_key))
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(k.sources) AS s(evidence)
   WHERE (public.v265_bundle_key(s.evidence->>'bundle_no')=k.number_key AND CASE
    WHEN s.evidence?'table' THEN
     (s.evidence->>'table'='bundles' AND s.evidence->>'id'=b.id::text)
     OR (s.evidence->>'table'='receipt_lines' AND s.evidence->>'id'=b.receipt_line_id::text)
    ELSE s.evidence->>'receipt_id'=b.receipt_id::text AND
     (s.evidence->>'bundle_id'=b.id::text OR s.evidence->>'line_id'=b.receipt_line_id::text)
   END) IS NOT TRUE)
 END;
$$;

CREATE FUNCTION v493_release_bundle_number_on_correction() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.bundle_corrections q WHERE q.bundle_id=NEW.id
    AND q.state='APPROVED' AND q.changes?'bundle_no' AND q.applied_txid=txid_current()
    AND q.original->>'bundle_no'=OLD.bundle_no AND q.changes->>'bundle_no'=NEW.bundle_no) THEN
  DELETE FROM public.bundle_number_registry k
  WHERE k.number_key=public.v265_bundle_key(OLD.bundle_no) AND public.v493_releasable_bundle_claim(k,NEW);
 END IF;
 RETURN NULL;
END $$;

CREATE TRIGGER v493_release_bundle_number_on_correction AFTER UPDATE OF bundle_no ON bundles
 FOR EACH ROW WHEN (OLD.bundle_no IS DISTINCT FROM NEW.bundle_no)
 EXECUTE FUNCTION v493_release_bundle_number_on_correction();

REVOKE ALL ON FUNCTION v493_releasable_bundle_claim(bundle_number_registry,bundles),
 v493_release_bundle_number_on_correction() FROM PUBLIC,musonoi_app;

-- Remove the former-label checks. The receipt view, current bundles, registry and historical stock still guard claims.
DO $migration$
DECLARE guard regprocedure; definition text; original text;
BEGIN
 FOR guard,original IN SELECT * FROM (VALUES
  ('v265_receipt_identity_guard()'::regprocedure,$old$
   OR EXISTS(SELECT 1 FROM public.bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
      AND public.v265_bundle_key(q.original->>'bundle_no')=k)$old$),
  ('v492_unused_receipt_number(bundle_number_registry)'::regprocedure,$old$
  AND NOT EXISTS(SELECT 1 FROM public.bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
    AND public.v265_bundle_key(q.original->>'bundle_no')=k.number_key)$old$),
  ('bundle_number_correction_values(bundles,text)'::regprocedure,$old$
 OR EXISTS(SELECT 1 FROM public.bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
           AND public.v265_bundle_key(q.original->>'bundle_no')=identity_key AND q.bundle_id<>b.id)$old$)
 ) AS definitions(guard,original) LOOP
  definition:=replace(pg_get_functiondef(guard),chr(13)||chr(10),chr(10));
  IF strpos(definition,original)=0 THEN RAISE EXCEPTION 'Expected the former bundle number guard in %',guard; END IF;
  EXECUTE replace(definition,original,'');
 END LOOP;
END $migration$;

-- Reversals of old adjustments must still refer to the bundle that received the adjustment.
DO $migration$
DECLARE definition text:=pg_get_functiondef('adjustment_reverse(uuid,uuid,uuid,text)'::regprocedure);
 anchor text:='IF b.net_weight<>(l.after_data';
 guarded text:=$guard$IF NOT FOUND OR NOT EXISTS(
  SELECT 1 FROM inventory_events e WHERE e.bundle_id=b.id AND e.event_type='ADJUST_'||l.kind
   AND e.after_data->>'adjustment_id'=d.id::text
 ) OR EXISTS(
  SELECT 1 FROM bundle_corrections q WHERE q.bundle_id=b.id AND q.state='APPROVED' AND q.changes?'bundle_no'
   AND q.reviewed_at>=d.approved_at
 ) OR b.net_weight<>(l.after_data$guard$;
BEGIN
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Expected the original adjustment reversal guard'; END IF;
 EXECUTE replace(definition,anchor,guarded);
END $migration$;

-- Apply the same release rule to number corrections approved in earlier releases.
DELETE FROM bundle_number_registry k USING bundle_corrections q,bundles b,receipts r
 WHERE q.bundle_id=b.id AND b.receipt_id=r.id AND r.status='CONFIRMED'
  AND q.state='APPROVED' AND q.changes?'bundle_no'
  AND k.number_key=v265_bundle_key(q.original->>'bundle_no') AND v493_releasable_bundle_claim(k,b);
