$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path $PSScriptRoot)
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$null=New-Item -ItemType Directory -Force 'dist'
$exe=Join-Path $PWD 'dist\Pinbase-Connect-Desktop.exe'
$files=@('connect.mjs','device.mjs','codex-client.mjs','desktop.mjs','pairing.mjs','admin.mjs')
$resources = $files | ForEach-Object { "/resource:$_,$_" }
$resources += '/resource:windows\pinbase.ico,pinbase.ico'
$wpf = Join-Path (Split-Path $compiler) 'WPF'
$refs = @('WindowsBase','PresentationCore','PresentationFramework','WindowsFormsIntegration') | ForEach-Object { "/r:$wpf\$_.dll" }
& $compiler /nologo /r:System.Xaml.dll $refs /resource:windows\TrayMenu.xaml,TrayMenu.xaml /resource:windows\wordmark.png,wordmark.png /target:winexe /codepage:65001 /optimize+ /platform:x64 /win32icon:windows\pinbase.ico /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "/out:$exe" $resources windows\ConnectDesktop.cs windows\TrayMenu.cs
if ($LASTEXITCODE) {throw 'Compilation failed'}
$result=Start-Process -FilePath $exe -ArgumentList '--check' -WindowStyle Hidden -Wait -PassThru
if ($result.ExitCode -ne 0) {throw "Desktop check failed ($($result.ExitCode))"}
$version=(Get-Content package.json -Raw |ConvertFrom-Json).version
$zip=Join-Path $PWD "dist\pinbase-connect-desktop-$version.zip"
$include=$files+@('package.json','README.md','README.de.md','pinbase-codex.mjs','pinbase-connect-desktop.service')
Add-Type -AssemblyName System.IO.Compression
$stream=[IO.File]::Create($zip)
$archive=New-Object IO.Compression.ZipArchive($stream,[IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($path in $include) {
    $entry=$archive.CreateEntry($path,[IO.Compression.CompressionLevel]::Optimal)
    $entry.LastWriteTime=[DateTimeOffset]::new(2026,1,1,0,0,0,[TimeSpan]::Zero)
    $writer=$entry.Open()
    $bytes=[Text.Encoding]::UTF8.GetBytes([IO.File]::ReadAllText((Join-Path $PWD $path)).Replace([string][char]13,''))
    try { $writer.Write($bytes,0,$bytes.Length) } finally { $writer.Dispose() }
  }
} finally { $archive.Dispose();$stream.Dispose() }
& npm.cmd pack --ignore-scripts --pack-destination dist --silent
if ($LASTEXITCODE) {throw 'npm pack failed'}
$artifacts=@($exe,$zip,(Join-Path $PWD "dist\pinbase-connect-desktop-$version.tgz"))
$artifacts | ForEach-Object {
  $sha=[Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($_))).Replace('-','').ToLowerInvariant()+'  '+(Split-Path -Leaf $_) }
  finally { $sha.Dispose() }
} | Set-Content -Encoding Ascii 'dist\SHA256SUMS'
Get-Content dist\SHA256SUMS
