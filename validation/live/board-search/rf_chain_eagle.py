# Walk an Eagle schematic from the antenna part through two-pin passives to the chip.
import sys, xml.etree.ElementTree as ET
from collections import defaultdict
sch = ET.parse(sys.argv[1]).getroot()
ant = sys.argv[2]
parts = {p.get('name'): (p.get('deviceset'), p.get('device'), p.get('value'), p.get('library')) for p in sch.iter('part')}
attrs = defaultdict(dict)
for p in sch.iter('part'):
    for a in p.iter('attribute'): attrs[p.get('name')][a.get('name')] = a.get('value')
nets = defaultdict(set)
for net in sch.iter('net'):
    for pr in net.iter('pinref'):
        nets[net.get('name')].add((pr.get('part'), pr.get('pin')))
part_nets = defaultdict(set)
for n, prs in nets.items():
    for part, pin in prs: part_nets[part].add((n, pin))
def show(part):
    print(f"  {part}: {parts.get(part)} attrs={attrs.get(part)} nets={sorted(part_nets[part])}")
print("antenna"); show(ant)
seen = {ant}; frontier = [n for n, _ in part_nets[ant]]
seen_nets = set()
while frontier:
    n = frontier.pop()
    if n in seen_nets: continue
    seen_nets.add(n)
    print(f"net {n}: {sorted(nets[n])}")
    if n.upper() in ('GND',): continue
    for part, pin in nets[n]:
        if part in seen: continue
        seen.add(part); show(part)
        if len(part_nets[part]) == 2:
            frontier += [m for m, _ in part_nets[part] if m not in seen_nets]
