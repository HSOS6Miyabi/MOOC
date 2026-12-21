# 正式 Docker Compose 隔离验收（2026-12-19，UTC+8）

这里记录本地候选，不是线上发布。原始应用源码 `e1820159ed0c0853ea1d0240d981d0f6246fb6eb`。后续只修编辑 Compose 的 tmpfs YAML 和分析镜像内缺失的上游 Java 源码文档，并加入本验收。未推送、未改生产、未访问 Windows 基盘。

## 真实环境与结果

- Ubuntu 签名仓库的 Docker/Compose 包在专用 Linux 工作目录解包。Linux amd64，Docker Engine 29.1.3、Compose 2.40.3、buildx 0.30.1，cgroup v2。独立 Docker socket、数据目录、Linux 网络命名空间和隔离测试卷，未占用所在机器原 Docker daemon 或改全局防火墙。构建只走已有受管代理，分析实例运行时不注入它。采用版本库的 `compose.yaml + compose.app.yaml + compose.nginx.yaml + deploy/compose.editor.yaml`，没有替换反代、鉴权、分析器或应用；对于未纳入本验收的判题，配置指向不可用的本地地址。
- 首次真正 `up` 拒绝启动：未加引号的 YAML flow 值把 tmpfs 挂载选项拆成数个挂载路径，`config --quiet` 未发现。现将整个条目加引号；网关和两个 worker 的 `/tmp` 实际带 nodev/nosuid/noexec，没有放宽限制。
- 第二次 app/反代/容器安全和 Python/Kotlin 通过，但官方 Linux Temurin JDK 镜像不含 `lib/src.zip`，Java 真实符号可用而 Swing 文档为空。现在在**构建时**从相同补丁、同供应商已锁的官方安装归档校验完整 SHA，只提取公开 Java 源码 ZIP；不把 Windows 可执行文件或下载程序复制进 Linux worker。JDK21 源码 ZIP SHA256 `a69a7294b33a19cf7d3eb6d71533b0cb07784b8b782a068e2cd2df767186cb39`，JDK25 `5be0e7b5d74253e752dd71fb2fe870880a7428c3461d25a28f2a676f12deca71`。
- 最终实测：真实 PostgreSQL 17、应用和 Nginx 健康；Nginx 健康路径返回成功；未认证 WS 拒绝；两类编辑服务未发布 8081/8082。网关 UID 10003、两实例 UID 10004，所有 capability 清空、NoNewPrivs=1、只读根、CPU/内存/PID cgroup 实值：网关 0.5 CPU/256 MiB/32，分析每个 1.5 CPU/1,400 MiB/96。分析仅内网，没有 IPv4/IPv6 默认外网路由，实测不能连另一网络上的应用 API；不传 App 会话 Cookie 给分析实例。
- 实际合成账号通过 Nginx 完成教师授权、学生 Cookie、非法 Origin/无关账号/跨账号作答或教师路由/不存在题拒绝。线上协议实际调用 Pyright（SciPy `minimize` 及文档、Pandas `DataFrame` 签名）；Kotlin 真实自定义扩展含 KDoc/参数类型、错误 receiver 排除；JDK21 Swing `addActionListener` 文档、JTable 构造重载，JDK25 `ScopedValue.where` 补全/上游文档。两分析槽服务不同题；不同题同名和不同实验/作答不串。双 Tab 单写/接管/旧版本拒绝、重连、过期清空、删除真实登录会话后关闭 WS。测试最后成功退出，合成容器、网络及其数据库卷均被清除。

## 准确的产物映射

以下仅为**本地 linux/amd64** `docker image save` 归档内的单平台 OCI manifest 与归档哈希，不是仓库已发布 digest。用 `sha256sum` 核验 tar，再 `docker image load -i <tar>` 并核对 image config ID。计划正式发布时重新登记实际仓库的 digest，不假定重打包后相同。弃用未加源码的中间 worker 归档。

| 归档和本地 tag | OCI manifest SHA256 | Docker image config SHA256 | tar SHA256 |
|---|---|---|---|
| site-e1820159.docker.tar / smartcourse:compose-e1820159 | `48c9270cf4e11a975ca9d801a7aab1d40d8847d93bdf00834613c747909079c7` | `d040fcd09d0c288bcba1e1573a3140c12e1455466c2522c3732bea164781e8ec` | `e0eac3cdff389d63774a2a49b4b4cfcdbd0a819e5b3cc4ab6eb74e6d4ecd45e6` |
| gateway-e1820159.docker.tar / smartcourse/editor-gateway:compose-e1820159 | `96f3a01e61ce5dd952de607a35f554f4c69061bd6abff2260b9747149957d026` | `33686f683ccf451cc3bffaafb7917451779743d2e57932ba784b3c373ad36281` | `e2bd8af9fc7d504bdabbf98d7b11cf5a8fd0a29cc99445987dc777623ab170b2` |
| worker-e1820159-jdkdocs.docker.tar / smartcourse/editor-worker:compose-e1820159-jdkdocs | `c8771a9f326099590bc1ea153a21855e2eb5c1ef849c2f74e29a4c72a03b7417` | `4b2984cd7ee28d9cf763681419ba982048a0e96bb1b4359410661ac84379c8bf` | `140cc3e2dceca802ab474b2ef4f53861911c415e79828526155373ec57c3c495` |

使用的 PostgreSQL 17 镜像仓库摘要 `2c8b5bd9fc09bfde001dd6a6f7cd19294a20be098d555b64c945a1de8a233a49`，Nginx Alpine `25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8`。站点 Dockerfile 原有 FROM 标签在本次解析为 Node `bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070`、Rust `e90e846de4124376164ddfbaab4b0774c7bdeef5e738866295e5a90a34a307a2`、Debian `e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e`；站点标签/apt 从源重建非位级可重复，原归档为精确复现途径。

## 历史复验与未解门禁

下列镜像、命令和验收数据仅对应历史提交 `e1820159`。仅在专用非生产 Docker 实例和历史 checkout 中复现原归档，数据库与代理镜像使用上面记录的摘要。当前分支须用当前三份应用镜像与当前 `compose.yaml` 固定的 TimescaleDB 镜像运行 `tests/editor-compose/run.sh`，不支持用原 PostgreSQL 17 镜像替换。历史复验命令：

```sh
SC_COMPOSE_DISPOSABLE=yes DOCKER_HOST=unix:///path/to/isolated/docker.sock \
  SMARTCOURSE_IMAGE=smartcourse:compose-e1820159 \
  SC_LSP_GATEWAY_IMAGE=smartcourse/editor-gateway:compose-e1820159 \
  SC_LSP_WORKER_IMAGE=smartcourse/editor-worker:compose-e1820159-jdkdocs \
  bash tests/editor-compose/run.sh
```

如 Docker 引擎分处同机的独立网络命名空间，设 `SC_COMPOSE_TEST_NETNS_PID` 为已验证的引擎命名空间 PID，测试进程仅为 Nginx 本机 published port 探测使用 `nsenter --net`。无生产环境文件/账号，自动创建唯一项目与专用 PG 卷，再停止清除测试资源。此验收实际路由是 Nginx，未验证公开 TLS/caddy。桌面/手机 Playwright 见[原验收台账](RECEIPTS.md)，不是在这次新 Compose 三镜像上重录。独立干净 Windows 基盘/KVM 串通、真 VM 快照回收/30 同时提交、已获准生产发布入口及生产验收仍未通过；此结果只完成编辑容器专门门禁，不应据此上线。
