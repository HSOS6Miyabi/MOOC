# 原始实施计划覆盖检查

更新时间：2026-12-03（Asia/Tokyo）。

本文件按项目最初实施计划逐项检查当前实现。新补充功能在本次分支完成完整 CI 前统一标记为“待验证”；目标机构身份系统和 NVIDIA 硬件需要在实际部署环境继续验证。

## 工程与技术方案

| 原始要求 | 当前实现 | 验证入口 |
| --- | --- | --- |
| React、TypeScript、Vite | 已实现 | frontend/package.json、frontend/vite.config.ts |
| React Router | 已实现 | frontend/src/main.tsx |
| TanStack Query | 已实现 | frontend/src/main.tsx |
| Tailwind CSS | 已实现 | frontend/vite.config.ts、frontend/src/style.css |
| shadcn/ui 风格公共组件 | 已实现 | frontend/src/components/ui/button.tsx、frontend/src/lib/utils.ts |
| MDXEditor 双模式 Markdown | 已实现 | frontend/src/components/MarkdownEditor.tsx |
| Apache ECharts | 已实现 | frontend/src/components/Chart.tsx、frontend/src/screens/Statistics.tsx |
| Rust、Axum、Tokio、SQLx、PostgreSQL | 已实现 | backend、Cargo.toml |
| 服务器文件卷统一访问 | 已实现 | backend/src/assets.rs、backend/src/uploads.rs |
| LibreOffice 与 PDF.js | 已实现；本次补充全文搜索和 XLSX 工作表入口，待完整 CI 验证 | backend/src/worker.rs、frontend/src/components/PdfViewer.tsx |
| 多线程 ffmpeg.wasm 与远程 FFmpeg | 已实现；本次补充试编码、模板和 CPU H.264/AAC，待完整 CI 验证 | frontend/src/lib/browserEncoding.ts、frontend/src/components/VideoUpload.tsx、backend/src/worker.rs |
| Monaco 与 CodeMirror | 已实现 | frontend/src/components/JavaAnswer.tsx |
| Java 21 与 JUnit / Piston | 已实现 | deploy/piston、tests/piston-java-runtime.integration.ps1 |
| Rust AI 客户端 | 已实现 | backend/src/llm.rs |
| Linux、Docker Compose、Nginx、WSL2 | 已实现 | compose*.yaml、deploy、tests/compose-deploy |

## 教学组织与身份

| 原始要求 | 当前实现 | 验证入口 |
| --- | --- | --- |
| 管理员、教师、学生与多班角色 | 已验证 | tests/classroom_identity_http.ps1 |
| 教学班成员、协作教师、共享集合、统计 | 已验证 | tests/classroom_identity_http.ps1、tests/learning_content_http.ps1 |
| 邀请链接、有效期、人数、审批、停用 | 已验证 | tests/classroom_identity_http.ps1 |
| CAS 与 LDAP、统一身份、属性映射 | 模拟协议已验证；机构实际系统待目标环境验证 | tests/classroom_identity_http.ps1 |
| 本地应急管理员 | 已验证 | backend/src/auth.rs |
| 教学班归档并保留历史记录 | 已验证 | backend/src/classroom.rs、浏览器流程 |

## 课程、资料与讨论

| 原始要求 | 当前实现 | 验证入口 |
| --- | --- | --- |
| 课程集章节、资料集目录、排序 | 已验证 | tests/learning_content_http.ps1 |
| 班级关联顺序、开放时间、下载权限 | 已验证 | tests/learning_content_http.ps1 |
| 所有者、协作者、发布同步、修订记录 | 已验证 | tests/learning_content_http.ps1 |
| Markdown 正文与可选媒体、纯正文课程 | 已验证 | tests/learning_content_http.ps1、完整 UI 流程 |
| GFM、安全渲染、禁止任意 HTML/JSX | 已验证 | backend/src/content.rs、编辑器测试 |
| 图片上传、粘贴、拖放与本站资源授权 | 已验证 | tests/learning_content_http.ps1、浏览器流程 |
| 草稿自动保存与恢复 | 本次补充，待完整 CI 验证 | frontend/src/screens/Library.tsx、完整 UI 流程 |
| 内容修订与学习修订分别维护 | 本次补充，待完整 CI 验证 | backend/migrations/0012_content_revisions.sql、tests/learning_content_http.ps1 |
| 班级、课程、资料共用讨论模型 | 已验证 | backend/src/discussion.rs、浏览器流程 |
| 楼层回复、引用、分页、教师管理 | 已验证 | backend/src/discussion.rs、frontend/src/components/Discussion.tsx |
| 多图、上传进度、放大、失败重试 | 本次补齐失败重试与真实上传进度，待完整 CI 验证 | frontend/src/components/Discussion.tsx |
| 删除进入应用回收状态并恢复 | 本次补充评论恢复，待完整 CI 验证 | frontend/src/components/Discussion.tsx、完整 UI 流程 |

## 学习、文档与统计

| 原始要求 | 当前实现 | 验证入口 |
| --- | --- | --- |
| 视频播放、倍速、断点、定位、移动全屏 | 已验证 | frontend/src/components/LearningContent.tsx、浏览器媒体测试 |
| WebVTT 字幕 | 本次补充，待完整 CI 验证 | backend/src/assets.rs、backend/src/content.rs、frontend/src/components/LearningContent.tsx |
| DOCX/PPTX/XLSX 预览、翻页、缩放 | 已验证 | tests/media_worker.integration.ps1 |
| PDF 全文搜索 | 本次补充，待完整 CI 验证 | frontend/src/components/PdfViewer.tsx、完整 UI 流程 |
| XLSX 工作表预览入口 | 本次补充，待完整 CI 验证 | backend/src/assets.rs、frontend/src/components/LearningContent.tsx |
| 视频 90%、阅读时长与确认完成 | 已验证 | tests/learning_content_http.ps1 |
| 有效观看区间、拖动不计入观看比例 | 已验证 | tests/learning_content_http.ps1 |
| 学习参与、完成率、有效时长、活跃度、未完成明细 | 已验证 | backend/src/learning.rs、frontend/src/screens/Statistics.tsx |
| 提交率、缺交/缺考、平均分、及格率、成绩分布 | 本次补齐提交率与缺交/缺考汇总，待完整 CI 验证 | backend/src/statistics.rs、frontend/src/screens/Statistics.tsx |
| 题目、知识点、Java 编程题表现 | 本次补齐知识点与 Java 专项汇总，待完整 CI 验证 | frontend/src/screens/Statistics.tsx |
| 多维筛选、明细、CSV 导出 | 已实现；本次扩展活动级导出，待完整 CI 验证 | frontend/src/screens/Statistics.tsx |

## 图片与媒体处理

| 原始要求 | 当前实现 | 验证入口 |
| --- | --- | --- |
| JPEG、PNG、静态 WebP 实际格式检查 | 已验证 | backend/src/assets.rs、tests/media_worker.integration.ps1 |
| 文件大小、像素数量限制 | 已验证 | backend/src/assets.rs |
| WebP 质量 85、无损模式、透明通道、去附加信息 | 已验证 | tests/media_worker.integration.ps1 |
| 图片处理独立并发限制 | 已实现 | IMAGE_CONCURRENCY、backend/src/assets.rs |
| 未关联上传进入回收区并定期清理 | 本次补充，待完整 CI 验证 | backend/src/assets.rs、backend/src/uploads.rs、tests/media_worker.integration.ps1 |
| VP9 CRF/cpu-used | 已验证 | backend/src/media.rs、浏览器媒体测试 |
| H.264/HEVC NVENC | 实现已存在；真实 NVIDIA 硬件待目标环境验证 | tests/nvenc_hardware_ci.mjs |
| 编码参数模板 | 本次补充，待完整 CI 验证 | frontend/src/components/VideoUpload.tsx |
| 短片段试编码与结果对照 | 本次补充，待完整 CI 验证 | frontend/src/components/VideoUpload.tsx、tests/media_worker.integration.ps1 |
| 服务器编码进度、取消、重试、结果 | 已验证 | tests/media_worker.integration.ps1 |
| 视频、文档、媒体信息分别限制并发 | 已实现 | VIDEO_CONCURRENCY、DOCUMENT_CONCURRENCY、MEDIA_METADATA_CONCURRENCY |
| 分片上传、断点恢复、临时分片清理 | 已实现；本次补充分片过期清理，待完整 CI 验证 | backend/src/uploads.rs |
| 保留原视频 | 本次补充浏览器编码原视频关联，待完整 CI 验证 | frontend/src/components/VideoUpload.tsx、backend/src/assets.rs |
| HTTP Range 播放 | 已验证 | backend/src/assets.rs |
| 不兼容设备按需生成 H.264/AAC | 本次补充，待完整 CI 验证 | backend/src/tasks.rs、backend/src/worker.rs、frontend/src/components/LearningContent.tsx |

## 作业、实验、考试与 Java

| 原始要求 | 当前实现 | 验证入口 |
| --- | --- | --- |
| 作业、实验、考试统一模型 | 本次补充实验类型，待完整 CI 验证 | backend/src/assessment.rs、tests/assessment_http.ps1 |
| 单选、多选、填空、开放题、Java | 已验证 | tests/assessment_http.ps1、tests/java-judge |
| 题库知识点、题型、难度分类 | 本次补齐难度及筛选，待完整 CI 验证 | backend/src/assessment.rs、frontend/src/components/QuestionEditor.tsx |
| 固定与随机组卷、题目与选项快照 | 已验证 | tests/assessment_http.ps1 |
| 客观题自动评分、开放题人工评分、复核、重新判分、发布 | 已验证 | tests/assessment_http.ps1 |
| 多次提交、成绩策略、答案公布时间 | 已验证 | tests/assessment_http.ps1 |
| 迟交策略 | 本次补充可配置迟交截止时间，待完整 CI 验证 | backend/src/assessment.rs、tests/assessment_http.ps1 |
| 自动保存、断线恢复、重复提交、超时交卷 | 已验证 | tests/assessment_http.ps1 |
| Java 多文件、.java、ZIP、stdin/JUnit | 已验证 | tests/piston-java-runtime.integration.ps1、tests/java-judge |
| 异步任务立即返回编号 | 已验证 | tests/java-judge |
| SSE 判题与后台任务进度 | 本次补充，待完整 CI 验证 | backend/src/tasks.rs、backend/src/assessment.rs、tests/media_worker.integration.ps1 |
| 租约、心跳、中断恢复、幂等计分 | 已验证 | backend/src/worker.rs、tests/java-judge |
| 判题隔离、资源限制、路径检查 | 已验证 | deploy/piston、tests/piston-java-runtime.integration.ps1 |
| 编译/运行/答案错误/超时/服务故障分类 | 已验证 | tests/java-judge |

## 安全考试

名单、定时启用、统一身份、全站限制、交卷后保持限制、冲突检测、操作记录、随机与乱序、会话限制、复制粘贴、全屏及行为记录均已实现并由 tests/assessment_http.ps1 和完整浏览器流程验证。通用 SSE 在安全考试生效后会停止非考试任务推送；考试内 Java SSE 使用作答范围授权继续工作。本次 SSE 行为待完整 CI 验证。

## Rust 代码审阅与相似度

结构化评分、文本分数兼容、项目与范围校验、1/3/5 轮中位数、有限重试、格式纠正、独立任务队列、教师复核、成绩独立、模板代码排除和相似位置展示均已实现并通过质量审阅与相似度专项测试。Java、质量审阅和相似度分别使用独立并发限制。

## AI 助教

| 原始要求 | 当前实现 | 验证入口 |
| --- | --- | --- |
| PC 侧面板、手机全屏对话 | 本次补充手机全屏布局，待完整 CI 验证 | frontend/src/components/AskAI.tsx |
| 课程/实验上下文 | 已实现 | backend/src/assistant.rs |
| 附带选中文本、报错、本人代码 | 本次补充，待完整 CI 验证 | backend/src/assistant.rs、完整 UI 流程 |
| 检索 Markdown、Office 文档文本、字幕、实验说明 | 本次补齐 Office 文档文本与字幕，待完整 CI 验证 | backend/src/assets.rs、backend/src/assistant.rs |
| 回答标注资料出处 | 已实现 | backend/src/assistant.rs、frontend/src/components/AskAI.tsx |
| 禁止完整可提交答案与多轮套取 | 已验证 | tests/assistant_http.ps1 |
| 隐藏答案、隐藏测试、他人提交、教师报告隔离 | 已验证 | tests/assistant_http.ps1 |
| 请求分类、权限过滤、输出检查 | 已验证 | tests/assistant_http.ps1 |
| 考试期间禁用 | 已验证 | tests/assistant_http.ps1 |

## 接口、界面与兼容

REST API、OpenAPI、前端 TypeScript 类型、异步任务状态、会话访问模式、共享组件均已实现。移动端导航已补充抽屉模式，待完整 CI 验证。浏览器兼容自动化覆盖桌面 Chrome、Edge、Firefox、WebKit，以及 Android Chrome 与 iOS Safari，待本次完整 CI 验证。

## 容量、部署与恢复

200 人并发考试、Compose 部署、非 root 运行、备份恢复已具有自动化流程。本次容量脚本增加 100 次普通认证接口请求，并要求 P95 小于 500 毫秒，待完整 CI 验证。

## 目标环境仍需执行

| 项目 | 原因 | 验证方式 |
| --- | --- | --- |
| 机构 CAS/LDAP | 需要学校实际 CAS 服务、LDAP 目录和属性映射 | 使用目标机构账号完成登录、身份归并和属性同步全流程 |
| NVIDIA H.264/HEVC NVENC | GitHub 托管 Runner 没有目标 NVIDIA GPU | 在带 self-hosted、linux、x64、nvidia 标签并配置 NVIDIA Container Toolkit 的 Runner 上执行 .github/workflows/nvenc-hardware.yml |

本次新增与调整的功能只有在验证分支完整 CI 通过后，才会在实施台账中更新为“已验证”。
