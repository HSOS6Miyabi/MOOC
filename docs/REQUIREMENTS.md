# 功能实施记录

CI run #372 已验证统一文件存储接口、独立浏览器编码工作页、全站助教入口、正式判题 SSE、服务器编码器能力及六种浏览器配置下的主要教学流程。

[CI run #387](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47362670084)（提交 `655946f994b1d50c836612a838583ef37c379d25`）的全部 13 项任务成功，包括三角色流程 97 项断言、媒体专项 20 项断言、六种浏览器配置及补充界面专项 82 项检查。原有 23 项需求中，19 项已通过完整流程验收；R09、R17、R18、R22 待测试。新增 R24–R29 已分别通过分支 CI #386 和 #381，合并版本待测试。CAS/LDAP 验收使用独立实际认证服务，移动端验收使用对应尺寸的 Playwright 移动设备配置。

| 编号 | 功能 | 当前状态 | 当前验证入口 |
| --- | --- | --- | --- |
| R01 | 教学班创建、设置、成员、协作教师、同一账号跨班角色及班间隔离 | 已验证（CI run #372） | tests/classroom_identity_http.ps1、动态三角色 UI |
| R02 | CAS、LDAP 登录、统一身份、属性映射、CAS 邀请返回地址、两种登录下统一安全考试限制与 refresh/fill_missing/preserve 同步策略 | 已验证（CI run #372，Apereo CAS 7.3.8.3 和 OpenLDAP 2.6.10 实际服务，40 项检查通过） | tests/real_identity_integration.py、tests/classroom_identity_http.ps1、tests/identity_sync_modes.ps1、[认证专项报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47354677270/artifacts/15852261178) |
| R03 | 跨班共享资料集、分层资料目录、开放时间与下载权限 | 已验证（CI run #372） | tests/learning_content_http.ps1、动态 UI |
| R04 | 跨班共享课程集、章节、顺序、修订与同步 | 已验证（CI run #372） | tests/learning_content_http.ps1、动态 UI |
| R05 | 视频播放、倍速、字幕、续播、Office/PDF/XLSX 翻页、缩放、搜索与工作表预览 | 已验证（CI run #372） | 媒体 Worker、浏览器媒体、动态 UI |
| R06 | Markdown 正文与可选视频/文档、纯正文课程 | 已验证（CI run #372） | 动态 UI、内容 HTTP |
| R07 | 资料在线查看、目录组织、搜索与管理 | 已验证（CI run #372） | 内容 HTTP、PDF.js/Office 浏览器流程 |
| R08 | 班级、课程和资料讨论，楼层回复、引用、编辑、图片、恢复及共享课程跨班讨论隔离 | 已验证（CI run #372） | tests/learning_content_http.ps1、动态 UI |
| R09 | 独立浏览器编码工作页、浏览器/服务器编码、编码参数、试编码同位置对照、实际参数、任务日志、编码结果版本选择、兼容文件 | 待测试（真实 NVIDIA H.264/HEVC NVENC；服务器编码器能力检查及托管媒体流程已由 CI run #372 验证） | 浏览器媒体、媒体 Worker；真实 NVIDIA H.264/HEVC NVENC 仍需硬件流程 |
| R10 | 学习事件串行提交、相同编号重试、断点位置保护、学习进度、有效时长、完成条件、参与人数、完成率、近期活跃度、未完成名单，以及按集合/课程/学生/时间筛选和导出 | 已验证（CI run #372） | frontend/tests/learning_events.test.mjs、tests/learning_content_http.ps1、动态统计 UI |
| R11 | 多班成员、邀请链接、登录后直接入班、有效期、人数限制与审批 | 已验证（CI run #372） | tests/classroom_identity_http.ps1、动态 UI |
| R12 | 作业考试、五题型、提交策略、Java 公开样例、初始源码、教师隐藏依赖源码、JUnit 源码、多文件公共编辑器、测试权重、输出比较规则、提交/重新判分任务编号、Java 异步判题、SSE | 已验证（CI run #387） | tests/assessment_http.ps1、tests/java-judge/、动态 UI |
| R13 | 考试多维统计、提交率、缺考、平均分、及格率、成绩分布、题目/知识点表现、Java 编程题通过率、学生/考试/时间筛选与导出 | 已验证（CI run #372） | 统计接口与动态 UI |
| R14 | React Router、TanStack Query、Tailwind CSS、shadcn/ui Button/Card、CodeEditor/JavaFileWorkspace 公共组件、编辑器按需加载、统一界面，以及 OpenAPI 生成的前端路径/方法类型 | 已验证（CI run #387） | pnpm build、OpenAPI 类型同步检查、跨浏览器 UI |
| R15 | Rust 后端、持久任务、租约恢复及分类并发限制 | 已验证（CI run #372） | 单元测试、媒体/Java/质量/相似度专项 |
| R16 | PC 与移动端 Chromium、Edge、Firefox、WebKit 主要流程兼容；Android Chrome（412×915）、iOS Safari（393×852）移动设备配置 | 已验证（CI run #387） | frontend/tests/browser_compatibility.cjs、动态 UI、[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47261135234/artifacts/15806747434) |
| R17 | Rust 质量审阅结构化/文本解析、提示词/额度/优先级、实际模型信息留存、教师计分权重、相似度及相似行位置 | 待测试（真实模型服务；模拟模型回归见 CI run #372） | tests/quality_review.integration.ps1、tests/similarity_review.integration.ps1 |
| R18 | 全站 AI 助教入口及教学班选择、课程/作业/实验上下文、班级资料检索以及集合/章节/正文/文档/字幕引用位置、管理员持久模型地址/密钥/模型名/额度/超时配置、提示词/优先级、考试禁用、状态切换时终止既有助教请求和学术诚信限制 | 待测试（真实模型服务；托管模拟模型与全站助教流程已由 CI run #372 验证） | tests/assistant_http.ps1、tests/classroom_identity_http.ps1、动态三角色 UI |
| R19 | 评论图片与课程插图静态 WebP、有损/无损、动画/异常图片拒绝、上传进度及回收 | 已验证（CI run #372） | 资产接口、媒体/浏览器流程 |
| R20 | 安全考试访问状态 SSE、名单、学号导入、立即/定时生效、跨标签页、既有实时连接终止、重新连接与多会话冲突记录，以及启用/替换/解除操作历史 | 已验证（CI run #372） | tests/assessment_http.ps1、200 人访问状态 SSE 容量测试、动态 UI |
| R21 | Markdown 可视化/源码/预览、自动保存、修订与纯正文课程 | 已验证（CI run #372） | 动态 UI |
| R22 | 部署、Nginx/Caddy、源码哈希构建缓存、备份恢复、容量、WSL2 Ubuntu2/cgroup v2、台账与交接 | 待测试（目标环境 WSL2 Ubuntu2/cgroup v2；托管 Linux、部署、备份恢复、容量和构建缓存范围已由 CI run #372 验证） | Compose、备份恢复、200 人容量、Full validation、tests/wsl2-integration.ps1 |
| R23 | 统一文件存储接口、相对存储键校验、分片流式读写、媒体工具本地路径 | 已验证（CI run #372） | Rust 存储单元测试、上传、内容、媒体、回收、备份恢复集成 |
| R24 | AI 教师工作台：教案、课件、题库、教学活动、指定日期范围的汇总学情报告；引用课程资料、编辑审核、导出、导入题库或共享课程资源 | 待测试 | tests/teaching_workspace.integration.mjs、动态三角色 UI；真实模型另行测试 |
| R25 | 教学建设指标管理：学分、常规与较高标准、知识点登记、题库及资源关联、视频去重时长、教师培训及分工覆盖、AI 教学环节、典型案例字数与视频时长、预警规则登记、过程性评价覆盖、统计与 CSV 导出 | 待测试 | tests/teaching_workspace.integration.mjs、动态三角色 UI |
| R26 | 系统管理：运行概览、账号分页搜索、角色设置、会话撤销、教学班管理、AI 配置及连接测试、任务监控、操作日志 | 待测试 | tests/teaching_workspace.integration.mjs、动态三角色 UI |
| R27 | 教学班 Dify 知识库与对话应用接入、配置和连接测试 | 待测试 | Dify API 单元与集成测试、教师配置界面 |
| R28 | 智慧学情分析、课程和学生画像、知识点表现、每日记录、CSV 导出、AI 教学建议 | 待测试 | 学情统计 HTTP、单元、浏览器 |
| R29 | 自动预警、规则配置、响应时限、教师干预、学生通知确认及效果比较 | 待测试 | 预警完整流程 HTTP、单元、浏览器 |

CI run #387 是当前托管环境完整验证记录，共 13 项任务成功。公共编辑器专项通过：普通教师页面不请求专用编辑器模块，桌面端首次初始化 431 ms，49,456 字符源码剪贴板粘贴 58 ms，连续添加 11 个文件 577 ms，文件切换 80 ms，移动布局下源码编辑 57 ms。12 个文件共用一个编辑器实例，全部源码经题库 API 保存，并通过跨文件、跨布局内容一致性检查。耗时为托管 CI 的 Vite 浏览器测试实测值，包含相应自动化操作，不代表实体手机的性能。[界面与性能报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47362670084/artifacts/15856123189)。当前未完成验证的范围以各需求状态及目标环境检查为准。