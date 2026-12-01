-- Preserve applied legacy records. A verified restoration adds a new fact.
CREATE TABLE copper_vehicle_restorations(
 loading_id uuid PRIMARY KEY REFERENCES loading_orders(id),
 correction_id uuid NOT NULL UNIQUE REFERENCES outbound_corrections(id),
 revision_id bigint NOT NULL REFERENCES inventory_revisions(id),
 actor_id uuid NOT NULL REFERENCES users(id),
 plan_id uuid NOT NULL REFERENCES loading_plan_documents(id),
 reason text NOT NULL
);
CREATE TRIGGER copper_vehicle_restorations_immutable BEFORE UPDATE OR DELETE ON copper_vehicle_restorations
 FOR EACH ROW EXECUTE FUNCTION v23_immutable();
GRANT SELECT ON copper_vehicle_restorations TO musonoi_app;

CREATE FUNCTION copper_vehicle_key(plate text) RETURNS text
 LANGUAGE sql IMMUTABLE PARALLEL SAFE RETURNS NULL ON NULL INPUT SET search_path=pg_catalog
 AS $$ SELECT upper(regexp_replace(plate,'[[:space:]-]+','','g')) $$;
REVOKE ALL ON FUNCTION copper_vehicle_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION copper_vehicle_key(text) TO musonoi_app;

CREATE VIEW copper_loading_vehicle AS
 SELECT l.id loading_id,
  coalesce(nullif(btrim(q.vehicle_no),''),nullif(btrim(p.vehicle_no),''),
   nullif(btrim(t.fields->>'vehicle_no'),''),l.vehicle_no) vehicle_no,
  CASE WHEN q.id IS NOT NULL THEN jsonb_build_object('id',q.id,'code',q.code,
   'vehicle_no',q.vehicle_no,'applied_revision',q.applied_revision::text) END authorized_correction
 FROM loading_orders l
 LEFT JOIN loading_plan_matches m ON m.loading_id=l.id
 LEFT JOIN loading_plan_documents p ON p.id=m.document_id
 LEFT JOIN export_transport t ON t.loading_id=l.id
 LEFT JOIN copper_vehicle_restorations restored ON restored.loading_id=l.id
 LEFT JOIN LATERAL (
  SELECT c.id,c.code,c.proposed_data->>'vehicle_no' vehicle_no,c.applied_revision
  FROM outbound_corrections c
  WHERE c.loading_id=l.id AND c.kind='VEHICLE' AND c.status='APPLIED' AND restored.loading_id IS NULL
  ORDER BY c.applied_at DESC NULLS LAST,c.id DESC LIMIT 1
 ) q ON true;
GRANT SELECT ON copper_loading_vehicle TO musonoi_app;

CREATE FUNCTION copper_restore_planned_vehicle(p_actor uuid,p_loading text,p_correction text,
 p_confirmed_plate text,p_confirmed_trailer text,p_reason text) RETURNS jsonb
 LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
 l loading_orders;
 plan loading_plan_documents;
 departure record;
 old_scope record;
 correction jsonb;
 before_plate text;
 revision bigint;
 result jsonb;
BEGIN
 IF nullif(btrim(p_loading),'') IS NULL OR nullif(btrim(p_correction),'') IS NULL
   OR coalesce(length(btrim(p_reason)),0) NOT BETWEEN 5 AND 1000
   OR coalesce(length(copper_vehicle_key(p_confirmed_plate)),0) NOT BETWEEN 1 AND 80
   OR coalesce(length(copper_vehicle_key(p_confirmed_trailer)),0) NOT BETWEEN 1 AND 80 THEN
  RAISE EXCEPTION 'VEHICLE_RESTORE_INPUT' USING ERRCODE='23514';
 END IF;
 revision:=v24_revision();
 SELECT * INTO l FROM loading_orders WHERE code=p_loading FOR UPDATE;
 IF NOT FOUND OR l.status IN('CANCELLED','REVERSED','DEPARTED') OR l.manager_at IS NOT NULL
   OR l.workflow_state IS NULL OR l.workflow_state NOT IN('PENDING','READY','REJECTED','DEPARTED_PENDING','DEPARTED_CORRECTION')
   OR EXISTS(SELECT 1 FROM outbound_orders o WHERE o.loading_id=l.id AND o.status='DEPARTED') THEN
  RAISE EXCEPTION 'VEHICLE_RESTORE_REQUIRES_OPEN_LOAD' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM loading_items i WHERE i.loading_id=l.id AND i.active AND NOT i.plan_removed) THEN
  RAISE EXCEPTION 'VEHICLE_RESTORE_REQUIRES_OPEN_LOAD' USING ERRCODE='23514';
 END IF;
 FOR old_scope IN SELECT DISTINCT loc.warehouse_id FROM loading_items i
  JOIN locations loc ON loc.id=i.original_location_id
  WHERE i.loading_id=l.id AND NOT i.plan_removed
 LOOP
  PERFORM v23_require(p_actor,'outbound:approve',l.project_id,l.customer_id,old_scope.warehouse_id);
 END LOOP;
 IF EXISTS(SELECT 1 FROM outbound_corrections q WHERE q.loading_id=l.id
   AND q.status IN('REQUESTED','AUTHORIZED','RETURN_VERIFIED')) THEN
  RAISE EXCEPTION 'VEHICLE_RESTORE_OPEN_CORRECTION' USING ERRCODE='23514';
 END IF;
 SELECT v.authorized_correction INTO correction FROM copper_loading_vehicle v WHERE v.loading_id=l.id;
 IF correction->>'code' IS DISTINCT FROM p_correction
   OR copper_vehicle_key(l.vehicle_no) IS DISTINCT FROM copper_vehicle_key(correction->>'vehicle_no') THEN
  RAISE EXCEPTION 'VEHICLE_RESTORE_CORRECTION_CHANGED' USING ERRCODE='23514';
 END IF;
 SELECT p.* INTO plan FROM loading_plan_matches m JOIN loading_plan_documents p ON p.id=m.document_id
  WHERE m.loading_id=l.id AND p.cancelled_at IS NULL;
 SELECT v.truck_no,a.trailer_one INTO departure
  FROM vehicle_arrivals a JOIN sales_dispatch_vehicles v ON v.id=a.dispatch_vehicle_id
  JOIN loading_plan_groups g ON g.id=plan.group_id AND g.sales_plan_id=a.sales_plan_id AND g.cancelled_at IS NULL
  WHERE a.id=plan.arrival_id AND a.registration_phase='CONFIRMED' AND v.cancelled_at IS NULL;
 IF NOT FOUND OR copper_vehicle_key(plan.vehicle_no) IS DISTINCT FROM copper_vehicle_key(departure.truck_no)
   OR copper_vehicle_key(plan.vehicle_no) IS DISTINCT FROM copper_vehicle_key(p_confirmed_plate)
   OR copper_vehicle_key(departure.trailer_one) IS DISTINCT FROM copper_vehicle_key(p_confirmed_trailer)
   OR copper_vehicle_key(l.vehicle_no) IS NOT DISTINCT FROM copper_vehicle_key(plan.vehicle_no) THEN
  RAISE EXCEPTION 'VEHICLE_RESTORE_PLAN_ARRIVAL_MISMATCH' USING ERRCODE='23514';
 END IF;
 before_plate:=l.vehicle_no;
 UPDATE loading_orders SET vehicle_no=plan.vehicle_no,version=version+1 WHERE id=l.id RETURNING * INTO l;
 INSERT INTO copper_vehicle_restorations(loading_id,correction_id,revision_id,actor_id,plan_id,reason)
  VALUES(l.id,(correction->>'id')::uuid,revision,p_actor,plan.id,btrim(p_reason));
 INSERT INTO outbound_correction_steps(correction_id,action,actor_id,reason)
  VALUES((correction->>'id')::uuid,'restore-planned-vehicle',p_actor,btrim(p_reason));
 result:=jsonb_build_object('loading_code',l.code,'plan_code',plan.code,'correction_code',p_correction,
  'vehicle_no',l.vehicle_no,'trailer_one',departure.trailer_one,'revision_id',revision,'reason',btrim(p_reason));
 INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,before_data,after_data)
  VALUES(p_actor,'legacy_vehicle_restored','loading_orders',l.id::text,
   jsonb_build_object('vehicle_no',before_plate,'correction',correction),result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION copper_restore_planned_vehicle(uuid,text,text,text,text,text) FROM PUBLIC,musonoi_app;
