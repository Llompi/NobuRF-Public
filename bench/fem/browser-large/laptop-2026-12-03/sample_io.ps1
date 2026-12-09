# Every 30 s: time, disk read MB/s, disk write MB/s (5 s average), GPU %, GPU MHz, CPU %. Stops when $Out\driver.log says the run ended.
param([string]$Out)
while (-not (Test-Path "$Out\driver.log")) { Start-Sleep 1 }
while (-not (Select-String -Path "$Out\driver.log" -Pattern 'min free physical' -Quiet -ErrorAction SilentlyContinue)) {
  $c = (Get-Counter '\PhysicalDisk(_Total)\Disk Read Bytes/sec', '\PhysicalDisk(_Total)\Disk Write Bytes/sec', '\Processor(_Total)\% Processor Time' -SampleInterval 5).CounterSamples
  $g = nvidia-smi --query-gpu=utilization.gpu,clocks.sm --format=csv,noheader,nounits
  "$(Get-Date -f HH:mm:ss) readMBs $([int]($c[0].CookedValue/1MB)) writeMBs $([int]($c[1].CookedValue/1MB)) cpu $([int]$c[2].CookedValue) gpuPct,MHz $g" | Add-Content "$Out\io.log"
  Start-Sleep 24
}
