# -NodeFolder  Folder of the official Node.js ZIP for the installer, checked against windows\node.json
# -WebViewFolder Folder of the unpacked Microsoft.Web.WebView2 package, checked against windows\webview2.json.
#              Without it the window of the chats only shows a note, for trying out the rest
# -WithoutNode Small installer without Node.js, which versions up to 1.9.2 can load as an update
# -TrialNodeExe and -TrialNodeSha256 build with any node.exe, only for trying it out
param([switch]$Unsigned,[string]$NodeFolder,[string]$WebViewFolder,[switch]$WithoutNode,[string]$TrialNodeExe,[string]$TrialNodeSha256)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'sign.ps1')
. (Join-Path $PSScriptRoot 'node.ps1')
. (Join-Path $PSScriptRoot 'webview2.ps1')
$trial=[bool]$TrialNodeExe
if($trial -and !$Unsigned){throw 'A trial build with another node.exe is never signed. Use -Unsigned'}
if(@($WithoutNode,$NodeFolder,$trial | Where-Object {$_}).Count -gt 1){throw 'Choose one of -NodeFolder, -WithoutNode and -TrialNodeExe'}
if(!$WebViewFolder -and !$Unsigned){throw 'A build without WebView2 must not be published. Give the folder of the package with -WebViewFolder'}
Set-Location -LiteralPath (Split-Path $PSScriptRoot)
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$null=New-Item -ItemType Directory -Force 'dist'
$exe=Join-Path $PWD 'dist\Pinbase-Connect-Desktop.exe'
$version=(Get-Content package.json -Raw |ConvertFrom-Json).version
if($version -notmatch '^\d+\.\d+\.\d+$'){throw 'Expected a stable version'}
if(-not (Select-String -Quiet -SimpleMatch "const desktopVersion = '$version'" -Path device.mjs)){throw 'Device version does not match package.json'}
$wix=$env:WIX_BIN
if(!$wix -or !(Test-Path -LiteralPath (Join-Path $wix 'candle.exe'))){throw 'Set WIX_BIN to the WiX 3.14.1 binaries directory'}
# The list of finished files is written last. An older one must not vouch for this build.
if(Test-Path 'dist\SHA256SUMS'){Remove-Item 'dist\SHA256SUMS'}
$nodeVersion=''
if(!$WithoutNode){$nodeVersion=Copy-PinbaseNode $NodeFolder $TrialNodeExe $TrialNodeSha256 (Join-Path $PWD 'dist\node')}
$null=New-Item -ItemType Directory -Force 'dist\app'
$app=Join-Path $PWD 'dist\app\Pinbase Agent Connector.exe'
$webView=@()
if($WebViewFolder) {
  # The tests need the same files next to them.
  $programs=Copy-PinbaseWebView $WebViewFolder (Join-Path $PWD 'dist\app')
  $programs | ForEach-Object { Copy-Item -LiteralPath "dist\app\$_" -Destination 'dist' -Force }
  $webView=@('/define:WEBVIEW')+@($programs | Where-Object { $_ -ne 'WebView2Loader.dll' } | ForEach-Object { "/r:dist\app\$_" })
}
"[assembly: System.Reflection.AssemblyVersion(""$version.0"")]" | Set-Content -Encoding Ascii 'dist\Version.cs'
$files=@('connect.mjs','activity.mjs','command-kind.mjs','device.mjs','pinbase.mjs','task-channel.mjs','chat-calls.mjs','chat-states.mjs','process-tree.mjs','agents.mjs','agent-states.mjs','agent-access.mjs','access-helper.mjs','claude-run.mjs','codex-client.mjs','desktop.mjs','claude-setup.mjs','claude-access.mjs','pinbase-claude-link.mjs','pairing.mjs','admin.mjs','mcp-setup.mjs','mcp-bridge.mjs','hooks.mjs','hook-file.mjs','hook-orders.mjs','hook-rules.mjs','hook-guard.mjs','hook-runs.mjs','hook-foreign.mjs','hook-kept.mjs','hook-compare.mjs')
$resources = $files | ForEach-Object { "/resource:$_,$_" }
# The chats and their local agent: every file below chat and local-agent but the tests, named chat/... and local-agent/... The list is too long for a command line.
$chat=@(Get-ChildItem -LiteralPath 'chat','local-agent' -Recurse -File | ForEach-Object { $_.FullName.Substring($PWD.Path.Length+1).Replace('\','/') } |
  Where-Object { $_ -notlike '*.test.mjs' -and $_ -notlike 'chat/test/*' -and $_ -notin 'chat/PLAN.md','local-agent/fake-ollama.mjs' } | Sort-Object)
$chat | ForEach-Object { '/resource:"{0}","{0}"' -f $_ } | Set-Content -Encoding Ascii 'dist\chat.rsp'
$wpf = Join-Path (Split-Path $compiler) 'WPF'
$refs = @('WindowsBase','PresentationCore','PresentationFramework','WindowsFormsIntegration') | ForEach-Object { "/r:$wpf\$_.dll" }
$framework=Split-Path $compiler
$notificationRefs=@('System.Runtime','System.Runtime.WindowsRuntime','System.Runtime.InteropServices.WindowsRuntime') | ForEach-Object { "/r:$framework\$_.dll" }
$notificationRefs+=@('Windows.UI','Windows.Data','Windows.Foundation') | ForEach-Object { "/r:$env:WINDIR\System32\WinMetadata\$_.winmd" }
$sources=@('ConnectDesktop','ConnectDialog','Agents','AgentsDialog','FolderDialog','FoldersDialog','Ui','McpDialog','HooksDialog','HookDialog','TrayMenu','Autostart','Job',
  'ConnectorUpdate','NotificationPreferences','NotificationMenu','WindowsNotifications','ChatHost','ChatFrame','ChatPage','FolderPicker') | ForEach-Object { "windows\$_.cs" }
$parts=@('/nologo','/codepage:65001','/platform:x64','/r:System.Xaml.dll','/r:System.Net.Http.dll','/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.Web.Extensions.dll')+$refs+$notificationRefs+$webView+
  @('/resource:windows\TrayMenu.xaml,TrayMenu.xaml','/resource:windows\wordmark.png,wordmark.png','dist\Version.cs')+$sources
& $compiler /target:winexe /optimize+ /win32icon:windows\pinbase.ico "/out:$app" $resources '@dist\chat.rsp' $parts
if ($LASTEXITCODE) {throw 'Compilation failed'}
if($Unsigned){Write-Warning 'Building without a signature. Smart App Control blocks these files.'}
if(!$Unsigned){Set-PinbaseSignature $app}
$result=Start-Process -FilePath $app -ArgumentList '--check' -WindowStyle Hidden -Wait -PassThru
if ($result.ExitCode -ne 0) {throw "Desktop check failed ($($result.ExitCode))"}
& $compiler /nologo /target:exe /codepage:65001 /platform:x64 /r:System.Xaml.dll $refs $notificationRefs /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /out:dist\ApprovalTests.exe windows\ApprovalTests.cs windows\AutostartTests.cs windows\FolderTests.cs windows\JobTests.cs windows\NotificationTests.cs
if($LASTEXITCODE){throw 'Approval test compilation failed'}
$testNode=if($WithoutNode){(Get-Command node.exe -CommandType Application | Select-Object -First 1).Source}else{Join-Path $PWD 'dist\node\node.exe'}
& .\dist\ApprovalTests.exe $app $testNode
if($LASTEXITCODE){throw 'Approval checks failed'}
# The chat window with a page and a core that stand in for the real ones, on a desktop that nobody sees
& $compiler /target:exe /define:TESTS /main:Pinbase.ChatTests /out:dist\ChatTests.exe $parts windows\Setup.cs windows\ChatTests.cs windows\AutostartTests.cs
if($LASTEXITCODE){throw 'Chat test compilation failed'}
& .\dist\ChatTests.exe $app $testNode
if($LASTEXITCODE){throw 'Chat checks failed'}
if($WebViewFolder) {
  # The real page in WebView2 with the real core, whose agent only pretends
  & $compiler /target:exe /define:TESTS /main:Pinbase.ChatTests.PageTests /out:dist\PageTests.exe "@dist\chat.rsp" $parts windows\Setup.cs windows\ChatTests.cs windows\AutostartTests.cs windows\PageTests.cs
  if($LASTEXITCODE){throw 'Page test compilation failed'}
  & .\dist\PageTests.exe $app $testNode
  if($LASTEXITCODE){throw 'Page checks failed'}
}
& (Join-Path $wix 'candle.exe') -nologo -arch x64 "-dVersion=$version" "-dNode=$(if($WithoutNode){'no'}else{'yes'})" "-dNodeVersion=$nodeVersion" "-dWebView=$(if($WebViewFolder){'yes'}else{'no'})" -out dist\Connector.wixobj windows\Connector.wxs
if($LASTEXITCODE){throw 'Windows Installer compilation failed'}
# ICE91 flags per-user paths in machine-wide packages. This package is per-user only.
& (Join-Path $wix 'light.exe') -nologo -sice:ICE91 -out dist\Connector.msi dist\Connector.wixobj
if($LASTEXITCODE){throw 'Windows Installer linking failed'}
if(!$Unsigned){Set-PinbaseSignature (Join-Path $PWD 'dist\Connector.msi')}
& $compiler /nologo /target:winexe /codepage:65001 /optimize+ /platform:x64 /win32icon:windows\pinbase.ico /r:System.Windows.Forms.dll $(if(!$WithoutNode){'/define:NODE'}) $(if($WebViewFolder){'/define:WEBVIEW'}) /resource:dist\Connector.msi,Connector.msi "/out:$exe" dist\Version.cs windows\Setup.cs
if($LASTEXITCODE){throw 'Setup compilation failed'}
if(!$Unsigned){Set-PinbaseSignature $exe}
$result=Start-Process -FilePath $exe -ArgumentList '--check' -WindowStyle Hidden -Wait -PassThru
if ($result.ExitCode -ne 0) {throw "Setup check failed ($($result.ExitCode))"}
& $compiler /nologo /target:exe /codepage:65001 /platform:x64 /r:System.Net.Http.dll /r:System.Web.Extensions.dll /out:dist\UpdateTests.exe windows\ConnectorUpdate.cs windows\UpdateTests.cs
if($LASTEXITCODE){throw 'Update test compilation failed'}
& .\dist\UpdateTests.exe $exe
if($LASTEXITCODE){throw 'Update checks failed'}
if($WithoutNode -and (Get-Item $exe).Length -gt 16MB){throw 'Versions up to 1.9.2 load at most 16 MB'}
$zip=Join-Path $PWD "dist\pinbase-connect-desktop-$version.zip"
$include=$files+@('LICENSE','package.json','README.md','README.de.md','pinbase-codex.mjs','pinbase-connect-desktop.service')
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
if(!$Unsigned){foreach($file in @($app,(Join-Path $PWD 'dist\Connector.msi'),$exe)) { Assert-PinbaseSignature $file }}
$artifacts=@($exe,$zip,(Join-Path $PWD "dist\pinbase-connect-desktop-$version.tgz"))
if($trial -or !$WebViewFolder){'Trial build. Do not publish.';return}
$artifacts | ForEach-Object {
  $sha=[Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($_))).Replace('-','').ToLowerInvariant()+'  '+(Split-Path -Leaf $_) }
  finally { $sha.Dispose() }
} | Set-Content -Encoding Ascii 'dist\SHA256SUMS'
Get-Content dist\SHA256SUMS
