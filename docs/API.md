# 接口说明

API 前缀为 /api/v1，JSON 使用 UTF-8。教师和系统管理员登录后可读取 /api/v1/openapi.json，获取按当前角色筛选的操作目录、参数、认证及错误响应。外部客户端通过个人接入令牌认证，详见 [外部接入](INTEGRATIONS.md)。后端可通过 `smartcourse openapi` 在不连接数据库的情况下输出同一份规范；前端使用 `frontend/scripts/generate-api-types.mjs` 生成路径和方法类型，CI 检查生成文件与规范一致。后台使用 HttpOnly 的 smartcourse_session Cookie。浏览器写请求的 Origin 必须与 PUBLIC_URL 或 ALLOWED_ORIGINS 中的来源一致。

## 权限与访问状态

严格考试和名单式安全考试须使用浏览器会话开始作答。考试生效期间，同一账号的外部接入请求统一返回 HTTP 423。

教学班中的成员、讨论、学习记录和考试分别授权。共享集合的所有者与协作教师管理集合，学生通过已经加入的教学班读取已发布且到达开放时间的内容。

/me 返回 user 和 required_exam_id。required_exam_id 有值时，仅可读取指定考试、创建或继续对应作答、提交及退出登录。其他业务接口返回 423。普通考试作答期间，AI 请求同样受到服务端限制。

## 主要接口

| 范围 | 路径 |
| --- | --- |
| 登录 | /auth/options、/auth/ldap、/auth/cas、/auth/admin、/auth/logout |
| 系统安全 | 参见 [安全管理接口](SECURITY.md) |
| 系统管理 | /admin/overview、/admin/directory、/admin/users、/admin/users/{user}/revoke-sessions、/admin/classrooms、/admin/jobs、/admin/audit、/admin/ai-settings、/admin/ai-test |
| 教学班与成员 | /classes、/classes/{id}/settings、/classes/{id}/members |
| 入班链接 | /classes/{id}/invites、/join/{token} |
| 共享内容 | /collections、/collections/{id}/collaborators、/collections/{id}/items |
| 内容修订 | /collections/{id}/items/{item}/revisions |
| 班级关联 | /classes/{id}/collections |
| 文件与预览 | /assets、/assets/{id}/metadata、/assets/{id}/preview、/assets/recycle、/assets/{id}/restore |
| 分片上传 | /uploads、/uploads/{id}/chunks/{position}、/uploads/{id}/complete |
| 编码任务 | /assets/{id}/encode、/assets/{id}/compatibility、/media/encoders、/jobs/{id}、/jobs/{id}/events、/jobs/{id}/cancel、/jobs/{id}/retry |
| 评论 | /classes/{id}/comments |
| 学习记录 | /classes/{class}/items/{item}/learning、/classes/{class}/progress |
| 统计 | /classes/{class}/statistics、/classes/{class}/assessment-statistics |
| 题库和考试 | /classes/{class}/questions、/classes/{class}/assessments、/assessments/{id} |
| 作答 | /assessments/{id}/start、/attempts/{id}/answers、/attempts/{id}/submit |
| 教师试答 | POST /assessments/{id}/trial，需 class.assessment.write。提交 revision、question_ids 和 answers，返回 grading 与自动评分合计 score。传入 run_question 时仅试运行指定编程题，JUnit 题返回该题的评分详情，标准输入输出题读取 stdin 并返回执行结果。 |
| 评分 | /attempts/{id}/grade、/attempts/{id}/regrade |
| 安全考试 | /assessments/{id}/secure |
| Java | /attempts/{id}/run、/attempts/{id}/import-code、/attempts/{id}/jobs/{job}、/attempts/{id}/jobs/{job}/events |
| 质量与相似度 | /attempts/{id}/quality、/attempts/{id}/quality/{report}/apply、/assessments/{id}/similarity |
| AI | /assistant/options、/assistant/conversations、/assistant/conversations/{id}/messages、/assistant/conversations/{id}/messages/stream |
| 教师工作台 | /classes/{class}/teaching-drafts、/classes/{class}/teaching-drafts/{draft}、/classes/{class}/teaching-drafts/{draft}/apply、/classes/{class}/teaching-render |
| 课程建设指标 | /classes/{class}/construction |
| Dify | /classes/{class}/dify、/classes/{class}/dify/test |
| 智慧学情 | /classes/{class}/insights、/classes/{class}/insights/rules、/classes/{class}/insights/scan、/classes/{class}/insights/advice、/classes/{class}/insights/alerts/{alert}、/classes/{class}/insights/alerts/{alert}/ack |

教学班目录 `GET /classes` 和共享集合目录 `GET /collections` 默认返回当前账号有权访问的完整记录。两者均支持可选的 `page_size`（1–500）和 `offset`（非负整数，默认 0），按创建时间及记录编号降序排列，响应包含 `items` 与 `next_offset`。使用分页时，将非空的 `next_offset` 作为下一次请求的 `offset`；返回 null 表示没有更多记录。共享集合目录继续支持 `include_deleted`。管理员用户列表 `GET /admin/users`、备课草稿列表 `GET /classes/{class}/teaching-drafts` 和文件回收站 `GET /assets/recycle` 同样支持上述分页参数及返回结构。

入班链接仅在新增成员或恢复已移除的成员时消耗一次使用名额。链接仍有效时，已有的正式成员和待审批成员重复访问将得到原有成员状态，无须额外名额。

学习进度 `GET /classes/{class}/progress` 支持可选的 `item_id` 参数。指定条目编号时仅返回该条目的可访问进度。

学习统计 `GET /classes/{class}/statistics` 支持 `collection_id`、`item_id`、`student_id`、`from` 和 `until` 查询参数。集合、课程和学生筛选同时作用于有效学习活动；`from`/`until` 使用 RFC 3339 时间并作用于有效学习时长和活动趋势。未指定起止时间时，活动趋势显示最近 30 天的数据。可用 `timezone` 指定每日汇总使用的时区，例如 `Asia/Shanghai`。省略时使用数据库会话的时区。课程完成状态按当前内容修订计算。

设置 `summary=true` 获取服务端汇总结果，支持附加的 `chapter`（章节名称）和 `search`（学生姓名或学号）筛选。返回 `students`、`courses`、`daily`、`total_courses`、`can_manage` 和可访问的 `student_choices`、`course_choices`。默认返回原有明细格式。学生仅能读取个人统计，教师和管理员按教学班权限读取统计。

考核统计 `GET /classes/{class}/assessment-statistics` 支持 `assessment_id`、`student_id`、`from`、`until` 参数，仅对具有教学班管理权限的用户开放。设置 `summary=true` 获取服务端汇总结果，统计范围为已发布且未删除的考核、当前有效学生及已结束的作答，附加参数如下：

| 参数 | 说明 |
| --- | --- |
| `view` | `overview`（默认）：汇总指标、分布、筛选选项及分页明细；`attempts`：作答明细及总数；`export`：当前筛选范围内的全部精简作答记录 |
| `search` | 按学生姓名或学号搜索，最多使用 200 个字符 |
| `selected_only` | 默认为 true，按考核配置选取最高成绩或最近一次作答；false 统计所有已结束的作答 |
| `offset`、`limit` | 分页偏移量及条数，默认 0、50；条数为 1 至 200，导出不受分页范围限制 |

汇总包含 `assessment_choices`、`student_choices`、`assessments`、`scores`、`questions`、`topics`、`events`、`scatter`、`attempts` 和 `attempt_count` 等字段。题目按所属考核及试题内容统计，散点最多返回 2,000 份等距抽样作答。已启用安全考试名单时，预计提交人数按名单及已有作答记录中的当前有效学生去重统计；名单解除后按教学班有效学生统计。默认返回作答明细，考核和学生的统计范围与汇总相同。教师可通过 `GET /assessments/{id}/attempts` 查阅一项考核的历次提交。

相似度报告 `GET /assessments/{id}/similarity?summary=true` 返回任务摘要；完整报告通过原接口读取。

## 创建作业或考试

POST /classes/{class}/assessments 接收：

```json
{
  "title": "Java 基础练习",
  "mode": "homework",
  "published": true,
  "config": {
    "duration_minutes": 60,
    "max_attempts": 2,
    "shuffle_questions": true,
    "shuffle_options": true,
    "single_session": true,
    "score_policy": "highest",
    "release_scores": false
  },
  "questions": [
    {"id":"q1","type":"single","prompt":"选择正确选项","points":10,"options":[{"id":"A","text":"选项 A"},{"id":"B","text":"选项 B"}],"answer":"A"},
    {"id":"q2","type":"open","prompt":"解释你的思路","points":10}
  ]
}
```

mode 为 homework、lab 或 exam；题型为 single、multiple、fill、open、java。多选答案为选项编号数组，填空答案为可接受字符串数组。Java 题使用 judge_mode=stdin 或 junit，并设置 tests 或 junit/junit_classes。`samples` 保存学生可见的公开输入输出样例；`dependencies` 保存教师配置的隐藏 Java 支持源码，作业与实验的公开运行以及正式判题时与学生源码一起编译。考试中包含隐藏依赖的题目仅支持正式判题，学生作答接口会移除该字段并通过 `public_run_allowed` 标明是否可以公开运行。标准输入输出模式的每个隐藏测试可设置 `weight`；JUnit 模式可用 `junit_weights` 按测试类设置权重，未指定的测试类权重为 1。`exact_output=false` 时按空白分隔后的内容比较，`exact_output=true` 时严格匹配字符，仅统一 CRLF/LF 换行。详细输入约束由 backend/src/assessment.rs 校验。

POST /assessments/{id}/start 返回 attempt_id 和 deadline。学生 PATCH /attempts/{id}/answers 时提交完整 answers 对象和当前 version；成功后沿用响应中的新 version。版本冲突返回 409。提交接口也接收最新 answers 与 version，重复提交保持同一结果；如果本次作答包含需要后台判定的 Java 题，响应中的 `jobs` 会直接返回题目编号与判题任务编号。重新判分接口同样返回本轮新建的判题任务编号。学生端响应不包含隐藏测试、教师依赖源码或未公布的标准答案。学生可通过 `GET /attempts/{id}` 的 `judge_jobs` 获取正式判题任务编号，并使用 `GET /attempts/{id}/jobs/{job}` 查询进度或订阅对应 `/events` SSE。正式判题的学生视图仅返回任务编号、类型、状态和进度；教师通过通用任务接口管理任务。成绩继续遵循公布设置。

题目可包含 attachments 数组。教师先通过文件接口上传题目图片或附件，保存试题时服务端重新读取并保存附件的真实文件名、媒体类型和预览状态。学生通过 /attempts/{id}/assets/{asset} 读取当前作答快照中的附件；只读文档预览使用 /attempts/{id}/assets/{asset}/preview。安全考试期间普通 /assets/{asset} 地址继续受限制，只有当前作答快照实际引用的附件可以通过作答范围接口读取。

## 安全考试名单

POST /assessments/{id}/secure 接收 enabled、participants 用户编号数组、starts_at 与 ends_at。时间使用 RFC 3339。学生必须是本班有效成员，名单内不同考试的有效时间不得重叠。发送 {"enabled":false} 统一解除。

普通考试默认启用 `restrict_browser`、`disable_copy_paste`、`require_fullscreen`、`single_session`、`shuffle_questions` 与 `shuffle_options`。启用 `restrict_browser` 后，学生开始作答即进入账号级考试访问限制，所有登录会话均只能访问指定考试，直至提交或截止；名单式安全考试在名单生效期间保持访问限制，提前提交不解除限制。启用名单后，仅名单内学生可在有效时段开始作答，已存在的作答截止时间不得晚于名单结束时间。保存、提交、运行、导入及行为记录均在服务器事务中检查作答权限、会话和状态。安全考试以及限制复制粘贴的考试禁止导入外部 Java 文件。考试作答详情返回 `server_time`，供浏览器计算剩余时间；成绩和试卷的公布还须满足考试及有效安全名单的结束时间。浏览器操作记录接口 `POST /attempts/{id}/events` 接收规定事件类型和不超过 1024 字节的详情，每次作答每分钟最多记录 120 项客户端事件。

## 媒体与任务

POST /assets 使用 multipart/form-data 的 file，可选 lossless。较大媒体先 POST /uploads，再按返回的 chunk_size 和 chunks 上传分片；重复上传同一分片可恢复。上传完成后调用 `POST /uploads/{id}/complete`。如果服务端发现已登记的分片缺失或长度有误，该请求会返回 HTTP 409。客户端可通过 `GET /uploads/{id}` 获取最新的 `received` 列表，只重传缺少的分片，再次提交完成请求。

服务端编码器必须出现在当前有效 Worker 的能力列表中。VP9 编码请求示例为 {"encoder":"libvpx-vp9","crf":24,"cpu_used":2}。NVENC 使用 encoder=h264_nvenc 或 hevc_nvenc，并设置 cq 和 preset。响应包含 job_id 和 asset_id。任务状态为 queued、running、completed、failed 或 cancelled，progress 在 0 至 1 之间。任务状态还返回 created_at、started_at、updated_at、queue_ms、execution_ms 和受长度限制的 `log`，便于查看排队、执行时间和服务器编码过程。试编码界面固定展示本次实际使用的编码器和质量参数，并可把源视频与试编码结果同步到同一播放位置。前端比较源文件与优化结果大小；优化结果大小不小于源文件时，教师需明确选择最终使用原视频或优化版本，源视频始终保留。

## AI 与代码审阅

GET /admin/ai-settings 仅系统管理员可访问，返回当前有效的模型地址、模型名、超时和额度，以及 api_key_configured 布尔值，不返回密钥内容。PATCH /admin/ai-settings 可更新 base_url、model、api_key、protocol、reasoning_style、timeout_seconds、assistant_rate_limit_per_minute 和 quality_max_calls_per_job；clear_api_key=true 用于清除当前密钥（包括覆盖部署密钥）；reset_to_environment=true 恢复部署环境及程序默认值。管理员配置立即作用于 API 与代码审阅 Worker，未设置项继续使用部署环境变量。

创建对话时提供 class_id，可选 item_id 或作业 assessment_id。普通消息接口接收 content，回复包含 content 和 sources；每个资料来源包含标题、集合/章节/正文或文档/字幕位置，以及与问题匹配的短片段。作业或实验来源标明对应题目位置。流式接口 /assistant/conversations/{id}/messages/stream 接收相同 JSON；接口以 text/event-stream 返回事件。启用提示词模式后，服务端在生成过程中转发模型的增量输出。独立审查模式在审核完成后发送回答。meta 包含消息编号和初始引用，最终引用以 done 事件为准。对话只属于创建者。

GET /attempts/{id}/quality 可通过 question_id 查询指定编程题的审阅报告与任务，省略该参数时返回整份作答的审阅信息。指定编程题时优先返回排队和执行中的任务。

AI 代码质量审阅请求包含 question_id、rounds、dimensions、guidelines，可选 max_calls。每个维度有 name 与 max，满分合计为 100；max_calls 必须不少于审阅轮次且不超过服务器当前配置的调用上限。质量报告记录执行时的模型名称、模型接口地址、实际模型调用次数和额度，不保存 API 密钥，默认独立保存。教师可 POST /attempts/{id}/quality/{report}/apply 并提供 0 至 1 的 weight，将质量分按指定权重与功能判题分合并。相似度报告返回相似比例及双方相似代码行范围。质量报告与相似度结果仅教师可见。

## 访问状态通知

`GET /api/v1/access-events` 使用当前会话 Cookie 建立 SSE 连接。首次连接及访问模式变化时返回 `access` 事件，数据包含 `access_mode`（`normal` 或 `exam`）和 `required_exam_id`（普通模式为 `null`）。会话失效时发送 `session` 事件并结束连接。服务端每 3 秒检查一次当前会话及安全考试状态，连接期间不发送其他教学数据。前端保留会话状态定期查询，用于实时连接暂时不可用时恢复状态。

## 教师工作台与智慧学情

教师工作台的草稿生成、读取、修改、删除及审核应用接口仅对具备教学班管理权限的用户开放。保存和应用草稿时检查版本；发布课程资源时验证目标集合及资源引用。教学建设指标按教学班保存。Dify 配置读取不返回 API Key，测试接口使用已经保存的配置。学情接口按角色返回相应范围的数据；学生仅可读取本人画像及发给本人的通知。实际方法及路径以 OpenAPI 规范为准。

### 教学建议

`POST /classes/{class}/insights/advice` 仅供教学班管理教师使用，请求包含 `student_id`。响应包含 `student_id`、`observed_at`、`observation_days`、`source`（`model`、`rules` 或 `observed`）、`summary`、`items`、`notes` 及文本形式的 `advice`。各项实际指标、阈值及知识点统计均由服务端计算，模型仅选择预先定义的辅导措施。无法获得有效模型选择时采用规则建议；尚无符合条件的风险时返回观察说明。模型输入不包含学生标识、姓名、学号、知识点名称或其他自由文本。

### 跨教学班事务中心

`GET /api/v1/workspace/tasks`：返回服务器时间 `server_time`、当前账号有权访问且未归档的 `classes` 与相应 `items`。学生只读取已发布、未删除任务及自己的作答汇总；启用安全考试名单时，未列入名单且没有历史作答的学生不读取该任务；教师读取所管理教学班的任务和评分汇总；管理员可管理全部进行中的教学班。返回开放、正常截止、迟交截止时间，个人作答截止时间、提交与评分次数、班级待审核人数及预警数量。任务同时返回名单适用状态 `roster_eligible` 和安全考试时段 `secure_starts_at`、`secure_ends_at`；任务状态、截止时间和日历按实际考试时段计算，未列入名单的历史作答不导出考试日程。安全考试期间返回 HTTP 423。接口不返回试题、答案、其他学生的个人成绩或会话信息。

## 助教历史、问答库和课程资料检索

| 方法 | 路径 | 参数与权限 |
| --- | --- | --- |
| GET | /assistant/conversations?class_id={class}&q=&offset=0 | 本人会话；标题及消息搜索；每页 30 条 |
| GET | /assistant/conversations/{id}?offset=0 | 本人会话；最近 50 条消息，按时间正序返回；has_more 指示更早消息 |
| PATCH | /assistant/conversations/{id} | title，1–120 字 |
| DELETE | /assistant/conversations/{id} | 将本人会话移入回收站，保留消息及引用以便恢复；到期清除消息与相关内容 |
| GET | /classes/{class}/faq?q=&offset=0 | 学生仅可读取已发布问答；教师可读取草稿；每页 50 条 |
| POST | /classes/{class}/faq | 教师；question、answer、keywords、published |
| PATCH / DELETE | /classes/{class}/faq/{id} | 教师；修改完整问答或删除 |
| POST | /classes/{class}/faq/import | 教师；items 为 1–100 条问答，事务导入为草稿 |
| GET | /classes/{class}/knowledge?q=&offset=0 | 开放资料清单；教师可查看已停用项 |
| PATCH | /classes/{class}/knowledge/items/{item} | 教师；included 为布尔值，控制自动检索 |
| POST | /classes/{class}/knowledge/search | query 为 1–250 字；返回 items 与 dify_status（disabled、ok、unavailable、chat） |

普通考试与安全考试期间均禁止访问这些接口。学生仅能检索所属教学班已发布且开放的资料和已发布问答。Dataset 模式可直接检索外部资料；Chat 模式通过助教进行问答。题库私有答案和测试数据不作为自动检索资料。

## 系统运行配置

- `GET /admin/runtime-settings`：仅系统管理员可访问。返回各配置项的分类、类型、范围、当前值及来源（saved、environment、default）；密钥字段的 value 为 null，只提供 configured 布尔值。
- `PATCH /admin/runtime-settings`：接收 `values` 对象及可选的 `reset` 字符串数组。仅修改列出的配置项，恢复项移除数据库覆盖值；请求中的全部修改经过校验后在同一事务内保存。密钥的空字符串表示明确清除。身份认证设置变更时，使先前发起且未完成的 CAS 登录失效。
- `POST /admin/runtime-settings/test`：参数 service 取 cas、ldap 或 piston；CAS 可通过可选 source 指定已启用的认证源标识（default 表示传统入口），未指定时检查所有启用的 CAS 服务。对已保存配置进行连接检查。CAS 检查登录地址可达性，LDAP 实际绑定并查询目录根，Piston 检查所配置的 Java 运行时。返回 ok 布尔值，不返回认证凭据或外部服务响应正文。

## 对象存储管理与直接上传

管理员可以通过 `GET /api/v1/admin/storage` 查看默认提供商和各提供商的文件数量，通过 `POST /api/v1/admin/storage` 添加提供商，通过 `PATCH /api/v1/admin/storage/{id}` 更新名称、凭据及直接传输选项，通过 `POST /api/v1/admin/storage/{id}/test` 检查连接，通过 `POST /api/v1/admin/storage/default` 选择默认提供商。凭据不出现在查询响应中。

浏览器通过 `/api/v1/storage/uploads` 创建或恢复直接上传会话、获取分片预签名地址并提交完成请求；具体字段及权限见 [对象存储配置](OBJECT_STORAGE.md) 和 OpenAPI 描述。已有资源仍通过稳定的 `/api/v1/assets/{id}` 和预览接口读取。启用直接读取时，经过授权的请求可能返回 HTTP 307；指定 `?proxy=1` 可使用服务器传输。


## 认证源与用户资料

- `GET /auth/options` 返回 CAS、LDAP 启用状态；存在独立 CAS 认证源时还返回 `cas_sources` 列表（包含 id、label）。
- `GET /auth/cas?source=<id>` 发起指定认证源登录；`GET /auth/cas/callback/{source}` 验证独立认证源票据。传统 CAS 入口仍使用原有回调地址。
- `PATCH /admin/runtime-settings` 的 `values.CAS_SOURCES_JSON` 为 JSON 数组字符串，元素包含 id、label、url，可选 enabled、validation_path 和 attributes。认证源标识唯一，最多 20 个独立认证源。所有认证设置使用运行配置接口保存。
- `GET /me/profile`、`PATCH /me/profile` 读取及修改当前用户个人资料；普通用户可维护姓名、电子邮箱、电话和个人简介。用户名（`username`）唯一，真实姓名（`display_name`）允许重复。
- `GET /me` 返回 `profile_completion`，包括是否属于机构认证账号（`eligible`）、补全模式（`mode`）、是否需要验证邮箱（`verification_required`）、邮箱验证状态（`email_verified`）以及是否需要补全邮箱（`needs_email`）。`SSO_PROFILE_COMPLETION` 支持 `off`、`remind`（默认）、`required`；`SSO_EMAIL_VERIFICATION_REQUIRED` 默认关闭。强制模式下，未完成资料的用户无法访问业务接口（HTTP 423），进行中的安全考试继续按考试访问限制执行。
- `POST /me/profile/email`：SSO 用户填写或修改邮箱。请求体为 `{"action":"send","email":"user@example.edu"}` 时发送 8 位验证码；验证码 10 分钟内有效，每 60 秒最多发送一次，同一验证码最多尝试 5 次。请求体为 `{"action":"save","email":"user@example.edu","code":"12345678"}` 时验证并保存；关闭验证时可直接保存并省略 `code`。开启验证前须配置 SMTP。已验证的 OIDC 邮箱可直接使用，其他来源的邮箱按配置完成验证。邮箱变更会清除原有验证状态。
- `GET /admin/users/{user}/profile`、`PATCH /admin/users/{user}/profile` 供系统管理员管理指定用户资料，包括学号或工号与院系。
- `GET /admin/collections` 供系统管理员搜索和筛选课程集及资料集，返回分页项目及总数。管理员可进入非本人教学班的管理页面及非本人课程集和资料集。

## 统一回收站

- `GET /api/v1/recycle-bin?kind=comment&offset=0`：读取当前账号有权限恢复的记录，每页 50 项。可省略 `kind` 以显示全部类型；支持 `collection`、`item`、`comment`、`assessment`、`question`、`faq`、`draft`、`conversation`、`asset`。返回 `items`、`has_more`、`retention_days`；每项包含类型、编号、名称、所属位置、删除时间、预计清理时间及可恢复状态。
- `POST /api/v1/recycle-bin/{kind}/{id}/restore`：恢复当前账号有权限恢复的记录。上级集合或内容仍在回收站时须先恢复上级。到期清理后的记录无法恢复。安全考试期间禁止访问回收站。
- 回收期限在管理员运行配置中通过 `ASSET_RECYCLE_DAYS` 设置，默认 90 天。已有内容删除接口将可恢复记录移入回收站。

## 多因素认证

GET /me 返回 mfa.required、mfa.verified、mfa.fresh；未验证的受保护会话仅能读取本人认证状态并完成认证。GET /me/mfa 返回当前账号的认证方式元数据、恢复码剩余数量及登记条件。POST /me/mfa/totp/start 与 /finish 用于登记动态验证码；POST /me/mfa/passkey/start 与 /finish 执行 WebAuthn 登记。验证入口为 POST /me/mfa/verify/totp、/verify/passkey/start、/verify/passkey/finish 和 /verify/recovery。挑战绑定当前会话，5 分钟内仅可使用一次。POST /me/mfa/recovery 重新生成一次性恢复码，DELETE /me/mfa/factors/{id} 移除指定认证方式；两者要求近期验证。受保护会话的管理操作缺少近期验证时返回 HTTP 428，客户端可完成验证后重试。认证接口仅使用浏览器会话，写操作要求来自 PUBLIC_URL 或 ALLOWED_ORIGINS 中的来源，并满足多因素认证的 HTTPS 要求。

正式部署中的教师执行重要管理操作时同样需要近期多因素认证。未登记认证方式的教师可在浏览器确认窗口完成登记；外部接入令牌无法替代该验证。已经完成身份验证的考试会话继续遵守安全考试访问限制，不因近期认证有效期届满而中断答题或交卷。

## 教务管理

管理员可以导入机构账号、修改用户信息，以及维护组织机构和学年学期；教师和管理员可以管理其有权限的教学班。所有批量请求均在一个数据库事务中执行，任意记录校验失败时撤销该次请求的修改。

| 方法与路径 | 参数及用途 |
| --- | --- |
| POST /admin/users/import | rows：账号、姓名、角色、身份来源、邮箱、学号、院系及组织机构编号；最多 1000 条 |
| POST /admin/users/bulk | user_ids：账号编号列表；role、enabled、department、organization_id 为可选修改字段。修改角色或状态时须提供 confirm_accounts（id、username、expected_role、expected_enabled）；授予管理员角色时须提供 confirm_admin=true |
| GET /academic-catalog | 查询组织机构、学年与学期 |
| POST /admin/academic-catalog | kind、name、parent_id、starts_on、ends_on；提供 id 可编辑，action=delete 可删除未被引用的记录 |
| POST /classes/bulk | rows：name、description、owner_username、organization_id、period_id；最多 200 条 |
| POST /classes/{id}/members/bulk | rows：username、role、status、approve_only；最多 1000 条 |
| POST /classes/{id}/academic | organization_id、period_id；null 表示清除关联 |
| POST /classes/{id}/copy | name、period_id；共享集合继续引用原内容，题库和活动复制为新记录，活动取消发布并清除开放时间 |
| POST /classes/{id}/transfer | username：新负责人账号；原负责人保留协作教师身份 |
| POST /collections/{id}/transfer | username、retain_collaboration：新负责人及是否保留原负责人的协作权限 |
| POST /classes/{id}/delete | 负责人或管理员将教学班移入回收站 |
| GET /recycle-bin?kind=class | 查询可恢复的教学班 |
| POST /recycle-bin/class/{id}/restore | 恢复教学班及原成员关系 |
| GET /classes/{id}/gradebook | 查询已发布活动的学生成绩、已评分总分和学习完成情况 |

账号导入沿用现有 CAS/LDAP 认证，不设置额外密码。默认身份来源为 legacy；命名 CAS 来源使用其配置编号。停用账号会撤销登录会话及外部接入令牌。教学班自动清理使用系统设置中的回收站保留天数，独立共享集合及历史作答所需的记录继续保留。

## 用户头像

- `GET /me/profile` 和 `GET /me` 返回 `avatar_asset_id`，无头像时为 `null`。
- `POST /me/profile/avatar`：以 multipart/form-data 的 `file` 字段上传已经在客户端裁剪为 512×512 像素并编码为 AVIF 的图片，大小不得超过 2 MiB，同时遵循系统上传策略。服务器验证图像后原样保存，使用当前配置的附件存储提供商。
- `DELETE /me/profile/avatar`：恢复默认头像。管理员可使用 `POST /admin/users/{user}/profile/avatar` 和 `DELETE /admin/users/{user}/profile/avatar` 修改指定用户的头像。
- `GET /avatars/{id}`：使用登录会话读取仍在使用中的头像资源，返回 `image/avif`。使用不可复用的头像资源标识，替换后旧地址失效；匿名评价接口不包含被评价者的头像标识。安全考试期间不读取头像。
- 当前头像由附件保留规则保护，已替换或移除且不再引用的头像按附件清理策略回收。头像修改记录写入个人资料操作日志。

账号合并时优先保留目标账号头像；目标账号未设置头像时，将原账号的头像及附件所有权一并转移。教学报表查询时按用户标识补充当前头像，不修改历史报表的统计数据。

## 自定义角色与管理范围

系统采用业务权限与管理范围相结合的角色授权模型。一个账号可以同时拥有多个角色授权，每项授权独立指定全校（`global`）、组织机构（`organization`，包含其下级机构）或教学班（`class`）范围。角色权限取各项有效授权的并集。全校业务权限仅在全校范围的授权中有效。教师、学生和系统管理员保留原有身份权限。

### 角色管理

| 方法与路径 | 用途 |
| --- | --- |
| `GET /admin/roles` | 查询业务权限目录、角色及授权记录 |
| `POST /admin/roles` | 创建或修改角色：`name`、`description`、`permissions`，修改时附带 `id` |
| `DELETE /admin/roles/{id}` | 删除角色并撤销相应授权 |
| `POST /admin/role-assignments` | 分配角色：`username`、`role_id`、`scope_kind`，按范围指定 `organization_id` 或 `class_id` |
| `DELETE /admin/role-assignments/{id}` | 撤销指定授权 |

系统角色定义和全校、组织机构范围的授权由使用浏览器会话的系统管理员管理。授权及角色变更记录到操作日志。角色修改和授权撤销适用于后续请求，无需用户重新登录。

教学班负责人和所有有效的协作教师均可在「成员与入班 → 助教与课代表」管理本教学班的教学辅助角色。助教可由有效的非管理员账号担任；课代表须为本教学班已加入的学生，离开学生成员身份时撤销其教学班课代表授权。两种角色均保留账号原有身份，教师可以撤销本教学班的相应授权。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /classes/{class}/staff-roles` | 查看可分配角色及本教学班授权记录 |
| `POST /classes/{class}/staff-roles` | 分配角色：`username`、`kind`（`assistant` 或 `representative`） |
| `DELETE /classes/{class}/staff-roles/{assignment}` | 撤销本教学班助教或课代表授权 |

这些接口仅供浏览器会话使用。

内置角色模板包括教务管理员、院系管理员、助教、课代表和监考员，可根据学校实际职责编辑。助教拥有教学内容、成员、作答及评分等教学辅助权限；课代表默认可以查看教学内容和成员、查看及管理讨论；监考员拥有考试状态查询及作答会话重置权限。监考接口 `GET /classes/{class}/proctoring` 不返回学生答案、标准答案或成绩。

### 业务访问与数据范围

- `GET /me` 的 `user.permission_codes` 返回当前账号可用的自定义业务权限。
- `GET /classes` 和 `GET /classes/{id}` 的 `permissions` 返回对应教学班的自定义权限；仅通过自定义授权访问教学班的用户，其 `my_role` 为 `delegate`。
- 用户及教学班管理目录在查询、筛选和计算记录总数时应用管理范围限制。批量修改在同一事务中验证全部目标；任一目标超出范围时拒绝整个请求。
- 自定义授权不会改变账号的基础身份。管理员授权、登录身份合并、认证配置等平台级安全操作仍须由系统管理员处理。外部集成令牌沿用原有教师及管理员身份授权规则。
- 业务接口的自定义权限由 `backend/src/authorization_routes.tsv` 和业务数据访问函数定义；数据库保存角色定义、角色权限、授权范围及创建时间。

为已有部署升级时，数据库迁移会创建新的权限目录和角色模板。现有用户、教师成员关系、教学班归属和系统管理员身份保持不变。系统管理员可进入“系统管理 → 角色与权限”完成新授权。

### 附件大小限制

`GET /me` 返回全局 `upload_max_mib`；教学班详情及设置接口使用可空的 `attachment_max_mib`，教师编辑的每道题目也可设置该字段。单位为 MiB，取所有适用上限中的最小值。讨论列表返回 `attachment_max_bytes`。讨论区上传时，普通上传通过查询参数 `discussion_class_id`，分片及 S3 上传初始化通过同名 JSON 字段指定教学班；后端检查成员权限、大小及文件类型。讨论发布和题目保存时再次检查已上传附件的实际大小。图片上传接口仅接受 AVIF。

## 综合成绩与课程模板管理

`GET /api/v1/classes/{class}/grade-calculation` 返回 `rules`、`items` 和匹配学生总数 `total`。成绩册 `GET /api/v1/classes/{id}/gradebook` 同样返回 `total` 并支持相同查询参数。默认每页 50 人，使用 `offset`、`limit`（1 至 200）和 `search`（姓名、用户名或学号）查询；`view=export` 返回所有匹配学生。最高成绩策略按实际作答试题总分折算百分制后选取作答，最近一次策略按提交时间选取。原始得分及试题总分仍保留。

`DELETE /api/v1/course-templates/{id}` 仅供模板所有者和系统管理员永久删除已归档模板，返回 `{"ok":true}`。已创建的教学班保持不变。

`GET /api/v1/classes/{id}/comments` 默认按评论发布时间及编号升序分页，支持 `offset` 和 `limit`（每页最多 200 条）。传入 `newest=true` 时按降序返回；当 `more` 为 `true` 时，使用 `next_before.time` 和 `next_before.id` 分别作为下一次请求的 `before_time` 和 `before_id`，读取更早的评论。指定 `comment_id` 可查询当前讨论区内的单条评论。回复记录的 `parent` 字段包含被回复评论的作者、正文摘要及删除状态；已删除评论的摘要为空。

`PATCH /api/v1/classes/{id}/comments/{comment}` 省略 `body` 或 `images` 时保留对应字段，显式传入空附件数组时移除附件。修改正文与附件时仅对新增附件应用当前上传限制；删除或恢复评论使用单独的 `deleted` 布尔字段。

### AI 思考强度与推理内容

模型生成接口接受可选的 `reasoning_effort`（`off`、`low`、`high`、`xhigh`）。助教消息和学情建议响应中的 `reasoning`、教学草稿 `context.reasoning`、代码质量报告各轮的 `reasoning` 均为独立文本字段。助教 SSE 以 `meta` 开始，`delta` 和 `reasoning_delta` 分别追加正文和推理文本，载荷为含 `content` 的 JSON 对象。`reset` 清空当前回复的临时内容，`done` 返回已保存的消息 ID 和引用，`error` 表示生成中断。客户端应按事件类型分别累积文本。

各业务的配置读取接口返回 `reasoning_efforts` 数组，列出当前模型的可用档位。已识别且不接受所选档位的模型会在调用前返回 HTTP 400。Dify 对话应用由已配置的输入变量控制思考强度；没有该变量时沿用应用配置。

## 教学班考勤

考勤管理、学生自主考勤、权限和统计接口详见 [教学班考勤](ATTENDANCE.md#api)。
