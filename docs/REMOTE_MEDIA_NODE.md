# 远程编码节点

## 部署位置

| 项目 | 配置 |
| --- | --- |
| 主站 | `root@192.168.234.198:22`，`/home/services/mooc` |
| 网站入口 | [http://172.25.23.198:18300](http://172.25.23.198:18300) |
| 编码节点 | `kenvix@172.29.32.17:30600` |
| HTTP 地址 | `http://192.168.234.117:18330`，主站可通过内网直达 |
| 编码容器 | `smartcourse-http-encoder-encoder-1` |
| 主站队列容器 | `mooc-http-media-worker-1` |
| 硬件 | 96 个逻辑 CPU、约 1.5 TiB 内存、4 张 NVIDIA A40 |
| 默认模式 | HTTP 二进制上传，节点本地编码，HTTP 二进制下载 |
| 备选模式 | 独立 Worker 连接主站数据库与共享存储 |

## HTTP 模式

主站媒体 Worker 从数据库领取任务，通过 HTTP 将原始视频和编码参数发送到节点。节点仅处理本地临时文件，通过 SSE 推送进度，并通过 HTTP 返回编码结果。主站继续负责文件权限、任务租约、取消、重试和结果发布。

使用 CI 发布的 Docker 镜像。可分别升级主站 Worker 和 HTTP 编码服务，升级前执行 HTTP 接口兼容性测试。节点运行 `smartcourse encoder`。部署文件为 `deploy/compose.remote-encoder.yaml` 和 GPU 叠加配置；主站 Worker 使用 `compose.http-media.yaml`。

此节点使用 NVIDIA runtime，并叠加 `deploy/compose.remote-encoder.host-libs.yaml`，只读挂载 580.173.02 驱动库。节点地址为 WireGuard 接口 `wg0` 上的 `192.168.234.117`，与主站 `192.168.234.198` 直接通信。

节点配置位于 `/etc/smartcourse-encoder`。其中 `.env` 与 `access.json` 权限为 600，包含节点身份配置；临时文件位于 `/srv/smartcourse-encoder/data`，完成或取消后的文件进入该目录下的 `.trash`。NVCUVID 库从 NVIDIA 官方 `libnvidia-decode-580` 580.173.02 软件包提取到 `/srv/smartcourse-encoder/driver/580.173.02`，通过只读挂载提供给容器。

`compose.devices.json` 显式登记 4 张 GPU、控制设备及 UVM 的设备映射和 cgroup 规则。可使用 `deploy/encoder/Configure-GpuDevices.py` 在节点生成该文件，并通过 `--create-device-links` 创建相应的 `/dev/char` 链接。启动编码服务时，合并基础、GPU、驱动库和设备映射四份配置。

主站队列配置位于 `/home/services/mooc/.local/remote-media-http/compose.override.json`，权限为 600，与 `compose.local.yaml` 合并后使用 Compose 项目名 `mooc-http-media`。节点的项目名为 `smartcourse-http-encoder`。

容器可使用全部 CPU、内存和 GPU，不设置 CPU、内存、进程数或 CPU 亲和性配额。编码并发默认为 8，NVENC 任务分配到全部可见 GPU。主站 Worker 默认任务并发为 16，视频编码并发为 8；管理员保存的运行配置优先生效。

HTTP 接口、参数及任务生命周期见 [HTTP 编码接口](REMOTE_ENCODER_HTTP.md)。

## 启动与维护

两台机器的 Docker 服务均已启用开机启动。Worker 和编码容器使用 `restart: unless-stopped`；主站 Worker 使用 SIGINT，停止宽限为 30 秒。

SSH 登录编码节点后可执行：

```console
sudo docker ps --filter name=smartcourse-http-encoder
sudo docker logs --tail 100 smartcourse-http-encoder-encoder-1
sudo docker exec smartcourse-http-encoder-encoder-1 nvidia-smi -L
curl --noproxy '*' -fsS http://192.168.234.117:18330/health
```

主站检查命令：

```console
docker ps --filter name=mooc-http-media
docker logs --tail 100 mooc-http-media-worker-1
curl --noproxy '*' -fsS http://172.25.23.198:18300/api/v1/health
```

升级到 SSE 版本时先升级远程编码服务，确认 `/v1/capabilities` 返回 `job_events: true`，再升级主站媒体 Worker。新编码服务保留已授权的单次状态读取；新 Worker 不降级为循环 GET。保留身份配置、GPU 映射、应用存储和节点回收目录。验证合成任务的首次状态、进度、终态、下载和连接释放。此次仅更新编码容器，不修改同主机的判题 VM。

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

2026 年 12 月 10 日：HTTP 模式已部署。协议 63 项及主站 Worker 编码 115 项检查通过，4 个单编码任务及 8 个并行任务均完成，四张 A40 均实际参与 NVENC。节点资源更新与重启后连续 30 次能力检查通过；主站 Worker 默认停止退出码为 0，重新启动后心跳与能力恢复。共享存储模式的接入配置保留，三个相关服务均停用。完整结果见 [节点测试记录](validation/remote-encoder-2026-12-10.json)。


2026 年 12 月 11 日：主站媒体 Worker 使用 `kenvix/mooc:sha-2d2e2f027d8d0ef275f0ae24b7db42417a91c763`，编码节点保留已验证的 HTTP 服务。两者配合完成 12 项视频任务及 115 项队列检查，8 个并行任务全部完成。Worker 的 SIGTERM、SIGINT 停止检查均以退出码 0 结束；启动期远端能力请求保持等待时也可正常停止。主站 Worker 的新鲜心跳包含 4 种编码器、文档转换和媒体探测能力，资源配额保持不限。详见 [Worker 验证记录](validation/worker-lifecycle-2026-12-11.json)。
