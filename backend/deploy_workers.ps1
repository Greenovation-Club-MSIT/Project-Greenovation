param(
    [ValidateSet("both", "test", "prod")]
    [string]$Target = "both",
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot

$DataFiles = @(
    "achievements.json",
    "events.json",
    "gallery.json",
    "magazines.json",
    "members.json",
    "results.json",
    "site_config.json"
)

$Targets = @{
    test = @{ Project = "testenvironmentgcmsit"; Url = "https://testenvironmentgcmsit.pages.dev" }
    prod = @{ Project = "greenovationclubmsit"; Url = "https://greenovationclubmsit.pages.dev" }
}

$TempBundle = Join-Path $env:TEMP ("gcmsit-worker-check-" + [guid]::NewGuid().ToString("N") + ".js")
$DistDataDir = Join-Path $RepoRoot "frontend\dist\data"
$BackupDataDir = Join-Path $RepoRoot "frontend\dist\data.deploy-bak"

try {
    Write-Host "[1/3] Compiling Cloudflare Pages Functions (functions/)..." -ForegroundColor Cyan
    npx --prefix frontend wrangler pages functions build functions --outfile $TempBundle
    if ($LASTEXITCODE -ne 0) { throw "Cloudflare Functions build failed." }

    $DistIndex = Join-Path $RepoRoot "frontend\dist\index.html"
    if (-not $SkipBuild -or -not (Test-Path $DistIndex)) {
        Write-Host "[2/3] Building frontend bundle..." -ForegroundColor Cyan
        npm --prefix frontend run build
        if ($LASTEXITCODE -ne 0) { throw "Frontend build failed." }
    } else {
        Write-Host "[2/3] Skipping frontend build (using existing frontend/dist)." -ForegroundColor DarkGray
    }

    if (Test-Path $DistDataDir) {
        if (Test-Path $BackupDataDir) { Remove-Item $BackupDataDir -Recurse -Force }
        Copy-Item $DistDataDir $BackupDataDir -Recurse -Force
    }

    $Selected = if ($Target -eq "both") { @("test", "prod") } else { @($Target) }

    foreach ($Key in $Selected) {
        $Cfg = $Targets[$Key]
        Write-Host "[3/3] Deploying Worker + bundle to $($Cfg.Project) ($Key)..." -ForegroundColor Green

        if (Test-Path $BackupDataDir) {
            if (Test-Path $DistDataDir) { Remove-Item $DistDataDir -Recurse -Force }
            Copy-Item $BackupDataDir $DistDataDir -Recurse -Force
        }

        # Preserve each environment's live published CMS JSON files so Worker deploys never clobber live data
        $Utf8NoBom = New-Object System.Text.UTF8Encoding $false
        foreach ($File in $DataFiles) {
            $LiveUrl = "$($Cfg.Url)/data/$File"
            $DestFile = Join-Path $DistDataDir $File
            $Fetched = $false
            for ($Attempt = 1; $Attempt -le 2; $Attempt++) {
                try {
                    $Resp = Invoke-WebRequest -UseBasicParsing -Uri $LiveUrl -TimeoutSec 15
                    if ($Resp.StatusCode -eq 200 -and $Resp.RawContentStream) {
                        $Resp.RawContentStream.Position = 0
                        $Reader = New-Object System.IO.StreamReader($Resp.RawContentStream, [System.Text.Encoding]::UTF8)
                        $Text = $Reader.ReadToEnd().TrimStart([char]0xFEFF)
                        if ($Text) {
                            $null = $Text | ConvertFrom-Json
                            [System.IO.File]::WriteAllText($DestFile, $Text, $Utf8NoBom)
                            $Fetched = $true
                            break
                        }
                    }
                } catch {
                    if ($Attempt -lt 2) { Start-Sleep -Milliseconds 400 }
                }
            }
            if (-not $Fetched) {
                if ($Key -eq "prod" -and $File -eq "events.json") {
                    throw "Failed to fetch live $File from $($Cfg.Url); aborting prod deploy to protect live events."
                }
                Write-Warning "Could not fetch live $File from $($Cfg.Url); keeping built copy."
            }
        }

        npx --prefix frontend wrangler pages deploy frontend/dist --project-name="$($Cfg.Project)" --branch=main --commit-dirty=true
        if ($LASTEXITCODE -ne 0) { throw "Wrangler deployment failed for $($Cfg.Project)." }
    }

    Write-Host "Cloudflare Worker deployment complete ($Target)." -ForegroundColor Cyan
} finally {
    if (Test-Path $TempBundle) { Remove-Item $TempBundle -Force -ErrorAction SilentlyContinue }
    if (Test-Path $BackupDataDir) {
        if (Test-Path $DistDataDir) { Remove-Item $DistDataDir -Recurse -Force -ErrorAction SilentlyContinue }
        Move-Item $BackupDataDir $DistDataDir -Force
    }
    Pop-Location
}
