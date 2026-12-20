# 部署与恢复

## 应用服务

compose.yaml 定义 PostgreSQL，compose.app.yaml 定义 API 与媒体 Worker。设置 POSTGRES_PASSWORD、ADMIN_TOKEN 和 PUBLIC_URL 后合并启动。API 默认仅映射本机 18300，媒体文件绑定到工作目录 storage。

本机 Windows 通过 wsl.exe --distribution Ubuntu2 --exec docker 调用 Docker。Linux 服务器直接使用 docker compose。模型、CAS、LDAP 及属性映射通过环境变量注入，完整说明见 CONFIGURATION.md。

### Docker Hub 镜像发布与部署

GitHub Actions 在 `master` 分支的提交或手动运行 CI 时，先执行全部验证任务，再构建并检查生产镜像、运行实际 Compose 部署测试。通过后使用仓库 Secrets `DOCKER_USERNAME` 和 `DOCKER_PASSWORD` 登录 Docker Hub，发布 `<Docker Hub 用户名>/mooc:latest` 和 `<Docker Hub 用户名>/mooc:sha-<完整提交 SHA>`，并重新拉取两个标签检查镜像 ID。当前发布平台为 Linux amd64。拉取请求、其他分支和构建缓存 Release 不触发镜像发布。Docker Hub 访问令牌需具有目标仓库的写入权限。

在部署服务器的 `.env` 中设置 `SMARTCOURSE_IMAGE=<Docker Hub 用户名>/mooc:latest`（替换为实际用户名），同时配置数据库密码、管理员令牌和公开访问地址。生产环境建议使用指定提交的 SHA 标签，以便 API 和所有 Worker 使用同一应用版本。镜像仓库为私有仓库时，先在服务器执行 `docker login`。

首次部署和更新均可运行：

```bash
docker compose -f compose.yaml -f compose.app.yaml up -d --no-build --pull always
```

使用独立媒体节点或独立判题节点时，将对应 Compose 配置中的 `SMARTCOURSE_IMAGE` 设置为同一镜像标签。Piston Java 判题运行环境使用独立镜像，按 [Java 运行环境说明](JAVA_RUNTIME.md) 准备；本机判题部署可以先构建 Piston，再拉取应用服务镜像并启动所有服务。

从源码构建时，保持 `SMARTCOURSE_IMAGE=smartcourse:local`，运行 `docker compose -f compose.yaml -f compose.app.yaml up -d --build`。

如需使用 Nginx 作为前置反向代理，在应用配置之外合并 `compose.nginx.yaml`：

```bash
docker compose -f compose.yaml -f compose.app.yaml -f compose.nginx.yaml up -d
```

Nginx 默认仅在本机 `18080` 提供入口，可通过 `NGINX_PORT` 修改。仓库中的 `deploy/nginx.conf` 关闭代理缓冲以兼容 SSE，并统一返回 COOP/COEP 与 nosniff 响应头。生产环境可在外层负载均衡器或 TLS 终止设备之后使用该配置。

## WSL2 Ubuntu2 集成验证

Windows 集成环境使用名为 `Ubuntu2` 的 WSL2 发行版。仓库提供 `tests/wsl2-integration.ps1` 和 `.github/workflows/wsl2-integration.yml`。目标 Runner 需要使用 Windows，并配置 `self-hosted`、`Windows`、`X64`、`wsl2` 标签；Ubuntu2 内需要安装 Docker Engine 和 Docker Compose v2。GitHub Actions Runner 版本需为 2.327.1 或更高，以运行基于 Node.js 24 的官方 Action。

该流程会先确认 Ubuntu2 的 WSL 版本为 2，检查 `/sys/fs/cgroup` 为 cgroup v2，并确认 Docker 同样使用 cgroup v2。随后通过 Windows PowerShell 调用 Ubuntu2 中的 Docker，依次执行生产 Compose/Nginx 部署、完整媒体 Worker、Worker 生命周期及备份恢复集成。验证结果保存在 `tests/.local/wsl2-validation/validation.json`，工作流同时上传各专项日志。

普通托管 Linux CI 继续验证同一套 Compose、媒体和备份脚本，并检查 WSL2 PowerShell 脚本语法。WSL2 Ubuntu2 的环境状态只能由上述目标 Runner 的实际运行结果确认。

## HTTPS

在应用配置之外合并 compose.proxy.yaml，设置 SMARTCOURSE_DOMAIN 为域名，PUBLIC_URL 为对应 https 地址。Caddy 自动管理证书；caddy-data 和 caddy-config 使用持久卷。域名应指向服务器，并开放 TCP 80、TCP/UDP 443。

`compose.proxy.yaml` 适用于需要由 Caddy 自动管理证书的部署；`compose.nginx.yaml` 适用于已有外部 TLS、机构网关或手工证书管理的部署。两种代理方案均应保持 `PUBLIC_URL` 与浏览器实际访问源一致。

API 和开发服务器均返回 COOP/COEP 响应头。浏览器多线程编码需要 HTTPS 或本机安全来源，代理应保留这两个响应头。FFmpeg 9 浏览器运行时随前端部署，并在开始浏览器编码时按需下载。

## 构建缓存与固定源码

浏览器 FFmpeg 运行时使用 Release `build-cache-ffmpeg-wasm-4519c1d`。该 Release 同时保存预编译的 `ffmpeg-core-mt-4519c1d.zip`、固定上游源码 `ffmpeg-wasm-source-4519c1d.zip` 和 SHA-256 清单。日常开发与 CI 使用 `deploy/wasm/Get-Runtime.ps1` 恢复运行时；`deploy/wasm/Build.ps1` 默认同样恢复预编译产物。只有明确执行 `deploy/wasm/Build.ps1 -Rebuild` 时才从固定源码包重新构建，并使用本地 Buildx 缓存目录复用中间层。

Piston Java 21/JUnit 基础镜像使用 Release `build-cache-piston-java21-v1`。其中保存压缩镜像、对应源码、构建元数据和 SHA-256 清单。`deploy/piston/Get-Image.ps1` 校验基础镜像并使用当前仓库中的 Java 运行包构建 `smartcourse-piston:local`；执行 `deploy/piston/Get-Image.ps1 -Rebuild` 时，从 Release 源码包重新构建基础镜像，并应用当前运行包。远程判题节点应使用同一运行包更新 Piston 镜像。

GitHub Actions 还复用 Cargo/Rust 编译缓存、pnpm 下载缓存、Playwright 浏览器缓存、Release 下载缓存，并在同一次工作流中共享已编译的 SmartCourse 二进制和浏览器运行时。Release 缓存属于内部构建依赖，不作为应用版本发布。

## 远程媒体节点

已登记节点的地址、服务配置和维护命令见 [远程编码节点](REMOTE_MEDIA_NODE.md)。

### HTTP 二进制编码

HTTP 模式适用于编码节点使用本地磁盘处理视频的部署。节点运行 `smartcourse encoder`，使用 `deploy/compose.remote-encoder.yaml`；NVIDIA 节点叠加 `deploy/compose.remote-encoder.gpu.yaml`。设置 CI 发布的 `SMARTCOURSE_IMAGE`、节点本地 `REMOTE_ENCODER_STORAGE_PATH` 和至少 32 字符的 `REMOTE_ENCODER_TOKEN`。节点无需数据库连接。

主站合并 `compose.http-media.yaml`，设置 `REMOTE_ENCODER_URL` 和同一令牌。主站 Worker 上传原视频，定期查询远程进度，下载结果并发布到原文件存储。节点发现调用方超过默认 120 秒未继续查询时取消任务，主站也会在取消或租约失效时主动发送取消请求。接口、参数及超时见 [HTTP 编码接口](REMOTE_ENCODER_HTTP.md)。

### 共享存储模式

需要把 FFmpeg 或 Office 转换放到独立服务器时，使用 `deploy/compose.remote-media.yaml`。远程节点连接与应用相同的 PostgreSQL，并把应用使用的媒体文件系统挂载到本机；`REMOTE_STORAGE_PATH` 指向该宿主机挂载点，容器内统一使用 `/data`。NFS、SMB/CIFS 或机构提供的共享文件系统均可使用，但应用节点与远程媒体节点必须看到相同的本地相对文件路径和文件内容。对于 S3 对象，媒体节点使用数据库中的提供商配置直接读取，处理期间仍需为临时文件预留本地磁盘空间。

CPU/Office 节点启动示例：

```bash
DATABASE_URL='postgres://...' \
REMOTE_STORAGE_PATH=/mnt/smartcourse-storage \
SMARTCOURSE_IMAGE=smartcourse:local \
docker compose -f deploy/compose.remote-media.yaml up -d
```

NVIDIA 编码节点在安装 NVIDIA Container Toolkit 后叠加 GPU 配置：

```bash
docker compose \
  -f deploy/compose.remote-media.yaml \
  -f deploy/compose.remote-media.gpu.yaml \
  up -d
```

远程媒体 Worker 只领取 `document`、`video` 和 `probe` 任务。各任务仍使用数据库租约、心跳、取消和重试机制，并遵守 `VIDEO_CONCURRENCY`、`DOCUMENT_CONCURRENCY` 和 `MEDIA_METADATA_CONCURRENCY`。

## 判题节点

compose.judge.yaml 构建带 Java 21/JUnit 的 Piston，compose.judge-worker.yaml 启动独立判题 Worker。与应用处于同一 Compose 网络时，将 PISTON_URL 设为 http://piston:2000。Piston 的 HTTP 端口只映射本机，不直接暴露到互联网。

在独立判题服务器使用 deploy/compose.remote-judge.yaml，指定应用镜像、数据库地址和内部 Piston 地址。先拉取同版本应用镜像，或将本地构建的镜像导入该服务器；数据库连接使用受保护的内部网络。该节点只执行 judge、java_run、quality 和 similarity 任务。

Piston 运行容器使用其所需的 privileged 配置，应部署在独立判题节点，与身份服务及用户文件分开。任务执行的网络、进程、CPU、内存和时间限制由运行环境管理。

判题节点分别使用 `JUDGE_CONCURRENCY`、`QUALITY_CONCURRENCY` 和 `SIMILARITY_CONCURRENCY` 控制 Java 判题、质量审阅和相似度任务并发。媒体节点分别使用 `VIDEO_CONCURRENCY`、`DOCUMENT_CONCURRENCY`、`MEDIA_METADATA_CONCURRENCY`，图片处理使用 `IMAGE_CONCURRENCY`。详细默认值见 CONFIGURATION.md。

## NVIDIA 编码

在实际 NVIDIA 服务器安装驱动及 NVIDIA Container Toolkit，再合并 compose.gpu.yaml。Worker 仅在 GPU 可见且 FFmpeg 编码器可用时报告 NVENC。TITAN RTX 可使用 H.264/HEVC NVENC；VP9 由 CPU 编码。

仓库提供 `.github/workflows/nvenc-hardware.yml` 和 `tests/nvenc_hardware_ci.mjs`。配置带 `self-hosted`、`linux`、`x64`、`nvidia` 标签的 Runner 后，手动运行 **NVIDIA NVENC Hardware Validation**。 自托管 GitHub Actions Runner 版本需为 2.327.1 或更高，以运行基于 Node.js 24 的官方 Action。该流程使用生产镜像启动隔离的 PostgreSQL、API 和 GPU 媒体 Worker，实际执行 H.264 NVENC 与 HEVC NVENC，检查能力上报、CQ、preset、输出编解码器、320×180 尺寸、24 fps 帧率及下载结果。普通托管 CI 同时检查无 NVIDIA GPU 时 Worker 不会错误上报 NVENC。

## 备份

PowerShell 7 使用 `deploy/Backup.ps1`。Windows 默认通过 Ubuntu2 中的 Docker 访问 `smartcourse-postgres`，Linux 直接调用本机 Docker。脚本将 PostgreSQL 自定义格式备份、storage 副本及 `manifest.json` 保存到工作目录 `.local/backups` 的时间目录。可以用 `Distribution`、`Container`、`Database`、`DatabaseUser`、`StoragePath` 和 `BackupRoot` 指定环境。

数据库备份使用一致性快照，随后复制文件。正常运行只增加媒体文件，不清理被引用文件时，可以在线备份；涉及文件迁移或清理时，应先停止应用写入。备份含学生资料和作答，应存放在受保护目录。

启用 S3 后，需另外备份每个已配置提供商的 Bucket 及对象键前缀，包括不再作为默认存储的提供商。`Backup.ps1` 只保存数据库和本地存储目录。建议在停止上传、媒体任务及对象清理后建立同一恢复时点的数据库、本地文件和对象存储备份，并保护包含访问凭据的数据库备份。

## 恢复

先停止 API 和所有 Worker，准备空数据库及空的目标文件目录，再运行 `deploy/Restore.ps1 -BackupPath <备份目录>`。Windows 与 Linux 使用与备份脚本相同的 Docker 调用方式。脚本先复制文件，再用单个数据库事务恢复；目标数据库或目录非空时拒绝执行。恢复失败时会清理本次写入的目标文件。恢复 S3 对象至数据库记录对应的存储位置，确保所有历史提供商的凭据仍可使用，再使用同版本应用启动并检查登录、课程、文件预览和作答记录。

恢复 TimescaleDB 备份时，目标服务器必须安装与备份时相同的 TimescaleDB 扩展版本，并启用共享预加载。恢复脚本与独立维护控制台会在目标库依次执行 `CREATE EXTENSION IF NOT EXISTS timescaledb`、`timescaledb_pre_restore()`、单事务 `pg_restore`、`timescaledb_post_restore()`。用手工命令恢复时也须按此顺序，不要用并行 `pg_restore -j`。扩展安装和目录恢复需使用现有数据库管理账号，不能拿普通应用账号代替，也不要给应用账号额外提权；指定不同扩展版本前请遵循 [TimescaleDB 逻辑备份文档](https://www.tigerdata.com/docs/deploy/self-hosted/backup-and-restore/logical-backup)。

脚本不会覆盖已有数据库或文件。历史备份由管理人员按机构保留策略管理。

## 主站备份管理与独立维护控制台

部署人员生成至少 20 字符的独立维护密码，设置 `MAINTENANCE_PASSWORD`，并按需设置 `MAINTENANCE_ROOT`（默认为 `.local/maintenance`）、`MAINTENANCE_PORT`（默认为 18310）及 `MAINTENANCE_SOURCE_STORAGE`（默认为 `./storage`）。运行：

```bash
docker compose -f compose.yaml -f compose.maintenance.yaml up -d --build
```

维护服务仅绑定本机端口，账号为 `maintenance`，密码为上述独立密码。通过 SSH 端口转发或具有 TLS 和访问限制的管理网络访问；禁止直接向互联网公开。可在 API 环境中设置 `MAINTENANCE_URL`，管理员即可从系统管理进入控制台。独立服务无需正常教学 API 或已登录的应用会话。

主站集成：另外生成一个不同于维护密码的随机接入令牌（例如 `openssl rand -hex 32`），在 API 和维护服务中共同设置 `MAINTENANCE_API_TOKEN`。设置 `MAINTENANCE_INTERNAL_URL=http://maintenance:18310`（同一 Compose 项目的默认地址），并使用以下命令启动或更新应用及维护服务：

```bash
docker compose -f compose.yaml -f compose.app.yaml -f compose.maintenance.yaml up -d --build
```

系统管理员在「系统管理 / 备份与恢复」内可发起在线数据库备份、查询历史和进度、申请或取消停机完整备份，以及设置每天或每周执行的数据库备份计划。独立服务和主站共用备份目录、任务记录及计划；令牌仅用于服务间通信，不发送到浏览器。使用独立维护密码访问控制台时也可编辑定时计划。计划保存在维护目录的 `schedule.json`，维护服务独立调度并防止重复执行；维护服务重启后补执行一次错过的计划，任务繁忙时延后。计划损坏时暂停自动执行，手动备份和恢复仍可使用，管理员可重新保存计划。使用 IANA 时区，夏令时重复时刻执行一次，不存在的时刻跳过。定时备份只包含数据库，备份保留与异地复制由部署人员管理。

主站发起完整备份申请后，部署人员安排维护窗口并停止主站 API、所有本地及远程 Worker、外部对象存储写入；在独立控制台确认执行申请。申请本身不会停止任何生产服务。独立控制台仍支持直接完整备份和恢复，并使用独立密码认证。

在线数据库备份使用 PostgreSQL 自定义格式；完整备份前停止 API、所有本地及远程 Worker、外部对象存储写入。控制台检查其他数据库连接，并在同一数据库快照下复制已登记的本地文件与所有历史 S3 提供商的已登记对象。备份清单保存文件大小及 SHA-256。已上传并登记的原始文件即使仍在处理或处理失败，也纳入备份范围。临时上传分块、尚未生成的编码输出和未登记的桶对象不纳入备份范围。

恢复时可选择数据库、本地文件及 S3 对象。选定文件先执行 SHA-256 校验，目标为自动生成的新数据库和 `restores/<任务编号>/storage` 文件目录。恢复数据库中的 S3 引用转换为独立本地路径 `restored-s3/<提供商编号>/<对象键>`，清除源存储配置、活动上传及会话，撤销接入令牌，暂停后台任务、自动报表计划及可配置的定时任务，清除待执行的定时任务手动请求，并停止邮件发送。未完成的媒体任务及文件标记为取消或失败，管理员可核查后重新执行。完成后，在独立实例中配置对应数据库及文件目录，检查登录、课程、附件和历史作答，再恢复任务调度及通知服务。仅恢复部分组件时，须补充对应数据后才能完整启动。源数据库、源文件和源 S3 桶不会被覆盖。备份含个人信息、系统配置及凭据，应限制维护目录权限，并由部署人员实施加密、异地复制及保留策略。

维护任务以备份或恢复目录发布为完成条件。服务重新启动时会恢复已发布任务的完成状态，清理未发布任务的临时目录，并将中断的任务标记为失败；中断时已创建的恢复数据库保留供部署人员检查。损坏或格式无效的备份清单单独显示为不可用，不影响其他备份的查询和恢复。
