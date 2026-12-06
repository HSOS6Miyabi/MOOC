CREATE TABLE authorization_permissions (
    code text PRIMARY KEY,
    scope_kind text NOT NULL CHECK (scope_kind IN ('global','class','user')),
    label text NOT NULL
);
INSERT INTO authorization_permissions(code,scope_kind,label) VALUES
    ('directory.read','user','查看授权范围内的用户'),
    ('class.directory','class','查看教学班目录'),
    ('class.settings.write','class','修改教学班基本设置'),
    ('class.members.read','class','查看教学班成员'),
    ('class.members.write','class','管理教学班学生成员'),
    ('class.invites.read','class','查看入班邀请'),
    ('class.invites.write','class','管理入班邀请'),
    ('class.content.read','class','查看教学班课程与资料'),
    ('class.content.link','class','关联和解除关联共享集合'),
    ('class.discussion.read','class','查看教学讨论'),
    ('class.discussion.moderate','class','管理教学讨论'),
    ('class.question.read','class','查看题库及答案'),
    ('class.question.write','class','管理题库'),
    ('class.assessment.read','class','查看考核及完整试题'),
    ('class.assessment.write','class','创建和修改考核'),
    ('class.attempt.read','class','查看学生作答及成绩'),
    ('class.grade.write','class','人工评分及重新评分'),
    ('class.exam.monitor','class','监考：查看考试状态与异常事件'),
    ('class.exam.configure','class','配置安全考试'),
    ('class.exam.reset','class','解除考试设备绑定'),
    ('class.gradebook.read','class','查看成绩册'),
    ('class.grade_rules.read','class','查看成绩计算规则'),
    ('class.grade_rules.write','class','修改成绩计算规则'),
    ('class.statistics.read','class','查看学习及考核统计'),
    ('class.insights.read','class','查看学情与预警'),
    ('class.insights.write','class','配置学情规则与干预'),
    ('class.knowledge.read','class','查看与检索课程知识库'),
    ('class.knowledge.write','class','管理课程知识库'),
    ('class.assistant.read','class','查看 AI 助教设置及使用情况'),
    ('class.assistant.write','class','修改 AI 助教设置'),
    ('class.dify.read','class','查看 Dify 配置'),
    ('class.dify.write','class','修改及测试 Dify 配置'),
    ('class.evaluation.read','class','查看多主体评价'),
    ('class.evaluation.write','class','管理多主体评价'),
    ('class.quality.read','class','查看作答质量分析'),
    ('class.quality.write','class','发起质量分析及应用建议'),
    ('class.similarity.read','class','查看相似度检测'),
    ('class.similarity.write','class','发起相似度检测'),
    ('class.construction.read','class','查看课程建设指标'),
    ('class.construction.write','class','修改课程建设指标'),
    ('class.teaching.read','class','查看教学工作台草稿'),
    ('class.teaching.write','class','生成与编辑教学草稿'),
    ('class.teaching.apply','class','应用教学草稿'),
    ('system.overview','global','查看系统运行概览'),
    ('system.collections.read','global','查看共享内容目录'),
    ('system.jobs.read','global','查看后台任务及调度'),
    ('system.jobs.write','global','配置后台任务调度及优先级'),
    ('system.audit.read','global','查看全校操作日志'),
    ('system.reports.read','global','查看全校教学报表及计划'),
    ('system.reports.write','global','生成报表及管理报表计划'),
    ('system.announcements.read','global','查看全校公告及发布对象'),
    ('system.announcements.write','global','发布全校公告'),
    ('system.ai.read','global','查看 AI 服务与用量'),
    ('system.ai.write','global','管理 AI 模型、分配及配额');

CREATE TABLE authorization_roles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE CHECK (length(btrim(name)) BETWEEN 1 AND 100),
    description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000)
);
CREATE TABLE authorization_role_permissions (
    role_id uuid NOT NULL REFERENCES authorization_roles(id) ON DELETE CASCADE,
    permission_code text NOT NULL REFERENCES authorization_permissions(code),
    PRIMARY KEY(role_id,permission_code)
);
CREATE TABLE authorization_assignments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id uuid NOT NULL REFERENCES authorization_roles(id) ON DELETE CASCADE,
    scope_kind text NOT NULL CHECK(scope_kind IN ('global','organization','class')),
    organization_id uuid REFERENCES organization_units(id) ON DELETE CASCADE,
    class_id uuid REFERENCES classes(id) ON DELETE CASCADE,
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((scope_kind='global' AND organization_id IS NULL AND class_id IS NULL)
        OR (scope_kind='organization' AND organization_id IS NOT NULL AND class_id IS NULL)
        OR (scope_kind='class' AND class_id IS NOT NULL AND organization_id IS NULL)),
    UNIQUE NULLS NOT DISTINCT(user_id,role_id,scope_kind,organization_id,class_id)
);
CREATE INDEX authorization_assignments_user ON authorization_assignments(user_id);
CREATE INDEX authorization_assignments_role ON authorization_assignments(role_id);

INSERT INTO authorization_roles(name) VALUES ('教务管理员'),('院系管理员'),('助教'),('监考员');
INSERT INTO authorization_role_permissions(role_id,permission_code)
SELECT r.id, p.code FROM authorization_roles r
JOIN (VALUES
    ('教务管理员','directory.read'),
    ('教务管理员','class.directory'),
    ('教务管理员','class.settings.write'),
    ('教务管理员','class.members.read'),
    ('教务管理员','class.members.write'),
    ('教务管理员','class.invites.read'),
    ('教务管理员','class.invites.write'),
    ('教务管理员','class.content.read'),
    ('教务管理员','class.content.link'),
    ('教务管理员','class.discussion.read'),
    ('教务管理员','class.discussion.moderate'),
    ('教务管理员','class.question.read'),
    ('教务管理员','class.question.write'),
    ('教务管理员','class.assessment.read'),
    ('教务管理员','class.assessment.write'),
    ('教务管理员','class.attempt.read'),
    ('教务管理员','class.grade.write'),
    ('教务管理员','class.exam.monitor'),
    ('教务管理员','class.exam.configure'),
    ('教务管理员','class.exam.reset'),
    ('教务管理员','class.gradebook.read'),
    ('教务管理员','class.grade_rules.read'),
    ('教务管理员','class.grade_rules.write'),
    ('教务管理员','class.statistics.read'),
    ('教务管理员','class.insights.read'),
    ('教务管理员','class.insights.write'),
    ('教务管理员','class.knowledge.read'),
    ('教务管理员','class.knowledge.write'),
    ('教务管理员','class.assistant.read'),
    ('教务管理员','class.assistant.write'),
    ('教务管理员','class.dify.read'),
    ('教务管理员','class.dify.write'),
    ('教务管理员','class.evaluation.read'),
    ('教务管理员','class.evaluation.write'),
    ('教务管理员','class.quality.read'),
    ('教务管理员','class.quality.write'),
    ('教务管理员','class.similarity.read'),
    ('教务管理员','class.similarity.write'),
    ('教务管理员','class.construction.read'),
    ('教务管理员','class.construction.write'),
    ('教务管理员','class.teaching.read'),
    ('教务管理员','class.teaching.write'),
    ('教务管理员','class.teaching.apply'),
    ('教务管理员','system.reports.read'),
    ('教务管理员','system.reports.write'),
    ('院系管理员','directory.read'),
    ('院系管理员','class.directory'),
    ('院系管理员','class.settings.write'),
    ('院系管理员','class.members.read'),
    ('院系管理员','class.members.write'),
    ('院系管理员','class.invites.read'),
    ('院系管理员','class.invites.write'),
    ('院系管理员','class.content.read'),
    ('院系管理员','class.content.link'),
    ('院系管理员','class.discussion.read'),
    ('院系管理员','class.discussion.moderate'),
    ('院系管理员','class.question.read'),
    ('院系管理员','class.question.write'),
    ('院系管理员','class.assessment.read'),
    ('院系管理员','class.assessment.write'),
    ('院系管理员','class.attempt.read'),
    ('院系管理员','class.grade.write'),
    ('院系管理员','class.exam.monitor'),
    ('院系管理员','class.exam.configure'),
    ('院系管理员','class.exam.reset'),
    ('院系管理员','class.gradebook.read'),
    ('院系管理员','class.grade_rules.read'),
    ('院系管理员','class.grade_rules.write'),
    ('院系管理员','class.statistics.read'),
    ('院系管理员','class.insights.read'),
    ('院系管理员','class.insights.write'),
    ('院系管理员','class.knowledge.read'),
    ('院系管理员','class.knowledge.write'),
    ('院系管理员','class.assistant.read'),
    ('院系管理员','class.assistant.write'),
    ('院系管理员','class.dify.read'),
    ('院系管理员','class.dify.write'),
    ('院系管理员','class.evaluation.read'),
    ('院系管理员','class.evaluation.write'),
    ('院系管理员','class.quality.read'),
    ('院系管理员','class.quality.write'),
    ('院系管理员','class.similarity.read'),
    ('院系管理员','class.similarity.write'),
    ('院系管理员','class.construction.read'),
    ('院系管理员','class.construction.write'),
    ('院系管理员','class.teaching.read'),
    ('院系管理员','class.teaching.write'),
    ('院系管理员','class.teaching.apply'),
    ('助教','class.content.read'),
    ('助教','class.members.read'),
    ('助教','class.assessment.read'),
    ('助教','class.attempt.read'),
    ('助教','class.grade.write'),
    ('助教','class.gradebook.read'),
    ('助教','class.discussion.read'),
    ('助教','class.discussion.moderate'),
    ('助教','class.statistics.read'),
    ('监考员','class.exam.monitor'),
    ('监考员','class.exam.reset')
) AS p(role_name,code) ON p.role_name=r.name;

CREATE FUNCTION authorization_org_contains(root uuid, target uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
    WITH RECURSIVE ancestors(id,parent_id) AS (
        SELECT id,parent_id FROM organization_units WHERE id=target
        UNION
        SELECT o.id,o.parent_id FROM organization_units o JOIN ancestors a ON o.id=a.parent_id
    )
    SELECT EXISTS(SELECT 1 FROM ancestors WHERE id=root)
$$;

CREATE FUNCTION authorization_scope_accepts(scope text, permission text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM authorization_permissions p WHERE p.code=permission AND (
        scope='global'
        OR (scope='organization' AND p.scope_kind<>'global')
        OR (scope='class' AND (p.scope_kind='class' OR p.code='directory.read'))
    ))
$$;

CREATE FUNCTION authorization_granted(actor uuid, permission text, org uuid, classroom uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM users u
        JOIN authorization_assignments a ON a.user_id=u.id
        JOIN authorization_role_permissions rp ON rp.role_id=a.role_id
        JOIN authorization_permissions p ON p.code=rp.permission_code
        WHERE u.id=actor AND u.enabled AND p.code=permission
        AND authorization_scope_accepts(a.scope_kind,p.code)
        AND (a.scope_kind='global' OR (p.scope_kind<>'global' AND (
            (a.scope_kind='class' AND a.class_id=classroom)
            OR (a.scope_kind='organization' AND authorization_org_contains(a.organization_id,org))
        )))
    )
$$;

CREATE FUNCTION authorization_class(actor uuid, permission text, classroom uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM classes c WHERE c.id=classroom AND c.deleted_at IS NULL
        AND authorization_granted(actor,permission,c.organization_id,c.id))
$$;

CREATE FUNCTION authorization_user(actor uuid, permission text, target uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM users u WHERE u.id=target AND u.platform_role<>'admin' AND (
        authorization_granted(actor,permission,u.organization_id,NULL)
        OR EXISTS(SELECT 1 FROM members m JOIN classes c ON c.id=m.class_id
            JOIN authorization_assignments a ON a.user_id=actor AND a.scope_kind='class' AND a.class_id=c.id
            JOIN authorization_role_permissions rp ON rp.role_id=a.role_id AND rp.permission_code=permission
            JOIN users actor_user ON actor_user.id=a.user_id AND actor_user.enabled
            WHERE permission='directory.read' AND m.user_id=u.id AND m.status='active' AND c.deleted_at IS NULL)
    ))
$$;

CREATE FUNCTION authorization_codes(actor uuid) RETURNS text[] LANGUAGE sql STABLE AS $$
    SELECT ARRAY(SELECT DISTINCT p.code FROM authorization_assignments a
        JOIN users u ON u.id=a.user_id AND u.enabled
        JOIN authorization_role_permissions rp ON rp.role_id=a.role_id
        JOIN authorization_permissions p ON p.code=rp.permission_code
        WHERE a.user_id=actor AND authorization_scope_accepts(a.scope_kind,p.code)
        AND (a.class_id IS NULL OR EXISTS(SELECT 1 FROM classes c WHERE c.id=a.class_id AND c.deleted_at IS NULL))
        ORDER BY p.code)
$$;

CREATE FUNCTION authorization_class_codes(actor uuid, classroom uuid) RETURNS text[]
LANGUAGE sql STABLE AS $$
    SELECT ARRAY(SELECT DISTINCT p.code FROM classes c
        JOIN authorization_assignments a ON a.user_id=actor
        JOIN users u ON u.id=actor AND u.enabled
        JOIN authorization_role_permissions rp ON rp.role_id=a.role_id
        JOIN authorization_permissions p ON p.code=rp.permission_code
        WHERE c.id=classroom AND c.deleted_at IS NULL AND p.scope_kind='class'
            AND (a.scope_kind='global' OR a.class_id=c.id
                OR authorization_org_contains(a.organization_id,c.organization_id))
        ORDER BY p.code)
$$;

CREATE FUNCTION authorization_legacy_manager(actor uuid, classroom uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM users u WHERE u.id=actor AND u.enabled AND (
        u.platform_role='admin' OR EXISTS(SELECT 1 FROM members m
            WHERE m.user_id=actor AND m.class_id=classroom AND m.role='teacher' AND m.status='active')
    ))
$$;

INSERT INTO authorization_permissions(code,scope_kind,label) VALUES
    ('directory.import','user','导入授权机构内的学生账号'),
    ('directory.write','user','修改授权范围内的非管理员账号资料及状态'),
    ('class.create','user','在授权组织机构内批量创建教学班'),
    ('class.delete','class','删除授权教学班'),
    ('system.storage.read','global','查看存储配置及使用情况'),
    ('system.storage.write','global','管理存储服务与默认存储'),
    ('system.runtime.read','global','查看运行配置'),
    ('system.security.read','global','查看全校安全策略及安全记录'),
    ('system.security.alerts','global','处理安全告警'),
    ('system.recycle.cleanup','global','执行系统回收站清理'),
    ('system.ai.settings.read','global','查看默认 AI 服务配置'),
    ('system.ai.settings.write','global','修改默认 AI 服务配置'),
    ('system.smtp.read','global','查看邮件服务设置'),
    ('system.smtp.write','global','修改并测试邮件服务设置');
INSERT INTO authorization_role_permissions(role_id,permission_code)
SELECT r.id,p.code FROM authorization_roles r CROSS JOIN authorization_permissions p
WHERE r.name IN ('教务管理员','院系管理员') AND p.code IN ('directory.import','directory.write','class.create','class.delete');

CREATE FUNCTION management_command_scoped(actor uuid, command text, scope uuid, body jsonb, allow_delegation boolean)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    actor_role text;
    delegated boolean := false;
    source_org uuid;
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
    IF actor_role IS NULL OR active_restricted_exam(actor) IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
    END IF;
    IF actor_role<>'admin' THEN
        IF command IN ('user_import','user_bulk') THEN
            delegated := allow_delegation AND CASE command
                WHEN 'user_import' THEN 'directory.import'=ANY(authorization_codes(actor))
                ELSE 'directory.write'=ANY(authorization_codes(actor)) END;
            IF NOT delegated THEN RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限'; END IF;
        ELSIF command='catalog' THEN
            RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
        ELSIF command='classes_bulk' THEN
            delegated := actor_role<>'teacher';
            IF delegated AND (NOT allow_delegation OR NOT ('class.create'=ANY(authorization_codes(actor)))) THEN
                RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
            END IF;
        ELSIF command IN ('members_bulk','class_metadata','class_delete') THEN
            delegated := actor_role<>'teacher' OR NOT authorization_legacy_manager(actor,scope)
                OR (command='class_delete' AND NOT EXISTS(SELECT 1 FROM classes c WHERE c.id=scope AND c.owner_id=actor));
            IF delegated AND (NOT allow_delegation OR NOT authorization_class(actor,
                CASE command WHEN 'members_bulk' THEN 'class.members.write'
                WHEN 'class_metadata' THEN 'class.settings.write' ELSE 'class.delete' END,scope)) THEN
                RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
            END IF;
        ELSIF actor_role<>'teacher' THEN
            RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
        END IF;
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
            IF delegated AND (role_name<>'student' OR NOT authorization_granted(actor,'directory.import',org,NULL)) THEN
                RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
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
            IF delegated AND (role_name IS NOT NULL OR target=actor
                OR NOT authorization_user(actor,'directory.write',target)
                OR EXISTS(SELECT 1 FROM authorization_assignments WHERE user_id=target)
                OR (body ? 'organization_id' AND NOT authorization_granted(actor,'directory.write',org,NULL))) THEN
                RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
            END IF;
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
                IF owner IS NULL OR (actor_role<>'admin' AND NOT delegated AND owner<>actor) THEN PERFORM management_error('教学班负责人无效'); END IF;
            END IF;
            org := NULLIF(row_data->>'organization_id','')::uuid;
            period := NULLIF(row_data->>'period_id','')::uuid;
            IF org IS NOT NULL AND NOT EXISTS(SELECT 1 FROM organization_units WHERE id=org) THEN PERFORM management_error('组织机构不存在'); END IF;
            IF period IS NOT NULL AND NOT EXISTS(SELECT 1 FROM academic_periods WHERE id=period AND kind='term') THEN PERFORM management_error('学期不存在'); END IF;
            IF delegated AND (owner=actor OR NOT authorization_granted(actor,'class.create',org,NULL)
                OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=owner AND u.platform_role='teacher'
                    AND (org IS NULL OR authorization_org_contains(org,u.organization_id)))) THEN
                RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
            END IF;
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
        SELECT owner_id,organization_id INTO owner,source_org FROM classes WHERE id=scope AND deleted_at IS NULL FOR UPDATE;
        IF NOT FOUND OR (actor_role<>'admin' AND NOT delegated AND NOT EXISTS(SELECT 1 FROM members WHERE class_id=scope AND user_id=actor AND role='teacher' AND status='active')) THEN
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
                SELECT role,status INTO role_name,source FROM members WHERE class_id=scope AND user_id=target FOR UPDATE;
                IF delegated AND (target=actor OR target_role='admin' OR role_name='teacher'
                    OR COALESCE(row_data->>'role','student')<>'student') THEN
                    RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
                END IF;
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
            IF actor_role<>'admin' AND NOT delegated AND actor<>owner THEN RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限'; END IF;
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
            IF delegated AND body ? 'organization_id' AND org IS DISTINCT FROM source_org
                AND NOT authorization_granted(actor,'class.settings.write',org,NULL) THEN
                RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
            END IF;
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

CREATE OR REPLACE FUNCTION management_command(actor uuid, command text, scope uuid, body jsonb)
RETURNS jsonb LANGUAGE sql AS $$
    SELECT management_command_scoped(actor,command,scope,body,false)
$$;

CREATE FUNCTION authorization_job(actor uuid, job uuid, control boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM jobs j WHERE j.id=job AND (
        authorization_granted(actor,CASE WHEN control THEN 'system.jobs.write' ELSE 'system.jobs.read' END,NULL,NULL)
        OR (j.class_id IS NOT NULL AND CASE j.kind
            WHEN 'quality' THEN authorization_class(actor,CASE WHEN control THEN 'class.quality.write' ELSE 'class.quality.read' END,j.class_id)
            WHEN 'similarity' THEN authorization_class(actor,CASE WHEN control THEN 'class.similarity.write' ELSE 'class.similarity.read' END,j.class_id)
            WHEN 'judge' THEN authorization_class(actor,CASE WHEN control THEN 'class.grade.write' ELSE 'class.attempt.read' END,j.class_id)
            ELSE false END)
    ))
$$;
