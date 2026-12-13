$ErrorActionPreference = 'Stop'
$port = 27018
$setName = 'duesdesk-rs'
$dataPath = Join-Path (Split-Path $PSScriptRoot -Parent) '.mongodb'
$mongod = (Get-Command mongod.exe -ErrorAction Stop).Source
$mongosh = (Get-Command mongosh.exe -ErrorAction Stop).Source
$directUri = "mongodb://127.0.0.1:${port}/admin?directConnection=true&serverSelectionTimeoutMS=1000"
$probe = 'const h = db.hello(); print(JSON.stringify({setName:h.setName ?? null, primary:h.isWritablePrimary, uninitialized:h.isreplicaset === true}));'

function Get-MongoStatus {
    $ErrorActionPreference = 'Continue'
    $output = & $mongosh $directUri --quiet --eval $probe 2>$null
    if ($LASTEXITCODE -eq 0) {
        $output | ConvertFrom-Json
    }
}

$status = Get-MongoStatus
if (-not $status) {
    New-Item -ItemType Directory -Force -Path $dataPath | Out-Null
    $arguments = "--replSet $setName --bind_ip 127.0.0.1 --port $port --dbpath `"$dataPath`" --logpath `"$dataPath\mongod.log`" --logappend"
    Start-Process -FilePath $mongod -ArgumentList $arguments -WindowStyle Hidden
    for ($attempt = 0; $attempt -lt 15 -and -not $status; $attempt++) {
        Start-Sleep -Milliseconds 500
        $status = Get-MongoStatus
    }
}
if (-not $status) {
    throw "MongoDB did not start on port $port. See $dataPath\mongod.log."
}
if ($status.uninitialized) {
    $init = "const result = rs.initiate({_id:'$setName',members:[{_id:0,host:'localhost:${port}'}]}); if (!result.ok && result.codeName !== 'AlreadyInitialized') quit(1);"
    & $mongosh $directUri --quiet --eval $init
    if ($LASTEXITCODE -ne 0) {
        throw 'MongoDB replica set initialization failed.'
    }
}
for ($attempt = 0; $attempt -lt 15; $attempt++) {
    $status = Get-MongoStatus
    if ($status.setName -eq $setName -and $status.primary) {
        Write-Output "MongoDB replica set $setName is PRIMARY on 127.0.0.1:$port."
        exit 0
    }
    if ($status -and -not $status.uninitialized -and $status.setName -ne $setName) {
        throw "Port $port belongs to a different MongoDB instance."
    }
    Start-Sleep -Milliseconds 500
}
throw "MongoDB did not elect a primary. See $dataPath\mongod.log."
