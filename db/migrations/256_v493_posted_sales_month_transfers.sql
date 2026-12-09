CREATE TABLE sales_posted_batch_transfers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 product_code text NOT NULL CHECK(product_code IN ('CU_CATHODE','CO_HYDROXIDE')),
 batch_id uuid NOT NULL, batch_no text NOT NULL,
 source_plan_id uuid NOT NULL, target_plan_id uuid NOT NULL,
 source_month text NOT NULL, target_month text NOT NULL,
 loading_ids uuid[] NOT NULL CHECK(cardinality(loading_ids)>0),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 1000),
 requested_by uuid NOT NULL REFERENCES users(id), requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT 'PENDING',
 reviewed_by uuid REFERENCES users(id), reviewed_at timestamptz, review_note text,
 CHECK(source_plan_id<>target_plan_id AND source_month<>target_month),
 CHECK((state='PENDING' AND num_nonnulls(reviewed_by,reviewed_at,review_note)=0) OR
  (state IN('APPROVED','REJECTED') AND num_nonnulls(reviewed_by,reviewed_at,review_note)=3)),
 CHECK(state<>'REJECTED' OR length(trim(review_note))>0)
);
CREATE UNIQUE INDEX sales_posted_batch_transfer_pending ON sales_posted_batch_transfers(product_code,batch_id) WHERE state='PENDING';
CREATE INDEX sales_posted_batch_transfer_effective ON sales_posted_batch_transfers(product_code,batch_id,reviewed_at DESC,id DESC) WHERE state='APPROVED';
CREATE INDEX sales_posted_batch_transfer_source ON sales_posted_batch_transfers(product_code,source_plan_id,requested_at DESC);
CREATE INDEX sales_posted_batch_transfer_target ON sales_posted_batch_transfers(product_code,target_plan_id,requested_at DESC);
GRANT SELECT,INSERT ON sales_posted_batch_transfers TO musonoi_app;
GRANT UPDATE(state,reviewed_by,reviewed_at,review_note) ON sales_posted_batch_transfers TO musonoi_app;

CREATE FUNCTION sales_posted_batch_plan(product text, original_plan uuid, load_id uuid, lot_id uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce((SELECT t.target_plan_id FROM sales_posted_batch_transfers t
  WHERE t.product_code=product AND t.batch_id=lot_id AND t.state='APPROVED' AND load_id=ANY(t.loading_ids)
  ORDER BY t.reviewed_at DESC,t.id DESC LIMIT 1),original_plan)
$$;
REVOKE ALL ON FUNCTION sales_posted_batch_plan(text,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sales_posted_batch_plan(text,uuid,uuid,uuid) TO musonoi_app;

CREATE OR REPLACE VIEW sales_invoice_shipments AS
SELECT s.product_code,sales_posted_batch_plan(s.product_code,s.plan_id,s.loading_id,s.batch_id) plan_id,
 s.loading_id,s.batch_id,s.batch_no,s.loading_no,s.truck_no,s.posted_at,s.source_invoice_no,
 s.packages,s.net_mt,s.unknown_packages,s.invoice_no,s.confirmed_by,s.confirmed_at,NULL::uuid historical_source_id
FROM sales_invoice_live_shipments s
UNION ALL
SELECT m.product_code,h.plan_id,m.id,m.id,
 m.source_facts->>'batch_no',m.document_no,m.source_facts->>'truck',
 m.business_date::timestamp AT TIME ZONE 'Africa/Lubumbashi',
 nullif(coalesce(nullif(m.source_facts->>'invoice_no',''),ls.invoice_no),''),
 l.packages,l.net_mt,l.unknown_packages,ic.invoice_no,ic.confirmed_by,ic.confirmed_at,m.id
FROM historical_sales_arrivals h
JOIN historical_movement_documents m ON m.id=h.source_id
LEFT JOIN export_license_historical_sources ls ON ls.source_id=m.id
JOIN LATERAL (
 SELECT count(*)::int packages,sum(net_kg)/1000 net_mt,count(*) FILTER (WHERE net_kg IS NULL)::int unknown_packages
 FROM historical_movement_lines WHERE document_id=m.id
) l ON l.packages>0
LEFT JOIN sales_invoice_confirmations ic ON ic.product_code=m.product_code
 AND ic.plan_id=h.plan_id AND ic.loading_id=m.id AND ic.batch_id=m.id;

-- Feed the same posted sales attribution to the copper plan weight limit and fulfilment reports.
DO $$
DECLARE definition text:=pg_get_functiondef('v265_plan_progress(uuid)'::regprocedure);
 anchor text:='WHERE a.plan_id=plan AND lo.workflow_state=';
BEGIN
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Unexpected copper sales progress definition'; END IF;
 EXECUTE replace(definition,anchor,'WHERE sales_posted_batch_plan(''CU_CATHODE'',a.plan_id,lo.id,a.id)=plan AND lo.workflow_state=');
END $$;
