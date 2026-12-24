CREATE TABLE copper_export_ready_dates (
 project_id uuid NOT NULL REFERENCES projects(id),
 lot_no text NOT NULL CHECK (lot_no = upper(btrim(lot_no)) AND length(lot_no) BETWEEN 1 AND 160),
 invoice_no text NOT NULL CHECK (invoice_no = upper(btrim(invoice_no)) AND length(invoice_no) BETWEEN 1 AND 160),
 ready_on date NOT NULL CHECK (ready_on >= DATE '2000-01-01'),
 source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
 source_row integer NOT NULL CHECK (source_row >= 3),
 imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (project_id, lot_no, invoice_no)
);

GRANT SELECT ON copper_export_ready_dates TO musonoi_app;
