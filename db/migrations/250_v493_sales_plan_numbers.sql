-- Plan UUIDs identify individual records. A customer can have several plans in the same month.
LOCK TABLE sales_plans, co_sales_plans IN ACCESS EXCLUSIVE MODE;

CREATE FUNCTION sales_plan_monthly_number(customer_code text, product text, month text) RETURNS text
 LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT CASE WHEN month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND btrim(customer_code)<>''
  THEN upper(btrim(customer_code))||'-'||product||'-'||substr(month,3,2)||right(month,2) END;
$$;

CREATE TABLE sales_plan_legacy_numbers (
 product_code text NOT NULL CHECK(product_code IN('CU_CATHODE','CO_HYDROXIDE')),
 plan_id uuid NOT NULL, original_number text NOT NULL,
 PRIMARY KEY(product_code,plan_id)
);
REVOKE ALL ON sales_plan_legacy_numbers FROM PUBLIC,musonoi_app;

-- An older inventory projection joined plans by their previously unique display number.
DO $migration$
DECLARE definition text:=pg_get_viewdef('inventory_v26_compat'::regclass);
 anchor text:='sp.code = prior_1_1.sales_plan_code';
BEGIN
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Expected original inventory sales plan join'; END IF;
 EXECUTE 'CREATE OR REPLACE VIEW inventory_v26_compat AS '||replace(definition,anchor,
  'sp.id = (SELECT linked.plan_id FROM public.allocations linked WHERE linked.code=prior_1_1.allocation_code)');
END $migration$;

ALTER TABLE sales_plans DROP CONSTRAINT sales_plans_code_key;
ALTER TABLE co_sales_plans DROP CONSTRAINT co_sales_plans_code_key;
CREATE INDEX sales_plans_code_lookup ON sales_plans(code);
CREATE INDEX co_sales_plans_code_lookup ON co_sales_plans(code);

-- The migration updates only the displayed number. Existing approvals and snapshots stay attached to their UUIDs.
ALTER TABLE sales_plans DISABLE TRIGGER USER;
ALTER TABLE co_sales_plans DISABLE TRIGGER USER;

WITH numbers AS (
 SELECT p.id,p.code,sales_plan_monthly_number(c.code,'CU',p.preparation_month) AS new_code
 FROM sales_plans p JOIN copper_customers c ON c.id=p.customer_id AND c.project_id=p.project_id
), archived AS (
 INSERT INTO sales_plan_legacy_numbers SELECT 'CU_CATHODE',id,code FROM numbers
 WHERE new_code IS NOT NULL AND code<>new_code RETURNING plan_id
)
UPDATE sales_plans p SET code=n.new_code FROM numbers n JOIN archived a ON a.plan_id=n.id WHERE p.id=n.id;

WITH numbers AS (
 SELECT p.id,p.code,sales_plan_monthly_number(c.code,'CO',p.shipment_month) AS new_code
 FROM co_sales_plans p JOIN co_customer_profiles c ON c.id=p.customer_id AND c.project_id=p.project_id
), archived AS (
 INSERT INTO sales_plan_legacy_numbers SELECT 'CO_HYDROXIDE',id,code FROM numbers
 WHERE new_code IS NOT NULL AND code<>new_code RETURNING plan_id
)
UPDATE co_sales_plans p SET code=n.new_code FROM numbers n JOIN archived a ON a.plan_id=n.id WHERE p.id=n.id;

ALTER TABLE sales_plans ENABLE TRIGGER USER;
ALTER TABLE co_sales_plans ENABLE TRIGGER USER;

CREATE FUNCTION set_sales_plan_monthly_number() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE number text;
BEGIN
 IF TG_TABLE_NAME='sales_plans' THEN
  IF TG_OP='UPDATE' AND NEW.preparation_month IS NOT DISTINCT FROM OLD.preparation_month THEN RETURN NEW; END IF;
  SELECT public.sales_plan_monthly_number(c.code,'CU',NEW.preparation_month) INTO number
   FROM public.copper_customers c WHERE c.id=NEW.customer_id AND c.project_id=NEW.project_id;
 ELSE
  IF TG_OP='UPDATE' AND NEW.shipment_month IS NOT DISTINCT FROM OLD.shipment_month THEN RETURN NEW; END IF;
  SELECT public.sales_plan_monthly_number(c.code,'CO',NEW.shipment_month) INTO number
   FROM public.co_customer_profiles c WHERE c.id=NEW.customer_id AND c.project_id=NEW.project_id;
 END IF;
 IF number IS NOT NULL THEN NEW.code:=number; END IF;
 RETURN NEW;
END $$;

-- Run after the existing BEFORE guards, which still reject manual identity edits.
CREATE TRIGGER zz_sales_plan_monthly_number BEFORE INSERT OR UPDATE OF preparation_month ON sales_plans
 FOR EACH ROW EXECUTE FUNCTION set_sales_plan_monthly_number();
CREATE TRIGGER zz_co_sales_plan_monthly_number BEFORE INSERT OR UPDATE OF shipment_month ON co_sales_plans
 FOR EACH ROW EXECUTE FUNCTION set_sales_plan_monthly_number();
