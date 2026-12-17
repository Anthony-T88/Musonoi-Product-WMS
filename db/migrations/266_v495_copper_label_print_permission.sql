INSERT INTO permissions(code) VALUES ('load:label-print') ON CONFLICT DO NOTHING;

INSERT INTO role_permission_caps(role_code,permission_code)
VALUES ('site_supervisor','load:label-print'),('admin','load:label-print')
ON CONFLICT DO NOTHING;

WITH added AS (
 INSERT INTO role_permissions(role_code,permission_code)
 SELECT role_code,'load:label-print' FROM role_permissions
 WHERE permission_code='load:read' AND role_code IN ('site_supervisor','admin')
 ON CONFLICT DO NOTHING RETURNING role_code,permission_code
), bumped AS (
 UPDATE roles r SET version=r.version+1 FROM added a WHERE r.code=a.role_code
 RETURNING r.code,r.version,a.permission_code
)
INSERT INTO audit_logs(action,entity_type,entity_id,before_data,after_data)
SELECT 'role_permissions_changed','roles',code,jsonb_build_object('version',version-1),
 jsonb_build_object('version',version,'added_permissions',jsonb_build_array(permission_code),
 'migration','266_v495_copper_label_print_permission')
FROM bumped;
