# 功能实施记录

CI run #311（GitHub Actions 47027820361，提交 `211ea0a13b79ba3b1aecf200a0f825a30d6ab4e5`）是本次修改前的完整自动化验证记录。当前新增跨班角色专项断言、CAS 邀请登录返回地址保留和安全考试操作历史，因此 R01、R02、R05、R08、R11、R18、R20 在新一轮完整流程成功前保持“待测试”；R22 的托管 Linux CI 范围继续沿用 run #311 的验证结果，WSL2 Ubuntu2 实际集成保持“待测试（目标环境）”。真实机构 CAS/LDAP 与真实 NVIDIA NVENC 继续按目标环境测试管理。

| 编号 | 功能 | 当前状态 | 当前验证入口 |
| --- | --- | --- | --- |
| R01 | 教学班创建、设置、成员、协作教师、同一账号跨班角色及班间隔离 | 待测试（新增跨班角色专项断言；此前范围已由 CI run #311 验证） | tests/classroom_identity_http.ps1、动态三角色 UI |
| R02 | CAS、LDAP 登录、统一身份、属性映射、CAS 邀请返回地址、两种登录下统一安全考试限制与 refresh/fill_missing/preserve 同步策略 | 待测试（托管环境新增回归等待完整流程；机构实际 CAS/LDAP 待目标环境测试） | tests/classroom_identity_http.ps1、tests/identity_sync_modes.ps1；机构真实 CAS/LDAP 仍需目标环境流程 |
| R03 | 跨班共享资料集、分层资料目录、开放时间与下载权限 | 已验证（CI run #311） | tests/learning_content_http.ps1、动态 UI |
| R04 | 跨班共享课程集、章节、顺序、修订与同步 | 已验证（CI run #311） | tests/learning_content_http.ps1、动态 UI |
| R05 | 视频播放、倍速、字幕、续播、Office/PDF/XLSX 翻页、缩放、搜索与工作表预览 | 待测试（新增两页 PDF.js 浏览器完整流程；此前范围已由 CI run #311 验证） | 媒体 Worker、浏览器媒体、动态 UI |
| R06 | Markdown 正文与可选视频/文档、纯正文课程 | 已验证（CI run #311） | 动态 UI、内容 HTTP |
| R07 | 资料在线查看、目录组织、搜索与管理 | 已验证（CI run #311） | 内容 HTTP、PDF.js/Office 浏览器流程 |
| R08 | 班级、课程和资料讨论，楼层回复、引用、编辑、图片、恢复及共享课程跨班讨论隔离 | 待测试（新增共享课程跨班隔离专项；此前范围已由 CI run #311 验证） | tests/learning_content_http.ps1、动态 UI |
| R09 | 浏览器/服务器编码、编码参数、试编码、兼容文件 | 已验证（CI run #311；真实 NVIDIA NVENC 待目标环境测试） | 浏览器媒体、媒体 Worker；真实 NVIDIA H.264/HEVC NVENC 仍需硬件流程 |
| R10 | 学习进度、有效时长、完成条件、未完成名单与图表 | 已验证（CI run #311） | tests/learning_content_http.ps1、统计 UI |
| R11 | 多班成员、邀请链接、登录后直接入班、有效期、人数限制与审批 | 待测试（CAS 邀请返回地址变更；此前范围已由 CI run #311 验证） | tests/classroom_identity_http.ps1、动态 UI |
| R12 | 作业考试、五题型、提交策略、Java 异步判题、SSE | 已验证（CI run #311） | tests/assessment_http.ps1、tests/java-judge/、动态 UI |
| R13 | 考试多维统计、提交率、缺考、知识点、编程表现与导出 | 已验证（CI run #311） | 统计接口与动态 UI |
| R14 | React Router、TanStack Query、Tailwind CSS、shadcn/ui Button/Card 公共组件与统一界面 | 已验证（CI run #311） | pnpm build、跨浏览器 UI |
| R15 | Rust 后端、持久任务、租约恢复及分类并发限制 | 已验证（CI run #311） | 单元测试、媒体/Java/质量/相似度专项 |
| R16 | PC 与手机及 Chromium、Edge、Firefox、WebKit 兼容 | 已验证（CI run #311） | frontend/tests/browser_compatibility.cjs、动态 UI |
| R17 | Rust 质量审阅结构化/文本解析、提示词/额度/优先级、教师计分权重、相似度及相似行位置 | 已验证（CI run #311） | tests/quality_review.integration.ps1、tests/similarity_review.integration.ps1 |
| R18 | AI 助教、课程/作业/实验上下文、班级资料检索/出处、提示词/额度/优先级、考试禁用、状态切换时终止既有助教请求和学术诚信限制 | 待测试（助教请求终止变更；此前范围已由 CI run #311 验证） | tests/assistant_http.ps1、动态三角色 UI |
| R19 | 评论图片与课程插图静态 WebP、有损/无损、动画/异常图片拒绝、上传进度及回收 | 已验证（CI run #311） | 资产接口、媒体/浏览器流程 |
| R20 | 安全考试名单、学号导入、立即/定时生效、跨标签页、既有实时连接终止，以及启用/替换/解除操作历史 | 待测试（定时生效与操作历史变更；此前范围已由 CI run #311 验证） | tests/assessment_http.ps1、动态 UI |
| R21 | Markdown 可视化/源码/预览、自动保存、修订与纯正文课程 | 已验证（CI run #311） | 动态 UI |
| R22 | 部署、Nginx/Caddy、源码哈希构建缓存、备份恢复、容量、WSL2 Ubuntu2/cgroup v2、台账与交接 | 待测试（构建缓存变更及目标环境 WSL2 Ubuntu2；此前托管 Linux 范围已由 CI run #311 验证） | Compose、备份恢复、200 人容量、Full validation、tests/wsl2-integration.ps1 |

CI run #311 是未修改范围的当前验证记录；R01 的跨班角色专项断言、R02/R11 的 CAS 邀请返回地址、R05 的 PDF.js 翻页/缩放完整流程、R08 的共享课程跨班讨论隔离、R18 的助教请求主动终止和 R20 的安全考试操作历史与行为控制变更等待新一轮完整流程。历史 CI run #179 保留为早期记录。真实 NVIDIA GPU、机构实际 CAS/LDAP 和 WSL2 Ubuntu2 仍需要相应目标环境完成完整流程。
