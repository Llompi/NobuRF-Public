# Open an Eagle .brd with KiCad's own Eagle importer, fill every zone with KiCad's zone filler, save as .kicad_pcb.
# Run headless, the importer leaves Eagle layers it has no KiCad layer for (logos, user layers) unassigned, which
# KiCad can't save; those drawings go to Cmts.User and are counted. Copper, outline and pads all map.
# KiCad's importer also drops lines drawn on Eagle's tRestrict and bRestrict (41, 42) as drawings, so the zone filler
# would pour ground where the maker keeps it out, such as over a printed antenna. They go back in as keepouts.
# python3 -I eagle_to_kicad.py in.brd out.kicad_pcb
import sys, faulthandler, math, re, xml.etree.ElementTree as ET, pcbnew
faulthandler.enable()
src, dst = sys.argv[1], sys.argv[2]
RESTRICT = {'41': pcbnew.F_Cu, '42': pcbnew.B_Cu}
OTHER_SIDE = {'41': '42', '42': '41'}
# Eagle splits a pour along a restrict line of no width at all; KiCad needs an area, so such a line gets this width, mm.
HAIRLINE_MM = 0.002

def restrict_lines(eagle):
    """Every line on tRestrict or bRestrict, in Eagle board mm: (Eagle layer, x1, y1, x2, y2, width)."""
    def lines_in(shapes, place, mirrored):
        for shape in shapes:
            if shape.get('layer') not in RESTRICT: continue
            if shape.tag != 'wire' or shape.get('curve'): sys.exit(f'{src}: a {shape.tag} on a restrict layer, which this converter does not carry over yet')
            layer = OTHER_SIDE[shape.get('layer')] if mirrored else shape.get('layer')
            ends = [place(float(shape.get('x' + n)), float(shape.get('y' + n))) for n in '12']
            yield (layer, *ends[0], *ends[1], float(shape.get('width')))
    board = eagle.find('drawing/board')
    yield from lines_in(board.find('plain'), lambda x, y: (x, y), False)
    packages = {(lib.get('name'), lib.get('urn'), pkg.get('name')): pkg for lib in board.iter('library') for pkg in lib.iter('package')}
    for element in board.find('elements'):
        turn = re.fullmatch(r'S?(M?)R([\d.]+)', element.get('rot') or 'R0')
        mirrored, angle = bool(turn[1]), math.radians(float(turn[2]))
        def place(x, y, x0=float(element.get('x')), y0=float(element.get('y'))):
            across, up = x * math.cos(angle) - y * math.sin(angle), x * math.sin(angle) + y * math.cos(angle)
            return x0 + (-across if mirrored else across), y0 + up
        yield from lines_in(packages[(element.get('library'), element.get('library_urn'), element.get('package'))], place, mirrored)

def keepout(board, layer, x1, y1, x2, y2, width):
    """No copper pour within the line's own width, as Eagle reads it."""
    half, length = max(width, HAIRLINE_MM) / 2, math.hypot(x2 - x1, y2 - y1)
    ux, uy = (x2 - x1) / length * half, (y2 - y1) / length * half
    zone = pcbnew.ZONE(board)
    zone.SetIsRuleArea(True)
    zone.SetDoNotAllowCopperPour(True)
    for allowed in (zone.SetDoNotAllowTracks, zone.SetDoNotAllowVias, zone.SetDoNotAllowPads, zone.SetDoNotAllowFootprints): allowed(False)
    zone.SetLayer(RESTRICT[layer])
    corners = [(x1 - ux - uy, y1 - uy + ux), (x2 + ux - uy, y2 + uy + ux), (x2 + ux + uy, y2 + uy - ux), (x1 - ux + uy, y1 - uy - ux)]
    zone.Outline().NewOutline()
    for x, y in corners: zone.Outline().Append(pcbnew.FromMM(x), pcbnew.FromMM(-y))
    board.Add(zone)

board = pcbnew.IO_MGR.Load(pcbnew.IO_MGR.EAGLE, src)
dropped = 0
fps = list(board.GetFootprints())
for d in list(board.GetDrawings()):
    if d.GetLayer() < 0: d.SetLayer(pcbnew.Cmts_User); dropped += 1
for fp in fps:
    for g in list(fp.GraphicalItems()):
        if g.GetLayer() < 0: g.SetLayer(pcbnew.Cmts_User); dropped += 1
    for t in (fp.Reference(), fp.Value()):
        if t.GetLayer() < 0: t.SetLayer(pcbnew.F_Fab)
    for p in fp.Pads():
        if p.GetLayer() < 0: print('pad on undefined layer', fp.GetReference(), p.GetNumber())
eagle = ET.parse(src).getroot()
for element in eagle.find('drawing/board/elements'):
    at = board.FindFootprintByReference(element.get('name')).GetPosition()
    if math.hypot(at.x / 1e6 - float(element.get('x')), at.y / 1e6 + float(element.get('y'))) > 0.001: sys.exit(f"{src}: KiCad moved {element.get('name')}, so Eagle's restrict lines can't be placed")
kept_out = list(restrict_lines(eagle))
for line in kept_out: keepout(board, *line)
pcbnew.IO_MGR.Save(pcbnew.IO_MGR.KICAD_SEXP, dst, board)   # save once, reload from KiCad's own format, then fill
board = pcbnew.LoadBoard(dst)
board.BuildConnectivity()
zones = board.Zones()
pcbnew.ZONE_FILLER(board).Fill(zones)
board.Save(dst)
print(src, '->', dst, 'moved to Cmts.User', dropped, 'restrict lines kept', len(kept_out), 'zones', len(zones), 'copper layers', board.GetCopperLayerCount(), 'thickness', board.GetDesignSettings().GetBoardThickness() / 1e6, flush=True)
