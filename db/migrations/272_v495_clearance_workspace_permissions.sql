INSERT INTO permissions(code)
VALUES ('customs:clearance-files'), ('customs:release-files')
ON CONFLICT DO NOTHING;

INSERT INTO role_permission_caps(role_code,permission_code)
SELECT roles.code, permissions.code
FROM roles CROSS JOIN (VALUES ('customs:clearance-files'), ('customs:release-files')) AS permissions(code)
WHERE roles.code IN ('admin','logistics_office_operator')
ON CONFLICT DO NOTHING;

WITH added AS (
 INSERT INTO role_permissions(role_code,permission_code)
 SELECT r.role_code, p.code
 FROM role_permissions r
 CROSS JOIN (VALUES ('customs:clearance-files'), ('customs:release-files')) AS p(code)
 WHERE r.permission_code='customs:bp'
 ON CONFLICT DO NOTHING
 RETURNING role_code,permission_code
), changed AS (
 SELECT role_code,jsonb_agg(permission_code ORDER BY permission_code) AS added_permissions
 FROM added GROUP BY role_code
), bumped AS (
 UPDATE roles r SET version=r.version+1 FROM changed c WHERE r.code=c.role_code
 RETURNING r.code,r.version,c.added_permissions
)
INSERT INTO audit_logs(action,entity_type,entity_id,before_data,after_data)
SELECT 'role_permissions_changed','roles',code,jsonb_build_object('version',version-1),
 jsonb_build_object('version',version,'added_permissions',added_permissions,'migration','272_v495_clearance_workspace_permissions')
FROM bumped;
