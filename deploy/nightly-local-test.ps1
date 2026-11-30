param(
    [Parameter(Mandatory)][ValidateSet('database','logs')][string]$Job,
    [Parameter(Mandatory)][string]$ProfileRoot,
    [Parameter(Mandatory)][string]$Node,
    [ValidatePattern('^\d{4}-\d{2}-\d{2}$')][string]$Date
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$profilePath = (Resolve-Path -LiteralPath $ProfileRoot).Path
$runtime = Get-Content -Raw -LiteralPath (Join-Path $profilePath 'runtime.private.json') | ConvertFrom-Json
$owner = Get-Content -Raw -LiteralPath (Join-Path $profilePath 'maintenance.private.json') | ConvertFrom-Json
if ($runtime.appConfig.environment -ne 'test' -or $owner.host -ne '127.0.0.1' -or
    $owner.port -ne $runtime.pgPort -or $owner.database -notmatch '^musonoi_[a-z0-9_]+_test$' -or
    $owner.user -eq 'musonoi_app') {
    throw 'This launcher only accepts the local TEST profile and its owner account.'
}

$backup = Join-Path $profilePath 'nightly'
$pgData = (Resolve-Path -LiteralPath $runtime.pgData).Path
if ($pgData -ne (Resolve-Path -LiteralPath (Join-Path $profilePath 'pg-data')).Path -or
    [int]$runtime.pgPort -lt 1 -or [int]$runtime.pgPort -gt 65535) {
    throw 'Unexpected local TEST PostgreSQL directory or port.'
}
$pgCtl = (Resolve-Path -LiteralPath (Join-Path $runtime.postgresBin 'pg_ctl.exe')).Path

# Both jobs can start together after a reboot. Serialize only startup.
$lockPath = Join-Path $backup '.postgres-start.lock'
$lock = $null
$deadline = [DateTime]::UtcNow.AddSeconds(55)
while (!$lock) {
    try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] {
        if (($_.Exception.HResult -band 0xffff) -notin 32,33 -or [DateTime]::UtcNow -ge $deadline) { throw }
        Start-Sleep -Milliseconds 400
    }
}
try {
    & $pgCtl -D $pgData status *> $null
    if ($LASTEXITCODE -eq 3) {
        & $pgCtl -D $pgData -l (Join-Path $profilePath 'postgres.log') -o "-h 127.0.0.1 -p $($runtime.pgPort)" -w -t 45 start
        if ($LASTEXITCODE -ne 0) { throw 'Local TEST PostgreSQL did not start.' }
    } elseif ($LASTEXITCODE -ne 0) { throw 'Local TEST PostgreSQL status is unavailable.' }
    $server = Get-Content -LiteralPath (Join-Path $pgData 'postmaster.pid') -TotalCount 4
    if ($server[3] -ne [string]$runtime.pgPort) { throw 'Local TEST PostgreSQL is using an unexpected port.' }
} finally { $lock.Dispose() }

$userPart = [Uri]::EscapeDataString([string]$owner.user)
$passPart = [Uri]::EscapeDataString([string]$owner.password)
$dbPart = [Uri]::EscapeDataString([string]$owner.database)
$env:APP_ENV = 'test'
$env:DEPLOYMENT_TIER = 'local'
$env:DB_EXPECTED_NAME = $owner.database
$env:DATABASE_OWNER_URL = "postgresql://${userPart}:${passPart}@127.0.0.1:$($owner.port)/$dbPart"
$env:WMS_PG_DUMP = Join-Path $runtime.postgresBin 'pg_dump.exe'
$env:WMS_DATABASE_BACKUP_DIR = Join-Path $backup 'database'
$env:WMS_LOG_BACKUP_DIR = Join-Path $backup 'logs'
$env:WMS_BACKUP_KEY_FILE = Join-Path $backup 'backup.key'

$logInput = $null
$backupArgs = @($Job)
if ($Date) { $backupArgs += @('--date',$Date) }
try {
    if ($Job -eq 'logs') {
        $logInput = Join-Path $backup ('.runtime-log-' + [guid]::NewGuid().ToString('N'))
        $copy = [IO.File]::Open($logInput, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        try {
            foreach ($name in 'local-test.out.log','local-test.err.log') {
                $source = Join-Path $repo ".runtime/$name"
                $stream = [IO.File]::Open($source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)
                try { $stream.CopyTo($copy) } finally { $stream.Dispose() }
                $copy.WriteByte(10)
            }
        } finally { $copy.Dispose() }
        $env:WMS_RUNTIME_LOG_FILE = $logInput
    }
    & $Node (Join-Path $repo 'scripts/nightly-backup.cjs') @backupArgs
    exit $LASTEXITCODE
} finally {
    if ($logInput -and (Test-Path -LiteralPath $logInput -PathType Leaf)) {
        Remove-Item -LiteralPath $logInput
    }
}
