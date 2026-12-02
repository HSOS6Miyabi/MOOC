# 功能实施记录

“已验证”只用于对应范围已经实际运行的功能。后端检查通过不表示浏览器流程或完整功能已完成。

| 编号 | 功能 | 当前状态 | 验证记录 |
| --- | --- | --- | --- |
| R01 | 教学班创建、设置、成员、协作教师及班间隔离 | 已验证 | tests/classroom_identity_http.ps1 的 ClassroomOnly 模式及浏览器检查；CI run #179 对应自动化通过 |
| R02 | CAS、LDAP 登录、统一身份和属性补充 | 待测试（目标环境）；模拟协议已验证 | tests/classroom_identity_http.ps1 的完整及 IdentityOnly 模式已通过；机构实际 CAS/LDAP 仍需完成登录、身份归并和属性映射全流程 |
| R03 | 跨班共享资料集 | 已验证 | 集合与资产权限 HTTP 专项通过，设置及删除恢复浏览器检查通过；CI run #179 对应自动化通过 |
| R04 | 跨班共享课程集、章节及顺序 | 已验证 | 修订历史、恢复及教学班关联设置浏览器检查通过；CI run #179 对应自动化通过 |
| R05 | 视频播放、Office 文档预览 | 已验证 | tests/media_worker.integration.ps1；CI run #179 对应自动化通过 |
| R06 | 课程正文与可选视频、文档 | 已验证 | Markdown、视频及文档专项；CI run #179 对应自动化通过 |
| R07 | 资料在线查看和管理 | 已验证 | Office 转换和 PDF.js PC/手机查看通过；CI run #179 对应自动化通过 |
| R08 | 班级、课程和资料讨论，楼层回复 | 已验证 | 既有回复/多图检查通过|
| R09 | 编码器质量、编码努力程度及浏览器/远程选择 | 待测试（目标环境 NVENC）；其余范围已验证 | tests/media_worker.integration.ps1 与浏览器媒体流程已通过；真实 NVIDIA H.264/HEVC NVENC 仍需硬件流程验证 |
| R10 | 学习进度、阅读时长及统计图表 | 已验证 | tests/learning_content_http.ps1 通过|
| R11 | 多班成员、入班链接、有效期、人数和审批 | 已验证 | tests/classroom_identity_http.ps1；CI run #179 对应自动化通过 |
| R12 | 作业考试、选择/填空/开放题/Java 判题 | 已验证 | tests/assessment_http.ps1 与 tests/java-judge/；五题型、自动保存、刷新恢复及教师评分浏览器检查通过；CI run #179 对应自动化通过 |
| R13 | 考试多维统计与导出 | 已验证 | 接口专项通过|
| R14 | 统一组件与现代界面 | 已验证 | 前端构建通过|
| R15 | Rust 后端及异步持久任务 | 已验证 | 基础 HTTP、单元测试、媒体与 tests/java-judge/、tests/exam-capacity/ 专项；CI run #179 对应自动化通过 |
| R16 | 手机和 PC | 已验证 | CI run #179 对应自动化通过 |
| R17 | JavaExpLLM 参考实现的 Rust 质量审阅 | 已验证 | tests/quality_review.integration.ps1 与 tests/similarity_review.integration.ps1 通过；CI run #179 对应自动化通过 |
| R18 | 提示式 AI 助教，考试期间禁用 | 已验证 | tests/assistant_http.ps1 与 本人作答快照、未开始/未开放/未分配、限额和考试禁用均有自动化检查；CI run #179 对应自动化通过 |
| R19 | 评论附件与课程插图自动 WebP 编码 | 已验证 | 浏览器验证 WebP 格式与多图；CI run #179 对应自动化通过 |
| R20 | 按考试名单启用全站访问限制 | 已验证 | tests/assessment_http.ps1；名单启用与解除浏览器检查通过；CI run #179 对应自动化通过 |
| R21 | Markdown 可视化/源码编辑、纯正文课程 | 已验证 | 已检查双模式切换、图片、保存发布及正文显示；CI run #179 对应自动化通过 |
| R22 | 阶段提交、配置说明、台账与交接 | 已验证当前交付状态 | CI run #179 的 Full validation 成功，实施台账、配置、测试和交接文档已同步 |

当前仓库内可自动化范围已由 CI run #179 验证。R02 的机构实际 CAS/LDAP 与 R09 的真实 NVIDIA NVENC 仍为目标环境待测试项目，记录见 IMPLEMENTATION.md 和 TESTING.md。
