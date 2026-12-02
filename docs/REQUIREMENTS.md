# 功能实施记录

“已验证”只用于对应范围已经在当前代码上执行完整流程。当前代码在历史 CI run #179 之后进行了跨阶段补充，因此 R01 至 R22 暂时统一记为“待测试（当前修改后）”。

| 编号 | 功能 | 当前状态 | 当前验证入口 |
| --- | --- | --- | --- |
| R01 | 教学班创建、设置、成员、协作教师及班间隔离 | 待测试（当前修改后） | tests/classroom_identity_http.ps1、动态三角色 UI |
| R02 | CAS、LDAP 登录、统一身份、属性映射与 refresh/fill_missing/preserve 同步策略 | 待测试（当前修改后 + 目标环境） | tests/classroom_identity_http.ps1、tests/identity_sync_modes.ps1；机构真实 CAS/LDAP 仍需目标环境流程 |
| R03 | 跨班共享资料集、分层资料目录、开放时间与下载权限 | 待测试（当前修改后） | tests/learning_content_http.ps1、动态 UI |
| R04 | 跨班共享课程集、章节、顺序、修订与同步 | 待测试（当前修改后） | tests/learning_content_http.ps1、动态 UI |
| R05 | 视频播放、倍速、字幕、续播、Office/PDF/XLSX 预览 | 待测试（当前修改后） | 媒体 Worker、浏览器媒体、动态 UI |
| R06 | Markdown 正文与可选视频/文档、纯正文课程 | 待测试（当前修改后） | 动态 UI、内容 HTTP |
| R07 | 资料在线查看、目录组织、搜索与管理 | 待测试（当前修改后） | 内容 HTTP、PDF.js/Office 浏览器流程 |
| R08 | 班级、课程和资料讨论，楼层回复、编辑、图片、恢复 | 待测试（当前修改后） | 动态 UI |
| R09 | 浏览器/服务器编码、编码参数、试编码、兼容文件 | 待测试（当前修改后 + 目标环境 NVENC） | 浏览器媒体、媒体 Worker；真实 NVIDIA H.264/HEVC NVENC 仍需硬件流程 |
| R10 | 学习进度、有效时长、完成条件、未完成名单与图表 | 待测试（当前修改后） | tests/learning_content_http.ps1、统计 UI |
| R11 | 多班成员、邀请链接、有效期、人数限制与审批 | 待测试（当前修改后） | tests/classroom_identity_http.ps1、动态 UI |
| R12 | 作业考试、五题型、提交策略、Java 异步判题、SSE | 待测试（当前修改后） | tests/assessment_http.ps1、tests/java-judge/、动态 UI |
| R13 | 考试多维统计、提交率、缺考、知识点、编程表现与导出 | 待测试（当前修改后） | 统计接口与动态 UI |
| R14 | React Router、TanStack Query、Tailwind CSS、shadcn/ui Button/Card 公共组件与统一界面 | 待测试（当前修改后） | pnpm build、跨浏览器 UI |
| R15 | Rust 后端、持久任务、租约恢复及分类并发限制 | 待测试（当前修改后） | 单元测试、媒体/Java/质量/相似度专项 |
| R16 | PC 与手机及 Chromium、Edge、Firefox、WebKit 兼容 | 待测试（当前修改后） | frontend/tests/browser_compatibility.cjs、动态 UI |
| R17 | Rust 质量审阅结构化/文本解析、提示词/额度/优先级、教师计分权重、相似度及相似行位置 | 待测试（当前修改后） | tests/quality_review.integration.ps1、tests/similarity_review.integration.ps1 |
| R18 | AI 助教、班级资料检索/出处、提示词/额度/优先级、考试禁用和学术诚信限制 | 待测试（当前修改后） | tests/assistant_http.ps1 |
| R19 | 评论图片与课程插图静态 WebP、有损/无损、动画/异常图片拒绝、上传进度及回收 | 待测试（当前修改后） | 资产接口、媒体/浏览器流程 |
| R20 | 安全考试名单、学号导入、跨标签页和既有实时连接终止 | 待测试（当前修改后） | tests/assessment_http.ps1、动态 UI |
| R21 | Markdown 可视化/源码/预览、自动保存、修订与纯正文课程 | 待测试（当前修改后） | 动态 UI |
| R22 | 部署、Nginx/Caddy、缓存、备份恢复、容量、台账与交接 | 待测试（当前修改后） | Compose、备份恢复、200 人容量、Full validation |

历史 CI run #179 在提交 `029d6706aa33981a64109b1a33a9fd5cb927d531` 上完整成功，可作为修改前的验证记录。当前代码通过完整 CI 后，才能根据当前测试结果更新上述状态。真实 NVIDIA GPU 和机构实际 CAS/LDAP 仍需要目标部署环境完成完整流程。
