ALTER TABLE report_mail_transport
 ADD COLUMN mode text NOT NULL DEFAULT 'auth' CHECK (mode IN ('auth','ip_relay')),
 DROP CONSTRAINT report_mail_transport_check,
 ADD CONSTRAINT report_mail_transport_mode_credentials CHECK (
  (version = 0 AND mode = 'auth' AND smtp_url IS NULL AND sender IS NULL
   AND login_name IS NULL AND sealed_password IS NULL AND updated_by IS NULL AND updated_at IS NULL)
  OR
  (version > 0 AND smtp_url IS NOT NULL AND sender IS NOT NULL
   AND updated_by IS NOT NULL AND updated_at IS NOT NULL AND
   ((mode = 'auth' AND login_name IS NOT NULL AND sealed_password IS NOT NULL)
    OR (mode = 'ip_relay' AND login_name IS NULL AND sealed_password IS NULL)))
 );

GRANT UPDATE(mode) ON report_mail_transport TO musonoi_app;
