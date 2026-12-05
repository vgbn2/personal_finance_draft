node --no-deprecation "$PSScriptRoot/frontend/cli/main.ts" @args
if ($null -ne $LASTEXITCODE) {
    exit $LASTEXITCODE
}
