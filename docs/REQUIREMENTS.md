# 功能实施记录

当前版本正式判题的学生端 SSE、成绩公布前的任务信息隔离及服务器编码器可用性检查已实现，待完整流程测试。

当前版本的全站助教入口和扩展浏览器回归尚待完整流程验证；CI run #351 对应此前版本。真实模型服务、实体手机浏览器仍待目标环境测试。

CI run #351（GitHub Actions 47119675663，提交 `a76f69f8f56025de118d28197d2e184cd6497414`）是当前托管 Linux 完整自动化验证基准，12 个任务及最终 `Full validation` 全部成功。该运行验证此前提交的功能；当前版本的待测试项目见下表。R02 的机构实际 CAS/LDAP、R09 的真实 NVIDIA NVENC、R22 的 WSL2 Ubuntu2/cgroup v2 仍需要对应目标环境，因此保持“待测试（目标环境）”。

| 编号 | 功能 | 当前状态 | 当前验证入口 |
| --- | --- | --- | --- |
| R01 | 教学班创建、设置、成员、协作教师、同一账号跨班角色及班间隔离 | 已验证（CI run #351） | tests/classroom_identity_http.ps1、动态三角色 UI |
| R02 | CAS、LDAP 登录、统一身份、属性映射、CAS 邀请返回地址、两种登录下统一安全考试限制与 refresh/fill_missing/preserve 同步策略 | 待测试（目标环境机构实际 CAS/LDAP；托管模拟协议、统一身份与同步策略已由 CI run #351 验证） | tests/classroom_identity_http.ps1、tests/identity_sync_modes.ps1；机构真实 CAS/LDAP 仍需目标环境流程 |
| R03 | 跨班共享资料集、分层资料目录、开放时间与下载权限 | 已验证（CI run #351） | tests/learning_content_http.ps1、动态 UI |
| R04 | 跨班共享课程集、章节、顺序、修订与同步 | 已验证（CI run #351） | tests/learning_content_http.ps1、动态 UI |
| R05 | 视频播放、倍速、字幕、续播、Office/PDF/XLSX 翻页、缩放、搜索与工作表预览 | 已验证（CI run #351） | 媒体 Worker、浏览器媒体、动态 UI |
| R06 | Markdown 正文与可选视频/文档、纯正文课程 | 已验证（CI run #351） | 动态 UI、内容 HTTP |
| R07 | 资料在线查看、目录组织、搜索与管理 | 已验证（CI run #351） | 内容 HTTP、PDF.js/Office 浏览器流程 |
| R08 | 班级、课程和资料讨论，楼层回复、引用、编辑、图片、恢复及共享课程跨班讨论隔离 | 已验证（CI run #351） | tests/learning_content_http.ps1、动态 UI |
| R09 | 独立浏览器编码工作页、浏览器/服务器编码、编码参数、试编码同位置对照、实际参数、任务日志、编码结果版本选择、兼容文件 | 待测试（独立浏览器编码工作页、服务器编码器可用性检查及真实 NVIDIA H.264/HEVC NVENC；此前托管范围见 CI run #351） | 浏览器媒体、媒体 Worker；真实 NVIDIA H.264/HEVC NVENC 仍需硬件流程 |
| R10 | 学习进度、有效时长、完成条件、参与人数、完成率、近期活跃度、未完成名单，以及按集合/课程/学生/时间筛选和导出 | 已验证（CI run #351） | tests/learning_content_http.ps1、动态统计 UI |
| R11 | 多班成员、邀请链接、登录后直接入班、有效期、人数限制与审批 | 已验证（CI run #351） | tests/classroom_identity_http.ps1、动态 UI |
| R12 | 作业考试、五题型、提交策略、Java 公开样例、教师隐藏依赖源码、测试权重、输出比较规则、提交/重新判分任务编号、Java 异步判题、SSE | 待测试（正式判题学生端 SSE；此前流程见 CI run #351） | tests/assessment_http.ps1、tests/java-judge/、动态 UI |
| R13 | 考试多维统计、提交率、缺考、平均分、及格率、成绩分布、题目/知识点表现、Java 编程题通过率、学生/考试/时间筛选与导出 | 已验证（CI run #351） | 统计接口与动态 UI |
| R14 | React Router、TanStack Query、Tailwind CSS、shadcn/ui Button/Card 公共组件、统一界面，以及 OpenAPI 生成的前端路径/方法类型 | 待测试（当前前端及浏览器完整流程；此前版本见 CI run #351） | pnpm build、OpenAPI 类型同步检查、跨浏览器 UI |
| R15 | Rust 后端、持久任务、租约恢复及分类并发限制 | 已验证（CI run #351） | 单元测试、媒体/Java/质量/相似度专项 |
| R16 | PC 与手机及 Chromium、Edge、Firefox、WebKit 主要流程兼容；实体 Android Chrome、iOS Safari | 待测试（当前前端及浏览器完整流程；此前版本见 CI run #351） | frontend/tests/browser_compatibility.cjs、动态 UI |
| R17 | Rust 质量审阅结构化/文本解析、提示词/额度/优先级、实际模型信息留存、教师计分权重、相似度及相似行位置 | 待测试（真实模型服务；模拟模型回归见 CI run #351） | tests/quality_review.integration.ps1、tests/similarity_review.integration.ps1 |
| R18 | AI 助教、课程/作业/实验上下文、班级资料检索以及集合/章节/正文/文档/字幕引用位置、管理员持久模型地址/密钥/模型名/额度/超时配置、提示词/优先级、考试禁用、状态切换时终止既有助教请求和学术诚信限制 | 待测试（当前前端及浏览器完整流程；此前版本见 CI run #351） | tests/assistant_http.ps1、tests/classroom_identity_http.ps1、动态三角色 UI |
| R19 | 评论图片与课程插图静态 WebP、有损/无损、动画/异常图片拒绝、上传进度及回收 | 已验证（CI run #351） | 资产接口、媒体/浏览器流程 |
| R20 | 安全考试名单、学号导入、立即/定时生效、跨标签页、既有实时连接终止、重新连接与多会话冲突记录，以及启用/替换/解除操作历史 | 已验证（CI run #351） | tests/assessment_http.ps1、动态 UI |
| R21 | Markdown 可视化/源码/预览、自动保存、修订与纯正文课程 | 已验证（CI run #351） | 动态 UI |
| R23 | 统一文件存储接口、相对存储键校验、分片流式读取与写入、媒体工具本地路径 | 待测试（当前实现的完整流程） | Rust 存储单元测试、上传/内容/媒体/回收/备份集成 |
| R22 | 部署、Nginx/Caddy、源码哈希构建缓存、备份恢复、容量、WSL2 Ubuntu2/cgroup v2、台账与交接 | 待测试（目标环境 WSL2 Ubuntu2/cgroup v2；托管 Linux、部署、备份恢复、容量和构建缓存范围已由 CI run #351 验证） | Compose、备份恢复、200 人容量、Full validation、tests/wsl2-integration.ps1 |

CI run #351 是当前托管环境验证基准。当前未完成验证的范围以各需求状态及目标环境检查为准。