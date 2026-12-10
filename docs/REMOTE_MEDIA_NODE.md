# 远程编码节点

## 部署位置

| 项目 | 配置 |
| --- | --- |
| 主站 | `root@192.168.234.198:22`，`/home/services/mooc` |
| 网站入口 | [http://172.25.23.198:18300](http://172.25.23.198:18300) |
| 编码节点 | `kenvix@172.29.32.17:30600` |
| HTTP 地址 | `http://192.168.234.117:18330`，主站可通过内网直达 |
| 硬件 | 96 个逻辑 CPU、约 1.5 TiB 内存、4 张 NVIDIA A40 |
| 默认模式 | HTTP 二进制上传，节点本地编码，HTTP 二进制下载 |
| 备选模式 | 独立 Worker 连接主站数据库与共享存储 |

## HTTP 模式

主站媒体 Worker 从数据库领取任务，通过 HTTP 将原始视频和编码参数发送到节点。节点仅处理本地临时文件，通过 HTTP 返回进度和编码结果。主站继续负责文件权限、任务租约、取消、重试和结果发布。

使用 CI 发布的 Docker 镜像。主站 Worker 和 HTTP 编码服务使用同一版本，节点运行 `smartcourse encoder`。部署文件为 `deploy/compose.remote-encoder.yaml` 和 GPU 叠加配置；主站 Worker 使用 `compose.http-media.yaml`。

此节点使用 NVIDIA runtime，并叠加 `deploy/compose.remote-encoder.host-libs.yaml`，只读挂载 580.173.02 驱动库。节点地址为 WireGuard 接口 `wg0` 上的 `192.168.234.117`，与主站 `192.168.234.198` 直接通信。

容器可使用全部 CPU、内存和 GPU，不设置 CPU、内存、进程数或 CPU 亲和性配额。编码并发默认为 8，NVENC 任务分配到全部可见 GPU。主站 Worker 默认任务并发为 16，视频编码并发为 8；管理员保存的运行配置优先生效。

HTTP 接口、参数及任务生命周期见 [HTTP 编码接口](REMOTE_ENCODER_HTTP.md)。

## 可选共享存储模式

共享存储模式使用专用 `mooc-media` SSH 账号。数据库隧道在编码节点本机监听 `127.0.0.1:15432`，转发至主站 `192.168.234.198:5432`，并使用 PostgreSQL SCRAM 认证。

SFTP 使用主站 `/srv/moocmedia` 作为隔离根目录，课程目录通过 `srv-moocmedia-storage.mount` 绑定到其中的 `/storage`。主站 SSH 配置位于 `/etc/ssh/sshd_config.d/80-smartcourse-media.conf`，公钥位于 `/etc/ssh/authorized_keys/mooc-media`。课程文件保持原有所有权，以访问控制列表向专用账号及应用 UID 10001 授予读写权限，并设置新文件的继承权限。

编码节点的 `/etc/smartcourse-media/compose.yaml` 运行 `media` 角色 Worker，将 SSHFS 目录 `/srv/smartcourse-media/storage` 挂载到容器内 `/data`。身份及凭据保存在 `/etc/smartcourse-media`，由 root 管理。

| systemd 服务 | 用途 |
| --- | --- |
| `smartcourse-media-tunnel.service` | 数据库 SSH 隧道 |
| `smartcourse-media-storage.service` | SSHFS 共享存储 |
| `smartcourse-media.service` | 共享存储模式的媒体 Worker |

启用此模式前，先确认共享挂载可用，再启动 Worker。维护时先停止 Worker，再停止文件挂载和隧道。应用升级使用与主站相同版本的 CI 镜像。

## 部署验证

2026 年 12 月 10 日：已确认两台服务器网络、主站数据库凭据及本地存储位置；共享存储选项的数据库隧道和 SFTP 目录访问检查已通过。HTTP 模式及实际编码测试将在 CI 镜像发布后执行。
