param([string]$Config = (Join-Path $PSScriptRoot '..\local-model.json'))
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $Config)) {
    throw 'Create local-model.json from local-model.example.json and set the paths to the training environment, base model, and training data.'
}
$settings = Get-Content -LiteralPath $Config -Raw -Encoding utf8 | ConvertFrom-Json
if (!$settings.python -or !(Test-Path -LiteralPath $settings.python)) {
    throw 'Set python in local-model.json to the Python executable in the QLoRA virtual environment.'
}
& $settings.python -u (Join-Path $PSScriptRoot '..\server\local_model\serve.py') --config $Config
if ($LASTEXITCODE -ne 0) { throw "Local model server exited with code $LASTEXITCODE" }
