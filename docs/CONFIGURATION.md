# 配置说明

基础服务配置通过环境变量注入。身份认证、AI 服务和对象存储提供商可通过系统管理页面配置。不得将实际密钥提交到版本控制。

## 样例环境文件

仓库根目录的 `.env.example` 列出应用、媒体 Worker、CAS/LDAP、AI、Java 判题和可选 TLS/远程判题配置。复制为部署环境文件后，必须填写 `ADMIN_TOKEN`；生产环境还应替换数据库密码、模型密钥、机构身份服务地址和域名。空的可选项表示停用对应外部服务，不应把真实密钥写回仓库。

## 基础服务

| 变量 | 用途 |
| --- | --- |
| DATABASE_URL | PostgreSQL 连接地址 |
| STORAGE_PATH | 本地文件存储和媒体处理临时目录 |
| PUBLIC_URL | 浏览器访问地址，包含协议和端口 |
| BIND_ADDRESS | 后端监听地址，开发使用 127.0.0.1:18300 |
| ADMIN_TOKEN | 至少 32 个字符的应急管理员密钥 |
| RUST_LOG | Rust 日志级别 |

Windows 开发连接 WSL2 PostgreSQL 时使用 127.0.0.1:15432。PUBLIC_URL 必须与浏览器使用的源地址一致，例如 http://localhost:5173。

## 文件存储

在系统管理 → 文件存储中添加和测试 S3 兼容服务，按需启用浏览器直接上传及读取，并选择新文件的默认存储提供商。无需设置 S3 环境变量。详见 [对象存储配置](OBJECT_STORAGE.md)。

## 身份认证管理

使用应急管理员密钥登录后，进入系统管理 → 身份认证。管理员可以添加、编辑、启用或停用多个 CAS 认证源，设置各认证源的服务根地址、协议版本和属性映射，并查看相应回调地址；LDAP 使用一组目录连接配置，支持 LDAPS、StartTLS、绑定账号、查询根目录、登录属性、稳定账号属性及个人资料映射。保存 LDAP 配置后可测试服务连接、绑定及根目录查询。

首次保存前从部署环境读取认证配置；保存后以 PostgreSQL 中的配置为准，包括停用状态，无须重启服务。管理员修改配置会使尚未完成的 CAS 登录失效，已有登录会话不受影响。绑定密码不会通过查询接口返回；目录地址或绑定账号变化后须重新输入密码。数据库及备份包含服务器连接凭据，应限制访问权限。应急管理员密钥继续由部署环境管理。

认证源标识保存后保持稳定；停用认证源可保留对应用户、课程及学习记录。应为不同机构设置不同的认证源标识。

下列环境变量可用于首次部署及兼容已有配置。

## LDAP

| 变量 | 用途 |
| --- | --- |
| LDAP_URL | 目录服务地址，生产使用 ldaps:// 或 StartTLS |
| LDAP_BASE_DN | 用户查询根目录 |
| LDAP_BIND_DN | 只读查询账号 |
| LDAP_BIND_PASSWORD | 查询账号密码 |
| LDAP_USER_ATTRIBUTE | 账号匹配属性，默认 uid |
| LDAP_IDENTITY_ATTRIBUTE | 稳定内部账号属性，默认 uid |
| LDAP_CAS_ATTRIBUTE | 根据 CAS principal 查询 LDAP 的属性，默认与 LDAP_USER_ATTRIBUTE 一致 |
| LDAP_ALLOW_INSECURE | 仅本地测试设置 true，停用 StartTLS |
| IDENTITY_SYNC_MODE | 登录时资料同步策略：refresh 更新非空机构字段；fill_missing 仅补充本站空字段；preserve 保留本站既有资料 |

默认资料字段为 displayName、cn、mail、employeeNumber、departmentNumber。可以使用 LDAP_DISPLAY_NAME_ATTRIBUTE、LDAP_EMAIL_ATTRIBUTE、LDAP_STUDENT_NO_ATTRIBUTE、LDAP_DEPARTMENT_ATTRIBUTE、LDAP_PHONE_ATTRIBUTE 指定对应目录属性。

## CAS

| 配置项 | 含义 |
|---|---|
| CAS_URL | 原有 CAS 认证源的服务根地址 |
| CAS_VALIDATION_PATH | 票据验证路径，默认 p3/serviceValidate；CAS 2.0 使用 serviceValidate，CAS 1.0 使用 validate |
| CAS_SOURCES_JSON | 多个独立 CAS 认证源的 JSON 数组；每项包含 id、label、url，可选 enabled、validation_path 和 attributes |

Casdoor 的 CAS 服务根地址为 `https://<Casdoor 域名>/cas/<组织名称>/<应用名称>`。在 Casdoor 应用的 Redirect URLs 中登记对应认证源的 `PUBLIC_URL/api/v1/auth/cas/callback/<认证源 ID>`；原有 CAS_URL 使用 `PUBLIC_URL/api/v1/auth/cas/callback`。每个应用仅登记该应用所属认证源的回调地址，避免多个机构共用允许范围过大的回调地址。使用 CAS 应用类型或允许 CAS 的应用。登录流程在服务端保存认证源、邀请返回地址和一次性状态；CAS service 只携带 state 参数，有效期为 5 分钟。

多认证源示例：

```dotenv
CAS_SOURCES_JSON='[{"id":"university","label":"大学统一身份认证","url":"https://id.example.edu/cas/university/smartcourse","validation_path":"p3/serviceValidate","attributes":{"employeeNumber":"studentId","departmentNumber":"affiliation"}},{"id":"institute","label":"研究所统一身份认证","url":"https://sso.example.org/cas","validation_path":"serviceValidate"}]'
```

认证源 ID 必须唯一且保持稳定，可使用小写英文字母、数字和连字符。新增认证源的账号按认证源 ID 与 CAS principal 区分，账号形式为 `cas:university:alice`；不同认证源的同名用户具有独立内部账号和权限。原有 CAS_URL 配置与 LDAP 保持原有账号关联方式。LDAP 只设置一组连接配置。

CAS 属性默认识别 displayName、mail/email、employeeNumber/studentNo/studentNumber、departmentNumber/department/ou、phone/telephoneNumber/mobile，也可通过 attributes 指定对应字段。支持 Casdoor 的嵌套命名属性。原有 CAS_DISPLAY_NAME_ATTRIBUTE、CAS_EMAIL_ATTRIBUTE、CAS_STUDENT_NO_ATTRIBUTE、CAS_DEPARTMENT_ATTRIBUTE 继续用于 CAS_URL；LDAP 可补充原有 CAS 源中缺失的资料。

IDENTITY_SYNC_MODE 控制未手动修改字段的同步。用户自行保存姓名、电子邮箱、联系电话和个人简介，系统管理员可维护学号、工号、院系及其他个人资料。手动保存的字段在后续登录时保留。登录账号、系统角色和认证源标识独立管理。生产环境应使用 HTTPS。

## 媒体 Worker

通过 `smartcourse worker` 运行，使用与 API 相同的 DATABASE_URL 和 STORAGE_PATH。Linux 镜像包含 LibreOffice、FFmpeg 和中文字体。WORKER_CONCURRENCY 默认为 2，可配置为 1 至 16。FFMPEG_PATH、FFPROBE_PATH、LIBREOFFICE_PATH 可指定可执行程序位置。

图片上传使用 IMAGE_CONCURRENCY 独立限制并发，默认 2。媒体 Worker 分别使用 VIDEO_CONCURRENCY、DOCUMENT_CONCURRENCY 和 MEDIA_METADATA_CONCURRENCY 限制视频编码、Office 转换与媒体信息读取，默认值分别为 1、1、2。DOCUMENT_TIMEOUT_SECONDS 默认 120 秒，可配置为 5 至 600 秒。超时或取消时终止本次转换的子进程组。Worker 根据实际文档、视频信息和编码器能力领取任务，CPU 节点不会领取要求 GPU 编码器的任务。

未关联上传默认在 24 小时后进入资源回收区，可通过 ORPHAN_ASSET_GRACE_HOURS 调整；ASSET_RECYCLE_DAYS 默认 7 天，控制回收区保留时间。未完成的分片上传会按 UPLOAD_SESSION_RETENTION_HOURS 清理，默认 24 小时。重新关联或手动恢复资源后会取消自动清理。

Compose 应用配置位于 compose.app.yaml，与 compose.yaml 合并使用。必须设置 POSTGRES_PASSWORD 和 ADMIN_TOKEN，PUBLIC_URL 应与浏览器地址完全一致，包括协议、主机名及端口。默认配置仅向本机发布 API 端口。 使用 Nginx 前置代理时合并 compose.nginx.yaml，NGINX_PORT 默认 18080。

TITAN RTX 需要在实际服务器配置 NVIDIA 驱动与容器 GPU 访问。Worker 会报告可见的编码能力；GPU 尚未接入时使用 VP9 CPU 编码。

## AI 助教

系统管理员可在“系统管理”页面配置 OpenAI 兼容的服务地址、模型名称、API 密钥、请求超时、每名学生每分钟助教问题数和单次代码审阅模型调用上限。配置持久保存在服务器数据库中，API 密钥不会通过读取接口或前端页面返回。管理员保存的值优先于部署环境变量；未设置的项目使用 AI_BASE_URL、AI_MODEL、AI_API_KEY、AI_TIMEOUT_SECONDS、ASSISTANT_RATE_LIMIT_PER_MINUTE 和 QUALITY_MAX_CALLS_PER_JOB 作为初始值与回退值。AI_BASE_URL 包含 API 前缀，例如 https://provider.example/v1；服务端在其后添加 /chat/completions。供应商须兼容 JSON 对象响应模式。

AI_MODEL_CONCURRENCY 控制单个进程同时发往模型服务的请求数，默认 4。共享 Rust 模型客户端对等待中的模型请求按优先级调度，数值较大的请求先执行，同优先级保持先来先处理。ASSISTANT_MODEL_PRIORITY 默认 20，QUALITY_MODEL_PRIORITY 默认 10。ASSISTANT_CONCURRENCY 控制同时处理的助教消息数，默认 4。ASSISTANT_PROMPT_PREFIX 可以追加机构教学提示词，固定的学术诚信规则始终保留。并发数、模型调用优先级和机构提示词属于部署容量与策略参数，继续通过环境变量配置。

助教只读取提问者有权访问的已发布内容和自己的最近对话，不读取标准答案、隐藏测试、其他学生作答或教师专用报告。对话指定课程时读取该课程；只指定教学班时按问题检索已开放的课程正文、文档文本和字幕，并在响应中返回资料出处。请求经过提问分类、提示生成和输出检查；代做、多轮拼接和提示词注入请求会在生成前或输出后拦截。学生在考试作答期间无法调用。

开发前端可通过 SMARTCOURSE_API_TARGET 指定代理目标，默认 http://127.0.0.1:18300。单独测试服务的 PUBLIC_URL 应与浏览器来源一致。

## 判题与静态审阅 Worker

WORKER_ROLE=judge 时执行 Java 运行与判题、代码质量审阅和相似度任务。PISTON_URL 指向 Piston 服务；使用 `compose.judge-worker.yaml` 与 `compose.judge.yaml` 时，PISTON_URL 为空会默认使用同一 Compose 网络中的 `http://piston:2000`。直接在开发宿主机运行 Judge Worker 时，应显式设置为本机映射地址，例如 `http://127.0.0.1:18320`。JAVA_RUNTIME_VERSION 默认 21.0.0，并可通过环境变量覆盖。JUDGE_CONCURRENCY 控制 Java 运行与判题并发，默认 4；QUALITY_CONCURRENCY 控制代码质量审阅并发，默认 2；SIMILARITY_CONCURRENCY 控制相似度分析并发，默认 1。这些限制在数据库任务领取阶段统一执行，多 Worker 实例共同遵守。运行环境配置见 JAVA_RUNTIME.md。

质量审阅沿用 AI_BASE_URL、AI_MODEL、AI_API_KEY。QUALITY_PROMPT_PREFIX 可设置机构附加审阅提示词，系统固定的静态审阅、安全约束和评分格式要求始终保留。QUALITY_MAX_CALLS_PER_JOB 设置单个审阅任务最多可调用模型的次数，默认 20，可配置为 1 至 40；教师提交任务时可指定不超过该服务器上限且不少于审阅轮次的单任务额度。QUALITY_MODEL_PRIORITY 设置质量审阅模型调用优先级，默认 10。rounds 可选 1、3、5，默认 1；三轮或五轮时取总分中位数。首次请求优先要求结构化 JSON 结果，服务返回文本时兼容末行分数解析。格式无效时最多追加一次纠正请求，纠正结果仍无效则任务直接失败；模型服务网络错误由持久任务机制最多执行三次。分项满分合计为 100。代码文本上限 256 KiB。报告记录实际模型调用次数、额度和优先级，默认只供教师参考；教师可以显式选择 0% 至 100% 权重，将质量分与当前功能判题分合并。本系统保存原功能判题分、质量分、权重和报告编号，便于后续重新计算。

相似度在后台比较每位学生最近提交的 Java 代码，使用去除注释并归一化标识符后的七个 token 连续序列，排除题目初始代码序列。默认 Jaccard 阈值为 0.75，可配置为 0.3 至 1。少于 50 个 token 或有效序列不足的代码不参与比较。报告最多展示 1000 组结果，同时给出双方相似代码行范围和达到阈值的总数；相似度结果默认不自动扣分。

## Dify 教学班接入

管理员在部署环境设置 `DIFY_ALLOWED_BASE_URLS`，填写以逗号分隔、以 `/v1` 结尾的 Dify API 地址。例如 `https://dify.example.edu/v1,http://dify-api:5001/v1`。Docker Compose 会把该配置传给 API 服务。自托管 Dify 需要确保 MOOC API 容器能访问对应地址。

Dify 对话应用的请求超时通过 `DIFY_CHAT_TIMEOUT_SECONDS` 配置，默认 300 秒，取值范围为 1 至 600 秒；知识库检索请求超时为 90 秒。Docker Compose 将该配置传给 API 服务。

教师进入教学班设置，启用 Dify，选择已批准的地址及接入方式：

- Dataset API：填写知识库 UUID 和知识库 API Key。助教通过 `POST /datasets/{dataset_id}/retrieve` 检索 Dify 知识库，并将返回分段交给现有模型生成答复。
- Chat API：填写 Dify 对话应用 API Key，按应用配置填写固定输入 JSON。助教通过 `POST /chat-messages` 的 blocking 模式调用对话应用，读取回答及检索出处。
- 保存后使用连接测试检查已保存配置；尚未保存的修改须先保存或取消。连接测试会展示检索分段、资料名称或应用回答。密钥由后端保管，读取接口仅返回配置状态。更换地址、模式或知识库时需重新输入密钥。
- 两种方式继续使用管理员配置的 OpenAI 兼容模型完成学术诚信审核；仅连接学生有权访问的知识库或对话应用。应使用机构批准的服务并避免发送敏感信息。

## 智慧学情

教学班的“智慧学情”页面包含学情分析、课程与教师画像、预警与干预、预警规则。默认关闭自动预警，由教师启用并设置阈值。系统定期扫描，保存每天的指标快照。统计周期与宽限期可配置。已有成员在迁移时开始记录加入时间，新成员及重新加入学生按实际加入时间计算宽限期。得分率按照实际已评分题目及作答选取策略计算；未发布的成绩仅教师可见。学生只能读取本人的指标和教师明确发送给本人的通知。

教师可设置干预响应时限，记录措施、发送学生通知、确认解决或忽略。系统在预警条件解除时保存最新指标，由教师核实干预效果。AI 教学建议使用去除身份标识的学习指标调用系统模型，供教师审核。

AI 教学建议供教师参考，实际学习时长、完成率、得分率及缺交次数以系统统计结果为准。教师应在发送学习通知前核对建议内容。
