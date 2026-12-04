-- Show and enforce reopening from the same current stock and loading evidence.
CREATE FUNCTION copper_preparation_reopen_status(lot_id uuid)
 RETURNS TABLE(mode text, blocker text) LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 WITH lot AS (
  SELECT a.* FROM allocations a
  WHERE a.id=lot_id AND a.workflow_version='2.6.1' AND a.workflow_state='PREPARED'
 ), stock AS (
  SELECT b.id,b.physical_status,r.id AS reservation_id
  FROM lot a JOIN allocation_items i ON i.allocation_id=a.id JOIN bundles b ON b.id=i.bundle_id
  LEFT JOIN reservations r ON r.allocation_id=a.id AND r.bundle_id=b.id AND r.released_at IS NULL
  WHERE r.id IS NOT NULL OR NOT EXISTS(
   SELECT 1 FROM lot_bundle_releases lr WHERE lr.allocation_id=a.id AND lr.bundle_id=b.id
  )
 ), load_history AS (
  SELECT DISTINCT l.id,l.status,l.workflow_state,l.completed_at,l.actual_departed_at,l.manager_at
  FROM lot a JOIN reservations r ON r.allocation_id=a.id
  JOIN loading_items li ON li.reservation_id=r.id JOIN loading_orders l ON l.id=li.loading_id
  WHERE NOT li.plan_removed
 ), verified_returns AS (
  SELECT q.loading_id,q.kind,q.code
  FROM load_history l JOIN outbound_corrections q ON q.loading_id=l.id
  WHERE q.status='APPLIED' AND q.kind IN('CANCEL_LOAD','RETURN_OUTBOUND')
    AND (EXISTS(SELECT 1 FROM copper_outbound_return_preparations r
      WHERE r.correction_id=q.id AND lot_id=ANY(r.allocation_ids))
     OR EXISTS(SELECT 1 FROM outbound_correction_steps s
      WHERE s.correction_id=q.id AND s.action IN('return-prepared','restore-prepared')))
 ), readiness AS (
  SELECT CASE
   WHEN EXISTS(SELECT 1 FROM preparation_reversals r WHERE r.allocation_id=a.id AND r.state='PENDING')
    THEN 'PENDING_REVERSAL'
   WHEN EXISTS(SELECT 1 FROM stock b JOIN loading_items li ON li.bundle_id=b.id WHERE li.active)
    THEN 'ACTIVE_LOADING'
   WHEN EXISTS(
    SELECT 1 FROM loading_plan_lot_locks k JOIN loading_plan_documents d ON d.id=k.document_id
    JOIN loading_plan_groups g ON g.id=d.group_id
    WHERE k.allocation_id=a.id AND d.cancelled_at IS NULL AND g.cancelled_at IS NULL AND NOT (
     NOT EXISTS(SELECT 1 FROM loading_plan_matches m WHERE m.document_id=d.id)
     AND EXISTS(
      SELECT 1 FROM verified_returns r JOIN loading_plan_match_history h ON h.loading_id=r.loading_id
      WHERE r.kind='CANCEL_LOAD' AND h.document_id=d.id AND h.action='UNMATCH' AND strpos(h.note,r.code||'；')>0
     )
    )
   ) THEN 'ACTIVE_PLAN'
   WHEN a.status IS DISTINCT FROM 'LOCKED' OR NOT EXISTS(SELECT 1 FROM stock) OR EXISTS(
    SELECT 1 FROM stock b WHERE b.reservation_id IS NULL OR b.physical_status IS DISTINCT FROM 'IN_STOCK'
   ) THEN 'STOCK_UNAVAILABLE'
   WHEN EXISTS(
    SELECT 1 FROM load_history l
    WHERE (l.completed_at IS NOT NULL OR l.actual_departed_at IS NOT NULL OR l.manager_at IS NOT NULL
      OR l.status IN('LOADED','DEPARTED','REVERSED')
      OR l.workflow_state IN('READY','DEPARTED_PENDING','DEPARTED_CORRECTION','OUTBOUND','REVERSED'))
     AND NOT EXISTS(SELECT 1 FROM verified_returns r WHERE r.loading_id=l.id)
   ) THEN 'RETURN_UNVERIFIED'
  END AS blocker FROM lot a
 )
 SELECT CASE WHEN r.blocker IS NULL THEN
   CASE WHEN EXISTS(SELECT 1 FROM verified_returns) THEN 'RETURNED' ELSE 'UNLOADED' END
  END,r.blocker
 FROM readiness r;
$$;

REVOKE ALL ON FUNCTION copper_preparation_reopen_status(uuid) FROM PUBLIC,musonoi_app;
GRANT EXECUTE ON FUNCTION copper_preparation_reopen_status(uuid) TO musonoi_app;

CREATE OR REPLACE FUNCTION copper_preparation_reopen_mode(lot_id uuid) RETURNS text
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT s.mode FROM copper_preparation_reopen_status(lot_id) s;
$$;
