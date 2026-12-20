# 智慧课程平台（SmartCourse）

面向学校及培训机构的智慧课程平台。后端使用 Rust/Axum/Tokio/SQLx/TimescaleDB，前端使用 React、TypeScript、Vite、React Router、TanStack Query、Tailwind CSS 和 shadcn 风格公共组件，部署使用 Docker Compose。

首页以全屏主题轮播、互动产品示例、实时三维知识空间和滚动教学场景介绍课程资源、AI 教学助手、实践考核与学情分析。支持章节导航、移动端访问、静态图形兼容模式及统一的动态效果设置。登录后进入原有教学空间。

## 项目文档

- [当前需求与验收台账](docs/CURRENT_REQUIREMENTS.md)
- [实施台账](docs/IMPLEMENTATION.md)
- [系统设计](docs/ARCHITECTURE.md)
- [功能实施记录](docs/REQUIREMENTS.md)
- [配置说明](docs/CONFIGURATION.md)
- [测试记录](docs/TESTING.md)
- [交接说明](docs/HANDOVER.md)
- [部署与恢复](docs/DEPLOYMENT.md)
- [HTTP 远程编码接口](docs/REMOTE_ENCODER_HTTP.md)
- [远程编码节点](docs/REMOTE_MEDIA_NODE.md)
- [接口说明](docs/API.md)
- [机构账号、课程模板与教学报表](docs/INSTITUTION_MANAGEMENT.md)

系统包含教学班、CAS/LDAP、共享课程与资料、Markdown 编辑、图片和 Office 预览、视频处理、讨论、作业考试、隔离式异步判题、代码质量审阅、相似度分析、AI 助教、Dify 知识库接入、智慧学情分析、智能预警与教学干预、AI 教师工作台、课程建设指标、系统管理、跨教学班事务中心和安全考试。实际测试状态以实施台账和测试记录为准。

## 本地开发

根据 `.env.example` 配置已启用 TimescaleDB 的 PostgreSQL 18、管理员令牌和公开地址。使用锁定镜像，并核对[数据库部署边界](docs/DEPLOY_TIMESCALEDB.md)；普通 PostgreSQL 不是受支持的本地或正式部署配置。

后端：

```powershell
cargo run
```

前端：

```powershell
cd frontend
pnpm install
pnpm dev
```

后台任务使用同一个 SmartCourse 可执行文件：

```powershell
smartcourse worker
```

媒体 Worker 设置 `WORKER_ROLE=media`；Java 判题和代码审阅 Worker 设置 `WORKER_ROLE=judge`。开发环境支持 Windows PowerShell 7 + WSL2 Docker，也支持原生 Linux。

## 容器部署

数据库必须使用 TimescaleDB 2.29.1 或以上稳定版本；普通 PostgreSQL 不再支持。
全新部署使用已锁定的 TimescaleDB 容器。已有实例请先阅读[迁移与切换说明](docs/DEPLOY_TIMESCALEDB.md)，不要直接用新镜像重启旧数据卷。

### 使用 Docker Hub 镜像

`master` 分支的 CI 全部通过后，自动发布 Linux amd64 应用镜像 `<Docker Hub 用户名>/mooc:latest` 和 `sha-<完整提交 SHA>`。在 `.env` 中设置 `POSTGRES_PASSWORD`、`ADMIN_TOKEN`、`PUBLIC_URL` 和 `SMARTCOURSE_IMAGE`（替换为实际 Docker Hub 用户名及镜像标签），然后运行：

```bash
docker compose -f compose.yaml -f compose.app.yaml up -d --no-build --pull always
```

API、存储初始化和媒体 Worker 共用该镜像；判题 Worker 也使用同一镜像。生产环境可以指定提交 SHA 标签，固定应用版本。

### 从源码构建

设置 `POSTGRES_PASSWORD`、`ADMIN_TOKEN` 和 `PUBLIC_URL` 后，保持 `SMARTCOURSE_IMAGE=smartcourse:local`，原生 Linux 可直接运行：

```bash
docker compose -f compose.yaml -f compose.app.yaml up -d --build
```

需要 Nginx 前置代理时，可增加 `compose.nginx.yaml`；需要自动 TLS 时使用 `compose.proxy.yaml`。具体配置见部署文档。

Windows 使用 WSL2 Docker 时运行：

```powershell
wsl.exe --distribution Ubuntu2 --exec docker compose -f compose.yaml -f compose.app.yaml up -d --build
```

判题运行环境见 [Java 运行环境说明](docs/JAVA_RUNTIME.md)。TLS 代理、GPU、独立 Worker、备份与恢复见 [部署与恢复](docs/DEPLOYMENT.md)。

## 构建缓存

浏览器 FFmpeg 运行时及固定源码保存在 Release `build-cache-ffmpeg-wasm-4519c1d`。日常开发和 CI 直接恢复预编译运行时；需要重新构建时运行：

```powershell
./deploy/wasm/Build.ps1 -Rebuild
```

Piston Java 21/JUnit 镜像及固定源码保存在 Release `build-cache-piston-java21-v1`。日常使用：

```powershell
./deploy/piston/Get-Image.ps1
```

只有需要重新生成镜像时才使用 `-Rebuild`。两类显式重建都使用固定源码包和 Buildx 缓存。

GitHub Actions 还复用 Cargo、pnpm、Playwright、Docker Buildx 和 Release 下载缓存，并在同一次工作流中共享已编译的 SmartCourse 二进制与浏览器运行时。

## 数据与凭据

配置和凭据通过环境变量注入。仓库不应包含真实凭据、学生数据、媒体文件或运行目录。API 目录位于登录后的 `/api/v1/openapi.json`，调用示例见 [接口说明](docs/API.md)。
