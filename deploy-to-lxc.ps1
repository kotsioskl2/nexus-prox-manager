param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Target,
    [Parameter(Position = 1)]
    [string]$RemoteDirectory = '/opt/nexus'
)
$ErrorActionPreference = 'Stop'
if ($Target -notmatch '^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$') { throw 'Target must look like user@host or user@IP.' }
if ($RemoteDirectory.StartsWith('/')) {
    if ($RemoteDirectory -eq '/' -or $RemoteDirectory -notmatch '^/[A-Za-z0-9._/-]+$' -or $RemoteDirectory -match '(^|/)\.\.?(/|$)') {
        throw 'Remote directory must be a safe absolute path (not / and no . or .. segments) or a relative path under the SSH user home.'
    }
    $RemoteDisplay = $RemoteDirectory
    $RemotePathExpr = "'$RemoteDirectory'"
} else {
    if ($RemoteDirectory -notmatch '^[A-Za-z0-9._/-]+$' -or $RemoteDirectory -match '(^|/)\.\.?(/|$)') {
        throw 'Remote directory must be a safe absolute path or a simple relative path under the SSH user home.'
    }
    $RemoteDisplay = "~/$RemoteDirectory"
    $RemotePathExpr = "`"`$HOME/$RemoteDirectory`""
}
foreach ($Command in @('ssh', 'scp', 'tar')) {
    if (-not (Get-Command $Command -ErrorAction SilentlyContinue)) { throw "$Command is required and must be in PATH." }
}
$Root = $PSScriptRoot
$Archive = Join-Path $env:TEMP "nexus-transfer-$PID.tar.gz"
$RemoteArchive = "nexus-transfer-$PID.tar.gz"
$Uploaded = $false
try {
    $ExcludeArgs = @(
        '--exclude=.git',
        '--exclude=node_modules',
        '--exclude=web/node_modules',
        '--exclude=web/dist',
        '--exclude=.env',
        '--exclude=coverage',
        '--exclude=release-evidence',
        '--exclude=dist',
        '--exclude=*.pem',
        '--exclude=*.crt',
        '--exclude=*.key'
    )
    Get-ChildItem -Path $Root -Force -Recurse -File | Where-Object {
        $_.FullName -notmatch '[\\/](\.git|node_modules)[\\/]' -and
        $_.Name -like '.env.*' -and
        $_.Name -ne '.env.example'
    } | ForEach-Object {
        $Rel = $_.FullName.Substring($Root.Length).TrimStart('\', '/').Replace('\', '/')
        $ExcludeArgs += "--exclude=$Rel"
    }
    Write-Host "Creating transfer archive..."
    & tar -czf $Archive @ExcludeArgs -C $Root .
    if ($LASTEXITCODE -ne 0) { throw 'Unable to create the transfer archive.' }
    Write-Host "Copying NEXUS to ${Target}:${RemoteDisplay}..."
    Write-Host "The existing Game Manager is not referenced or modified."
    & scp $Archive "${Target}:~/$RemoteArchive"
    if ($LASTEXITCODE -ne 0) { throw 'SCP transfer failed.' }
    $Uploaded = $true
    $PrepCommand = "mkdir -p $RemotePathExpr && tar -xzf ~/$RemoteArchive -C $RemotePathExpr && rm -f ~/$RemoteArchive && cd $RemotePathExpr && chmod +x install.sh setup-live.sh run.sh quick-install.sh publish-github.sh deploy-to-lxc.sh scripts/release-check.sh && command -v docker >/dev/null && docker compose version >/dev/null"
    & ssh $Target $PrepCommand
    if ($LASTEXITCODE -ne 0) { throw 'Remote preparation failed. Check SSH access, Docker, and Docker Compose v2 on the LXC.' }
    $Uploaded = $false
    $CheckModeCmd = "cd $RemotePathExpr && if [ -f .env ]; then sed -n 's/\r$//; s/^[[:space:]]*APP_MODE=//p' .env | tail -n 1; fi"
    $RemoteMode = (& ssh $Target $CheckModeCmd | Out-String).Trim().Trim('"').Trim("'")
    if ($LASTEXITCODE -eq 0 -and $RemoteMode -eq 'live') {
        Write-Host "Existing live configuration detected on remote host. Running ./run.sh start..."
        & ssh $Target "cd $RemotePathExpr && ./run.sh start"
        if ($LASTEXITCODE -ne 0) { throw 'Remote rebuild/start failed. Inspect logs with ./run.sh logs on the LXC.' }
    } else {
        Write-Host "Files transferred. Starting the interactive live installer on the Docker LXC..."
        & ssh -t $Target "cd $RemotePathExpr && ./install.sh"
        if ($LASTEXITCODE -ne 0) { throw 'Remote live installation failed. Check the Proxmox URL, API token, ACLs, and TLS certificate on the LXC.' }
    }
    Write-Host 'Deployment completed.'
    Write-Host 'Open http://<DOCKER-LXC-IP>:8091'
} finally {
    if ($Uploaded) {
        try { & ssh $Target "rm -f ~/$RemoteArchive" 2>$null } catch { }
    }
    if (Test-Path $Archive) { Remove-Item -Force $Archive }
}
