-- Approved changes supplement the original arrival, loading, and shipping snapshots.
CREATE TABLE outbound_transport_corrections (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 copper_order_id uuid REFERENCES loading_orders(id),
 cobalt_order_id uuid REFERENCES co_loading_orders(id),
 plan_id uuid,
 original_transport jsonb NOT NULL,
 corrected_transport jsonb NOT NULL,
 reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
 requested_by uuid NOT NULL REFERENCES users(id),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 logistics_by uuid REFERENCES users(id),
 logistics_at timestamptz,
 logistics_note text,
 production_by uuid REFERENCES users(id),
 production_at timestamptz,
 production_note text,
 state text NOT NULL DEFAULT 'PENDING_LOGISTICS',
 version integer NOT NULL DEFAULT 1,
 CHECK (num_nonnulls(copper_order_id,cobalt_order_id)=1),
 CHECK (jsonb_typeof(original_transport)='object' AND jsonb_typeof(corrected_transport)='object' AND original_transport<>corrected_transport),
 CHECK (num_nonnulls(logistics_by,logistics_at,logistics_note) IN (0,3)),
 CHECK (num_nonnulls(production_by,production_at,production_note) IN (0,3)),
 CHECK (
  (state='PENDING_LOGISTICS' AND version=1 AND logistics_by IS NULL AND production_by IS NULL) OR
  (state='PENDING_PRODUCTION' AND version=2 AND logistics_by IS NOT NULL AND production_by IS NULL) OR
  (state='APPROVED' AND version=3 AND logistics_by IS NOT NULL AND production_by IS NOT NULL) OR
  (state='REJECTED' AND logistics_by IS NOT NULL AND
   ((version=2 AND production_by IS NULL AND length(trim(logistics_note))>0) OR
    (version=3 AND production_by IS NOT NULL AND length(trim(production_note))>0)))
 )
);
CREATE INDEX outbound_transport_copper ON outbound_transport_corrections(copper_order_id,production_at DESC,id DESC);
CREATE INDEX outbound_transport_cobalt ON outbound_transport_corrections(cobalt_order_id,production_at DESC,id DESC);
CREATE UNIQUE INDEX outbound_transport_pending_copper ON outbound_transport_corrections(copper_order_id)
 WHERE copper_order_id IS NOT NULL AND state IN ('PENDING_LOGISTICS','PENDING_PRODUCTION');
CREATE UNIQUE INDEX outbound_transport_pending_cobalt ON outbound_transport_corrections(cobalt_order_id)
 WHERE cobalt_order_id IS NOT NULL AND state IN ('PENDING_LOGISTICS','PENDING_PRODUCTION');
GRANT SELECT,INSERT ON outbound_transport_corrections TO musonoi_app;
GRANT UPDATE(state,version,logistics_by,logistics_at,logistics_note,production_by,production_at,production_note)
 ON outbound_transport_corrections TO musonoi_app;

CREATE FUNCTION wms_outbound_transport(order_id uuid, cobalt boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce((SELECT corrected_transport FROM outbound_transport_corrections
  WHERE (NOT cobalt AND copper_order_id=order_id OR cobalt AND cobalt_order_id=order_id)
   AND state='APPROVED' ORDER BY production_at DESC,id DESC LIMIT 1),'{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION wms_outbound_transport(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wms_outbound_transport(uuid,boolean) TO musonoi_app;

CREATE OR REPLACE VIEW copper_loading_vehicle AS
 SELECT l.id loading_id,
  coalesce(wms_outbound_transport(l.id,false)->>'vehicle_no',nullif(btrim(q.vehicle_no),''),nullif(btrim(p.vehicle_no),''),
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

-- New cobalt packing revisions use the effective transport. Earlier revisions
-- remain immutable, including their dates and archived transport snapshots.
DO $migration$
DECLARE
 definition text:=pg_get_functiondef('co_packing_source(uuid)'::regprocedure);
 original text:=$original$o.snapshot->'order'->'transport_snapshot'$original$;
 replacement text:=$replacement$(o.snapshot->'order'->'transport_snapshot')||
  coalesce(nullif(wms_outbound_transport(o.order_id,true),'{}'::jsonb)-'vehicle_no'||
   jsonb_build_object('truck_no',wms_outbound_transport(o.order_id,true)->>'vehicle_no'),'{}'::jsonb)$replacement$;
BEGIN
 IF strpos(definition,original)=0 THEN RAISE EXCEPTION '254: unexpected cobalt packing source'; END IF;
 EXECUTE replace(definition,original,replacement);
END
$migration$;
