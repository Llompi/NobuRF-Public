# One line: free physical KB, free virtual KB, private MB of this run's Edge processes, profile folder MB, working set MB of those Edge processes.
param([string]$ProfileDir)
$o = Get-CimInstance Win32_OperatingSystem
$leaf = Split-Path $ProfileDir -Leaf
$p = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like "*$leaf*" }
$ids = @($p | ForEach-Object { $_.ProcessId })
$all = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $ids -contains $_.ProcessId -or $ids -contains $_.ParentProcessId }
$mb = [int](($all | Measure-Object PrivatePageCount -Sum).Sum / 1MB)
$disk = [int]((Get-ChildItem $ProfileDir -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum / 1MB)
$ws = [int](($all | Measure-Object WorkingSetSize -Sum).Sum / 1MB)
"$($o.FreePhysicalMemory) $($o.FreeVirtualMemory) $mb $disk $ws"
