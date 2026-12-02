# 功能实施记录

“已验证”只用于对应范围已经实际运行的功能。后端检查通过不表示浏览器流程或完整功能已完成。

| 编号 | 功能 | 当前状态 | 验证记录 |
| --- | --- | --- | --- |
| R01 | 教学班创建、设置、成员、协作教师及班间隔离 | 已验证 | tests/classroom_identity_http.ps1 的 ClassroomOnly 模式及浏览器检查；当前主分支 CI run #179 对应自动化通过 |
| R02 | CAS、LDAP 登录、统一身份和属性补充 | 已验证（模拟协议） | tests/classroom_identity_http.ps1 的完整及 IdentityOnly 模式；机构实际 CAS/LDAP 作为部署环境上线前检查 |
| R03 | 跨班共享资料集 | 已验证 | 集合与资产权限 HTTP 专项通过，设置及删除恢复浏览器检查通过；当前主分支 CI run #179 对应自动化通过 |
| R04 | 跨班共享课程集、章节及顺序 | 已验证 | 修订历史、恢复及教学班关联设置浏览器检查通过；当前主分支 CI run #179 对应自动化通过 |
| R05 | 视频播放、Office 文档预览 | 已验证 | tests/media_worker.integration.ps1；当前主分支 CI run #179 对应自动化通过 |
| R06 | 课程正文与可选视频、文档 | 已验证 | Markdown、视频及文档专项；当前主分支 CI run #179 对应自动化通过 |
| R07 | 资料在线查看和管理 | 已验证 | Office 转换和 PDF.js PC/手机查看通过；当前主分支 CI run #179 对应自动化通过 |
| R08 | 班级、课程和资料讨论，楼层回复 | 已验证 | 既有回复/多图检查通过；CI run #76 验证资料集入班前拒绝、入班后发帖及教师查看；当前主分支 CI run #179 对应自动化通过 |
| R09 | 编码器质量、编码努力程度及浏览器/远程选择 | 已验证 | tests/media_worker.integration.ps1；CI run #76 的浏览器媒体 12 项断言全部通过；当前主分支 CI run #179 对应自动化通过 |
| R10 | 学习进度、阅读时长及统计图表 | 已验证 | tests/learning_content_http.ps1 通过；CI run #76 验证图表与统计 CSV；当前主分支 CI run #179 对应自动化通过 |
| R11 | 多班成员、入班链接、有效期、人数和审批 | 已验证 | tests/classroom_identity_http.ps1；当前主分支 CI run #179 对应自动化通过 |
| R12 | 作业考试、选择/填空/开放题/Java 判题 | 已验证 | tests/assessment_http.ps1 与 tests/java-judge/；五题型、自动保存、刷新恢复及教师评分浏览器检查通过；当前主分支 CI run #179 对应自动化通过 |
| R13 | 考试多维统计与导出 | 已验证 | 接口专项通过；CI run #76 验证图表、CSV 文件名、作业/考试名称和学生数据；当前主分支 CI run #179 对应自动化通过 |
| R14 | 统一组件与现代界面 | 已验证 | 前端构建通过；CI run #76 的三角色完整 UI 37 项断言通过，浏览器运行错误为 0；当前主分支 CI run #179 对应自动化通过 |
| R15 | Rust 后端及异步持久任务 | 已验证 | 基础 HTTP、单元测试、媒体与 tests/java-judge/、tests/exam-capacity/ 专项；当前主分支 CI run #179 对应自动化通过 |
| R16 | 手机和 PC | 已验证 | CI run #76 验证 390px 与 1440px 的学生代码编辑、统计和管理员页面，无横向溢出；当前主分支 CI run #179 对应自动化通过 |
| R17 | JavaExpLLM 参考实现的 Rust 质量审阅 | 已验证 | tests/quality_review.integration.ps1 与 tests/similarity_review.integration.ps1 通过；当前主分支 CI run #179 对应自动化通过 |
| R18 | 提示式 AI 助教，考试期间禁用 | 已验证 | tests/assistant_http.ps1 与 CI run #76 通过；本人作答快照、未开始/未开放/未分配、限额和考试禁用均有自动化检查；当前主分支 CI run #179 对应自动化通过 |
| R19 | 评论附件与课程插图自动 WebP 编码 | 已验证 | 浏览器验证 WebP 格式与多图；当前主分支 CI run #179 对应自动化通过 |
| R20 | 按考试名单启用全站访问限制 | 已验证 | tests/assessment_http.ps1；名单启用与解除浏览器检查通过；当前主分支 CI run #179 对应自动化通过 |
| R21 | Markdown 可视化/源码编辑、纯正文课程 | 已验证 | 已检查双模式切换、图片、保存发布及正文显示；当前主分支 CI run #179 对应自动化通过 |
| R22 | 阶段提交、配置说明、台账与交接 | 已验证当前交付状态 | CI run #179 的 Full validation 成功，实施台账、配置、测试和交接文档已同步 |

当前仓库内功能及自动化已完成并由 CI run #179 验证。真实 NVIDIA GPU 与机构实际 CAS/LDAP 属于目标部署环境检查，记录见 IMPLEMENTATION.md 和 TESTING.md。
