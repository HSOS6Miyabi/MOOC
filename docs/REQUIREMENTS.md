# 功能实施记录

CI run #334（GitHub Actions 47060232009，提交 `8cb22519712fa43ee5f8958986daa6c5c4383e06`）是上一轮托管环境完整自动化验证基准，12 个任务全部成功。当前分支新增了接口类型生成、Java 公开样例与教师隐藏依赖、输出比较规则和判题任务编号返回、考试重新连接与多会话冲突记录、AI 请求超时配置，以及视频试编码同步对照、实际参数、任务日志和版本选择；受本轮改动影响的需求在新一轮完整流程完成前保持“待测试”。R02 的机构实际 CAS/LDAP、R09 的真实 NVIDIA NVENC、R22 的 WSL2 Ubuntu2 继续按目标环境测试管理。

| 编号 | 功能 | 当前状态 | 当前验证入口 |
| --- | --- | --- | --- |
| R01 | 教学班创建、设置、成员、协作教师、同一账号跨班角色及班间隔离 | 已验证（CI run #334） | tests/classroom_identity_http.ps1、动态三角色 UI |
| R02 | CAS、LDAP 登录、统一身份、属性映射、CAS 邀请返回地址、两种登录下统一安全考试限制与 refresh/fill_missing/preserve 同步策略 | 待测试（目标环境机构实际 CAS/LDAP；托管模拟与回归已由 CI run #334 验证） | tests/classroom_identity_http.ps1、tests/identity_sync_modes.ps1；机构真实 CAS/LDAP 仍需目标环境流程 |
| R03 | 跨班共享资料集、分层资料目录、开放时间与下载权限 | 已验证（CI run #334） | tests/learning_content_http.ps1、动态 UI |
| R04 | 跨班共享课程集、章节、顺序、修订与同步 | 已验证（CI run #334） | tests/learning_content_http.ps1、动态 UI |
| R05 | 视频播放、倍速、字幕、续播、Office/PDF/XLSX 翻页、缩放、搜索与工作表预览 | 已验证（CI run #334） | 媒体 Worker、浏览器媒体、动态 UI |
| R06 | Markdown 正文与可选视频/文档、纯正文课程 | 已验证（CI run #334） | 动态 UI、内容 HTTP |
| R07 | 资料在线查看、目录组织、搜索与管理 | 已验证（CI run #334） | 内容 HTTP、PDF.js/Office 浏览器流程 |
| R08 | 班级、课程和资料讨论，楼层回复、引用、编辑、图片、恢复及共享课程跨班讨论隔离 | 已验证（CI run #334） | tests/learning_content_http.ps1、动态 UI |
| R09 | 浏览器/服务器编码、编码参数、试编码同位置对照、实际参数、任务日志、编码结果版本选择、兼容文件 | 待测试（本轮媒体改动与目标环境 NVIDIA NVENC 均待验证；旧托管范围已由 CI run #334 验证） | 浏览器媒体、媒体 Worker；真实 NVIDIA H.264/HEVC NVENC 仍需硬件流程 |
| R10 | 学习进度、有效时长、完成条件、参与人数、完成率、近期活跃度、未完成名单，以及按集合/课程/学生/时间筛选和导出 | 待测试（本轮统计筛选与指标展示尚未完成新一轮完整流程；旧范围已由 CI run #334 验证） | tests/learning_content_http.ps1、动态统计 UI |
| R11 | 多班成员、邀请链接、登录后直接入班、有效期、人数限制与审批 | 已验证（CI run #334） | tests/classroom_identity_http.ps1、动态 UI |
| R12 | 作业考试、五题型、提交策略、Java 公开样例、教师隐藏依赖源码、测试权重、输出比较规则、提交/重新判分任务编号、Java 异步判题、SSE | 待测试（本轮 Java 改动尚未完成新一轮完整流程；旧范围已由 CI run #334 验证） | tests/assessment_http.ps1、tests/java-judge/、动态 UI |
| R13 | 考试多维统计、提交率、缺考、平均分、及格率、成绩分布、题目/知识点表现、Java 编程题通过率、学生/考试/时间筛选与导出 | 待测试（本轮 Java 通过率展示尚未完成新一轮完整流程；旧范围已由 CI run #334 验证） | 统计接口与动态 UI |
| R14 | React Router、TanStack Query、Tailwind CSS、shadcn/ui Button/Card 公共组件、统一界面，以及 OpenAPI 生成的前端路径/方法类型 | 待测试（本轮类型生成改动尚未完成新一轮完整流程；旧界面范围已由 CI run #334 验证） | pnpm build、OpenAPI 类型同步检查、跨浏览器 UI |
| R15 | Rust 后端、持久任务、租约恢复及分类并发限制 | 已验证（CI run #334） | 单元测试、媒体/Java/质量/相似度专项 |
| R16 | PC 与手机及 Chromium、Edge、Firefox、WebKit 兼容 | 已验证（CI run #334） | frontend/tests/browser_compatibility.cjs、动态 UI |
| R17 | Rust 质量审阅结构化/文本解析、提示词/额度/优先级、实际模型信息留存、教师计分权重、相似度及相似行位置 | 待测试（本轮模型信息留存尚未完成新一轮完整流程；旧范围已由 CI run #334 验证） | tests/quality_review.integration.ps1、tests/similarity_review.integration.ps1 |
| R18 | AI 助教、课程/作业/实验上下文、班级资料检索以及集合/章节/正文/文档/字幕引用位置、管理员持久模型地址/密钥/模型名/额度/超时配置、提示词/优先级、考试禁用、状态切换时终止既有助教请求和学术诚信限制 | 待测试（本轮管理员 AI 配置与引用位置尚未完成新一轮完整流程；旧范围已由 CI run #334 验证） | tests/assistant_http.ps1、tests/classroom_identity_http.ps1、动态三角色 UI |
| R19 | 评论图片与课程插图静态 WebP、有损/无损、动画/异常图片拒绝、上传进度及回收 | 已验证（CI run #334） | 资产接口、媒体/浏览器流程 |
| R20 | 安全考试名单、学号导入、立即/定时生效、跨标签页、既有实时连接终止、重新连接与多会话冲突记录，以及启用/替换/解除操作历史 | 待测试（本轮考试行为记录改动尚未完成新一轮完整流程；旧范围已由 CI run #334 验证） | tests/assessment_http.ps1、动态 UI |
| R21 | Markdown 可视化/源码/预览、自动保存、修订与纯正文课程 | 已验证（CI run #334） | 动态 UI |
| R22 | 部署、Nginx/Caddy、源码哈希构建缓存、备份恢复、容量、WSL2 Ubuntu2/cgroup v2、台账与交接 | 待测试（目标环境 WSL2 Ubuntu2；托管 Linux 与构建缓存范围已由 CI run #334 验证） | Compose、备份恢复、200 人容量、Full validation、tests/wsl2-integration.ps1 |

CI run #334 是上一轮托管环境验证基准。当前分支受影响的 R09、R12、R14、R18、R20 在新一轮完整流程通过前保持“待测试”。真实 NVIDIA GPU、机构实际 CAS/LDAP 和 WSL2 Ubuntu2 仍需要相应目标环境完成完整流程；CI run #311 与 run #179 保留为历史记录。
