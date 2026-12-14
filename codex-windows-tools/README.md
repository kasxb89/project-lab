# Codex Windows 简体中文设置

一个独立的 PowerShell 脚本，借助已安装桌面客户端的本地配置接口，将 `desktop.localeOverride` 设置为 `zh-CN`，再读回配置核对结果。

## 准备

- Windows 和 Windows PowerShell 5.1。
- 通过系统应用包安装的 Codex 桌面端。脚本包含版本下限和本地组件检查，配置接口可能随客户端变化。
- 保存当前工作并完全退出桌面端。在有组织管理策略的设备上，语言选项可能受限。

## 运行

检查 [Set-CodexChinese.ps1](Set-CodexChinese.ps1) 后，在该目录的 Windows PowerShell 窗口中执行

```powershell
.\Set-CodexChinese.ps1
```

脚本查找当前用户的配置层，使用读取到的版本号提交语言字段变更。成功后会尝试重新打开桌面端。若提示无法定位配置或程序仍在运行，按提示处理后再试。

本仓库仅包含语言配置模块。使用前应已有可用客户端，不提供账号、安装包、网络线路或第三方中转配置。
