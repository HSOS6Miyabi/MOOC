# Windows 判题 HTTP 边界验收

## 已证实的故障范围

旧版练习用 JDK 21 runner 把请求原样传给客体，未设置 `run_memory_limit` 缺省值。客体编译成功后，在 Java 运行阶段读取缺字段，抛出 `KeyError`。线上旧版将该异常归类为 `guest_judge/other` 并返回 502。这一结果针对直接探针，不是网页教师试运行故障的归因。候选应用仍在教师试运行请求缺省时为它设 512 MiB，并在向判题节点发送时显式换算成字节。

已对旧 runner 的哈希锁定客体做两次独立真实 KVM 测试。每次从同一只读基盘建独立临时差分盘、使用进程核验过的回环 SSH 端口、不经过正式监听及网站、SSH 隧道或数据库。作业均为同一个 Java 21 `System.out.print(6*7)`，参数均为 `stdin,128,Main`、`compile_timeout=20000`、`run_timeout=5000`、`run_cpu_time=3000`、空 stdin。

| 唯一不同的参数 | 真实结果 |
|---|---|
| 未提供 `run_memory_limit` | 在 `guest_run_java` 抛 `KeyError` |
| `run_memory_limit=268435456`（256 MiB） | 编译退出 0，运行退出 0，输出 42；客体任务 16.601 秒 |

两次客体和写层均已回收。实验没有修改基盘、正式运行单元及部署配置。

## 修复与回归

候选 HTTP `POST /api/v2/execute` 在分配客体之前要求 `run_memory_limit` 为正整数字节数且不超过客体现有的 2 GiB 上限。缺失、null、布尔值、字符串、浮点数、数组、对象及超出范围均返回 400，错误码 `invalid_run_memory_limit`。UI 的 64–2048 MiB 范围、512 MiB 缺省及 128 MiB 堆 / 256 MiB 全进程预算仍兼容。

从本目录运行 `python -m unittest -v test_http_boundary`。测试用真实本地回环 HTTP handler 与替身池/执行器，精确断言错误输入未获得客体、有效请求保持原值并释放租约。前述 KVM A/B 独立证明旧 Java21 客体的有效输入实际可运行，不代替候选多语言镜像或真实教师网页验收。

## 候选上线前门禁

锁文件覆盖的 5 个运行时归档及 30 个 Windows wheel 已按哈希核对。用这些材料在独立 Windows 客体中制备候选基盘并冻结；不得在生产 Java21 基盘上制备。下一阶段使用独立客体/状态/身份、回环监听与候选完整 hash 资产，从真实候选 HTTP 验证缺参 400 不占槽，随后用显式 256 MiB 验证 Java21，再验证 Java25、Kotlin、Python、JUnit 和回收。最后从隔离网站及真实异步 worker 走一遍教师试运行，再决定是否部署。本次未执行上述多语言 KVM 或网页门禁。


## 独立候选单 VM 检查入口

`verify_isolated.py` 是一次性验收入口，不启动判题 HTTP、不触碰正在服务的 pool、不读取站点配置。只接受一个专用非 root KVM 账户拥有的 0700 目录 `/var/tmp/sc-judge-verify-<32 个小写十六进制字符>`。把已制备的候选独立 qcow2 及同名 `.ready` 标记以只读文件放在该目录，将经过独立验真的候选 SSH 公钥放到只读 `guest_known_hosts`（别名 `smartcourse-guest`），将候选专用私钥放到权限不宽于 0600 的 `guest-key`。不要复制生产客体主机身份或密钥。状态目录必须尚不存在；候选镜像和输入不能是符号链接、硬链接、带基盘链接或外部数据文件的 qcow2。四件候选 runner 资产（guest.py、runner.jar、junit.jar、sandbox.exe）须放在该工具同级的经验证候选软件包里。

```sh
python3 -B deploy/windows-judge/verify_isolated.py \
  --root "$candidate_root" --base-image "$candidate_root/candidate.qcow2" \
  --state "$candidate_root/state" --guest-port 0
```

端口 0 是自动选择；手工端口限 49152–65535 且必须可绑定。QEMU 只监听回环，发送客体请求前验证端口由本次 QEMU 的 PID 持有。该入口只发一条合成 Java 21 作业，权威结果仍是编译与运行退出 0、输出 42，并确认测试客体和差分盘已回收。HTTP 拒绝缺参由 `test_http_boundary` 独立验证。端口限定及基盘隔离策略有单测；尚无独立候选 qcow2，因此该入口本身未在真实候选 KVM 上试运行，也不等同于多语言、JUnit 或网页验收。
