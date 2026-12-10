# 功能实施记录

CI run #372 已验证统一文件存储接口、独立浏览器编码工作页、全站助教入口、正式判题 SSE、服务器编码器能力及六种浏览器配置下的主要教学流程。

[CI run #398](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733)（提交 `4f8849f6aee7cc72b5f0666302282dd83ef3fcf0`）的 13 项任务全部成功：三角色完整流程通过 117 项断言，媒体专项通过 20 项断言，六种浏览器配置通过兼容性检查，补充界面专项通过 112 项检查。归档 320 张截图和 175 份布局记录，页面宽度检查全部通过。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。

[真实模型专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380) 使用 Ollama 和实际下载的 Qwen 2.5 7B Instruct Q4_K_M 模型，11 项应用集成检查通过，覆盖课程概念解释与引用、完整作业解答拒绝、代码审阅分值范围与调用次数、教师主动应用评分、教师教案生成及学情建议生成。模型报告仅供教师审核。[模型测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380/artifacts/15861965579)。

当前登记 47 项需求，其中 44 项已记录为通过专项测试。R09 的 HTTP 远程编码与真实 NVIDIA NVENC、R19 的附件完整流程及 R22 的 WSL2 Ubuntu2 仍待验证。CAS/LDAP 已通过独立实际认证服务测试，移动端已通过对应尺寸的浏览器测试。

| 编号 | 功能 | 当前状态 | 当前验证入口 |
| --- | --- | --- | --- |
| R01 | 教学班创建、设置、成员、协作教师、同一账号跨班角色及班间隔离 | 已验证（CI run #398） | tests/classroom_identity_http.ps1、动态三角色 UI |
| R02 | CAS、LDAP 登录、统一身份、属性映射、CAS 邀请返回地址、两种登录下统一安全考试限制与 refresh/fill_missing/preserve 同步策略 | 已验证（CI run #398；Apereo CAS 和 OpenLDAP 实际服务） | tests/real_identity_integration.py、tests/classroom_identity_http.ps1、tests/identity_sync_modes.ps1、[认证专项报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47354677270/artifacts/15852261178) |
| R03 | 跨班共享资料集、分层资料目录、开放时间与下载权限 | 已验证（CI run #398） | tests/learning_content_http.ps1、动态 UI |
| R04 | 跨班共享课程集、章节、顺序、修订与同步 | 已验证（CI run #398） | tests/learning_content_http.ps1、动态 UI |
| R05 | 视频播放、倍速、字幕、续播、Office/PDF/XLSX 翻页、缩放、搜索与工作表预览 | 已验证（CI run #398） | 媒体 Worker、浏览器媒体、动态 UI |
| R06 | Markdown 正文与可选视频/文档、纯正文课程 | 已验证（CI run #398） | 动态 UI、内容 HTTP |
| R07 | 资料在线查看、目录组织、搜索与管理 | 已验证（CI run #398） | 内容 HTTP、PDF.js/Office 浏览器流程 |
| R08 | 班级、课程和资料讨论，楼层回复、引用、编辑、图片、恢复及共享课程跨班讨论隔离 | 已验证（CI run #398） | tests/learning_content_http.ps1、动态 UI |
| R09 | 独立浏览器编码工作页、浏览器/服务器编码、HTTP 二进制远程编码、可选共享存储、编码参数、试编码对照、任务日志、结果版本选择、兼容文件 | 待测试（HTTP 远程编码与真实 NVIDIA H.264/HEVC NVENC；既有 CPU 和浏览器编码已通过 CI run #398） | 浏览器媒体、媒体 Worker；真实 NVIDIA H.264/HEVC NVENC 仍需硬件流程 |
| R10 | 学习事件串行提交、相同编号重试、断点位置保护、学习进度、有效时长、完成条件、参与人数、完成率、近期活跃度、未完成名单，以及按集合/课程/学生/时间筛选和导出 | 已验证（CI run #398） | frontend/tests/learning_events.test.mjs、tests/learning_content_http.ps1、动态统计 UI |
| R11 | 多班成员、邀请链接、登录后直接入班、有效期、人数限制与审批 | 已验证（CI run #398） | tests/classroom_identity_http.ps1、动态 UI |
| R12 | 作业考试、五题型、提交策略、Java 公开样例、初始源码、教师隐藏依赖源码、JUnit 源码、多文件公共编辑器、测试权重、输出比较规则、提交/重新判分任务编号、Java 异步判题、SSE | 已验证（CI run #398） | tests/assessment_http.ps1、tests/java-judge/、动态 UI |
| R13 | 考试多维统计、提交率、缺考、平均分、及格率、成绩分布、题目/知识点表现、Java 编程题通过率、学生/考试/时间筛选与导出 | 已验证（CI run #398） | 统计接口与动态 UI |
| R14 | React Router、TanStack Query、Tailwind CSS、shadcn/ui Button/Card、CodeEditor/JavaFileWorkspace 公共组件、编辑器按需加载、统一界面，以及 OpenAPI 生成的前端路径/方法类型 | 已验证（CI run #398） | pnpm build、OpenAPI 类型同步检查、跨浏览器 UI |
| R15 | Rust 后端、持久任务、租约恢复及分类并发限制 | 已验证（CI run #398） | 单元测试、媒体/Java/质量/相似度专项 |
| R16 | PC 与移动端 Chromium、Edge、Firefox、WebKit 主要流程兼容；Android Chrome（412×915）、iOS Safari（393×852）移动设备配置 | 已验证（CI run #398，六种浏览器配置） | frontend/tests/browser_compatibility.cjs、动态 UI、[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099) |
| R17 | Rust 质量审阅结构化/文本解析、提示词/额度/优先级、实际模型信息留存、教师计分权重、相似度及相似行位置 | 已验证（CI run #398、真实模型专项 #1） | tests/quality_review.integration.ps1、tests/similarity_review.integration.ps1、tests/real_model_integration.py |
| R18 | 全站 AI 助教入口及教学班选择、课程/作业/实验上下文、班级资料检索以及集合/章节/正文/文档/字幕引用位置、管理员持久模型地址/密钥/模型名/额度/超时配置、提示词/优先级、考试禁用、状态切换时终止既有助教请求和学术诚信限制 | 已验证（CI run #398、真实模型专项 #1） | tests/assistant_http.ps1、tests/classroom_identity_http.ps1、动态三角色 UI、tests/real_model_integration.py |
| R19 | 三级附件大小限制、静态 AVIF 图片、前端媒体自适应压缩、非 AVIF 图片拒绝、上传进度及回收 | 待完整流程验证 | 资产接口、媒体/浏览器流程 |
| R20 | 安全考试访问状态 SSE、名单、学号导入、立即/定时生效、跨标签页、既有实时连接终止、重新连接与多会话冲突记录，以及启用/替换/解除操作历史 | 已验证（CI run #398） | tests/assessment_http.ps1、200 人及 500 人访问状态 SSE 容量测试、动态 UI |
| R21 | Markdown 可视化/源码/预览、自动保存、修订与纯正文课程 | 已验证（CI run #398） | 动态 UI |
| R22 | 部署、Nginx/Caddy、源码哈希构建缓存、备份恢复、容量、WSL2 Ubuntu2/cgroup v2、台账与交接 | 待测试（WSL2 Ubuntu2/cgroup v2；托管 Linux 部署、容量和备份恢复已通过 CI run #398） | Compose、备份恢复、200 人及 500 人容量、Full validation、tests/wsl2-integration.ps1 |
| R23 | 统一文件存储接口、相对存储键校验、分片流式读写、媒体工具本地路径 | 已验证（CI run #398） | Rust 存储单元测试、上传、内容、媒体、回收、备份恢复集成 |
| R24 | AI 教师工作台：教案、课件、题库、教学活动、指定日期范围的汇总学情报告；引用课程资料、编辑审核、导出、导入题库或共享课程资源 | 已验证（CI run #398、真实模型教案生成） | tests/teaching_workspace.integration.mjs、动态三角色 UI、tests/real_model_integration.py |
| R25 | 教学建设指标管理：学分、常规与较高标准、知识点登记、题库及资源关联、视频去重时长、教师培训及分工覆盖、AI 教学环节、典型案例字数与视频时长、预警规则登记、过程性评价覆盖、统计与 CSV 导出 | 已验证（CI run #398） | tests/teaching_workspace.integration.mjs、动态三角色 UI |
| R26 | 系统管理：运行概览、账号分页搜索、角色设置、会话撤销、教学班管理、AI 配置及连接测试、任务监控、操作日志 | 已验证（CI run #398） | tests/teaching_workspace.integration.mjs、动态三角色 UI |
| R27 | 教学班 Dify 知识库与对话应用接入、配置和连接测试 | 已验证（真实 Dify 1.13.3：29 项；Dify 1.14.2 与实际模型：23 项） | tests/real_dify_integration.py、tests/dify_insights_http.py、教师配置界面、[Dify 专项测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410064057/artifacts/15880164808) |
| R28 | 智慧学情分析、课程和学生画像、知识点表现、每日记录、CSV 导出、AI 教学建议 | 已验证（[CI #415](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47403905063) 全部 15 项任务通过；[真实模型专项 #2](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47403896971/job/145289239787) 12 项检查通过） | tests/dify_insights_http.py、tests/real_insight_advice.py、单元测试、教师及学生浏览器流程、[实际模型与学情指标测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47403896971/artifacts/15877259620) |
| R29 | 自动预警、规则配置、响应时限、教师干预、学生通知确认及效果比较 | 已验证（CI run #398） | 预警完整流程 HTTP、单元、浏览器 |
| R30 | 课程专属 AI 助教：教学班配置、课程上下文、Dify 接入、会话历史和学术诚信控制 | 已验证（CI #408，课程助教与评价专项 98 项检查通过；实际 Dify 1.13.3 接入验证见 R27） | frontend/tests/course_assistant_evaluation.cjs、tests/assistant_http.ps1、tests/dify_insights_http.py |
| R31 | 助教使用统计：时段、每日趋势、人数、会话数、结果分类、上下文及成员统计、CSV | 已验证（CI #408，课程助教与评价专项 98 项检查通过） | frontend/tests/course_assistant_evaluation.cjs |
| R32 | 多主体评价：教师评价、学生自评、匿名互评、智能评测、权重、评价标准、成绩公布与导出 | 已验证（CI #408，课程助教与评价专项 98 项检查通过） | Rust evaluation 单元测试、frontend/tests/course_assistant_evaluation.cjs |
| R33 | 跨教学班事务中心：作业、实验、考试的时间与作答状态、教师待评分任务、入班申请及学情预警、身份和任务筛选、日历导出、教学班搜索与直接进入对应任务、返回后保留筛选条件 | 已验证（CI #419，5 项单元测试及 75 项端到端检查通过） | frontend/tests/task_workspace.test.mjs、frontend/tests/task_workspace_e2e.cjs、[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47411372594/artifacts/15882825799) |
| R34 | AI 助教个人历史会话：按教学班检索、历史消息分页、续聊、重命名、删除、跨设备访问及考试限制 | 已通过专项测试（CI run #406） | tests/dify_insights_http.py、tests/assistant_http.ps1、frontend/tests/visual_extra.cjs |
| R35 | 高频问题与参考答案库：增删改查、关键词、批量导入、草稿审核发布、学生查阅、20 条建设进度 | 已通过专项测试（CI run #406） | tests/dify_insights_http.py、frontend/tests/visual_extra.cjs |
| R36 | 课程知识库：开放资料清单、检索范围管理、正文/文档/字幕分段检索、FAQ 与 Dify 联合检索、出处定位 | 已通过专项测试（CI run #406）；实际 Dify 服务见 R27 | Rust 单元测试、tests/dify_insights_http.py、frontend/tests/visual_extra.cjs |
| R37 | 多提供商 S3 对象存储、系统管理配置与连接测试、稳定的文件归属、浏览器直接分片上传和读取、HTTP 重定向、历史资源访问、媒体处理和回收 | 已通过专项测试（[S3 storage integration](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47473992724)） | backend/src/s3.rs、tests/s3_storage.integration.py、frontend/tests/s3_storage_e2e.cjs、.github/workflows/s3-storage-integration.yml |
| R38 | 管理员 Web 运行配置：机构身份认证、Dify 与判题服务、AI 策略、后台任务并发、资源保留、来源显示、密钥保护、恢复部署默认值及连接检查 | 已通过专项测试（CI #453，113 项检查） | frontend/tests/runtime_settings_e2e.cjs、tests/real_identity_integration.py、tests/real_dify_integration.py、Rust 单元测试 |
| R39 | Casdoor、CAS 1.0/2.0/3.0、多认证源隔离、属性映射、LDAP 兼容 | 已通过专项测试（[CI #464 认证专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47479791752/job/145548106400)） | tests/casdoor_identity_e2e.cjs、tests/real_identity_integration.py |
| R40 | 用户个人资料编辑及同步保护、管理员编辑用户资料 | 已通过专项测试（[CI #464 认证专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47479791752/job/145548106400)） | tests/casdoor_identity_e2e.cjs |
| R41 | 系统管理员管理教学班、课程与资料 | 已通过专项测试（[CI #464 认证专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47479791752/job/145548106400)） | tests/casdoor_identity_e2e.cjs |
| R42 | 通过系统管理配置独立 CAS 认证源，统一保存身份认证配置，支持实际 LDAP 及 CAS 连接检查、停用与恢复部署配置 | 已通过专项测试（[CI #464 认证专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47479791752/job/145548106400)） | tests/casdoor_identity_e2e.cjs、frontend/tests/runtime_settings_e2e.cjs |
| R43 | MCP Streamable HTTP、按账号权限筛选的 OpenAPI、AI 可读操作指南、个人接入令牌管理及撤销 | 已通过专项测试（[CI #474](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47490530088)，200 项接入检查及三角色界面检查） | Rust 单元测试、tests/integrations_http.py、frontend/tests/integrations_e2e.cjs |
| R44 | 学生考试安全：考试期间账号访问隔离、名单与开放时间检查、会话绑定、截止时间与答案版本校验、提前交卷保密、浏览器操作限制、标签页互斥、考试行为记录、Java 隐藏依赖隔离及外部接入限制 | 已验证（[CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47491887872) 全部 16 项任务通过；三角色浏览器测试 120 项通过，6 种浏览器配置通过，200 人并发考试通过；MCP 与 OpenAPI 联合测试通过） | tests/assessment_http.ps1、frontend/tests/ui_final_full_flow.js、tests/integrations_http.py |
| R45 | 统一回收站、管理员可配置的 90 天默认清理期限、所有业务附件及派生文件的无引用清理、共享及历史引用保护 | 已通过专项测试（[PostgreSQL 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47501754813)、[HTTP 与浏览器专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47501754840)、[S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47501363188)） | tests/attachment_retention.sql、回收站 HTTP 与浏览器专项、S3 存储专项 |
| R46 | 站点与品牌配置：全站品牌名称、Logo、浏览器图标和标题、登录页及首页文案、页脚、MCP 与 OpenAPI 展示信息 | 已通过[品牌专项 97 项检查](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47507219556/job/145634981733) | Rust 单元测试、frontend/tests/branding_e2e.cjs、[截图与布局记录](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47507219556/artifacts/15927576711) |
| R47 | 多因素认证：管理员强制认证、教师重要管理操作再次验证、WebAuthn Passkey、TOTP、一次性恢复码、认证方式管理、会话轮换、尝试次数限制与认证审计 | 已通过[认证专项 65 项检查](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47543182278/job/145745822985) | Rust 单元测试、frontend/tests/mfa_e2e.cjs、[桌面和移动端截图与测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47543182278/artifacts/15942072565) |

本轮大规模学习统计、预警与考试验证见 [测试记录](TESTING.md)。CI run #398 为历史托管环境完整验证记录。公共编辑器专项通过：首次初始化 931 ms，49,456 字符源码粘贴 73 ms，连续添加 11 个文件 577 ms，文件切换 79 ms，移动布局源码编辑 55 ms；12 个文件共用一个编辑器实例，普通教学页面不加载专用编辑器模块。耗时来自托管 CI 浏览器环境。200 名学生全部完成考试，200 个访问状态 SSE 连接全部收到启用和解除通知，HTTP 和传输错误均为 0。普通接口、集中登录、开始考试、保存答案、提交作答的 P95 分别为 3.88、136.00、93.94、87.44、102.56 ms。 [截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。

课程助教与多主体评价专项：[CI #408](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47388116704)，98 项检查通过；[浏览器截图及检查报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47388116704/artifacts/15867169996)。

真实 Dify 专项：[CI run #418](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410064057/job/145313173881) 的 29 项检查全部通过，覆盖知识库文档创建、Worker 索引、实际 Dataset API 检索和引用、已发布 Chatflow、两种接入模式的连接测试、学生问答、历史上下文、班级权限、密钥保护及配置停用。[Dify 专项测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410064057/artifacts/15880164808)。

跨教学班事务中心专项：[事务中心专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47411372594/job/145316662367)的 5 项单元测试与 75 项端到端检查全部通过，覆盖真实 PostgreSQL、HTTP、学生/教师/管理员权限、截止时间、日历导出、通知确认、入班审核、任务跳转、筛选状态保留、安全考试访问限制，以及 1440×900、393×852、412×915 视口的首屏任务可见性与控件尺寸检查。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47411372594/artifacts/15882825799)。[CI #419](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47411372594)的 15 个任务全部通过，包括三角色完整浏览器流程、六种浏览器配置及 112 项补充界面检查。[完整浏览器截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47411372594/artifacts/15882696088)。

[Dify 1.14.2 与实际模型联合测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410050755/job/145310823521) 的 23 项检查通过。官方 Dify Compose、签名验证的 Ollama 1.0.4 插件、Weaviate、Nomic Embed Text 及 Qwen 2.5 7B Instruct Q4_K_M 联合运行，验证实际向量索引与语义检索、两种接入模式的模型问答与出处、教师连接测试、学生检索、权限隔离、密钥保护和历史会话保存。[联合测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410050755/artifacts/15882696048)。执行入口：`.github/workflows/real-dify-model-integration.yml` 和 `tests/real_dify_model_integration.py`。

R38 运行配置专项：[CI #453](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790319) 全部 15 个任务通过。113 项运行配置检查通过，覆盖 41 项新增运行配置、现有 AI 服务设置、管理员权限、配置保存与恢复、密钥保护、连接测试、取消页面切换与保留未保存修改。核查 1440×900、393×852、320×720 的 22 个页面场景，页面宽度及控件布局检查全部通过。[运行配置截图及测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790319/artifacts/15915181421)。三角色完整流程 117 项检查、媒体 20 项检查、六种浏览器配置及 136 项补充界面检查通过。[完整浏览器截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790319/artifacts/15915217134)。[S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790410) 验证真实 S3 上传读取、32 路图片并发完成、上传保留期限及媒体处理，全部通过。[S3 截图及服务日志](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790410/artifacts/15915236564)。
