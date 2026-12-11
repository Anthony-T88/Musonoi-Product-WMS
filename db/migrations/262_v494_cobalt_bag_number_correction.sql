CREATE FUNCTION co_preparation_bag_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND current_user='musonoi_owner'
  AND (to_jsonb(NEW)-ARRAY['bag_no','expected_net_kg'])=(to_jsonb(OLD)-ARRAY['bag_no','expected_net_kg']) THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'CO_BAG_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
END $$;
DROP TRIGGER co_bags_immutable ON co_bags;
CREATE TRIGGER co_bags_immutable BEFORE UPDATE OR DELETE ON co_bags
 FOR EACH ROW EXECUTE FUNCTION co_preparation_bag_immutable();

CREATE FUNCTION correct_cobalt_preparation_bag(prep uuid, bag uuid, actor uuid, expected text, replacement text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF replacement !~ '^MUS-CO-[0-9]{6}-[0-9]{3,}$' OR length(replacement)>48
  OR NOT co_work_authorized(actor,'co:work-edit',prep) THEN
  RAISE EXCEPTION 'CO_BAG_IDENTITY_INVALID' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM co_preparations WHERE id=prep AND status='PREPARING' FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM co_work_batches WHERE preparation_id=prep AND status='PREPARING' FOR UPDATE)
  OR EXISTS(SELECT 1 FROM co_inventory WHERE preparation_id=prep) THEN
  RAISE EXCEPTION 'CO_BAG_IDENTITY_LOCKED' USING ERRCODE='23514'; END IF;
 UPDATE co_bags SET bag_no=replacement WHERE id=bag AND preparation_id=prep AND bag_no=expected;
 IF NOT FOUND THEN RAISE EXCEPTION 'CO_BAG_IDENTITY_STALE' USING ERRCODE='23514'; END IF;
END $$;
REVOKE ALL ON FUNCTION correct_cobalt_preparation_bag(uuid,uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION correct_cobalt_preparation_bag(uuid,uuid,uuid,text,text) TO musonoi_app;
