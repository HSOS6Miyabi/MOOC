# SmartCourse

面向学校及培训机构的智慧教学系统，使用 Rust 和 React 构建。

## 项目文档

- [实施台账](docs/IMPLEMENTATION.md)
- [系统设计](docs/ARCHITECTURE.md)
- [功能实施记录](docs/REQUIREMENTS.md)
- [配置说明](docs/CONFIGURATION.md)
- [测试记录](docs/TESTING.md)
- [交接说明](docs/HANDOVER.md)

当前已能启动基础后端，前端提供管理员登录和教学班列表、创建界面。完整系统仍在开发，功能完成情况以实施台账为准。

## 开发启动

配置 .env.example 所列环境变量，使用 PostgreSQL 17。后端在项目根目录运行 `cargo run`，开发监听地址设为 `127.0.0.1:18300`。前端在 frontend 目录运行 `pnpm install` 和 `pnpm dev`，默认代理该后端地址。管理员登录使用 ADMIN_TOKEN 配置值。

运行 `cargo test` 检查基础领域行为，运行 `pnpm run build` 检查前端类型与构建。

## 目标运行环境

开发使用 Windows PowerShell 7，Linux 集成测试使用 WSL2 Ubuntu2。生产使用 Linux 和 Docker Compose。判题服务独立部署。

配置和凭据通过环境变量注入，不提交真实凭据、学生数据、媒体文件或运行目录。
