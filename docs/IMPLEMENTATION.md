# 实施台账

更新时间：2026-12-03（Asia/Tokyo）。

## 当前完整验证状态

CI run #311（GitHub Actions 47027820361）是本次修改前的完整验证记录。当前代码新增同一账号跨教学班角色专项断言、CAS 邀请登录返回地址保留，以及安全考试启用、名单替换和手动解除的操作历史，并补充相应回归；新一轮完整流程完成前，阶段 1、阶段 2、阶段 4 和阶段 5 保持“待测试”。阶段 3 仍沿用 run #311 的验证结果；阶段 6 的托管 Linux CI 范围沿用 run #311，WSL2 Ubuntu2 实际集成环境保持“待测试（目标环境）”。

| 阶段 | 当前实现范围 | 当前状态 |
| --- | --- | --- |
| 1 | React + TypeScript + Vite、React Router、TanStack Query、Tailwind CSS、shadcn/ui 源码组件与公共业务组件；Rust/Axum/Tokio/SQLx/PostgreSQL；CAS/LDAP、本地管理员、身份同步策略、同一账号跨班角色、CAS 邀请登录返回地址；Docker Compose、Nginx/Caddy | 待测试（跨班角色专项断言与 CAS 邀请返回地址变更；此前范围已由 CI run #311 验证）；机构实际 CAS/LDAP 另为目标环境待测试 |
| 2 | 共享课程集与资料集、分层资料目录、Markdown 可视化/源码/预览、自动保存与修订、WebP 有损/无损、讨论编辑/回复/附件/恢复、Office/PDF.js 翻页/缩放/搜索、XLSX 多工作表只读表格预览 | 待测试（补充两页 PDF.js 浏览器完整流程；此前范围已由 CI run #311 验证） |
| 3 | 浏览器多线程 VP9、服务器 VP9/NVENC、试编码画面对照与参数模板、编码前后大小、字幕、倍速/续播、分片恢复、上传进度、H.264 兼容文件、远程媒体 Worker 部署、学习记录与完成条件 | 已验证（CI run #311）；真实 NVIDIA NVENC 另为目标环境待测试 |
| 4 | 统一作业考试、题库、随机组卷、作业截止时间默认策略、多次提交/迟交/成绩策略、Java 21/JUnit、SSE 任务进度、题目附件、安全考试、学号名单导入、跨标签页与实时连接限制、启用/替换/解除操作历史 | 待测试（操作历史变更；此前范围已由 CI run #311 验证） |
| 5 | Rust 质量审阅、结构化结果优先与文本兼容、单轮默认/多轮中位数、提示词/额度/优先级、教师可选计分权重、相似度及相似行位置、AI 助教资料检索/出处/额度/优先级、状态切换时主动终止助教请求与学术诚信限制 | 待测试（助教请求终止变更；此前范围已由 CI run #311 验证） |
| 6 | 学习与考试统计、未完成名单、提交率/缺考/知识点/Java 表现、CSV 导出、备份恢复、200 人并发、Nginx 部署、跨浏览器与移动设备检查、Worker 中断恢复、WSL2 Ubuntu2/cgroup v2 集成 | 待测试（目标环境 WSL2 Ubuntu2；托管 Linux CI 范围已由 CI run #311 验证） |

## 本轮按原始计划补齐的工作

- 当前任务状态接口与 SSE 返回排队时间和执行时间，媒体与 Java 判题专项分别记录 `queue_ms`、`execution_ms`。
- Office XML 文本解析兼容 quick-xml 0.38 的独立字符引用事件，确保 openpyxl XLSX 中以数字字符引用保存的中文可以进入搜索文本和工作表预览。
- PDF.js 浏览器流程使用两页固定 PDF，直接验证下一页、上一页、页码输入、150% 缩放以及第一页和第二页全文搜索；XLSX 媒体专项继续验证多工作表只读数据和 PDF 转换结果。
- 安全考试附件专项清理测试资产后再删除测试用户；完整浏览器作业流程改用语义化控件定位并在提交前检查表单有效性。
- 学生原文件下载权限已由后端强制检查；关闭教学班集合下载权限后，文档与普通附件不能通过直接资源地址绕过设置，视频、图片、字幕和只读文档预览仍可用于教学。
- XLSX 预览增加工作表关系解析、共享字符串读取和每个工作表的只读表格预览，前端可在多个工作表之间切换；预览范围和单元格长度均设有限制。
- AI 助教在模型生成后、保存回复前以及每个 SSE 分段发送前重新检查考试限制；安全考试中途启用后，后端停止保存和继续发送。前端在助教组件卸载或上下文切换时使用 `AbortController` 主动取消正在等待的请求，完整浏览器流程验证安全考试生效后请求立即终止。
- 作业未显式设置作答时长时以作业截止时间作为当前作答截止时间，考试仍默认单次限时作答；相应默认策略已有回归测试。
- Java 判题容器显式禁用网络并限制标准输出、标准错误和进程数量；远程媒体 Worker 增加独立 Compose 配置与 GPU 覆盖配置。
- 安全考试的题目图片与附件保存在试题及作答快照中；安全考试期间只能通过当前作答范围资源地址读取，普通资源地址继续受限制；已由 CI run #311 覆盖验证。

- 前端技术方案补齐 React Router、TanStack Query、Tailwind CSS 与 shadcn/ui 源码组件配置；公共 Button 与 Panel/Card 已使用 Radix Slot、CVA、`cn` 和 Card 组件实现；依赖锁文件已补齐并完成依赖引用结构检查。
- AI 助教在未指定具体课程或作业时检索当前教学班已开放、已发布内容，返回资料出处；助教提示词、并发、每分钟额度和模型优先级可配置，并新增提示词注入拒绝测试。
- 代码质量审阅默认单轮，支持三轮/五轮中位数；首次优先解析结构化 JSON，兼容文本分数；提示词、单任务调用额度和模型优先级可配置；格式错误最多纠正一次，服务故障最多三次任务尝试；教师可选择 0% 至 100% 权重计入 Java 题得分。 前端读取服务器调用额度上限并禁用超出额度的审阅轮次；run #311 已直接覆盖该边界。
- 相似度报告增加双方相似代码行范围；安全考试名单支持按学号或机构账号粘贴、文本文件或 CSV 导入。
- 安全考试访问状态通过 BroadcastChannel、storage 事件和后端实时连接检查同步；测试覆盖先建立任务 SSE、再启用安全考试后旧连接主动结束。
- 安全考试启用、名单替换和手动解除写入操作历史，记录操作人、时间、名单或受影响策略；教师界面展示操作历史。该变更已补充 HTTP 与浏览器回归，等待新一轮完整流程验证。
- 视频增加显式倍速控件和正式编码前后大小显示；课程插图和讨论图片增加无损 WebP 选项，动画 WebP 明确拒绝；Markdown 增加独立预览、粘贴/拖放图片和安全渲染回归；评论作者可以编辑评论。
- 资料集使用规范化目录路径组织内容，并拒绝 `.`、`..` 路径段；学习统计增加明确的未完成学生筛选与导出。
- 身份资料同步增加 `IDENTITY_SYNC_MODE=refresh|fill_missing|preserve`，并新增三种模式分别启动 API 的 LDAP 登录回归。
- 课堂专项明确覆盖同一账号在不同教学班分别作为教师和学生：平台教师在其学生身份教学班中可以读取课程，但不能管理成员或设置。
- CAS 登录会把安全校验后的 `/join/{token}` 写入服务器保存的 CAS service，回调成功后返回原邀请地址；外部地址和其他返回目标均回退到首页。该变更已补充模拟 CAS 回归，等待新一轮完整流程验证。
- 图片、视频、文档、媒体信息、Java 判题、质量审阅和相似度任务分别限制并发；质量审阅专项增加队列积压、Worker 过期租约恢复和模型服务故障有限重试。
- 增加 Nginx Compose 部署及健康、COOP/COEP 检查；浏览器兼容自动化扩展到桌面 Chromium、Microsoft Edge、Firefox、WebKit，以及 Android Chrome、iOS Safari 对应 Playwright 设备。
- 增加 `tests/wsl2-integration.ps1` 和 `.github/workflows/wsl2-integration.yml`，在自托管 Windows Runner 的 Ubuntu2 中检查 WSL2、cgroup v2、Docker/Compose，并执行生产 Compose/Nginx、媒体 Worker、Worker 生命周期和备份恢复完整流程。完成实际目标环境运行前保持“待测试”。

## 历史完整验证

CI run #179（GitHub Actions 46934159308）在提交 `029d6706aa33981a64109b1a33a9fd5cb927d531` 上通过：

- Rust 检查、单元测试、前端构建。
- 身份/课堂、共享内容、学习、作业考试、安全考试。
- AI 助教、质量审阅、相似度。
- 浏览器媒体、动态三角色 UI。
- Piston Java 21、Java 异步任务和 UTF-8。
- 生产 Compose、媒体 Worker 生命周期、备份恢复。
- 200 名学生并发考试和交付媒体。
- FFmpeg/Piston Release 构建缓存恢复及校验。

CI run #311 是当前未修改范围的验证记录；阶段 1 的跨班角色专项断言与 CAS 邀请返回地址、阶段 2 的 PDF.js 翻页/缩放完整流程、阶段 4 的安全考试操作历史与行为控制，以及阶段 5 的助教请求主动终止变更等待新一轮完整流程。阶段 6 的 WSL2 Ubuntu2 集成需要目标环境执行。run #179 保留为早期历史记录。

## 外部环境验证

| 项目 | 当前状态 | 目标环境完整流程 |
| --- | --- | --- |
| NVIDIA NVENC | 待测试（目标环境） | 在带 `self-hosted, linux, x64, nvidia` 标签并配置 NVIDIA Container Toolkit 的 Runner 上执行 H.264 NVENC 与 HEVC NVENC 实际编码 |
| 机构 CAS/LDAP | 待测试（目标环境） | 使用机构真实 CAS 服务注册与 LDAP 目录完成登录、统一身份、资料属性映射和同步策略检查 |
| WSL2 Ubuntu2 | 待测试（目标环境） | 在带 `self-hosted, Windows, X64, wsl2` 标签的 Runner 上运行 `.github/workflows/wsl2-integration.yml`，检查 Ubuntu2、cgroup v2、Docker/Compose，并完成生产 Compose、媒体 Worker 和备份恢复流程 |

## 构建缓存

- 浏览器 FFmpeg 运行时及固定上游源码保存在 Release `build-cache-ffmpeg-wasm-4519c1d`。
- Piston Java 21/JUnit 镜像及固定源码保存在 Release `build-cache-piston-java21-v1`。
- CI 使用 Cargo、pnpm、Playwright、Docker Buildx 和 Release 下载缓存，并在同一次工作流中共享 SmartCourse 二进制、前端构建产物和浏览器运行时。
- 业务模块的状态只依据对应完整流程测试结果，不依据缓存是否可用。

## 文档入口

需求逐项状态见 REQUIREMENTS.md；测试范围见 TESTING.md；配置见 CONFIGURATION.md；部署与恢复见 DEPLOYMENT.md；接口与交接入口见 API.md、HANDOVER.md。
