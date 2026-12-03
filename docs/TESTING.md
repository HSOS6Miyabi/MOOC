# 测试记录

更新时间：2026-12-03。

## 当前状态

CI run #311（GitHub Actions 47027820361，提交 `211ea0a13b79ba3b1aecf200a0f825a30d6ab4e5`）是本次修改前的完整自动化流程记录，12 个任务全部成功。当前新增同一账号跨教学班角色专项断言、CAS 邀请登录返回地址保留与安全返回目标校验、两页 PDF.js 翻页/缩放/跨页搜索、共享课程跨班讨论隔离、Markdown 撤销重做、讨论引用摘要与图片上传真实失败重试、安全考试操作历史及行为控制回归，以及安全考试生效时主动取消既有助教请求的浏览器回归；新一轮完整流程成功前这些变更保持“待测试”。run #179 保留为早期历史验证记录。

本轮新增或改写后的自动化范围：

| 范围 | 当前自动化 |
| --- | --- |
| 前端基础 | pnpm 冻结锁文件安装、TypeScript/Vite/Tailwind 构建；React Router、TanStack Query、shadcn/ui Button/Card 与公共组件 |
| 身份与入班 | CAS/LDAP 模拟协议、统一身份、同步策略、邀请链接；新增同一账号在不同教学班分别作为教师和学生、CAS 邀请返回地址，以及 CAS/LDAP 两个会话映射到同一内部用户后接受同一安全考试限制的回归，等待新一轮完整流程 |
| 浏览器兼容 | 桌面 Chromium、Microsoft Edge、Firefox、WebKit；Android Chrome、iOS Safari 对应 Playwright 设备 |
| 内容与学习 | 分层资料目录规范化、Markdown 可视化/源码/独立预览、粘贴/拖放图片、恶意 HTML/URI 清洗、站外图片拒绝、课程插图无损 WebP、未完成名单；两页 PDF.js 直接验证翻页、页码、缩放和跨页搜索，媒体专项验证 Office 转换及 XLSX 多工作表 |
| 讨论与图片 | 两层讨论、引用回复、共享课程跨班讨论隔离、图片上传进度/真实连接失败重试、有损或无损 WebP、透明通道、图片放大、动画 WebP 与无效图片拒绝、评论编辑、删除和恢复、权限检查 |
| 媒体 | 浏览器 VP9、服务器 VP9、字幕、倍速、试编码、参数模板、正式编码前后大小、H.264 兼容文件、分片恢复、浏览器输出音画时长差检查 |
| 作业与考试 | 多次提交/迟交/成绩策略、五题型、学号名单导入、安全考试立即/定时生效、两个真实浏览器标签页同步、已建立 SSE 在限制生效后主动结束；新增启用/替换/解除操作历史、教师端历史展示，以及复制粘贴/全屏行为事件白名单、持久化和浏览器阻止操作回归，等待新一轮完整流程 |
| Java 与任务 | Java 21/JUnit、SSE、失败重试、UTF-8、持久租约、Worker 过期租约恢复、分类并发限制、质量审阅积压队列顺序执行；Java 判题与媒体任务分别记录 queue_ms/execution_ms |
| AI 与审阅 | 课程、作业与实验上下文、班级资料检索及出处、助教提示词/额度配置、代做/多轮拼接/提示词注入限制；模型生成后与 SSE 分段前重新检查考试状态，浏览器在安全考试切换时主动取消既有助教请求；质量审阅结构化优先、文本兼容、单轮默认、提示词/调用额度/优先级、一次格式纠正、网络故障有限重试、计分权重；相似代码行位置 |
| 部署与恢复 | Compose、Nginx 健康和 COOP/COEP、非 root 存储、备份恢复、200 人并发；新增 WSL2 Ubuntu2/cgroup v2 目标环境完整流程 |

## 当前完整验证

CI run #311 的成功任务包括：

- 浏览器媒体 15 项断言通过；动态三角色完整流程 66 项断言通过；桌面 Chromium、Microsoft Edge、Firefox、WebKit，以及 Android Chrome、iOS Safari 对应设备检查全部通过。
- 200 名学生的登录、开始作答、保存、提交均为 200/200，HTTP/传输错误均为 0；普通 `/api/v1/me` P95 为 5.55 ms。开始作答、保存、提交场景 P95 分别为 316.30、340.47、326.50 ms。
- 媒体任务排队/执行时间已记录：DOCX 156.023/1381.519 ms，PPTX 1408.772/994.870 ms，XLSX 1554.748/1081.675 ms。
- 浏览器 FFmpeg 运行时恢复与固定源码检查。
- Rust `cargo fmt/check/test/build`、前端冻结锁文件安装与 TypeScript/Vite/Tailwind 构建。
- 生产 Compose、Nginx 配置、完整媒体 Worker 与 Worker 生命周期。
- 身份、教学班、共享内容、学习、作业考试、安全考试及题目附件权限。
- AI 助教、质量审阅与相似度分析。
- 浏览器 VP9/上传、动态三角色完整流程、质量审阅调用额度边界，以及桌面与移动浏览器兼容检查。
- Piston Java 21/JUnit、Java 异步判题、UTF-8 与重试流程。
- 200 名学生并发考试、普通接口 P95 目标、交付端口与真实媒体 Worker。
- 数据库与文件备份恢复。
- 最终 `Full validation` 汇总。

## 历史完整验证

CI run #179（GitHub Actions 46934159308，提交 `029d6706aa33981a64109b1a33a9fd5cb927d531`）的 12 个任务全部成功，最终 `Full validation` 成功。该运行包括：

- `cargo check --workspace`、`cargo test --workspace`、前端 TypeScript/Vite 构建和生产镜像构建。
- CAS/LDAP 模拟协议、课堂权限、共享内容、学习统计、作业考试和安全考试。
- 浏览器媒体 12/12；动态三角色 UI 49/49，浏览器运行错误和异常写请求均为 0。
- Piston Java 21 10/10；Java 异步流程、JUnit、UTF-8、失败重试和人工覆盖。
- AI 助教、质量审阅和相似度。
- 生产 Compose、媒体 Worker 生命周期、备份恢复。
- 200 名学生的会话、开始、保存、提交均为 200/200，HTTP/传输错误为 0；当次四阶段 p95 为 288.26、183.09、150.55、161.11 毫秒。
- FFmpeg/Piston Release 缓存、Cargo/pnpm/Playwright/Buildx 缓存及共享构建产物。

## 完整验证覆盖脚本

- `tests/classroom_identity_http.ps1`
- `tests/identity_sync_modes.ps1`
- `tests/learning_content_http.ps1`
- `tests/assessment_http.ps1`
- `tests/assistant_http.ps1`
- `tests/quality_review.integration.ps1`
- `tests/similarity_review.integration.ps1`
- `tests/piston-java-runtime.integration.ps1`
- `tests/java-judge/`
- `tests/media_worker.integration.ps1`
- `tests/compose-deploy/compose-deploy.integration.ps1`
- `tests/backup-restore.integration.ps1`
- `tests/wsl2-integration.ps1`（目标环境）
- `tests/exam-capacity/exam-capacity.integration.ps1`
- `tests/delivery_media_ci.mjs`
- `frontend/tests/ui_final_full_flow.js`
- `frontend/tests/browser_media_e2e.cjs`
- `frontend/tests/browser_compatibility.cjs`

CI 还必须验证 PowerShell/Python/Node 测试脚本语法、部署 Compose 配置、前端冻结锁文件安装、浏览器 FFmpeg Release 运行时及固定源码包、Piston Release 镜像及固定源码包。

## 目标环境待测试

普通托管 CI 无法完成以下三项，完成相应目标环境完整流程前必须保持“待测试”：

- 真实 NVIDIA GPU：运行 `.github/workflows/nvenc-hardware.yml`，实际完成 H.264 NVENC 和 HEVC NVENC 编码并检查能力上报、CQ、preset、尺寸、帧率和下载结果。
- 机构 CAS/LDAP：使用真实 CAS 服务注册和 LDAP 目录检查登录、统一内部身份、属性映射以及 `IDENTITY_SYNC_MODE` 三种同步策略中实际采用的策略。
- WSL2 Ubuntu2：在带 `self-hosted, Windows, X64, wsl2` 标签的 Runner 上手动运行 `.github/workflows/wsl2-integration.yml`。流程必须确认 Ubuntu2 使用 WSL2、系统与 Docker 均使用 cgroup v2，并通过生产 Compose/Nginx、完整媒体 Worker、Worker 生命周期和备份恢复。

## 构建缓存

浏览器 FFmpeg 运行时与固定源码保存在 Release `build-cache-ffmpeg-wasm-4519c1d`；Piston Java 21/JUnit 镜像与固定源码保存在 Release `build-cache-piston-java21-v1`。CI 使用 Cargo、pnpm、Playwright、Buildx 和 Release 下载缓存，并在同一工作流内共享应用二进制、前端构建产物和浏览器运行时。新增三层源码哈希缓存：Rust 源码与实际 `rustc` 版本共同决定已测试后端二进制缓存；前端源码与 FFmpeg 运行时摘要决定 `dist` 缓存；前端锁文件决定 `node_modules` 缓存。测试/文档改动应直接命中这些缓存。CI run #331 的冷启动已成功保存三层缓存；热缓存运行已确认后端编译/单元测试、前端依赖安装和前端构建全部跳过。原有 49 MB 后端 artifact 上传在网络最终确认时失败，现已取消后端/前端构建产物 artifact，所有下游任务改为按 build job 输出的精确缓存键恢复成品。新的完整 CI 成功前构建缓存仍保持待测试；缓存可用不能替代业务完整流程测试。
