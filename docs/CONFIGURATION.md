# 配置说明

首次部署通过环境变量设置基础设施参数。部署完成后，系统管理员在“系统管理”中的“AI 服务”、“运行配置”和“文件存储”页面维护日常业务设置。不得将实际密钥提交到版本控制。

## HTTP 远程编码

主站 Worker 配置 `REMOTE_ENCODER_URL` 和 `REMOTE_ENCODER_TOKEN` 后，通过 HTTP 二进制流传输视频。未配置节点地址时保留本机或共享存储处理方式。详细接口见 [HTTP 编码接口](REMOTE_ENCODER_HTTP.md)。

| 变量 | 默认值与用途 |
| --- | --- |
| REMOTE_ENCODER_URL | 编码服务地址，仅主站 Worker 使用 |
| REMOTE_ENCODER_TOKEN | 与节点 ENCODER_TOKEN 相同，至少 32 字符 |
| REMOTE_ENCODER_STORAGE_PATH | Docker 宿主机上的节点本地临时目录 |
| ENCODER_TOKEN | 独立编码进程的 Bearer 令牌 |
| ENCODER_STORAGE_PATH | 编码进程临时目录，Compose 中为 /data |
| ENCODER_BIND_ADDRESS | 0.0.0.0:18330 |
| ENCODER_LISTEN_IP / ENCODER_PORT | Docker 绑定地址与端口，默认 0.0.0.0 / 18330 |
| ENCODER_CONCURRENCY | 同时编码 8 项 |
| ENCODER_QUEUE_CAPACITY | 最多接收 64 项，包含尚未释放的结果 |
| ENCODER_MAX_UPLOAD_MIB | 上传上限 8192 MiB |
| ENCODER_IDLE_TIMEOUT_SECONDS | 调用方停止传输或查询 120 秒后取消任务 |
| ENCODER_JOB_TTL_SECONDS | 任务最长保留 10800 秒 |
| NVIDIA_DRIVER_LIBRARY_PATH / NVIDIA_DRIVER_VERSION | 显式驱动库挂载模式的宿主机目录和驱动版本 |
| NVIDIA_DECODE_LIBRARY_PATH | 显式驱动库挂载模式的 NVCUVID 完整文件路径 |


## Web 配置入口

| 分类 | 可配置内容 |
| --- | --- |
| AI 服务 | OpenAI 兼容服务地址、模型、密钥、超时、助教请求频率及代码审阅调用额度 |
| 运行配置 / 身份认证 | CAS 服务、票据验证路径及资料映射；独立 CAS 认证源的新增、编辑、启用、停用和连接检查；LDAP 服务、查询根目录、查询账号及密码、属性映射、连接加密与资料同步策略 |
| 运行配置 / 外部服务 | Dify API 许可地址、对话超时、Piston 判题服务地址及 Java 21 版本 |
| 运行配置 / AI 策略 | 模型与助教请求并发、请求优先级、机构教学与审阅提示词 |
| 运行配置 / 任务与并发 | Worker、图片、视频、文档、媒体信息、Java 判题、代码审阅及相似度任务的并发数和文档转换超时 |
| 运行配置 / 资源保留 | 未关联资源宽限时间、回收站自动清理期限、未完成上传保留期限 |
| 运行配置 / 基础部署 | 查看公开访问地址及部署参数说明 |
| 文件存储 | S3 兼容提供商、凭据、连接测试、直接上传与读取、默认存储位置 |

运行配置及 AI 服务设置存入 PostgreSQL 的 `system_settings` 表。对象存储配置独立保存。配置项可以恢复至部署环境或程序默认值；清空已保存的外部服务地址可停用对应接入，清除密钥可覆盖部署环境中的密钥。密码与 API 密钥不通过读取接口返回，操作日志仅记录修改的配置项。保存身份配置后，未完成的 CAS 登录需重新开始；应急管理员入口始终可用。连接测试使用已保存的设置。

API 在处理新请求时读取最新设置；Worker 在下一轮调度与清理时使用新值。已执行的任务不会因并发限制降低而被强制终止。未保存的配置项保留各进程自己的环境变量默认值；对于分布式判题节点，统一保存 Piston 地址前须确认所有相关节点均可访问。Worker 的服务地址检测存在短暂的刷新间隔。

数据库连接、应急管理员密钥、存储目录、公开访问地址、监听地址、代理、HTTPS、节点角色、可执行程序路径、容器镜像、GPU 设备及进程日志级别继续由部署人员配置。教师在教学班页面管理课程内容、成员、开放时间、作业与考试、AI 助教、Dify 知识库、评价、预警与干预规则等教学业务。

## 样例环境文件

仓库根目录的 `.env.example` 列出应用、媒体 Worker、CAS/LDAP、AI、Java 判题和可选 TLS/远程判题配置。复制为部署环境文件后，必须填写 `ADMIN_TOKEN`；生产环境还应替换数据库密码及域名。模型密钥、机构身份服务地址等日常配置可在首次登录后通过 Web 界面填写。空的可选项表示停用对应外部服务，不应把真实密钥写回仓库。

## 基础服务

| 变量 | 用途 |
| --- | --- |
| DATABASE_URL | 已启用 TimescaleDB（≥ 2.29.1 稳定版）的数据库连接地址，仍使用 PostgreSQL 协议 |
| STORAGE_PATH | 本地文件存储和媒体处理临时目录 |
| PUBLIC_URL | 浏览器访问地址，包含协议和端口 |
| BIND_ADDRESS | 后端监听地址，开发使用 127.0.0.1:18300 |
| ALLOWED_ORIGINS | 额外可信站点来源，多个 HTTP/HTTPS 地址以逗号分隔；自动包含 PUBLIC_URL，仅接受不含路径、查询、片段、用户信息或通配符的站点地址 |
| ADMIN_TOKEN | 至少 32 个字符的应急管理员密钥 |
| RUST_LOG | Rust 日志级别 |

Windows 开发连接 WSL2 PostgreSQL 时使用 127.0.0.1:15432。PUBLIC_URL 必须与浏览器使用的源地址一致，例如 http://localhost:5173。

## 文件存储

在系统管理 → 文件存储中添加和测试 S3 兼容服务，按需启用浏览器直接上传及读取，并选择新文件的默认存储提供商。无需设置 S3 环境变量。详见 [对象存储配置](OBJECT_STORAGE.md)。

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

默认资料字段为 displayName、cn、mail、employeeNumber、departmentNumber、telephoneNumber。可以使用 LDAP_DISPLAY_NAME_ATTRIBUTE、LDAP_EMAIL_ATTRIBUTE、LDAP_STUDENT_NO_ATTRIBUTE、LDAP_DEPARTMENT_ATTRIBUTE、LDAP_PHONE_ATTRIBUTE 指定对应目录属性。

## CAS

| 变量 | 用途 |
| --- | --- |
| CAS_URL | CAS 服务根地址 |
| CAS_VALIDATION_PATH | 票据验证路径，默认 p3/serviceValidate；CAS 1 可配置 validate，CAS 2 可配置 serviceValidate |

CAS 应注册 PUBLIC_URL 下的 /api/v1/auth/cas/callback 服务地址，并兼容 state 查询参数。登录流程记录一次性状态，有效期 5 分钟；票据由后端向配置的 CAS 验证。

CAS 资料映射使用 CAS_DISPLAY_NAME_ATTRIBUTE、CAS_EMAIL_ATTRIBUTE、CAS_STUDENT_NO_ATTRIBUTE、CAS_DEPARTMENT_ATTRIBUTE、CAS_PHONE_ATTRIBUTE，默认属性名与 LDAP 一致。优先保留 CAS 已提供的资料，LDAP 补充缺失项。LDAP 查询暂时不可用时保留本站既有资料。

传统 CAS 入口和 LDAP 使用相同的机构账号标识。独立 CAS 认证源使用各自的账号命名空间。本站 admin 名称保留给应急管理员。IDENTITY_SYNC_MODE 默认 refresh；机构需要保留本站人工维护资料时可选 fill_missing 或 preserve。个人资料中用户或管理员手动保存的字段不受机构资料自动同步影响。生产部署前应使用目标目录与 CAS 完成实际接入验证。

### 独立 CAS 认证源

在“系统管理 / 运行配置 / 身份认证 / 独立 CAS 认证源”新增认证源，填写名称、稳定标识、服务根地址、CAS 协议和可选的资料属性映射。确认修改后，点击“保存运行配置”。登录页面显示所有启用的认证源。每个认证源使用独立账号标识 `cas:<id>:<principal>`；已使用的标识应保持稳定，不应分配给其他机构。停用认证源不删除账号或教学资料。

Casdoor 服务根地址使用 `https://认证服务域名/cas/组织标识/应用标识`，应用的许可回调地址为 `PUBLIC_URL/api/v1/auth/cas/callback/<id>`；具体地址可从认证源编辑界面复制。支持 CAS 1.0、2.0、3.0，并识别 Casdoor 的嵌套自定义属性。连接检查用于检查登录地址是否可访问，实际账号登录用于验证认证流程。

部署环境可使用 `CAS_SOURCES_JSON` 提供初始列表，例如：

```json
[{"id":"school","label":"学校统一认证","url":"https://id.example.org/cas/school/mooc","enabled":true,"validation_path":"p3/serviceValidate","attributes":{"employeeNumber":"studentId"}}]
```

LDAP 仍使用一套目录连接配置。传统 CAS 入口在 CAS 单点登录分类维护，回调地址不带认证源标识。所有身份认证配置使用同一运行配置存储，保存后优先于部署环境。传统 CAS 入口与独立认证源分别检查配置有效性，其中一类配置无效时，另一类有效认证源仍可使用。

## 媒体 Worker

通过 `smartcourse worker` 运行，使用与 API 相同的 DATABASE_URL 和 STORAGE_PATH。Linux 镜像包含 LibreOffice、FFmpeg 和中文字体。WORKER_CONCURRENCY 默认为 2，可配置为 1 至 16。FFMPEG_PATH、FFPROBE_PATH、LIBREOFFICE_PATH 可指定可执行程序位置。

图片上传使用 IMAGE_CONCURRENCY 独立限制并发，默认 2。媒体 Worker 分别使用 VIDEO_CONCURRENCY、DOCUMENT_CONCURRENCY 和 MEDIA_METADATA_CONCURRENCY 限制视频编码、Office 转换与媒体信息读取，默认值分别为 1、1、2。DOCUMENT_TIMEOUT_SECONDS 默认 120 秒，可配置为 5 至 600 秒。超时或取消时终止本次转换的子进程组。Worker 根据实际文档、视频信息和编码器能力领取任务，CPU 节点不会领取要求 GPU 编码器的任务。

未关联上传默认在 24 小时后进入回收站，可通过 `ORPHAN_ASSET_GRACE_HOURS` 调整。管理员在“系统管理 / 运行配置 / 资源保留”设置 `ASSET_RECYCLE_DAYS`，默认 90 天，可设置 1 至 3650 天。该期限适用于课程、资料、评论、作业考试、题库、问答、备课草稿、AI 会话及无引用附件；部署环境或数据库中已有的显式配置仍然有效。修改期限后，媒体 Worker 在后续清理时重新计算既有回收站记录的到期时间。缩短期限可能导致既有内容立即到期，请先确认备份。未完成的分片上传按 `UPLOAD_SESSION_RETENTION_HOURS` 清理，默认 24 小时。手动恢复文件后重新获得上传关联宽限时间。

Compose 应用配置位于 compose.app.yaml，与 compose.yaml 合并使用。必须设置 POSTGRES_PASSWORD 和 ADMIN_TOKEN，PUBLIC_URL 应与浏览器地址完全一致，包括协议、主机名及端口。默认配置仅向本机发布 API 端口。 使用 Nginx 前置代理时合并 compose.nginx.yaml，NGINX_PORT 默认 18080。

TITAN RTX 需要在实际服务器配置 NVIDIA 驱动与容器 GPU 访问。Worker 会报告可见的编码能力；GPU 尚未接入时使用 VP9 CPU 编码。

## AI 助教

系统管理员可在“系统管理”页面配置 OpenAI 兼容的服务地址、模型名称、API 密钥、请求超时、每名学生每分钟助教问题数和单次代码审阅模型调用上限。配置持久保存在服务器数据库中，API 密钥不会通过读取接口或前端页面返回。管理员保存的值优先于部署环境变量；未设置的项目使用 AI_BASE_URL、AI_MODEL、AI_API_KEY、AI_TIMEOUT_SECONDS、ASSISTANT_RATE_LIMIT_PER_MINUTE 和 QUALITY_MAX_CALLS_PER_JOB 作为初始值与回退值。AI_BASE_URL 包含 API 前缀，例如 https://provider.example/v1。AI_API_PROTOCOL 可选 chat_completions（默认）或 responses；服务端分别在地址后添加 /chat/completions 或 /responses。AI_REASONING_STYLE 可选 auto（默认）、compatible、openai、deepseek、dashscope 或 legacy；自动模式根据模型名称与服务地址选择参数格式。对于不接受推理扩展参数的模型，可选 legacy。独立模型服务可在模型管理页面设置协议和推理参数格式。供应商须兼容 JSON 对象响应模式。

AI_MODEL_CONCURRENCY 控制单个进程同时发往模型服务的请求数，默认 4。共享 Rust 模型客户端对等待中的模型请求按优先级调度，数值较大的请求先执行，同优先级保持先来先处理。ASSISTANT_MODEL_PRIORITY 默认 20，QUALITY_MODEL_PRIORITY 默认 10。ASSISTANT_CONCURRENCY 控制同时处理的助教消息数，默认 4。ASSISTANT_PROMPT_PREFIX 可以追加机构教学提示词，固定的学术诚信规则始终保留。并发数、模型调用优先级和机构提示词在“运行配置 / AI 策略”中设置，保存后优先于环境变量。

助教只读取提问者有权访问的已发布内容和自己的最近对话，不读取标准答案、隐藏测试、其他学生作答或教师专用报告。对话指定课程时读取该课程；只指定教学班时按问题检索已开放的课程正文、文档文本和字幕，并在响应中返回资料出处。请求经过提问分类、提示生成和输出检查；代做、多轮拼接和提示词注入请求会在生成前或输出后拦截。学生在考试作答期间无法调用。

开发前端可通过 SMARTCOURSE_API_TARGET 指定代理目标，默认 http://127.0.0.1:18300。单独测试服务的 PUBLIC_URL 应与浏览器来源一致。

## 判题与静态审阅 Worker

WORKER_ROLE=judge 时执行 Java 运行与判题、代码质量审阅和相似度任务。PISTON_URL 指向 Piston 服务；使用 `compose.judge-worker.yaml` 与 `compose.judge.yaml` 时，PISTON_URL 为空会默认使用同一 Compose 网络中的 `http://piston:2000`。直接在开发宿主机运行 Judge Worker 时，应显式设置为本机映射地址，例如 `http://127.0.0.1:18320`。JAVA_RUNTIME_VERSION 默认 21.0.0，可通过“运行配置 / 外部服务”或部署环境配置。JUDGE_CONCURRENCY 控制 Java 运行与判题并发，默认 4；QUALITY_CONCURRENCY 控制代码质量审阅并发，默认 2；SIMILARITY_CONCURRENCY 控制相似度分析并发，默认 1。这些限制在数据库任务领取阶段统一执行，多 Worker 实例共同遵守。运行环境配置见 JAVA_RUNTIME.md。

质量审阅沿用 AI_BASE_URL、AI_MODEL、AI_API_KEY。QUALITY_PROMPT_PREFIX 可设置机构附加审阅提示词，系统固定的静态审阅、安全约束和评分格式要求始终保留。QUALITY_MAX_CALLS_PER_JOB 设置单个审阅任务最多可调用模型的次数，默认 20，可配置为 1 至 40；教师提交任务时可指定不超过该服务器上限且不少于审阅轮次的单任务额度。QUALITY_MODEL_PRIORITY 设置质量审阅模型调用优先级，默认 10。rounds 可选 1、3、5，默认 1；三轮或五轮时取总分中位数。首次请求优先要求结构化 JSON 结果，服务返回文本时兼容末行分数解析。格式无效时最多追加一次纠正请求，纠正结果仍无效则任务直接失败；模型服务网络错误由持久任务机制最多执行三次。分项满分合计为 100。代码文本上限 256 KiB。报告记录实际模型调用次数、额度和优先级，默认只供教师参考；教师可以显式选择 0% 至 100% 权重，将质量分与当前功能判题分合并。本系统保存原功能判题分、质量分、权重和报告编号，便于后续重新计算。

相似度在后台比较每位学生最近提交的 Java 代码，使用去除注释并归一化标识符后的七个 token 连续序列，排除题目初始代码序列。默认 Jaccard 阈值为 0.75，可配置为 0.3 至 1。少于 50 个 token 或有效序列不足的代码不参与比较。报告最多展示 1000 组结果，同时给出双方相似代码行范围和达到阈值的总数；相似度结果默认不自动扣分。

## Dify 教学班接入

管理员在“运行配置 / 外部服务”设置 Dify 许可地址，每行填写一个以 `/v1` 结尾的 Dify API 地址。部署变量 `DIFY_ALLOWED_BASE_URLS` 可提供逗号分隔的初始配置。例如 `https://dify.example.edu/v1,http://dify-api:5001/v1`。Docker Compose 会把该配置传给 API 服务。自托管 Dify 需要确保 MOOC API 容器能访问对应地址。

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

## 站点与品牌

在系统管理 → 运行配置 → 站点与品牌中设置站点名称、移动端简称、浏览器标题、介绍、登录页和首页文案、工作区名称及宣传语、页脚、MCP 和 OpenAPI 展示名称及介绍。Logo 与浏览器图标独立上传，浏览器分别将 Logo 和图标缩放至最长边 512 和 128 像素，编码为不超过 512 KiB 的 AVIF。服务器验证格式、尺寸和大小。留空的自定义图标使用内置图标；可选文案留空时隐藏或使用字段说明中的默认名称。保存配置无需重新构建或重启服务。

登录页主色与登录区域背景颜色可在“站点与品牌 / 登录页面”中设置。颜色采用 `#RRGGBB` 格式，留空使用默认值。登录背景使用深色，并与浅色文字保持至少 4.5:1 的对比度。

在“身份认证 / 登录按钮外观”中选择默认 CAS、独立 CAS、OIDC、OAuth 2.0 或 SAML 认证源，分别设置按钮显示名称、机构 Logo、背景颜色和文字颜色。上传的图片在浏览器中转换为最长边 512 像素、不超过 64 KiB 的 AVIF，支持 SVG 等浏览器可解码的原始图片。实时预览显示实际登录按钮样式及文字对比度；文字与背景的对比度须至少为 4.5:1。点击“恢复默认样式”并保存可清除该认证源的自定义外观。停用认证源仍保留配置，只有启用的认证源会在公开登录页面显示。外观配置与认证参数独立保存，不会修改认证源标识、登录地址或认证版本。

品牌配置与其他运行配置共同存储在 PostgreSQL 的 system_settings 中，随数据库备份和恢复。只有系统管理员可以修改。公开接口 `GET /api/v1/auth/branding` 和 `GET /api/v1/auth/branding/{kind}` 仅返回品牌资料和对应图片，未公开认证、模型或存储配置。配置项以 SITE_ 开头；默认可使用部署环境变量，已保存的数据库配置优先。

## 多因素认证与 Passkey

`ADMIN_MFA_REQUIRED` 默认为 `auto`，使用非回环地址时强制管理员和受委托的管理人员完成多因素认证。设为 `true` 时所有部署均强制认证，设为 `false` 时取消强制登记，教师执行敏感管理操作时也不再需要首次登记。已登记认证方式的账号仍须完成验证。修改后需重新创建 API 容器。

请将 `PUBLIC_URL` 设为实际使用的 HTTPS 地址。管理员首次登记时需填写部署管理员单独提供的 `MFA_ADMIN_ENROLLMENT_TOKEN`，长度至少为 32 字节，且须与 `ADMIN_TOKEN` 不同。`MFA_TOTP_KEY` 是经 Base64 编码的 32 字节密钥，用于加密动态验证码密钥。请加密备份，并确保各节点和重启前后的配置一致。未配置时仍可登记 Passkey。

CAS、LDAP 或管理员密钥完成首次身份验证后，已登记认证方式的账号须通过 Passkey（WebAuthn 用户验证）、TOTP 动态验证码或一次性恢复码。完成验证后进入教学空间。管理员的所有写操作要求最近 10 分钟内完成多因素认证。正式部署环境中的教师在创建教学班、管理成员与邀请、转让或共享资源、修改考试安全设置及成绩等重要操作时，同样需要近期认证；首次执行此类操作时可以登记认证方式。未登记认证方式的教师可使用外部接入令牌执行普通授权操作，但不能通过令牌执行需要多因素认证的管理操作；已启用多因素认证的账号不签发或使用外部接入令牌。个人资料的账号安全区域可登记备用认证方式和生成恢复码。恢复码仅展示一次，不可重复使用；至少保留一种认证方式。

遗失全部认证方式时，可由有权操作部署环境的管理员执行 smartcourse mfa-reset <username>。该命令撤销指定账号的认证方式、恢复码、会话和接入令牌；管理员重新登录时仍须重新登记。请核实账号身份并记录恢复操作。Compose 环境可执行 docker compose exec api smartcourse mfa-reset <username>。

多因素认证与系统安全管理策略共同生效。认证成功后保留原会话的设备编号、登录方式及到期时间；维护模式继续限制业务访问。登录日志分别记录首次认证及后续 Passkey、动态验证码和恢复码验证结果，记录中不包含认证密钥或验证码。

## 备份管理接入

`MAINTENANCE_API_TOKEN` 为 API 与维护服务共用的独立接入令牌（至少 32 个字母、数字、下划线或连字符），仅配置在服务端。维护控制台使用独立的 `MAINTENANCE_PASSWORD`。两者不得相同。`MAINTENANCE_INTERNAL_URL` 指定主站 API 到维护服务的内部根地址（同一 Compose 项目默认为 `http://maintenance:18310`），`MAINTENANCE_URL` 指定管理员浏览器可访问的独立控制台地址。未配置接入令牌时仍可单独运行维护控制台。定时数据库备份计划在主站及独立控制台均可设置，随维护目录保存，详见 [部署与恢复](DEPLOYMENT.md)。

### 模型思考强度与推理内容

课程助教、教学草稿、代码质量审阅、学情分析与模型连接测试均可选择关闭、低、高或极高思考强度。请求使用 `reasoning_effort`，依次取值 `off`、`low`、`high`、`xhigh`；DeepSeek 的极高强度转换为 `max`。已识别的模型根据接口支持情况提供可用档位。未识别的自动配置服务在关闭档位下沿用常规请求参数；明确支持标准推理参数的服务可设置 compatible。始终思考的模型默认使用最低可用档位。Qwen3.8 系列的高强度对应服务的 medium，极高对应 xhigh；旧版百炼混合思考模型可使用 thinking_budget。支持 Responses API 推理摘要的 OpenAI 模型会返回摘要；兼容服务可返回独立推理文本。页面默认折叠推理内容，正文、结构化数据、草稿导出与成绩计算独立处理。助教仅在学术诚信审查通过后展示适合学生阅读的推理内容。Dify 对话应用可定义 `reasoning_effort` 输入变量，并在课程 Dify 固定输入中配置同名字段，由应用自身将该变量转换为所用模型的思考参数。

## 考勤配置

管理员可在运行配置中设置动态码轮换周期、地理范围及定位精度限制。各配置项的默认值、允许范围和作用详见 [教学班考勤](ATTENDANCE.md)。


### 多个站点地址

`PUBLIC_URL` 指定对外生成链接与 SSO 回调的主地址。`ALLOWED_ORIGINS` 增加其他可访问本站的来源，例如：

```dotenv
ALLOWED_ORIGINS=http://192.168.234.198:18300,https://sc.nwafu.edu.cn,https://sc.moenet.top
```

来源检查严格区分协议、主机和端口。请求中的 `Origin` 必须与配置中的某个来源完全相同；来源白名单在服务启动时解析。DNS、反向代理和 HTTPS 证书另行配置。反向代理应保留浏览器使用的 `Host`，以便为不含 `Origin` 的读取请求选择站点地址。通过内部代理读取 MFA 状态时，如果无法从 `Host` 识别站点，使用主地址；写入请求仍须提供可信 `Origin`。会话 Cookie 根据当前可信请求地址设置 `Secure`。多因素认证继续要求 HTTPS 或本机开发地址，Passkey 在当前访问域名下登记和验证；不同域名需要分别登记。

从其他站点地址发起 CAS、OIDC、SAML 或 OAuth 2.0 登录时，先跳转到 `PUBLIC_URL`，再建立登录状态和回调，以保持认证服务登记的回调地址一致。
