$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path $PSScriptRoot)
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$null=New-Item -ItemType Directory -Force 'dist'
Add-Type -AssemblyName System.Drawing
$canvas=New-Object Drawing.Bitmap 64,64
$pen=New-Object Drawing.Pen ([Drawing.Color]::White),6
$pen.StartCap=$pen.EndCap=[Drawing.Drawing2D.LineCap]::Round
$g=[Drawing.Graphics]::FromImage($canvas)
$g.SmoothingMode=[Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.FillEllipse([Drawing.Brushes]::RoyalBlue,0,0,63,63)
$g.DrawLine($pen,20,16,34,16)
$g.DrawArc($pen,23,16,22,22,-90,180)
$g.DrawLines($pen,[Drawing.Point[]]@([Drawing.Point]::new(34,38),[Drawing.Point]::new(21,38),[Drawing.Point]::new(21,48)))
$icon=[Drawing.Icon]::FromHandle($canvas.GetHicon())
$out=[IO.File]::Create((Join-Path $PWD 'dist\connect.ico'))
try {$icon.Save($out)} finally {$out.Dispose(); $icon.Dispose();$g.Dispose();$pen.Dispose();$canvas.Dispose()}
$exe=Join-Path $PWD 'dist\Pinbase-Connect-Desktop.exe'
$files=@('connect.mjs','device.mjs','codex-client.mjs','desktop.mjs')
$resources = $files | ForEach-Object { "/resource:$_,$_" }
& $compiler /nologo /target:winexe /codepage:65001 /optimize+ /platform:x64 /win32icon:dist\connect.ico /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "/out:$exe" $resources windows\ConnectDesktop.cs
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
