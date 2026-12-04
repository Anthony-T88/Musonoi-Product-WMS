-- Restore the existing preparation approval only after the last loading claim is released.
CREATE FUNCTION copper_preparation_can_resume(lot_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(
  SELECT 1 FROM allocations a
  WHERE a.id=lot_id AND a.workflow_version='2.6.1' AND a.workflow_state='PARTIAL' AND a.status='LOCKED'
    AND v262_lot_approval_active(a.id)
    AND EXISTS(SELECT 1 FROM reservations held WHERE held.allocation_id=a.id AND held.released_at IS NULL)
    AND NOT EXISTS(
     SELECT 1 FROM allocation_items i JOIN bundles b ON b.id=i.bundle_id
     WHERE i.allocation_id=a.id AND copper_return_preparation_item_current(a.id,b.id) AND (
      b.physical_status IS DISTINCT FROM 'IN_STOCK'
      OR NOT EXISTS(SELECT 1 FROM reservations held
       WHERE held.allocation_id=a.id AND held.bundle_id=b.id AND held.released_at IS NULL)
      OR EXISTS(SELECT 1 FROM loading_items li WHERE li.bundle_id=b.id AND li.active)
      OR EXISTS(
       SELECT 1 FROM loading_items li JOIN reservations prior ON prior.id=li.reservation_id
       WHERE prior.allocation_id=a.id AND li.bundle_id=b.id AND NOT li.plan_removed AND v31_load_posted(li.loading_id)
         AND NOT EXISTS(SELECT 1 FROM outbound_corrections q
          WHERE q.loading_id=li.loading_id AND q.kind='RETURN_OUTBOUND' AND q.status='APPLIED')
      )
     )
    )
 );
$$;

CREATE FUNCTION copper_resume_preparations_after_release(load_id uuid) RETURNS void
 LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM v24_revision();
 PERFORM pg_advisory_xact_lock(21004);
 UPDATE allocations a SET workflow_state='PREPARED',version=a.version+1
 WHERE a.workflow_state='PARTIAL' AND copper_preparation_can_resume(a.id) AND EXISTS(
  SELECT 1 FROM reservations r JOIN loading_items i ON i.reservation_id=r.id
  JOIN loading_orders l ON l.id=i.loading_id
  WHERE r.allocation_id=a.id AND NOT i.active AND (
   i.loading_id=load_id OR (load_id IS NULL AND (l.status='CANCELLED' OR i.plan_removed))
  )
 );
END;
$$;

REVOKE ALL ON FUNCTION copper_preparation_can_resume(uuid),copper_resume_preparations_after_release(uuid) FROM PUBLIC,musonoi_app;

DO $migration$
DECLARE signature text; anchor text; addition text; definition text;
BEGIN
 FOR signature,anchor,addition IN VALUES
  ('v265_lot_guard()','SELECT * INTO p FROM sales_plans WHERE id=NEW.plan_id FOR UPDATE;',
   $code$-- A return to an already approved stage does not post a new preparation approval.
 IF TG_OP='UPDATE' AND NEW.workflow_state='PREPARED' AND NEW.plan_id=OLD.plan_id
    AND NEW.status=OLD.status AND copper_preparation_can_resume(OLD.id) THEN RETURN NEW; END IF;
 $code$),
  ('v26_load_action(uuid,uuid,int,text,jsonb)','RETURN d;END',
   $code$IF action='reject' AND d.workflow_state='REJECTED' THEN
  PERFORM copper_resume_preparations_after_release(doc);
 END IF;
 $code$),
  ('loading_action(uuid,uuid,int,text,text)','RETURN d;',
   $code$PERFORM copper_resume_preparations_after_release(doc);
 $code$),
  ('v31_save_load(uuid,uuid,int,uuid,int,uuid[],text)','RETURN d;END',
   $code$IF doc IS NOT NULL AND d.workflow_state='PENDING' THEN
  PERFORM copper_resume_preparations_after_release(doc);
 END IF;
 $code$)
 LOOP
  definition:=pg_get_functiondef(signature::regprocedure);
  IF strpos(definition,anchor)=0 OR strpos(substr(definition,strpos(definition,anchor)+length(anchor)),anchor)>0 THEN
   RAISE EXCEPTION '246: unexpected definition for %',signature;
  END IF;
  EXECUTE replace(definition,anchor,addition||anchor);
 END LOOP;
END;
$migration$;

-- Recover existing batches with a released declaration and no remaining stock issue.
SELECT copper_resume_preparations_after_release(NULL);
