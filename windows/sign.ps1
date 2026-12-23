function Assert-PinbaseSignature([string]$Path) {
    $result=Get-AuthenticodeSignature -LiteralPath $Path
    if($result.Status -ne 'Valid' -or !$result.TimeStamperCertificate -or !$result.SignerCertificate -or
       $result.SignerCertificate.Thumbprint -ne $env:PINBASE_SIGNER_THUMBPRINT) {
        throw 'Missing or invalid Pinbase Authenticode signature or timestamp'
    }
}
function Set-PinbaseSignature([string]$Path) {
    if($env:PINBASE_SIGNER_THUMBPRINT -notmatch '^[0-9A-Fa-f]{40}$') {
        throw 'Select the trusted code signing certificate in the Windows user store first'
    }
    $tool=(Get-Command signtool.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    & $tool sign /sha1 $env:PINBASE_SIGNER_THUMBPRINT /fd SHA256 /tr 'http://timestamp.digicert.com' /td SHA256 $Path
    if($LASTEXITCODE){throw 'Code signing failed'}
    & $tool verify /pa /tw $Path
    if($LASTEXITCODE){throw 'Signature verification failed'}
    Assert-PinbaseSignature $Path
}
