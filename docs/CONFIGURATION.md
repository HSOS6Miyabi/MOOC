# 配置说明

配置通过环境变量注入。不得将实际密钥提交到版本控制。

## 基础服务

| 变量 | 用途 |
| --- | --- |
| DATABASE_URL | PostgreSQL 连接地址 |
| STORAGE_PATH | 上传及处理文件目录 |
| PUBLIC_URL | 浏览器访问地址，包含协议和端口 |
| BIND_ADDRESS | 后端监听地址，开发使用 127.0.0.1:18300 |
| ADMIN_TOKEN | 至少 32 个字符的应急管理员密钥 |
| RUST_LOG | Rust 日志级别 |

Windows 开发连接 WSL2 PostgreSQL 时使用 127.0.0.1:15432。PUBLIC_URL 必须与浏览器使用的源地址一致，例如 http://localhost:5173。

## LDAP

| 变量 | 用途 |
| --- | --- |
| LDAP_URL | 目录服务地址，生产使用 ldaps:// 或 StartTLS |
| LDAP_BASE_DN | 用户查询根目录 |
| LDAP_BIND_DN | 只读查询账号 |
| LDAP_BIND_PASSWORD | 查询账号密码 |
| LDAP_USER_ATTRIBUTE | 账号匹配属性，默认 uid |
| LDAP_IDENTITY_ATTRIBUTE | 稳定内部账号属性，默认 uid |
| LDAP_CAS_ATTRIBUTE | 根据 CAS principal 查询 LDAP 的属性，默认与 LDAP_USER_ATTRIBUTE 一致 |
| LDAP_ALLOW_INSECURE | 仅本地测试设置 true，停用 StartTLS |

默认资料字段为 displayName、cn、mail、employeeNumber、departmentNumber。可以使用 LDAP_DISPLAY_NAME_ATTRIBUTE、LDAP_EMAIL_ATTRIBUTE、LDAP_STUDENT_NO_ATTRIBUTE、LDAP_DEPARTMENT_ATTRIBUTE 指定对应目录属性。

## CAS

| 变量 | 用途 |
| --- | --- |
| CAS_URL | CAS 服务根地址 |
| CAS_VALIDATION_PATH | 票据验证路径，默认 p3/serviceValidate；CAS 2 可配置 serviceValidate |

CAS 应注册 PUBLIC_URL 下的 /api/v1/auth/cas/callback 服务地址，并兼容 state 查询参数。登录流程记录一次性状态，有效期 5 分钟；票据由后端向配置的 CAS 验证。

CAS 资料映射使用 CAS_DISPLAY_NAME_ATTRIBUTE、CAS_EMAIL_ATTRIBUTE、CAS_STUDENT_NO_ATTRIBUTE、CAS_DEPARTMENT_ATTRIBUTE，默认属性名与 LDAP 一致。优先保留 CAS 已提供的资料，LDAP 补充缺失项。LDAP 查询暂时不可用时保留本站既有资料。

LDAP 和 CAS 使用相同的机构账号标识，本站 admin 名称保留给应急管理员。生产部署前仍需进行目标目录与 CAS 的实际接入验证。

## 媒体 Worker

通过 `smartcourse worker` 运行，使用与 API 相同的 DATABASE_URL 和 STORAGE_PATH。Linux 镜像包含 LibreOffice、FFmpeg 和中文字体。WORKER_CONCURRENCY 默认为 2，可配置为 1 至 16。FFMPEG_PATH、FFPROBE_PATH、LIBREOFFICE_PATH 可指定可执行程序位置。

DOCUMENT_TIMEOUT_SECONDS 默认 120 秒，可配置为 5 至 600 秒。超时或取消时终止本次转换的子进程组。Worker 根据实际文档、视频信息和编码器能力领取任务，CPU 节点不会领取要求 GPU 编码器的任务。

Compose 应用配置位于 compose.app.yaml，与 compose.yaml 合并使用。必须设置 POSTGRES_PASSWORD 和 ADMIN_TOKEN，PUBLIC_URL 应与浏览器地址完全一致，包括协议、主机名及端口。默认配置仅向本机发布 API 端口。

TITAN RTX 需要在实际服务器配置 NVIDIA 驱动与容器 GPU 访问。Worker 会报告可见的编码能力；GPU 尚未接入时使用 VP9 CPU 编码。
