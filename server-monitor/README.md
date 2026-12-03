# 服务器连接助手源码

这是「服务器监视」在 Windows x64 上使用的 SSH 采集器。用户安装说明在[插件 README](../plugins/zhongzhuojun.service/README.md)。

## 构建

在带 .NET Framework 64 位 C# 编译器的 Windows 上，于本目录运行：

```powershell
.\connection-helper\build.ps1
```

安装程序生成在 `assets\DaozaiServerMonitor-Setup-x64.exe`。安装程序与助手使用同一二进制，安装到当前 Windows 用户后以 `DaozaiServerMonitor.exe` 运行。程序依赖系统的 OpenSSH 客户端。

## 本机回归测试

运行 `.\connection-helper\build.ps1 -TestFixture`，在装有 Paramiko 的 Python 环境中执行 `python tests\test_ssh.py`。测试在本机临时端口启动模拟 SSH 服务，覆盖主机指纹、正确密码、错误密码和进程重启后从 Windows 凭据管理器读取密码。

[许可证](LICENSE)
