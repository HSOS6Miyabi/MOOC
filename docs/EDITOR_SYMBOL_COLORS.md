# SmartCourse 编辑器符号配色

桌面 Monaco 与触屏 CodeMirror 共用颜色角色。浅、深是独立调色板；当前主题内同一角色跨语言一致，类、接口、枚举、记录类、注解、函数、方法、静态方法、普通变量、参数、字段、属性、常量、运算符重载入口均有独立色。主题只作用于代码编辑器。普通关键字、字符串、注释与运算符仍使用常见语法配色；未识别的名字不凭大小写推断。

- **Java**：连接有语义服务的分析网关时，优先使用 javac 已解析的声明/引用。标准 Java 运算符不会被标作用户自定义重载。没有服务时，使用 Lezer 的明确声明结构；不能证明是编译期常量的 final 字段仍是字段。
- **Kotlin**：前端结构层识别类、接口、枚举、注解、构造属性和成员属性、函数/方法、明确的 const、对象/伴生对象中明确使用 @JvmStatic 的方法，以及声明使用 operator 的函数。不从名字大小写给引用分型，普通 + 等不声明重载，不推断动态调用或其他文件绑定。
- **Python**：前端结构层识别 class、函数、方法、变量/参数、类字段、显式 @property 和 @staticmethod 声明、已导入 typing.Final 的明确注解以及类中的正式运算符特殊方法声明。不把普通 class 当接口，不把大写普通变量当常量，也不把调用处的 + 当重载。仓库锁定的 Pyright 1.1.414 的实际 initialize 响应未提供 semanticTokensProvider，仍提供 documentSymbol、completion、hover、signatureHelp。

协议使用一个现有文档会话的 semanticTokens op，优先 LSP full legend/data 的 UTF-16 偏移；客户端校验数据边界、顺序和范围。空、不可用、无法校验、变化中的旧文档不会抹掉语法回退或染到当前文档。远端请求等输入空闲 750ms、文档变化即取消，附加角色着色限制在 32,768 UTF-16 单元以内；超出时普通编辑器语法高亮继续可用。

浏览器证据使用合成题目，不访问生产。运行本机 Vite 后可执行 frontend/tests/semantic_colors_e2e.cjs（通过 SC_COLOR_FIXTURE_URL 指定隔离入口）。检查六个语言／端组合在浅、深各一轮，包括普通文字、当前行及选中背景。可用 SC_JAVA_COLOR_COMPILER_RECEIPT 指向同一段合成源码的真实 javac semanticTokens 收据，单独复验浏览器消费；收据重放不应表述为真实 WebSocket 传输。
