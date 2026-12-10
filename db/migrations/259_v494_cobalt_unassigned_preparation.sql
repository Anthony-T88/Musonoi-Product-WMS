ALTER TABLE preparation_plans
 ADD COLUMN allocate_at_loading boolean NOT NULL DEFAULT false,
 ALTER COLUMN customer_id DROP NOT NULL,
 ALTER COLUMN shipment_month DROP NOT NULL,
 DROP CONSTRAINT preparation_plans_check,
 ADD CONSTRAINT preparation_plans_product_assignment CHECK (
  (product_code='CU_CATHODE' AND NOT allocate_at_loading AND cu_sales_plan_id IS NOT NULL
   AND co_sales_plan_id IS NULL AND customer_id IS NOT NULL AND shipment_month IS NOT NULL
   AND warehouse_id IS NULL AND co_preparation_id IS NULL AND batch_no ~ '^RMM-CU-[0-9]{4}-(0[1-9]|[1-9][0-9]{1,35})$')
  OR (product_code='CO_HYDROXIDE' AND cu_sales_plan_id IS NULL AND warehouse_id IS NOT NULL
   AND allocation_id IS NULL AND batch_no ~ '^RMM-CO-[0-9]{4}-[0-9]{3,}$'
   AND ((co_sales_plan_id IS NOT NULL AND customer_id IS NOT NULL AND shipment_month IS NOT NULL)
      OR (allocate_at_loading AND co_sales_plan_id IS NULL AND customer_id IS NULL AND shipment_month IS NULL)))
 );
ALTER TABLE preparation_plan_events ADD COLUMN loading_plan_id uuid REFERENCES co_loading_plans(id);

CREATE FUNCTION cobalt_sync_preparation_assignment(batch uuid, actor uuid, source_plan uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE prep preparation_plans; chosen co_sales_plans;
BEGIN
 SELECT * INTO prep FROM preparation_plans
 WHERE co_preparation_id=batch AND allocate_at_loading AND state='APPROVED' FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT s.* INTO chosen FROM co_loading_plans l JOIN co_sales_plans s ON s.id=l.sales_plan_id
 WHERE l.preparation_id=batch AND l.status<>'CANCELLED'
   AND NOT EXISTS(SELECT 1 FROM export_license_allocations x WHERE x.co_plan_id=l.id AND x.state='RELEASED')
 ORDER BY l.created_at,l.id LIMIT 1;
 IF prep.co_sales_plan_id IS NOT DISTINCT FROM chosen.id THEN RETURN; END IF;
 IF chosen.id IS NULL AND EXISTS (
  SELECT 1 FROM co_loading_orders o WHERE o.preparation_id=batch AND o.status='WAITING'
 ) THEN RETURN; END IF;
 IF chosen.id IS NULL AND EXISTS (
  SELECT 1 FROM co_load_executions e WHERE e.preparation_id=batch AND (e.confirmed_at IS NOT NULL
   OR EXISTS(SELECT 1 FROM co_load_bags b WHERE b.order_id=e.order_id))
 ) THEN RETURN; END IF;
 UPDATE preparation_plans SET co_sales_plan_id=chosen.id,customer_id=chosen.customer_id,
  shipment_month=chosen.shipment_month,version=version+1 WHERE id=prep.id;
 INSERT INTO preparation_plan_events(plan_id,action,actor_id,reason,co_preparation_id,loading_plan_id)
 VALUES(prep.id,'EDIT',actor,CASE WHEN chosen.id IS NULL THEN 'LOADING_ALLOCATION_RELEASED'
  ELSE 'LOADING_ALLOCATION_ASSIGNED: '||chosen.code END,batch,source_plan);
END $$;

CREATE FUNCTION cobalt_sync_preparation_from_loading() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.preparation_id<>NEW.preparation_id THEN
  PERFORM cobalt_sync_preparation_assignment(OLD.preparation_id,NEW.updated_by,NEW.id);
 END IF;
 PERFORM cobalt_sync_preparation_assignment(NEW.preparation_id,NEW.updated_by,NEW.id);
 RETURN NEW;
END $$;
CREATE TRIGGER cobalt_loading_preparation_assignment
 AFTER INSERT OR UPDATE OF preparation_id,status ON co_loading_plans
 FOR EACH ROW EXECUTE FUNCTION cobalt_sync_preparation_from_loading();

CREATE FUNCTION cobalt_sync_preparation_from_license() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.co_plan_id IS NOT NULL AND NEW.state='RELEASED' AND OLD.state IS DISTINCT FROM NEW.state THEN
  PERFORM cobalt_sync_preparation_assignment(l.preparation_id,l.updated_by,l.id)
   FROM co_loading_plans l WHERE l.id=NEW.co_plan_id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cobalt_license_preparation_assignment AFTER UPDATE OF state ON export_license_allocations
 FOR EACH ROW EXECUTE FUNCTION cobalt_sync_preparation_from_license();
REVOKE ALL ON FUNCTION cobalt_sync_preparation_assignment(uuid,uuid,uuid),
 cobalt_sync_preparation_from_loading(),cobalt_sync_preparation_from_license() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cobalt_sync_preparation_assignment(uuid,uuid,uuid),
 cobalt_sync_preparation_from_loading(),cobalt_sync_preparation_from_license() TO musonoi_app;
