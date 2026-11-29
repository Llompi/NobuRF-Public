#!/bin/bash
# Outputs land in results/ and were moved to results_ladder/ afterwards; the skip test reads results/.
cd "$(dirname "$0")"; export LD_LIBRARY_PATH=/opt/oems/lib
while read -r tag args; do
  ls results/${tag}*meta.json >/dev/null 2>&1 && { echo "skip $tag"; continue; }
  echo "start $tag $(date -u +%H:%M)"; /opt/oems/venv/bin/python circuit_openems.py $args > log_$tag.txt 2>&1; echo "done $tag rc=$? $(date -u +%H:%M)"
done <<'J'
pozar-7.5-branch-line_k4 pozar-7.5-branch-line.json --ports trace2:-x:-8.2482,trace3:+x:8.2482,trace6:+x:8.2482,trace5:-x:-8.2482 --f-min 1 --f-max 5 --res k4
pozar-ex8.6-stepped-lpf_k4 pozar-ex8.6-stepped-lpf.json --ports trace1:-x:-16.9166,trace8:+x:16.9166 --f-min 0.5 --f-max 5 --res k4
pozar-6.3-halfwave-resonator_k4 pozar-6.3-halfwave-resonator.json --ports trace2:-x:-12.2115,trace3:+x:12.2115 --f-min 4 --f-max 5.5 --res k4
pozar-ex5.7-chebyshev_k3 pozar-ex5.7-chebyshev.json --ports trace1:-x:-22.9703,trace5:+x:22.9703 --f-min 1 --f-max 5 --res k3
pozar-ex5.6-binomial_k3 pozar-ex5.6-binomial.json --ports trace1:-x:-22.9723,trace5:+x:22.9723 --f-min 1 --f-max 5 --res k3
J
echo ALLDONE
