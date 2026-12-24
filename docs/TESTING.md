# 测试记录

更新时间：2026-12-24。

## SmartCourse 0.1.30（2026-12-24）

### 教学界面

- 放映回归通过 7 个场景。1440 像素下使用键盘重试，320 像素下使用触屏重试。退出后恢复文档页码和焦点。快速切页、撤销访问与更换文档均通过检查。三页 PPTX 由 LibreOffice 转换，浏览器使用 PDF.js 加载预览、切页和搜索。
- 学生只有一个课程集时直接进入，返回时恢复焦点。教师和课程负责人看不到确认完成按钮，浏览器也不读写其学习进度。普通附件在 320、390 和 1440 像素宽度下均可使用。
- 头像策略覆盖无要求、建议和必须三档，检查浅色和深色主题、已有头像、账号切换及登录后的提示。上传选择器通过 9 项浏览器测试。讨论、题目附件和视频试播各通过 6 种宽度与主题组合。
- 编辑器在窄屏中保留一行工具栏，运行和全屏按钮固定显示。测试检查触控区域、键盘顺序、全屏进出、关闭判题浮层后的焦点及文档横向宽度。右侧文档在桌面和手机上均可自动显示或手动打开。运行和历史诊断面板通过三种宽度检查，诊断消息传输通过 6 项测试。
- 使用 JDK 25 的 JdkHints 检查 `var` 和 `Arrays.binarySearch`。三种正确调用没有错误，两种参数不匹配的调用均定位到相应表达式。按键间隔 65 毫秒时，三种宽度下均展示 18 个重载。两个手机场景均只发送一次自动补全请求。
- Java、Kotlin 学生作答和教师试答覆盖语言切换、文件名检查、语法高亮和补全。使用真实 HTTP 服务和 TimescaleDB 检查作答保存、试运行、提交、评分、旧节点调度和考试限制，见[候选分支 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/51529576131)。

### Windows 判题

每个固定用例使用独立的 Windows 虚拟机和可写磁盘层。启动程序沿用宿主机配置并检查 SSH 监听端口的归属，模板只读。启动时 Python 环境检查的等待时间为 90 秒。候选程序使用 AppContainer 编译和运行，六个用例的编译与执行退出码均为 0，均收到混合编译协议版本 1 的回执。

| 调用方式 | JDK | 实际结果 |
|---|---|---|
| Java 调用 Kotlin | 21、25 | 两次均输出 42 |
| Kotlin 调用 Java | 21、25 | 两次均输出 42 |
| Kotlin JUnit 测试 Java 答案 | 21 | 两项测试各执行一次，按预期通过一项、失败一项 |
| Java JUnit 测试 Kotlin 答案 | 21 | 两项测试各执行一次，按预期通过一项、失败一项 |

Windows 文件通知测试覆盖原子重命名、发布者仍持有删除权限句柄、取消、超时和句柄回收。另有 27 项独立环境、判题池、混合编译及 HTTP 单元测试通过。

## 远程编码节点（2026-12-10）

- 已确认主站数据库凭据、媒体本地存储位置和 62 项已应用迁移；主站与编码节点网络可达。
- 可选共享存储模式的数据库隧道、SFTP 根目录及课程目录访问检查通过，访问范围限制在专用目录。
- [CI run 1040](https://github.com/HSOS6Miyabi/MOOC/actions/runs/48567981153) 全部通过并发布 Docker 镜像。Rust 单元测试通过 124 项，其中 HTTP 编码新增测试 8 项；生产 Compose、媒体 Worker、任务生命周期和浏览器完整流程均通过。
- 应用镜像已在 4 张 A40 上完成 H.264 NVENC 和 HEVC NVENC 实测：640×360、30 FPS、2 秒、60 帧，编码及解码退出码均为 0，输出分别为 355395 和 336626 字节。容器 CPU、内存和 CPU 亲和性未设置配额，7 个驱动库以只读方式挂载。
- HTTP 接口 63 项、主站 Worker 经 HTTP 编码 115 项检查全部通过。4 个单编码任务和 8 个并行任务全部完成，观察到 8 个任务同时运行；NVENC 实际 GPU 顺序为 0、1、2、3、0、1。四种输出均通过尺寸、帧率、时长、音轨及完整解码检查。
- 正式服务已运行，节点和主站 Docker 均开机启用，容器使用 `unless-stopped`。节点在资源配置更新和单独重启后保持 4 GPU、4 编码器，连续 30 次检查通过；主站 Worker 默认 SIGINT 停止用时 0.7 秒、退出码 0，重新启动后心跳及能力恢复。
- 任务文件回收检查通过：协议测试保留 15 组目录、元数据和输入及 14 个完成输出，Worker 测试保留 12 组完整输入输出。可复用源码位于 `tests/remote-media-node/`，汇总见 [节点测试记录](validation/remote-encoder-2026-12-10.json)。

## 后端审查 PR #106 验证（2026-12-07 UTC）

[PR #106](https://github.com/HSOS6Miyabi/MOOC/pull/106)：审查源提交 `78ecf64eb058e73228d8b7b931943ddb6d3a7dca`，目标 `master` 提交 `b530ab4ff05dddca0c09c0a2ae273ffb1ca370e4`，三项工作流实际 checkout 的 PR 测试合并提交均为 `adb37aa6fc17a5d5ff2590f82ac1fd552ffc8d93`。

- [完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47906590272)、[附件保留专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47906590290)、[实际 S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47906590526/attempts/2)均为 `completed / success`。完整 CI 的 Full validation 通过；构建与单元测试日志记录 90 项 Rust 测试通过、0 项失败，Docker Hub 发布步骤按 PR 流程跳过。
- 附件保留专项在 PostgreSQL 中执行迁移与回归 SQL，共享引用、历史记录、到期、恢复、权限、依赖、删除队列及管理专项检查通过。
- 实际 S3 首次运行在浏览器依赖安装阶段取消，仅重试一次；[重试任务日志](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47906590526/job/146968471418) 显示 90 项 Rust 单元测试全部通过，并确认 `Unavailable provider cleanup is deferred without blocking healthy upload expiry.` 与 `Discussion attachment upload respects feature controls and archived classes.` 两项关键回归通过。真实 S3 并发会话、分片上传、重定向、提供商切换、授权、HEAD/Range、对象删除及回收保留均通过；浏览器桌面与移动端、真实 multipart PUT / direct GET、附件设置、超限拒绝、实际 AVIF 和视频上传、讨论发布、题目持久化及响应式布局检查通过。

## 考核统计与资源清理专项（2026-12-05）

- [考核统计 HTTP 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47538673356/job/145732483774) 使用 1,000 名学生、5,000 份作答、100,000 条题目评分，汇总接口耗时 718.92 ms，响应 139,102 字节；核对成绩选择、筛选选项、跨考核题目归属、统计权限、分页、日期校验及导出结果。
- [资源清理 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47539092430)、[S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47539092418) 与 [附件回收专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47539092508) 全部通过。媒体 Worker 集成测试持有数据库表锁，检查竞争期间事务未修改记录、锁解除后到期附件进入回收站，以及恢复附件的完整流程。
- 浏览器专项入口：`frontend/tests/visual_extra.cjs`，覆盖考核筛选、学生搜索、CSV 导出、桌面表格、390 与 360 像素移动端记录布局以及筛选框宽度。工作流保存实际截图及检查结果。

- [考核统计联合 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47613421070)、[S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47613421073) 与 [附件回收](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47613421100) 全部通过；包含综合成绩及多因素认证功能的联合版本完成千人考核统计复测，耗时 1,074.00 ms，响应 139,097 字节。实际检查六张统计页面截图，并通过 360 与 390 像素移动端字段、宽度及交互检查。[浏览器截图及布局记录](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47613421070/artifacts/15971919457)。
- [名单式考试专项 HTTP](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47614062242/job/145970733420) 验证名单人数、未安排学生的成绩、统一截止时间、解除名单限制和历史作答保留；千人考核统计复测耗时 1,024.46 ms，响应 139,099 字节。[完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47614062242)、[S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47614062249) 与 [附件回收](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47614062204) 全部通过。

## 大规模性能与并发验证（2026-12-05）

| 专项 | 测试规模 | 实测结果 |
| --- | --- | --- |
| [学习统计](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535195686) | 1,000 名学生、100 个课程条目、100,000 条进度及 300,000 条学习事件 | HTTP 耗时 1,296.65 ms；响应 331,215 字节；统计总数、筛选与访问权限检查通过 |
| [学情预警](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535584666/job/145722907536) | 1,000 名学生、2,000 项预警 | 首次扫描 426.70 ms，重复扫描 351.78 ms，解除预警 1,311.85 ms；2,000 条建立记录及 2,000 条解除记录准确且无重复 |
| [代码相似度](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535584666/job/145722908370) | 1,000 份同题 Java 提交、499,500 组精确匹配 | 6,784.23 ms；Worker 峰值工作集 51,548,160 字节；报告保留前 1,000 项 |
| [考试容量](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47536340856/job/145724806681) | 200、500 名学生分别完成考试；并发作答流程上限分别为 200、500 | 两轮全部通过；500 路访问状态 SSE 均收到启用及解除通知，500 份作答及成绩一致，HTTP 与传输错误均为 0 |

500 人名单启用、解除分别耗时 19.74 ms、9.43 ms。两轮考试测试的接口 P95 如下：

| 操作 | 200 人 | 500 人 |
| --- | ---: | ---: |
| 普通身份查询 | 2.32 ms | 3.73 ms |
| 集中登录会话查询 | 97.93 ms | 96.41 ms |
| 开始考试 | 125.55 ms | 131.50 ms |
| 保存答案 | 133.78 ms | 142.14 ms |
| 提交考试 | 147.63 ms | 154.79 ms |

测试采用预建登录会话、单道客观题及托管 CI 的隔离 PostgreSQL/API 环境。普通身份查询延迟在名单解除后测量。上述数据属于相应测试环境及数据集的实际测量结果。

## 并发状态、分片恢复及完整流程

| 范围 | 验证记录 |
| --- | --- |
| 考试连续性、身份查询及 SSE 会话撤销 | [#60 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47518242989)、[S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47518243028)、[附件保留](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47518242990) |
| 助教检索、字幕索引及附件生命周期 | [#61 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47519743037)、[S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47519743038)、[附件保留](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47519743098) |
| 分片上传中断、临时目录及重复完成请求 | [#64 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47527576101)、[S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47527576047)、[附件保留](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47527576020) |
| 学习统计与进度 | [#65 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535195686)、[S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535195717)、[附件保留](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535195697) |
| 考核切换、考试名单导入及过期请求取消 | [#66 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535730570)、[S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535730551)、[浏览器截图与布局记录](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535730570/artifacts/15940105355) |
| 批量预警及相似度分析 | [#67 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535584666)、[S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535584660)、[附件保留](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47535584595) |
| S3 分片分页、签名及对象内容 | [#68 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47536180594)、[实际 S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47536180570)、[附件保留](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47536180589) |
| 200 人与 500 人考试容量常规验证 | [#69 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47536340856) |

上述工作流全部通过。S3 分页测试使用真实 S3 服务，强制每页返回一个分片，验证三页清单、续传和完成对象的内容一致性。签发单个分片地址仅发出一次限定一项的清单查询。

## Worker 异常恢复与相似度分析专项（2026-12-05）

| 验证范围 | 测试结果 |
| --- | --- |
| Worker 最后一次租约过期、判题与成绩一致性、失败文件状态、取消后的临时目录清理 | [PR #62 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47526573062) 通过；43 项 Rust 单元测试通过 |
| 相似度有界排序、阈值、跨题目隔离、取消检查、摘要接口及报告读取权限 | [PR #63 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47526635278) 通过；45 项 Rust 单元测试通过 |
| S3 对象存储及附件回收 | [#62 S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47526573080)、[#62 回收](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47526573068)、[#63 S3](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47526635303)、[#63 回收](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47526635283) 全部通过 |

相似度单元测试包含 60 份同题提交，核对全部 1770 个匹配组合、前 1000 项的精确排序及任务取消。候选组合保存上限为 1000 项，实际匹配计算次数仍取决于同题提交数量与内容。1000 名学生提交同一道题的实际负载及内存测量见本文件的大规模性能与并发验证。

## 200 人考试容量与接口性能验证（2026-12-05）

[PR #59 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47517209249) 的 16 项验证任务全部通过。[容量测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47517209249/job/145665873964) 在托管 CI 环境中，通过实际 HTTP 接口启用和解除 200 人安全考试名单，检查名单去重、全部访问状态 SSE 通知、集中登录、作答保存及提交。200 名学生全部完成考试，HTTP 与传输错误均为 0，200 个 SSE 连接全部收到启用和解除通知。

| 操作 | 耗时 |
| --- | ---: |
| 启用 200 人安全考试名单 | 23.42 ms |
| 解除安全考试 | 11.35 ms |
| 普通身份查询 P95 | 5.07 ms |
| 登录 P95 | 195.02 ms |
| 开始考试 P95 | 141.46 ms |
| 保存答案 P95 | 146.63 ms |
| 提交考试 P95 | 161.88 ms |

名单启用与解除的测试目标分别为低于 2,000 ms，普通身份查询 P95 目标为低于 500 ms。测试入口为 `tests/exam-capacity/exam-capacity.integration.ps1`。同一版本的 [S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47517209238) 和 [附件清理专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47517209258) 均通过。上述耗时对应本次 CI 的测试数据及运行环境。

## 助教历史会话与课程知识库专项

HTTP 回归覆盖会话隔离、搜索与重命名、历史分页及删除、考试限制、问答草稿权限、批量导入事务、发布、资料停用及 Dify 联合检索。浏览器专项使用教师与学生实际登录会话、真实 API 和 PostgreSQL，生成问答编辑、发布、导入、资料清单、检索结果、历史列表、重命名、恢复及删除等桌面和移动端截图（29–31 系列）。Dify 实际服务验证见 R27。

[CI run #406](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47387040090)（提交 `9606a854c6b2cfeecf0078c8a5b1705dbc61c00f`）的全部 13 项作业成功，27 项 Rust 单元测试及 136 项补充界面检查全部通过。Playwright 使用实际 API 和 PostgreSQL，验证教师问答发布、学生资料检索与原文定位、会话重命名、恢复与删除等流程；使用视觉模型逐张核查 16 张 1440×900 与 390×720 的实际浏览器截图。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47387040090/artifacts/15869304694)。真实 Dify 服务已通过 R27 专项测试。

## 界面截图与交互验证

[CI run #398](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733)（提交 `4f8849f6aee7cc72b5f0666302282dd83ef3fcf0`）的 13 项任务全部成功：三角色完整流程通过 117 项断言，媒体专项通过 20 项断言，六种浏览器配置通过兼容性检查，补充界面专项通过 112 项检查。归档 320 张截图和 175 份布局记录，页面宽度检查全部通过。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。

教师草稿生成、编辑、预览、审核、课程发布、题库导入、建设指标筛选及分页、Dify 配置和连接、学习画像、预警与干预、管理员教学班管理及相关移动端操作已纳入联合流程。实际截图与关键控件位置检查配合验证。

[CI run #369](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47260256835)（提交 `04dba55137cbda09e8f30e6652ef4f64124f902a`）的 12 项任务全部成功。Playwright 三角色完整流程通过 92 项断言，媒体专项通过 20 项断言，六种浏览器配置分别完成 11 项检查，补充界面测试通过 69 项断言。

- `frontend/tests/visual_capture.cjs` 记录完整页面、浏览器视口及布局测量数据。截图由 GitHub Actions 的 [ui-visual-audit](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47260256835/artifacts/15805334927) 归档保存。
- 本轮最终记录 139 个页面状态和 251 张截图，页面整体宽度检查全部通过。
- 补充测试包括机构账号登录与失败提示、管理员入口、小尺寸窗口弹窗、成员与邀请、题库和题目编辑、真实 Office 文件转换与工作表切换、服务器及浏览器 VP9 试编码、视频播放与字幕、代码质量审阅、相似度报告、个人学习统计和移动端 AI 助教。检查使用实际应用、数据库、后台任务及测试身份和模型服务。
- 窗口调整后等待响应式布局与图表尺寸更新，再检查页面宽度和关键操作按钮的位置。
- 独立目标环境及 AI 建议内容专项见下文。

## 公共代码编辑器专项

覆盖教师初始源码、隐藏依赖、JUnit 源码、学生多文件作答和 AI 代码附件。浏览器专项检查编辑器资源按需加载、12 个源码文件只创建一个编辑器、长源码输入、文件切换、桌面及移动端内容一致、题库实际保存、只读查看，并记录编辑器初始化和切换耗时。公共编辑器专项通过：普通教师页面不请求专用编辑器模块，桌面端首次初始化 431 ms，49,456 字符源码剪贴板粘贴 58 ms，连续添加 11 个文件 577 ms，文件切换 80 ms，移动布局下源码编辑 57 ms。12 个文件共用一个编辑器实例，全部源码经题库 API 保存，并通过跨文件、跨布局内容一致性检查。耗时为托管 CI 的 Vite 浏览器测试实测值，包含相应自动化操作，不代表实体手机的性能。[界面与性能报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47362670084/artifacts/15856123189)。

[CI run #387](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47362670084)（提交 `655946f994b1d50c836612a838583ef37c379d25`）的全部 13 项任务成功，包括三角色流程 97 项断言、媒体专项 20 项断言、六种浏览器配置及补充界面专项 82 项检查。 200 名学生全部完成考试，HTTP 和传输错误均为 0。普通接口、集中登录、开始考试、保存答案、提交作答的 P95 分别为 2.94、136.32、95.99、95.16、102.88 ms。

## 当前状态

CI run #361 已验证：`frontend/tests/learning_events.test.mjs` 检查学习请求串行提交、相同事件编号重试、确认完成及退出保存；HTTP 专项检查同一访问状态 SSE 连接在启用和解除安全考试时收到对应状态；浏览器完整流程检查两个标签页自动进入考试以及解除后自动恢复教学空间；容量专项保持 200 个访问状态 SSE 连接，验证全部会话收到启用与解除通知，并在连接期间完成并发考试和普通接口延迟检查。

CI run #361 的浏览器媒体专项通过 20 项断言，动态三角色流程通过 92 项断言。兼容专项在桌面 Chromium、Edge、Firefox、WebKit 及模拟 Android Chrome、iOS Safari 中分别完成 11 项主要教学流程与布局检查。统一文件存储接口和独立编码工作页已通过完整流程测试。

[CI run #387](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47362670084)（提交 `655946f994b1d50c836612a838583ef37c379d25`）的全部 13 项任务成功，包括三角色流程 97 项断言、媒体专项 20 项断言、六种浏览器配置及补充界面专项 82 项检查。当前实现中的 OpenAPI 前端类型约束、Java 公开样例与隐藏依赖、JUnit 测试类权重、输出比较规则、安全考试行为记录、管理员持久 AI 配置、AI 引用位置、视频试编码与任务信息、学习统计筛选、Java 通过率和代码审阅模型信息均已纳入完整流程。当前验证结果以 CI run #398 和独立专项为准。

本轮新增或改写后的自动化范围：

| 范围 | 当前自动化 |
| --- | --- |
| 前端基础 | pnpm 冻结锁文件安装、TypeScript/Vite/Tailwind 构建；React Router、TanStack Query、shadcn/ui Button/Card 与公共组件；后端导出 OpenAPI 后由 Node 脚本重新生成前端路径/方法类型，检查仓库文件一致性，并由 `request`/`streamAssistant` 在 TypeScript 构建时约束实际调用路径 |
| 身份与入班 | Apereo CAS 和 OpenLDAP 实际服务、CAS/LDAP 模拟协议、统一身份、同步策略、邀请链接；新增同一账号在不同教学班分别作为教师和学生、CAS 邀请返回地址，以及 CAS/LDAP 两个会话映射到同一内部用户后接受同一安全考试限制的回归 |
| 浏览器兼容 | 桌面 Chromium、Microsoft Edge、Firefox、WebKit；Android Chrome、iOS Safari 对应 Playwright 设备。成员、统计、助教、讨论、PDF、Java 编辑器、保存恢复及提交、管理员配置流程均已由 CI run #361 验证 |
| 内容与学习 | 分层资料目录规范化、Markdown 可视化/源码/独立预览、粘贴/拖放图片、恶意 HTML/URI 清洗、站外图片拒绝、课程插图 AVIF 编码；学习统计验证参与人数、完成率、未完成名单以及集合/课程/学生/时间筛选；两页 PDF.js 直接验证翻页、页码、缩放和跨页搜索，媒体专项验证 Office 转换及 XLSX 多工作表 |
| 讨论与图片 | 两层讨论、引用回复、共享课程跨班讨论隔离、图片上传进度/真实连接失败重试、自适应 AVIF 编码、透明通道、图片放大、非 AVIF 与无效图片拒绝、评论编辑、删除和恢复、权限检查 |
| 媒体 | 独立浏览器编码工作页的延迟创建、消息传递、真实 VP9 编码和完成/取消后的资源释放，服务器可用编码器检测，浏览器 VP9、服务器 VP9、字幕、倍速、试编码同位置对照与播放同步、实际编码参数、持久任务日志、失败后显式重试、参数模板、正式编码前后大小、编码结果不减小时的教师版本选择策略、H.264 兼容文件、分片恢复、浏览器输出音画时长差检查 |
| 作业与考试 | 多次提交/迟交/成绩策略、五题型、学号名单导入、安全考试立即/定时生效、两个真实浏览器标签页同步、已建立 SSE 在限制生效后主动结束；复制粘贴/全屏行为事件白名单与浏览器阻止操作；浏览器离线后恢复联网自动记录 `reconnected`，服务端单会话冲突记录 `device_conflict`；启用/替换/解除操作历史及教师端展示 |
| Java 与任务 | Java 21/JUnit、公开样例、教师隐藏依赖源码、标准输入输出用例权重与 JUnit 测试类权重、可配置输出比较规则、提交/重新判分任务编号、学生运行与正式判题共用依赖编译、学生接口隐藏依赖和隐藏测试、SSE、失败重试、UTF-8、持久租约、Worker 过期租约恢复、分类并发限制、质量审阅积压队列顺序执行；Java 判题与媒体任务分别记录 queue_ms/execution_ms |
| AI 与审阅 | 课程、作业与实验上下文、班级资料检索及集合/章节/正文/文档/字幕引用位置与命中片段、管理员持久模型地址/模型名/服务器端密钥/请求超时/助教额度/审阅额度配置，读取接口不回显密钥且运行时无需重启；代做/多轮拼接/提示词注入限制；模型生成后与 SSE 分段前重新检查考试状态，浏览器在安全考试切换时主动取消既有助教请求；质量审阅结构化优先、文本兼容、单轮默认、提示词/调用额度/优先级、实际模型名称与接口留存且不保存密钥、一次格式纠正、网络故障有限重试、计分权重；相似代码行位置 |
| 文件存储 | Rust `FileStorage` 单元测试覆盖相对路径校验、嵌套预览文件、流式读写及重复创建；上传、预览、媒体处理、回收和备份恢复完整流程 |
| 部署与恢复 | Compose、Nginx 健康和 COOP/COEP、非 root 存储、备份恢复、200 人并发；新增 WSL2 Ubuntu2/cgroup v2 目标环境完整流程 |

## 当前完整验证

[CI run #398](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733)（提交 `4f8849f6aee7cc72b5f0666302282dd83ef3fcf0`）的 13 项任务全部成功：三角色完整流程通过 117 项断言，媒体专项通过 20 项断言，六种浏览器配置通过兼容性检查，补充界面专项通过 112 项检查。归档 320 张截图和 175 份布局记录，页面宽度检查全部通过。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。 200 名学生全部完成考试，200 个访问状态 SSE 连接全部收到启用和解除通知，HTTP 和传输错误均为 0。普通接口、集中登录、开始考试、保存答案、提交作答的 P95 分别为 3.88、136.00、93.94、87.44、102.56 ms。


[CI run #372](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47354677270) 的 13 项任务全部成功。真实认证专项通过 40 项检查；媒体专项通过 20 项断言，三角色流程通过 92 项断言，六种浏览器配置及补充界面检查均通过。200 个访问状态 SSE 连接均成功建立并收到启用和解除通知，200 名学生全部完成考试。普通接口 P95 为 1.75 ms，集中登录 91.65 ms，开始考试 64.79 ms，保存答案 67.76 ms，提交作答 71.18 ms，HTTP 和传输错误均为 0。[本轮界面报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47354677270/artifacts/15851577112)。

CI run #361 的全部任务成功。200 个访问状态 SSE 连接均成功建立，并全部收到安全考试启用和解除通知。200 名学生集中登录、开始考试、保存和提交均成功（200/200），HTTP 错误和传输错误均为 0。在保持实时连接的情况下，普通 `/api/v1/me` P95 为 2.84 ms，集中登录 P95 为 149.95 ms，开始考试 81.15 ms，保存 85.46 ms，提交 104.44 ms。上述各项请求的 P95 均低于 500 ms。

- `Build and unit tests`：Rust 格式检查、已测试后端二进制、OpenAPI 前端类型一致性、前端构建缓存和部署配置检查成功。
- `Real Apereo CAS and OpenLDAP`：实际认证服务器的 40 项检查全部通过（CI run #372）。
- `Identity, classroom, learning, and assessment HTTP`：CAS/LDAP 模拟协议、统一身份、教学班权限、共享内容、内容回收、学习统计筛选、作业考试和安全考试完整回归成功。
- `AI tutoring and assessment context`：课程/作业/实验上下文、资料引用位置、管理员模型配置运行时生效、考试禁用和学术诚信限制成功。
- `Quality review and similarity analysis`：结构化/文本审阅、调用额度、模型信息留存、重试、相似度及相似行位置成功。
- `Real Java 21 runtime and judge worker`：Piston Java 21、JUnit、UTF-8、异步判题、加权测试和重试成功。
- `Browser VP9, upload, and three-role full flow`：浏览器 VP9/上传、动态三角色完整流程、PDF.js、统计筛选、管理员 AI 配置、安全考试切换，以及桌面 Chromium、Microsoft Edge、Firefox、WebKit 和 Android Chrome、iOS Safari 对应设备检查成功。
- `200-student exam capacity`：200 个访问状态 SSE 连接、安全考试启用与解除、200 人集中登录与作答、提交及接口性能目标检查成功。
- `Delivery ports and real media worker`：交付端口和真实媒体 Worker 回归成功。
- `Production Compose and media worker`：生产镜像、Compose/Nginx、完整媒体 Worker 和 Worker 生命周期检查成功。
- `Backup and restore integration`：数据库与文件备份恢复成功。
- `Restore browser FFmpeg runtime`：固定浏览器 FFmpeg 多线程运行时及源码缓存恢复成功。
- 最终 `Full validation` 成功。

## 历史完整验证

CI run #358（GitHub Actions 47147502576，提交 `817cf19468a996cd6eaf3844f244a368f70eb7cf`）的 12 个任务全部成功。

CI run #334（GitHub Actions 47060232009，提交 `8cb22519712fa43ee5f8958986daa6c5c4383e06`）和 CI run #179（GitHub Actions 46934159308，提交 `029d6706aa33981a64109b1a33a9fd5cb927d531`）均曾在各自当时的实现范围内完成 12 个任务及最终 `Full validation`。当前状态统一以 CI run #398 和真实模型专项为准。

## 完整验证覆盖脚本

- `tests/classroom_identity_http.ps1`
- `tests/identity_sync_modes.ps1`
- `tests/real_identity_integration.py`（Apereo CAS 7.3.8.3、OpenLDAP 2.6.10；OpenLDAP 测试镜像定义为 `tests/real-identity/OpenLDAP.Dockerfile`）
- `tests/learning_content_http.ps1`
- `tests/assessment_http.ps1`
- `tests/assistant_http.ps1`
- `tests/real_dify_integration.py`（真实 Dify 1.13.3）
- `tests/quality_review.integration.ps1`
- `tests/similarity_review.integration.ps1`
- `tests/piston-java-runtime.integration.ps1`
- `tests/java-judge/`
- `tests/media_worker.integration.ps1`
- `tests/compose-deploy/compose-deploy.integration.ps1`
- `tests/backup-restore.integration.ps1`
- `tests/wsl2-integration.ps1`（目标环境）
- `tests/exam-capacity/exam-capacity.integration.ps1`
- `tests/delivery_media_ci.mjs`
- `frontend/tests/learning_events.test.mjs`
- `frontend/tests/ui_final_full_flow.js`
- `frontend/tests/browser_media_e2e.cjs`
- `frontend/tests/browser_compatibility.cjs`

CI 还必须验证 PowerShell/Python/Node 测试脚本语法、部署 Compose 配置、前端冻结锁文件安装、浏览器 FFmpeg Release 运行时及固定源码包、Piston Release 镜像及固定源码包。

## CAS/LDAP 认证验收

[CI run #372 的 Real Apereo CAS and OpenLDAP 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47354677270/job/145116788923)通过全部 40 项检查。专项使用 Apereo CAS 7.3.8.3 官方容器、基于 Debian 13 构建的 OpenLDAP 2.6.10 非 root 容器，以及独立 PostgreSQL 17 数据库。认证服务端口仅绑定测试主机回环地址，CAS 使用 HTTP，LDAP 使用本地明文 LDAP 测试连接。CAS 静态测试账号与 LDAP 目录账号具有不同登录标识，通过 LDAP 资料查询统一至相同的内部用户。

验证范围包括 CAS 2.0/3.0 真实服务票据、密码错误及票据重放拒绝、LDAP 服务账号查询和用户绑定、账号归并与属性映射、三种身份同步策略、邀请入班、安全考试访问限制和应急管理员。CI 的原有模拟协议与身份接口回归同时保留。测试脚本负责启动、检查和清理独立认证服务，并归档服务日志及结果 JSON。[认证报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47354677270/artifacts/15852261178)。R02 已验证。

## 移动端验收

[CI run #370](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47261135234) 的 12 项任务全部成功。Playwright 六种浏览器配置均通过主要教学流程，移动端使用 Pixel 7（412×915，Chromium）和 iPhone 15（393×852，WebKit），分别通过 11 项流程和布局检查。按项目验收要求，R16 已验证。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47261135234/artifacts/15806747434)。

## 待测试事项

以下事项在通过相应完整流程前保持“待测试”：


- WSL2 Ubuntu2：在带 `self-hosted, Windows, X64, wsl2` 标签的 Runner 上手动运行 `.github/workflows/wsl2-integration.yml`。流程必须确认 Ubuntu2 使用 WSL2、系统与 Docker 均使用 cgroup v2，并通过生产 Compose/Nginx、完整媒体 Worker、Worker 生命周期和备份恢复。

## 构建缓存

浏览器 FFmpeg 运行时与固定源码保存在 Release `build-cache-ffmpeg-wasm-4519c1d`；Piston Java 21/JUnit 镜像与固定源码保存在 Release `build-cache-piston-java21-v1`。CI 使用 Cargo、pnpm、Playwright、Buildx 和 Release 下载缓存。三层源码哈希缓存已由 run #334 完成性能验证，并在 run #351 中继续复用：Rust 源码与实际 `rustc` 版本共同决定已测试后端二进制缓存；前端源码与 FFmpeg 运行时摘要决定 `dist` 缓存；前端锁文件决定 `node_modules` 缓存。测试/文档改动命中缓存时会跳过 Rust 检查/单元测试/编译、pnpm 安装和前端构建；下游任务直接按精确缓存键恢复构建产物，取消约 49 MB 的后端 artifact 上传与重复下载。run #334 的 `Build and unit tests` 约 22 秒，相比 run #320 的约 272 秒缩短约 92%；完整工作流约 344 秒，相比约 513 秒缩短约 33%。run #351 继续使用这些缓存，同时执行了全部业务完整流程；缓存本身不替代业务测试。


## Dify 与智慧学情专项

`python3 tests/dify_insights_http.py target/debug/smartcourse` 在临时 API 进程、PostgreSQL 和模拟 Dify/OpenAI 服务上验证配置权限、地址限制、密钥保护、Dataset 和 Chat API、检索引用、学术诚信、学情计算、未公布成绩隔离、预警去重、规则校验、跨班隔离、教师干预、学生确认、预警条件解除和 AI 建议。上述协议及业务回归已通过 CI run #398。

## 实际模型服务验证

[真实模型专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380) 使用 Ollama 和实际下载的 Qwen 2.5 7B Instruct Q4_K_M 模型，11 项应用集成检查通过，覆盖课程概念解释与引用、完整作业解答拒绝、代码审阅分值范围与调用次数、教师主动应用评分、教师教案生成及学情建议生成。模型报告仅供教师审核。[模型测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380/artifacts/15861965579)。

执行入口：`.github/workflows/real-model-integration.yml`；测试脚本：`tests/real_model_integration.py`。工作流部署隔离 PostgreSQL 与 Ollama 服务，下载固定模型变体，使用合成教学数据执行测试，并归档模型输出与运行日志。统计数据由应用计算，AI 输出由教师审核；业务接口验证与生成内容准确性分别评价。

## 教师工作台、建设指标与系统管理

`tests/teaching_workspace.integration.mjs` 及 `frontend/tests/ui_final_full_flow.js` 的联合业务验证已通过 CI run #398，包括五种草稿工具、题库与课程发布、权限、建设指标计算、管理员操作及移动端布局。

## 课程助教、使用统计与多主体评价专项

`frontend/tests/course_assistant_evaluation.cjs` 在实际 API、PostgreSQL、Vite、Chromium 和模拟模型服务中创建独立教学班，验证助教设置、课程引用、附加上下文、历史会话、权限隔离、提问统计、暂停状态，以及三名学生的自评互评、教师评价、权重计算和成绩公布。截图与布局记录归档在 `ui-visual-audit/course-assistant-evaluation`，包含桌面 1440×900 和移动端 393×852 页面。测试所用课程、用户及模型回复均为合成数据。实际 Dify 服务接入已通过独立集成测试，见下节。

## 真实 Dify 服务验收

[CI run #418](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410064057/job/145313173881) 的 `Real self-hosted Dify integration` 任务通过全部 29 项检查。CI 固定部署 Dify 1.13.3 官方 Compose 配置（上游提交 `59639ca9b2ba2ba4b32b5feff5149cfc1ad0ba74`），使用实际 Dify API、Worker、Plugin Daemon、PostgreSQL 和 Redis，自动初始化测试账号、签发 API Key、创建两套知识库并等待文档索引完成，再创建和发布知识检索型 Chatflow。Dify API 仅绑定测试主机回环地址，测试结束后清理容器。

验证范围包括 Dataset API 的真实文档检索及引用、知识库选择、Chat API 的实际工作流执行及多轮问答、历史附加内容传递、教师配置权限、班级隔离、服务地址许可列表、API Key 保存和错误密钥处理、学术诚信检查、停用和密钥清除。知识库使用 Dify 经济索引模式；Chatflow 使用知识检索节点和直接回复节点。SmartCourse 独立模型接口采用确定性测试服务，实际模型推理见“实际模型服务验证”。Chatflow 返回引用元数据时的解析由协议回归测试覆盖；真实直接回复型 Chatflow 验证缺少该元数据时仍正确保留课程引用。

执行入口：`.github/workflows/ci.yml` 的 `real-dify-regression`；测试脚本：`tests/real_dify_integration.py`。该任务纳入最终 Full validation，归档 JSON 结果、Dify 服务日志和容器状态。[Dify 专项测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410064057/artifacts/15880164808)。R27 已验证。

### 事务中心（R33）

`frontend/tests/task_workspace.test.mjs` 验证时间边界、不同班级身份的状态及日历文件；`frontend/tests/task_workspace_e2e.cjs` 验证 PostgreSQL 数据、跨班权限、学生与教师界面、筛选、日历下载、任务定位及桌面与移动布局截图。

## Dify 与实际模型联合测试

[Dify 1.14.2 与实际模型联合测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410050755/job/145310823521) 的 23 项检查通过。官方 Dify Compose、签名验证的 Ollama 1.0.4 插件、Weaviate、Nomic Embed Text 及 Qwen 2.5 7B Instruct Q4_K_M 联合运行，验证实际向量索引与语义检索、两种接入模式的模型问答与出处、教师连接测试、学生检索、权限隔离、密钥保护和历史会话保存。[联合测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410050755/artifacts/15882696048)。执行入口：`.github/workflows/real-dify-model-integration.yml` 和 `tests/real_dify_model_integration.py`。

### 系统运行配置专项

`frontend/tests/runtime_settings_e2e.cjs` 使用实际 API 与 PostgreSQL，验证管理员权限、配置表单、输入校验、密钥保护、保存、取消、恢复部署配置以及桌面与移动端布局。独立 CAS/LDAP 和 Dify 集成测试验证数据库配置实际影响外部认证与知识库接入。运行结果随浏览器及相应服务专项报告归档。


### 多认证源与用户、课程管理专项

CI 的 Casdoor authentication, user profiles and administration 使用 Casdoor v4.34.0、OpenLDAP、PostgreSQL 17 和真实 Chromium 浏览器。验证 CAS 1.0/2.0/3.0 登录、同名账号隔离、属性映射、个人资料与管理员权限，以及通过统一运行配置新增和停用 CAS 认证源、保存 LDAP 连接、资料同步策略、密钥保护、重启后配置持久化。桌面和移动端截图随 casdoor-identity-regression 产物归档。

[CI #464 认证专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47479791752/job/145548106400) 通过 61 项应用检查及 2 项 OpenLDAP 初始化检查，归档 [28 张截图与测试日志](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47479791752/artifacts/15915547990)。

## AI 教学建议与学情指标一致性

[真实模型专项 #2](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47403896971/job/145289239787) 使用实际 Ollama Qwen 2.5 7B Instruct Q4_K_M 模型及 PostgreSQL 学习记录，通过全部 12 项检查：核对实际完成率、得分率、预警阈值、知识点得分率及样本数，确认模型选择完整有效的辅导措施，检查缺失成绩、恢复学习进度、新成员宽限期和跨班权限。[实际模型与学情指标测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47403896971/artifacts/15877259620)。

[CI #415](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47403905063) 的 15 项任务全部通过。学情接口回归同时验证无效模型输出时使用规则建议、成绩缺失、风险解除、权限隔离和不向模型发送学生身份及知识点名称。浏览器流程检查结构化教学建议的实际指标、预警阈值、复查项目、统计时间、请求执行及失败后的重试交互，并检查桌面及移动端布局。执行入口：`.github/workflows/real-insight-advice.yml`、`tests/real_insight_advice.py`、`tests/dify_insights_http.py`、`frontend/tests/visual_extra.cjs`。R28 已验证。

## 回收站与附件清理专项（R45）

`.github/workflows/attachment-retention.yml` 在 PostgreSQL 17 中应用全部迁移并执行 `tests/attachment_retention.sql`，验证默认期限、内容恢复、权限、课程集与资料集的下级内容及修订、评论回复、题库与作答快照、问答及备课草稿、AI 会话、共享路径、媒体循环引用、上传和处理任务保护以及原文件与预览的持久删除队列。HTTP 和浏览器专项覆盖各类回收站操作及权限，S3 专项验证实际对象清理。结果：[PostgreSQL 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47501754813)通过；[HTTP 与浏览器专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47501754840)中 87 项 HTTP 与本地文件检查全部通过，教师和学生回收站浏览器检查及 AI 会话恢复、到期清理回归通过；[S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47501363188)完整通过，验证实际文档原件及 PDF 预览的删除与共享对象保留。

## 多因素认证专项

`mfa-integration.yml` 在独立 PostgreSQL 环境中启用管理员多因素认证，使用 Chromium WebAuthn 虚拟认证器进行实际密钥登记和签名验证，并检查动态验证码、恢复码、会话轮换、挑战重复使用、管理员操作的再次验证及不同屏幕宽度的界面布局。报告归档为 `mfa-verification`；界面截图遮盖登记密钥、验证码和恢复码。

[多因素认证专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47543182278/job/145745822985)通过 3 项 Rust 单元测试和 65 项浏览器与 HTTP 检查，验证管理员初次认证限制、独立登记密钥、跨来源请求拒绝、真实 WebAuthn 登记和签名验证、篡改来源与重复挑战拒绝、会话轮换、TOTP 重复使用限制、一次性恢复码、尝试次数限制、恢复操作、教师首次登记与重要操作保护，以及 1440、390、320 像素宽度的响应式布局。[截图与测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47543182278/artifacts/15942072565)。该专项纳入主 CI 的 Full validation，验证通过后方可发布 Docker 镜像。R47 已验证。


## 页面启动与响应式标题（2026-12-11）

Playwright 页面专项通过 20 项检查。对品牌信息、登录选项与当前用户请求分别延迟后，首页在 HTML、全局样式、认证等待及完成阶段均保持 `#07111f`；登录页初始背景为 `#101e2f`，获取品牌信息后使用配置颜色。已登录工作区刷新或打开新标签页时保持 `#f6f8fc`，定制登录背景也可在新标签页延续。本地存储不可用时使用当前标签页缓存，两种存储均不可用时首页正常显示；损坏或无效的缓存不影响加载。

在 320、390、539、768、1024、1440 像素宽度下，页面没有横向溢出，知识问答标题的渐变正常，末尾词组完整换行。测试入口为 `node frontend/tests/startup_surface_qa.js`，使用 `SMARTCOURSE_UI_ORIGIN` 指定现有前端服务地址，使用 `SMARTCOURSE_VISUAL_DIR` 指定产物目录。脚本自动识别开发版与静态发布版的入口；本地报告和截图位于 `tests/.local/ui-startup-qa-20261211-storage-cases-v3/`。


## 多站点来源

`backend/src/origins_tests.rs` 的 11 项单元测试随 CI 执行，检查配置解析、精确来源匹配、Host 选择、HTTPS 判断、重复请求头与 SSO 主地址跳转。

独立 HTTP 专项入口为 `node tests/origins_http.mjs`，针对已启动的 Docker 服务运行。使用 `SMARTCOURSE_API_BASE_URL` 指定接口地址，`SMARTCOURSE_PRIMARY_ORIGIN` 指定主来源，`SMARTCOURSE_ALLOWED_ORIGINS` 指定以逗号分隔的来源列表，`SMARTCOURSE_ADMIN_TOKEN` 提供管理员测试凭据，`SMARTCOURSE_ORIGIN_REPORT` 指定报告路径。脚本检查各来源的登录和退出、会话 Cookie、MFA 地址选择、单点登录主地址跳转、考勤 CORS 及不可信来源拒绝；报告不包含会话 Cookie 或管理员密钥。


### 已部署版本验证（2026-12-11）

[CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/48606745568) 的完整验证、Docker 镜像发布及 Release 均通过。部署版本使用的后端已在 [原始单元测试任务](https://github.com/HSOS6Miyabi/MOOC/actions/runs/48600702487) 中通过 135 项测试，包含 11 项来源检查；后续仅调整前端或工作流的任务复用该已验证后端缓存。

已发布 Docker 镜像通过多来源 HTTP 专项 53 项及页面启动专项 20 项检查。保持实际 access SSE 与 keep-alive 时，API 在 SIGTERM 和 SIGINT 后分别约 20.860、20.770 秒退出，退出码均为 0，连接关闭且现有编码容器保持运行。主站部署后，192 地址的登录、读取用户信息、退出和退出后访问分别返回 200、200、204、401。结果见 [站点验证记录](validation/site-startup-origins-2026-12-11.json)。


## Worker 初始化、停止与 HTTP 队列（2026-12-11）

[Worker 修复 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/48616575862) 全部通过，并实际执行 135 项 Rust 单元测试。生命周期专项在远端能力响应保持等待时分别发送 SIGTERM、SIGINT；确认请求已认证、Worker 尚未就绪且响应未返回后，两次均约 0.09 秒以退出码 0 结束。

已发布镜像在独立 Docker 环境通过四项停止检查：Worker 两种信号分别约 0.660、0.700 秒退出；API 带活跃 access SSE 时分别约 20.760、20.790 秒退出。全部退出码为 0，SSE 按预期关闭。

HTTP 队列回归完成 12 项视频任务，115 项断言全部通过；8 个并行任务全部完成，最多观察到 8 项同时运行。四种编码的输出均已下载并通过 ffprobe 检查与完整解码，保持 320×180、24 fps、约 2 秒，VP9 配 Opus 音轨，其余配 AAC。现有编码服务的容器、进程与健康状态不变，测试容器停止并保留。报告见 [Worker 验证记录](validation/worker-lifecycle-2026-12-11.json)。


主站媒体 Worker 已更新为上述已验证版本。只读数据库检查确认 HTTP 传输、4 种编码器、文档及媒体探测能力和新鲜心跳；部署后 API 与 PostgreSQL 保持健康，Worker 并发为 16/8/4/8，CPU、内存、swap、进程数和 CPU 亲和性均未设置配额。
