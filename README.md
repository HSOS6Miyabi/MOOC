# SmartCourse

面向学校及培训机构的智慧教学系统，使用 Rust 和 React 构建。

## 项目文档

- [实施台账](docs/IMPLEMENTATION.md)
- [系统设计](docs/ARCHITECTURE.md)
- [功能实施记录](docs/REQUIREMENTS.md)
- [配置说明](docs/CONFIGURATION.md)
- [测试记录](docs/TESTING.md)
- [交接说明](docs/HANDOVER.md)
- [部署与恢复](docs/DEPLOYMENT.md)
- [接口说明](docs/API.md)

已实现教学班、CAS/LDAP、共享内容、Markdown 编辑、媒体处理、讨论、作业考试、异步 Java 判题、质量审阅、AI 助教及统计界面。专项测试持续进行，实际通过范围见实施台账。

## 开发启动

配置 .env.example 所列环境变量，使用 PostgreSQL 17。后端在项目根目录运行 `cargo run`，开发监听地址设为 `127.0.0.1:18300`。前端在 frontend 目录运行 `pnpm install` 和 `pnpm dev`，默认代理该后端地址。管理员登录使用 ADMIN_TOKEN 配置值。

运行 `smartcourse worker` 启动后台任务。媒体 Worker 使用 WORKER_ROLE=media；判题与代码审阅 Worker 使用 WORKER_ROLE=judge。测试脚本与当前检查结果见 docs/TESTING.md。

## 目标运行环境

开发使用 Windows PowerShell 7，Linux 集成测试使用 WSL2 Ubuntu2。生产使用 Linux 和 Docker Compose。判题服务独立部署。

配置和凭据通过环境变量注入，不提交真实凭据、学生数据、媒体文件或运行目录。

## 容器部署

使用 compose.yaml 与 compose.app.yaml 启动数据库、API 及媒体 Worker。设置 POSTGRES_PASSWORD、ADMIN_TOKEN 和 PUBLIC_URL 后执行：

```powershell
wsl.exe --distribution Ubuntu2 --exec docker compose -f compose.yaml -f compose.app.yaml up -d --build
```

判题运行环境见 docs/JAVA_RUNTIME.md，TLS 代理、GPU、独立判题节点及备份恢复见 docs/DEPLOYMENT.md。API 目录位于登录后的 /api/v1/openapi.json，使用示例见 docs/API.md。
