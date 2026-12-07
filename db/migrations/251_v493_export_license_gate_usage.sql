-- The approved quantity was recorded in physical tonnes. Retain its numeric value and all historical usage.
SELECT pg_advisory_xact_lock(24000);
SELECT pg_advisory_xact_lock(477189);
LOCK TABLE gate_permits, gate_exits, export_licenses, export_license_actions, export_license_allocations IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE export_license_allocations ADD COLUMN gate_exit_permit_id uuid UNIQUE REFERENCES gate_exits(permit_id);
ALTER TABLE export_license_allocations ADD CHECK(gate_exit_permit_id IS NULL OR state='SETTLED');

-- Use exact loading identities and the posted physical weight. The signed permit revision is fallback evidence for old shipments.
CREATE VIEW export_license_gate_evidence AS
 SELECT a.id allocation_id,a.license_id,g.id permit_id,e.confirmed_at,
  coalesce(CASE WHEN posting.net_mt>0 THEN posting.net_mt END,
   CASE WHEN r.snapshot->>'net_kg' ~ '^[0-9]+([.][0-9]+)?$' THEN (r.snapshot->>'net_kg')::numeric/1000 END) net_mt
 FROM gate_exits e JOIN gate_permits g ON g.id=e.permit_id
 JOIN gate_permit_revisions r ON r.permit_id=e.permit_id AND r.revision=e.revision
 LEFT JOIN loading_plan_matches cu ON cu.loading_id=g.cu_loading_id
 LEFT JOIN co_loading_plans co ON co.current_load_id=g.co_order_id
 JOIN export_license_allocations a ON a.product_code=g.product_code AND a.plan_id=coalesce(cu.document_id,co.id)
 JOIN export_licenses l ON l.id=a.license_id AND l.project_id=g.project_id AND l.customer_id=g.customer_id
 LEFT JOIN export_license_postings posting ON posting.allocation_id=a.id AND posting.loading_id=coalesce(g.cu_loading_id,g.co_order_id)
 WHERE a.state='RESERVED';

CREATE FUNCTION export_license_record_gate_exit() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM l.id FROM public.export_licenses l JOIN public.export_license_gate_evidence g ON g.license_id=l.id
  WHERE g.permit_id=NEW.permit_id ORDER BY l.id FOR UPDATE OF l;
 UPDATE public.export_license_allocations a SET state='SETTLED',used_quantity=g.net_mt,
  closed_at=g.confirmed_at,gate_exit_permit_id=g.permit_id
 FROM public.export_license_gate_evidence g
 WHERE a.id=g.allocation_id AND a.state='RESERVED' AND g.permit_id=NEW.permit_id AND g.net_mt>0;
 IF EXISTS(SELECT 1 FROM public.export_license_gate_evidence g WHERE g.permit_id=NEW.permit_id)
 THEN RAISE EXCEPTION 'GATE_SOURCE_MISSING' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION export_license_record_gate_exit() FROM PUBLIC,musonoi_app;
CREATE TRIGGER export_license_record_gate_exit AFTER INSERT ON gate_exits
 FOR EACH ROW EXECUTE FUNCTION export_license_record_gate_exit();

UPDATE export_license_allocations a SET state='SETTLED',used_quantity=g.net_mt,
 closed_at=g.confirmed_at,gate_exit_permit_id=g.permit_id
FROM export_license_gate_evidence g WHERE a.id=g.allocation_id AND g.net_mt>0;

-- Reprice former metal/custom reservations from physical stock wherever its net mass is established.
UPDATE export_license_allocations a SET reserved_quantity=physical.net_mt
FROM export_licenses l, (
 SELECT x.id,coalesce(p.net_mt,
  CASE WHEN x.product_code='CO_HYDROXIDE' THEN (
   SELECT CASE WHEN count(w.actual_net_kg)=b.bag_count THEN sum(w.actual_net_kg)/1000 END
   FROM co_preparations b LEFT JOIN co_bag_work w ON w.preparation_id=b.id WHERE b.id=x.batch_id GROUP BY b.id
  ) ELSE (SELECT CASE WHEN count(r.weight)=count(*) THEN sum(r.weight) END FROM reservations r
   WHERE r.allocation_id=x.batch_id AND r.released_at IS NULL) END) net_mt
 FROM export_license_allocations x LEFT JOIN export_license_postings p ON p.allocation_id=x.id
 WHERE x.state='RESERVED'
) physical
WHERE a.id=physical.id AND l.id=a.license_id AND l.unit_basis<>'PHYSICAL_MT' AND physical.net_mt>0;

UPDATE export_licenses SET unit_basis='PHYSICAL_MT',unit='MT' WHERE (unit_basis,unit) IS DISTINCT FROM ('PHYSICAL_MT','MT');
ALTER TABLE export_licenses ADD CONSTRAINT export_license_physical_tonnes CHECK(unit_basis='PHYSICAL_MT' AND unit='MT');

UPDATE export_license_actions SET decision='REJECTED',reviewed_at=clock_timestamp(),
 review_note='流程已停用，由车辆出厂记录自动计入已使用',result=jsonb_build_object('retired_by_release',true)
WHERE action IN('SETTLE','CORRECT') AND decision='PENDING';

-- Reconcile abandoned reservations on already-cancelled plans; posted or settled facts retain their historical identity.
UPDATE export_license_allocations a SET state='RELEASED',closed_at=clock_timestamp()
WHERE a.state='RESERVED' AND NOT EXISTS(SELECT 1 FROM export_license_postings p WHERE p.allocation_id=a.id)
 AND (EXISTS(SELECT 1 FROM loading_plan_documents d JOIN loading_plan_groups g ON g.id=d.group_id
   WHERE d.id=a.cu_plan_id AND (d.cancelled_at IS NOT NULL OR g.cancelled_at IS NOT NULL))
  OR EXISTS(SELECT 1 FROM co_loading_plans p WHERE p.id=a.co_plan_id AND p.status='CANCELLED'));

DROP INDEX export_license_invoice_unique;
CREATE UNIQUE INDEX export_license_invoice_unique ON export_license_allocations(lower(invoice_no)) WHERE state IN('RESERVED','SETTLED');
