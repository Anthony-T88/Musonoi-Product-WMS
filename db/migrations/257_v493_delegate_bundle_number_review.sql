-- Review is delegated by permission; the existing product and stock scope checks still apply.
DO $migration$
DECLARE definition text:=pg_get_functiondef('bundle_correction_review(uuid,uuid,uuid,text,text)'::regprocedure);
 anchor text:=$sql$u.role_code IN('production_manager','admin') AND p.permission_code='inventory:correct-number-review'$sql$;
BEGIN
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Expected the bundle number approval role guard'; END IF;
 EXECUTE replace(definition,anchor,$sql$p.permission_code='inventory:correct-number-review'$sql$);
END $migration$;
