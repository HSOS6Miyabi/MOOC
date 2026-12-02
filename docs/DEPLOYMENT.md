# 部署与恢复

## 应用服务

compose.yaml 定义 PostgreSQL，compose.app.yaml 定义 API 与媒体 Worker。设置 POSTGRES_PASSWORD、ADMIN_TOKEN 和 PUBLIC_URL 后合并启动。API 默认仅映射本机 18300，媒体文件绑定到工作目录 storage。

本机 Windows 通过 wsl.exe --distribution Ubuntu2 --exec docker 调用 Docker。Linux 服务器直接使用 docker compose。模型、CAS、LDAP 及属性映射通过环境变量注入，完整说明见 CONFIGURATION.md。

## HTTPS

在应用配置之外合并 compose.proxy.yaml，设置 SMARTCOURSE_DOMAIN 为域名，PUBLIC_URL 为对应 https 地址。Caddy 自动管理证书；caddy-data 和 caddy-config 使用持久卷。域名应指向服务器，并开放 TCP 80、TCP/UDP 443。

API 和开发服务器均返回 COOP/COEP 响应头。浏览器多线程编码需要 HTTPS 或本机安全来源。代理应保留这两个响应头。ffmpeg.wasm 的 JS、WASM 与 Worker 文件随前端部署，开始编码时才下载。

## 判题节点

compose.judge.yaml 构建带 Java 21/JUnit 的 Piston，compose.judge-worker.yaml 启动独立判题 Worker。与应用处于同一 Compose 网络时，将 PISTON_URL 设为 http://piston:2000。Piston 的 HTTP 端口只映射本机，不直接暴露到互联网。

在独立判题服务器使用 deploy/compose.remote-judge.yaml，指定应用镜像、数据库地址和内部 Piston 地址。先将同版本应用镜像导入该服务器；数据库连接使用受保护的内部网络。该节点只执行 judge、java_run、quality 和 similarity 任务。

Piston 运行容器使用其所需的 privileged 配置，应部署在独立判题节点，与身份服务及用户文件分开。任务执行的网络、进程、CPU、内存和时间限制由运行环境管理。

## NVIDIA 编码

在实际 NVIDIA 服务器安装驱动及 NVIDIA Container Toolkit，再合并 compose.gpu.yaml。Worker 仅在 GPU 可见且 FFmpeg 编码器可用时报告 NVENC。TITAN RTX 可使用 H.264/HEVC NVENC；VP9 由 CPU 编码。真实 GPU 检查结果单独记录。

## 备份

Windows PowerShell 使用 deploy/Backup.ps1。默认连接 Ubuntu2 内 smartcourse-postgres 容器，将 PostgreSQL 自定义格式备份、storage 副本及 manifest.json 保存到工作目录 .local/backups 的时间目录。可以用 Container、Database、DatabaseUser 和 StoragePath 参数指定独立环境。

数据库备份使用一致性快照，随后复制文件。正常运行只增加媒体文件，不清理被引用文件时，可以在线备份；涉及文件迁移或清理时，应先停止应用写入。备份含学生资料和作答，应存放在受保护目录。

## 恢复

先停止 API 和所有 Worker，准备空数据库及空的目标文件目录，再运行 deploy/Restore.ps1 -BackupPath 指定备份目录。脚本先复制文件，再用单个数据库事务恢复；目标数据库或目录非空时拒绝执行。恢复后使用同版本应用启动并检查登录、课程、文件预览和作答记录。

脚本不会覆盖已有数据库或文件。历史备份由管理人员按机构保留策略管理。
