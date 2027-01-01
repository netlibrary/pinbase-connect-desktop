# Puts the three files of WebView2 and its license texts into $Target and returns the names of the programs.
# They come from the folder of the official package and are checked against windows\webview2.json.
function Copy-PinbaseWebView([string]$Folder,[string]$Target) {
    $pin=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'webview2.json') | ConvertFrom-Json
    $null=New-Item -ItemType Directory -Force $Target
    foreach($group in 'programs','licenses') {
        foreach($file in $pin.$group.PSObject.Properties) {
            $source=Join-Path $Folder $file.Name.Replace('/','\')
            if(!(Test-Path -LiteralPath $source -PathType Leaf)){throw "Missing file of WebView2 $($pin.version): $source"}
            if($file.Value -notmatch '^[0-9a-f]{64}$' -or (Get-Sha256 $source) -ne $file.Value){throw "$($file.Name) does not match its SHA-256"}
            $name=Split-Path -Leaf $source
            if($group -eq 'programs') {
                $signature=Get-AuthenticodeSignature -LiteralPath $source
                if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') {
                    throw "$name is not signed by Microsoft"
                }
                $name
            } else { $name=$name.Replace('.txt','-WebView2.txt') }
            Copy-Item -LiteralPath $source -Destination (Join-Path $Target $name) -Force
        }
    }
}
