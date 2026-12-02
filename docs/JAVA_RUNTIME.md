# Java 判题运行环境设计

本部分尚待实现。执行环境与教学 API 分别部署，学生提交通过异步任务发送到内部 Piston 服务。

## 自定义 Java 21 运行包

运行包预置 JDK 21、JUnit 5 standalone JAR、多文件编译脚本和运行脚本。使用镜像预置目录，在 API 启动时自动装载。

Piston 数据目录内的 packages/java/21.0.0/ 至少包含：

| 文件或目录 | 用途 |
| --- | --- |
| pkg-info.json | language、version、aliases、build_platform |
| .ppman-installed | 启动扫描标记 |
| .env | 已展开的 PATH、JAVA_HOME、JUnit 路径 |
| compile | 按顺序接收所有 UTF-8 源文件名，执行多文件编译 |
| run | 接收首文件名和运行参数，执行程序或测试 |
| jdk/ | 完整 JDK，包含 java 和 javac |
| junit.jar | JUnit 5 运行与测试 API |

build_platform 使用 docker- 加目标镜像的发行版 ID，例如 docker-debian。启动扫描读取 .ppman-installed 和 pkg-info.json；environment 可以保留作构建说明，但不会在启动扫描时执行，因此必须预置 .env。

官方约定见 [运行包规范](https://github.com/engineer-man/piston/blob/master/packages/CONTRIBUTING.MD)、[启动装载](https://github.com/engineer-man/piston/blob/master/api/src/index.js)、[运行时实现](https://github.com/engineer-man/piston/blob/master/api/src/runtime.js)。

## 提交与执行

Piston 的 files 是有序数组，首项是主要文件。compile 接收所有 UTF-8 文件名，run 接收主要文件名及 args。程序输入通过 stdin 传递。[执行实现](https://github.com/engineer-man/piston/blob/master/api/src/job.js)

本系统需要同时实现标准输入输出测试和教师 JUnit 测试。教师依赖由运行环境预先提供，执行时不联网下载依赖。程序、测试用例、编译输出和运行结果按任务分别保存，隐藏测试及参考答案不返回学生端。

Java 21 和 JUnit 运行包、Rust 判题执行器及相关界面尚未编写，不能依据此设计认定编程题功能已经完成。
