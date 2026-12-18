# Build/rebuild an offline payload in a NEW directory; never update a running judge or base image.
param([Parameter(Mandatory)][string]$Wheelhouse,[Parameter(Mandatory)][string]$PythonArchive,[Parameter(Mandatory)][string]$KotlinArchive,[Parameter(Mandatory)][string]$Jdk25Archive,[Parameter(Mandatory)][string]$Jdk21Archive,[Parameter(Mandatory)][string]$JunitArchive,[Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
if(Test-Path -LiteralPath $Destination){throw 'Use a new staging destination.'}
$lock=Get-Content -Raw "$PSScriptRoot/runtime-lock.json" | ConvertFrom-Json
foreach($pair in @(@($PythonArchive,$lock.python.sha256),@($KotlinArchive,$lock.kotlin.sha256),@($Jdk25Archive,$lock.jdk25.sha256),@($Jdk21Archive,$lock.jdk21.sha256),@($JunitArchive,$lock.junit.sha256))){
 if((Get-FileHash -LiteralPath $pair[0]).Hash -ne $pair[1]){throw 'Runtime archive checksum mismatch'}
}
New-Item -ItemType Directory -Path $Destination | Out-Null
Expand-Archive -LiteralPath $PythonArchive -DestinationPath "$Destination/python"
Expand-Archive -LiteralPath $KotlinArchive -DestinationPath $Destination
Copy-Item -LiteralPath $JunitArchive -Destination "$Destination/junit.jar"
Expand-Archive -LiteralPath $Jdk21Archive -DestinationPath "$Destination/java21-payload"
$home21=@(Get-ChildItem "$Destination/java21-payload" -Directory)
if($home21.Count -ne 1){throw "Unexpected JDK21 archive layout"}
Move-Item -LiteralPath $home21[0].FullName -Destination "$Destination/jdk21"
Expand-Archive -LiteralPath $Jdk25Archive -DestinationPath "$Destination/java-payload"
$home25=@(Get-ChildItem "$Destination/java-payload" -Directory)
if($home25.Count -ne 1){throw "Unexpected JDK archive layout"}
Move-Item -LiteralPath $home25[0].FullName -Destination "$Destination/jdk25"
@('python315.zip','.','Lib/site-packages','import site') | Set-Content -Encoding ascii "$Destination/python/python315._pth"
py -3 -m pip --isolated install --no-index --only-binary=:all: --no-compile --no-deps --require-hashes --platform win_amd64 --implementation cp --abi cp315 --python-version 3.15 --find-links $Wheelhouse --target "$Destination/python/Lib/site-packages" -r "$PSScriptRoot/requirements-cp315-win64.lock"
if($LASTEXITCODE){throw 'Offline wheel install failed'}
Copy-Item -LiteralPath "$PSScriptRoot/smoke-python.py" -Destination "$Destination/smoke-python.py"
& "$Destination/python/python.exe" -I "$Destination/smoke-python.py"
if($LASTEXITCODE){throw 'Offline Python smoke failed'}
& "$Destination/kotlinc/bin/kotlinc.bat" -version
if($LASTEXITCODE){throw 'Kotlin smoke failed'}
