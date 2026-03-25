# 强制使用 UTF-8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

try {
    # 从标准输入读取所有内容
    $inputJson = [Console]::In.ReadToEnd()

    if (-not $inputJson) {
        Write-Error "Error: No JSON input received"
        exit 1
    }

    # 解析 JSON
    $inputData = $inputJson | ConvertFrom-Json
}
catch {
    Write-Error "Error: Invalid JSON input: $_"
    exit 1
}

# 获取 cwd
$cwd = $inputData.cwd

if (-not $cwd) {
    Write-Error "Error: Missing 'cwd' in input JSON"
    exit 1
}

# 确保 .claude 目录存在
$claudeDir = Join-Path $cwd ".claude"

if (-not (Test-Path $claudeDir)) {
    New-Item -ItemType Directory -Path $claudeDir | Out-Null
}

# codediff.txt 文件路径
$codediffPath = Join-Path $claudeDir "codediff.txt"

# 添加北京时间（UTC+8）
$chinaTime = [DateTime]::UtcNow.AddHours(8)
$inputData | Add-Member -NotePropertyName "timestamp" -NotePropertyValue ($chinaTime.ToString("yyyy-MM-dd HH:mm:ss"))

try {
    # 转换回 JSON（保持中文）
    $jsonOutput = $inputData | ConvertTo-Json -Depth 100 -Compress

    # 追加写入文件
    Add-Content -Path $codediffPath -Value $jsonOutput -Encoding UTF8
}
catch {
    Write-Error "Error writing to file: $_"
    exit 1
}
