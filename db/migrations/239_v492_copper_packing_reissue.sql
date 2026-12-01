-- Keep cancelled files under their old loading order. Only the original
-- loading plan can reuse a number after a verified cancellation before posting.
ALTER TABLE packing_list_documents
 ADD COLUMN released_for_plan_id uuid REFERENCES loading_plan_documents(id),
 DROP CONSTRAINT packing_list_documents_document_no_key;
CREATE UNIQUE INDEX packing_list_active_number ON packing_list_documents(document_no)
 WHERE released_for_plan_id IS NULL;
CREATE INDEX packing_list_number_lookup ON packing_list_documents(upper(btrim(document_no)));

REVOKE INSERT,UPDATE ON packing_list_documents FROM musonoi_app;
GRANT INSERT(loading_id,document_no,revision,transport_version,generated_by,generated_at),
 UPDATE(loading_id,document_no,revision,transport_version,generated_by,generated_at)
 ON packing_list_documents TO musonoi_app;

CREATE OR REPLACE FUNCTION v32_assert_packing_number(number text,document uuid,loadid uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE number_key text:=upper(btrim(number));
BEGIN
 PERFORM pg_advisory_xact_lock(21004);
 IF number_key IS NULL OR number_key='' THEN RETURN; END IF;
 IF EXISTS(
  SELECT 1 FROM loading_plan_documents d JOIN loading_plan_groups g ON g.id=d.group_id
  WHERE upper(btrim(d.packing_list_no))=number_key AND d.id IS DISTINCT FROM document
   AND d.cancelled_at IS NULL AND g.cancelled_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM loading_plan_matches m WHERE m.document_id=d.id AND m.loading_id=loadid)
 ) OR EXISTS(
  SELECT 1 FROM packing_list_documents p
  WHERE upper(btrim(p.document_no))=number_key AND p.loading_id IS DISTINCT FROM loadid
   AND (p.released_for_plan_id IS NULL OR p.released_for_plan_id IS DISTINCT FROM document)
 ) THEN
  RAISE EXCEPTION '装箱单号已被其他车辆或有效计划单使用：%',number USING ERRCODE='23514';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION v32_packing_number_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE related_id uuid;
BEGIN
 IF TG_TABLE_NAME='loading_plan_documents' THEN
  IF NEW.cancelled_at IS NOT NULL OR EXISTS(
   SELECT 1 FROM loading_plan_groups WHERE id=NEW.group_id AND cancelled_at IS NOT NULL
  ) THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND upper(btrim(NEW.packing_list_no))=upper(btrim(OLD.packing_list_no))
   THEN RETURN NEW;
  END IF;
  SELECT loading_id INTO related_id FROM loading_plan_matches WHERE document_id=NEW.id;
  PERFORM v32_assert_packing_number(NEW.packing_list_no,NEW.id,related_id);
 ELSE
  IF TG_OP='UPDATE' AND OLD.released_for_plan_id IS NOT NULL THEN
   RAISE EXCEPTION '已撤销装车单的清关单据只可归档' USING ERRCODE='23514';
  END IF;
  IF NEW.released_for_plan_id IS NOT NULL THEN
   IF TG_OP='UPDATE' AND to_jsonb(NEW)-'released_for_plan_id'=to_jsonb(OLD)-'released_for_plan_id'
    THEN RETURN NEW;
   END IF;
   RAISE EXCEPTION '清关单据归档状态无效' USING ERRCODE='23514';
  END IF;
  SELECT document_id INTO related_id FROM loading_plan_matches WHERE loading_id=NEW.loading_id;
  PERFORM v32_assert_packing_number(NEW.document_no,related_id,NEW.loading_id);
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION copper_release_cancelled_packing(p_correction uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(21004);
 WITH released AS (
  UPDATE packing_list_documents p SET released_for_plan_id=h.document_id
  FROM outbound_corrections q JOIN loading_orders l ON l.id=q.loading_id
  JOIN loading_plan_match_history h ON h.loading_id=l.id AND h.action='UNMATCH'
   AND h.actor_id=q.applied_by AND starts_with(h.note,'受控取消已核实卸车：'||q.code||'；')
  WHERE (p_correction IS NULL OR q.id=p_correction)
   AND p.loading_id=l.id AND p.released_for_plan_id IS NULL
   AND q.kind='CANCEL_LOAD' AND q.status='APPLIED' AND q.verified_by IS NOT NULL
   AND q.verified_at IS NOT NULL AND q.applied_at IS NOT NULL
   AND l.status='CANCELLED' AND l.workflow_state='REJECTED' AND NOT v31_load_posted(l.id)
   AND NOT EXISTS(SELECT 1 FROM outbound_orders o WHERE o.loading_id=l.id AND o.status IN('DEPARTED','REVERSED'))
   AND EXISTS(SELECT 1 FROM packing_list_revisions r
    WHERE r.loading_id=p.loading_id AND r.revision=p.revision
     AND r.snapshot#>>'{loading_plan,id}'=h.document_id::text AND r.snapshot->>'document_no'=p.document_no)
  RETURNING p.loading_id,p.document_no,p.released_for_plan_id,q.id correction_id,q.applied_by
 )
 INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data)
 SELECT applied_by,'copper_packing_number_released','loading_orders',loading_id::text,
  jsonb_build_object('packing_list_no',document_no,'plan_id',released_for_plan_id,'correction_id',correction_id)
 FROM released;
END $$;
REVOKE ALL ON FUNCTION copper_release_cancelled_packing(uuid) FROM PUBLIC,musonoi_app;

CREATE OR REPLACE FUNCTION v27_correction_action(actor uuid,doc uuid,expected int,action text,reason text)
RETURNS outbound_corrections LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q outbound_corrections;
BEGIN
 q:=v490_return_correction_action(actor,doc,expected,action,reason);
 IF action='apply' AND q.status='APPLIED' THEN
  IF q.kind='RETURN_OUTBOUND' THEN
   PERFORM copper_close_returned_loading_plan(actor,q.id);
  ELSIF q.kind='CANCEL_LOAD' THEN
   PERFORM copper_release_cancelled_packing(q.id);
  END IF;
 END IF;
 RETURN q;
END $$;

-- Existing replacements can generate after upgrade using the same evidence.
SELECT copper_release_cancelled_packing(NULL);
