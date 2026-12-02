# 实施台账

更新时间：2026-12-03（Asia/Tokyo）。

## 当前完整验证状态

当前代码已按原始实施计划从阶段 6 向阶段 1 逆序补齐缺项，并增加对应自动化测试。由于这些修改晚于最后一次完整成功验证，阶段 1 至阶段 6 当前统一保持 **待测试（当前修改后）**。历史完整验证基准为 CI run #179（提交 `029d6706aa33981a64109b1a33a9fd5cb927d531`），该运行的 12 个任务全部成功；它只说明该历史提交已经通过，不用于宣称当前提交已经完成验证。

| 阶段 | 当前实现范围 | 当前状态 |
| --- | --- | --- |
| 1 | React + TypeScript + Vite、React Router、TanStack Query、Tailwind CSS、shadcn/ui 源码组件与公共业务组件；Rust/Axum/Tokio/SQLx/PostgreSQL；CAS/LDAP、本地管理员、身份同步策略；Docker Compose、Nginx/Caddy | 待测试（当前修改后）；机构实际 CAS/LDAP 另为目标环境待测试 |
| 2 | 共享课程集与资料集、分层资料目录、Markdown 可视化/源码/预览、自动保存与修订、WebP 有损/无损、讨论编辑/回复/附件/恢复、Office/PDF.js/XLSX 工作表入口 | 待测试（当前修改后） |
| 3 | 浏览器多线程 VP9、服务器 VP9/NVENC、试编码与参数模板、编码前后大小、字幕、倍速/续播、分片恢复、上传进度、H.264 兼容文件、学习记录与完成条件 | 待测试（当前修改后）；真实 NVIDIA NVENC 另为目标环境待测试 |
| 4 | 统一作业考试、题库、随机组卷、多次提交/迟交/成绩策略、Java 21/JUnit、SSE 任务进度、安全考试、学号名单导入、跨标签页与实时连接限制 | 待测试（当前修改后） |
| 5 | Rust 质量审阅、结构化结果优先与文本兼容、单轮默认/多轮中位数、提示词/额度/优先级、教师可选计分权重、相似度及相似行位置、AI 助教资料检索/出处/额度/优先级与学术诚信限制 | 待测试（当前修改后） |
| 6 | 学习与考试统计、未完成名单、提交率/缺考/知识点/Java 表现、CSV 导出、备份恢复、200 人并发、Nginx 部署、跨浏览器与移动设备检查、Worker 中断恢复 | 待测试（当前修改后） |

## 本轮按原始计划补齐的工作

- 安全考试的题目图片与附件保存在试题及作答快照中；安全考试期间只能通过当前作答范围资源地址读取，普通资源地址继续受限制；当前修改后待完整 CI 验证。

- 前端技术方案补齐 React Router、TanStack Query、Tailwind CSS 与 shadcn/ui 源码组件配置；公共 Button 与 Panel/Card 已使用 Radix Slot、CVA、`cn` 和 Card 组件实现；依赖锁文件已补齐并完成依赖引用结构检查。
- AI 助教在未指定具体课程或作业时检索当前教学班已开放、已发布内容，返回资料出处；助教提示词、并发、每分钟额度和模型优先级可配置，并新增提示词注入拒绝测试。
- 代码质量审阅默认单轮，支持三轮/五轮中位数；首次优先解析结构化 JSON，兼容文本分数；提示词、单任务调用额度和模型优先级可配置；格式错误最多纠正一次，服务故障最多三次任务尝试；教师可选择 0% 至 100% 权重计入 Java 题得分。
- 相似度报告增加双方相似代码行范围；安全考试名单支持按学号或机构账号粘贴、文本文件或 CSV 导入。
- 安全考试访问状态通过 BroadcastChannel、storage 事件和后端实时连接检查同步；测试覆盖先建立任务 SSE、再启用安全考试后旧连接主动结束。
- 视频增加显式倍速控件和正式编码前后大小显示；课程插图和讨论图片增加无损 WebP 选项，动画 WebP 明确拒绝；Markdown 增加独立预览、粘贴/拖放图片和安全渲染回归；评论作者可以编辑评论。
- 资料集使用规范化目录路径组织内容，并拒绝 `.`、`..` 路径段；学习统计增加明确的未完成学生筛选与导出。
- 身份资料同步增加 `IDENTITY_SYNC_MODE=refresh|fill_missing|preserve`，并新增三种模式分别启动 API 的 LDAP 登录回归。
- 图片、视频、文档、媒体信息、Java 判题、质量审阅和相似度任务分别限制并发；质量审阅专项增加队列积压、Worker 过期租约恢复和模型服务故障有限重试。
- 增加 Nginx Compose 部署及健康、COOP/COEP 检查；浏览器兼容自动化扩展到桌面 Chromium、Microsoft Edge、Firefox、WebKit，以及 Android Chrome、iOS Safari 对应 Playwright 设备。

## 历史完整验证

CI run #179（GitHub Actions 46934159308）在提交 `029d6706aa33981a64109b1a33a9fd5cb927d531` 上通过：

- Rust 检查、单元测试、前端构建。
- 身份/课堂、共享内容、学习、作业考试、安全考试。
- AI 助教、质量审阅、相似度。
- 浏览器媒体、动态三角色 UI。
- Piston Java 21、Java 异步任务和 UTF-8。
- 生产 Compose、媒体 Worker 生命周期、备份恢复。
- 200 名学生并发考试和交付媒体。
- FFmpeg/Piston Release 构建缓存恢复及校验。

当前提交修改了以上多个范围，因此必须重新执行完整流程后才能把阶段状态改回“已验证”。

## 外部环境验证

| 项目 | 当前状态 | 目标环境完整流程 |
| --- | --- | --- |
| NVIDIA NVENC | 待测试（目标环境） | 在带 `self-hosted, linux, x64, nvidia` 标签并配置 NVIDIA Container Toolkit 的 Runner 上执行 H.264 NVENC 与 HEVC NVENC 实际编码 |
| 机构 CAS/LDAP | 待测试（目标环境） | 使用机构真实 CAS 服务注册与 LDAP 目录完成登录、统一身份、资料属性映射和同步策略检查 |

## 构建缓存

- 浏览器 FFmpeg 运行时及固定上游源码保存在 Release `build-cache-ffmpeg-wasm-4519c1d`。
- Piston Java 21/JUnit 镜像及固定源码保存在 Release `build-cache-piston-java21-v1`。
- CI 使用 Cargo、pnpm、Playwright、Docker Buildx 和 Release 下载缓存，并在同一次工作流中共享 SmartCourse 二进制、前端构建产物和浏览器运行时。
- 业务模块的状态只依据对应完整流程测试结果，不依据缓存是否可用。

## 文档入口

需求逐项状态见 REQUIREMENTS.md；测试范围见 TESTING.md；配置见 CONFIGURATION.md；部署与恢复见 DEPLOYMENT.md；接口与交接入口见 API.md、HANDOVER.md。
