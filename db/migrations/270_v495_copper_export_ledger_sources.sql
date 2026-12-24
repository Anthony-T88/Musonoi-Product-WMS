ALTER TABLE copper_export_ready_dates
 ALTER COLUMN ready_on DROP NOT NULL,
 ADD COLUMN arrived_on date CHECK (arrived_on >= DATE '2000-01-01'),
 ADD COLUMN weekly_price numeric(19,8) CHECK (weekly_price > 0),
 ADD COLUMN weight_limit numeric(12,4) CHECK (weight_limit > 0 AND weight_limit <= 1000),
 ADD COLUMN agency text CHECK (length(btrim(agency)) BETWEEN 1 AND 160),
 ADD COLUMN field_evidence jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(field_evidence) = 'object'),
 ADD CONSTRAINT copper_export_ledger_has_input CHECK (
  num_nonnulls(ready_on, arrived_on, weekly_price, weight_limit, agency) > 0
 );
