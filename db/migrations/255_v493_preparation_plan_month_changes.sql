CREATE TABLE preparation_plan_month_changes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 plan_id uuid NOT NULL REFERENCES preparation_plans(id),
 old_month text NOT NULL CHECK(old_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
 new_month text NOT NULL CHECK(new_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 1000),
 requested_by uuid NOT NULL REFERENCES users(id),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT 'PENDING',
 reviewed_by uuid REFERENCES users(id),
 reviewed_at timestamptz,
 review_note text CHECK(length(review_note)<=1000),
 CHECK(old_month<>new_month),
 CHECK((state='PENDING' AND num_nonnulls(reviewed_by,reviewed_at,review_note)=0) OR
   (state IN('APPROVED','REJECTED') AND num_nonnulls(reviewed_by,reviewed_at,review_note)=3)),
 CHECK(state<>'REJECTED' OR length(trim(review_note))>0)
);
CREATE INDEX preparation_plan_month_changes_history ON preparation_plan_month_changes(plan_id,requested_at DESC,id);
CREATE UNIQUE INDEX preparation_plan_month_changes_pending ON preparation_plan_month_changes(plan_id) WHERE state='PENDING';
GRANT SELECT,INSERT ON preparation_plan_month_changes TO musonoi_app;
GRANT UPDATE(state,reviewed_by,reviewed_at,review_note) ON preparation_plan_month_changes TO musonoi_app;
