#!/bin/bash
# Outputs land in results/ and were moved to results_ladder/ afterwards; the skip test reads results/.
cd "$(dirname "$0")"; export LD_LIBRARY_PATH=/opt/oems/lib
while read -r tag args; do
  ls results/${tag}*meta.json >/dev/null 2>&1 && { echo "skip $tag"; continue; }
  echo "start $tag $(date -u +%H:%M)"; /opt/oems/venv/bin/python circuit_openems.py $args > log_$tag.txt 2>&1; echo "done $tag rc=$? $(date -u +%H:%M)"
done <<'J'
pozar-ex5.7-chebyshev_k6 pozar-ex5.7-chebyshev.json --ports trace1:-x:-22.9703,trace5:+x:22.9703 --f-min 1 --f-max 5 --res k6
pozar-ex5.6-binomial_k6 pozar-ex5.6-binomial.json --ports trace1:-x:-22.9723,trace5:+x:22.9723 --f-min 1 --f-max 5 --res k6
J
echo ALLDONE
