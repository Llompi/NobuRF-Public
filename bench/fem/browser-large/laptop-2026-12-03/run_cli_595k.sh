#!/bin/bash
# CLI reference for run D (595k, out of core), with free RAM, disk and GPU samples every 30 s in cli-595k/samples.log.
cd "$(dirname "$0")/../nobuRF-femlarge" || exit 1
O=../femlarge-evidence/cli-595k
mkdir -p $O
echo "nobuRF-femlarge $(git rev-parse HEAD)" > $O/cli-595k.log
( while true; do powershell -NoProfile -c '$o=Get-CimInstance Win32_OperatingSystem; $c=(Get-Counter "\PhysicalDisk(_Total)\Disk Read Bytes/sec","\PhysicalDisk(_Total)\Disk Write Bytes/sec" -SampleInterval 5).CounterSamples; $g=nvidia-smi --query-gpu=utilization.gpu,clocks.sm --format=csv,noheader,nounits; "$(Get-Date -f HH:mm:ss) freePhysKB $($o.FreePhysicalMemory) readMBs $([int]($c[0].CookedValue/1MB)) writeMBs $([int]($c[1].CookedValue/1MB)) gpuPct,MHz $g"' >> $O/samples.log; sleep 25; done ) &
S=$!
s=$(date +%s)
npm run -s noburf -- fem examples/patch-5g8.json --gpu --out-of-core 0.75 --max-unknowns 650000 --out $O >> $O/cli-595k.log 2>&1
echo "exit $? wall $(( $(date +%s)-s )) s" >> $O/cli-595k.log
kill $S
