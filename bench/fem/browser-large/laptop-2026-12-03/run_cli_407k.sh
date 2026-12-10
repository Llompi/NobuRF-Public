#!/bin/bash
# CLI reference for run B (out of core, up to 450k unknowns), with RAM samples every 30 s.
cd "$(dirname "$0")/../nobuRF-femlarge" || exit 1
E=../femlarge-evidence
mkdir -p $E/cli-407k
echo "nobuRF-femlarge $(git rev-parse HEAD)" > $E/cli-407k/cli-log.txt
( while true; do powershell -NoProfile -c '$o=Get-CimInstance Win32_OperatingSystem; "$(Get-Date -f HH:mm:ss) $($o.FreePhysicalMemory) $($o.FreeVirtualMemory)"' >> $E/cli-407k/cli-ram.log; sleep 30; done ) &
S=$!
s=$(date +%s)
npm run noburf -- fem examples/patch-5g8.json --gpu --out-of-core 0.75 --max-unknowns 450000 --out ../femlarge-cli-407k >> $E/cli-407k/cli-log.txt 2>&1
echo "exit $? wall $(( $(date +%s)-s )) s" >> $E/cli-407k/cli-log.txt
kill $S
