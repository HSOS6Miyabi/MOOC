# 交接说明

## 工作目录

所有命令和脚本均以仓库根目录为基准。JavaExpLLM 仅作为只读参考，代码质量审阅、相似度与模型调用均由当前 Rust 服务实现。

## 当前状态

原始实施计划已经重新按阶段 6 到阶段 1 逆序审查。CI run #334（GitHub Actions 47060232009，提交 `8cb22519712fa43ee5f8958986daa6c5c4383e06`）是上一轮托管环境完整验证记录。当前分支新增接口类型生成并用于前端请求路径检查、Java 公开样例与教师隐藏依赖、输出比较规则、判题任务编号返回、考试重新连接与多会话冲突记录、管理员持久 AI 模型配置与请求超时/额度，以及视频试编码同步对照、实际参数、任务日志、显式重试和版本选择；这些新增范围在新一轮完整流程完成前保持“待测试”。阶段 1 的机构实际 CAS/LDAP、阶段 3 的真实 NVIDIA NVENC、阶段 6 的 WSL2 Ubuntu2 仍保持“待测试（目标环境）”。

本轮主要新增范围包括 React Router/TanStack Query/Tailwind/shadcn/ui 公共组件、身份资料三种同步策略、同一账号跨班角色、CAS 邀请登录返回地址及 CAS/LDAP 两个会话的一致安全考试限制、资料分层目录、Markdown 独立预览/安全渲染/图片粘贴拖放/撤销重做、PDF.js 两页翻页/缩放/跨页搜索、静态 WebP 限制、讨论引用/编辑/跨班隔离、图片放大与失败重试、视频倍速和编码前后大小、安全考试学号名单导入/立即与定时生效/跨标签页同步/旧 SSE 终止及操作历史、质量审阅结构化结果/提示词/额度/优先级/计分权重、相似代码行位置、AI 课程/作业/实验上下文、班级资料检索/提示词/额度/优先级、提示词注入测试和安全考试切换时主动终止既有助教请求、未完成学习名单、分类并发限制、Worker 租约恢复、Nginx 部署、跨浏览器检查和 WSL2 Ubuntu2 目标环境验证入口。

## 配置清单

根目录 `.env.example` 是部署配置入口。除既有数据库、存储、公开地址、管理员密钥、媒体工具、CAS/LDAP、AI、Piston/Java、TLS 和远程判题配置外，当前还包括：

- `IDENTITY_SYNC_MODE=refresh|fill_missing|preserve`。
- `IMAGE_CONCURRENCY`、`VIDEO_CONCURRENCY`、`DOCUMENT_CONCURRENCY`、`MEDIA_METADATA_CONCURRENCY`。
- `JUDGE_CONCURRENCY`、`QUALITY_CONCURRENCY`、`SIMILARITY_CONCURRENCY`。
- `AI_MODEL_CONCURRENCY`、`AI_TIMEOUT_SECONDS`、`ASSISTANT_MODEL_PRIORITY`、`QUALITY_MODEL_PRIORITY`。
- 模型地址、模型名、API 密钥、AI 请求超时、助教每分钟额度和代码审阅单任务调用额度可由系统管理员在页面中持久配置；对应环境变量作为初始值与回退值。
- `ASSISTANT_CONCURRENCY`、`ASSISTANT_RATE_LIMIT_PER_MINUTE`、`ASSISTANT_PROMPT_PREFIX`。
- `QUALITY_PROMPT_PREFIX`、`QUALITY_MAX_CALLS_PER_JOB`、`NGINX_PORT`。

详细含义见 CONFIGURATION.md；Nginx/Caddy、独立判题节点、GPU、备份恢复见 DEPLOYMENT.md。

## 验证要求

run #334 是上一轮托管环境完整验证记录。当前分支受本轮功能改动影响的范围必须由新的完整 CI 重新验证；在新运行成功前，实施台账与需求记录中的相关模块保持“待测试”。

目标部署环境仍有三项独立待测试工作：

- 真实 NVIDIA GPU：运行 `.github/workflows/nvenc-hardware.yml`，完成 H.264/HEVC NVENC 实际编码。
- 机构实际 CAS/LDAP：完成真实服务注册、登录、统一身份、属性映射及所选同步策略检查。
- WSL2 Ubuntu2：在带 `self-hosted, Windows, X64, wsl2` 标签的 Runner 上运行 `.github/workflows/wsl2-integration.yml`，完成 cgroup v2、生产 Compose/Nginx、媒体 Worker 和备份恢复检查。

## 构建缓存

浏览器 FFmpeg 运行时与固定源码位于 Release `build-cache-ffmpeg-wasm-4519c1d`；Piston Java 21/JUnit 镜像与固定源码位于 Release `build-cache-piston-java21-v1`。日常 CI 直接恢复这些固定产物。需要显式重建时分别使用 `deploy/wasm/Build.ps1 -Rebuild` 和 `deploy/piston/Get-Image.ps1 -Rebuild`。

GitHub Actions 复用 Cargo、pnpm、Playwright、Docker Buildx 和 Release 下载缓存。后端使用 Rust 源码与工具链哈希复用已测试二进制，前端按源码哈希复用 `dist`、按锁文件复用 `node_modules`；生产 Docker 构建不再把 `frontend/tests` 纳入前端构建层。下游任务从精确缓存键恢复后端/前端成品，取消大体积 `smartcourse-debug` 与 `frontend-dist` artifact 上传/下载。CI run #334 已完成热缓存完整验证：构建任务约 22 秒，相比 run #320 的约 272 秒缩短约 92%；完整工作流约 344 秒，相比约 513 秒缩短约 33%。

## 代码入口

- `backend/src/api.rs`：接口组合、写请求来源和安全考试访问限制。
- `backend/src/content.rs`：共享集合、课程/资料、分层资料目录、修订。
- `backend/src/assets.rs`、`media.rs`：上传、WebP、Office、视频处理及媒体任务。
- `backend/src/assessment.rs`：题目、作答、提交、成绩和安全考试名单。
- `backend/src/judging.rs`、`quality.rs`、`similarity.rs`：Java 执行、质量审阅、教师计分权重和相似位置。
- `backend/src/assistant.rs`、`llm.rs`、`settings.rs`：AI 助教、带位置的资料引用、模型接口与管理员持久模型配置。
- `backend/src/worker.rs`：任务领取、租约、心跳、恢复和分类并发控制。
- `backend/src/learning.rs`、`frontend/src/screens/Statistics.tsx`：学习记录、参与/完成统计及集合、课程、学生和时间筛选。
- `frontend/src/main.tsx`：React Router、TanStack Query 和应用入口。
- `frontend/src/screens`、`frontend/src/components`：业务页面、公共组件和编辑器。
- `docs/API.md`：接口示例；登录后 `/api/v1/openapi.json`：接口目录。
