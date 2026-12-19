-- Match only the approved plan and loading UUIDs, using fingerprints so business identifiers
-- are not published. The evidence fingerprint also binds the license, invoice and posted net.
CREATE TEMP TABLE copper_license_repair_267 (
 target_no integer PRIMARY KEY,
 plan_key text NOT NULL UNIQUE,
 load_key text NOT NULL UNIQUE,
 evidence_key text NOT NULL
) ON COMMIT DROP;

INSERT INTO copper_license_repair_267 VALUES
 (1,'33d726be40396109e1e247f9dc588d89b9370287ac34fd7afd0b73bff2ac3eed',
    '9908bf12c67c64f9dc759b5071a1d40876962e18580336057c475546f7f52d02',
    'ad6f810487c1265f21045e656c530bc11f1becdef8f51c3feae4db41c83459dd'),
 (2,'1943a5f760d91f0f0172b5cd042fe98edb6aef39f723fa8de310cf6ee71836c1',
    '98e0983392c825d02c004a6fa21d0f870efa658d43e667b87f7c47b4af7416b0',
    'bc397239b06b16131a7b72cac0bf499059e06009c32de91876e0507c419ef229');
