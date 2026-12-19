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
