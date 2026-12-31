$ErrorActionPreference = 'Stop'
$Owner = if ($env:GITHUB_OWNER) { $env:GITHUB_OWNER } else { 'kotsioskl2' }
$Repo = if ($env:GITHUB_REPO) { $env:GITHUB_REPO } else { 'nexus-prox-manager' }
$FullName = "$Owner/$Repo"

foreach ($Command in @('git', 'gh')) {
    if (-not (Get-Command $Command -ErrorAction SilentlyContinue)) { throw "$Command is required and must be in PATH." }
}
& gh auth status *> $null
if ($LASTEXITCODE -ne 0) { throw 'Sign in first with: gh auth login' }
Set-Location $PSScriptRoot
if (-not (Test-Path '.git')) { & git init -b main; if ($LASTEXITCODE -ne 0) { throw 'git init failed.' } }
& git add -A
if ($LASTEXITCODE -ne 0) { throw 'git add failed.' }
& git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    & git -c user.name='NEXUS Publisher' -c user.email='nexus-publisher@users.noreply.github.com' commit -m 'Initial NEXUS Server Manager release'
    if ($LASTEXITCODE -ne 0) { throw 'git commit failed.' }
}
& gh repo view $FullName *> $null
if ($LASTEXITCODE -eq 0) {
    $Remote = "https://github.com/$FullName.git"
    & git remote get-url origin *> $null
    if ($LASTEXITCODE -eq 0) { & git remote set-url origin $Remote } else { & git remote add origin $Remote }
    if ($LASTEXITCODE -ne 0) { throw 'Unable to configure the origin remote.' }
    & git push -u origin main
    if ($LASTEXITCODE -ne 0) { throw 'git push failed.' }
} else {
    & gh repo create $FullName --private --source=. --remote=origin --push
    if ($LASTEXITCODE -ne 0) { throw 'GitHub repository creation/push failed.' }
}
Write-Host "Published: https://github.com/$FullName"
