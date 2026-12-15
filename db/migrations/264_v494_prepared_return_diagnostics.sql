-- Report the specific prepared-return guard that blocked the correction.
DO $migration$
DECLARE definition text; anchor text; replacement text;
BEGIN
 definition:=pg_get_functiondef('copper_prepared_return_check(uuid,uuid,text)'::regprocedure);
 FOR anchor,replacement IN VALUES
  ($old$SELECT i.bundle_id,loc.warehouse_id,$old$,$new$SELECT b.bundle_no,loc.warehouse_id,$new$),
  ($old$   a.workflow_version=$old$,$new$   (a.workflow_version=$new$),
  ($old$    AND loc.id=a.planned_location_id$old$,$new$    ) AS preparation_ok,
    (loc.id=a.planned_location_id$new$),
  ($old$    AND r.bundle_id=b.id AND b.net_weight=i.original_weight AND r.weight=i.original_weight
    AND i.seal_no_snapshot=b.seal_no AND w.final_weighed AND w.seal_valid$old$,
   $new$    ) AS location_ok,
    (r.bundle_id=b.id AND b.net_weight=i.original_weight AND r.weight=i.original_weight) AS weight_ok,
    (i.seal_no_snapshot=b.seal_no AND w.final_weighed AND w.seal_valid) AS seal_ok,$new$),
  ($old$    AND (l.workflow_state=$old$,$new$    ((l.workflow_state=$new$),
  ($old$AS eligible$old$,$new$) AS occupancy_ok$new$),
  ($old$  IF item.eligible IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'V27_RETURN_PREPARED_BLOCKED' USING ERRCODE='23514';
  END IF;
  PERFORM v23_require(p_actor,p_permission,l.project_id,l.customer_id,item.warehouse_id);$old$,
   $new$  PERFORM v23_require(p_actor,p_permission,l.project_id,l.customer_id,item.warehouse_id);
  IF (item.preparation_ok AND item.location_ok AND item.weight_ok AND item.seal_ok AND item.occupancy_ok) IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'V27_RETURN_PREPARED_BLOCKED' USING ERRCODE='23514',
    DETAIL=jsonb_build_object('bundle_no',item.bundle_no,'check',CASE
     WHEN item.weight_ok IS DISTINCT FROM true THEN 'WEIGHT'
     WHEN item.seal_ok IS DISTINCT FROM true THEN 'SEAL'
     WHEN item.location_ok IS DISTINCT FROM true THEN 'LOCATION'
     WHEN item.preparation_ok IS DISTINCT FROM true THEN 'PREPARATION'
     ELSE 'OCCUPANCY' END)::text;
  END IF;$new$)
 LOOP
  IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION '264: unexpected prepared return guard'; END IF;
  definition:=replace(definition,anchor,replacement);
 END LOOP;
 EXECUTE definition;
END
$migration$;
