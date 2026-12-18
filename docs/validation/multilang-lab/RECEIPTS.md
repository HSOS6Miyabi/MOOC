# 多语言、题目导航与编辑器：验证台账
隔离工作树，2026-12-18 UTC。所有账号、课程、答案是测试夹具；无生产提交。测试分层不能互相替代。本轮前端再次 tsc + Vite build 成功（21.37 秒，本机环境）。源码基线 a71350ec2980bd8a3a04d7b55dd24667917543bd；运行时实现提交 53a69b6b2be6090a2480de59e358a3e6cab40021。

| 层 | 已验证 | 未证明 |
|---|---|---|
| Rust/React | cargo test --offline 全套 138；pnpm build；桌面与移动引擎 Kotlin、Python 着色及降级提示交互 | 不能由构建成功推导部署成功 |
| 真实 Windows 工具链（隔离制备目录） | CPython 3.15.3 的 30 个哈希锁定 wheel；实际导入并运行 NumPy、SciPy、pandas、sklearn、pytest、Pillow、requests、matplotlib 离屏渲染；Kotlin stdio 7→14；Kotlin JUnit 真发现 2 条，1 通过 1 失败。Java/Kotlin stdio JDK25 的非 preview ScopedValue；JDK21 不接受该 API；JDK25 不接受旧 SecurityManager 启动参数 | 非 Windows VM 黑盒；未认定容器替代 Windows 沙箱 |
| HTTP 教学流程 | PostgreSQL18+真实 API、异步 worker、师生账号；创建含三道代码题的 lab、教师试跑、学生运行/提交、教师查看，分别 Python 4/4、Kotlin 4/4、Kotlin JUnit 2/4 | 判题传输是读取独立实编译回执的严格 fixture，不是实连候选 VM |
| 热池 | 30 客户端模拟、4→6→4、失败 reset 隔离、每次销毁，见 deploy/windows-judge/test_pool.py | 未在真实 KVM+授权独立 Windows 基盘验证启动、快照销毁、耗时和吞吐 |
| 语义 | 每个 JDK 21/25 各 9 个真实编译器符号用例，涵盖 Swing/AWT、Files、Collections、Stream 推断；Pyright NumPy/SciPy/pandas 以及解析文档，DataFrame 两个签名；Kotlin 2.5.0 官方开源 Analysis API：Iterable.map 推导、同题 String 扩展和错误接收者过滤；用户扩展的签名、悬停和源 KDoc 实测；冷进程 3.14/2.58/2.69 秒（三次本机样例，不是班级容量） | 不代表穷尽所有 Java/Kotlin 编辑形式，真实 JButton 方法源码文档/hover 和 JTable 7 个构造签名另经 test_rich.py 验证，未覆盖全套编辑场景。声明补全不能推测 Python 动态运行时对象。无 30 人 IDE 延迟证明 |
| WS 会话 | test_gateway.py 实际 socket+worker，模拟授权回调：双标签只读/接管、旧版拒绝、跨用户/实验/题无源文、重连与到期清理。另 run_local_auth_fixture.py 用真实 API / PostgreSQL Cookie 授权；教师/所属学生通过，无关用户/教师入口/错误 Origin/缺题拒绝，真实 Pyright scipy 提示 | 二者均独立于生产。第二项不是 Docker 全链；撤权靠短轮询，不是推送；不可把 WS 的版本保护等同整份 HTTP 草稿写入锁 |
| 考试式实验页 | Playwright Chromium desktop / mobile 混合实验，一次一大题；最多一台活动编辑器，三道代码题内容不串，回题小题及草稿保留，光标精确回到原文件原位置继续插入；移动题号收纳/展开、最后的非浮动交卷按钮 | 截图是合成课程；不代表真实移动设备各种输入法 |
| 镜像 | 本次早期非发布 Linux/amd64 gateway manifest sha256:32ed53de68d5bb21d9a7e14189d91fbe56a857ac5255c2b4206dd26bc3d8ad5d；早期 worker manifest sha256:f2dda48c811b05c861052c404ee6a7e5380e77d150c5b2b3e7ae4ae2cee0992d | 两者均未发布；早期 worker 不含新增 Kotlin 实现，不能当成最终发行摘要。完整应用镜像在本地 Docker 空间不足而失败；仅清理本次资产，未全局 prune |
| 生产 | 只读确认原 Java21 runtime；当前 SSH 身份无 Docker/socket 权限且非交互 sudo 不允许 | 未升级，也未替换生产基盘、数据库或服务。无可发布最终镜像摘要 |
 
## 截图指纹
- [desktop-lab.png](desktop-lab.png) — 27307 B; SHA-256 `bbad18ea9e4433476238903d24fa722e88dd0b08ca00ad80bfc12f3663534cd9`
- [mobile-lab-sheet.png](mobile-lab-sheet.png) — 19140 B; SHA-256 `a030c5b95544843dfc09b27977e37391bdab7e46beaa47b41ec4977943c69934`
- [mobile-lab.png](mobile-lab.png) — 21020 B; SHA-256 `e3ef55c814da7d71e4bc46bf9cae11d78fbe3ab60dd02a6dc2f060e0bdc16e01`
