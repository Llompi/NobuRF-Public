# Usage: start_run.ps1 <outName> <maxUnknowns> <timeoutMinutes>: starts the Edge run and the disk/GPU sampler, detached.
param([string]$Name, [string]$Max, [string]$Minutes)
$e = $PSScriptRoot
New-Item -ItemType Directory "$e\$Name" | Out-Null
$p = Start-Process node -ArgumentList 'run_browser_ooc.cjs', $Name, $Max, $Minutes -WorkingDirectory $e -WindowStyle Hidden -PassThru
$s = Start-Process powershell -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$e\sample_io.ps1`" -Out `"$e\$Name`"" -WindowStyle Hidden -PassThru -RedirectStandardError "$e\io-err.txt" -RedirectStandardOutput "$e\io-out.txt"
"run $($p.Id) sampler $($s.Id)"
