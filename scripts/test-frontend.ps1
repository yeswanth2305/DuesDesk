param(
    [ValidateRange(1024, 65535)][int]$ApiPort = 13000,
    [ValidateRange(1024, 65535)][int]$WebPort = 15173
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$node = (Get-Command node.exe).Source
$mongosh = (Get-Command mongosh.exe).Source
$testDatabase = 'duesdesk_browser_' + [guid]::NewGuid().ToString('N')
$env:PORT = $ApiPort
$env:MONGODB_URI = "mongodb://127.0.0.1:27018/${testDatabase}?replicaSet=duesdesk-rs"
$env:MONGODB_REPLICA_SET = 'duesdesk-rs'
$env:API_PROXY_TARGET = "http://127.0.0.1:$ApiPort"
$env:VITE_API_URL = '/api'
$env:SMS_PROVIDER = 'disabled'
$env:SMS_GATEWAY_URL = ''
$env:SMS_GATEWAY_TOKEN = ''
$env:SMS_SENDER = ''
$env:DUESDESK_WEB_URL = "http://127.0.0.1:$WebPort"
$env:JWT_SECRET = & $node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
if ($LASTEXITCODE -ne 0 -or $env:JWT_SECRET -notmatch '^[a-f0-9]{64}$') { throw 'JWT secret generation failed.' }

$apiProcess = $null
$webProcess = $null
$logRoot = Join-Path $root '.mongodb'
New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
$apiLog = Join-Path $logRoot "$testDatabase-api.log"
$apiErr = Join-Path $logRoot "$testDatabase-api-error.log"
$webLog = Join-Path $logRoot "$testDatabase-web.log"
$webErr = Join-Path $logRoot "$testDatabase-web-error.log"
$result = 1

try {
    $apiProcess = Start-Process -FilePath $node -ArgumentList 'src/index.js' -WorkingDirectory (Join-Path $root 'server') -WindowStyle Hidden -PassThru -RedirectStandardOutput $apiLog -RedirectStandardError $apiErr
    $webArguments = @('node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', $WebPort, '--strictPort')
    $webProcess = Start-Process -FilePath $node -ArgumentList $webArguments -WorkingDirectory (Join-Path $root 'client') -WindowStyle Hidden -PassThru -RedirectStandardOutput $webLog -RedirectStandardError $webErr

    $ready = $false
    for ($attempt = 0; $attempt -lt 30 -and -not $ready; $attempt++) {
        if ($apiProcess.HasExited -or $webProcess.HasExited) { throw 'The API or Vite exited during startup.' }
        try {
            $health = Invoke-RestMethod "$env:DUESDESK_WEB_URL/api/health" -TimeoutSec 2
            $ready = $health.status -eq 'ready'
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }

    if (-not $ready -or $apiProcess.HasExited -or $webProcess.HasExited) { throw 'The API did not become ready through the Vite proxy.' }
    Push-Location (Join-Path $root 'client')
    try {
        npm.cmd run test:e2e
        $result = $LASTEXITCODE
    } finally {
        Pop-Location
    }
} finally {
    foreach ($process in @($apiProcess, $webProcess)) {
        if ($process -and -not $process.HasExited) { Stop-Process -InputObject $process }
    }
    if ($result -ne 0) {
        Get-Content -LiteralPath $apiLog,$apiErr,$webLog,$webErr -ErrorAction SilentlyContinue
    }
    & $mongosh $env:MONGODB_URI --quiet --eval 'if (!db.dropDatabase().ok) quit(1);'
    if ($LASTEXITCODE -ne 0) { throw "Could not clean up test database $testDatabase." }
}
exit $result
