# 实施台账

更新时间：2026-12-03（Asia/Tokyo）。

## 阶段进度

| 阶段 | 内容 | 已通过的检查 | 当前状态 |
| --- | --- | --- | --- |
| 1 | 工程、统一界面、身份、角色、教学班 | Rust/前端构建、课堂接口、CAS/LDAP 模拟协议、主要管理界面 | 已提交 |
| 2 | 共享集合、Markdown、WebP、讨论、Office 预览 | 集合权限、协作、修订恢复、删除恢复、正文双模式、图片及回复、三类 Office 转 PDF、PDF.js PC/手机查看 | 历史专项已通过；修订历史恢复、教学班关联设置和动态 PDF.js 桌面/手机检查已并入最新完整 UI 流程，待最新主分支全流程测试 |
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
| 最新主分支完整自动化 | 身份/课堂、学习/共享内容、作业考试、质量审阅、相似度、浏览器媒体、动态三角色 UI、Java 21/Piston、Java 异步与 UTF-8、生产 Compose、媒体 Worker 生命周期、备份恢复、200 人容量、交付端口均已纳入 CI；旧的固定数据 UI 脚本已删除 | 待测试：当前主分支的 `Full validation` 汇总任务成功，所有依赖任务均为 success |
| 动态 UI 扩展 | 完整流程现已自行创建并清理课程、资料、修订、PDF、作业、考试和角色数据；覆盖 Markdown 源码/富文本切换、多图 WebP、三次修订与旧版恢复、教学班关联设置持久化、PDF.js 1440px/390px、原文件下载开关及 AI 面板重复开关 | 待测试：最新主分支 Browser VP9, upload, and three-role full flow 成功，浏览器运行错误为 0 |
| Java UTF-8 复测 | 验证分支已确认 Java 异步判题、JUnit、人工覆盖和重新评分通过；UTF-8 诊断发现并修复第二个直接 Piston 请求残留固定端口的问题 | 待测试：最新主分支 Java 任务中 UTF-8 请求、数据库任务参数、Piston 输出、数据库结果和 API 返回全部一致 |
| 生产 Compose 与媒体 | 已修复 Compose 测试环境变量优先级；无效 Office 文档在上传入口返回 400，Worker 故障注入改为合法上传后由隔离 Docker 容器修改测试存储文件；媒体日志只收集合成验证结果和可读日志，不扫描 LibreOffice 运行目录 | 待测试：最新主分支 Production Compose and media worker 的 Compose、完整媒体、Worker 生命周期及产物上传全部成功 |
| 部署环境配置 | `.env.example` 已覆盖应用、媒体 Worker、CAS/LDAP、AI、Java 判题、TLS 和远程判题；Compose 已传递媒体工具路径、Java 运行版本及日志配置，CI 增加 Compose 配置解析检查 | 待测试：最新主分支 Build and unit tests 中部署配置检查成功，并由最终 `Full validation` 汇总确认 |
| 备份恢复稳定性 | 隔离 PostgreSQL 测试现在等待容器 PID 1 切换为最终 `postgres` 进程并完成 `SELECT 1`，避免命中官方镜像初始化阶段的临时数据库；Docker 命令失败会保留实际 stderr | 待测试：最新主分支 Backup and restore integration 成功 |
| NVIDIA NVENC 硬件 | 无 GPU 的托管 CI 已检查 Worker 不误报 NVENC；已新增 `tests/nvenc_hardware_ci.mjs` 和手动硬件工作流 `.github/workflows/nvenc-hardware.yml` | 待硬件测试：在带 `self-hosted, linux, x64, nvidia` 标签且可访问 NVIDIA Container Toolkit 的 Runner 上实际完成 H.264 NVENC 与 HEVC NVENC 编码 |
| 机构身份服务 | CAS/LDAP 协议、身份归并和属性映射已通过本地协议模拟自动化 | 待部署环境测试：使用机构实际 CAS 注册和 LDAP 目录完成接入检查 |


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

所有脚本均以仓库根目录为工作目录。开发默认 API 为 127.0.0.1:18300、前端为 http://localhost:5173；各专项使用独立端口或 GitHub Actions PostgreSQL 服务，避免复用生产数据。源码和可重复脚本纳入版本管理，数据库、媒体、会话与测试结果保存在被忽略的 .local / tests/.local 目录，不包含生产凭据。

需求逐项状态见 REQUIREMENTS.md；具体测试范围见 TESTING.md；启动参数见 CONFIGURATION.md；部署与恢复见 DEPLOYMENT.md；接口和交接入口见 API.md、HANDOVER.md。
