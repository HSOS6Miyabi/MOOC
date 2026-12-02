# 实施台账

更新时间：2026-12-02（Asia/Tokyo）。

## 阶段进度

| 阶段 | 内容 | 已通过的检查 | 当前状态 |
| --- | --- | --- | --- |
| 1 | 工程、统一界面、身份、角色、教学班 | Rust/前端构建、课堂接口、CAS/LDAP 模拟协议、主要管理界面 | 已提交 |
| 2 | 共享集合、Markdown、WebP、讨论、Office 预览 | 集合权限、协作、修订恢复、删除恢复、正文双模式、图片及回复、三类 Office 转 PDF、PDF.js PC/手机查看 | 主要专项通过 |
| 3 | 视频、分片上传、编码、学习记录 | 服务器 VP9、尺寸和帧率、任务取消/超时/重试、有效学习及统计接口；浏览器 VP9、播放、取消、multipart 取消和分片续传 | 已验证；CI run #76 的浏览器媒体 12 项断言全部通过 |
| 4 | 作业考试、Java 判题、安全考试 | 五题型、快照、会话、自动保存、评分、重新评分保留人工覆盖、真实 Java 队列、中文、JUnit、安全名单及解除 | 后端和主要浏览器专项通过，已提交 |
| 5 | Rust AI 质量审阅、相似度、AI 助教 | 分项解析、格式修正、多轮中位数、独立报告、相似度、辅导限制及考试禁用 | 已验证；CI run #76 的 AI 上下文回归通过，既有质量审阅与相似度专项通过 |
| 6 | 图表、部署、恢复、容量、完整流程 | 学习/成绩统计、Compose 部署、非 root 存储、备份恢复、200 名学生并发考试、三角色完整浏览器流程 | 已验证；CI run #76 的三角色完整 UI 37 项断言及交付媒体 10 项断言全部通过 |

## 已运行的检查

| 范围 | 结果 | 可重复脚本或记录 |
| --- | --- | --- |
| 基础 | cargo check 通过，6 项单元测试通过；前端 TypeScript/Vite 构建通过 | backend/src/domain.rs、frontend/package.json |
| 身份与教学班 | 成员、邀请、审批、人数与有效期、班间权限、角色、CAS/LDAP 统一身份通过 | tests/classroom_identity_http.ps1 |
| 共享内容与学习 | 完整编辑、修订、旧插图恢复、删除恢复、直接资产权限、学习区间/去重/完成及统计策略通过 | tests/learning_content_http.ps1 |
| 媒体 | DOCX/PPTX/XLSX 转 PDF、中文字体、透明 WebP、服务器 VP9 尺寸/帧率、取消、超时和重试通过 | tests/media_worker.integration.ps1 |
| 作业与考试 | 题库、快照、随机、版本、会话、提交、人工评分、重新评分、安全模式及超时提交通过 | tests/assessment_http.ps1 |
| Java 运行环境 | 多文件、输入输出、中文、编译与资源限制、JUnit 正确和部分得分、权限限制通过 | tests/piston-java-runtime.integration.ps1 |
| Java 异步任务 | 实际请求、入队、Worker、Piston、成绩持久化、调试、重试及人工覆盖保留通过 | tests/java-judge/ |
| AI 助教 | 概念回答、代做拒绝、多轮历史、回复检查、权限、限额、考试禁用通过 | tests/assistant_http.ps1 |
| AI 代码审阅 | 严格评分解析、格式修正、有限重试、1/3/5 轮中位数、取消、租约、教师权限及成绩独立通过 | tests/quality_review.integration.ps1 |
| 相似度 | 阈值、权限、取消重试、命名/注释归一化、初始代码排除、最近提交和结果字段通过 | tests/similarity_review.integration.ps1 |
| 备份恢复 | 空数据库及文件恢复、非空目标保护通过 | tests/backup-restore.integration.ps1 |
| 容器部署 | 构建、health、UID10001、上传、DOCX 转 PDF、响应头、JSON404、配置传递及存储初始化通过 | tests/compose-deploy/ |
| 并发考试 | 会话、开始、保存、提交各 200/200，HTTP/传输错误为 0，200 份成绩正确 | tests/exam-capacity/ |
| CI run #76（ea1429af7046276b710f97e519539d8af614ee3b） | 基础构建、AI 上下文、真实 Java 21/Piston、浏览器媒体与上传、三角色完整 UI、交付端口媒体 Worker 全部通过 | GitHub Actions #46914917824；浏览器媒体 12 项、完整 UI 37 项、Java 10 项、交付媒体 10 项均通过 |

## 浏览器及界面检查

教师建课与发布、学生入班、阅读、评论与回复、作业自动保存和提交、教师评分、统计、安全考试全屏作答、提交后限制及教师解除，已通过实际 Playwright 操作。PC 和 390px 手机的代码编辑器、PDF.js、课程讨论、统计与管理员页面已检查；PDF.js 和 AI 面板开关的最新复测通过。

角色回归脚本已完成教师 5 项、学生 6 项、管理员 3 项检查。从空业务数据建立完整教学流程的脚本覆盖课程、资料集权限与讨论、作业、AI 上下文、人工评分、安全考试、图表、统计 CSV、管理员角色以及 PC/手机宽度检查。CI run #76（提交 ea1429af7046276b710f97e519539d8af614ee3b）中，该流程 37 项断言全部通过；390px 与 1440px 页面宽度检查通过，浏览器运行错误为 0。

## 当前未完成项目

| 项目 | 当前工作 | 完成时需要确认的结果 |
| --- | --- | --- |
| 构建缓存脚本 | FFmpeg 固定 Release 恢复与源码校验已通过；Piston `Get-Image.ps1` 已加入固定资产 SHA-256、镜像 ID 标记和损坏标记自动恢复检查 | 待测试：最新主分支 CI 必须通过 Piston Release 镜像恢复、身份标记修复、源码包校验和 Java 21 实际运行 |
| 跨平台集成回归 | 课堂/身份、学习/共享内容、作业考试、质量审阅、相似度、备份恢复脚本已改为 Windows/Linux 可运行；CI 已新增 core HTTP、analysis、backup/restore 作业 | 待测试：最新主分支 CI 中上述新增作业全部成功，且测试数据、容器和临时数据库清理成功 |
| 生产容器构建 | CI 已新增带 Buildx 缓存的生产镜像构建，并检查 UID 10001、SmartCourse 可执行文件和前端产物 | 待测试：最新主分支 CI 的 Production container image 作业成功 |
| 最终文档与提交状态 | 业务模块已按 run #76 更新为已验证；其后仅构建基础设施、测试脚本和文档发生变化 | 待测试：最新主分支 CI 全部通过后记录最终提交与运行编号 |

NVENC 的实际硬件检查需在提供 TITAN RTX 的服务器上进行；当前已实现能力检测、编码参数及 GPU 容器配置。

## 构建缓存

- 浏览器 FFmpeg 运行时与固定上游源码已发布到 Release `build-cache-ffmpeg-wasm-4519c1d`。日常构建使用 `deploy/wasm/Get-Runtime.ps1` 或 `deploy/wasm/Build.ps1` 直接恢复预编译运行时；只有显式使用 `Build.ps1 -Rebuild` 时才从 Release 中的固定源码包重新构建，并复用 Buildx 层缓存。
- Piston Java 21/JUnit 镜像与对应源码已发布到 Release `build-cache-piston-java21-v1`。日常 CI 通过 `deploy/piston/Get-Image.ps1` 恢复镜像；显式 `-Rebuild` 时使用 Release 中的源码包重新构建。
- CI 复用 Rust 编译缓存、同一次工作流构建出的 SmartCourse 二进制、pnpm 缓存、Playwright 浏览器缓存和 Release 下载缓存，避免各回归任务重复执行昂贵构建。
- 以上缓存项已经建立并加入自动校验；业务模块是否完成仍以各自完整流程测试结果为准。

## 版本记录

| 提交说明 | 状态 |
| --- | --- |
| feat: establish application foundation and handover records | 已提交 |
| feat: add identity, shared content and media task services | 已提交 |
| feat: add assessments, Java judging, tutoring and analytics | 已提交，包含 95 个路径 |
| 浏览器核心、上下文范围、完整 UI 与 CI 自动化整理 | 已提交；业务全流程在 CI run #76 通过 |

## 环境与交接入口

项目目录为 C:\Work-Station\CppProjects\SmartCourse。主 PostgreSQL 为 Ubuntu2 内 smartcourse-postgres，映射端口15432；真实 Java21 Piston 保留在本机18321。交付端口 http://localhost:5173 与 API 127.0.0.1:18300 已在 CI run #76 的真实媒体 Worker 流程中验证。

当前测试分别使用18303、18314/18315与5174、媒体18310与5175等独立端口。源码和可重复脚本纳入版本管理，数据库、媒体、会话与测试结果保存在本机忽略目录，不包含生产凭据。

需求逐项状态见 REQUIREMENTS.md；具体测试范围见 TESTING.md；启动参数见 CONFIGURATION.md；部署与恢复见 DEPLOYMENT.md；接口和交接入口见 API.md、HANDOVER.md。
