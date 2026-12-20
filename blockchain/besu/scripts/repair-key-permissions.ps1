# Repair existing local Docker validator key ownership without regenerating keys.
$ErrorActionPreference = 'Stop'
$keysPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../keys')).Path
$besuImage = if ($env:BESU_IMAGE) { $env:BESU_IMAGE } else { 'hyperledger/besu:24.12.2' }

foreach ($validatorNumber in 1..4) {
    $keyPath = Join-Path $keysPath "validator$validatorNumber/key"
    if (-not (Test-Path -LiteralPath $keyPath -PathType Leaf)) {
        throw "Missing validator key: $keyPath. No permissions have been changed."
    }
}

# Match the besu user (1000:1000) in the local development image.
$repairCommand = 'set -eu; for n in 1 2 3 4; do chown 1000:1000 /keys/validator$n /keys/validator$n/key; chmod 700 /keys/validator$n; chmod 600 /keys/validator$n/key; done'
& docker run --rm --network none --user 0:0 --entrypoint sh --mount "type=bind,source=$keysPath,target=/keys" $besuImage -c $repairCommand
if ($LASTEXITCODE -ne 0) {
    throw 'Docker could not finish repairing ownership. Check the error above before restarting Besu.'
}

$verifyCommand = 'set -eu; for n in 1 2 3 4; do test -r /keys/validator$n/key || exit 1; echo validator$n: KEY_READABLE; done'
& docker run --rm --network none --user 1000:1000 --entrypoint sh --mount "type=bind,source=$keysPath,target=/keys,readonly" $besuImage -c $verifyCommand
if ($LASTEXITCODE -ne 0) {
    throw 'Keys remain unreadable by Besu. The host filesystem may not support the ownership change.'
}
Write-Host 'All four keys are readable by Besu. Key contents and chain data were not changed.'
