param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Target,
    [Parameter(Position = 1)]
    [string]$RemoteDirectory = 'nexus-server-manager'
)
$ErrorActionPreference = 'Stop'
if ($Target -notmatch '^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$') { throw 'Target must look like user@host or user@IP.' }
if ($RemoteDirectory -notmatch '^[A-Za-z0-9._/-]+$' -or $RemoteDirectory.StartsWith('/') -or $RemoteDirectory.Contains('..')) { throw 'Remote directory must be a simple relative path under the SSH user home.' }
foreach ($Command in @('ssh', 'scp', 'tar')) {
    if (-not (Get-Command $Command -ErrorAction SilentlyContinue)) { throw "$Command is required and must be in PATH." }
}
$Root = $PSScriptRoot
$Archive = Join-Path $env:TEMP "nexus-transfer-$PID.tar.gz"
$RemoteArchive = "nexus-transfer-$PID.tar.gz"
try {
    Write-Host "Creating transfer archive..."
    & tar -czf $Archive --exclude=.git --exclude=node_modules --exclude=.env --exclude=.env.local --exclude=coverage --exclude=release-evidence --exclude=dist -C $Root .
    if ($LASTEXITCODE -ne 0) { throw 'Unable to create the transfer archive.' }
    Write-Host "Copying NEXUS to $Target..."
    Write-Host "The existing Game Manager is not referenced or modified."
    & scp $Archive "${Target}:~/$RemoteArchive"
    if ($LASTEXITCODE -ne 0) { throw 'SCP transfer failed.' }
    $PrepCommand = "mkdir -p ~/$RemoteDirectory && tar -xzf ~/$RemoteArchive -C ~/$RemoteDirectory && rm -f ~/$RemoteArchive && cd ~/$RemoteDirectory && chmod +x install.sh setup-live.sh run.sh publish-github.sh deploy-to-lxc.sh scripts/release-check.sh && command -v docker >/dev/null && docker compose version >/dev/null"
    & ssh $Target $PrepCommand
    if ($LASTEXITCODE -ne 0) { throw 'Remote preparation failed. Check SSH access, Docker, and Docker Compose v2 on the LXC.' }
    Write-Host "Files transferred. Starting the interactive live installer on the Docker LXC..."
    & ssh -t $Target "cd ~/$RemoteDirectory && ./install.sh"
    if ($LASTEXITCODE -ne 0) { throw 'Remote live installation failed. Check the Proxmox URL, API token, ACLs, and TLS certificate on the LXC.' }
    Write-Host 'Deployment and live Proxmox API verification completed.'
    Write-Host 'Open http://<DOCKER-LXC-IP>:8091'
} finally {
    if (Test-Path $Archive) { Remove-Item -Force $Archive }
}
