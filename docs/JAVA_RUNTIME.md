# Java 判题运行环境设计

执行环境与教学 API 分别部署，学生提交通过异步任务发送到内部 Piston 服务。Rust 执行器位于 backend/src/judging.rs，运行包位于 deploy/piston。

## 自定义 Java 21 运行包

运行包预置 JDK 21、JUnit 5 standalone JAR、多文件编译脚本和运行脚本。使用镜像预置目录，在 API 启动时自动装载。

Piston 数据目录内的 packages/java/21.0.0/ 至少包含：

| 文件或目录 | 用途 |
| --- | --- |
| pkg-info.json | language、version、aliases、build_platform |
| .ppman-installed | 启动扫描标记 |
| .env | 已展开的 PATH、JAVA_HOME、JUnit 路径 |
| compile | 按顺序接收所有 UTF-8 源文件名，执行多文件编译 |
| run | 接收首文件名和运行参数，执行程序或测试 |
| jdk/ | 完整 JDK，包含 java 和 javac |
| junit.jar | JUnit 5 运行与测试 API |

build_platform 使用 docker- 加目标镜像的发行版 ID，例如 docker-debian。启动扫描读取 .ppman-installed 和 pkg-info.json；environment 可以保留作构建说明，但不会在启动扫描时执行，因此必须预置 .env。

官方约定见 [运行包规范](https://github.com/engineer-man/piston/blob/master/packages/CONTRIBUTING.MD)、[启动装载](https://github.com/engineer-man/piston/blob/master/api/src/index.js)、[运行时实现](https://github.com/engineer-man/piston/blob/master/api/src/runtime.js)。

## 提交与执行

Piston 的 files 是有序数组，首项是主要文件。compile 接收所有 UTF-8 文件名，run 接收主要文件名及 args。程序输入通过 stdin 传递。[执行实现](https://github.com/engineer-man/piston/blob/master/api/src/job.js)

系统执行标准输入输出测试和教师 JUnit 测试。教师依赖由运行环境预先提供，执行时不联网下载依赖。程序、测试用例、编译输出和运行结果按任务分别保存，隐藏测试及参考答案不返回学生端。

## 执行限制与评分

compose.judge.yaml 将编译墙钟时间设为 60 秒、编译 CPU 时间设为 30 秒、编译内存设为 1 GiB。运行请求最多使用 30 秒 CPU 时间、32 秒墙钟时间和 2 GiB 内存。Rust HTTP 请求超时为 120 秒。

标准输入输出题按测试权重计算成绩。JUnit 通过独立的可信运行器输出测试计数，学生代码使用受限的 ProtectionDomain；程序、教师测试及运行器分别编译和加载。编译时禁止学生程序与教师测试生成同名类，运行时校验被选中的测试类来自教师测试目录。判题服务只接受当前 JUnit 运行包（协议版本 2）返回的唯一评分结果；远程判题节点须在更新 API 和 Worker 前更新 Piston 镜像。运行环境的进程和资源限制仍由 Piston 执行。

评分任务保存作答版本和任务租约。人工修改成绩或重新评分后，旧任务不能覆盖当前成绩。学生通过作答接口读取已公布的成绩；通用判题任务结果仅供教师读取。

## 运行检查

已在 Ubuntu2 构建 smartcourse-piston:test，并检查十项运行行为：多文件与 UTF-8、标准输入输出、编译错误、运行超时、内存限制、JUnit 成功和失败及部分得分、文件和进程权限、反射限制，以及提前退出或伪造评分输出。结果保存在 tests/.local/piston-java-validation.json。

Rust 队列与 API 的完整集成检查通过，脚本位于 tests/java-judge/。覆盖中文输入输出、JUnit 正确与部分评分、编译失败、任务重试和人工评分保留。运行参数固定 file.encoding、stdout.encoding、stderr.encoding 为 UTF-8，语言环境使用 C.UTF-8。

### 学生可见的程序诊断

编译未通过时，可显示能确定属于学生所交源码的文件名、行列和安全原因；不返回编译器原始日志或教师测试源码。公开样例可显示经处理的程序输出；含私有依赖时不显示原始错误输出。正式判题只显示可公开的诊断和结果原因，不返回隐藏用例的输入、期望值、原始日志或程序截图。此前没有安全诊断的历史运行须重新执行才能查看具体原因。

## 教师试运行与升级顺序

新版浏览器在已授权的教师试答请求中附带 UUID（`async_id`）。涉及 Java 的单题运行和整份试答在数据库中建立 `teacher_trial` 任务；只有支持该类型且宣告 Java 运行时就绪的 Worker 才会领取。浏览器通过授权的任务接口轮询，区分排队、执行、完成及失败。重复发送同一编号和内容不会重复执行；试运行不会写学生作答或分数。候队超过 5 分钟不会再执行；查询该票据会获得失败原因。后台执行总时限为 5 分钟，不对执行失败的任务自动重试。单题票据仅在当前浏览器标签的会话存储中保存 24 小时，不存源码或密码；返回同一题可查看上次结果。旧客户端不传 UUID 时仍走同步接口，最多等待 45 秒。

沿用原有 jobs / worker_capabilities 表，不新增数据库迁移。部署时先升级判题 Worker 并确认 Java 与 teacher_trial 能力，再升级 API/前端；若没有可用新节点，页面会提示服务暂不可用且不入队。回滚前先让正在运行的教师试答排空；旧 Worker 不识别该任务类型。仍须在真实部署确认入口网关、Worker 和 Piston 配置；本地接口通过不等于生产连通。

在没有生产数据的本机测试服务上，设置 `SC_TRIAL_BASE` 和 `SC_ROLE_TEST_ADMIN_TOKEN` 后运行 `python tests/teacher_trial_queue.integration.py`。测试会创建新的合成教师、教学班和编程题。
