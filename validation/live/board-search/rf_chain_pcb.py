# Walk a .kicad_pcb (plain or .gz) from an antenna footprint's feed pad through two-pad parts, reading Value fields.
#   python3 -I validation/live/board-search/rf_chain_pcb.py <board.kicad_pcb[.gz]> <antenna ref>
import sys, gzip, re
from collections import defaultdict
p = sys.argv[1]; ant = sys.argv[2]
txt = (gzip.open(p, 'rt') if p.endswith('.gz') else open(p)).read()
def footprints(s):
    out = []; i = 0
    while True:
        m = re.compile(r'\((footprint|module) ').search(s, i); j = m.start() if m else -1
        if j < 0: return out
        d = 0; k = j
        while True:
            c = s[k]
            if c == '(': d += 1
            elif c == ')':
                d -= 1
                if d == 0: break
            elif c == '"':
                k += 1
                while s[k] != '"': k += 2 if s[k] == '\\' else 1
            k += 1
        out.append(s[j:k+1]); i = k + 1
fps = {}
for fp in footprints(txt):
    ref = re.search(r'\((?:property "Reference"|fp_text reference) "?([^"\s)]+)', fp)
    val = re.search(r'\((?:property "Value"|fp_text value) "?([^"\n)]*)"?', fp)
    name = re.match(r'\((?:footprint|module) "?([^"\s]+)', fp).group(1)
    pads = []
    for pad in re.finditer(r'\(pad "?([^"\s]*)"? ', fp):
        seg = fp[pad.start(): fp.find('(pad ', pad.end()) if fp.find('(pad ', pad.end()) > 0 else len(fp)]
        n = re.search(r'\(net \d+ "?([^")]*)"?\)', seg)
        pads.append((pad.group(1), n.group(1) if n else None))
    if ref: fps[ref.group(1)] = (name, val.group(1).strip() if val else None, pads)
net_parts = defaultdict(set)
for r, (_, _, pads) in fps.items():
    for pn, n in pads:
        if n: net_parts[n].add(r)
print(ant, fps[ant])
nets = {n for _, n in fps[ant][2] if n and 'GND' not in n.upper()}
seen = {ant}; done = set()
while nets:
    n = nets.pop(); done.add(n)
    print('net', n, sorted(net_parts[n]))
    for r in sorted(net_parts[n] - seen):
        seen.add(r); name, val, pads = fps[r]
        pn = {x for _, x in pads if x}
        print(f'  {r} {name} value={val!r} nets={sorted(pn)}')
        if len(pn) == 2 and len(pads) <= 3: nets |= {x for x in pn if x not in done and 'GND' not in x.upper()}
