$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location $projectRoot
try {
    python -m PyInstaller --noconfirm --clean packaging/CourseSelect.spec
}
finally {
    Pop-Location
}
