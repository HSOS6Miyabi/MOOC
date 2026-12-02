# 实施台账

更新时间：2026-12-02（Asia/Singapore）。

## 阶段进度

| 阶段 | 目标 | 当前状态 |
| --- | --- | --- |
| 1 | 工程、认证、角色、教学班 | 后端、身份协议及主要管理界面检查通过，已提交 |
| 2 | 集合、Markdown、WebP、讨论、预览 | 主要界面及媒体转换通过；集合设置、修订恢复及删除恢复通过；PDF.js 手机布局复查中 |
| 3 | 视频编码、上传播放、学习记录 | 远程编码与任务控制通过；学习记录与统计接口通过，浏览器多线程编码专项进行中 |
| 4 | 作业考试、Java 判题、安全考试 | 接口与五题型浏览器检查通过，Java 21 运行包十项及完整资源参数检查通过；真实异步队列、中文输入输出、人工覆盖与重新评分检查通过 |
| 5 | Rust 质量审阅、相似度、AI 助教 | AI 接口模拟检查通过，Rust 质量审阅与相似度异步专项通过，AI 上下文及限制通过 |
| 6 | 图表、部署、恢复、容量与完整流程 | 图表、导出及部署已编写，备份恢复检查通过，200 名学生并发考试检查通过，最终浏览器完整流程进行中 |

## 已运行的检查

| 范围 | 结果 | 脚本或记录 |
| --- | --- | --- |
| 后端基础 | cargo check、6 项单元测试通过 | backend/src/domain.rs |
| 教学班与身份 | 成员、协作教师、邀请、审批、班间权限、CAS/LDAP、统一账号通过 | tests/classroom_identity_http.ps1 |
| 主要前端流程 | 教学班、共享课程、Markdown 双模式、正文插图、讨论多图与回复、管理员角色、390px 布局通过 | 浏览器检查 |
| 媒体 | DOCX/PPTX/XLSX 转 PDF、中文字体、透明 WebP、视频信息及 VP9 尺寸和帧率通过 | tests/media_worker.integration.ps1 |
| 任务控制 | 运行中取消、文档超时、三次失败后的重试、进程组清理通过 | 媒体专项脚本 |
| Java 21 运行包 | 多文件、UTF-8、输入输出、编译错误、运行限制、JUnit 完整与部分评分、权限限制及评分结果保护十项检查通过 | tests/.local/piston-java-validation.ps1 与对应 JSON |
| 考试接口 | 题库、题目快照、随机抽题、作答版本、提交、人工评分、重新评分、会话重置、成绩隐藏及安全考试名单与解除通过 | tests/assessment_http.ps1，含超时自动提交通过 |

| AI 助教 | 概念回答、代做拒绝、多轮历史、输出检查、访问权限、请求限额和考试禁用通过 | tests/assistant_http.ps1 |
| 备份恢复 | 独立 PostgreSQL 与文件恢复、非空数据库与目录保护通过 | tests/.local/backup-restore-validation |

| Rust 质量审阅 | 严格分项解析、格式修正、有限重试、1/3/5 轮中位数、权限、取消和租约检查通过，作答成绩保持独立 | tests/quality_review.integration.ps1 |

| 内容与学习 | 集合及课程完整编辑、旧插图修订恢复、删除恢复、直接资产权限、学习去重与完成、统计成绩策略通过 | tests/learning_content_http.ps1 |
| 代码相似度 | 阈值、权限、取消重试、无模型配置执行、更名与注释、初始代码排除、最近提交及结果字段检查通过 | tests/similarity_review.integration.ps1 |

| Java 异步队列 | 请求、入队、Worker、Piston、评分持久化、中文输入输出、JUnit 部分得分、编译失败、隐藏测试保护、失败重试及人工覆盖保留通过 | tests/java-judge/ |
| 并发考试 | 会话验证、开始、保存及提交各 200/200，HTTP 和传输错误为 0，200 份成绩正确 | tests/exam-capacity/exam-capacity.integration.ps1 |

## 当前实现

后端使用 Rust、Axum、PostgreSQL。持久任务使用数据库租约、心跳、重试及取消状态；媒体与判题 Worker 可分别运行。源文件保留，转换文件另行保存。上传采用 8 MiB 分片并可恢复。

共享课程和资料按集合发布，教学班关联集合。正文使用 Markdown，保存净化后的 HTML；插图和评论图片转为 WebP。文档由 LibreOffice 转 PDF。学习事件记录观看区间和有效阅读时长。

作业与考试共用题目、作答和评分模型。题目在开始作答时保存独立快照，自动评分与人工评分共存；Java 判题进入异步队列。重新评分采用独立版本，旧任务不能覆盖新的评分。安全考试按名单和统一时间限制学生访问，提交后持续限制至统一结束或教师解除。

前端已接入考试编辑、五类题型、作答自动保存、教师评分、安全考试名单管理和指定考试入口。Java 编辑器在 PC 使用 Monaco，在手机使用 CodeMirror，均按需加载。五类题型、自动保存后刷新恢复、教师评分、安全考试进入与解除、PC 和手机代码编辑器均通过浏览器专项检查。

## 开发服务与部署

- 工作目录：C:\Work-Station\CppProjects\SmartCourse。
- 开发 API：127.0.0.1:18300；隔离考试测试 API：127.0.0.1:18303。
- Vite：localhost:5173，写请求来源须与 PUBLIC_URL 一致。
- Ubuntu2 中 PostgreSQL 容器 smartcourse-postgres，开发映射端口 15432。本机数据库连接采用 127.0.0.1。
- Compose 文件：compose.yaml、compose.app.yaml、compose.judge.yaml、compose.judge-worker.yaml。
- Java 运行包目录：deploy/piston；测试 Piston 映射至 127.0.0.1:18321，生产示例映射至 127.0.0.1:18320。
- 管理员密钥通过 ADMIN_TOKEN 设置，长度至少 32 个字符。

## 交接与后续工作

详细需求状态见 REQUIREMENTS.md，配置见 CONFIGURATION.md，最终测试范围见 TESTING.md。

浏览器多线程编码、完整集合管理、学习与考试图表、导出、Rust 代码质量审阅、代码相似度及部署配置已编写，相关专项检查正在进行。备份及空库恢复、非空目标保护已通过独立容器检查。200 名学生并发考试已通过，最终浏览器完整流程正在执行。全部业务功能完成后，使用 Playwright 检查三种角色的 PC 和手机完整流程，保留脚本与结果。
