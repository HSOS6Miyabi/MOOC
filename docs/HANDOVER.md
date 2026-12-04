# 交接说明

## 工作目录

所有命令和脚本均以仓库根目录为基准。JavaExpLLM 仅作为只读参考，代码质量审阅、相似度与模型调用均由当前 Rust 服务实现。

## 当前状态

学习记录串行提交与重试、断点位置保护及安全考试访问状态 SSE 已通过 CI run #361 的单元、HTTP、浏览器和容量测试。200 个实时连接均收到启用与解除通知，200 名学生成功完成考试。

CI run #361 已验证统一文件存储接口、独立浏览器编码工作页、全站 AI 助教入口和教学班选择、正式判题学生端 SSE、服务器编码器可用性以及六种浏览器配置下的三角色主要流程。

原始实施计划已完成逐项复核。[CI run #387](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47362670084)（提交 `655946f994b1d50c836612a838583ef37c379d25`）的全部 13 项任务成功，包括三角色流程 97 项断言、媒体专项 20 项断言、六种浏览器配置及补充界面专项 82 项检查。OpenAPI 前端类型约束、Java 公开样例与隐藏依赖、JUnit 测试类权重、输出比较规则、安全考试行为记录、管理员持久 AI 配置、AI 引用位置、视频试编码与任务信息、学习统计筛选、Java 通过率和代码审阅模型信息均已纳入该完整流程。

待验证项目包括真实 NVIDIA H.264/HEVC NVENC、WSL2 Ubuntu2/cgroup v2 及实际模型服务。CAS/LDAP 已通过 CI run #372 的独立 Apereo CAS 和 OpenLDAP 实际服务集成测试，R02 验收通过。移动端已通过 CI run #370 的 Pixel 7 和 iPhone 15 对应尺寸流程检查，R16 验收通过。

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

`tests/real_identity_integration.py` 在 CI 中启动 Apereo CAS 与 OpenLDAP 独立实际服务器，执行真实登录及目录查询流程。认证专项已通过 40 项检查，并作为 `Full validation` 的必需任务。

CI run #387 的 13 项任务及最终检查全部通过，19 项需求通过验收，4 项目标环境需求待测试。学生、教师和 AI 助教的 Java 源码输入均使用公共 CodeEditor，多文件使用 JavaFileWorkspace。公共编辑器专项通过：普通教师页面不请求专用编辑器模块，桌面端首次初始化 431 ms，49,456 字符源码剪贴板粘贴 58 ms，连续添加 11 个文件 577 ms，文件切换 80 ms，移动布局下源码编辑 57 ms。12 个文件共用一个编辑器实例，全部源码经题库 API 保存，并通过跨文件、跨布局内容一致性检查。耗时为托管 CI 的 Vite 浏览器测试实测值，包含相应自动化操作，不代表实体手机的性能。[界面与性能报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47362670084/artifacts/15856123189)。后续代码改动仍需按照受影响范围重新执行相应测试，未经完整流程验证的新增或修改模块应在台账中保持“待测试”。

当前仍有以下独立待测试工作：

- 实际模型服务：验证助教、代码质量审阅、引用、评分格式及限制策略。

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
