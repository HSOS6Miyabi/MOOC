# 交接说明

## 工作目录

所有命令和脚本均以仓库根目录为基准。JavaExpLLM 仅作为只读参考，代码质量审阅、相似度与模型调用均由当前 Rust 服务实现。

## 当前状态

原始实施计划已经重新按阶段 6 到阶段 1 逆序审查。CI run #311（GitHub Actions 47027820361，提交 `211ea0a13b79ba3b1aecf200a0f825a30d6ab4e5`）是本次修改前的完整验证记录。当前新增同一账号跨教学班角色专项断言、CAS 邀请登录返回地址保留，以及安全考试启用、名单替换和手动解除操作历史及对应回归，因此阶段 1、阶段 2、阶段 4 和阶段 5 在新一轮完整流程成功前保持“待测试”。阶段 6 的托管 Linux CI 范围继续沿用 run #311，WSL2 Ubuntu2 实际集成保持“待测试（目标环境）”；其余阶段继续沿用 run #311 的验证结果。

本轮主要新增范围包括 React Router/TanStack Query/Tailwind/shadcn/ui 公共组件、身份资料三种同步策略、同一账号跨班角色、CAS 邀请登录返回地址及 CAS/LDAP 两个会话的一致安全考试限制、资料分层目录、Markdown 独立预览/安全渲染/图片粘贴拖放/撤销重做、PDF.js 两页翻页/缩放/跨页搜索、静态 WebP 限制、讨论引用/编辑/跨班隔离、图片放大与失败重试、视频倍速和编码前后大小、安全考试学号名单导入/立即与定时生效/跨标签页同步/旧 SSE 终止及操作历史、质量审阅结构化结果/提示词/额度/优先级/计分权重、相似代码行位置、AI 课程/作业/实验上下文、班级资料检索/提示词/额度/优先级、提示词注入测试和安全考试切换时主动终止既有助教请求、未完成学习名单、分类并发限制、Worker 租约恢复、Nginx 部署、跨浏览器检查和 WSL2 Ubuntu2 目标环境验证入口。

## 配置清单

根目录 `.env.example` 是部署配置入口。除既有数据库、存储、公开地址、管理员密钥、媒体工具、CAS/LDAP、AI、Piston/Java、TLS 和远程判题配置外，当前还包括：

- `IDENTITY_SYNC_MODE=refresh|fill_missing|preserve`。
- `IMAGE_CONCURRENCY`、`VIDEO_CONCURRENCY`、`DOCUMENT_CONCURRENCY`、`MEDIA_METADATA_CONCURRENCY`。
- `JUDGE_CONCURRENCY`、`QUALITY_CONCURRENCY`、`SIMILARITY_CONCURRENCY`。
- `AI_MODEL_CONCURRENCY`、`ASSISTANT_MODEL_PRIORITY`、`QUALITY_MODEL_PRIORITY`。
- `ASSISTANT_CONCURRENCY`、`ASSISTANT_RATE_LIMIT_PER_MINUTE`、`ASSISTANT_PROMPT_PREFIX`。
- `QUALITY_PROMPT_PREFIX`、`QUALITY_MAX_CALLS_PER_JOB`、`NGINX_PORT`。

详细含义见 CONFIGURATION.md；Nginx/Caddy、独立判题节点、GPU、备份恢复见 DEPLOYMENT.md。

## 验证要求

run #311 是当前未修改范围的验证记录。验证集合包含基础构建、身份/课堂、内容学习、作业考试、AI、质量审阅、相似度、浏览器媒体、动态三角色 UI、质量审阅调用额度边界、跨浏览器兼容、Java 21/Piston、Java 异步/UTF-8、生产 Compose/Nginx、媒体 Worker、备份恢复、200 人容量和交付媒体。跨班角色专项断言、CAS 邀请返回地址、PDF.js/编辑器/讨论完整流程、安全考试操作历史与行为控制、助教请求主动终止变更需要新的完整流程成功后才能标记为已验证。

目标部署环境仍有三项独立待测试工作：

- 真实 NVIDIA GPU：运行 `.github/workflows/nvenc-hardware.yml`，完成 H.264/HEVC NVENC 实际编码。
- 机构实际 CAS/LDAP：完成真实服务注册、登录、统一身份、属性映射及所选同步策略检查。
- WSL2 Ubuntu2：在带 `self-hosted, Windows, X64, wsl2` 标签的 Runner 上运行 `.github/workflows/wsl2-integration.yml`，完成 cgroup v2、生产 Compose/Nginx、媒体 Worker 和备份恢复检查。

## 构建缓存

浏览器 FFmpeg 运行时与固定源码位于 Release `build-cache-ffmpeg-wasm-4519c1d`；Piston Java 21/JUnit 镜像与固定源码位于 Release `build-cache-piston-java21-v1`。日常 CI 直接恢复这些固定产物。需要显式重建时分别使用 `deploy/wasm/Build.ps1 -Rebuild` 和 `deploy/piston/Get-Image.ps1 -Rebuild`。

GitHub Actions 复用 Cargo、pnpm、Playwright、Docker Buildx 和 Release 下载缓存，并在同一次工作流中共享 SmartCourse 二进制、前端构建产物和浏览器运行时。新增按 Rust 源码与工具链哈希复用已测试后端二进制、按前端源码哈希复用 `dist`、按锁文件复用 `node_modules`；生产 Docker 构建不再把 `frontend/tests` 纳入前端构建层。CI run #331 已完成冷缓存写入；后续热缓存运行确认 Rust/前端构建步骤均跳过。跨任务的后端与前端构建产物已改为直接从精确缓存键恢复，取消大体积 `smartcourse-debug` 与 `frontend-dist` artifact 上传/下载；新的完整流程仍待验证。

## 代码入口

- `backend/src/api.rs`：接口组合、写请求来源和安全考试访问限制。
- `backend/src/content.rs`：共享集合、课程/资料、分层资料目录、修订。
- `backend/src/assets.rs`、`media.rs`：上传、WebP、Office、视频处理及媒体任务。
- `backend/src/assessment.rs`：题目、作答、提交、成绩和安全考试名单。
- `backend/src/judging.rs`、`quality.rs`、`similarity.rs`：Java 执行、质量审阅、教师计分权重和相似位置。
- `backend/src/assistant.rs`、`llm.rs`：AI 助教、资料检索与模型接口。
- `backend/src/worker.rs`：任务领取、租约、心跳、恢复和分类并发控制。
- `frontend/src/main.tsx`：React Router、TanStack Query 和应用入口。
- `frontend/src/screens`、`frontend/src/components`：业务页面、公共组件和编辑器。
- `docs/API.md`：接口示例；登录后 `/api/v1/openapi.json`：接口目录。
