param(
  [string]$Distro = "Ubuntu",
  # Optional registry namespace, e.g. a Docker Hub user. When set, both images are
  # tagged <namespace>/scruhuge-web:latest and .../scruhuge-collector:latest and pushed.
  [string]$PushNamespace = ""
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$outRoot = $root
if ((Split-Path -Leaf $root) -eq "code" -and (Test-Path (Join-Path (Split-Path -Parent $root) "notes"))) {
  $outRoot = Split-Path -Parent $root
}
Set-Location $root
if ($PushNamespace) { $env:PUSH = "1"; $env:PUSH_NAMESPACE = $PushNamespace }
wsl -d $Distro -u root --exec bash docker/build-image-wsl.sh
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "Saved $outRoot\releases\scruhuge-web-linux-amd64.tar and $outRoot\releases\scruhuge-collector-linux-amd64.tar"
