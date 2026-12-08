-- A fully reversed copper lot keeps its number in history but stops reserving it.
-- Keep the older pre-approval predicate for workflows that reopen the existing plan.
CREATE FUNCTION copper_preparation_batch_reusable(workflow text, stock_state text, observation jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
 SELECT public.copper_preparation_batch_released(workflow,stock_state,observation)
  OR coalesce(workflow='CANCELLED' AND stock_state='RELEASED'
   AND observation->'physical_state_verified'='true'::jsonb
   AND observation->>'reversal_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false);
$$;
REVOKE ALL ON FUNCTION copper_preparation_batch_reusable(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION copper_preparation_batch_reusable(text,text,jsonb) TO musonoi_app;

CREATE UNIQUE INDEX allocations_active_lot_no ON allocations(lot_no)
 WHERE lot_no IS NOT NULL AND NOT copper_preparation_batch_reusable(workflow_state,status,cancellation_observation);
DROP INDEX allocations_reserved_lot_no;
ALTER INDEX allocations_active_lot_no RENAME TO allocations_reserved_lot_no;
