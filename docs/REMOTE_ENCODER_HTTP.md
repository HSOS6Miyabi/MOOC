# HTTP 编码接口

编码节点运行 `smartcourse encoder`，在本地磁盘保存临时输入和输出，通过 HTTP 接收原始视频及返回编码结果。此进程无需数据库连接。主站媒体 Worker 使用 `REMOTE_ENCODER_URL` 和 `REMOTE_ENCODER_TOKEN` 调用节点，并继续处理任务租约、进度、取消、重试及文件发布。

## 认证与接口

除 `/health` 外，所有接口均须携带 `Authorization: Bearer <token>`。节点的 `ENCODER_TOKEN` 与主站的 `REMOTE_ENCODER_TOKEN` 必须相同，至少 32 个字符。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /health` | 存活检查 |
| `GET /v1/capabilities` | 查询 CPU 编码器、NVENC、GPU 数量及当前可用执行名额 |
| `POST /v1/jobs/{UUID}` | 以二进制请求体上传视频，完成接收后返回 HTTP 202 和任务状态 |
| `GET /v1/jobs/{UUID}` | 单次查询状态、进度、参数、输出大小及错误说明 |
| `GET /v1/jobs/{UUID}/events` | SSE：首次状态快照及后续变化；发出终态后关流 |
| `GET /v1/jobs/{UUID}/result` | 下载已完成的编码结果，响应体为视频二进制数据 |
| `DELETE /v1/jobs/{UUID}` | 取消任务并回收临时文件；重复调用返回 HTTP 204 |

上传请求使用 `Content-Type: application/octet-stream`。UUID 由调用方生成，同一节点上的重复编号返回 HTTP 409。编码参数放在查询字符串中，不接收命令行片段、文件路径或远程输入地址。

```http
POST /v1/jobs/95648c36-1329-46de-9440-ed87d8873618?encoder=libvpx-vp9&crf=24&cpu_used=2 HTTP/1.1
Authorization: Bearer <token>
Content-Type: application/octet-stream
Content-Length: <视频字节数>

<原始视频二进制数据>
```

| 参数 | 默认值及范围 |
| --- | --- |
| `encoder` | `libvpx-vp9`；也可选择 `libx264`、`h264_nvenc`、`hevc_nvenc` |
| `crf` | VP9 默认 24，范围 0–63；x264 默认 23，范围 0–51 |
| `cpu_used` | VP9 默认 2，范围 0–5 |
| `cq` | NVENC 默认 20，范围 0–51 |
| `preset` | x264 默认 `medium`，使用 x264 标准速度预设；NVENC 默认 `p6`，范围 `p1`–`p7` |
| `sample_seconds` | 可选，试编码长度为 1–60 秒 |

VP9 输出 WebM/Opus，x264 和 NVENC 输出 MP4/AAC。编码保持原分辨率和帧率；NVENC 任务按 GPU 顺序分配到节点可见的显卡。

## 任务与文件生命周期

任务依次进入 `uploading`、`queued`、`running`、`completed` 状态；异常或取消后进入 `failed` 或 `cancelled`。节点在 `/v1/capabilities` 声明 `job_events: true`。主站 Worker 订阅 `/events`，将状态变化按需写回数据库；SSE 保活不触发查询，断线不回退轮询。部署时先升级并验证编码节点，再升级媒体 Worker。

默认上传上限为 8 GiB，上传超时为 30 分钟，排队和编码合计最多 2 小时。节点默认同时编码 8 个任务，最多保留 64 个已接收任务。超过队列容量返回 HTTP 429。上传过大返回 HTTP 413，类型不符返回 HTTP 415，参数无效返回 HTTP 400。

活跃订阅不受无订阅空闲期限影响；最后一个订阅断开后，默认 120 秒空闲宽限。记录的硬期限默认 3 小时。节点按每个任务的实际到期点唤醒回收，不固定频率扫描。主站完成结果下载后调用 DELETE，取消或租约失效时也会发送取消请求。任务结束和节点重新启动时，临时输入及输出移入节点存储根目录的 `.trash`，同时保存原路径和回收时间。回收文件供运维恢复及管理；主站按原有异步队列策略重试中断的任务。

输入和输出均以流传输。节点先将输入写到本地磁盘，再运行 FFmpeg；主站将响应写入本地暂存文件并检查视频信息，确认任务租约有效后发布到原存储提供商。

## Docker 部署

使用 CI 发布的应用镜像，设置 `SMARTCOURSE_IMAGE`、`REMOTE_ENCODER_TOKEN` 和节点本地目录 `REMOTE_ENCODER_STORAGE_PATH`，合并 `deploy/compose.remote-encoder.yaml` 与 `deploy/compose.remote-encoder.gpu.yaml`。GPU 节点使用 NVIDIA runtime，并开放 `compute,video,utility` 能力。

宿主机以文件挂载方式提供 NVIDIA 驱动库时，可再合并 `deploy/compose.remote-encoder.host-libs.yaml`。设置 `NVIDIA_DRIVER_VERSION`、`NVIDIA_DRIVER_LIBRARY_PATH` 和 `NVIDIA_DECODE_LIBRARY_PATH`，以只读方式向容器提供对应版本的 NVML、CUDA、NVENC 及 NVCUVID 库。共享存储模式使用对应的 `deploy/compose.remote-media.host-libs.yaml`。

需要显式设备登记的节点可使用 `deploy/encoder/Configure-GpuDevices.py` 生成 Compose 设备映射，并合并到节点配置中。默认服务名为 `encoder`，共享存储 Worker 使用 `--service media-worker`。`--create-device-links` 用于创建所需 `/dev/char` 链接；输出同时包含实际 NVIDIA 设备和对应的 cgroup 规则。

主站应用配置中合并 `compose.http-media.yaml`，设置节点地址 `REMOTE_ENCODER_URL` 和同一令牌。未配置 `REMOTE_ENCODER_URL` 时，媒体 Worker 使用本机 FFmpeg；独立 Worker 也可继续使用原有共享存储模式。

节点不会设置 CPU、内存或进程数配额。默认编码并发为 8，可通过 `ENCODER_CONCURRENCY` 调整。其他配置见 `.env.example`，已登记机器的维护说明见 [远程编码节点](REMOTE_MEDIA_NODE.md)。
