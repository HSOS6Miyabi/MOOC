# 实施台账

更新时间：2026-12-07（UTC）。

## 后端参数校验、外部接入可见性及 AI 任务调度（2026-12-07）

- 教学班设置支持保留未指定的简介和归档状态；无效的字段类型返回 HTTP 400，原有记录保持不变。
- 校验成员角色、成员状态、邀请人数上限、有效期、审批选项及启用状态。未提供邀请有效期或人数上限时保留可选参数的默认行为。
- 普通功能目录仅向教师及管理员返回外部接入模块信息，与 MCP、OpenAPI 和个人接入令牌的账号角色限制保持一致。
- 代码质量审阅任务按 `quality` 功能实际选用的 AI 模型服务判断能否执行，支持默认服务停用但已启用专用模型服务的配置。
- 测试入口：`backend/src/classroom.rs` 单元测试、`tests/classroom_identity_http.ps1`、`tests/integrations_http.py` 和 `tests/quality_review.integration.ps1`。状态：已合并 [PR #103](https://github.com/HSOS6Miyabi/MOOC/pull/103)；[完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47853576829)、[S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47853576881)及[附件保留测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47853576831)均通过。84 项 Rust 单元测试、教学班 HTTP 回归测试、三角色外部接入权限测试及专用模型服务代码审阅集成测试均通过。

## 后端权限与学习记录一致性（2026-12-07）

- 平台账号角色发生变更时撤销已有的外部接入令牌；教学班单个成员修改在事务内校验目标账号的平台角色与启用状态。
- 课程、讨论、考核及题库附件的教学班授权检查排除已删除教学班。
- 学习事件编号按教学班、用户、课程条目及版本校验归属；同一学习记录的事件重试保持幂等，省略播放位置时保留已有进度。
- 图片转换前检查 WebP 的最大宽高限制及像素总数。
- 测试入口：`tests/security_administration_http.py`、`tests/classroom_identity_http.ps1`、`tests/learning_content_http.ps1` 及 Rust 图片单元测试。状态：已合并 [PR #96](https://github.com/HSOS6Miyabi/MOOC/pull/96)；[完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47683904506)、[S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47683904464)及[附件保留测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47683904473)均通过。

## 课程排序参数校验（2026-12-07）

- 创建和修改课程条目、建立或修改教学班与集合的关联时，校验排序值的整数类型及 32 位整数范围。省略排序值时使用默认值 0；无效数值返回 HTTP 400，保留原有记录。
- 测试入口：`backend/src/content.rs` 中的排序参数单元测试及 `tests/learning_content_http.ps1`。状态：已合并 [PR #100](https://github.com/HSOS6Miyabi/MOOC/pull/100)；[完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47684484779)、[S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47684484816)及[附件保留测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47684484786)均通过。

## 教学班成员及业务目录一致性（2026-12-06）

- 入班邀请按实际新增或恢复的成员记录计算使用次数；有效邀请的重复访问保留原有成员状态。教学班成员变更在事务内重新检查管理权限与所有者身份。
- 教学班、共享集合、管理员用户、备课草稿及文件回收站目录支持完整授权记录和可选分页。接口规范与 MCP 操作目录同步提供分页参数及下一页偏移量。
- 共享内容库在集合切换、关闭及筛选条件变化时取消过期请求，只显示当前集合的内容。
- 测试入口：`tests/classroom_identity_http.ps1`、`frontend/tests/ui_final_full_flow.js` 及 Rust 分页单元测试。状态：待完整流程测试与合并。相关变更见 [PR #89](https://github.com/HSOS6Miyabi/MOOC/pull/89)。



## AI 调用诊断、模板及知识库管理（2026-12-06）

- AI 调用记录提供单次请求搜索、耗时、Token、HTTP 状态、错误类型、关联调用和后台任务重试记录。
- 提示词与通知模板按业务分类保存不可变版本，支持启用、恢复历史版本及默认内容；通知邮件提供品牌化 HTML 与纯文本两种格式、效果预览及实际测试发送。
- 本地知识库支持文件索引状态、失败原因及批量重新索引；通过媒体 Worker 重建 Office 文本和 WebVTT 字幕索引。Dify 集中查看远程文档状态，其文档重建由外部控制台负责。
- 状态：已完成实现、代码审查和界面检查，已合并 [PR #85](https://github.com/HSOS6Miyabi/MOOC/pull/85)；[主 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47651166705)、[S3 存储测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47651166696)及[附件保留测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47651166676)均通过。专项测试覆盖 AI 调用、模板版本、SMTP 投递、管理权限隔离、Office 文件改名后的索引重建、重复索引任务处理及桌面端和移动端操作；已检查 1440 和 390 像素宽度的实际界面截图，并通过 320 像素宽度的详情与预览弹窗检查。测试入口为 `tests/platform_management_http.py`、`tests/recycle_bin.integration.py`、`tests/dify_insights_http.py` 和 `frontend/tests/platform_management_e2e.cjs`。

## 系统管理与存储维护（2026-12-06）

- 管理工作台按教学与用户、服务与通信、系统运维分组。用户、教学班、课程与资料、后台任务、操作日志支持服务端排序、组合筛选、列显示设置及完整 CSV 导出；列表每页默认 50 条，导出每次请求最多 500 条。
- 文件存储按提供商统计主文件逻辑容量、独立对象容量、回收站文件容量和去重节省容量。每日记录 UTC 日期，界面显示最近 90 天；预览文件、上传临时文件及等待删除的对象不计入主文件统计。
- 媒体 Worker 对同一所有者、存储提供商、媒体类型和大小的候选文件进行 SHA-256 校验。相同内容保留独立资产记录及权限，共享物理对象；被替代的对象至少延迟一天清理，并在删除时检查剩余引用。
- 回收站支持名称和所属位置搜索、跨页选择、批量恢复及管理员手动清理。永久清理沿用内容保留和文件引用检查；任务调度支持全局及分类暂停、恢复和等待任务的 -10 至 10 优先级。调度设置与清理操作写入审计日志。
- 状态：已合并并验证。[PR #79](https://github.com/HSOS6Miyabi/MOOC/pull/79)，[完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47630515562)、[S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47630515564)、[附件保留测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47630515579)全部通过。
- 管理列表的移动端筛选、列显示设置和操作按钮适配 320px 与 390px 视口。[PR #81](https://github.com/HSOS6Miyabi/MOOC/pull/81) 已合并并通过 [完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47633422027) 和 [S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47633421999)，实际界面截图已核查。

## 任务状态推送的访问控制（2026-12-07）

- 普通后台任务和考试作答任务的持续推送在每次读取状态前重新检查会话、多因素认证、维护模式及功能启用状态。
- 测试入口：`tests/security_administration_http.py`。状态：已合并 [PR #98](https://github.com/HSOS6Miyabi/MOOC/pull/98)；[完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47683952542)、[S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47683952554)及[附件保留测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47683952546)均通过。

## 功能控制、邮件订阅与批量重新评分（2026-12-06）

- 平台、教学班及个人功能设置遵循分级控制规则；邮件通知支持个人订阅偏好；教师可以对指定范围的作答批量重新评分。
- 状态：已合并并验证。[PR #80](https://github.com/HSOS6Miyabi/MOOC/pull/80)，[完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47631356724)、[S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47631356726)、[附件保留测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47631356843)全部通过。

## 教务管理（2026-12-05）

- 在现有用户、教学班、共享集合与成绩统计页面提供 Excel/CSV 用户导入、用户与成员批量操作、教学班批量创建、复制、所有权转移和综合成绩册。组织机构与学年学期通过系统管理维护。
- 教学班回收站保留原成员状态与共享集合关联；恢复原有归档状态，期满清理教学内容及关联，保留历史作答所需记录和独立共享集合。
- 批量修改账号与安全管理共用账号启用状态、会话撤销及角色确认机制；提供实际界面和接口回归测试。验证采用 72 项教务 HTTP 检查、96 项回收站及存储检查、8 项导入解析单元测试，并覆盖 15 个桌面端和移动端界面操作场景。机构账号合并时保留回收站成员状态，导入时检查已绑定的身份；已删除教学班暂停定期报表，期满清理时停用相应报表计划。测试运行记录参见 [PR #70](https://github.com/HSOS6Miyabi/MOOC/pull/70)。

## 考核统计与资源清理（2026-12-05）

- 作业、实验及考试统计由数据库计算汇总，统一活动、有效学生、姓名或学号、日期及成绩选择条件。筛选选项独立返回；题目统计区分所属考核与试题内容。服务端分页读取作答明细，CSV 导出包含当前筛选范围内的全部作答记录。散点图最多绘制 2,000 份等距抽样作答，并显示抽样数量。
- 学习统计与考核统计的桌面端保留表格，移动端按记录展示所有字段；考核选择框占据整行。学生学习明细分页，支持未分章节筛选。筛选变更时取消过期查询、分页和导出请求。
- 回收站检查、上传会话清理与物理文件删除独立调度。回收站每分钟检查到期记录；遇到数据库锁竞争、死锁或事务序列化冲突时，两秒后重试。物理文件删除队列每十五秒处理一次。
- 名单式考试的预计提交人数按已启用的名单及已有作答记录中的有效学生去重统计；未安排参加考试且没有作答记录的学生不计为缺考。综合成绩采用安全考试统一结束时间和考核最终截止时间中较早的时间。
- 状态：已合并并通过完整 CI、S3 和附件回收专项。[PR #71](https://github.com/HSOS6Miyabi/MOOC/pull/71)、[PR #72](https://github.com/HSOS6Miyabi/MOOC/pull/72)、[PR #78](https://github.com/HSOS6Miyabi/MOOC/pull/78)。实际测试与界面检查见 [测试记录](TESTING.md)。

## 多因素认证与 Passkey

管理员登录及管理操作实行多因素认证；用户可登记 Passkey 和 TOTP，使用一次性恢复码恢复访问。服务端保存一次性会话挑战、验证计数、认证时间及加密后的动态验证码密钥。账号安全界面、权限及实际浏览器流程由专项测试覆盖。

验证：[认证专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47543182278/job/145745822985)通过 65 项浏览器与 HTTP 检查及 3 项 Rust 单元测试；专项是主 CI 发布前的必要测试。

## 机构认证、课程模板及教学报表

- 本地教师和学生账号、加盐密码验证、登录失败限制、密码修改与管理员重置。
- 独立 LDAP 认证源、OIDC 授权码认证及 Keycloak SAML 身份代理；账号合并、原身份绑定及审计记录。
- 个人和机构共享课程模板、教学内容快照、选择性复用、附件引用保留。
- 自动生成周报、月报和学期报告，支持自定义日期、时区、教学班范围、全校统计、分维度表格和导出。
- 配置说明见 [机构账号、课程模板与教学报表](INSTITUTION_MANAGEMENT.md)。专项测试入口：`tests/institution_management.integration.py`。
- 验证：机构管理 HTTP 专项 85 项、OIDC 与 SAML 身份代理协议专项 98 项、浏览器专项 64 项全部通过；已检查桌面端和移动端的 26 张实际运行截图。两个独立 OpenLDAP 认证源的 StartTLS 登录和身份隔离、多因素认证、账号合并、模板复用及定时报表均通过测试。
- 验证记录：[完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47553349846)、[S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47553349817)、[附件引用与保留测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47553349882)、[界面截图](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47553349846/artifacts/15946623779)。合并记录见 [PR #73](https://github.com/HSOS6Miyabi/MOOC/pull/73)。
## 成绩计算、AI 管理与消息通知（2026-12-05）

- 教学班统计页面支持作业、实验、考试的权重设置、缺考处理、等级转换、综合成绩及 CSV 导出。
- 系统管理支持配置多个兼容 OpenAI 的模型服务，分别分配默认模型、助教、备课、代码质量审阅与学情分析模型。按角色、用户、教学班及课程设置 UTC 每日请求和 Token 额度；统计模型实际返回的 Token 用量及用量未知的请求。
- 系统管理支持全站公告和按院系、角色、教学班定向发布；消息中心统一接收公告、考核、评分、成员资格、讨论回复和学情辅导通知。SMTP 支持 TLS、测试邮件、异步投递及失败重试；用户详情显示教学关系及使用情况。
- OpenAPI 与 MCP 同步提供新增管理接口，继续遵循用户角色及教学班权限。详细操作见 [平台管理](PLATFORM_MANAGEMENT.md)。
- 内容到期后保留附件清理状态，临时上传会话及任务引用释放后自动清理无引用的原始文件与预览文件；仍有内容引用的附件继续保留。
- 状态：已合并。[PR #74](https://github.com/HSOS6Miyabi/MOOC/pull/74) 已通过 [完整 CI](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47549193328)、[S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47549193329) 和 [附件保留测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47549193325)。成绩计算、AI 额度与用量、公告、权限及 SMTP 实际投递专项 HTTP 测试均通过；九个新增界面的桌面端和移动端共 49 项浏览器检查通过。正式部署时由管理员配置实际 SMTP 服务。

## 大规模学习统计、预警、考试及分片上传（2026-12-05）

- 学习进度可按课程条目查询，排除已删除、未发布或未开放的条目。学习统计支持服务端汇总模式，按学生、课程及日期计算有效学习时长和完成情况，支持集合、章节、课程、学生、姓名或学号搜索及活动日期筛选。前端取消已过期请求并直接显示汇总结果。
- 学情预警按批次写入快照、建立和更新预警、解除已恢复预警并记录干预历史。新增定时扫描、日快照及学生通知索引。
- 考核与课程集合切换时取消过期请求。安全考试表单按当前考核加载已启用的策略和名单，提交期间禁止重复操作；名单导入按学号及机构账号匹配，去重并拒绝歧义。
- S3 分片清单支持分页并检查游标及编号。签发单个分片地址时仅查询最多一项分片信息；上传会话采用独立临时目录与固定目标路径，支持完成请求重试、断点续传及过期会话清理。
- 常规 CI 分别执行 200 人、500 人考试容量测试，检查访问状态通知、作答、评分及接口耗时。千人规模学习统计、学情预警与代码相似度专项均通过。
- 状态：已合并并通过对应完整流程。参见 [PR #64](https://github.com/HSOS6Miyabi/MOOC/pull/64)、[#65](https://github.com/HSOS6Miyabi/MOOC/pull/65)、[#66](https://github.com/HSOS6Miyabi/MOOC/pull/66)、[#67](https://github.com/HSOS6Miyabi/MOOC/pull/67)、[#68](https://github.com/HSOS6Miyabi/MOOC/pull/68)、[#69](https://github.com/HSOS6Miyabi/MOOC/pull/69) 及 [测试记录](TESTING.md)。

## 考试连续性与助教检索（2026-12-05）

- 安全考试名单与开始作答共用参与账号锁定机制，拒绝影响正在作答学生的名单或时间变更及相互冲突的考试安排。任务状态 SSE 持续检查会话、教学班权限及考试状态。
- 高频身份及考试访问查询合并；个人学情计算提前限制学生范围，助教会话只读取必要字段。课程正文、文档及字幕关联查询合并；字幕文本索引随附件生命周期维护，检索时复用查询词及字符组合。
- 状态：已合并并通过完整 CI、S3 和附件清理专项。[PR #60](https://github.com/HSOS6Miyabi/MOOC/pull/60)、[PR #61](https://github.com/HSOS6Miyabi/MOOC/pull/61)。

## Worker 异常恢复与相似度分析性能（2026-12-05）

- 任务执行失败和租约过期统一处理；最后一次执行失败时，相关文件状态或当前判题结果与任务状态在同一事务中更新，保留教师已录入的成绩。
- 媒体转换结果与任务完成状态同步提交，取消或失败时释放临时文件及目录。存储清理独立执行，Worker 按实际运行角色报告处理能力。
- 代码相似度分析按题目分组，使用集合长度上界排除不可能达到阈值的组合。精确统计符合阈值的组合总数，以有界优先队列保留相似度排名前 1000 项，仅为入选组合计算相似位置。
- 前端定期获取轻量任务摘要，按需读取报告正文。为任务历史、附件路径及清理队列等常用查询增加索引。
- 状态：已合并并通过完整 CI、S3 和附件回收专项。[PR #62](https://github.com/HSOS6Miyabi/MOOC/pull/62)、[PR #63](https://github.com/HSOS6Miyabi/MOOC/pull/63)。千人规模相似度专项通过，499,500 组比较耗时 6.78 秒，Worker 峰值内存 49.2 MiB。

## 考试并发、上传恢复及高频查询优化（2026-12-05）

- 安全考试校验考试发布状态、成员资格和考试时段；支持上传完成后的请求重试及断点续传恢复。
- Worker 使用 PostgreSQL 事务级 advisory lock 统一控制跨进程任务领取，确保同一分类的运行任务数量符合配置。
- 安全考试名单使用批量成员查询、冲突检查和写入；文件授权优先按附件编号查询引用记录。为成员关系、附件引用、考试、任务和讨论查询建立索引。
- 统一 HTTP 与 SSE 的考试访问限制查询；复用 OpenAPI 接口定义，按需读取站点图片配置。
- 状态：已合并并通过专项测试。参见 [PR #57](https://github.com/HSOS6Miyabi/MOOC/pull/57)、[PR #58](https://github.com/HSOS6Miyabi/MOOC/pull/58)、[PR #59](https://github.com/HSOS6Miyabi/MOOC/pull/59) 及 [容量测试记录](TESTING.md#200-人考试容量与接口性能验证2026-12-05)。

## 统一回收站与附件生命周期（R45）

- 课程集、资料集、课程与资料条目、讨论评论、作业考试、题库题目、常见问答、备课草稿、AI 会话及无引用附件统一进入回收站。按账号权限列出名称、所属位置、删除时间和预计清理时间，支持恢复。
- 管理员在“系统管理 / 运行配置 / 资源保留”设置自动清理期限，默认 90 天。媒体 Worker 每分钟检查到期内容，解除已永久删除内容的附件引用；仍被其他内容、历史修订、历史作答、上传会话或运行中的任务引用的资源继续保留。
- 从业务资源引用递归检查原视频、转码和兼容版本，完整清理没有业务引用的循环关系。文件原件和预览通过持久化删除队列清理本地文件及 S3 对象，失败后自动重试。
- 状态：专项测试通过。[PostgreSQL 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47501754813)、[HTTP 与浏览器专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47501754840)（87 项 HTTP 与本地文件检查、桌面及移动端恢复检查、AI 会话回归）、[S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47501363188)（真实对象、预览及共享引用保护）。

## 站点与品牌配置（R46）

公开首页轮播、平台介绍、教学场景以及登录表单使用统一的站点与品牌配置。

- 管理员在系统管理的运行配置中管理站点名称、移动端简称、浏览器标题和描述、Logo、标签页图标、登录页和首页的标题及介绍、宣传语、登录按钮、工作区名称、页脚、MCP 与 OpenAPI 展示信息。
- 配置存储于数据库；保存后当前页面更新，其他页面定期获取新配置。未登录用户只能读取公开品牌资料。图片经过格式、大小、解码尺寸检查并转换为无损 WebP，由本站提供访问。
- 接口路径、资源标识、权限规则及固定业务操作名称保持稳定。[品牌专项测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47507219556/job/145634981733) 通过 97 项检查，涵盖七个配置分类、公开接口、图片安全、三种角色、首页展示、320 至 1440 像素布局及 MCP 和 OpenAPI。参见[浏览器截图与布局记录](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47507219556/artifacts/15927576711)。

## MCP 与 OpenAPI 外部接入（R43）

- 教师和管理员可创建、撤销个人接入令牌，读取按账号及教学班权限生成的 OpenAPI 规范，并配置 MCP Streamable HTTP 客户端。学生不可见且不可调用。
- 业务操作共用接口目录、参数说明及原有资源授权。每次外部请求重新读取账号角色和令牌状态；安全考试期间禁止外部接入。管理员撤销目标用户会话或调整用户平台角色时，同时撤销该用户的接入令牌。
- MCP 提供工具发现、调用、操作指南与 OpenAPI 资源；文件与流式接口遵循协议及大小限制。详见 [外部接入](INTEGRATIONS.md)。
- 155 项业务操作共用接口目录。验证入口：Rust 单元测试、`tests/integrations_http.py`、`frontend/tests/integrations_e2e.cjs`。
- [CI #474](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47490530088)（提交 `e3135629b4b619c36d1df5c04c75d2bd99538bb0`）的 16 项任务全部通过，外部接入专项通过 200 项检查；[S3 集成测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47490530073)通过。实际桌面和移动端截图确认令牌创建、配置示例展开、令牌管理与学生入口隐藏，参见[界面截图及布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47490530088/artifacts/15920770716)。

## 多提供商对象存储（R37）

- 管理员在系统管理的文件存储页面添加 S3 兼容服务、测试服务器读写及浏览器跨域访问、更新凭据并切换新文件的默认存储位置。
- 本地相对路径与带有提供商标识的对象存储路径同时有效。既有文件、预览和上传会话持续使用各自关联的存储位置；媒体处理产物沿用来源文件的存储提供商。
- 统一资源上传入口支持 S3 分片直传、进度、恢复上传、分片大小校验、取消及服务器传输；原有图片转换、文档校验、字幕验证和访问权限检查继续生效。普通资源按提供商设置使用预签名读取地址或服务器传输，安全考试附件由服务器控制访问。
- S3 请求跟随有效的 HTTP 3XX 重定向，保留原请求方法与内容并重新计算签名。对象删除失败时由 Worker 重试。
- 配置、权限、跨域规则及备份要求见 [对象存储配置](OBJECT_STORAGE.md)。实际 S3 集成与浏览器专项测试已通过（[S3 storage integration](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47473992724)），覆盖两个存储桶、历史本地文件、分片上传及恢复、HTTP 301/302/303/307/308、XML Endpoint 跳转、Range、权限限制、图片校验、桌面及移动尺寸下的系统配置操作、浏览器直接 PUT/GET。

## 助教历史会话、问答与课程知识库

- 历史会话按用户和教学班保存，支持跨设备列表、标题及消息检索、消息分页、恢复、重命名和删除。删除后进入本人回收站，保留消息及引用以便恢复；到期清除消息与相关内容。考试期间禁止访问。
- 教师维护高频问题、参考答案和关键词，批量导入为草稿，经教师审核后发布。界面统计已发布问答数量及 20 条建设目标。
- 已发布且到达开放时间的教学班关联课程和资料自动进入知识库。教师可停用单项资料的自动检索；本地正文、文档文本及字幕按重叠分段检索，已发布问答参与相关性排序。复用已有 Dify Dataset API 与 Chat API。
- 课程知识库面向教师及学生提供资料清单、联合检索和出处定位。未发布及停用资料不参与自动检索，学生无法访问问答草稿或其他用户的会话。
- 验证入口：`tests/dify_insights_http.py`、`tests/assistant_http.ps1`、`frontend/tests/visual_extra.cjs`。

[CI run #406](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47387040090)（提交 `9606a854c6b2cfeecf0078c8a5b1705dbc61c00f`）的全部 13 项作业成功，27 项 Rust 单元测试及 136 项补充界面检查全部通过。Playwright 使用实际 API 和 PostgreSQL，验证教师问答发布、学生资料检索与原文定位、会话重命名、恢复与删除等流程；使用视觉模型逐张核查 16 张 1440×900 与 390×720 的实际浏览器截图。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47387040090/artifacts/15869304694)。真实 Dify 服务已通过 R27 专项测试。

## 界面设计与截图验证

已统一公共页面样式及弹窗组件，完善移动端表格、长表单、固定编辑与作答操作栏、AI 助教、PDF/Office 预览、图片放大、题库、审阅报告和统计筛选。Playwright 使用真实应用流程记录截图与布局数据。

[CI run #369](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47260256835) 的 12 项任务全部成功；三角色流程 92 项断言、媒体专项 20 项断言、六种浏览器配置及补充界面测试 69 项断言均通过。最终归档 139 个页面状态、251 张截图，页面整体宽度检查全部通过。见 [ui-visual-audit](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47260256835/artifacts/15805334927) 及测试记录。各目标环境待测试事项继续保留。

## 公共代码编辑器

学生作答、教师初始源码、依赖源码、JUnit 测试及 AI 助教代码附件统一使用公共 `CodeEditor`。多文件使用公共 `JavaFileWorkspace`，同组仅创建当前文件的编辑器；教师同一道题仅展开一个源码组，编辑器进入视口附近时按需加载。桌面 Monaco 在同一工作区复用编辑器实例，最多缓存 8 个文件模型，卸载时释放模型及实例；移动端使用 CodeMirror。公共编辑器专项通过：普通教师页面不请求专用编辑器模块，桌面端首次初始化 431 ms，49,456 字符源码剪贴板粘贴 58 ms，连续添加 11 个文件 577 ms，文件切换 80 ms，移动布局下源码编辑 57 ms。12 个文件共用一个编辑器实例，全部源码经题库 API 保存，并通过跨文件、跨布局内容一致性检查。耗时为托管 CI 的 Vite 浏览器测试实测值，包含相应自动化操作，不代表实体手机的性能。[界面与性能报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47362670084/artifacts/15856123189)。

## 当前完整验证状态

[CI run #398](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733)（提交 `4f8849f6aee7cc72b5f0666302282dd83ef3fcf0`）的 13 项任务全部成功：三角色完整流程通过 117 项断言，媒体专项通过 20 项断言，六种浏览器配置通过兼容性检查，补充界面专项通过 112 项检查。归档 320 张截图和 175 份布局记录，页面宽度检查全部通过。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。

[真实模型专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380) 使用 Ollama 和实际下载的 Qwen 2.5 7B Instruct Q4_K_M 模型，11 项应用集成检查通过，覆盖课程概念解释与引用、完整作业解答拒绝、代码审阅分值范围与调用次数、教师主动应用评分、教师教案生成及学情建议生成。模型报告仅供教师审核。[模型测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47372437380/artifacts/15861965579)。

当前登记 46 项需求，其中 44 项已通过相应专项测试，R09 和 R22 共 2 项仍需专项验证，分别需要实际 NVIDIA NVENC 和 WSL2 Ubuntu2 环境。

学习事件串行提交、响应丢失后的相同编号重试、断点位置保护以及安全考试访问状态 SSE 已通过 CI run #361。学习事件的 5 项单元测试、HTTP 专项和浏览器完整流程均成功。容量专项同时保持 200 个访问状态 SSE 连接，全部学生成功收到启用与解除通知并完成考试，普通接口 P95 为 2.84 ms。

统一文件存储接口、独立浏览器编码工作页、全站 AI 助教及教学班选择器、学生正式判题 SSE、服务器可用编码器检查、六种浏览器配置的主要教学流程均已通过 CI run #361。NVIDIA NVENC 和 WSL2 Ubuntu2 仍需对应环境测试。CAS/LDAP 已通过 [CI run #372 的真实认证专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47354677270/job/145116788923)，Apereo CAS 7.3.8.3 与 OpenLDAP 2.6.10 的 40 项检查全部成功。Android Chrome 和 iOS Safari 移动设备配置已通过 CI run #370。

[CI run #387](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47362670084)（提交 `655946f994b1d50c836612a838583ef37c379d25`）的全部 13 项任务成功，包括三角色流程 97 项断言、媒体专项 20 项断言、六种浏览器配置及补充界面专项 82 项检查。本轮新增的 OpenAPI 前端类型约束、Java 公开样例与教师隐藏依赖、JUnit 测试类权重、输出比较规则、判题任务编号、安全考试行为记录、管理员持久 AI 配置、AI 引用位置、视频试编码与任务信息、学习统计筛选、Java 通过率以及代码审阅模型信息均已纳入该完整流程。当前各模块验证状态以 REQUIREMENTS.md 为准。

| 阶段 | 当前实现范围 | 当前状态 |
| --- | --- | --- |
| 1 | React + TypeScript + Vite、React Router、TanStack Query、Tailwind CSS、shadcn/ui 源码组件与公共业务组件；Rust/Axum/Tokio/SQLx/PostgreSQL；CAS/LDAP、本地管理员、身份同步策略、同一账号跨班角色、CAS 邀请登录返回地址；Docker Compose、Nginx/Caddy | 已验证（CI run #372，独立 Apereo CAS 和 OpenLDAP 实际服务集成及原有身份接口回归均通过） |
| 2 | 统一文件存储接口、共享课程集与资料集、分层资料目录、Markdown 可视化/源码/预览/撤销重做、自动保存与修订、WebP 有损/无损、讨论引用/编辑/回复/附件/恢复/跨班隔离、Office/PDF.js 翻页/缩放/搜索、XLSX 多工作表只读表格预览 | 已验证（CI run #372） |
| 3 | 独立浏览器编码工作页、浏览器多线程 VP9、服务器 VP9/NVENC、试编码同位置画面对照、实际参数与参数模板、编码任务日志、编码前后大小与版本选择、字幕、倍速/续播、分片恢复、上传进度、H.264 兼容文件、远程媒体 Worker 部署、学习记录与完成条件 | 待测试（目标环境真实 NVIDIA H.264/HEVC NVENC；学习记录、浏览器编码、CPU 编码及能力检测已由 CI run #372 验证） |
| 4 | 统一作业考试、题库、随机组卷、作业截止时间默认策略、多次提交/迟交/成绩策略、Java 21/JUnit、公开样例、初始源码、教师隐藏依赖源码、公共多文件编辑器、测试权重与输出比较规则、提交/重新判分任务编号、SSE 任务进度、题目附件、安全考试访问状态 SSE、重新连接与多会话冲突记录、学号名单导入、跨标签页与实时连接限制、启用/替换/解除操作历史 | 已验证（CI run #372） |
| 5 | Rust 质量审阅、结构化结果优先与文本兼容、单轮默认/多轮中位数、提示词/额度/优先级、实际模型信息留存、教师可选计分权重、相似度及相似行位置、AI 助教资料检索与集合/章节/正文/文档/字幕引用位置、额度/优先级/请求超时、管理员持久模型配置、状态切换时主动终止助教请求与学术诚信限制 | 已验证（CI run #398、实际模型服务专项） |
| 6 | 学习统计参与人数/完成率/有效时长/活跃度/未完成名单及集合/课程/学生/时间筛选，考试提交率/缺考/平均分/及格率/成绩分布/题目/知识点/Java 通过率及筛选，CSV 导出、备份恢复、200 人并发、Nginx 部署、跨浏览器与移动设备检查、Worker 中断恢复、源码哈希构建缓存、WSL2 Ubuntu2/cgroup v2 集成 | 待测试（WSL2 Ubuntu2/cgroup v2；托管 Linux、部署、备份恢复、容量及六种浏览器配置的主要教学流程已验证，移动端验收见 CI run #372） |

## 已按原始计划实现的工作

- 学习事件使用独立提交队列串行保存活动时长、观看区间和完成确认；网络异常时使用原事件编号及请求内容重试，初始化课程进度时保护待恢复的播放位置。
- 统一文件存储接口 `FileStorage` 负责文件创建、流式读写、删除、元数据查询及本地媒体处理路径解析；资源上传、文档预览、视频编码、字幕读取和回收均使用该接口。通过路径校验、嵌套文件读写、重复创建、真实媒体处理及完整业务测试。
- 浏览器视频编码使用独立同源工作页，通过 MessageChannel 传递源文件、编码参数、进度及结果，完成、失败或取消后释放工作页与编码资源。生产构建包含 `encoding.html`；浏览器实际 VP9 编码和延迟加载测试已通过。
- 学生正式提交后通过 SSE 查询判题进度，成绩公布前隔离隐藏测试信息与评分结果；教师端继续管理任务。服务器编码器选项根据 Worker 实际检测的能力生成。
- WebKit 页面离开时的考试事件上报及移动端日期时间表单、表格布局均已通过对应浏览器完整流程检查。
- 登录后在教学班列表、共享内容库和系统管理页面提供右下角 AI 助教入口；未指定教学班时从当前账号可访问的教学班中选择，未入班时禁止发送问题。具体课程、作业和实验继续自动关联上下文。CI run #361 已验证。
- 浏览器兼容测试使用三角色完整流程创建的数据，分别在桌面 Chromium、Edge、Firefox、WebKit 及模拟 Android Chrome、iOS Safari 中检查教学班成员、统计图表、助教入口、课程评论、PDF 翻页、Java 编辑器、保存和恢复作答、提交及管理员配置页面。CI run #361 已验证。

- `/api/v1/openapi.json` 的规范由后端同一份定义导出；`smartcourse openapi` 可在不连接数据库的情况下输出规范，前端生成 `openapi.generated.ts`，CI 会重新生成并检查路径与方法类型是否同步。
- Java 编程题增加学生可见的公开样例和教师隐藏依赖源码。教师依赖与学生源码一起进入 Java 21 编译和运行，但学生作答接口会移除依赖源码；正式隐藏测试仍只保存在教师视图、作答快照和后台判题任务中。
- 安全考试在浏览器离线后恢复联网时自动记录 `reconnected`；服务端在单一会话限制发生冲突时记录 `device_conflict`，统计页按事件类型汇总。
- AI 模型请求超时可通过 `AI_TIMEOUT_SECONDS` 配置，默认 90 秒，服务端限制在 1 至 600 秒。
- 系统管理员可在前端持久配置模型地址、模型名、服务器端 API 密钥、请求超时、学生助教额度和代码审阅调用额度；读取接口只返回密钥是否已配置，运行时无需重启即可生效，未设置项继续使用部署环境变量。
- 视频优化结果大小不小于原文件时，上传流程停在版本选择状态，教师明确选择原视频或优化版本后再保存课程资源；原视频继续保留。
- 服务器视频任务持久保存受长度限制的编码日志，任务状态接口返回日志；上传界面可查看当前服务器编码日志。试编码结果固定记录实际编码器和质量参数，并支持两段预览同步到相同播放位置。
- Java 标准输入输出题支持“忽略空白差异”和“严格匹配全部字符”两种教师可配置规则；正式提交和重新判分接口直接返回题目编号与本轮判题任务编号。
- JUnit 隐藏测试支持按测试类配置权重，未设置权重时继续等权计分；学生作答投影隐藏 JUnit 测试类、权重表和教师依赖源码，仅公开运行样例及输出比较规则。
- 课程与资料内容项采用应用内软删除，HTTP 回归覆盖删除后从活动列表隐藏、回收状态可见以及恢复后重新出现。
- 学习统计新增集合、课程、学生和学习活动时间筛选，直接显示参与人数与完成率；考试统计的 Java 图表按 `accepted` 判题结果展示通过率。
- 代码质量报告保存执行时的模型名称和模型接口地址，同时明确验证报告中不保存 API 密钥。
- AI 资料引用新增集合、章节以及正文/文档/字幕位置和命中片段，普通回复与 SSE 元数据使用同一引用结构。
- 当前任务状态接口与 SSE 返回排队时间和执行时间，媒体与 Java 判题专项分别记录 `queue_ms`、`execution_ms`。
- Office XML 文本解析兼容 quick-xml 0.38 的独立字符引用事件，确保 openpyxl XLSX 中以数字字符引用保存的中文可以进入搜索文本和工作表预览。
- PDF.js 浏览器流程使用两页固定 PDF，直接验证下一页、上一页、页码输入、150% 缩放以及第一页和第二页全文搜索；XLSX 媒体专项继续验证多工作表只读数据和 PDF 转换结果。
- 内容专项把同一共享课程集关联到两个教学班，分别发表课程讨论并验证互不可见，同时拒绝跨班引用回复；浏览器流程直接验证 Markdown 撤销/重做、回复引用摘要、图片放大及连接中断后的上传重试。
- 安全考试附件专项清理测试资产后再删除测试用户；完整浏览器作业流程改用语义化控件定位并在提交前检查表单有效性。
- 学生原文件下载权限已由后端强制检查；关闭教学班集合下载权限后，文档与普通附件不能通过直接资源地址绕过设置，视频、图片、字幕和只读文档预览仍可用于教学。
- XLSX 预览增加工作表关系解析、共享字符串读取和每个工作表的只读表格预览，前端可在多个工作表之间切换；预览范围和单元格长度均设有限制。
- AI 助教在模型生成后、保存回复前以及每个 SSE 分段发送前重新检查考试限制；安全考试中途启用后，后端停止保存和继续发送。前端在助教组件卸载或上下文切换时使用 `AbortController` 主动取消正在等待的请求，完整浏览器流程验证安全考试生效后请求立即终止。
- 作答页在作业和实验两种模式下均提供 AI 助教；浏览器完整流程创建真实实验作答，并验证 AI 对话请求携带当前实验编号且回复显示当前实验出处。
- 作业未显式设置作答时长时以作业截止时间作为当前作答截止时间，考试仍默认单次限时作答；相应默认策略已有回归测试。
- Java 判题容器显式禁用网络并限制标准输出、标准错误和进程数量；远程媒体 Worker 增加独立 Compose 配置与 GPU 覆盖配置。
- 安全考试的题目图片与附件保存在试题及作答快照中；安全考试期间只能通过当前作答范围资源地址读取，普通资源地址继续受限制；已由 CI run #361 覆盖验证。

- 前端技术方案补齐 React Router、TanStack Query、Tailwind CSS 与 shadcn/ui 源码组件配置；公共 Button 与 Panel/Card 已使用 Radix Slot、CVA、`cn` 和 Card 组件实现；依赖锁文件已补齐并完成依赖引用结构检查。
- AI 助教在未指定具体课程或作业时检索当前教学班已开放、已发布内容，返回资料出处；助教提示词、并发、每分钟额度和模型优先级可配置，并新增提示词注入拒绝测试。
- 代码质量审阅默认单轮，支持三轮/五轮中位数；首次优先解析结构化 JSON，兼容文本分数；提示词、单任务调用额度和模型优先级可配置；格式错误最多纠正一次，服务故障最多三次任务尝试；教师可选择 0% 至 100% 权重计入 Java 题得分。 前端读取服务器调用额度上限并禁用超出额度的审阅轮次；run #311 已直接覆盖该边界。
- 相似度报告增加双方相似代码行范围；安全考试名单支持按学号或机构账号粘贴、文本文件或 CSV 导入。
- 安全考试访问状态通过 `/api/v1/access-events` 的 SSE 通知、BroadcastChannel、storage 事件和定期查询同步。服务端每 3 秒检查会话有效性及访问状态。浏览器完整流程验证同一学生的两个标签页自动进入指定考试，并在解除后自动恢复教学空间；HTTP 专项验证原有访问状态连接收到启用与解除通知，非考试任务连接在限制生效后主动结束。
- 安全考试启用、名单替换和手动解除写入操作历史，记录操作人、时间、名单或受影响策略；教师界面展示操作历史。HTTP 专项同时验证未来 `starts_at` 到达前不限制访问、到时自动生效、教师解除后恢复访问。上述变更已由 CI run #361 完整验证。
- 视频增加显式倍速控件和正式编码前后大小显示；课程插图和讨论图片增加无损 WebP 选项，动画 WebP 明确拒绝；Markdown 增加独立预览、粘贴/拖放图片和安全渲染回归；评论作者可以编辑评论。
- 资料集使用规范化目录路径组织内容，并拒绝 `.`、`..` 路径段；学习统计增加明确的未完成学生筛选与导出。
- 身份资料同步增加 `IDENTITY_SYNC_MODE=refresh|fill_missing|preserve`，并新增三种模式分别启动 API 的 LDAP 登录回归。
- 课堂专项明确覆盖同一账号在不同教学班分别作为教师和学生：平台教师在其学生身份教学班中可以读取课程，但不能管理成员或设置。
- CAS 登录会把安全校验后的 `/join/{token}` 写入服务器保存的 CAS service，回调成功后返回原邀请地址；外部地址和其他返回目标均回退到首页。模拟协议回归与独立 Apereo CAS 服务的实际邀请登录流程均已通过。
- 身份专项在 CAS 与 LDAP 映射到同一内部用户后临时启用同一安全考试策略，分别用两个登录会话验证一致的 `required_exam_id` 和 423 访问限制，直接覆盖两种登录方式下的安全考试限制。
- 图片、视频、文档、媒体信息、Java 判题、质量审阅和相似度任务分别限制并发；质量审阅专项增加队列积压、Worker 过期租约恢复和模型服务故障有限重试。
- 增加 Nginx Compose 部署及健康、COOP/COEP 检查；浏览器兼容自动化扩展到桌面 Chromium、Microsoft Edge、Firefox、WebKit，以及 Android Chrome、iOS Safari 对应 Playwright 设备。
- 增加 `tests/wsl2-integration.ps1` 和 `.github/workflows/wsl2-integration.yml`，在自托管 Windows Runner 的 Ubuntu2 中检查 WSL2、cgroup v2、Docker/Compose，并执行生产 Compose/Nginx、媒体 Worker、Worker 生命周期和备份恢复完整流程。完成实际目标环境运行前保持“待测试”。

## 历史完整验证

CI run #358（GitHub Actions 47147502576，提交 `817cf19468a996cd6eaf3844f244a368f70eb7cf`）的 12 个任务全部成功。

CI run #334（GitHub Actions 47060232009，提交 `8cb22519712fa43ee5f8958986daa6c5c4383e06`）曾作为上一轮托管环境完整验证记录，12 个任务全部成功。CI run #179（GitHub Actions 46934159308，提交 `029d6706aa33981a64109b1a33a9fd5cb927d531`）也完成了当时范围内的 12 个任务及最终 `Full validation`。当前状态以 CI run #398、真实模型专项及 REQUIREMENTS.md 为准。

## 外部环境验证

| 项目 | 当前状态 | 目标环境完整流程 |
| --- | --- | --- |
| NVIDIA NVENC | 待测试（目标环境） | 在带 `self-hosted, linux, x64, nvidia` 标签并配置 NVIDIA Container Toolkit 的 Runner 上执行 H.264 NVENC 与 HEVC NVENC 实际编码 |
| CAS/LDAP 实际服务器 | 已验证（CI run #372） | Apereo CAS 7.3.8.3、OpenLDAP 2.6.10；真实票据、LDAP 绑定、统一身份、属性映射、三种同步策略、邀请和考试限制；[40 项检查报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47354677270/artifacts/15852261178) |
| 真实模型服务 | 已验证（实际 Qwen 2.5 模型） | tests/real_model_integration.py；助教、质量审阅、教案与学情建议调用 |
| 移动端浏览器 | 已验证（CI run #370） | Playwright Pixel 7（412×915，Chromium）及 iPhone 15（393×852，WebKit）的主要教学流程与布局检查 |
| WSL2 Ubuntu2 | 待测试（目标环境） | 在带 `self-hosted, Windows, X64, wsl2` 标签的 Runner 上运行 `.github/workflows/wsl2-integration.yml`，检查 Ubuntu2、cgroup v2、Docker/Compose，并完成生产 Compose、媒体 Worker 和备份恢复流程 |

## 构建缓存

- 浏览器 FFmpeg 运行时及固定上游源码保存在 Release `build-cache-ffmpeg-wasm-4519c1d`。
- Piston Java 21/JUnit 镜像及固定源码保存在 Release `build-cache-piston-java21-v1`。
- CI 使用 Cargo、pnpm、Playwright、Docker Buildx 和 Release 下载缓存。按 Rust 源码与工具链哈希缓存已通过单元测试的后端二进制，按前端源码与 FFmpeg 运行时摘要缓存 `dist`，按锁文件缓存 `node_modules`；测试或文档改动不会重复执行无关编译。下游任务直接按精确缓存键恢复后端/前端成品，取消约 49 MB 的后端构建 artifact 及其重复下载。生产 Docker 前端阶段只复制实际参与 Vite 构建的文件，`frontend/tests` 不会使生产镜像构建缓存失效。CI run #334 曾完成热缓存性能验证：构建任务约 22 秒，相比旧成功 run #320 的约 272 秒缩短约 92%；完整工作流约 344 秒，相比约 513 秒缩短约 33%。CI run #361 继续复用了同一套源码哈希缓存和固定 Release 运行时。
- 业务模块的状态只依据对应完整流程测试结果，不依据缓存是否可用。

## 文档入口

需求逐项状态见 REQUIREMENTS.md；测试范围见 TESTING.md；配置见 CONFIGURATION.md；部署与恢复见 DEPLOYMENT.md；接口与交接入口见 API.md、HANDOVER.md。

## 智慧课程建设扩展

- R24：教师工作台以现有 AI 模型服务生成教案、Markdown 演示课件、结构化题库、教学活动及按日期统计的班级学情报告。教师可编辑、审核及导出草稿；题库和课程资源写入使用事务，学情报告仅供教师编辑及导出。已通过 CI run #398 的业务流程测试。
- R25：每个教学班保存独立课程建设档案，可配置学分及知识点建设标准。知识点、问题和能力登记与平台题库、关联课程资源匹配；视频时长按已就绪的不同文件统计。教师登记的实践、案例、培训及其他成果单列，需人工审核。按教师去重统计培训和分工覆盖，按教、学、练、评分类统计应用环节，并检查典型案例字数与视频时长、预警阈值及响应时限；作业与实验成绩覆盖、助教会话及消息数直接查询平台数据。已通过 CI run #398 的业务流程测试。
- R26：系统管理包含运行概览、账号和角色、撤销会话、教学班管理、AI 服务配置与连接测试、任务状态和操作日志；机构身份认证可由系统管理员在运行配置中维护，基础部署参数由部署人员维护。已通过 CI run #398 的业务流程测试。
- 集成验证：`tests/teaching_workspace.integration.mjs`、`tests/dify_insights_http.py`、`tests/real_model_integration.py`；浏览器验证：`frontend/tests/ui_final_full_flow.js` 和 `frontend/tests/visual_extra.cjs`。


## Dify 教学班接入

已实现教学班级 Dify 配置、Dataset API 知识检索、Chat API 对话应用、服务地址许可列表、服务器端密钥保存、连接测试、检索出处以及现有学术诚信检查。状态：已验证。协议及业务流程已通过 CI run #398；Dify 1.13.3 官方部署的实际知识库入库与检索、Chatflow 执行及 SmartCourse 双模式接入已通过 [CI run #418](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410064057/job/145313173881) 的 29 项检查。[Dify 专项测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410064057/artifacts/15880164808)。

## 智慧学情、预警与教学干预

已实现学情指标计算、知识点得分率、缺交分析、六类可配置预警、自动和手动扫描、预警去重、响应时限、教师干预记录、学生通知与确认、干预前后指标、每日快照、教师和学生界面、CSV 导出及匿名 AI 教学建议。教师建议采用结构化展示，服务端计算实际指标及阈值，模型选择辅导措施并安排优先顺序。有效模型选择须覆盖全部实际风险；无效或不可用时采用规则建议。缺少成绩及样本不足的知识点单独说明。状态：已验证，[CI #415](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47403905063) 全部 15 项任务通过，[真实模型专项 #2](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47403896971/job/145289239787) 12 项检查通过。[实际模型与学情指标测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47403896971/artifacts/15877259620)。

## 联合界面核验

公共导航采用移动端分行布局，教师工具和建设指标使用紧凑布局，指标支持筛选与分页，管理记录在移动端按带标签的卡片展示。Dify 配置和测试、学情画像及干预操作纳入联合浏览器回归。[CI run #398](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733)（提交 `4f8849f6aee7cc72b5f0666302282dd83ef3fcf0`）的 13 项任务全部成功：三角色完整流程通过 117 项断言，媒体专项通过 20 项断言，六种浏览器配置通过兼容性检查，补充界面专项通过 112 项检查。归档 320 张截图和 175 份布局记录，页面宽度检查全部通过。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47375151733/artifacts/15862068099)。 200 名学生全部完成考试，200 个访问状态 SSE 连接全部收到启用和解除通知，HTTP 和传输错误均为 0。普通接口、集中登录、开始考试、保存答案、提交作答的 P95 分别为 3.88、136.00、93.94、87.44、102.56 ms。

## 联合交付

PR #40、#41、#43 已合并至主分支。通过 CI run #398 的应用源码、配置和界面测试已随合并提交交付。实际模型专项脚本及其工作流保存在仓库中。

## 课程专属助教与多主体评价

教师可在教学班内配置助教名称、欢迎语、教学要求和启用状态，继续使用课程资料检索或已配置的 Dify 服务。学生可附带文本、报错与代码提问，并按当前教学场景恢复历史会话。助教使用统计按 UTC 自然日汇总请求数量、用户、会话、处理结果及上下文，教师可查询和导出成员统计，统计接口不返回个人对话正文。

多主体评价适用于已发布且截止的作业与实验。教师配置百分制评价标准、四类评价主体的权重及每人互评份数，系统固定每名学生最近一次提交并均衡分配匿名互评任务。智能评测取客观题与已完成的程序自动判题结果；主观作答由教师及学生按评价标准评分。综合成绩独立于原作业成绩，评价完成后统一公布；教师可明确选择缺失评价按零分处理。公布后的评价结果固定保存。数据库迁移为 `0018_assistant_evaluation.sql`，浏览器专项为 `frontend/tests/course_assistant_evaluation.cjs`。

## 跨教学班事务中心（R33）

事务中心汇总进行中教学班的作业、实验及考试，按实际班级身份显示个人作答状态或教师评分进度，汇总入班申请和学情预警。支持搜索、班级和身份筛选、任务类型和状态筛选、分页、日历文件导出及直接进入指定任务。任务清单与班级通知分开显示，次要筛选条件按需展开，进入业务页面后返回事务中心时保留原有筛选状态。教学班列表支持搜索、归档状态及班级身份筛选。状态：已验证。[事务中心专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47411372594/job/145316662367)的 5 项单元测试和 75 项端到端检查全部通过，覆盖任务状态、时间计算、日历导出、权限隔离、通知确认、入班审批、目标任务跳转、筛选状态保留、安全考试限制及桌面和移动端布局。[截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47411372594/artifacts/15882825799)。[CI #419](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47411372594)的 15 个任务全部通过。[完整浏览器截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47411372594/artifacts/15882696088)。

## Dify 与实际模型联合测试

[Dify 1.14.2 与实际模型联合测试](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410050755/job/145310823521) 的 23 项检查通过。官方 Dify Compose、签名验证的 Ollama 1.0.4 插件、Weaviate、Nomic Embed Text 及 Qwen 2.5 7B Instruct Q4_K_M 联合运行，验证实际向量索引与语义检索、两种接入模式的模型问答与出处、教师连接测试、学生检索、权限隔离、密钥保护和历史会话保存。[联合测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47410050755/artifacts/15882696048)。执行入口：`.github/workflows/real-dify-model-integration.yml` 和 `tests/real_dify_model_integration.py`。

## 系统运行配置（R38）

管理员可通过“系统管理 / 运行配置”维护 CAS、LDAP、Dify 许可地址与超时、Piston 判题、机构 AI 策略、任务并发和资源保留期限。现有 AI 服务页面继续维护模型连接、密钥及额度。运行设置保存在 PostgreSQL，读取接口不返回密码或密钥，修改通过事务保存并记录操作日志。按配置项恢复部署默认值；显式空值用于清除密钥或停用可选服务。新请求和后续任务调度采用保存后的值。基础设施及节点执行环境由部署人员维护。验证入口：frontend/tests/runtime_settings_e2e.cjs、tests/real_identity_integration.py、tests/real_dify_integration.py。

R38 运行配置专项：[CI #453](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790319) 全部 15 个任务通过。113 项运行配置检查通过，覆盖 41 项新增运行配置、现有 AI 服务设置、管理员权限、配置保存与恢复、密钥保护、连接测试、取消页面切换与保留未保存修改。核查 1440×900、393×852、320×720 的 22 个页面场景，页面宽度及控件布局检查全部通过。[运行配置截图及测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790319/artifacts/15915181421)。三角色完整流程 117 项检查、媒体 20 项检查、六种浏览器配置及 136 项补充界面检查通过。[完整浏览器截图与布局报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790319/artifacts/15915217134)。[S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790410) 验证真实 S3 上传读取、32 路图片并发完成、上传保留期限及媒体处理，全部通过。[S3 截图及服务日志](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47477790410/artifacts/15915236564)。


## 多认证源与用户、课程管理（R39–R42）

系统管理的运行配置提供传统 CAS、独立 CAS 认证源、单一 LDAP 目录和资料同步配置。CAS 认证源具有独立的登录入口、回调地址和账号标识；管理员可新增、编辑、启用、停用及检查连接。个人资料支持用户自行编辑及管理员维护，手动保存的字段不会被机构同步覆盖。系统管理员可进入非本人教学班的管理页面，并搜索和管理课程及资料集。专项验收入口为 tests/casdoor_identity_e2e.cjs，使用实际 Casdoor、OpenLDAP、PostgreSQL 和 Playwright。[CI #464 认证专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47479791752/job/145548106400) 通过 61 项应用检查及 2 项 OpenLDAP 初始化检查，并归档 28 张桌面与移动端截图。LDAP 允许分别保存和清除查询账号与密码，实际连接和登录时检查绑定凭据是否完整。

## Docker Hub 镜像发布

- `master` 分支 CI 的全部验证任务成功后，构建 Linux amd64 应用镜像并运行生产 Compose 部署测试。使用仓库 Secrets `DOCKER_USERNAME`、`DOCKER_PASSWORD` 发布 `mooc:latest` 和 `mooc:sha-<完整提交 SHA>`，重新拉取两个标签并检查镜像 ID。
- API、存储初始化、媒体 Worker 及判题 Worker 共用 `SMARTCOURSE_IMAGE` 配置；本地源码构建默认使用 `smartcourse:local`，生产部署可直接拉取指定 Docker Hub 镜像。
- 状态：已验证。主分支提交 `fc0d3811d35a2cc0a3e5216a6bf9877b5711bfb6` 的 [镜像发布任务](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47534610660/job/145721985917) 成功构建、部署、推送及重新拉取 `latest` 和对应提交标签，并验证镜像 ID 一致。部署命令见 [部署与恢复](DEPLOYMENT.md)。

## 文件、任务与备份维护（2026-12-06）

- 全站文件管理：按文件名、编号、所有者、类型、状态及提供商查询，查看详情、当前及历史引用；提供重命名、下载、预览、回收文件恢复及永久清理。
- 后台任务：支持跨页选择、批量取消和重试，逐项返回结果并记录操作日志。
- 独立维护控制台：数据库在线备份、完整维护窗口备份、进度与历史、校验清单及选择性恢复到新目标。
- 状态：已完成并通过集成测试。文件管理与批量任务通过权限、历史引用、文件状态、批量操作及审计测试；独立维护控制台通过 PostgreSQL、本地文件、S3 对象备份恢复、完整性校验、恢复目标隔离及服务重启后的任务恢复测试。主站与维护控制台通过桌面和移动端交互及布局检查。
- 验证记录：[CI（18 项验证任务）](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47638719015)、[S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47638719012)、[附件保留专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47638719023)、[管理界面截图](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47638719015/artifacts/15982863835)、[维护控制台截图与测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47638719015/artifacts/15983067045)。

## 主站备份管理与独立维护服务

系统管理员在主站查看备份历史、执行状态和进度，提交在线数据库备份，设置每日或每周备份计划，申请或取消停机完整备份。独立维护服务保存并执行任务与定时计划，停机完整备份须经独立控制台确认，灾难恢复仍由独立控制台执行。主站使用专用服务间接入令牌访问受限接口，浏览器不接触凭据。状态：已完成并通过集成测试。真实 PostgreSQL 和 S3 环境验证在线备份、完整备份、选择性恢复、管理员权限、凭据隔离、两端同步、并发计划修改、定时调度与服务重启补执行、维护窗口确认、服务断开和恢复；桌面端及 390、320 像素移动端通过浏览器交互与布局检查，并检查实际截图。

验证记录：[完整 CI（18 项验证任务）](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47654404564)、[备份恢复专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47654404564/job/146097866197)、[S3 专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47654404566)、[附件保留专项](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47654404574)、[界面截图及测试报告](https://github.com/HSOS6Miyabi/MOOC/actions/runs/47654404564/artifacts/15989843010)。


## 后端并发处理与判题一致性（2026-12-07）

- 学习事件在事务内锁定当前课程版本及进度，按数据库时间累计有效时长，重复事件保持幂等；观看区间依据有效时长校验。
- 评论创建时锁定教学班及父评论，校验讨论对象参数；AI 助教在同一连接中读取事务所需数据，校验请求状态和会话有效性。
- 考核配置校验整数、布尔值及随机抽题数量，题目编号、选项编号、Java 文件路径及 JUnit 测试类遵循统一校验规则。判题服务响应在下载期间限制为 2 MiB，并检查响应结构。
- Java 运行包校验学生与教师测试生成的类名及测试类来源。Rust 判题服务校验 JUnit 评分结果的协议版本及唯一性。恢复固定基础镜像时应用当前仓库的运行包。
- 教师工作台在应用草稿的事务内读取课程目录及图片引用，串行分配课程排序值并处理整数上限。
- 测试入口：Rust 单元测试、`tests/assistant_http.ps1`、`tests/learning_content_http.ps1`、`tests/teaching_workspace.integration.mjs`、`tests/piston-java-runtime.integration.ps1`。状态：待完整流程测试与合并。相关变更见 [PR #101](https://github.com/HSOS6Miyabi/MOOC/pull/101)。


## 评分事务与判题任务状态（2026-12-07）

- 功能判题、质量审阅计分、人工评分和重新评分统一在作答行锁保护下修改评分记录；取消当前判题任务后题目进入待教师处理状态，重试时恢复排队状态。已经被替换或人工评分的任务不得重试或写入评分。
- 恢复作答会话与审计记录在同一事务内保存。
- 测试入口：`tests/platform_management_http.py`（并发质量计分、判题取消、重试与人工评分保护）、`tests/java-judge/retry-check.ps1` 及质量审阅集成测试。状态：待完整流程测试与合并。相关变更见 [PR #101](https://github.com/HSOS6Miyabi/MOOC/pull/101)。


## 外部认证响应与日志安全（2026-12-07）

- CAS 与 OIDC 认证请求使用禁止自动重定向的 HTTP 客户端，支持自定义 CA；认证响应在接收过程中限制为 2 MiB，并校验响应状态和格式。
- CAS 在认证完成前重新检查认证配置版本。应用程序 HTTP 日志记录请求方法及路由模板，认证请求错误日志不包含请求 URL。
- 测试入口：`tests/classroom_identity_http.ps1`、`tests/federation_oidc.integration.py`。状态：待完整流程测试与合并。相关变更见 [PR #101](https://github.com/HSOS6Miyabi/MOOC/pull/101)。


## 媒体任务与对象存储一致性（2026-12-07）

- 媒体任务失败、取消和重试时锁定相应的文件记录。同一文件仍有其他任务等待或执行时保留处理中状态。
- 兼容视频使用专用编码接口，检查编码参数、源文件及派生文件的有效性，回收文件不再作为可播放的兼容版本。
- S3 配置更新及默认提供商切换在网络检查后验证配置是否发生并发修改，配置与操作日志在同一事务内保存。上传完成时按预期大小检查需下载处理的对象。
- 测试入口：Rust 存储单元测试、`tests/admin_file_task_http.py`、`tests/s3_storage.integration.py`。状态：待完整流程测试与合并。相关变更见 [PR #101](https://github.com/HSOS6Miyabi/MOOC/pull/101)。
