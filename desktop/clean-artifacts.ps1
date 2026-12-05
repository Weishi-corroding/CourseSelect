[CmdletBinding(SupportsShouldProcess = $true)]
param()
$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path
$targets = @(
    (Join-Path $PSScriptRoot 'release'),
    (Join-Path $PSScriptRoot 'dist-electron'),
    (Join-Path $PSScriptRoot '.cache'),
    (Join-Path $PSScriptRoot 'dist'),
    (Join-Path $projectRoot 'build'),
    (Join-Path $projectRoot 'dist')
)
foreach ($target in $targets) {
    if (-not (Test-Path -LiteralPath $target)) { continue }
    $resolved = (Resolve-Path -LiteralPath $target).Path
    if (-not $resolved.StartsWith($projectRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Target is outside the project: $resolved"
    }
    $item = Get-Item -LiteralPath $resolved -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Refusing linked directory: $resolved" }
    $linked = Get-ChildItem -LiteralPath $resolved -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | Select-Object -First 1
    if ($linked) { throw "Refusing directory containing links: $resolved" }
    if ($PSCmdlet.ShouldProcess($resolved, 'Remove generated build files and executables')) {
        Remove-Item -LiteralPath $resolved -Recurse
    }
}
foreach ($file in (Get-ChildItem -LiteralPath $PSScriptRoot -Filter 'smoke-*.log' -File)) {
    if ($PSCmdlet.ShouldProcess($file.FullName, 'Remove generated smoke log')) { Remove-Item -LiteralPath $file.FullName }
}
Write-Output 'Build cleanup finished. Account files, course snapshots, .runtime data and source files are preserved.'
