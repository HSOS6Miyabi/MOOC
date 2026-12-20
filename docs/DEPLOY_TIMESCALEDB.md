# SmartCourse TimescaleDB 部署边界

## 数据库与启动检查

API、判题及媒体 worker 连接同一个启用 TimescaleDB 的数据库，连接串仍用
`postgres://`。应用在执行 SQLx 迁移前读取目标库的扩展版本和 hypertable API；
要求 TimescaleDB 2.29.1 或以上稳定版本，不自动安装扩展。管理员在目标库预先
安装和加载 TimescaleDB；应用账号只需现有迁移权限，不需要为了启动检查升为超级用户。

用目标实例的正常应用账号运行 `smartcourse db-check` 仅验证依赖，不运行迁移、不启动
API、不写账户和业务数据。未启用扩展的库即使和 TimescaleDB 位于同一 PostgreSQL
实例，也会被拒绝。编码器和 OpenAPI 导出不连接数据库，不适用该检查。

## 本地和全新部署

Compose 锁定已核实的 `timescale/timescaledb:2.29.1-pg18` 镜像索引。
其 amd64 构建的 PostgreSQL 为 18.4；原生 PostgreSQL 18.6 + TimescaleDB 2.29.1
是另一个独立验证组合，不应把两个构建混为一谈。对已选定的镜像和目标版本，
上线前须单独完成恢复、启动及数据验证。应用数据库就绪检查只读验证 TimescaleDB
已经安装在目标库。

## 已有 PostgreSQL 实例

- 不在现有数据卷上替换容器然后直接启动；默认 Compose 保留旧的逻辑卷 `postgres-data`
  与 `PGDATA=/var/lib/postgresql/data`。若该卷仍是 PostgreSQL 17，PostgreSQL 18
  会拒绝数据目录，不会转到另一个目录新建空数据库。
- 单独准备 PostgreSQL 18 + TimescaleDB 目标和全新物理卷，先离线演练迁移，再在明确
  批准的切换窗口内停止所有写入，按 DBA 流程搬迁并核对业务数据。
- 只在验证过的目标卷上使用示例覆盖配置。将 `SMARTCOURSE_TIMESCALE_VOLUME` 指向
  已由管理员准备好的外部卷，并将
  `compose.timescale-cutover.override.example.yaml` 加为最后一个 Compose 文件。
  外部卷不存在时 Compose 拒绝启动；不要填写源卷名称。
- 同一数据库的 API、worker 及其他执行 SQLx 迁移的进程使用同一个发行版本。
  不要在新迁移已记录后重启不包含该迁移的旧版二进制。
- 备份端使用 PostgreSQL 18 客户端。包含 hypertable 的还原需要单独按 TimescaleDB
  恢复流程演练，并验证前置/后置恢复步骤、扩展版本、行数、索引和应用读写。
  本文不把刷新容器或普通 PostgreSQL 还原测试当作 TimescaleDB 恢复验收。

这些变更只准备部署配置；不会启动生产数据库、复制数据或执行线上切换。
