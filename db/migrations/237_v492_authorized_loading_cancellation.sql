-- Restore the exclusive original location after a verified unload. Logistics
-- approval can release that location while the truck still holds the bundles.
DO $$
DECLARE definition text;signature text;anchor text;replacement text;
BEGIN
 FOR signature,anchor,replacement IN VALUES
  ('copper_prepared_return_check(uuid,uuid,text)',
   $old$AND NOT EXISTS(SELECT 1 FROM lot_location_claims claim WHERE claim.location_id=loc.id
     AND claim.released_at IS NULL AND claim.allocation_id<>a.id)$old$,
   $new$AND NOT EXISTS(SELECT 1 FROM lot_location_claims claim WHERE claim.released_at IS NULL AND (
     (claim.location_id=loc.id AND claim.allocation_id<>a.id)
     OR (claim.allocation_id=a.id AND claim.location_id<>loc.id)))$new$),
  ('v490_return_correction_action(uuid,uuid,int,text,text)',
   $old$  PERFORM v261_check_ready(r.allocation_id)$old$,
   $new$  WITH claimed AS (
   INSERT INTO lot_location_claims(location_id,allocation_id)
   SELECT DISTINCT i.original_location_id,r.allocation_id
   FROM loading_items i JOIN reservations r ON r.id=i.reservation_id
   WHERE i.loading_id=q.loading_id AND NOT i.plan_removed
    AND NOT EXISTS(SELECT 1 FROM lot_location_claims c WHERE c.allocation_id=r.allocation_id
     AND c.location_id=i.original_location_id AND c.released_at IS NULL)
   RETURNING location_id,allocation_id
  )
  INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data)
   SELECT actor,'lot_location_claimed','allocations',claimed.allocation_id::text,
    jsonb_build_object('location_id',claimed.location_id,'correction_id',q.id,'basis','VERIFIED_LOAD_CANCELLATION')
   FROM claimed;
  PERFORM v261_check_ready(r.allocation_id)$new$),
  ('v27_correction_create(uuid,uuid,int,text,text,jsonb)',
   $old$IF kind='VEHICLE' AND nullif(trim(payload->>'vehicle_no'),'') IS NULL THEN RAISE EXCEPTION 'V27_CORRECTION_EVIDENCE_REQUIRED' USING ERRCODE='23514';END IF;$old$,
   $new$IF kind='VEHICLE' THEN RAISE EXCEPTION 'V27_VEHICLE_CORRECTION_RETIRED' USING ERRCODE='23514';END IF;$new$),
  ('v32_prior_correction_action(uuid,uuid,int,text,text)',
   $old$IF action='authorize' AND q.status='REQUESTED' THEN$old$,
   $new$IF q.kind='VEHICLE' AND action IS DISTINCT FROM 'reject' THEN
  RAISE EXCEPTION 'V27_VEHICLE_CORRECTION_RETIRED' USING ERRCODE='23514';
 END IF;
 IF action='authorize' AND q.status='REQUESTED' THEN$new$)
 LOOP
  definition:=pg_get_functiondef(signature::regprocedure);
  IF strpos(definition,anchor)=0 THEN
   RAISE EXCEPTION 'Missing loading cancellation migration guard: %',signature;
  END IF;
  EXECUTE replace(definition,anchor,replacement);
 END LOOP;
END $$;
