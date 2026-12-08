-- Preserve the original quantity and release only reservations with terminal cancellation evidence.
SELECT pg_advisory_xact_lock(21004);
SELECT pg_advisory_xact_lock(477189);

CREATE VIEW export_license_cancelled_reservations AS
 SELECT a.id,a.license_id,a.co_plan_id,g.id group_id,m.loading_id cu_loading_id,co.current_load_id co_loading_id
 FROM export_license_allocations a
 LEFT JOIN loading_plan_documents d ON d.id=a.cu_plan_id
 LEFT JOIN loading_plan_groups g ON g.id=d.group_id
 LEFT JOIN loading_plan_matches m ON m.document_id=d.id
 LEFT JOIN loading_orders cu ON cu.id=m.loading_id
 LEFT JOIN co_loading_plans co ON co.id=a.co_plan_id
 LEFT JOIN co_loading_orders cl ON cl.id=co.current_load_id
 WHERE a.state='RESERVED'
  AND (d.cancelled_at IS NOT NULL OR g.cancelled_at IS NOT NULL OR cu.status='CANCELLED'
       OR co.status='CANCELLED' OR cl.status='CANCELLED')
  AND NOT EXISTS(SELECT 1 FROM export_license_postings p WHERE p.allocation_id=a.id)
  AND NOT EXISTS(SELECT 1 FROM gate_permits p JOIN gate_exits e ON e.permit_id=p.id
   WHERE p.cu_loading_id=m.loading_id OR p.co_order_id=co.current_load_id);

CREATE FUNCTION export_license_release_cancelled_loading() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target uuid;
BEGIN
 target:=NEW.id;
 PERFORM l.id FROM public.export_licenses l
 WHERE EXISTS(SELECT 1 FROM public.export_license_cancelled_reservations x WHERE x.license_id=l.id
  AND target=CASE TG_TABLE_NAME WHEN 'loading_plan_groups' THEN x.group_id
   WHEN 'loading_orders' THEN x.cu_loading_id WHEN 'co_loading_plans' THEN x.co_plan_id ELSE x.co_loading_id END)
 ORDER BY l.id FOR UPDATE;
 UPDATE public.export_license_allocations a SET state='RELEASED',closed_at=clock_timestamp()
 FROM public.export_license_cancelled_reservations x
 WHERE a.id=x.id AND target=CASE TG_TABLE_NAME WHEN 'loading_plan_groups' THEN x.group_id
  WHEN 'loading_orders' THEN x.cu_loading_id WHEN 'co_loading_plans' THEN x.co_plan_id ELSE x.co_loading_id END;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION export_license_release_cancelled_loading() FROM PUBLIC,musonoi_app;

-- Evaluate the final match: cancelling an order can return an active plan to waiting for rematch.
CREATE CONSTRAINT TRIGGER export_license_release_cancelled_cu_load AFTER UPDATE ON loading_orders
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status AND NEW.status='CANCELLED')
 EXECUTE FUNCTION export_license_release_cancelled_loading();
CREATE CONSTRAINT TRIGGER export_license_release_cancelled_cu_group AFTER UPDATE ON loading_plan_groups
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL)
 EXECUTE FUNCTION export_license_release_cancelled_loading();
CREATE CONSTRAINT TRIGGER export_license_release_cancelled_co_plan AFTER UPDATE ON co_loading_plans
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status AND NEW.status='CANCELLED')
 EXECUTE FUNCTION export_license_release_cancelled_loading();
CREATE CONSTRAINT TRIGGER export_license_release_cancelled_co_load AFTER UPDATE ON co_loading_orders
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status AND NEW.status='CANCELLED')
 EXECUTE FUNCTION export_license_release_cancelled_loading();

UPDATE export_license_allocations a SET state='RELEASED',closed_at=clock_timestamp()
FROM export_license_cancelled_reservations x WHERE a.id=x.id;
