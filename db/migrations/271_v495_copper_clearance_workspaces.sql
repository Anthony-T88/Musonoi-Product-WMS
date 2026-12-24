CREATE TABLE copper_clearance_progress (
 loading_id uuid NOT NULL REFERENCES loading_orders(id),
 lot_key text NOT NULL CHECK (lot_key=upper(btrim(lot_key)) AND length(lot_key) BETWEEN 1 AND 160),
 dates jsonb NOT NULL CHECK (jsonb_typeof(dates)='object'),
 steps jsonb NOT NULL CHECK (jsonb_typeof(steps)='object'),
 version integer NOT NULL DEFAULT 1 CHECK (version>0),
 updated_by uuid NOT NULL REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (loading_id,lot_key)
);

CREATE SEQUENCE copper_release_document_numbers;
CREATE TABLE copper_release_documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 document_no text NOT NULL UNIQUE DEFAULT ('REL-'||lpad(nextval('copper_release_document_numbers')::text,6,'0')),
 project_id uuid NOT NULL REFERENCES projects(id),
 customer_id uuid NOT NULL,
 source_context jsonb NOT NULL CHECK (jsonb_typeof(source_context)='array' AND jsonb_array_length(source_context)>0),
 snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object'),
 created_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY (project_id,customer_id) REFERENCES customers(project_id,id)
);

CREATE TABLE copper_release_document_lots (
 document_id uuid NOT NULL REFERENCES copper_release_documents(id),
 loading_id uuid NOT NULL REFERENCES loading_orders(id),
 lot_key text NOT NULL CHECK (lot_key=upper(btrim(lot_key)) AND length(lot_key) BETWEEN 1 AND 160),
 PRIMARY KEY (loading_id,lot_key)
);
CREATE INDEX copper_release_lots_document ON copper_release_document_lots(document_id);
GRANT SELECT,INSERT ON copper_clearance_progress,copper_release_documents,copper_release_document_lots TO musonoi_app;
GRANT UPDATE(dates,steps,version,updated_by,updated_at) ON copper_clearance_progress TO musonoi_app;
GRANT USAGE ON SEQUENCE copper_release_document_numbers TO musonoi_app;
