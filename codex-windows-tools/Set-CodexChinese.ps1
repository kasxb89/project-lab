#requires -Version 5.1
param([switch]$LibraryOnly)
$ErrorActionPreference = 'Stop'
$script:RpcId = 0
$script:Rpc = $null

function Start-Rpc([string]$Exe, [string]$WorkDir) {
    # Framework's Process.StandardInput getter otherwise emits a UTF-8 BOM
    # after chcp 65001, before our own no-BOM writer gets its BaseStream.
    [Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $Exe
    $start.Arguments = 'app-server --stdio'
    $start.WorkingDirectory = $WorkDir
    $start.EnvironmentVariables['CODEX_HOME'] = $WorkDir
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = New-Object Text.UTF8Encoding($false)
    $script:Rpc = New-Object Diagnostics.Process
    $script:Rpc.StartInfo = $start
    if (-not $script:Rpc.Start()) { throw '无法启动 Codex 配置工具。' }
    $script:RpcInput = New-Object IO.StreamWriter($script:Rpc.StandardInput.BaseStream, (New-Object Text.UTF8Encoding($false)))
    $script:RpcInput.AutoFlush = $true
    # Drain stderr privately; diagnostics could contain existing config values.
    $script:RpcErrorTask = $script:Rpc.StandardError.ReadToEndAsync()
    $null = Invoke-Rpc 'initialize' @{ clientInfo = @{ name = 'yunshu_chinese_setup'; title = 'Yunshu Chinese Setup'; version = '1.0.0' }; capabilities = @{ experimentalApi = $false } }
    $script:RpcInput.WriteLine('{"method":"initialized"}')
    $script:RpcInput.Flush()
}
function Invoke-Rpc([string]$Method, [hashtable]$Params) {
    $script:RpcId += 1
    $requestId = $script:RpcId
    $script:RpcInput.WriteLine((@{ id = $requestId; method = $Method; params = $Params } | ConvertTo-Json -Depth 60 -Compress))
    $script:RpcInput.Flush()
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($clock.Elapsed.TotalSeconds -lt 25) {
        $read = $script:Rpc.StandardOutput.ReadLineAsync()
        $remaining = [Math]::Max(1, [int](25000 - $clock.ElapsedMilliseconds))
        if (-not $read.Wait($remaining)) { throw 'Codex 配置工具未及时响应。' }
        if ($null -eq $read.Result) { throw 'Codex 配置工具已退出，请更新官方 Codex 后再试。' }
        try { $response = $read.Result | ConvertFrom-Json } catch { continue }
        if (($response.PSObject.Properties.Name -contains 'id') -and [string]$response.id -eq [string]$requestId) {
            if ($response.PSObject.Properties.Name -contains 'error') { throw ('Codex 拒绝配置操作 ' + $Method + '。请检查客户端版本或组织设置；未输出原配置内容。') }
            return $response.result
        }
    }
    throw 'Codex 配置工具响应超时。'
}
function Stop-Rpc {
    if ($script:Rpc) {
        if (-not $script:Rpc.HasExited) {
            try { $script:RpcInput.Close() } catch { }
            if (-not $script:Rpc.WaitForExit(3000)) {
                # Only the private child started by this script; never the desktop app.
                $script:Rpc.Kill()
                $script:Rpc.WaitForExit()
            }
        }
        $script:Rpc.Dispose()
        $script:Rpc = $null
    }
}

function Get-ChineseTargets {
    $package = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Where-Object {
        $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0'
    } | Sort-Object Version -Descending | Select-Object -First 1
    if (-not $package) { throw '未找到官方 Codex 桌面版，请先安装再汉化。' }
    if ([version]$package.Version -lt [version]'26.1201.5006.0') { throw '请先将 Codex 更新到 26.1201.5006.0 或更新版本，再运行汉化。' }
    $manifest = Get-AppxPackageManifest -Package $package.PackageFullName
    $app = @($manifest.Package.Applications.Application | Where-Object { [string]$_.Id -eq 'App' })
    if ($app.Count -ne 1 -or -not $app[0].Executable) { throw '无法确认官方 Codex 程序，请重新安装官方版本。' }
    $mainExe = Join-Path $package.InstallLocation ([string]$app[0].Executable)
    if (-not (Test-Path -LiteralPath $mainExe -PathType Leaf)) { throw 'Codex 程序不完整，请重新安装官方版本。' }
    $cli = @(Get-ChildItem -LiteralPath $package.InstallLocation -Filter 'codex.exe' -File -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\resources\\' })
    if ($cli.Count -ne 1) { throw '无法确认 Codex 配置工具，请更新官方客户端。' }
    return @{ CliExe = $cli[0].FullName; DesktopExe = $mainExe; AppId = ($package.PackageFamilyName + '!App') }
}
function Assert-ChineseDesktopClosed([string]$DesktopExe) {
    $name = [IO.Path]::GetFileNameWithoutExtension($DesktopExe)
    foreach ($process in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
        try { $path = $process.Path } catch { throw '无法确认 Codex 是否已退出，请完全退出 Codex 后重新运行。' }
        if (-not $path) { throw '无法确认 Codex 是否已退出，请完全退出 Codex 后重新运行。' }
        if ([string]::Equals([IO.Path]::GetFullPath($path), [IO.Path]::GetFullPath($DesktopExe), [StringComparison]::OrdinalIgnoreCase)) {
            throw '请先保存工作并完全退出 Codex，再运行此脚本。'
        }
    }
}
function Set-ChineseConfiguration([string]$CliExe, [string]$CodexHome) {
    [IO.Directory]::CreateDirectory($CodexHome) | Out-Null
    $file = Join-Path $CodexHome 'config.toml'
    try {
        Start-Rpc $CliExe $CodexHome
        $before = Invoke-Rpc 'config/read' @{ includeLayers = $true }
        $layers = @($before.layers | Where-Object {
            $_.name.type -eq 'user' -and -not $_.name.profile -and
            [string]::Equals([IO.Path]::GetFullPath($_.name.file), $file, [StringComparison]::OrdinalIgnoreCase)
        })
        if ($layers.Count -ne 1) { throw '无法定位 Codex 用户配置，已停止以保留现有设置。' }
        if ($before.config.desktop.localeOverride -cne 'zh-CN') {
            $write = Invoke-Rpc 'config/batchWrite' @{
                edits = @(@{ keyPath = 'desktop.localeOverride'; value = 'zh-CN'; mergeStrategy = 'replace' })
                filePath = $file; expectedVersion = [string]$layers[0].version; reloadUserConfig = $false
            }
            if ($write.status -ne 'ok') { throw '语言设置被组织策略覆盖，请联系管理员。' }
        }
        $after = Invoke-Rpc 'config/read' @{ includeLayers = $true }
        if ($after.config.desktop.localeOverride -cne 'zh-CN') { throw '简体中文设置未生效，请检查组织策略。' }
        return @{ locale = 'zh-CN'; config_path = $file }
    } finally { Stop-Rpc }
}
if ($LibraryOnly) { return }
$exitCode = 1
try {
    if ($env:OS -ne 'Windows_NT') { throw '此语言设置脚本 仅用于 Windows。' }
    [Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
    [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
    Add-Type -AssemblyName System.Windows.Forms
    $target = Get-ChineseTargets
    Assert-ChineseDesktopClosed $target.DesktopExe
    $codexHome = $env:CODEX_HOME
    if (-not $codexHome) { $codexHome = Join-Path $env:USERPROFILE '.codex' }
    $codexHome = [IO.Path]::GetFullPath($codexHome)
    $null = Set-ChineseConfiguration $target.CliExe $codexHome
    Write-Host '已设置为简体中文，正在打开 Codex。'
    try {
        Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('shell:AppsFolder\' + $target.AppId) | Out-Null
    } catch {
        [Windows.Forms.MessageBox]::Show('简体中文设置已保存，请手动打开 Codex。', 'Codex 汉化', 'OK', 'Information') | Out-Null
    }
    $exitCode = 0
} catch {
    $message = $_.Exception.Message
    $known = @('Codex 程序不完整，请重新安装官方版本。',
        'Codex 配置工具响应超时。',
        'Codex 配置工具已退出，请更新官方 Codex 后再试。',
        'Codex 配置工具未及时响应。',
        '无法启动 Codex 配置工具。',
        '无法定位 Codex 用户配置，已停止以保留现有设置。',
        '无法确认 Codex 是否已退出，请完全退出 Codex 后重新运行。',
        '无法确认 Codex 配置工具，请更新官方客户端。',
        '无法确认官方 Codex 程序，请重新安装官方版本。',
        '未找到官方 Codex 桌面版，请先安装再汉化。',
        '此语言设置脚本 仅用于 Windows。',
        '简体中文设置未生效，请检查组织策略。',
        '语言设置被组织策略覆盖，请联系管理员。',
        '请先保存工作并完全退出 Codex，再运行此脚本。',
        '请先将 Codex 更新到 26.1201.5006.0 或更新版本，再运行汉化。')
    if ($message -cnotin $known) { $message = '汉化未完成，请确认 Codex 已完全退出，或更新官方客户端后重试。原登录和聊天资料未重置。' }
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [Windows.Forms.MessageBox]::Show($message, 'Codex 汉化', 'OK', 'Warning') | Out-Null
    } catch { Write-Host $message }
} finally { Stop-Rpc }
exit $exitCode
