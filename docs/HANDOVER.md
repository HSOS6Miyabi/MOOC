# 交接说明

## 工作目录

所有命令和脚本均以仓库根目录为基准。JavaExpLLM 原项目仅作为只读参考，目标系统使用 Rust 重写所需审阅能力。

## 当前状态

主要业务代码已编写，基础构建、课堂和身份协议、考试 HTTP、主要管理与考试浏览器流程已检查。先阅读 IMPLEMENTATION.md、REQUIREMENTS.md 和 TESTING.md 中的阶段状态及待完成工作，再检查当前文件，避免覆盖期间发生的修改。

测试脚本支持 Windows PowerShell 7 和 Linux PowerShell 7。CI 通过独立 PostgreSQL 服务、临时数据库、Docker 网络和合成用户运行各专项；共享 Rust 二进制与前端构建产物在同一次工作流中复用。开发入口默认使用 API 18300 和前端 5173，测试脚本按需使用独立端口。

## 配置清单

启动入口和各 Worker 的可配置项统一列在根目录 `.env.example`，包括数据库、存储、公开地址、管理员密钥、媒体工具路径、CAS/LDAP、AI、Piston/Java、TLS 和远程判题配置。后端开发端口为 18300。详细含义见 CONFIGURATION.md；HTTPS、独立判题节点、GPU 及备份恢复见 DEPLOYMENT.md。

部署前需要准备 CAS 地址及服务注册、LDAP 连接和属性映射、模型接口及密钥、判题服务地址、域名和 TLS 证书。真实值通过环境变量或受保护配置注入。

## 验证要求

各阶段验证对应业务行为。重点检查跨班权限、文件授权、Markdown 安全、WebP 转换、浏览器编码延迟加载、异步任务恢复、重复提交、安全考试全站限制及 AI 辅导范围。

历史完整业务流程、200 名学生并发考试和备份恢复已经通过。当前主分支进一步把身份/课堂、共享内容、作业考试、质量审阅、相似度、Java 异步与 UTF-8、生产 Compose、媒体 Worker 生命周期、部署配置解析、动态 PDF.js 和完整 UI 全部纳入统一 CI；媒体故障注入在上传结构校验之后进行，避免绕过当前 Office 文件校验。这些新增或改写后的流程在最新 `Full validation` 成功前仍按待测试处理。真实 NVENC 使用独立的 NVIDIA 硬件工作流，机构 CAS/LDAP 使用部署环境进行最终接入检查。当前未完成项目与版本记录见 IMPLEMENTATION.md。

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
