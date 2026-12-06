CREATE TABLE organization_units (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK(kind IN ('college','department','major','grade','administrative_class')),
    name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 200),
    parent_id uuid REFERENCES organization_units(id),
    UNIQUE NULLS NOT DISTINCT (parent_id,kind,name)
);
CREATE TABLE academic_periods (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK(kind IN ('year','term')),
    name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 200),
    parent_id uuid REFERENCES academic_periods(id),
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    CHECK(starts_on <= ends_on),
    UNIQUE NULLS NOT DISTINCT (parent_id,name)
);
ALTER TABLE users ADD COLUMN organization_id uuid REFERENCES organization_units(id);
ALTER TABLE classes ADD COLUMN organization_id uuid REFERENCES organization_units(id);
ALTER TABLE classes ADD COLUMN period_id uuid REFERENCES academic_periods(id);
ALTER TABLE classes ADD COLUMN deleted_at timestamptz, ADD COLUMN purged_at timestamptz,
    ADD COLUMN archived_before_delete boolean,
    ADD CONSTRAINT class_recycle_state CHECK (deleted_at IS NULL OR archived);
ALTER TABLE members ADD COLUMN recycle_status text;
CREATE INDEX class_recycle_due ON classes(deleted_at) WHERE deleted_at IS NOT NULL AND purged_at IS NULL;

CREATE OR REPLACE FUNCTION reset_member_joined_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status='active' AND NEW.role='student' AND (OLD.status <> 'active' OR OLD.role <> 'student')
       AND OLD.recycle_status IS NULL THEN
        NEW.joined_at := now();
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION guard_recycled_class_member() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    removed_at timestamptz;
BEGIN
    SELECT deleted_at INTO removed_at FROM classes WHERE id=NEW.class_id FOR SHARE;
    IF removed_at IS NOT NULL AND (TG_OP='INSERT' OR NEW.status<>'removed' OR NEW.recycle_status IS NULL) THEN
        RAISE EXCEPTION USING ERRCODE='MO001', MESSAGE='Teaching class is in the recycle bin';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER member_class_recycle_guard BEFORE INSERT OR UPDATE ON members
    FOR EACH ROW EXECUTE FUNCTION guard_recycled_class_member();

CREATE FUNCTION guard_recycled_class_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    removed_at timestamptz;
BEGIN
    SELECT c.deleted_at INTO removed_at FROM classes c JOIN assessments a ON a.class_id=c.id
        WHERE a.id=NEW.assessment_id FOR SHARE OF c;
    IF removed_at IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='MO001', MESSAGE='Teaching class is in the recycle bin';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER attempt_class_recycle_guard BEFORE INSERT ON attempts
    FOR EACH ROW EXECUTE FUNCTION guard_recycled_class_attempt();
CREATE INDEX users_organization ON users(organization_id);
CREATE INDEX classes_period ON classes(period_id);
CREATE INDEX classes_organization ON classes(organization_id);

CREATE FUNCTION management_error(message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='MO003', MESSAGE=message;
END;
$$;

CREATE FUNCTION management_catalog() RETURNS jsonb LANGUAGE sql STABLE AS $$
SELECT jsonb_build_object(
    'organizations', COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.kind,o.name,o.id) FROM organization_units o),'[]'),
    'periods', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.starts_on DESC,p.name,p.id) FROM academic_periods p),'[]')
)
$$;

CREATE FUNCTION management_command(actor uuid, command text, scope uuid, body jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    actor_role text;
    owner uuid;
    target uuid;
    target_role text;
    target_enabled boolean;
    confirmed jsonb;
    account_changes jsonb := '[]';
    row_data jsonb;
    rows_data jsonb;
    result_ids jsonb := '[]';
    ids uuid[];
    source text;
    account text;
    role_name text;
    org uuid;
    period uuid;
    parent uuid;
    entity uuid;
    entity_kind text;
    parent_kind text;
    name_value text;
    start_date date;
    end_date date;
    parent_start date;
    parent_end date;
    affected integer := 0;
    new_class uuid;
BEGIN
    SELECT platform_role INTO actor_role FROM users WHERE id=actor AND enabled FOR SHARE;
    IF actor_role IS NULL OR actor_role NOT IN ('admin','teacher') THEN
        RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
    END IF;
    IF command IN ('user_import','user_bulk','catalog') AND actor_role<>'admin' THEN
        RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
    END IF;

    IF command='user_import' THEN
        PERFORM pg_advisory_xact_lock(1935897187, 32);
        rows_data := body->'rows';
        IF (CASE WHEN jsonb_typeof(rows_data)='array' THEN jsonb_array_length(rows_data) NOT BETWEEN 1 AND 1000 ELSE true END) THEN
            PERFORM management_error('每次导入 1 至 1000 个账号');
        END IF;
        FOR row_data IN SELECT value FROM jsonb_array_elements(rows_data) LOOP
            account := trim(COALESCE(row_data->>'username',''));
            source := COALESCE(NULLIF(trim(row_data->>'identity_source'),''),'legacy');
            role_name := COALESCE(NULLIF(row_data->>'role',''),'student');
            name_value := trim(COALESCE(row_data->>'display_name',''));
            IF account='' OR length(account)>200 OR account ~ '[[:cntrl:]]' OR lower(account)='admin'
                OR lower(account) ~ '^(cas|local|ldap|oidc):' OR role_name NOT IN ('teacher','student') OR name_value=''
                OR length(name_value)>200 OR source !~ '^[A-Za-z0-9_-]{1,40}$' THEN
                PERFORM management_error(format('第 %s 条账号记录无效',affected+1));
            END IF;
            IF source='default' THEN source := 'legacy'; END IF;
            IF source<>'legacy' THEN account := 'cas:'||source||':'||account; END IF;
            IF EXISTS(SELECT 1 FROM identity_aliases WHERE account_name=account) THEN
                PERFORM management_error(format('第 %s 条记录的账号已绑定至其他用户：%s',affected+1,account));
            END IF;
            org := NULLIF(row_data->>'organization_id','')::uuid;
            IF org IS NOT NULL AND NOT EXISTS(SELECT 1 FROM organization_units WHERE id=org) THEN
                PERFORM management_error(format('第 %s 条记录的组织机构不存在',affected+1));
            END IF;
            INSERT INTO users(id,username,display_name,email,student_no,department,platform_role,external_id,identity_source,organization_id,profile_overrides)
            VALUES(gen_random_uuid(),account,name_value,COALESCE(row_data->>'email',''),COALESCE(row_data->>'student_no',''),
                COALESCE((SELECT name FROM organization_units WHERE id=org),row_data->>'department',''),role_name,account,source,org,
                ARRAY['display_name']||CASE WHEN COALESCE(row_data->>'email','')<>'' THEN ARRAY['email'] ELSE ARRAY[]::text[] END
                    ||CASE WHEN COALESCE(row_data->>'student_no','')<>'' THEN ARRAY['student_no'] ELSE ARRAY[]::text[] END
                    ||CASE WHEN org IS NOT NULL OR COALESCE(row_data->>'department','')<>'' THEN ARRAY['department'] ELSE ARRAY[]::text[] END)
            ON CONFLICT DO NOTHING RETURNING id INTO target;
            IF NOT FOUND THEN PERFORM management_error(format('第 %s 条记录的账号已存在：%s',affected+1,account)); END IF;
            affected := affected+1;
        END LOOP;
    ELSIF command='user_bulk' THEN
        rows_data := body->'user_ids';
        IF (CASE WHEN jsonb_typeof(rows_data)='array' THEN jsonb_array_length(rows_data) NOT BETWEEN 1 AND 1000 ELSE true END) THEN
            PERFORM management_error('请选择 1 至 1000 个账号');
        END IF;
        SELECT array_agg(DISTINCT value::uuid ORDER BY value::uuid) INTO ids FROM jsonb_array_elements_text(rows_data);
        role_name := NULLIF(body->>'role','');
        IF role_name IS NOT NULL AND role_name NOT IN ('teacher','student','admin') THEN PERFORM management_error('角色无效'); END IF;
        IF body ? 'enabled' AND jsonb_typeof(body->'enabled') IS DISTINCT FROM 'boolean' THEN PERFORM management_error('账号状态无效'); END IF;
        org := NULLIF(body->>'organization_id','')::uuid;
        IF org IS NOT NULL AND NOT EXISTS(SELECT 1 FROM organization_units WHERE id=org) THEN PERFORM management_error('组织机构不存在'); END IF;
        IF NOT (body ?| ARRAY['role','department','organization_id','enabled']) THEN PERFORM management_error('请选择需要修改的字段'); END IF;
        FOREACH target IN ARRAY ids LOOP
            SELECT username,platform_role,enabled INTO account,target_role,target_enabled FROM users WHERE id=target FOR UPDATE;
            IF NOT FOUND THEN PERFORM management_error('账号不存在'); END IF;
            IF (target=actor OR account='admin') AND (role_name IS NOT NULL OR body ? 'enabled') THEN
                PERFORM management_error('不能修改当前账号或初始管理员的角色及状态');
            END IF;
            IF role_name IS NOT NULL OR body ? 'enabled' THEN
                IF jsonb_typeof(body->'confirm_accounts') IS DISTINCT FROM 'array' THEN
                    PERFORM management_error('请确认批量修改的账号及其当前状态');
                END IF;
                SELECT value INTO confirmed FROM jsonb_array_elements(body->'confirm_accounts')
                    WHERE value->>'id'=target::text;
                IF NOT FOUND OR confirmed->>'username' IS DISTINCT FROM account
                    OR confirmed->>'expected_role' IS DISTINCT FROM target_role
                    OR confirmed->'expected_enabled' IS DISTINCT FROM to_jsonb(target_enabled) THEN
                    PERFORM management_error('账号信息已变更或未确认，请刷新后重试');
                END IF;
                IF role_name='admin' AND target_role<>'admin' AND body->'confirm_admin' IS DISTINCT FROM 'true'::jsonb THEN
                    PERFORM management_error('请确认授予管理员权限');
                END IF;
            END IF;
            IF (role_name IS NOT NULL OR body->>'enabled'='false') AND active_restricted_exam(target) IS NOT NULL THEN
                PERFORM management_error('不能修改正在参加安全考试的账号');
            END IF;
            UPDATE users SET platform_role=COALESCE(role_name,platform_role),
                enabled=COALESCE((body->>'enabled')::boolean,enabled),
                organization_id=CASE WHEN body ? 'organization_id' THEN org ELSE organization_id END,
                department=CASE WHEN body ? 'organization_id' THEN COALESCE((SELECT name FROM organization_units WHERE id=org),'')
                                WHEN body ? 'department' THEN COALESCE(body->>'department','') ELSE department END,
                profile_overrides=CASE WHEN body ?| ARRAY['department','organization_id'] AND NOT ('department'=ANY(profile_overrides))
                    THEN array_append(profile_overrides,'department') ELSE profile_overrides END
            WHERE id=target;
            IF body->>'enabled'='false' OR (role_name IS NOT NULL AND role_name<>target_role) THEN
                DELETE FROM sessions WHERE user_id=target;
                UPDATE integration_tokens SET revoked_at=now() WHERE user_id=target AND revoked_at IS NULL;
            END IF;
            account_changes := account_changes||jsonb_build_array(jsonb_build_object('user_id',target,'username',account,
                'before',jsonb_build_object('platform_role',target_role,'enabled',target_enabled),
                'after',jsonb_build_object('platform_role',COALESCE(role_name,target_role),'enabled',COALESCE((body->>'enabled')::boolean,target_enabled))));
            affected := affected+1;
        END LOOP;
    ELSIF command='catalog' THEN
        entity_kind := body->>'kind';
        entity := NULLIF(body->>'id','')::uuid;
        parent := NULLIF(body->>'parent_id','')::uuid;
        name_value := trim(COALESCE(body->>'name',''));
        IF entity_kind IN ('college','department','major','grade','administrative_class') THEN
            LOCK TABLE organization_units IN SHARE ROW EXCLUSIVE MODE;
            IF body->>'action'='delete' THEN
                DELETE FROM organization_units WHERE id=entity AND kind=entity_kind;
                IF NOT FOUND THEN PERFORM management_error('组织机构不存在'); END IF;
            ELSE
                SELECT kind INTO parent_kind FROM organization_units WHERE id=parent;
                IF name_value='' OR length(name_value)>200 OR
                    NOT COALESCE(CASE entity_kind WHEN 'college' THEN parent IS NULL WHEN 'department' THEN parent_kind='college'
                      WHEN 'major' THEN parent_kind='department' WHEN 'grade' THEN parent_kind='major'
                      WHEN 'administrative_class' THEN parent_kind='grade' END,false) THEN
                    PERFORM management_error('组织机构名称或上级机构无效');
                END IF;
                IF entity IS NULL THEN
                    INSERT INTO organization_units(kind,name,parent_id) VALUES(entity_kind,name_value,parent) RETURNING id INTO entity;
                ELSE
                    UPDATE organization_units SET name=name_value,parent_id=parent WHERE id=entity AND kind=entity_kind;
                    IF NOT FOUND THEN PERFORM management_error('组织机构不存在'); END IF;
                    UPDATE users SET department=name_value WHERE organization_id=entity;
                END IF;
            END IF;
        ELSIF entity_kind IN ('year','term') THEN
            LOCK TABLE academic_periods IN SHARE ROW EXCLUSIVE MODE;
            IF body->>'action'='delete' THEN
                DELETE FROM academic_periods WHERE id=entity AND kind=entity_kind;
                IF NOT FOUND THEN PERFORM management_error('教学周期不存在'); END IF;
            ELSE
                start_date := (body->>'starts_on')::date;
                end_date := (body->>'ends_on')::date;
                IF name_value='' OR length(name_value)>200 OR start_date IS NULL OR end_date IS NULL OR start_date>end_date THEN
                    PERFORM management_error('教学周期名称或日期无效');
                END IF;
                SELECT kind,starts_on,ends_on INTO parent_kind,parent_start,parent_end FROM academic_periods WHERE id=parent;
                IF (entity_kind='year' AND parent IS NOT NULL) OR
                    (entity_kind='term' AND NOT COALESCE(parent_kind='year' AND start_date>=parent_start AND end_date<=parent_end,false)) THEN
                    PERFORM management_error('学期须位于所属学年的日期范围内');
                END IF;
                IF EXISTS(SELECT 1 FROM academic_periods WHERE parent_id=entity AND (starts_on<start_date OR ends_on>end_date)) THEN
                    PERFORM management_error('新的日期范围无法包含现有学期');
                END IF;
                IF EXISTS(SELECT 1 FROM academic_periods WHERE kind=entity_kind AND parent_id IS NOT DISTINCT FROM parent
                    AND id IS DISTINCT FROM entity AND starts_on<=end_date AND ends_on>=start_date) THEN
                    PERFORM management_error('教学周期的日期范围重叠');
                END IF;
                IF entity IS NULL THEN
                    INSERT INTO academic_periods(kind,name,parent_id,starts_on,ends_on) VALUES(entity_kind,name_value,parent,start_date,end_date) RETURNING id INTO entity;
                ELSE
                    UPDATE academic_periods SET name=name_value,parent_id=parent,starts_on=start_date,ends_on=end_date WHERE id=entity AND kind=entity_kind;
                    IF NOT FOUND THEN PERFORM management_error('教学周期不存在'); END IF;
                END IF;
            END IF;
        ELSE
            PERFORM management_error('管理对象类型无效');
        END IF;
        affected := 1;
        result_ids := jsonb_build_array(entity);
    ELSIF command='classes_bulk' THEN
        rows_data := body->'rows';
        IF (CASE WHEN jsonb_typeof(rows_data)='array' THEN jsonb_array_length(rows_data) NOT BETWEEN 1 AND 200 ELSE true END) THEN
            PERFORM management_error('每次创建 1 至 200 个教学班');
        END IF;
        FOR row_data IN SELECT value FROM jsonb_array_elements(rows_data) LOOP
            name_value := trim(COALESCE(row_data->>'name',''));
            IF name_value='' OR length(name_value)>200 THEN PERFORM management_error('教学班名称无效'); END IF;
            owner := actor;
            IF NULLIF(row_data->>'owner_username','') IS NOT NULL THEN
                SELECT id INTO owner FROM users WHERE username=row_data->>'owner_username' AND enabled AND platform_role IN ('teacher','admin') FOR SHARE;
                IF owner IS NULL OR (actor_role<>'admin' AND owner<>actor) THEN PERFORM management_error('教学班负责人无效'); END IF;
            END IF;
            org := NULLIF(row_data->>'organization_id','')::uuid;
            period := NULLIF(row_data->>'period_id','')::uuid;
            IF org IS NOT NULL AND NOT EXISTS(SELECT 1 FROM organization_units WHERE id=org) THEN PERFORM management_error('组织机构不存在'); END IF;
            IF period IS NOT NULL AND NOT EXISTS(SELECT 1 FROM academic_periods WHERE id=period AND kind='term') THEN PERFORM management_error('学期不存在'); END IF;
            INSERT INTO classes(id,owner_id,name,description,organization_id,period_id)
                VALUES(gen_random_uuid(),owner,name_value,COALESCE(row_data->>'description',''),org,period) RETURNING id INTO new_class;
            INSERT INTO members(class_id,user_id,role,status) VALUES(new_class,owner,'teacher','active');
            result_ids := result_ids||jsonb_build_array(new_class);
            affected := affected+1;
        END LOOP;
    ELSIF command='collection_transfer' THEN
        SELECT owner_id INTO owner FROM collections WHERE id=scope AND NOT deleted AND purged_at IS NULL FOR UPDATE;
        IF NOT FOUND OR (actor_role<>'admin' AND owner<>actor) THEN RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限'; END IF;
        SELECT id INTO target FROM users WHERE username=body->>'username' AND enabled AND platform_role IN ('teacher','admin') FOR SHARE;
        IF target IS NULL OR target=owner THEN PERFORM management_error('请选择其他有效的教师或管理员账号'); END IF;
        UPDATE collections SET owner_id=target WHERE id=scope;
        DELETE FROM collaborators WHERE collection_id=scope AND user_id=target;
        IF COALESCE((body->>'retain_collaboration')::boolean,false) THEN
            INSERT INTO collaborators(collection_id,user_id) VALUES(scope,owner) ON CONFLICT DO NOTHING;
        ELSE
            DELETE FROM collaborators WHERE collection_id=scope AND user_id=owner;
        END IF;
        affected := 1;
    ELSE
        SELECT owner_id INTO owner FROM classes WHERE id=scope AND deleted_at IS NULL FOR UPDATE;
        IF NOT FOUND OR (actor_role<>'admin' AND NOT EXISTS(SELECT 1 FROM members WHERE class_id=scope AND user_id=actor AND role='teacher' AND status='active')) THEN
            RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
        END IF;
        IF command='members_bulk' THEN
            rows_data := body->'rows';
            IF (CASE WHEN jsonb_typeof(rows_data)='array' THEN jsonb_array_length(rows_data) NOT BETWEEN 1 AND 1000 ELSE true END) THEN
                PERFORM management_error('请选择 1 至 1000 个成员');
            END IF;
            IF EXISTS(SELECT 1 FROM jsonb_array_elements(rows_data) x GROUP BY x->>'username' HAVING count(*)>1) THEN
                PERFORM management_error('成员列表包含重复账号');
            END IF;
            FOR row_data IN SELECT value FROM jsonb_array_elements(rows_data) LOOP
                SELECT id,platform_role,enabled INTO target,target_role,target_enabled FROM users WHERE username=row_data->>'username' FOR NO KEY UPDATE;
                IF NOT FOUND THEN PERFORM management_error(format('账号不存在：%s',row_data->>'username')); END IF;
                SELECT role,status INTO role_name,source FROM members WHERE class_id=scope AND user_id=target;
                role_name := COALESCE(row_data->>'role',role_name,'student');
                source := COALESCE(row_data->>'status',source,'active');
                IF role_name NOT IN ('teacher','student') OR source NOT IN ('active','pending','removed')
                    OR (target=owner AND (role_name<>'teacher' OR source<>'active'))
                    OR (role_name='teacher' AND target_role NOT IN ('teacher','admin'))
                    OR (source='active' AND NOT target_enabled) THEN PERFORM management_error('成员角色或状态无效'); END IF;
                IF (source<>'active' OR role_name='teacher') AND active_restricted_exam(target) IS NOT NULL THEN
                    PERFORM management_error('不能修改正在参加安全考试的成员');
                END IF;
                IF row_data->>'approve_only'='true' AND NOT EXISTS(SELECT 1 FROM members WHERE class_id=scope AND user_id=target AND status='pending') THEN
                    PERFORM management_error('只能审批待审核的成员');
                END IF;
                INSERT INTO members(class_id,user_id,role,status) VALUES(scope,target,role_name,source)
                    ON CONFLICT(class_id,user_id) DO UPDATE SET role=EXCLUDED.role,status=EXCLUDED.status;
                affected := affected+1;
            END LOOP;
        ELSIF command='class_delete' THEN
            IF actor_role<>'admin' AND actor<>owner THEN RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限'; END IF;
            IF EXISTS(SELECT 1 FROM assessments a JOIN attempts t ON t.assessment_id=a.id WHERE a.class_id=scope AND t.status='working')
                OR EXISTS(SELECT 1 FROM members m JOIN assessments a ON a.class_id=m.class_id
                    WHERE m.class_id=scope AND m.status='active' AND active_restricted_exam(m.user_id)=a.id) THEN
                PERFORM management_error('教学班仍有正在进行的考试或作答，暂时无法删除');
            END IF;
            UPDATE classes SET archived_before_delete=archived,archived=true,deleted_at=now() WHERE id=scope;
            UPDATE members SET recycle_status=status,status='removed' WHERE class_id=scope;
            affected := 1;
        ELSIF command='class_transfer' THEN
            IF actor_role<>'admin' AND actor<>owner THEN RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限'; END IF;
            SELECT id INTO target FROM users WHERE username=body->>'username' AND enabled AND platform_role IN ('teacher','admin') FOR SHARE;
            IF target IS NULL OR target=owner THEN PERFORM management_error('请选择其他有效的教师或管理员账号'); END IF;
            UPDATE classes SET owner_id=target WHERE id=scope;
            INSERT INTO members(class_id,user_id,role,status) VALUES(scope,target,'teacher','active')
                ON CONFLICT(class_id,user_id) DO UPDATE SET role='teacher',status='active';
            affected := 1;
        ELSIF command='class_metadata' THEN
            org := NULLIF(body->>'organization_id','')::uuid;
            period := NULLIF(body->>'period_id','')::uuid;
            IF org IS NOT NULL AND NOT EXISTS(SELECT 1 FROM organization_units WHERE id=org) THEN PERFORM management_error('组织机构不存在'); END IF;
            IF period IS NOT NULL AND NOT EXISTS(SELECT 1 FROM academic_periods WHERE id=period AND kind='term') THEN PERFORM management_error('学期不存在'); END IF;
            UPDATE classes SET organization_id=CASE WHEN body ? 'organization_id' THEN org ELSE organization_id END,
                period_id=CASE WHEN body ? 'period_id' THEN period ELSE period_id END WHERE id=scope;
            affected := 1;
        ELSIF command='class_copy' THEN
            name_value := trim(COALESCE(body->>'name',''));
            IF name_value='' OR length(name_value)>200 THEN PERFORM management_error('教学班名称无效'); END IF;
            period := NULLIF(body->>'period_id','')::uuid;
            IF period IS NOT NULL AND NOT EXISTS(SELECT 1 FROM academic_periods WHERE id=period AND kind='term') THEN PERFORM management_error('学期不存在'); END IF;
            new_class := gen_random_uuid();
            INSERT INTO classes(id,owner_id,name,description,organization_id,period_id)
                SELECT new_class,actor,name_value,description,organization_id,period FROM classes WHERE id=scope;
            INSERT INTO members(class_id,user_id,role,status) VALUES(new_class,actor,'teacher','active');
            INSERT INTO class_collections(class_id,collection_id,position,allow_download)
                SELECT new_class,cc.collection_id,cc.position,cc.allow_download FROM class_collections cc
                JOIN collections c ON c.id=cc.collection_id WHERE cc.class_id=scope AND NOT c.deleted;
            INSERT INTO question_bank(id,class_id,spec)
                SELECT gen_random_uuid(),new_class,spec FROM question_bank WHERE class_id=scope AND deleted_at IS NULL;
            FOR target IN SELECT id FROM assessments WHERE class_id=scope AND NOT deleted LOOP
                INSERT INTO assessments(id,class_id,title,mode,config,questions,published)
                    SELECT gen_random_uuid(),new_class,title,mode,config-ARRAY['opens_at','closes_at','late_until'],questions,false
                    FROM assessments WHERE id=target RETURNING id INTO entity;
                INSERT INTO evaluation_policies(assessment_id,weights,rubric,peer_count)
                    SELECT entity,weights,rubric,peer_count FROM evaluation_policies WHERE assessment_id=target;
            END LOOP;
            INSERT INTO class_faq(id,class_id,question,answer,keywords,published)
                SELECT gen_random_uuid(),new_class,question,answer,keywords,published FROM class_faq WHERE class_id=scope AND deleted_at IS NULL;
            INSERT INTO class_knowledge_exclusions(class_id,item_id)
                SELECT new_class,item_id FROM class_knowledge_exclusions WHERE class_id=scope;
            INSERT INTO class_assistant_settings(class_id,enabled,name,welcome,instructions)
                SELECT new_class,enabled,name,welcome,instructions FROM class_assistant_settings WHERE class_id=scope;
            INSERT INTO class_insight_settings(class_id,enabled,rules)
                SELECT new_class,enabled,rules FROM class_insight_settings WHERE class_id=scope;
            INSERT INTO class_grade_rules(class_id,rules,updated_by)
                SELECT new_class,rules,actor FROM class_grade_rules WHERE class_id=scope;
            INSERT INTO construction_profiles(class_id,credits,strict,updated_by)
                SELECT new_class,credits,strict,actor FROM construction_profiles WHERE class_id=scope;
            result_ids := jsonb_build_array(new_class);
            affected := 1;
        ELSE
            PERFORM management_error('操作无效');
        END IF;
    END IF;
    INSERT INTO audit_log(id,actor_id,class_id,action,details)
        VALUES(gen_random_uuid(),actor,CASE WHEN command IN ('members_bulk','class_transfer','class_copy','class_metadata','class_delete') THEN scope END,
            'management_'||command,jsonb_build_object('count',affected,'scope',scope,'ids',result_ids,'accounts',account_changes));
    RETURN jsonb_build_object('count',affected,'ids',result_ids);
EXCEPTION
    WHEN foreign_key_violation THEN PERFORM management_error('记录仍被引用，或关联对象不存在'); RETURN NULL;
    WHEN unique_violation THEN PERFORM management_error('名称或编号已存在'); RETURN NULL;
    WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
        PERFORM management_error('编号、日期或字段格式无效'); RETURN NULL;
END;
$$;

CREATE FUNCTION class_gradebook(class_uuid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
WITH activities AS (
    SELECT id,title,mode,config,created_at,
        COALESCE((SELECT sum(COALESCE((q->>'points')::double precision,1)) FROM jsonb_array_elements(questions) q),0) AS max_score
    FROM assessments WHERE class_id=class_uuid AND NOT deleted AND published
), students AS (
    SELECT u.id,u.username,u.display_name,u.student_no
    FROM members m JOIN users u ON u.id=m.user_id
    WHERE m.class_id=class_uuid AND m.role='student' AND m.status='active'
), ranked AS (
    SELECT t.assessment_id,t.user_id,t.id,t.score,t.status,
        COALESCE((SELECT sum(COALESCE((q->>'points')::double precision,1)) FROM jsonb_array_elements(t.questions) q),0) AS max_score,
        row_number() OVER(PARTITION BY t.assessment_id,t.user_id ORDER BY
            CASE WHEN COALESCE(a.config->>'score_policy','highest')='highest' THEN t.score END DESC NULLS LAST,
            t.submitted_at DESC NULLS LAST,t.started_at DESC,t.id) AS rank
    FROM attempts t JOIN activities a ON a.id=t.assessment_id JOIN students s ON s.id=t.user_id
    WHERE t.status IN ('submitted','graded')
), scores AS (
    SELECT r.user_id,jsonb_object_agg(r.assessment_id,jsonb_build_object('score',r.score,'max_score',r.max_score,'status',r.status,'attempt_id',r.id,
        'evaluation_score',CASE WHEN ep.state='published' THEN p.result->'final_score' END)) AS grades,
        sum(r.score) FILTER(WHERE r.status='graded') AS total_score,
        sum(r.max_score) FILTER(WHERE r.status='graded') AS graded_max_score,
        count(*) FILTER(WHERE r.status='graded') AS graded_count
    FROM ranked r LEFT JOIN evaluation_policies ep ON ep.assessment_id=r.assessment_id
    LEFT JOIN evaluation_participants p ON p.assessment_id=r.assessment_id AND p.user_id=r.user_id
    WHERE r.rank=1 GROUP BY r.user_id
), learning_items AS (
    SELECT i.id,i.revision FROM items i JOIN collections c ON c.id=i.collection_id
    JOIN class_collections cc ON cc.collection_id=c.id
    WHERE cc.class_id=class_uuid AND c.kind='course' AND c.published AND NOT c.deleted AND NOT i.deleted
        AND (cc.open_at IS NULL OR cc.open_at<=now())
), learning AS (
    SELECT p.user_id,count(*) FILTER(WHERE p.completed) AS completed
    FROM progress p JOIN learning_items i ON i.id=p.item_id AND i.revision=p.revision
    WHERE p.class_id=class_uuid GROUP BY p.user_id
)
SELECT jsonb_build_object(
    'activities',COALESCE((SELECT jsonb_agg(to_jsonb(a)-'config'-'created_at' ORDER BY a.created_at,a.id) FROM activities a),'[]'),
    'learning_total',(SELECT count(*) FROM learning_items),
    'students',COALESCE((SELECT jsonb_agg(to_jsonb(s)||jsonb_build_object(
        'grades',COALESCE(g.grades,'{}'),'total_score',g.total_score,'graded_max_score',g.graded_max_score,
        'graded_count',COALESCE(g.graded_count,0),'learning_completed',COALESCE(l.completed,0)
    ) ORDER BY s.student_no,s.username,s.id) FROM students s LEFT JOIN scores g ON g.user_id=s.id LEFT JOIN learning l ON l.user_id=s.id),'[]')
)
$$;

CREATE FUNCTION restore_teaching_class(class_uuid uuid, requester uuid, administrator boolean) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
    UPDATE classes SET archived=COALESCE(archived_before_delete,false), archived_before_delete=NULL,deleted_at=NULL
        WHERE id=class_uuid AND deleted_at IS NOT NULL AND purged_at IS NULL AND (owner_id=requester OR administrator);
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE members SET status=recycle_status,recycle_status=NULL WHERE class_id=class_uuid AND recycle_status IS NOT NULL;
    INSERT INTO audit_log(id,actor_id,class_id,action,details)
        VALUES(gen_random_uuid(),requester,class_uuid,'management_class_restore','{}');
    RETURN true;
END;
$$;

ALTER VIEW content_recycle_entries RENAME TO content_recycle_entries_content;
CREATE VIEW content_recycle_entries AS
    SELECT r.* FROM content_recycle_entries_content r LEFT JOIN classes c ON c.id=r.class_id
        WHERE r.class_id IS NULL OR c.deleted_at IS NULL
    UNION ALL
    SELECT 'class'::text,c.id,c.name,c.id,NULL::uuid,c.owner_id,c.deleted_at,true
        FROM classes c WHERE c.deleted_at IS NOT NULL AND c.purged_at IS NULL;

CREATE FUNCTION maintain_class_retention(recycle_days bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    cutoff timestamptz := now()-make_interval(days=>recycle_days::integer);
    expired uuid[];
BEGIN
    IF NOT EXISTS(SELECT 1 FROM classes WHERE deleted_at<=cutoff AND purged_at IS NULL) THEN RETURN; END IF;
    LOCK TABLE classes, members, class_collections, invites, assessments, comments, question_bank,
        class_faq, teaching_drafts, ai_conversations, attempts IN EXCLUSIVE MODE NOWAIT;
    SELECT ARRAY(SELECT id FROM classes WHERE deleted_at<=cutoff AND purged_at IS NULL) INTO expired;
    IF cardinality(expired)=0 THEN RETURN; END IF;

    UPDATE comments SET deleted=true WHERE class_id=ANY(expired) AND NOT deleted AND purged_at IS NULL;
    UPDATE comments SET deleted_at=cutoff WHERE class_id=ANY(expired) AND purged_at IS NULL;
    UPDATE assessments SET deleted=true WHERE class_id=ANY(expired) AND NOT deleted AND purged_at IS NULL;
    UPDATE assessments SET deleted_at=cutoff WHERE class_id=ANY(expired) AND purged_at IS NULL;
    UPDATE question_bank SET deleted_at=cutoff WHERE class_id=ANY(expired);
    UPDATE class_faq SET deleted_at=cutoff WHERE class_id=ANY(expired);
    UPDATE teaching_drafts SET deleted_at=cutoff WHERE class_id=ANY(expired);
    UPDATE ai_conversations SET deleted_at=cutoff WHERE class_id=ANY(expired) AND purged_at IS NULL;
    DELETE FROM invites WHERE class_id=ANY(expired);
    DELETE FROM class_collections WHERE class_id=ANY(expired);
    DELETE FROM members WHERE class_id=ANY(expired);
    DELETE FROM progress WHERE class_id=ANY(expired);
    DELETE FROM learning_events WHERE class_id=ANY(expired);
    DELETE FROM class_knowledge_exclusions WHERE class_id=ANY(expired);
    DELETE FROM class_assistant_settings WHERE class_id=ANY(expired);
    DELETE FROM class_insight_settings WHERE class_id=ANY(expired);
    DELETE FROM class_dify_settings WHERE class_id=ANY(expired);
    DELETE FROM learning_alerts WHERE class_id=ANY(expired);
    DELETE FROM learning_profile_snapshots WHERE class_id=ANY(expired);
    DELETE FROM construction_profiles WHERE class_id=ANY(expired);
    DELETE FROM class_grade_rules WHERE class_id=ANY(expired);
    UPDATE teaching_report_schedules SET enabled=false WHERE class_id=ANY(expired);
    DELETE FROM ai_daily_quotas WHERE scope='class' AND subject=ANY(ARRAY(SELECT unnest(expired)::text));
    UPDATE classes SET purged_at=now(),archived_before_delete=NULL,description='',organization_id=NULL,period_id=NULL WHERE id=ANY(expired);
END;
$$;
