ALTER TABLE authorization_roles
    ADD COLUMN class_staff_kind text UNIQUE
        CHECK (class_staff_kind IN ('assistant','representative'));

UPDATE authorization_roles SET class_staff_kind='assistant' WHERE name='助教';

WITH new_role AS (
    INSERT INTO authorization_roles(name,description,class_staff_kind)
    SELECT '助教','协助教师开展教学、评分及讨论管理','assistant'
    WHERE NOT EXISTS (SELECT 1 FROM authorization_roles WHERE class_staff_kind='assistant')
    RETURNING id
)
INSERT INTO authorization_role_permissions(role_id,permission_code)
SELECT id,permission FROM new_role
CROSS JOIN unnest(ARRAY[
    'class.content.read','class.members.read','class.assessment.read',
    'class.attempt.read','class.grade.write','class.gradebook.read',
    'class.discussion.read','class.discussion.moderate','class.statistics.read'
]) AS permission;

WITH new_role AS (
    INSERT INTO authorization_roles(name,description,class_staff_kind)
    VALUES (
        CASE WHEN EXISTS (SELECT 1 FROM authorization_roles WHERE name='课代表')
             THEN '课代表（教学班）-' || gen_random_uuid()::text ELSE '课代表' END,
        '协助教师开展教学班事务及讨论管理','representative'
    )
    RETURNING id
)
INSERT INTO authorization_role_permissions(role_id,permission_code)
SELECT id,permission FROM new_role
CROSS JOIN unnest(ARRAY[
    'class.content.read','class.members.read','class.discussion.read','class.discussion.moderate'
]) AS permission;

CREATE INDEX authorization_assignments_class_staff
    ON authorization_assignments(class_id,role_id) WHERE scope_kind='class';

CREATE FUNCTION revoke_departing_class_representative() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.role='student' AND OLD.status='active'
       AND EXISTS (SELECT 1 FROM classes WHERE id=OLD.class_id AND deleted_at IS NULL) THEN
        IF TG_OP='UPDATE' THEN
            IF NEW.role='student' AND NEW.status='active' THEN
                RETURN NEW;
            END IF;
        END IF;
        DELETE FROM authorization_assignments a USING authorization_roles r
        WHERE a.role_id=r.id AND r.class_staff_kind='representative'
            AND a.scope_kind='class' AND a.class_id=OLD.class_id AND a.user_id=OLD.user_id;
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER revoke_departing_class_representative
AFTER UPDATE OF role,status OR DELETE ON members
FOR EACH ROW EXECUTE FUNCTION revoke_departing_class_representative();
