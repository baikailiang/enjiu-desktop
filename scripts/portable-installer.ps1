param([Parameter(Mandatory=$true)][string]$MakeNsis)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$release = Join-Path $project 'release'
$portable = Join-Path $release 'portable'
$version=(Get-Content -Raw -Encoding utf8 (Join-Path $project 'package.json') | ConvertFrom-Json).version
$installer = Join-Path $release ("Enjiu-Workbench-"+$version+"-x64-Setup.exe")
if (!(Test-Path -LiteralPath (Join-Path $portable 'resources/app/build/main.js'))) { throw 'Portable build missing' }
$lines = [Collections.Generic.List[string]]::new()
@('Unicode true','RequestExecutionLevel user','SetCompressor zlib','Name "恩久工作台"',('OutFile "'+$installer+'"'),'InstallDir "$LOCALAPPDATA\Programs\EnjiuWorkbench"','Page instfiles','UninstPage uninstConfirm','UninstPage instfiles','Section','SetOutPath "$INSTDIR"',('File /r "'+$portable+'\*"'),'WriteUninstaller "$INSTDIR\Uninstall.exe"','CreateShortcut "$SMPROGRAMS\恩久工作台.lnk" "$INSTDIR\Enjiu Workbench.exe"','SectionEnd','Section "Uninstall"','Delete "$SMPROGRAMS\恩久工作台.lnk"') | ForEach-Object { $lines.Add($_) }
Get-ChildItem -LiteralPath $portable -File -Recurse -Force | ForEach-Object { $rel=$_.FullName.Substring($portable.Length+1).Replace('$','$$'); $lines.Add('Delete "$INSTDIR\'+$rel+'"') }
Get-ChildItem -LiteralPath $portable -Directory -Recurse -Force | Sort-Object { $_.FullName.Length } -Descending | ForEach-Object { $rel=$_.FullName.Substring($portable.Length+1).Replace('$','$$');$lines.Add('RMDir "$INSTDIR\'+$rel+'"') }
$lines.Add('Delete "$INSTDIR\Uninstall.exe"')
$lines.Add('RMDir "$INSTDIR"')
$lines.Add('SectionEnd')
$script=Join-Path $release 'portable-installer-x64.nsi'
[IO.File]::WriteAllLines($script,$lines,[Text.UTF8Encoding]::new($true))
& $MakeNsis /V2 $script
if($LASTEXITCODE -ne 0){throw 'NSIS build failed'}
(Get-FileHash -Algorithm SHA256 -LiteralPath $installer).Hash | Set-Content ($installer+'.sha256')

