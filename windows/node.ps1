function Get-Sha256([string]$Path) {
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Assert-NodeProgram([string]$Path,[string]$Sha256) {
    if($Sha256 -notmatch '^[0-9a-f]{64}$'){throw 'Give the SHA-256 of node.exe as 64 hexadecimal digits'}
    if(!(Test-Path -LiteralPath $Path -PathType Leaf)){throw "Missing Node.js program: $Path"}
    if((Get-Sha256 $Path) -ne $Sha256){throw 'node.exe does not match its SHA-256'}
    $signature=Get-AuthenticodeSignature -LiteralPath $Path
    if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=OpenJS Foundation(,|$)') {
        throw 'node.exe is not signed by the OpenJS Foundation'
    }
    # The PE header names the machine: 0x8664 is x64.
    $stream=[IO.File]::OpenRead($Path)
    try {
        $reader=New-Object IO.BinaryReader($stream)
        $stream.Position=0x3c
        $stream.Position=$reader.ReadInt32()+4
        if($reader.ReadUInt16() -ne 0x8664){throw 'node.exe is not a program for x64'}
    } finally { $stream.Dispose() }
}
# Puts node.exe and its license into $Target and returns the version.
# A release takes both from the folder of the official ZIP and checks them against windows\node.json.
# A trial takes any node.exe whose SHA-256 is given. It has no license text and must not be handed out.
function Copy-PinbaseNode([string]$Folder,[string]$TrialExe,[string]$TrialSha256,[string]$Target) {
    if($TrialExe) {
        $source=$TrialExe
        Assert-NodeProgram $source $TrialSha256.ToLowerInvariant()
        $expected=$null
    } else {
        $pin=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'node.json') | ConvertFrom-Json
        if($pin.version -notmatch '^\d+\.\d+\.\d+$' -or $pin.exeSha256 -notmatch '^[0-9a-f]{64}$' -or $pin.licenseSha256 -notmatch '^[0-9a-f]{64}$') {
            throw 'Set the Node.js version and both SHA-256 values in windows\node.json first'
        }
        if(!$Folder){throw "Give the folder of the official Node.js $($pin.version) ZIP for x64 with -NodeFolder"}
        $source=Join-Path $Folder 'node.exe'
        $license=Join-Path $Folder 'LICENSE'
        Assert-NodeProgram $source $pin.exeSha256
        if(!(Test-Path -LiteralPath $license -PathType Leaf) -or (Get-Sha256 $license) -ne $pin.licenseSha256) {
            throw 'The license text of Node.js is missing or does not match its SHA-256'
        }
        $expected=$pin.version
    }
    $version=(Get-Item -LiteralPath $source).VersionInfo.FileVersion
    if($version -notmatch '^\d+\.\d+\.\d+$' -or [int]$version.Split('.')[0] -lt 22){throw 'Node.js 22 or later is required'}
    if($expected -and $version -ne $expected){throw "node.exe is version $version, expected $expected"}
    $null=New-Item -ItemType Directory -Force $Target
    Copy-Item -LiteralPath $source -Destination (Join-Path $Target 'node.exe') -Force
    $text=Join-Path $Target 'LICENSE.txt'
    if($TrialExe){'Trial build without the license text of Node.js. Do not hand it out.' | Set-Content -Encoding Ascii $text}
    else{Copy-Item -LiteralPath $license -Destination $text -Force}
    $version
}
