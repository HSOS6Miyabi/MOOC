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

CREATE FUNCTION authorization_granted(actor uuid, permission text, org uuid, classroom uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM users u
        JOIN authorization_assignments a ON a.user_id=u.id
        JOIN authorization_role_permissions rp ON rp.role_id=a.role_id
        JOIN authorization_permissions p ON p.code=rp.permission_code
        WHERE u.id=actor AND u.enabled AND p.code=permission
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
            WHERE m.user_id=u.id AND m.status='active' AND c.deleted_at IS NULL
            AND authorization_granted(actor,permission,c.organization_id,c.id))
    ))
$$;

CREATE FUNCTION authorization_codes(actor uuid) RETURNS text[] LANGUAGE sql STABLE AS $$
    SELECT ARRAY(SELECT DISTINCT p.code FROM authorization_assignments a
        JOIN users u ON u.id=a.user_id AND u.enabled
        JOIN authorization_role_permissions rp ON rp.role_id=a.role_id
        JOIN authorization_permissions p ON p.code=rp.permission_code
        WHERE a.user_id=actor AND (p.scope_kind<>'global' OR a.scope_kind='global')
        ORDER BY p.code)
$$;

CREATE FUNCTION authorization_class_codes(actor uuid, classroom uuid) RETURNS text[]
LANGUAGE sql STABLE AS $$
    SELECT ARRAY(SELECT p.code FROM authorization_permissions p
        WHERE p.scope_kind='class' AND authorization_class(actor,p.code,classroom)
        ORDER BY p.code)
$$;

CREATE FUNCTION authorization_legacy_manager(actor uuid, classroom uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM users u WHERE u.id=actor AND u.enabled AND (
        u.platform_role='admin' OR EXISTS(SELECT 1 FROM members m
            WHERE m.user_id=actor AND m.class_id=classroom AND m.role='teacher' AND m.status='active')
    ))
$$;
