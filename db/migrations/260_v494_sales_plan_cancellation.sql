ALTER TABLE sales_plan_approvals
 ADD COLUMN cancelled_by uuid REFERENCES users(id),
 ADD COLUMN cancelled_at timestamptz,
 ADD COLUMN cancel_reason text,
 ADD CONSTRAINT sales_plan_cancel_details CHECK(
  (state='CANCELLED')=(cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL
   AND nullif(btrim(cancel_reason),'') IS NOT NULL)
 );

DO $migration$
DECLARE r record; checks_changed integer:=0;
BEGIN
 FOR r IN SELECT conname,pg_get_constraintdef(oid) definition FROM pg_constraint
  WHERE conrelid='sales_plan_approvals'::regclass AND contype='c'
 LOOP
  IF r.definition LIKE '%ARRAY[%PENDING%COMMERCE_PENDING%APPROVED%REJECTED%'
   AND r.definition NOT LIKE '%reviewed_by%' THEN
   EXECUTE format('ALTER TABLE sales_plan_approvals DROP CONSTRAINT %I',r.conname);
   EXECUTE format('ALTER TABLE sales_plan_approvals ADD CONSTRAINT %I CHECK(state IN(''PENDING'',''COMMERCE_PENDING'',''APPROVED'',''REJECTED'',''CANCELLED''))',r.conname);
   checks_changed:=checks_changed+1;
  ELSIF r.conname='sales_plan_approvals_review_stamps' THEN
   EXECUTE format('ALTER TABLE sales_plan_approvals DROP CONSTRAINT %I',r.conname);
   EXECUTE format('ALTER TABLE sales_plan_approvals ADD CONSTRAINT %I CHECK(state=''CANCELLED'' OR (%s))',
    r.conname,substring(r.definition FROM 7));
   checks_changed:=checks_changed+1;
  END IF;
 END LOOP;
 IF checks_changed<>2 THEN RAISE EXCEPTION 'Expected two sales approval checks'; END IF;
END $migration$;

CREATE FUNCTION prevent_cancelled_sales_plan_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM sales_plan_approvals WHERE plan_id=OLD.id AND state='CANCELLED') THEN
  RAISE EXCEPTION 'SALES_PLAN_CANCELLED' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cancelled_sales_plan_read_only BEFORE UPDATE ON sales_plans
 FOR EACH ROW EXECUTE FUNCTION prevent_cancelled_sales_plan_edit();
CREATE TRIGGER cancelled_sales_plan_read_only BEFORE UPDATE ON co_sales_plans
 FOR EACH ROW EXECUTE FUNCTION prevent_cancelled_sales_plan_edit();

CREATE FUNCTION cancel_unapproved_sales_plan(product text, plan uuid, actor uuid, expected integer, note text)
RETURNS sales_plan_approvals LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p record; a sales_plan_approvals;
BEGIN
 IF product='CU_CATHODE' THEN
  SELECT project_id,customer_id,NULL::uuid warehouse_id,status INTO p FROM sales_plans WHERE id=plan FOR UPDATE;
 ELSIF product='CO_HYDROXIDE' THEN
  SELECT project_id,customer_id,warehouse_id,status INTO p FROM co_sales_plans WHERE id=plan FOR UPDATE;
 ELSE RAISE EXCEPTION 'SALES_REVIEW_INPUT' USING ERRCODE='23514'; END IF;
 IF p.project_id IS NULL OR p.status<>'OPEN' OR NOT EXISTS(
  SELECT 1 FROM users u JOIN role_permissions rp ON rp.role_code=u.role_code AND rp.permission_code='plan:write'
  JOIN user_scopes s ON s.user_id=u.id WHERE u.id=actor AND u.active AND u.deleted_at IS NULL
  AND s.project_id=p.project_id AND (s.customer_id IS NULL OR s.customer_id=p.customer_id)
  AND (product='CU_CATHODE' OR s.warehouse_id IS NULL OR s.warehouse_id=p.warehouse_id)
 ) THEN RAISE EXCEPTION 'SALES_REVIEW_SCOPE' USING ERRCODE='23514'; END IF;
 SELECT * INTO a FROM sales_plan_approvals WHERE plan_id=plan AND product_code=product FOR UPDATE;
 IF NOT FOUND OR a.state NOT IN('PENDING','COMMERCE_PENDING','REJECTED') OR a.version<>expected
  OR a.submitted_by<>actor THEN RAISE EXCEPTION 'SALES_REVIEW_STALE' USING ERRCODE='23514'; END IF;
 IF nullif(btrim(note),'') IS NULL OR length(note)>1000 THEN
  RAISE EXCEPTION 'SALES_REVIEW_INPUT' USING ERRCODE='23514';
 END IF;
 UPDATE sales_plan_approvals SET state='CANCELLED',cancelled_by=actor,cancelled_at=clock_timestamp(),cancel_reason=note,version=version+1
  WHERE plan_id=plan RETURNING * INTO a;
 RETURN a;
END $$;
REVOKE ALL ON FUNCTION cancel_unapproved_sales_plan(text,uuid,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cancel_unapproved_sales_plan(text,uuid,uuid,integer,text) TO musonoi_app;
