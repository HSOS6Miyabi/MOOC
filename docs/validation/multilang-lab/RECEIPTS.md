# 多语言、题目导航与编辑器：验证台账
隔离工作树，2026-12-18 UTC。所有账号、课程、答案是测试夹具；无生产提交。测试分层不能互相替代。本轮前端再次 tsc + Vite build 成功（21.37 秒，本机环境）。源码基线 a71350ec2980bd8a3a04d7b55dd24667917543bd；运行时实现提交 53a69b6b2be6090a2480de59e358a3e6cab40021。

| 层 | 已验证 | 未证明 |
|---|---|---|
| Rust/React | cargo test --offline 全套 138；pnpm build；桌面与移动引擎 Kotlin、Python 着色及降级提示交互 | 不能由构建成功推导部署成功 |
| 真实 Windows 工具链（隔离制备目录） | CPython 3.15.3 的 30 个哈希锁定 wheel；实际导入并运行 NumPy、SciPy、pandas、sklearn、pytest、Pillow、requests、matplotlib 离屏渲染；Kotlin stdio 7→14；Kotlin JUnit 真发现 2 条，1 通过 1 失败。Java/Kotlin stdio JDK25 的非 preview ScopedValue；JDK21 不接受该 API；JDK25 不接受旧 SecurityManager 启动参数 | 非 Windows VM 黑盒；未认定容器替代 Windows 沙箱 |
| HTTP 教学流程 | PostgreSQL18+真实 API、异步 worker、师生账号；创建含三道代码题的 lab、教师试跑、学生运行/提交、教师查看，分别 Python 4/4、Kotlin 4/4、Kotlin JUnit 2/4 | 判题传输是读取独立实编译回执的严格 fixture，不是实连候选 VM |
| 热池 | 30 客户端模拟、4→6→4、失败 reset 隔离、每次销毁，见 deploy/windows-judge/test_pool.py | 未在真实 KVM+授权独立 Windows 基盘验证启动、快照销毁、耗时和吞吐 |
| 语义 | 每个 JDK 21/25 各 9 个真实编译器符号用例，涵盖 Swing/AWT、Files、Collections、Stream 推断；Pyright NumPy/SciPy/pandas 以及解析文档，DataFrame 两个签名；Kotlin 2.5.0 官方开源 Analysis API：Iterable.map 推导、同题 String 扩展和错误接收者过滤；用户扩展的签名、悬停和源 KDoc 实测；冷进程 3.14/2.58/2.69 秒（三次本机样例，不是班级容量） | 不代表穷尽所有 Java/Kotlin 编辑形式，真实 JButton 方法源码文档/hover 和 JTable 7 个构造签名另经 test_rich.py 验证，未覆盖全套编辑场景。声明补全不能推测 Python 动态运行时对象。无 30 人 IDE 延迟证明 |
| WS 会话 | test_gateway.py 实际 socket+worker，模拟授权回调：双标签只读/接管、旧版拒绝、跨用户/实验/题无源文、重连与到期清理。另 run_local_auth_fixture.py 用真实 API / PostgreSQL Cookie 授权；教师/所属学生通过，无关用户/教师入口/错误 Origin/缺题拒绝，真实 Pyright scipy 提示 | 二者均独立于生产。第二项不是 Docker 全链；活跃操作及异步结果前重新验权，空闲连接每 10 秒复查；不是账户事件推送；不可把 WS 的版本保护等同整份 HTTP 草稿写入锁 |
| 考试式实验页 | Playwright Chromium desktop / mobile 混合实验，一次一大题；最多一台活动编辑器，三道代码题内容不串，回题小题及草稿保留，光标精确回到原文件原位置继续插入；移动题号收纳/展开、最后的非浮动交卷按钮 | 截图是合成课程；不代表真实移动设备各种输入法 |
| 镜像 | 本次早期非发布 Linux/amd64 gateway manifest sha256:32ed53de68d5bb21d9a7e14189d91fbe56a857ac5255c2b4206dd26bc3d8ad5d；早期 worker manifest sha256:f2dda48c811b05c861052c404ee6a7e5380e77d150c5b2b3e7ae4ae2cee0992d | 两者均未发布；早期 worker 不含新增 Kotlin 实现，不能当成最终发行摘要。完整应用镜像在本地 Docker 空间不足而失败；仅清理本次资产，未全局 prune |
| 生产 | 只读确认原 Java21 runtime；当前 SSH 身份无 Docker/socket 权限且非交互 sudo 不允许 | 未升级，也未替换生产基盘、数据库或服务。无可发布最终镜像摘要 |
 
## 截图指纹
- [desktop-lab.png](desktop-lab.png) — 27307 B; SHA-256 `bbad18ea9e4433476238903d24fa722e88dd0b08ca00ad80bfc12f3663534cd9`
- [mobile-lab-sheet.png](mobile-lab-sheet.png) — 20234 B; SHA-256 `fdacf4504182d423a7c8c540853d678e39eadb99832f2e448ab0a2290bd3c007`
- [mobile-lab.png](mobile-lab.png) — 20877 B; SHA-256 `0cd5b5e608da88cf2a67d3f667f313af609a97d55202ea249ce33b0858987b7b`

## 新增运行资料及分组回归（2026-12-18 UTC）
- 十题上限：桌面/手机两端各 4 套 Playwright 穿越 10、11、21 和 10 小题 + 开放大题 + 2 小题；范围、原顺序、精确题数、草稿、已答状态和底部抽屉均通过。没有虚拟题/跨大题重排。
- 独立 Windows 制备目录：实际 Java、Kotlin、CPython 分别读两份带中文名的原字节并匹配两个 SHA256；PNG 解码宽度为 3。第二个全新工作目录为空。JDK21 Java/Kotlin JUnit 各发现/运行/通过 1 条，断言 SecurityManager 保持开启并读取精确清单文件。
- PostgreSQL18 + 真实 API/异步 worker + 严格白名单合成数据驱动：教师与所属学生试跑，两个题 3/3 + 3/3；第 2 题没有输入文件。无关用户/错误题拒绝下载。修订为同名新字节后旧答卷仍能读取旧 ID/SHA256。桌面/手机均实际上传题目资料、显示公开 TXT/PNG 入口并下载匹配哈希。传输适配的受信任合成程序实际读文件，但不是 Windows VM 的黑盒测试。
- 真实全栈浏览器发现并修正学生题面缺少 language、jdk_target 字段；公开题面只返回规范化的附件清单而非私有测试。普通本地静态提示不能替代语义回执。

- 真 Cookie + 真实学生页 + 隔离 OCI 网关/分析器（只读根、不同非特权 UID、分析器无外网 namespace）：桌面 Monaco 和移动 CodeMirror 各逐项验证真实 WS 回包及实际可见菜单，SciPy minimize / Kotlin 自定义 courseProbe / Swing JButton.addActionListener 共 6/6。隔离夹具的 IPC 转接不是正式 Compose 网络。
- 从实际 JDK 模块导出的不可变公开顶级类索引：本地 JDK21 3969、JDK25 4148（不同厂商/更新的架构可能有不同计数）；不是嵌套类/成员的总数。21/25 各 15 个分模块实测覆盖 javax.sound、XML/XPath、W3C DOM、Swing/AWT、Files、Stream、Collections 静态导入与跨包类型。

- Rust 全套 140/140 通过，覆盖公开语言字段保留、隐藏测试删除、文件名/类型校验与 API 描述目录。原有 Java 21 JUnit 没有通过关闭 SecurityManager 来适配 25：候选独立使用官方校验的 Windows Temurin 21.0.13.1+2-LTS（2026-11-17，SHA256 见 runtime-lock.json），相同版本运行两种语言各 1/1 可读公开文件，Kotlin 双测试一过一错。官方 JUnit 1.12.2 SHA256 为 329bd10288875a74d04c9ca6b7c9889c265ddf87b21a9ea42a7f7392f391472a。

- 本地 Linux/amd64 工程候选（非发布注册表、不是整站生产镜像）：基于早期 OCI 根补入当前锁定的分析依赖、Java/Kotlin 编译产物和 JDK 公共索引，再用 umoci 封装。网关 manifest sha256:e72c5febe9259259e45db531ec226203372522f81d7e906849c8271a5cd88357；分析器 sha256:60ab344d9651783129b80b26517f6b4e635d3e1a7e9dcbccd9ea7ddad03d241c。未上传；可发布镜像仍须从本仓 Dockerfile 完整构建、对正式 Compose 复验并记录其独立摘要。
- 候选 Windows 新节点用开机核验的运行时和 JDK 返回版本字段（旧节点未返回时不伪造）；同次评分的多个版本不同则拒绝混合结果。
## 后续正式 Compose 隔离实测

站点、网关与两分析工位已用正式 Nginx Compose、实建 Docker 镜像、临时 PostgreSQL 和合成认证实测通过。具体运行、两处修正、归档与仍未通过的 Windows/生产门禁见 [COMPOSE.md](COMPOSE.md)。早期磁盘/命名空间记录属于当时验证，不替代这个更新。
