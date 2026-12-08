param(
  [Parameter(Mandatory)][ValidateSet('windows', 'macos')][string]$Platform,
  [switch]$TestUpdate
)
$ErrorActionPreference = 'Stop'
$config = Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json
$out = Join-Path $env:RUNNER_TEMP "pochta-updater-$Platform"
New-Item -ItemType Directory -Path $out | Out-Null
$overlay = Join-Path $out 'tauri.overlay.json'
$patch = @{ bundle = @{ createUpdaterArtifacts = $true } }
$targets = if ($Platform -eq 'windows') { @('--bundles','nsis') } else { @('--bundles','app,dmg','--target','universal-apple-darwin') }
$bundle = if ($Platform -eq 'windows') { 'src-tauri/target/release/bundle' } else { 'src-tauri/target/universal-apple-darwin/release/bundle' }
function Get-KeyId([string]$value) {
  $lines = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($value)) -split '\r?\n'
  $data = [Convert]::FromBase64String($lines[1])
  # Minisign's binary record starts with a two-byte algorithm and an eight-byte key ID.
  [BitConverter]::ToString($data, 2, 8)
}
function Get-MatchingSignature([string]$path, [string]$publicKey, [string]$version) {
  $signature = (Get-Content -Raw -LiteralPath $path).Trim()
  if ((Get-KeyId $signature) -ne (Get-KeyId $publicKey)) { throw 'Updater signing key does not match the configured public key' }
  $comment = ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($signature)) -split '\r?\n')[2]
  if (!$comment.StartsWith('trusted comment: ') -or !$comment.EndsWith("`tversion:$version")) { throw 'Updater signature does not identify the expected version' }
  $signature
}
$build = {
  $patch | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $overlay -Encoding utf8
  npm run tauri build -- @targets --config $overlay
  if ($LASTEXITCODE -ne 0) { throw 'Tauri build failed' }
}
if (-not $TestUpdate) {
  if (-not $config.plugins.updater.pubkey -or -not $env:TAURI_SIGNING_PRIVATE_KEY) {
    throw 'Commit the production updater public key and set the TAURI_SIGNING_PRIVATE_KEY GitHub Actions secret'
  }
  & $build
  $pattern = if ($Platform -eq 'windows') { 'nsis/*-setup.exe.sig' } else { 'macos/*.app.tar.gz.sig' }
  $signatures = @(Get-ChildItem -Path (Join-Path $bundle $pattern) -File)
  if ($signatures.Count -ne 1) { throw 'Expected exactly one updater signature' }
  $null = Get-MatchingSignature $signatures[0].FullName $config.plugins.updater.pubkey $config.version
  exit
}

$key = Join-Path $out 'qa.key'
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [guid]::NewGuid().ToString('N')
npm run tauri signer generate -- --ci -w $key -p $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD *> $null
if ($LASTEXITCODE -ne 0) { throw 'Could not create temporary updater signing key' }
$env:TAURI_SIGNING_PRIVATE_KEY = $key
$patch.identifier = 'com.morfius.mail.updateqa'
$patch.productName = 'Pochta Updater QA'
$patch.plugins = @{ updater = @{
  pubkey = (Get-Content -LiteralPath "$key.pub" -Raw).Trim()
  endpoints = @('https://localhost:18443/latest.json')
}}
$fixture = Join-Path $out 'fixture'
New-Item -ItemType Directory -Path $fixture | Out-Null
$from = '0.2.1'
$to = '0.2.2'
try {
  foreach ($version in @($from, $to)) {
    $patch.version = $version
    $patch.bundle.createUpdaterArtifacts = ($version -eq $to)
    & $build
    $installer = if ($Platform -eq 'windows') { "nsis/Pochta Updater QA_${version}_x64-setup.exe" } else { "dmg/Pochta Updater QA_${version}_universal.dmg" }
    Copy-Item -LiteralPath (Join-Path $bundle $installer) -Destination $fixture
  }
  $source = if ($Platform -eq 'windows') { Join-Path $bundle $installer } else { Join-Path $bundle 'macos/Pochta Updater QA.app.tar.gz' }
  $file = if ($Platform -eq 'windows') { 'update.exe' } else { 'update.app.tar.gz' }
  Copy-Item -LiteralPath $source -Destination (Join-Path $fixture $file)
  $signature = Get-MatchingSignature "$source.sig" $patch.plugins.updater.pubkey $to
  $entry = @{ url = "https://localhost:18443/$file"; signature = $signature }
  $platforms = if ($Platform -eq 'windows') { @{ 'windows-x86_64' = $entry } } else { @{ 'darwin-x86_64' = $entry; 'darwin-aarch64' = $entry } }
  @{ version = $to; notes = 'Тестовое обновление Почты'; platforms = $platforms } |
    ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $fixture 'latest.json') -Encoding utf8
  Copy-Item .github/scripts/serve-update.mjs, .github/scripts/create-update-certificate.mjs -Destination $fixture
} finally {
  Remove-Item -LiteralPath $key, "$key.pub" -ErrorAction SilentlyContinue
  Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
}
