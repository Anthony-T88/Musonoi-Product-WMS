-- Use the same approval conditions for the review and the archive.
CREATE FUNCTION bundle_correction_approval_blocker(bid uuid, expected integer, requested timestamptz, change_number boolean)
 RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE
  WHEN NOT public.bundle_correction_available(b.id) THEN 'BUNDLE_CORRECTION_STOCK_UNAVAILABLE'
  WHEN change_number AND NOT public.bundle_number_correction_available(b.id) THEN 'BUNDLE_NUMBER_CORRECTION_UNAVAILABLE'
  WHEN EXISTS(SELECT 1 FROM public.reservations r WHERE r.bundle_id=b.id AND r.locked_at>=requested)
   THEN 'BUNDLE_CORRECTION_RESERVATION_AFTER_REQUEST'
  WHEN b.version<>expected THEN 'BUNDLE_CORRECTION_VERSION_CHANGED'
 END
 FROM public.bundles b WHERE b.id=bid;
$$;

REVOKE ALL ON FUNCTION bundle_correction_approval_blocker(uuid,integer,timestamptz,boolean) FROM PUBLIC,musonoi_app;
GRANT EXECUTE ON FUNCTION bundle_correction_approval_blocker(uuid,integer,timestamptz,boolean) TO musonoi_app;

DO $migration$
DECLARE definition text:=replace(pg_get_functiondef('bundle_correction_review(uuid,uuid,uuid,text,text)'::regprocedure),chr(13)||chr(10),chr(10));
 declaration text:='number_change boolean;';
 original text:=$guard$ IF decision='APPROVED' AND (b.version<>q.bundle_version OR NOT bundle_correction_available(b.id) OR
    EXISTS(SELECT 1 FROM reservations r WHERE r.bundle_id=b.id AND r.locked_at>=q.requested_at))
 THEN RAISE EXCEPTION 'BUNDLE_CORRECTION_STALE_OR_LOCKED' USING ERRCODE='23514'; END IF;
 after_values:=q.original||q.changes;
 IF decision='APPROVED' AND number_change THEN
  IF NOT bundle_number_correction_available(b.id)
  THEN RAISE EXCEPTION 'BUNDLE_NUMBER_CORRECTION_UNAVAILABLE' USING ERRCODE='23514'; END IF;$guard$;
 updated text:=$guard$ IF decision='APPROVED' THEN
  blocker:=bundle_correction_approval_blocker(b.id,q.bundle_version,q.requested_at,number_change);
  IF blocker IS NOT NULL THEN RAISE EXCEPTION USING MESSAGE=blocker, ERRCODE='23514'; END IF;
 END IF;
 after_values:=q.original||q.changes;
 IF decision='APPROVED' AND number_change THEN$guard$;
BEGIN
 IF strpos(definition,declaration)=0 OR strpos(definition,original)=0
 THEN RAISE EXCEPTION 'Expected the existing bundle correction approval conditions'; END IF;
 EXECUTE replace(replace(definition,declaration,declaration||' blocker text;'),original,updated);
END $migration$;
