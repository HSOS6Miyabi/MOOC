# 测试记录

更新时间：2026-12-03。

## 已通过的基础检查

| 检查 | 结果 |
| --- | --- |
| cargo check --workspace | 通过；最终新增功能仍需按后续批次复查 |
| cargo test --workspace | 6 项通过，覆盖区间合并、客观题评分、隐藏答案和 VP9 参数 |
| frontend 的 pnpm build | TypeScript 及 Vite 构建通过，包括 Markdown 编辑器与角色管理界面 |
| Docker runtime 构建 | Rust release、前端、LibreOffice、FFmpeg 和 Noto CJK 镜像构建成功 |

前端大型功能按需加载：Markdown 编辑器、PC 代码编辑器、统计模块和浏览器 FFmpeg 运行时均采用按需加载。浏览器 FFmpeg 运行时使用 FFmpeg 9.0.2 / Emscripten 6.0.10 的多线程构建，只在开始浏览器编码时请求。

## 构建缓存检查

- Release `build-cache-ffmpeg-wasm-4519c1d` 保存浏览器 FFmpeg 预编译运行时、固定上游源码和 SHA-256 清单。CI 会先验证仓库内提交的运行时，再恢复 Release 运行时，并验证固定源码包。PowerShell 部署脚本也会执行语法解析检查。
- `deploy/wasm/Build.ps1` 默认恢复 Release 运行时；显式 `-Rebuild` 才从 Release 中的固定源码重新构建，并使用 Buildx 缓存。
- Release `build-cache-piston-java21-v1` 保存 Piston Java 21/JUnit 镜像、固定源码、构建元数据和 SHA-256 清单。CI 优先恢复镜像，不在正常回归中重复构建。
- 同一次 CI 中，Rust 应用二进制只构建一次，后续 AI、浏览器、Java 和媒体回归复用该产物；pnpm、Playwright、Cargo 和 Release 下载均使用缓存。

构建缓存通过不表示业务模块完成。浏览器编码、上传、完整 UI 和交付服务仍以对应完整流程的实际测试结果更新状态。

## 课堂 HTTP 与数据库检查

测试脚本：tests/classroom_identity_http.ps1。ClassroomOnly 模式约 70 项行为检查通过，包括：

- 管理员登录、班级创建与设置。
- 教师、学生、管理员权限和跨班访问。
- 班级所有者保护、成员添加与审核。
- 邀请停用、到期、人数上限和重复入班不重复计数。
- 管理员授权及自身权限保护。
- 写请求的来源检查和禁止缓存响应。

使用本机合成用户和教学班，测试后清理数据库记录。该批次不包含后续新增的学习、媒体任务和分片上传流程。

## 浏览器检查

使用 Playwright 检查实际页面，已通过：

- 管理员登录、教学班创建、设置保存及成员添加。
- 邀请链接的审核、人数限制和状态切换。
- 共享课程集创建、发布、关联教学班及正文展示。
- Markdown 源码与可视化切换，标题、加粗、列表及图片插入。
- 实际 PNG 上传后的 WebP 返回及图片显示。
- 班级自由讨论、课程讨论、回复引用及两张图片的评论。
- 用户搜索和角色修改，当前管理员权限保护。
- 390px 手机窗口下讨论页面没有横向溢出。
- 当前页面刷新后控制台没有新增错误，图标请求正常。

考试浏览器专项另见下文；学习计时及编码专项单独执行。

## 最新完整业务验证

CI run #76（GitHub Actions 46914917824，提交 `ea1429af7046276b710f97e519539d8af614ee3b`）全部通过。该提交之后到业务状态更新时没有业务代码或业务测试脚本变化，仅修改 CI、构建缓存脚本和文档。

- 浏览器媒体：12 项断言全部通过。实际 MP4 经浏览器 FFmpeg 9.0.2 转为 VP9 + 48 kHz Vorbis，96×54、12 fps 保持一致；Chromium 可播放；编码取消、multipart 上传取消、分片取消后续传和按需加载全部通过。
- 三角色完整 UI：37 项断言全部通过。覆盖教师、学生、管理员，课程与资料集、入班前权限拒绝、讨论、作业、Java 编辑、AI 作业上下文、人工评分、安全考试、统计图表、CSV 导出以及 390px/1440px 页面宽度；浏览器运行错误为 0，除预期的资料讨论 403 外没有异常写请求。
- Java 21/Piston：10 个直接运行用例全部通过，真实 judge Worker 持久化 Java 任务通过。
- 交付端口媒体：10 项断言全部通过。API 18300、Vite 5173、真实媒体 Worker、ffprobe 和 VP9 输出均正常。
- AI 作业上下文：专项回归通过，未开始、未开放和未分配题目场景均由自动化检查。


## 当前主分支验证范围

CI 已扩展为统一的 `Full validation` 汇总，只有下列全部任务成功时才通过：

- FFmpeg Release 运行时、固定源码、PowerShell/Python/Node 测试脚本语法检查。
- Rust `cargo fmt --check`、`cargo check`、`cargo test`、应用构建及前端构建。
- CAS/LDAP 模拟协议、教学班、共享内容、学习统计、作业考试和安全考试 HTTP 回归。
- AI 助教上下文、质量审阅和相似度。
- 浏览器 VP9、上传取消与续传、三角色动态完整 UI。
- Piston Java 21、直接 UTF-8/JUnit、Java 异步判题、失败重试和端到端 UTF-8。
- 生产 Compose、完整媒体 Worker、取消/超时/进程清理生命周期；无效 Office 文档必须在上传入口返回 400，Worker 故障通过合法上传后破坏隔离存储文件注入。
- 部署环境样例和应用/同机判题/远程判题/TLS 代理 Compose 配置解析。
- 备份恢复、200 名学生并发考试、API 18300/Vite 5173 交付媒体流程。
- 无 GPU 托管 Runner 上的 NVENC 能力误报检查。

动态 UI 流程已经加入三次内容修订、修订 1 恢复到编辑器、教学班关联设置持久化、动态 PDF 上传、PDF.js 1440px 与 390px 渲染、PDF 文本层、禁止原文件下载，以及 AI 面板连续开关。旧的固定日期/固定账号 UI 脚本已经删除。以上新增范围在最新主分支完整 CI 成功前仍按待测试记录。

生产 Compose 回归已经确认随机生成的验证环境不会被 GitHub Actions 顶层环境变量覆盖。媒体集成同时验证上传结构校验和 Worker 故障恢复：无效 DOCX 在入口返回 400，合法 DOCX 上传后由一次性 root 容器仅在隔离测试存储中替换源文件，以验证 Worker 失败、进程清理和人工重试恢复。日志产物只收集验证 JSON、容器日志、合成清单和下载结果，避免读取 LibreOffice 私有运行目录。部署配置已补齐环境样例和 Worker 参数，并加入 `docker compose config --quiet` 检查。上述改动在最新主分支 `Full validation` 成功前仍按待测试记录。

Markdown 双模式自动化按 MDXEditor 3.55.0 上游浏览器测试一致的 `radio` 语义定位 `Source mode` 和 `Rich text`，源码区使用 `.mdxeditor-source-editor .cm-content`，随后验证源码修改在富文本模式保留。该修订与多图 WebP、修订历史、教学班关联设置和 PDF.js 动态检查仍以最新完整浏览器流程结果为准。

真实 NVIDIA 编码使用 `.github/workflows/nvenc-hardware.yml` 和 `tests/nvenc_hardware_ci.mjs`。该工作流需要带 `self-hosted, linux, x64, nvidia` 标签的 Runner，实际检查 H.264 NVENC 和 HEVC NVENC；未在真实 GPU 上运行前不计为已验证。



## 媒体服务已通过的检查

在独立 Docker 环境运行实际转换，已检查 DOCX、PPTX、XLSX 到 PDF，中文正文提取及 Noto CJK 字体嵌入，透明 WebP，源视频信息和 VP9 编码后的尺寸、帧率。运行中取消转换、子进程清理及手动重试也已通过首批检查。

更新镜像的定向生命周期检查也已通过：测试专用转换程序产生可观察的子进程，验证运行中取消、5 秒超时后三次失败、进程组清理，以及修复后手动重试成功。真实文档转换和故障注入分别验证。

这些结果来自对应批次镜像，不覆盖之后新增的 Office 上传结构校验和 Docker 构建缓存优化；相关检查留待下一批。媒体测试脚本为 tests/media_worker.integration.ps1，临时日志保存在 tests/.local/，测试容器已停止。

## 身份协议检查

已通过 tests/classroom_identity_http.ps1 的完整模式及 IdentityOnly 模式，覆盖本地 CAS/LDAP 登录、canonical uid 身份归并和资料查询。最终后端 cargo check、cargo test 通过。协议测试使用本机模拟服务；机构实际 CAS 注册和目录属性通过部署配置接入。

Windows 开发连接 WSL2 PostgreSQL 时，DATABASE_URL 使用 127.0.0.1；Docker 服务之间使用 postgres 服务名。

## 考试与 Java

- tests/assessment_http.ps1 通过题库、快照、随机抽题、会话、版本、提交、人工评分、重新评分、成绩隐藏、安全考试名单、冲突、解除及超时自动提交。
- 浏览器专项通过五题型创建与作答、自动保存与刷新恢复、教师评分及安全考试进入和解除。桌面 Monaco 与 390px 手机 CodeMirror 均可编辑并保存。
- Java 21 运行包在独立 Piston 容器通过十项测试，包括多文件、UTF-8、输入输出、错误及资源限制、JUnit 评分和权限限制。随后使用与 Rust 执行器完全一致的六项资源参数检查标准输入输出和 JUnit，均返回成功。

## Java 异步队列与中文

可重复脚本位于 tests/java-judge/。独立 API、数据库、Worker 和 Piston 完成实际 start、save、run、submit、后台评分及成绩查询。JUnit 全对、部分通过和编译失败的成绩均正确写入；失败任务可重试，人工覆盖在重新评分后保留，隐藏测试不返回学生。

Java 运行包固定 UTF-8 文件与标准输入输出编码。中文在请求、任务参数、Piston 输出、任务结果和 API 响应中保持完整，中文 stderr 与 JUnit 同样通过。运行包脚本在镜像构建时统一为 LF。

## 200 名学生并发考试

可重复脚本位于 tests/exam-capacity/。使用独立 API 18304 和 PostgreSQL 15433，200 名学生同时执行会话验证、开始作答、保存及提交。四类请求各 200/200，HTTP 与传输错误均为 0，数据库中 200 份客观题答卷全部正确评分。

本次环境下，各阶段 p95 延迟分别为 51.71、16.10、21.41、16.55 毫秒。该场景不执行 Java 编译任务；Java 资源限制与队列行为分别测试。结果位于 tests/.local/exam-capacity-validation。

## AI 助教

使用 tests/assistant_http.ps1 与本地 OpenAI 兼容服务模拟检查。概念回答、直接代做拒绝、多轮拼接答案拒绝、不适当输出拦截、历史及跨用户权限、每分钟五次限额、考试作答期间禁用和交卷后恢复均通过。作业题目上下文检查确认只发送公开字段，答案、解释及隐藏测试均不发送给模型；界面专项继续检查。

## 内容与学习统计

tests/learning_content_http.ps1 通过集合及课程完整编辑、携带 deleted:false 的更新、协作教师旧插图修订恢复、集合删除和恢复前后的直接资产访问、有效阅读、观看区间、重复事件、完成确认，以及统计与成绩公布规则。

## Rust 代码质量审阅

测试脚本为 tests/quality_review.integration.ps1，模型模拟服务为 tests/quality_mock.py。使用独立数据库、API 和 Worker 检查有效评分、严格末行解析、负分与单项越界、一次格式修正、有限调用、1/3/5 轮中位数、教师与学生权限、取消及租约替换，全部通过。报告写入后，作答 score 和 grading 不发生变化。

## 代码相似度

tests/similarity_review.integration.ps1 通过阈值边界、学生访问限制、取消及重试、无模型和 Java 服务时的独立执行、标识符更名与注释、结构差异、初始代码与短代码排除、最近提交及同题不同学生配对。报告不含源码，作答成绩保持独立。

## 备份恢复

在独立 PostgreSQL 容器及数据卷检查 deploy/Backup.ps1 和 deploy/Restore.ps1。备份及空库恢复通过，恢复后的 SQL 行与文件内容符合预期。非空数据库和非空目录均被拒绝，原内容保留。测试报告位于 tests/.local/backup-restore-validation。

## 继续验证

当前待确认的是最新主分支完整 CI、真实 NVIDIA GPU 和机构实际 CAS/LDAP。普通托管 CI 的所有可自动化范围均已配置；任何新增或修改过的模块只有在对应完整流程成功后才能更新为已验证。

## 最终 Playwright 全流程测试

最终三角色 Playwright 流程已经在 CI run #76 通过，并与身份/课堂、内容学习、媒体、作业考试、Java、质量审阅、相似度、备份恢复和容量等专项测试共同构成当前业务验证集合。对应流程和受影响功能在修改后重新检查。

覆盖管理员、教师、学生三种角色，以及 PC 和手机尺寸，至少包括：

1. CAS/LDAP 登录、统一身份、管理员授权和退出登录。
2. 教学班创建、成员协作、邀请链接、审批、多班加入和班间权限隔离。
3. 课程集及资料集创建、发布、更新、关联和回收恢复。
4. Markdown 可视化与源码编辑、纯正文课程、图片转 WebP、视频和文档查看。
5. 浏览器与服务器视频编码、进度、取消、失败重试和断点上传。
6. 班级与课程讨论、楼层回复、多图附件和管理操作。
7. 学习计时、完成条件、视频续播及统计图表与导出。
8. 作业和考试全部题型、自动保存、断线恢复、提交、评分、复核及成绩发布。
9. Java 在线编辑及上传、多文件与 JUnit 判题、异步队列和代码质量审阅。
10. 安全考试名单、定时生效、多标签页限制、交卷后限制及统一解除。
11. AI 助教的课程上下文、资料引用、提示式辅导、代做限制和考试期间禁用。
12. 多维考试统计、权限、筛选和导出。

需要真实硬件或外部服务的项目分别记录环境与配置；浏览器流程结果与服务器执行结果对应检查，不能仅以页面显示成功判断后台任务完成。
