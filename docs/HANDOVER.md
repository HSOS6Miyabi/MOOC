# 交接说明

## 工作目录

所有项目代码及文档位于 C:\Work-Station\CppProjects\SmartCourse。JavaExpLLM 原项目仅作为只读参考，目标系统使用 Rust 重写所需审阅能力。

## 当前状态

主要业务代码已编写，基础构建、课堂和身份协议、考试 HTTP、主要管理与考试浏览器流程已检查。先阅读 IMPLEMENTATION.md、REQUIREMENTS.md 和 TESTING.md 中的阶段状态及待完成工作，再检查当前文件，避免覆盖期间发生的修改。

测试使用分别配置的 API 和数据库：考试专项使用 18303，媒体专项使用独立 Docker 环境与 18310，AI 模拟检查使用 18314/18315，质量审阅使用 18306/18307，相似度专项同样默认使用 18306，应与质量专项顺序运行；前端开发使用 localhost:5173。各测试服务采用独立端口和合成数据。

## 配置清单

目前启动入口读取 DATABASE_URL、STORAGE_PATH、PUBLIC_URL、BIND_ADDRESS 和 ADMIN_TOKEN。参考 .env.example 配置，后端开发端口为 18300。CAS/LDAP、AI、判题与媒体配置见 CONFIGURATION.md；HTTPS、独立判题节点、GPU 及备份恢复见 DEPLOYMENT.md。

部署前需要准备 CAS 地址及服务注册、LDAP 连接和属性映射、模型接口及密钥、判题服务地址、域名和 TLS 证书。真实值通过环境变量或受保护配置注入。

## 验证要求

各阶段验证对应业务行为。重点检查跨班权限、文件授权、Markdown 安全、WebP 转换、浏览器编码延迟加载、异步任务恢复、重复提交、安全考试全站限制及 AI 辅导范围。

Ubuntu2 完整容器部署、200 名学生并发考试及备份恢复已通过。浏览器 VP9、上传续传、AI 作业上下文和完整 UI 自动化仍按最新主分支 CI 结果确认；交付端口、真实 Java Worker 与媒体 Worker 已纳入自动化。实际 NVENC 硬件检查在提供 GPU 的服务器上进行。当前未完成项目与版本记录见 IMPLEMENTATION.md。

## 构建缓存

浏览器 FFmpeg 运行时与固定源码保存在 Release `build-cache-ffmpeg-wasm-4519c1d`，Piston Java 21/JUnit 镜像与对应源码保存在 Release `build-cache-piston-java21-v1`。日常 CI 不重新编译这两项；FFmpeg 使用 `deploy/wasm/Get-Runtime.ps1`，Piston 使用 `deploy/piston/Get-Image.ps1` 恢复。需要重新构建时分别显式使用 `deploy/wasm/Build.ps1 -Rebuild` 和 `deploy/piston/Get-Image.ps1 -Rebuild`，两者都使用 Release 中固定的源码包。

GitHub Actions 复用 Rust 编译缓存、pnpm 缓存、Playwright 浏览器缓存、Release 下载缓存，并在同一次工作流中共享 SmartCourse 二进制。排查 CI 时应先确认 Release 缓存和 SHA-256 校验，再决定是否执行显式重建。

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
