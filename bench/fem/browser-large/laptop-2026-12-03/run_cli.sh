#!/bin/bash
# CLI reference run in the worktree, with RAM samples every 30 s.
cd "$(dirname "$0")/../nobuRF-femlarge" || exit 1
E=../femlarge-evidence
pwd > $E/cli-log.txt; git rev-parse HEAD >> $E/cli-log.txt
( while true; do powershell -NoProfile -c '$o=Get-CimInstance Win32_OperatingSystem; "$(Get-Date -f HH:mm:ss) $($o.FreePhysicalMemory) $($o.FreeVirtualMemory)"' >> $E/cli-ram.log; sleep 30; done ) &
S=$!
s=$(date +%s)
npm run noburf -- fem examples/patch-5g8.json --gpu --float32-factor --out ../femlarge-cli >> $E/cli-log.txt 2>&1
echo "exit $? wall $(( $(date +%s)-s )) s" >> $E/cli-log.txt
kill $S
