# 交接说明

## 工作目录

所有命令和脚本均以仓库根目录为基准。JavaExpLLM 仅作为只读参考，代码质量审阅、相似度与模型调用均由当前 Rust 服务实现。

## 当前状态

[CI run #406](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47387040090)（提交 `9606a854c6b2cfeecf0078c8a5b1705dbc61c00f`）的全部 13 项作业成功，27 项 Rust 单元测试及 136 项补充界面检查全部通过。Playwright 使用实际 API 和 PostgreSQL，验证教师问答发布、学生资料检索与原文定位、会话重命名、恢复与删除等流程；使用视觉模型逐张核查 16 张 1440×900 与 390×720 的实际浏览器截图。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47387040090/artifacts/15869304694)。实际机构 Dify 服务仍需 R27 的目标环境测试。

学习记录串行提交与重试、断点位置保护及安全考试访问状态 SSE 已通过 CI run #361 的单元、HTTP、浏览器和容量测试。200 个实时连接均收到启用与解除通知，200 名学生成功完成考试。

CI run #361 已验证统一文件存储接口、独立浏览器编码工作页、全站 AI 助教入口和教学班选择、正式判题学生端 SSE、服务器编码器可用性以及六种浏览器配置下的三角色主要流程。

[CI run #398](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733)（提交 `4f8849f6aee7cc72b5f0666302282dd83ef3fcf0`）的 13 项任务全部成功：三角色完整流程通过 117 项断言，媒体专项通过 20 项断言，六种浏览器配置通过兼容性检查，补充界面专项通过 112 项检查。归档 320 张截图和 175 份布局记录，页面宽度检查全部通过。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。

[真实模型专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380) 使用 Ollama 和实际下载的 Qwen 2.5 7B Instruct Q4_K_M 模型，11 项应用集成检查通过，覆盖课程概念解释与引用、完整作业解答拒绝、代码审阅分值范围与调用次数、教师主动应用评分、教师教案生成及学情建议生成。模型报告仅供教师审核。[模型测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380/artifacts/15861965579)。

当前 32 项需求中，28 项通过验收，R09、R22、R27、R28 共 4 项待测试。R09、R22、R27 分别需要实际 NVIDIA NVENC、WSL2 Ubuntu2 和既有 Dify 服务；R28 的学情统计与业务流程已验证，AI 教学建议与实际学习指标的一致性仍需专项验证。 CAS/LDAP 已通过独立实际服务器测试，移动端已通过对应尺寸浏览器测试。

## 配置清单

教师在教学班设置中连接 `DIFY_ALLOWED_BASE_URLS` 批准的 Dify 服务。教师工作台、建设指标与智慧学情位于教学班页面；系统管理包含运行概览、角色、会话、教学班、模型配置、任务和日志。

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

`tests/real_identity_integration.py` 在 CI 中启动 Apereo CAS 与 OpenLDAP 独立实际服务器，执行真实登录及目录查询流程。认证专项已通过 40 项检查，并作为 `Full validation` 的必需任务。

[CI run #398](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733)（提交 `4f8849f6aee7cc72b5f0666302282dd83ef3fcf0`）的 13 项任务全部成功：三角色完整流程通过 117 项断言，媒体专项通过 20 项断言，六种浏览器配置通过兼容性检查，补充界面专项通过 112 项检查。归档 320 张截图和 175 份布局记录，页面宽度检查全部通过。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。 200 名学生全部完成考试，200 个访问状态 SSE 连接全部收到启用和解除通知，HTTP 和传输错误均为 0。普通接口、集中登录、开始考试、保存答案、提交作答的 P95 分别为 3.88、136.00、93.94、87.44、102.56 ms。 学生、教师与 AI 助教的代码输入统一使用公共 CodeEditor，多文件使用 JavaFileWorkspace。后续改动按受影响范围重新测试。

当前仍有以下独立待测试工作：

- 实际 Dify 服务：使用已有知识库和对话应用执行连接与助教检索流程。
- AI 教学建议：检查实际模型输出与学习指标的一致性。

- 真实 NVIDIA GPU：运行 `.github/workflows/nvenc-hardware.yml`，完成 H.264/HEVC NVENC 实际编码。
- WSL2 Ubuntu2：在带 `self-hosted, Windows, X64, wsl2` 标签的 Runner 上运行 `.github/workflows/wsl2-integration.yml`，完成 cgroup v2、生产 Compose/Nginx、媒体 Worker 和备份恢复检查。

## 构建缓存

浏览器 FFmpeg 运行时与固定源码位于 Release `build-cache-ffmpeg-wasm-4519c1d`；Piston Java 21/JUnit 镜像与固定源码位于 Release `build-cache-piston-java21-v1`。日常 CI 直接恢复这些固定产物。需要显式重建时分别使用 `deploy/wasm/Build.ps1 -Rebuild` 和 `deploy/piston/Get-Image.ps1 -Rebuild`。

GitHub Actions 复用 Cargo、pnpm、Playwright、Docker Buildx 和 Release 下载缓存。后端使用 Rust 源码与工具链哈希复用已测试二进制，前端按源码哈希复用 `dist`、按锁文件复用 `node_modules`；生产 Docker 构建不再把 `frontend/tests` 纳入前端构建层。下游任务从精确缓存键恢复后端/前端成品，取消大体积 `smartcourse-debug` 与 `frontend-dist` artifact 上传/下载。CI run #334 曾完成热缓存性能验证：构建任务约 22 秒，相比 run #320 的约 272 秒缩短约 92%；完整工作流约 344 秒，相比约 513 秒缩短约 33%。CI run #361 继续复用源码哈希缓存、前端构建缓存及固定 Release 运行时，并完成全部业务完整流程。

## 代码入口

- `backend/src/api.rs`、`backend/src/auth.rs`：接口组合、写请求来源、安全考试访问限制及访问状态 SSE。
- `backend/src/content.rs`：共享集合、课程/资料、分层资料目录、修订。
- `backend/src/storage.rs`：统一文件存储接口、相对存储键校验及媒体工具本地路径解析。
- `backend/src/assets.rs`、`media.rs`：上传、WebP、Office、视频处理及媒体任务。
- `backend/src/assessment.rs`：题目、作答、提交、成绩和安全考试名单。
- `backend/src/judging.rs`、`quality.rs`、`similarity.rs`：Java 执行、质量审阅、教师计分权重和相似位置。
- `backend/src/assistant.rs`、`llm.rs`、`settings.rs`：AI 助教、带位置的资料引用、模型接口与管理员持久模型配置。
- `backend/src/worker.rs`：任务领取、租约、心跳、恢复和分类并发控制。
- `backend/src/learning.rs`、`frontend/src/screens/Statistics.tsx`：学习记录、参与/完成统计及集合、课程、学生和时间筛选。
- `frontend/src/main.tsx`：React Router、TanStack Query、应用入口及安全考试状态同步。
- `frontend/src/lib/learningEvents.ts`、`frontend/src/components/LearningContent.tsx`：学习事件提交队列、重试、有效学习记录及播放进度恢复。
- `frontend/encoding.html`、`frontend/src/encoding-workspace.ts`、`frontend/src/lib/browserEncodingClient.ts`：独立浏览器视频编码工作页与消息通信。
- `frontend/src/screens`、`frontend/src/components`：业务页面、公共组件和编辑器。
- `docs/API.md`：接口示例；登录后 `/api/v1/openapi.json`：接口目录。
- `backend/src/dify.rs`、`insights.rs`：教学班 Dify 接入、学情计算与预警干预。
- `backend/src/teaching.rs`、`construction.rs`、`administration.rs`：教师工作台、课程建设指标与系统管理。
- `tests/real_model_integration.py`：独立实际模型服务集成测试。

## 助教历史会话与课程知识库

数据库迁移：`20261205011200_assistant_knowledge.sql`。历史会话列表与管理使用 `/assistant/conversations`，课程知识库页面位于教学班的“课程知识库”标签。现有 Dify 连接设置继续使用同一教学班配置。问答应由教师审核发布，实际课程的至少 20 条高频问答需要根据课程内容建设。

新增 API、实现及验证入口见 API 文档、功能实施记录及测试记录。
