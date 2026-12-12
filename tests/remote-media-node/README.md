# 远程编码测试

测试使用 CI 发布的 Docker 镜像。Node.js 需要 22 或更高版本，客户端需要 FFmpeg、FFprobe 和 PowerShell 7。测试服务使用独立数据库及存储，应用 Worker 与编码服务分别挂载不同卷。

| 文件 | 用途 |
| --- | --- |
| `prepare_fixture.ps1` | 生成 320×180、24 FPS、2 秒且带 AAC 音轨的视频 |
| `prepare_cancel_fixture.ps1` | 生成取消测试所需的 640×360、10 秒视频 |
| `http_encoder_service_e2e.mjs` | 二进制接口、编码器、参数、下载解码、取消、队列和过期检查 |
| `nvenc_hardware_audio_validation.mjs` | 平台上传、Worker 经 HTTP 编码、四种格式与八任务并行检查 |
| `ffmpeg_wrapper.sh` | 在测试服务中记录真实 NVENC GPU 参数，再执行原 FFmpeg |
| `validate_stop_signals.ps1` | 在独立容器中检查 API、Worker 的 SIGTERM 与 SIGINT 退出行为 |

从仓库根目录生成输入：

```powershell
./tests/remote-media-node/prepare_fixture.ps1
./tests/remote-media-node/prepare_cancel_fixture.ps1
```

HTTP 协议测试使用单独的测试编码服务，配置 1 MiB 上传上限、3 秒空闲超时、60 秒总存活时间，以及至少 2 个队列名额。客户端环境变量须与测试服务一致；2026 年 12 月 10 日实测使用 8 个队列名额。

| 客户端变量 | 含义 |
| --- | --- |
| REMOTE_ENCODER_URL / REMOTE_ENCODER_TOKEN | 测试服务地址及令牌 |
| SMARTCOURSE_HTTP_ENCODER_MAX_UPLOAD_MIB | 与节点上传上限一致，默认 1 |
| SMARTCOURSE_HTTP_ENCODER_QUEUE_CAPACITY | 与节点队列容量一致 |
| SMARTCOURSE_HTTP_ENCODER_IDLE_TIMEOUT_SECONDS | 与节点空闲超时一致，默认 3 |
| SMARTCOURSE_HTTP_ENCODER_JOB_TTL_SECONDS | 与节点总存活时间一致，默认 60 |
| SMARTCOURSE_API_ROOT / SMARTCOURSE_PUBLIC_ORIGIN | 队列测试的独立平台 API 与公开来源 |
| SMARTCOURSE_ADMIN_TOKEN | 独立测试平台的管理员令牌 |
| SMARTCOURSE_HTTP_ENCODER_RESULT / SMARTCOURSE_NVENC_RESULT | 两个测试程序的 JSON 输出位置 |

设置变量后运行：

```powershell
node tests/remote-media-node/http_encoder_service_e2e.mjs
node tests/remote-media-node/nvenc_hardware_audio_validation.mjs
```

测试会创建并取消自己的任务，检查输出、回收目录和元数据。视频、报告及容器保留在测试环境；结果默认写入 `tests/.local/remote-media-node`。

API 与 Worker 退出测试由 `validate_stop_signals.ps1` 接收 `-ImageTag`，通过 `-BaseComposePath` 指定独立测试 Compose，通过 `-RemoteHost`、`-SshPort` 和 `-RemoteDirectory` 选择 SSH 测试环境。该程序分别检查默认 SIGTERM 和显式 SIGINT；测试结束后停止并保留容器。

已完成的 HTTP 与硬件验证见 [节点测试记录](../../docs/validation/remote-encoder-2026-12-10.json)。
