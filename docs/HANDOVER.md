# 交接说明

## 工作目录

所有命令和脚本均以仓库根目录为基准。JavaExpLLM 原项目仅作为只读参考，目标系统使用 Rust 重写所需审阅能力。

## 当前状态

当前仓库内可自动化业务范围、构建缓存、跨平台测试脚本和统一 CI 已完成。CI run #179（提交 029d6706aa33981a64109b1a33a9fd5cb927d531）的 12 个验证任务全部成功，最终 Full validation 成功。机构实际 CAS/LDAP 与真实 NVIDIA NVENC 仍为目标环境待测试项目。先阅读 IMPLEMENTATION.md、REQUIREMENTS.md 和 TESTING.md，再修改对应模块。

测试脚本支持 Windows PowerShell 7 和 Linux PowerShell 7。CI 通过独立 PostgreSQL 服务、临时数据库、Docker 网络和合成用户运行各专项；共享 Rust 二进制与前端构建产物在同一次工作流中复用。开发入口默认使用 API 18300 和前端 5173，测试脚本按需使用独立端口。

## 配置清单

启动入口和各 Worker 的可配置项统一列在根目录 `.env.example`，包括数据库、存储、公开地址、管理员密钥、媒体工具路径、CAS/LDAP、AI、Piston/Java、TLS 和远程判题配置。后端开发端口为 18300。详细含义见 CONFIGURATION.md；HTTPS、独立判题节点、GPU 及备份恢复见 DEPLOYMENT.md。

部署前需要准备 CAS 地址及服务注册、LDAP 连接和属性映射、模型接口及密钥、判题服务地址、域名和 TLS 证书。真实值通过环境变量或受保护配置注入。

## 验证要求

当前自动化范围已经在 CI run #179 完整执行：身份/课堂、共享内容、作业考试、AI、质量审阅、相似度、浏览器 VP9/上传/三角色动态 UI、Java 21/Piston、Java 异步/UTF-8、生产 Compose、媒体 Worker 生命周期、备份恢复、200 人容量和交付媒体全部成功。

目标部署环境仍有两项“待测试”检查：使用真实 NVIDIA GPU 运行 `.github/workflows/nvenc-hardware.yml`，以及使用机构实际 CAS/LDAP 完成登录、身份归并和属性映射全流程。完成对应检查后再更新台账状态。

## 构建缓存

浏览器 FFmpeg 运行时与固定源码保存在 Release `build-cache-ffmpeg-wasm-4519c1d`，Piston Java 21/JUnit 镜像与对应源码保存在 Release `build-cache-piston-java21-v1`。日常 CI 不重新编译这两项；FFmpeg 使用 `deploy/wasm/Get-Runtime.ps1`，Piston 使用 `deploy/piston/Get-Image.ps1` 恢复。需要重新构建时分别显式使用 `deploy/wasm/Build.ps1 -Rebuild` 和 `deploy/piston/Get-Image.ps1 -Rebuild`，两者都使用 Release 中固定的源码包。

GitHub Actions 复用 Rust 编译缓存、pnpm 缓存、Playwright 浏览器缓存、Docker Buildx 缓存和 Release 下载缓存，并在同一次工作流中共享 SmartCourse 二进制、前端 dist 和浏览器运行时。FFmpeg 与 Piston 的 Release 资产均进行 SHA-256 校验；生产应用镜像使用 Buildx 缓存，不为每次源码提交生成固定 Release。

## 提交方式

阶段提交包含对应功能、数据库迁移、配置和可重复测试脚本。凭据、学生数据和运行产物不进入版本控制。

## 代码入口

- backend/src/api.rs：接口组合、写请求来源及安全考试访问检查。
- backend/src/content.rs：共享集合、课程、协作与修订。
- backend/src/assessment.rs：题目、作答、提交、成绩和安全名单。
- backend/src/judging.rs、quality.rs、similarity.rs：Java 执行、AI 静态代码审阅和相似度。
- backend/src/assistant.rs、llm.rs：AI 助教和模型接口。
- backend/src/worker.rs：任务领取、租约、心跳及执行。
- frontend/src/screens：业务页面；frontend/src/components：共用界面和业务组件。
- docs/API.md：接口示例；登录后 /api/v1/openapi.json：接口目录。
