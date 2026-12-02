# 实施台账

更新时间：2026-12-02（Asia/Singapore）。

## 阶段进度

| 阶段 | 内容 | 已通过的检查 | 当前状态 |
| --- | --- | --- | --- |
| 1 | 工程、统一界面、身份、角色、教学班 | Rust/前端构建、课堂接口、CAS/LDAP 模拟协议、主要管理界面 | 已提交 |
| 2 | 共享集合、Markdown、WebP、讨论、Office 预览 | 集合权限、协作、修订恢复、删除恢复、正文双模式、图片及回复、三类 Office 转 PDF、PDF.js PC/手机查看 | 主要专项通过 |
| 3 | 视频、分片上传、编码、学习记录 | 服务器 VP9、尺寸和帧率、任务取消/超时/重试、有效学习及统计接口 | 浏览器 VP9 自建核心构建与复测尚未完成；上传取消调整待复测 |
| 4 | 作业考试、Java 判题、安全考试 | 五题型、快照、会话、自动保存、评分、重新评分保留人工覆盖、真实 Java 队列、中文、JUnit、安全名单及解除 | 后端和主要浏览器专项通过，已提交 |
| 5 | Rust AI 质量审阅、相似度、AI 助教 | 分项解析、格式修正、多轮中位数、独立报告、相似度、辅导限制及考试禁用 | 主要专项通过；最新作答快照上下文范围调整待回归 |
| 6 | 图表、部署、恢复、容量、完整流程 | 学习/成绩统计、Compose 部署、非 root 存储、备份恢复、200 名学生并发考试 | 三角色 PC/手机流程已实际操作通过，可从空业务数据重跑的完整脚本正在复跑 |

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

## 浏览器及界面检查

教师建课与发布、学生入班、阅读、评论与回复、作业自动保存和提交、教师评分、统计、安全考试全屏作答、提交后限制及教师解除，已通过实际 Playwright 操作。PC 和 390px 手机的代码编辑器、PDF.js、课程讨论、统计与管理员页面已检查；PDF.js 和 AI 面板开关的最新复测通过。

角色回归脚本已完成教师 5 项、学生 6 项、管理员 3 项检查。另有从空业务数据建立完整教学流程的脚本，当前仍在执行和调整，尚未计为完整自动化通过。脚本位于 frontend/tests/，会话参数和生成结果保存在被忽略的 .local 目录。

## 当前未完成项目

| 项目 | 当前工作 | 完成时需要确认的结果 |
| --- | --- | --- |
| 浏览器 VP9 | deploy/wasm/Build.ps1 正在 Ubuntu2 构建带显式主栈与 pthread 栈的多线程核心；已经进入基础镜像和依赖构建阶段 | 实际 VP9 编码完成，CRF/努力参数生效，尺寸与帧率保持，输出播放、取消与延迟加载通过 |
| 上传取消 | 请求和上传已接入 AbortSignal | multipart/分片取消及继续上传通过 |
| AI 作业上下文 | 学生上下文仅使用本人已经开始的作答快照 | 未开放与未分配题目不发送给模型，原有辅导与考试限制回归通过 |
| 完整 UI 自动化 | 从空业务数据建立三角色教学流程的脚本正在复跑 | 完整流程、图表与导出、PC/手机结果保存并可重复运行 |
| 交付服务 | 等完整 UI 流程释放测试环境后统一切换 | 最新 API18300、Vite5173、真实 Java Worker 和媒体 Worker 健康运行 |
| 最终提交 | 已有阶段提交，后续修改待验证后提交 | 最新源代码、构建配置、文档、测试脚本齐备；运行产物与凭据排除 |

NVENC 的实际硬件检查需在提供 TITAN RTX 的服务器上进行；当前已实现能力检测、编码参数及 GPU 容器配置。

## 版本记录

| 提交说明 | 状态 |
| --- | --- |
| feat: establish application foundation and handover records | 已提交 |
| feat: add identity, shared content and media task services | 已提交 |
| feat: add assessments, Java judging, tutoring and analytics | 已提交，包含 95 个路径 |
| 最新浏览器核心、上下文范围及最终测试整理 | 待对应检查完成后提交 |

## 环境与交接入口

项目目录为 C:\Work-Station\CppProjects\SmartCourse。主 PostgreSQL 为 Ubuntu2 内 smartcourse-postgres，映射端口15432；真实 Java21 Piston 保留在本机18321。最终开发入口目标为 http://localhost:5173，API目标为127.0.0.1:18300，服务切换尚未完成。

当前测试分别使用18303、18314/18315与5174、媒体18310与5175等独立端口。源码和可重复脚本纳入版本管理，数据库、媒体、会话与测试结果保存在本机忽略目录，不包含生产凭据。

需求逐项状态见 REQUIREMENTS.md；具体测试范围见 TESTING.md；启动参数见 CONFIGURATION.md；部署与恢复见 DEPLOYMENT.md；接口和交接入口见 API.md、HANDOVER.md。
