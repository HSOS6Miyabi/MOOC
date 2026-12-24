# 交接说明

## SmartCourse 0.1.30

- 教师试答和学生作答共用文件编辑器。在窄屏上，运行和全屏按钮固定显示，文件列表和中间工具组可分别横向滚动。按 Tab 可从新建按钮依次进入可用操作。
- Java、Kotlin 互答按判题节点公布的运行环境启用。默认不公布混合编译能力。切换语言后，自定义入口名称保持不变。旧答案沿用题目的语言，混合任务只分派给支持指定 JDK 的节点。
- [候选分支 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/51529576131) 覆盖教师试答、学生提交、HTTP 接口、TimescaleDB 与异步判题调度。Windows 测试单独使用只读模板，每个用例启动一台独立虚拟机，沿用宿主机的启动程序，在 AppContainer 中运行候选代码。
- Windows 测试共六项。JDK 21 和 25 的双向调用均输出 42。两组 JDK 21 跨语言 JUnit 测试均按预期报告一次通过和一次失败。测试期间只延长了虚拟机启动时等待 Python 环境检查的时间，编译和运行仍执行原有限额。详见[判题服务说明](../deploy/windows-judge/README.md)。
- 本次沿用现有数据库结构，未新增迁移。

## SmartCourse 0.1.29

- 放映回归采用交接提交 `286df64f`。在 Chromium 中，320 像素触屏和 1440 像素键盘均可在第二页加载失败后重试。退出时焦点回到放映按钮，文档保留第二页。测试还覆盖加载期间的画面、快速切页、撤销访问和更换文档。
- 课程文档测试使用 LibreOffice 将三页演示文稿转换为 PDF，再检查翻页、缩放和第二页搜索。Java 诊断测试通过 JdkHints 调用 javac，覆盖 var、数组范围检索、字符串检索和重载参数错误。
- 教学班专属集合随所属班级管理。头像策略由前端在登录后处理。此次发布沿用已有数据库迁移。
- Java 与 Kotlin 跨语言判题在独立分支验证。普通 Java、Kotlin 运行时的可用状态不代表支持混合编译。
- 发布记录见 [v0.1.29](https://github.com/HSOS6Miyabi/MOOC/releases/tag/v0.1.29)。部署按发布提交对应的 `kenvix/mooc:sha-<完整提交号>` 选择镜像。

## 2026-12-17 代码编辑与教师试运行

Java 编辑器在桌面和移动端的默认高度分别为 560 和 400 像素，AI 助教代码框为 320 像素。拖动底部横条或使用上下方向键调整高度，双击或按回车恢复默认高度。公开类型与文件名不一致时，可在编辑器内修正文件名。

教师试答时，主站 API 直接请求 Java 运行服务。主站与判题 Worker 分别设置 PISTON_URL 和 JAVA_RUNTIME_VERSION。JUnit 题使用教师测试类，标准输入输出题使用入口类。

## 2026-12-17 考核说明与教师试答

作业、实验和考试的说明使用 config.instructions。每题的单行标题为 prompt，Markdown 正文为 description。教师可在列表中选择已保存的考核试答，按考核设置抽题、打乱顺序并计时。试答答案仅保留在当前页面。提交时按已保存的版本计算客观题和 Java 题分数，开放题由教师自行查看。试答不创建正式作答、成绩或监考记录。

## 2026-12-17 部署期间的会话恢复

启动阶段读取会话遇到网络中断或服务暂时不可用时，页面保留原地址，按 1、2、4、8、10 秒的间隔重试，之后每 10 秒重试一次。浏览器恢复联网时立即重新读取会话。仅重试读取操作，登录和业务提交不会自动重发。登录有效期由系统安全设置决定。

## 2026-12-17 助教流式回复与 Markdown

线上 MoeNet 助教使用单次模型调用。系统设置表中 `ai` 的 `assistant_integrity_mode` 为 `prompt` 时，助教通过系统提示词约束作业辅导，不再另行调用模型分类和复核。移除该字段可恢复独立审查。Dify 对话应用仍单独审查。考试限制、会话授权和提问限额继续生效。

正文和推理分开发送，推理默认折叠。实时回复和历史消息共用 Markdown 渲染组件，支持代码块、列表和表格，忽略原始 HTML，外部图片仅显示替代文字。

## 2026-12-17 内容库、文档预览与模型服务

内容库的主要文件、视频和字幕上传区均可拖入文件。拖动内容行可调整顺序，资料集按目录分别排列。保存顺序时，服务端在事务内核对当前集合的有效条目和原顺序。教学班设置面板间距为 16 像素。登录凭据错误时显示“账号或密码错误”。

PPT 转换后的 PDF 与其他 PDF 文档采用连续滚动预览，保留页码、翻页、缩放和搜索。预览器只为当前页面附近的内容创建画布。

线上默认模型为 MoeNet-Best，使用 Chat Completions 和通用兼容格式。请求地址为 `https://openai.moenet.top/v1/chat/completions`。关闭思考时发送 `reasoning_effort=none` 和 `chat_template_kwargs.enable_thinking=false`，其余三档分别发送 `low`、`high`、`max` 并开启思考。推理内容默认折叠。网关要求客户端支持 gzip 等压缩格式。

## 2026-12-17 前端资源加载

前端入口页和浏览器兼容性脚本使用 `Cache-Control: no-store`。页面导航可回退至应用入口，缺失的脚本和 WebAssembly 文件返回 404。应用启动时若模块加载失败，当前标签页在一分钟内最多自动刷新一次。

## 2026-12-17 系统管理员账号

系统管理的“用户与角色”页面可直接创建系统管理员，也可通过用户行的系统角色下拉框授予或撤销系统管理员权限。创建时再次输入登录账号，授权时确认目标账号。用户列表及资料页显示本地登录名，授权确认时可省略 `local:` 前缀。系统记录创建和角色变更操作。授予或撤销管理员权限时，系统撤销该用户的登录会话和接入令牌。

操作说明见 [机构账号管理](INSTITUTION_MANAGEMENT.md)。接口回归测试见 `tests/local_admin_roles.integration.py`，页面测试见 `frontend/tests/system_admin_authorization_e2e.cjs`。

## 2026-12-12 工作区与头像交互

头像裁剪支持滚轮缩放、双指捏合和单指拖动。侧栏账号与手机顶部账号可进入个人中心。工作区随视口宽度伸展，图表网格中的面板保持顶部对齐。Playwright 的 26 项检查及 TypeScript 检查通过，覆盖 1920、2560 像素桌面视口和手机视口。

## 2026-12-12 账号信息排版

侧栏账号区与个人资料摘要的姓名行高为 1.4，账号说明行高为 1.5，两行间距为 4 像素。桌面与手机共通过 34 项检查，覆盖不同头像尺寸、长文本省略和容器溢出。

## 2026-12-12 启动页

启动页使用 `/favicon.svg` 和阶段进度条。浏览器兼容性检查、加载应用和准备教学空间分别对应三个进度位置。加载失败时显示错误说明并隐藏进度条。启动 Vite 后运行 `node frontend/tests/browser_startup_flow_e2e.cjs`，可检查桌面浅色、手机深色和加载失败三种状态。

## 2026-12-12 课程 AI 助教

桌面和手机界面共通过 19 项独立检查。另用独立 PostgreSQL 数据库完成了教师建班、发布答疑和考试、学生通过邀请链接入班、查看答疑、恢复考试、提交答案和查看成绩的浏览器测试。单会话考试中，切换登录会话后需由教师重置作答会话。教师和学生看到的成绩均为 10 分。

在对话顶部切换教学班、查看历史记录或开始新对话。输入框下方可引用所选文字、附加报错和代码。服务提供多个思考强度时，可用滑块或档位按钮选择。桌面端按 Enter 发送，按 Shift + Enter 换行。手机端按回车换行，点击箭头发送。

启动 Vite 后运行 `node frontend/tests/ask_ai_redesign_e2e.cjs`，使用模拟回复检查桌面和手机界面。通过 `SMARTCOURSE_UI_ORIGIN` 指定测试站地址，默认使用 http://localhost:5173。真实课程对话测试位于 `frontend/tests/course_assistant_evaluation.cjs`。

## 2026-12-12 本地开发站

登录入口为 http://localhost:5173/login 和 http://127.0.0.1:5173/login。请在同一地址完成 Passkey 登记和后续登录。Vite 对启动模块的条件请求返回完整 JavaScript 内容。进入 `frontend` 目录后执行 `node --test tests/dev_entry_responses.test.mjs`，可检查模块响应类型和登录页字符编码。

Vite 开发服务器在 HTML 开头写入 UTF-8 字节顺序标记。Playwright 已验证首页和登录页在应用启动前能正确显示中文，启动后可打开登录表单。本机测试地址为 http://localhost:5173/login，API 监听 127.0.0.1:18300，独立 PostgreSQL 实例监听 127.0.0.1:25432。

## 2026-12-12 管理员首次登记 MFA

本地测试站和主站的部署配置均采用 `ADMIN_MFA_REQUIRED=false`。未登记认证方式的管理员可以直接登录。已登记的账号仍须验证。要恢复按站点地址自动选择的策略，请设为 `auto` 并重新启动本地进程或重新创建 API 容器。

管理员应通过 HTTPS 域名登录。内网 IP 的 HTTP 页面会提示切换到 HTTPS，并隐藏登记表单。本机开发可使用回环地址。部署管理员需通过安全渠道单独提供 `MFA_ADMIN_ENROLLMENT_TOKEN`，该密钥至少为 32 字节，且须与 `ADMIN_TOKEN` 不同。首次登记时，填写密钥后即可选择当前可用的认证方式，设备名称可留空。

## 工作目录

所有命令和脚本均以仓库根目录为基准。JavaExpLLM 仅作为只读参考，代码质量审阅、相似度与模型调用均由当前 Rust 服务实现。

## 站点部署（2026-12-11）

访问地址为 `http://192.168.234.198:18300`，主地址 `http://172.25.23.198:18300` 同时可用。来源白名单还包含 `https://sc.nwafu.edu.cn` 和 `https://sc.moenet.top`，供正式域名配置 HTTPS 后使用。`PUBLIC_URL` 继续作为生成链接及 SSO 回调的主地址。

主站目录为 `/home/services/mooc`。API 使用 Compose 项目 `mooc-site`，容器为 `mooc-site-api-1`，配置位于 `.local/site-update/compose.json`，权限为 600。该配置保留环境变量、健康检查、host 网络与 `/home/services/mooc/storage:/data` 绑定，仅增加 `ALLOWED_ORIGINS`；旧容器 `mooc-api-1` 保留并停止。API 镜像为 `kenvix/mooc:sha-9edbb388039c8e179bd1f07095afcbe626f4ce2e`，重启策略为 `unless-stopped`。数据库继续使用既有部署。媒体 Worker 为 `mooc-http-media-worker-1`，镜像为 `kenvix/mooc:sha-2d2e2f027d8d0ef275f0ae24b7db42417a91c763`；配置位于 `.local/remote-media-http/compose.override.json`，权限为 600。Worker 通过 HTTP 访问现有编码节点，并发为总任务 16、视频 8、文档 4、元数据 8，不设置 CPU、内存、进程数或 CPU 亲和性配额。停止信号为 SIGINT，重启策略为 `unless-stopped`。

首屏 HTML、应用加载提示和实际页面采用统一背景变量；颜色缓存可在新标签页中使用。知识问答标题按完整词组换行。部署检查及专项结果见 [站点验证记录](validation/site-startup-origins-2026-12-11.json)。 Worker 的初始化、停止、HTTP 队列及部署结果见 [Worker 验证记录](validation/worker-lifecycle-2026-12-11.json)。

## 当前状态

远程编码支持 HTTP 二进制传输与可选共享存储两种模式。默认由主站 Worker 上传原视频，节点使用本地磁盘编码，再下载并发布结果。HTTP 节点运行 `smartcourse encoder`，无需数据库连接。部署与接口见 [远程编码节点](REMOTE_MEDIA_NODE.md) 和 [HTTP 编码接口](REMOTE_ENCODER_HTTP.md)。HTTP 节点与主站 Worker 已运行，协议 63 项及队列编码 115 项检查通过；8 个并行任务全部完成，4 张 A40 均实际参与 NVENC 编码。节点资源更新与重启后能力稳定，Docker 开机启用。

学习记录串行提交与重试、断点位置保护及安全考试访问状态 SSE 已通过 CI run #361 的单元、HTTP、浏览器和容量测试。200 个实时连接均收到启用与解除通知，200 名学生成功完成考试。

2026-12-05 大规模验证：常规 CI 包含 200 人与 500 人考试容量测试；学习统计采用服务端汇总模式，千人规模学习统计、批量预警和代码相似度专项通过。上传会话支持独立临时目录恢复与清理，S3 支持分片清单分页。详细实现与实测记录见 [实施台账](IMPLEMENTATION.md) 和 [测试记录](TESTING.md)。

CI run #361 已验证统一文件存储接口、独立浏览器编码工作页、全站 AI 助教入口和教学班选择、正式判题学生端 SSE、服务器编码器可用性以及六种浏览器配置下的三角色主要流程。

[CI run #398](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733)（提交 `4f8849f6aee7cc72b5f0666302282dd83ef3fcf0`）的 13 项任务全部成功：三角色完整流程通过 117 项断言，媒体专项通过 20 项断言，六种浏览器配置通过兼容性检查，补充界面专项通过 112 项检查。归档 320 张截图和 175 份布局记录，页面宽度检查全部通过。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。

[真实模型专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380) 使用 Ollama 和实际下载的 Qwen 2.5 7B Instruct Q4_K_M 模型，11 项应用集成检查通过，覆盖课程概念解释与引用、完整作业解答拒绝、代码审阅分值范围与调用次数、教师主动应用评分、教师教案生成及学情建议生成。模型报告仅供教师审核。[模型测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380/artifacts/15861965579)。

当前登记 47 项需求，其中 45 项已记录为通过专项测试。R19 的附件完整流程及 R22 的 WSL2 Ubuntu2 仍待验证。CAS/LDAP 已通过独立实际服务器测试，移动端已通过对应尺寸浏览器测试。

R27 已通过实际 Dify 服务及实际模型联合测试；R28 已通过实际模型与学情指标一致性专项测试。验证记录见 REQUIREMENTS.md 和 TESTING.md。

## 配置清单

教师在教学班设置中连接 `DIFY_ALLOWED_BASE_URLS` 批准的 Dify 服务。教师工作台、建设指标与智慧学情位于教学班页面；系统管理包含运行概览、角色、会话、教学班、模型配置、任务和日志。

根目录 `.env.example` 是部署配置入口。除既有数据库、存储、公开地址、管理员密钥、媒体工具、CAS/LDAP、AI、Piston/Java、TLS 和远程判题配置外，当前还包括：

- `IDENTITY_SYNC_MODE=refresh|fill_missing|preserve`。
- `IMAGE_CONCURRENCY`、`VIDEO_CONCURRENCY`、`DOCUMENT_CONCURRENCY`、`MEDIA_METADATA_CONCURRENCY`。
- `JUDGE_CONCURRENCY`、`QUALITY_CONCURRENCY`、`SIMILARITY_CONCURRENCY`。
- `AI_MODEL_CONCURRENCY`、`AI_TIMEOUT_SECONDS`、`ASSISTANT_MODEL_PRIORITY`、`QUALITY_MODEL_PRIORITY`。
- 模型地址、模型名、API 密钥、AI 请求超时、助教每分钟额度和代码审阅单任务调用额度可由系统管理员在页面中持久配置；对应环境变量作为初始值与回退值。
- `ASSISTANT_CONCURRENCY`、`ASSISTANT_RATE_LIMIT_PER_MINUTE`、`ASSISTANT_PROMPT_PREFIX`。
- `QUALITY_PROMPT_PREFIX`、`QUALITY_MAX_CALLS_PER_JOB`、`NGINX_PORT`。

详细含义见 CONFIGURATION.md；Nginx/Caddy、独立判题节点、GPU、备份恢复见 DEPLOYMENT.md。

## 验证要求

`tests/real_identity_integration.py` 在 CI 中启动 Apereo CAS 与 OpenLDAP 独立实际服务器，执行真实登录及目录查询流程。认证专项已通过 40 项检查，并作为 `Full validation` 的必需任务。

[CI run #398](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733)（提交 `4f8849f6aee7cc72b5f0666302282dd83ef3fcf0`）的 13 项任务全部成功：三角色完整流程通过 117 项断言，媒体专项通过 20 项断言，六种浏览器配置通过兼容性检查，补充界面专项通过 112 项检查。归档 320 张截图和 175 份布局记录，页面宽度检查全部通过。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。 200 名学生全部完成考试，200 个访问状态 SSE 连接全部收到启用和解除通知，HTTP 和传输错误均为 0。普通接口、集中登录、开始考试、保存答案、提交作答的 P95 分别为 3.88、136.00、93.94、87.44、102.56 ms。 学生、教师与 AI 助教的代码输入统一使用公共 CodeEditor，多文件使用 JavaFileWorkspace。后续改动按受影响范围重新测试。

当前仍有以下独立待测试工作：


- 附件完整流程：依据 R19 的测试入口完成三级大小限制、AVIF、上传进度和回收的专项验证。
- WSL2 Ubuntu2：在带 `self-hosted, Windows, X64, wsl2` 标签的 Runner 上运行 `.github/workflows/wsl2-integration.yml`，完成 cgroup v2、生产 Compose/Nginx、媒体 Worker 和备份恢复检查。

## 构建缓存

浏览器 FFmpeg 运行时与固定源码位于 Release `build-cache-ffmpeg-wasm-4519c1d`；Piston Java 21/JUnit 基础镜像与固定源码位于 Release `build-cache-piston-java21-v1`。日常 CI 校验并恢复固定产物，Piston 镜像随后使用当前仓库的 Java 运行包构建。需要显式重建时分别使用 `deploy/wasm/Build.ps1 -Rebuild` 和 `deploy/piston/Get-Image.ps1 -Rebuild`。

GitHub Actions 复用 Cargo、pnpm、Playwright、Docker Buildx 和 Release 下载缓存。后端使用 Rust 源码与工具链哈希复用已测试二进制，前端按源码哈希复用 `dist`、按锁文件复用 `node_modules`；生产 Docker 构建不再把 `frontend/tests` 纳入前端构建层。下游任务从精确缓存键恢复后端/前端成品，取消大体积 `smartcourse-debug` 与 `frontend-dist` artifact 上传/下载。CI run #334 曾完成热缓存性能验证：构建任务约 22 秒，相比 run #320 的约 272 秒缩短约 92%；完整工作流约 344 秒，相比约 513 秒缩短约 33%。CI run #361 继续复用源码哈希缓存、前端构建缓存及固定 Release 运行时，并完成全部业务完整流程。

## 代码入口

- `backend/src/api.rs`、`backend/src/auth.rs`：接口组合、写请求来源、安全考试访问限制及访问状态 SSE。
- `backend/src/content.rs`：共享集合、课程/资料、分层资料目录、修订。
- `backend/src/storage.rs`：统一文件存储接口、相对存储键校验及媒体工具本地路径解析。
- `backend/src/assets.rs`、`media.rs`：上传、AVIF、Office、视频处理及媒体任务。
- `backend/src/assessment.rs`：题目、作答、提交、成绩和安全考试名单。
- `backend/src/judging.rs`、`quality.rs`、`similarity.rs`：Java 执行、质量审阅、教师计分权重和相似位置。
- `backend/src/assistant.rs`、`llm.rs`、`settings.rs`：AI 助教、带位置的资料引用、模型接口与管理员持久模型配置。
- `backend/src/worker.rs`：任务领取、租约、心跳、恢复和分类并发控制。
- `backend/src/learning.rs`、`frontend/src/screens/Statistics.tsx`：学习记录、参与/完成统计及集合、课程、学生和时间筛选。
- `frontend/src/main.tsx`：React Router、TanStack Query、应用入口及安全考试状态同步。
- `frontend/src/lib/learningEvents.ts`、`frontend/src/components/LearningContent.tsx`：学习事件提交队列、重试、有效学习记录及播放进度恢复。
- `frontend/encoding.html`、`frontend/src/encoding-workspace.ts`、`frontend/src/lib/browserEncodingClient.ts`：独立浏览器视频编码工作页与消息通信。
- `frontend/src/screens`、`frontend/src/components`：业务页面、公共组件和编辑器。
- `docs/API.md`：接口示例；登录后 `/api/v1/openapi.json`：接口目录。
- `backend/src/dify.rs`、`insights.rs`：教学班 Dify 接入、学情计算与预警干预。
- `backend/src/teaching.rs`、`construction.rs`、`administration.rs`：教师工作台、课程建设指标与系统管理。
- `tests/real_model_integration.py`：独立实际模型服务集成测试。

## 助教历史会话与课程知识库

数据库迁移：`20261205011200_assistant_knowledge.sql`。历史会话列表与管理使用 `/assistant/conversations`，课程知识库页面位于教学班的“课程知识库”标签。现有 Dify 连接设置继续使用同一教学班配置。问答应由教师审核发布，实际课程的至少 20 条高频问答需要根据课程内容建设。

新增 API、实现及验证入口见 API 文档、功能实施记录及测试记录。
