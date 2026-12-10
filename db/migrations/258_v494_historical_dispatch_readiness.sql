-- A current, valid historical outbound completes the corresponding dispatch.
DO $migration$
DECLARE
 definition text:=pg_get_functiondef('v468_close_readiness(text,uuid)'::regprocedure);
 cu text:='WHERE vk.sales_plan_id=plan AND v.cancelled_at IS NULL AND NOT EXISTS(';
 co text:='FROM co_dispatch_vehicles v WHERE v.sales_plan_id=plan AND v.cancelled_at IS NULL AND NOT EXISTS(';
BEGIN
 IF strpos(definition,cu)=0 OR strpos(definition,co)=0 THEN
  RAISE EXCEPTION 'Expected both dispatch queries in sales close readiness';
 END IF;
 definition:=replace(definition,cu,replace(cu,' AND NOT EXISTS(',' AND NOT EXISTS(SELECT 1 FROM historical_sales_arrivals h WHERE h.cu_dispatch_id=v.id AND h.plan_id=plan) AND NOT EXISTS('));
 definition:=replace(definition,co,replace(co,' AND NOT EXISTS(',' AND NOT EXISTS(SELECT 1 FROM historical_sales_arrivals h WHERE h.co_dispatch_id=v.id AND h.plan_id=plan) AND NOT EXISTS('));
 EXECUTE definition;
END $migration$;
