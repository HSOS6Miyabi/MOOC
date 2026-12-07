# 外部接入

系统管理员和教师可以通过外部接入页面为 AI 客户端及自动化应用创建个人接入令牌，并下载当前权限下的 OpenAPI 规范。学生无法访问该页面、规范、MCP 服务和令牌管理接口。

## 连接方式

| 项目 | 配置 |
| --- | --- |
| MCP 服务器 | `<PUBLIC_URL>/api/v1/mcp`，Streamable HTTP |
| MCP 协议版本 | 2026-07-28、2025-11-25、2025-06-18、2025-03-26 |
| OpenAPI 规范 | `<PUBLIC_URL>/api/v1/openapi.json`，OpenAPI 3.0.3 |
| 认证 | HTTP 请求头 `Authorization: Bearer <令牌>` |

在外部接入页面创建有名称的令牌，选择 1 至 90 天有效期。令牌明文仅在创建响应中返回，数据库保存 SHA-256 摘要。请使用 HTTPS，将令牌保存于客户端安全存储或环境变量。避免将令牌写入源代码、日志、聊天记录或公开配置文件。每个账号最多同时拥有 20 个有效令牌。

2026-07-28 版客户端可通过 server/discover 获取服务器信息，并在每次请求中携带协议版本、客户端能力及对应 HTTP 请求头；采用 2025 年协议版本的客户端先发送 initialize。随后调用 tools/list、resources/list。资源 smartcourse://guide 提供操作流程，smartcourse://openapi 提供当前账号的接口规范。工具参数根据路径、查询参数及请求正文生成。客户端应从列表操作读取实际资源编号，遵循操作说明，修改前读取当前记录及版本，涉及发布、删除、角色、评分与安全考试时应先确认。

## 权限和传输

每次请求根据令牌所属账号的当前角色和实际业务权限授权。管理员可使用系统管理操作，教师的目录不包含系统管理操作；教学班操作按当前成员身份筛选，路径参数列出可访问或可管理的教学班编号；尚无相应教学班权限时隐藏有关操作。资料、考试及其他资源继续由相应业务接口检查权限。学生无法签发或使用接入令牌。安全考试期间禁止使用外部接入。令牌到期、本人撤销、管理员撤销账号会话或账号平台角色发生变更后失效。角色变更后的教师和管理员需要重新签发令牌，教学班成员身份及其他业务权限的变化仍在每次请求时自动生效。

MCP 工具执行同一 HTTP 业务处理函数，返回状态码和响应数据。SSE 接口使用 OpenAPI；MCP 客户端通过任务状态工具轮询，AI 助教使用普通消息接口。文件工具通过 Base64 字符串传输小文件，较大文件使用 OpenAPI 的 multipart/form-data 或分片上传，下载使用原始 HTTP 接口。MCP 单次请求上限为 16 MiB，单次业务响应上限为 2 MiB。S3 签名地址按原有配置生成；请求对象存储服务时不得转发 SmartCourse 令牌。

## 调用示例

```sh
curl -H "Authorization: Bearer $SMARTCOURSE_TOKEN" \
  "$SMARTCOURSE_URL/api/v1/openapi.json"

curl -H "Authorization: Bearer $SMARTCOURSE_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"teaching-client","version":"1.0"}}}' \
  "$SMARTCOURSE_URL/api/v1/mcp"

curl -H "Authorization: Bearer $SMARTCOURSE_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2025-11-25" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_classes","arguments":{}}}' \
  "$SMARTCOURSE_URL/api/v1/mcp"
```

## 开发约定

新增或修改业务路由时同步维护 backend/src/openapi.rs 与 backend/src/integration_catalog.txt。目录覆盖测试检查所有可接入操作具有唯一 operationId、参数和说明；MCP 工具自动由当前 OpenAPI 规范生成。修改业务权限时，应同时运行普通 HTTP 与接入权限测试。
