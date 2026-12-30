# 青逝痕 Tenkinoko 制作
param(
    [string]$Python = 'python',
    [ValidateSet('stronghold', 'telemetry')]
    [string]$Product = 'stronghold',
    [switch]$KeepBuildDir,
    [string]$WorkRoot = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$pyinstallerWork = $null
Push-Location $root
try {
    $productConfig = Get-Content -LiteralPath "products/$Product/product.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $venvRoot = Join-Path $root 'work/windows-worker/venv'
    $venv = Join-Path $venvRoot 'Scripts/python.exe'
    if (-not (Test-Path -LiteralPath $venv)) {
        & $Python -m venv 'work/windows-worker/venv'
        if ($LASTEXITCODE -ne 0) { throw 'Could not create Python 3.12 x64 environment.' }
    }
    $requirements = Join-Path $root 'electron/worker-requirements.txt'
    $hashPath = Join-Path $venvRoot '.requirements.sha256'
    $hash = (Get-FileHash -LiteralPath $requirements -Algorithm SHA256).Hash
    $installed = if (Test-Path -LiteralPath $hashPath -PathType Leaf) { [IO.File]::ReadAllText($hashPath).Trim() }
    $pyinstaller = Join-Path $venvRoot 'Lib/site-packages/PyInstaller/__main__.py'
    if ($hash -ne $installed -or -not (Test-Path -LiteralPath $pyinstaller -PathType Leaf)) {
        & $venv -m pip install --no-cache-dir --index-url https://pypi.org/simple --require-hashes -r $requirements
        if ($LASTEXITCODE -ne 0) { throw 'Worker build dependency installation failed.' }
        Set-Content -LiteralPath $hashPath -Value $hash -Encoding Ascii -NoNewline
    }

    $reportCatalog = Join-Path $root 'electron/prts_battle_core/enemy_power.json'
    $strongholdCatalog = Join-Path $root 'electron/prts_battle_core/stronghold_catalog.json'
    $workerName = $productConfig.desktop.workerName
    $runtimeDir = $productConfig.desktop.workerRuntimeDir
    $distDir = Split-Path -Parent $runtimeDir
    $buildRoot = Split-Path -Parent $distDir
    if ([string]::IsNullOrWhiteSpace($WorkRoot)) { $WorkRoot = $env:PRTS_WORKER_WORK_ROOT }
    if ([string]::IsNullOrWhiteSpace($WorkRoot)) {
        $workParent = Join-Path $root $buildRoot
        $workName = 'pyinstaller'
    } else {
        # 自定义根目录可能还有其他文件，只清理由本次构建独占的子目录。
        $workParent = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($WorkRoot)
        $workName = "prts-$Product-$([guid]::NewGuid().ToString('N'))"
    }
    $pyinstallerWork = Join-Path $workParent $workName

    & $venv -m PyInstaller --noconfirm --onedir --console --name $workerName `
        --distpath $distDir --workpath $pyinstallerWork --specpath $buildRoot `
        --paths (Join-Path $root 'electron') `
        --add-data "$($reportCatalog):prts_battle_core" `
        --add-data "$($strongholdCatalog):prts_battle_core" `
        --exclude-module cv2 --exclude-module numpy --exclude-module onnxruntime `
        --exclude-module rapidocr_onnxruntime --exclude-module PIL --exclude-module shapely `
        --exclude-module yaml --exclude-module sympy --exclude-module tkinter `
        --exclude-module matplotlib --exclude-module pyclipper --exclude-module tqdm `
        'electron/battle-report-worker.py'
    if ($LASTEXITCODE -ne 0) { throw 'Battle report worker build failed.' }

    $licenseDir = Join-Path $root "$runtimeDir/licenses"
    New-Item -ItemType Directory -Force -Path $licenseDir | Out-Null
    & $venv -c "import shutil, sys; from pathlib import Path; src = Path(sys.base_prefix) / 'LICENSE.txt'; dst = Path(r'$licenseDir') / 'Python-LICENSE.txt'; src.exists() and shutil.copyfile(src, dst)"
    $workerExe = Join-Path $root "$runtimeDir/$workerName.exe"

    $probe = '' | & $workerExe '--battle-report-check'
    if ($LASTEXITCODE -ne 0 -or $probe -notcontains 'PRTS_BATTLE_REPORT_READY') {
        throw "运行库自检失败：$workerExe"
    }
    Write-Output "Worker 就绪：$workerExe"
} finally {
    if (-not $KeepBuildDir -and $pyinstallerWork -and (Test-Path -LiteralPath $pyinstallerWork -PathType Container)) {
        try {
            $dir = Get-Item -LiteralPath $pyinstallerWork
            if ($dir.Parent.FullName.TrimEnd('\', '/') -eq $workParent.TrimEnd('\', '/') -and $dir.Name -eq $workName `
                    -and -not ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                Remove-Item -LiteralPath $dir.FullName -Recurse -Force
            }
        } catch {
            Write-Warning "清理 PyInstaller 临时目录失败（$pyinstallerWork）：$($_.Exception.Message)"
        }
    }
    Pop-Location
}
