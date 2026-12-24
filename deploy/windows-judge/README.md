# SmartCourse 多语言 Windows 判题

## Java 与 Kotlin 互答

判题服务默认关闭混合编译。只有已完成独立环境验收的服务才可配置 `SMARTCOURSE_JVM_MIXED_VALIDATED=1`。服务就绪后会在 `/api/v2/runtimes` 中列出 `jvm-mixed` 协议版本 1、Kotlin 和对应的 Java 版本。教学平台根据题目所需的 JDK 和当前可用的判题节点显示作答语言选项。教师试答还需要节点具备 `teacher_trial` 能力。

使用独立的非 root 测试账户和只读的独立 qcow2 模板。候选目录采用 `/var/tmp/sc-judge-verify-<32 位小写十六进制字符>` 格式，权限为 0700。目录内应有模板、同名的 `.ready` 文件、专用的 `guest-key` 和已确认的 `guest_known_hosts`。在包含 `guest.py`、`runner.jar`、`junit.jar`、`sandbox.exe` 及 `test_candidate_mixed_cases.py` 的运行器目录执行以下命令。将 `ROOT` 替换为候选目录的绝对路径。

```text
python3 verify_isolated.py --root ROOT --base-image ROOT/windows.qcow2 --state ROOT/state --mixed-jvm
```

先在 Java 21 下运行单语言程序，然后为每个用例分别启动一台 Windows 虚拟机。在 JDK 21 和 25 下，Java 主程序调用 Kotlin 和 Kotlin 主程序调用 Java 均应输出 42。在 JDK 21 下，用两种语言交叉编写答案和 JUnit 测试，每组均应报告两个测试，其中一个通过、一个失败。运行器核对编译和运行状态、语言、JDK、混合编译回执及 JUnit 协议版本。验收过程不修改服务配置。

## 运行时与题目契约

- 历史题型键仍为 `java`。没有 `language`、`jdk_target` 的旧记录默认使用 Java 21。学生和教师可在具备混合编译能力的节点上切换 Java 与 Kotlin。默认入口随语言切换为 Main 或 MainKt，自定义入口保持原名。Python 题仅接受 Python 答案。
- Java、Kotlin 标准输入输出题可使用 JDK 21 或 Temurin 25.0.5.1+2。混合编译时先由 Kotlin 2.5.0 解析 Java 声明并生成 Kotlin 类，再由 javac 编译 Java 文件。学生代码和教师测试分别编译，各自的编译步骤共享同一组资源限额。
- JUnit 5 教师测试仅用 JDK 21，保留独立测试输出目录、测试来源检查、评分回执和旧 SecurityManager 权限边界。JDK 25 已不接受该启动参数，禁止为适配它而关闭原隔离。Python 3.15.3 支持标准输入输出，不使用 JUnit。
- Python 使用独立嵌入版和固定 SHA256 wheel；requirements-cp315-win64.lock 是 30 个 Windows x64 wheel 的完整依赖集合。无运行时 pip；无外部网络。真正的术语是“算法题所需已列包”，不是任意第三方库。
- 版本核对：[Python 发布](https://www.python.org/downloads/release/python-3153/)、[Kotlin 发布](https://kotlinlang.org/docs/releases.html)、[Eclipse Adoptium](https://adoptium.net/temurin/releases/)。归档 URL 与 digest 在 runtime-lock.json。

## 只在离线候选镜像构建机执行
联网制备机按 runtime-lock.json 取得 Python/Kotlin、两个 Temurin JDK、JUnit 五个归档，JDK21 与 25 独立。用 pip download --only-binary=:all: --implementation cp --platform win_amd64 --python-version 3.15 --abi cp315 --require-hashes -r requirements-cp315-win64.lock -d wheels 取得并校验 wheel，然后断网。Prepare-Runtime.ps1 在新目录解压，验证所有归档和 wheel，并实际导入科学计算包。将其输出部署到**独立候选镜像**内 C:\\SmartCourseRuntime；运行器显式使用清单内 Temurin 21.0.13.1+2-LTS（不依赖全局 JAVA_HOME）、JUnit、普通 ScStudent 账户、AppContainer、分离的编译/运行身份和 Job Object。只有模板构建管理员可写工具目录；普通任务不可写。由管理员验证运行、编译及网络隔离后关机并冻结基盘。不要在学生任务或生产基盘上执行制备。

## 热池 / 边界
- JUDGE_BASE_VMS=4、JUDGE_SCALE_AT=2、JUDGE_MAX_VMS=6。默认每台 4 vCPU、8 GiB，JUDGE_HOST_RESERVE_GIB=4，JUDGE_MIN_FREE_GIB=24。QEMU 预分配内存；限额 6 并不代表 48 GiB 宿主能启动 6 台。预热取决于主机剩余内存/磁盘。新课上线前按实际内存留量与 CPU、磁盘压测校准。
- 每 slot 使用唯一回环 SSH 端口。将**独立可信渠道验证**的模板 SSH 公钥预先放入 state/guest_known_hosts，以 smartcourse-guest 为别名。验证失败不启动。操作系统进程组应随服务停止，确保没有遗留的 QEMU 进程。
- 每个执行请求租用独占 VM；成功、错误、超时都先终止整台 VM、删除一次性 qcow2 差异盘，再从只读基准创建新一代差异盘。等干净虚机通过运行时探测后才能重新出租。没有任何用户写入持久化到基盘。无法确认销毁时该 slot 隔离，绝不重新分配；修复后需管理员检查重启。
- /pool/status 仅监听 loopback；分别显示 cold/warming/ready/busy/resetting/quarantined。四台中两台忙时提出增开请求，依照资源上限；多余空闲机回收。此处为磁盘快照/冷启动的新客体，不是内存快照恢复，冷却与启动耗时必须在真实 KVM 上测量。
- 稳态并发还受 SmartCourse worker 的运行时 JUDGE_CONCURRENCY 与 WORKER_CONCURRENCY 限制。旧生产曾设为 1，上线应在排空后显式对齐。前端人数 != 同时评测人数。突发请求按 FIFO 排队，JUDGE_POOL_WAITER_LIMIT 默认 32（最大 128），JUDGE_POOL_WAIT_SECONDS 默认且上限 45 秒，满队列/到期用 503 施加背压。应用到判题节点的独立异步 HTTP 预算为 185 秒，给排队、执行及销毁留时间；不是浏览器同步请求。

## 验收状态
无 KVM 的机器可实测独立解释器、标准库、JVM、JUnit、编辑器与 API/worker 使用固定测试回执；这些不证明镜像本身能启动、AppContainer 实际可访问 wheel 原生库或真实并发吞吐。上线前还需一次隔离真机四槽开机、两忙扩容、正常/失败/超时后状态清除、恢复失败隔离、Java GUI 截图回归及资源峰值验收。此变更未执行生产操作。

## 原 Java 21 部署参考（历史配置，不要照搬 worker 并发数）
# SmartCourse Windows Java 阅卷节点

每个 Piston 执行请求独占一台 Windows Server 2025 虚拟机。调度器串行处理请求，虚拟机退出后将差分磁盘移入回收站。运行环境使用 JDK 21、Windows Python 3.15、OpenSSH 和可交互的普通用户桌面。

## 构建

在 Windows PowerShell 中使用 MinGW-w64 编译控制程序。以下命令从本目录执行。

```powershell
x86_64-w64-mingw32-g++.exe -std=c++20 -Os -s -static -municode sandbox.cpp -o sandbox.exe -luserenv -ladvapi32 -lgdiplus -lgdi32 -luser32
```

将本目录的脚本、Windows 可执行文件和 JUnit Platform Console Standalone 1.12.2（文件名 `junit.jar`）放入服务器工作目录的 `hardened/`。在该子目录使用 JDK 21 编译独立运行包。

```bash
mkdir -p classes
javac -encoding UTF-8 -cp junit.jar -d classes WindowsJUnit.java
jar cf runner.jar -C classes .
```

## 部署条件

- 服务用户 `mooc-java` 需要 KVM 权限和可用的 GIO 回收站。工作目录为 `/home/kenvix/mooc-java`。基础磁盘为 `windows.qcow2`，就绪标记为 `windows.ready`。服务仅需读取基础磁盘，写权限限于 `state/`。
- 模板需要在下一次启动时自动登录普通账户 `ScStudent` 一次。每台虚拟机从同一份关机模板启动。自动登录仅用于隔离的图形会话。禁止使用管理员自动登录。维护模板后需重新检查下一次启动的登录设置。
- Windows 管理密钥为 `state/windows-key`，SSH 隧道密钥为 `state/link`，教学服务器主机公钥记录位于 `known_hosts`。私钥不可分发给任务。安装并启用两个 systemd 服务单元，教学服务器即可通过回环地址访问判题服务。
- 教学服务器上的 Worker 使用主机网络和教学数据库，设置 `WORKER_ROLE=judge`、`PISTON_URL=http://127.0.0.1:21921`、`JAVA_RUNTIME_VERSION=21.0.0`、`JUDGE_CONCURRENCY=1`、`WORKER_CONCURRENCY=1`。数据库中保存的同名设置优先。前端和 Worker 要同时包含截图字段 `window_png` 的处理逻辑。

## 验证与维护

在教学服务器执行 `curl -fsS http://127.0.0.1:21921/api/v2/runtimes`。随后用隔离课程验证中文输入输出、JUnit 全部及部分通过、编译错误、超时、Swing 试运行和教师评分。只检查语言列表无法确认图形会话可用。

在宿主机执行 `journalctl -u mooc-java -u mooc-java-link` 查看请求记录。定期检查 `state/.local/share/Trash` 占用。维护前暂停接收任务，等待已有任务结束。更新磁盘时先移走就绪标记，确保没有进程使用模板。

独立桌面只截取 Java 主进程的可见窗口客户区。快速关闭、移出屏幕、最小化或超过图片大小限制的窗口可能没有截图。截图不参与评分。JUnit 教师测试仍需在同一 JVM 调用学生类，宿主机校验测试事件并统计数量，教学 Worker 计算分数并写入数据库。
