-- Confirm a metal entry immediately and retain every earlier event.
CREATE OR REPLACE FUNCTION co_metal_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 historical boolean:=TG_TABLE_NAME='co_historical_metal_events';
 permission_set text[]:=ARRAY['co:metal-read','outbound:read'];
 prior_version int;
 live_order uuid;
 target record;
 authorized boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('co-metal:'||NEW.outbound_id,0));
 IF NEW.action IS DISTINCT FROM 'CONFIRMED' THEN
  RAISE EXCEPTION 'CO_METAL_STATE' USING ERRCODE='23514';
 END IF;

 IF historical THEN
  SELECT b.project_id,b.warehouse_id,b.customer_id INTO target
  FROM historical_business_documents d
  JOIN historical_backfills b ON b.source_id=d.source_id
  JOIN historical_movement_documents m ON m.id=b.source_id
  WHERE d.id=NEW.outbound_id AND d.kind='OUTBOUND' AND m.product_code='CO_HYDROXIDE'
   AND m.movement_type='OUTBOUND' AND m.voided_at IS NULL
   AND EXISTS(SELECT 1 FROM historical_movement_lines l WHERE l.document_id=m.id)
  FOR SHARE OF m;
  IF NOT FOUND THEN RAISE EXCEPTION 'CO_METAL_NOT_POSTED' USING ERRCODE='23514'; END IF;
  SELECT max(version) INTO prior_version FROM co_historical_metal_events WHERE outbound_id=NEW.outbound_id;
  permission_set:=permission_set||ARRAY['outbound:logistics-review','outbound:production-approve'];
  SELECT EXISTS(
   SELECT 1 FROM users u
   JOIN role_permissions r ON r.role_code=u.role_code AND r.permission_code=ANY(permission_set)
   JOIN user_scopes s ON s.user_id=u.id AND s.project_id=target.project_id
   WHERE u.id=NEW.actor_id AND u.active AND u.deleted_at IS NULL
    AND (s.warehouse_id IS NULL OR s.warehouse_id=target.warehouse_id)
    AND (s.customer_id IS NULL OR s.customer_id=target.customer_id)
  ) INTO authorized;
 ELSE
  SELECT order_id INTO live_order FROM co_outbounds WHERE id=NEW.outbound_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CO_METAL_NOT_POSTED' USING ERRCODE='23514'; END IF;
  SELECT max(version) INTO prior_version FROM co_metal_events WHERE outbound_id=NEW.outbound_id;
  SELECT EXISTS(SELECT 1 FROM unnest(permission_set) p(permission)
   WHERE co_execution_authorized(NEW.actor_id,p.permission,live_order)) INTO authorized;
 END IF;
 IF NOT authorized THEN RAISE EXCEPTION 'CO_METAL_PERMISSION' USING ERRCODE='23514'; END IF;
 IF NEW.version<>coalesce(prior_version,0)+1 THEN RAISE EXCEPTION 'CO_METAL_STALE' USING ERRCODE='23514'; END IF;
 NEW.occurred_at:=clock_timestamp();
 RETURN NEW;
END $$;
