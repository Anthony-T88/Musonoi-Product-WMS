-- Keep original BP membership immutable and track current assignments separately.
ALTER TABLE customs_bp_documents ADD COLUMN current_source_ids uuid[]
 CHECK (cardinality(current_source_ids) BETWEEN 1 AND 200);
CREATE INDEX customs_bp_current_document_sources ON customs_bp_documents USING gin ((coalesce(current_source_ids,source_ids)));
CREATE INDEX customs_bp_claims_document ON customs_bp_batch_claims (document_id);

ALTER TABLE customs_bp_revisions ADD COLUMN batch_change_reason text
 CHECK (length(btrim(batch_change_reason)) BETWEEN 5 AND 1000);

GRANT UPDATE (current_source_ids) ON customs_bp_documents TO musonoi_app;
GRANT DELETE ON customs_bp_batch_claims TO musonoi_app;
