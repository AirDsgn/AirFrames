# Only used by the two Windows CI runners. Never install into an end-user profile.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This installation step is limited to temporary GitHub-hosted Windows runners.'
}

function Test-AirFramesWebViewRuntime {
    foreach ($root in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) {
        if ($root -and (Test-Path (Join-Path $root 'Microsoft\EdgeWebView\Application\*\msedgewebview2.exe'))) {
            return $true
        }
    }
    return $false
}

if (!(Test-AirFramesWebViewRuntime)) {
    $setup = Join-Path $env:RUNNER_TEMP 'MicrosoftEdgeWebview2Setup.exe'
    Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $setup
    $sig = Get-AuthenticodeSignature $setup
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Microsoft Corporation') {
        throw 'Could not authenticate the WebView2 installer.'
    }
    $install = Start-Process $setup -ArgumentList '/silent','/install' -PassThru -Wait
    if ($install.ExitCode -ne 0 -and !(Test-AirFramesWebViewRuntime)) {
        throw "WebView2 installation failed (exit $($install.ExitCode))."
    }
}
