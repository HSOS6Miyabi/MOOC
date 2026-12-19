# 迁移 / 二次部署：隔离多语言判题与编辑网关
状态：**候选，禁止仅凭本手册上线**。先核实 [实测与未测台账](validation/multilang-lab/RECEIPTS.md) 与 [正式 Nginx Compose 隔离验收](validation/multilang-lab/COMPOSE.md)。本次未执行生产备份或生产变更。保留当前可用镜像、基盘与回退参数，不把历史生产状态当当前状态。

## 1. 可复现输入
- 固定源提交及代码审查；锁 Cargo.lock、frontend/pnpm-lock.yaml 和分析器 Docker FROM digest；站点现有 FROM 解析摘要及实际归档见验收台账，不能把未锁的 apt 源重建当位级复现。使用同一 commit 生成网站/异步 worker。不要把依赖版本写成 latest。迁移时登记构建日期、平台、最终 OCI 索引/平台 manifest digest。
- Python.org 发布 [3.15.3](https://www.python.org/downloads/release/python-3153/)，JetBrains 发布 [Kotlin 2.5.0](https://kotlinlang.org/docs/releases.html)，Temurin stdio 25.0.5.1+2。归档全 SHA256/来源在 deploy/windows-judge/runtime-lock.json；Windows CP315 win_amd64 全包与传递依赖的具体版本/哈希在 requirements-cp315-win64.lock。Windows 候选并排固定 Temurin 21.0.13.1+2-LTS 和 JUnit Platform 1.12.2 launcher；归档 SHA 同在 runtime-lock.json。历史运行时协议仍接受 Java 21.0.0，实际 patch 由候选镜像/就绪探测登记。不能将未锁定的 Windows 模板记成可重建发布物。
- Analyzer 不是判题机。服务端固定 Pyright/npm integrity、两套 JDK 镜像 digest、Kotlin 2.5.0 Apache 开源 Analysis API 及 38 个 Maven 产物路径和 SHA、官方 stdlib；不依赖须另行接受许可的 Kotlin LSP 二进制。均见 deploy/editor-analysis/。静态类型层取允许的 .py/.pyi，不加载学生项目配置、安装包、执行导入或注解处理器。
- 可联网制备机按 [VM 制备手册](../deploy/windows-judge/README.md) 准备归档/wheels。独立候选 Windows 模板内离线 Prepare-Runtime.ps1、真实导入 smoke-* 与 AppContainer 启动验收，关机冻结/记录基盘 SHA+模板版本、主机签名；不可从生产活动系统磁盘拷贝作测试。学生无安装权。

## 2. 服务与持久化边界
| 对象 | 迁移及保留 | 不应迁移 |
|---|---|---|
| PostgreSQL、附件存储 | 按现站正式运行手册记录 DB schema、数据及附件路径/volume 权限、迁至受限目标并核验引用完整；凭据另由部署方注入 | 临时 fixture 账号/测试 DB，机密不可进版本库 |
| Windows judge | 已授权关机且不可变的 Windows 基盘 / windows.ready、程序、服务单元、已有 JDK21 + JUnit、锁定工具链、宿主批准的 host key/模板 fingerprint；私钥由授权方另供，权限最小化 | 正在运行的 VM、差分盘、学生源缓存、旧租约、可写基盘；不要复制或披露私钥 |
| 网关/分析 | 同一版本的 app、gateway、worker 镜像 digest；反向代理路由、公共 Origin 及内部 API 可达。独立无公网私网、限额和只读根 | 短租约/重连续票/内存源码/各题临时目录不做跨机器迁移；已保存草稿由应用 DB 恢复 |
| 静态资源 | 站点及 worker 一致版本；保留旧版本静态产物与镜像引用用于回退 | 编译临时目录、测试服务、成员持有的未确认编辑不冒充已保存 |

## 3. 镜像构建与接线
从仓库根构建两个服务（先在独立构建器，模板 tag 不可作生产引用）：
```sh
docker buildx build --platform linux/amd64 --target gateway --build-context runtime=deploy/windows-judge -t smartcourse/editor-gateway:candidate --load deploy/editor-analysis
docker buildx build --platform linux/amd64 --target worker --build-context runtime=deploy/windows-judge -t smartcourse/editor-worker:candidate --load deploy/editor-analysis
```
部署需在**实际**最终镜像上重新测试后登记内部仓库 digest。Compose 模板 deploy/compose.editor.yaml 叠加既有项目。设置 SC_LSP_GATEWAY_IMAGE、SC_LSP_WORKER_IMAGE（不可变摘要）、SC_LSP_ORIGINS（精确 origin）、SC_LSP_WORKER_SECRET（仅网关/分析容器）；SMARTCOURSE_INTERNAL_API 是内网 API，LSP_WORKERS 为固定可信槽地址，应用侧开关 SMARTCOURSE_EDITOR_ENABLED。Caddy/Nginx 只把同源 /editor-ws/* 转 gateway:8081；worker 8082 不发布，不给工作容器站点 Cookie、数据库、宿主 socket 或公网。tmpfs/no-new-privileges/cap_drop/内存和 PID 限额不可去除。

## 4. 预检、上线顺序
1. 先核实当前站点受控发布入口/权限和正在运行的版本、schema 与镜像。验证存储/内存保留；池基线 JUDGE_BASE_VMS=4、二忙扩 JUDGE_SCALE_AT=2，最大 JUDGE_MAX_VMS=6 只是上限，48GiB 并不保证六台，同时对齐后端 worker 并发。
2. 独立 KVM + 独立可信 Windows 基盘验证 Java 旧题回归、Java25/Kotlin/Python stdio、Java/Kotlin JUnit 成功/部分/编译错/超时；普通任务后在下一客体确认没有前一任务文件，故障 reset 不再出租；确认 30 份并发的等待/耗时，核对 busy/warming/resetting。测试必须通过真实宿主池/VM，并核对资源边界及评分完整性。
3. 同一候选镜像组上用合成账户走教师配置/试跑→学生测试/交卷→教师查看；真实 app Cookie 到 gateway/worker，并在桌面/移动验证补全、签名/文档、题间隔离、授权/撤权、断线恢复与显式接管、草稿、移动键盘。无活动评测被终止。确认全部门禁通过再开启部署。
4. 按管理员已有排空机制暂停相关领取并确认自动判题、Java 运行、质量评估和相似度四类运行中均为 0。先更新独立判题 worker/VM服务，再更新应用和反代；先禁用新题及语义，验证旧 Java21，再预热/验证多语言，最后开启 SMARTCOURSE_EDITOR_ENABLED 和教师语言选择。永不重启宿主/无关服务。不得只查 runtimes 列表就宣布完成。

## 5. 回退及待补
停发新任务，已领任务排空，保留新增语言题/答卷数据；旧 worker 不应误领 Kotlin/Python，必要时仅将相应队列保持暂停。关闭语义开关及路由，恢复上一组实测应用/worker 摘要、只读基盘及并发设置，验证旧 Java21 普通题和 JUnit。单独网关故障时编辑器回退到明确标识的本地提示；草稿优先保护，绝不降级到无授权 LSP。逐项记录负责人、时间、digest、队列恢复、真实 canary 和未决问题。当前 Nginx 编辑容器链的专门验收已完成；仍缺独立 Windows 基盘/真实快照并发评测与获准部署入口。不可把此结果、脚本或早期镜像当上线许可证。

## 6. 公开程序输入（不可变，不是隐藏测试）
- 迁移必须包含 PostgreSQL 新表 question_runtime_data（migrations/20261218000100_question_runtime_data.sql，BYTEA 原件），以及题库、评测、作答快照、job payload 中 runtime_files 的 UUID/UTF-8 名/长度/SHA256 清单。表唯一(class_id,name,sha256)，不可原地替换。改资料是新增引用，历史作答保留旧引用；不得单独清理仍被快照引用的数据。与普通“题目图片/视频预览”资产链分开：不压缩、不转码。按班限量、授权下载、不对匿名/其他题公开。
- 编程题最多 8 个、每件≤2 MiB、合计≤4 MiB，尊重网站、班级、题目的更低上限；单层中文/字母/数字、空格和 ._- 文件名。允许 TXT、PNG、JPEG、GIF、WebP、BMP，不允许源码、目录、设备名与保留输出名。文本原字节保留；图片校验类型签名并作为下载，不在宿主执行。每次单题试跑/JUnit/标准 I/O 均在干净工作目录按本名只读提供；不可承诺对能读文件的学生程序保密。本版没有“教师秘密输入作为可读课件”模式。
- Worker/guest 运行器、可信 JUnit launcher 同步升级；Rust 和宿主均校验本次文件回执，不允许静默交给不支持附件的老 worker。JDK21 Policy 只允许清单文件的具体相对/绝对路径读取，不允许目录通配或写。真实 VM 上仍须复验 ACL、跨运行/跨题清除、超时快照及容器/VM 全链。
- 迁移复验：教师桌面/移动上传带 CRLF 的中文 TXT 和小图片；学生下载及标准 I/O 三种语言按哈希核对；Java/Kotlin JUnit 保留 SecurityManager；不同题/无关账户不能下载；换同名新版后核对新题与旧作答的两个 SHA。回退前排空含资料的新版本评测，保留表及引用，旧服务不应继续接收这些题。

## 镜像预热与静态诊断

- 使用上面的锁定构建入口生成 worker、gateway。worker 在离线构建阶段用仓库内合成源码生成两套 JDK 的标准库索引，以及同镜像运行时可使用的 Java/Kotlin AppCDS 和 Node/Pyright 编译缓存。Kotlin 的项目语义分析、首次文件诊断、首次文档查询仍在请求时进行；缓存中不包含学生源码、凭据或项目状态。缓存使用与服务相同的 UID 构建，成品只读。
- 静态诊断默认关闭。先在不发布端口的只读隔离容器以 UID 10004 验证三种语言，再成对更新 gateway 和所有 worker；两端都设置 `LSP_STATIC_DIAGNOSTICS=1` 才对新版前端宣告能力。保留内网端口、只读文件系统、私有 /tmp、网络和内存/进程上限。不要给旧镜像单独开这个选项。
- 生产仍用既有同源 WebSocket 和题目权限；启用后用合成题答案核验干净、错误、修正后三份版本，确认文字与位置匹配，快速编辑会清除过期波浪线，且诊断不会拖住下一次补全。静态诊断不运行学生提交、不产生评分；分析超时或不可用不得显示为零错误。
- 保留此次构建 commit、worker/gateway 镜像 ID、正式站点镜像 digest 与各语言冷/热实测。不要把客户端回选缓存、构建时预热与首次编译速度混为一谈。
