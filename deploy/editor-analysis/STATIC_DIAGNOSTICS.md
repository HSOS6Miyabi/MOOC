# 静态诊断

默认关闭。在网关与分析 worker 均已更新到支持该协议的镜像后，给两者明确设置
`LSP_STATIC_DIAGNOSTICS=1`，再开启前端诊断。旧网关不宣告能力，前端也不发送该请求。

- WS `diagnostics` 采用现有的当前文件快照、请求 id、`rev` 与权限校验。成功返回
  LSP 风格 0 基 UTF-16 文档范围（末端不包含）、严重度、文字消息、来源。实际分析后没有
  诊断才返回空数组；未启用、被前台打断、并发占用、引擎不可用或超过限制返回 null。
- Java 使用目标 JDK 的 javac 解析及类型检查，关闭注解处理，不做代码生成。
  Kotlin 使用随服务安装的 K2 Analysis API 常规检查器和 PSI 语法错误。
  Python reuses the pinned resident Pyright server and static stubs. Its pull request
  analyzes the open document without spawning a second Node/CLI process.
- 每个 worker 只允许一个低优先级静态诊断子进程。前台补全/悬浮/签名请求会先等待该进程
  取消回收；Kotlin 不同时启动另一套语义编译器。相同租约、文件和完整快照复用结果，
  最多保留20个文件的最近结果，租约清理时清空。未完成/过期快照不会显示在新文本上。
- 每次分析最多12秒、读取384 KiB、返回120条；单条消息最多600字符。
  JDK诊断JVM heap 256MiB，K2诊断 heap 512MiB（另限制 metaspace/code cache），
  Python uses the resident analyzer and keeps the existing container limits; its cold pull has a 16-second budget.
- 用 worker 镜像相同引擎/类路径配置运行 `python test_diagnostics_ws.py`。
  设置 `TEST_DIAGNOSTICS_JDK25=1` 额外测 JDK 25。用真实本地网关/worker与合成源码覆盖
  emoji 后的起止位置、静态错误/干净文档、重复快照、撤销慢K2与旧revision。
  该测试不是线上高并发资源容量验收。

- Java 另对有类型、直接可证的运行错误给出警告：整数除法或取余的字面零（含 `/=`、`%=`），
  直接新建固定长度数组的字面下标越界，以及字面负长度。仅解析括号、正负号和原始整数类型转换；
  浮点运算、可能拆箱、未知值或可达性不明确时不额外报告。已知先失败的直接子表达式不再重复提示后项；不新增后台请求。
- 运行 `python test_java_runtime_advisories.py <JDK21路径> <JDK25路径>` 可用两版真正的 javac API
  验证字面范围、合法／未知输入和部分输入回退；仅编译诊断工具，不生成或运行学生字节码。
- `python test_java_runtime_advisories_ws.py <JDK25路径>` 以本机真实网关、worker 和合成身份验证
  UTF-16 范围、快速编辑/切文件后旧诊断不串入，无需访问线上；不代表浏览器呈现或真实环境负载验收。

Python：在 Pyright 结果可用后，补充检查模块中已知会求值的直接字符串、bytes 或列表
字面量下标。越界提示是静态警告，不运行代码；列表元素必须为无副作用的字面量。
跳过条件分支、短路、推导式、拆包、别名及原生诊断已覆盖的范围；元组仍交给 Pyright。
