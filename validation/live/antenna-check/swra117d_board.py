"""Canonical board for docs/research/live-enclosure/ANTENNA-SOLVE-CHECK.md.

SWRA117D meandered IFA (copper as KiCad's Texas_SWRA117D_2.4GHz_Right, which matches TI's table of sizes)
on a plain two-layer board: ground on both layers below the antenna, stitched, fed like Live feeds a footprint."""
import argparse, json, math
ap = argparse.ArgumentParser()
ap.add_argument('--out', required=True)
ap.add_argument('--h', type=float, default=1.6)
ap.add_argument('--eps', type=float, default=4.4)
ap.add_argument('--tand', type=float, default=0.02)
ap.add_argument('--lg', type=float, default=30.0, help='ground length below antenna (mm)')
ap.add_argument('--wg', type=float, default=30.0, help='board/ground width (mm)')
ap.add_argument('--cell', type=float, default=0.3, help='uniform: max cell; graded: largest cell')
ap.add_argument('--graded', type=float, default=0, help='graded edge cell (mm); 0 = uniform')
ap.add_argument('--dcells', type=int, default=6)
ap.add_argument('--conformal', type=int, default=1)
ap.add_argument('--air', type=float, default=12.3, help='air margin mm')
ap.add_argument('--feed', default='pad', help='pad: port at pad 1 over bottom ground; line: 50 ohm-ish microstrip of --fl mm, port at its end')
ap.add_argument('--fl', type=float, default=5.0)
ap.add_argument('--via_rows', default='', help='keep only stitching via rows at these y (mm), comma separated; empty = all')
ap.add_argument('--decay', type=float, default=40)
ap.add_argument('--fmin', type=float, default=1.464)
ap.add_argument('--fmax', type=float, default=3.416)
ap.add_argument('--stack', default='2l', help='2l: two layers on --h; ti4: TI reference four layers 0.25/0.5/0.25 mm')
a = ap.parse_args()
ant = [(2.45,-2.51),(4.45,-2.51),(4.45,-5.15),(7.15,-5.15),(7.15,-2.51),(9.15,-2.51),(9.15,-5.15),(11.85,-5.15),(11.85,-0.71),(11.35,-0.71),(11.35,-4.65),(9.65,-4.65),(9.65,-2.01),(6.65,-2.01),(6.65,-4.65),(4.95,-4.65),(4.95,-2.01),(1.95,-2.01),(1.95,-4.65),(0.25,-4.65),(0.25,0.25),(-0.25,0.25),(-0.25,-4.65),(-1.65,-4.65),(-1.65,0.25),(-2.55,0.25),(-2.55,-5.15),(2.45,-5.15)]
mm = lambda v: f'{round(v,4)} mm'
P = lambda pts: [[mm(x), mm(y)] for x, y in pts]
rect = lambda x0,y0,x1,y1: [(x0,y0),(x1,y0),(x1,y1),(x0,y1)]
xc = 4.65; X0, X1 = xc - a.wg/2, xc + a.wg/2; Y0, Y1 = -6.0, a.lg
top = [{'id':'antenna','op':'add','polygon':P(ant)}]
bot = []
if a.feed == 'pad':
    top += [{'id':'gnd','op':'add','polygon':P(rect(X0,0.25,X1,Y1))}, {'id':'slot','op':'cut','polygon':P(rect(-0.75,0.25,0.75,0.75))},
            {'id':'antenna2','op':'add','polygon':P(ant)}, {'id':'shortjoin','op':'add','polygon':P(rect(-2.55,0.0,-1.65,0.6))}]
    bot += [{'id':'bgnd','op':'add','polygon':P(rect(X0,-0.6,X1,Y1))}]
    port = (0.0, 0.0)
else:  # microstrip-in-CPW feed of length fl into the ground, port at its far end
    fl = a.fl
    top += [{'id':'gnd','op':'add','polygon':P(rect(X0,0.25,X1,Y1))}, {'id':'slot','op':'cut','polygon':P(rect(-0.75,0.25,0.75,fl+1.8))},
            {'id':'antenna2','op':'add','polygon':P(ant)}, {'id':'shortjoin','op':'add','polygon':P(rect(-2.55,0.0,-1.65,0.6))}, {'id':'feedline','op':'add','polygon':P(rect(-0.25,0.0,0.25,fl))}]
    bot += [{'id':'bgnd','op':'add','polygon':P(rect(X0,0.25,X1,Y1))}]
    port = (0.0, fl)
vias = []
k = 0
xs = [x for x in [-9.1,-7.9,-6.8,-5.7,-4.6,-3.6,-1.2,1.2,3.45,5.8,8.15,10.5,12.8,13.9,15.0,16.1,17.2,18.3] if X0 + 0.4 < x < X1 - 0.4]
y = 1.5
while y < Y1 - 0.5:
    for x in xs:
        if not (-1.5 < x < 1.5 and y < (a.fl + 2.5 if a.feed != 'pad' else 1.0)):
            k += 1; vias.append({'id':f'st{k}','x':mm(x),'y':mm(y),'drill':mm(0.3),'between':['bottom','top']})
    y += 2.5
if a.via_rows:
    keep = {mm(float(v)) for v in a.via_rows.split(',')}
    vias = [v for v in vias if v['y'] in keep]
pml = {'type':'pml','cells':8}
if a.graded:
    cell = a.cell
    mesh = {'cell': mm(cell), 'air_margin_cells': {k2: math.ceil(a.air/cell) for k2 in ['xy','below','above']},
            'graded': {'edge_cell': mm(a.graded), 'dielectric_cells': a.dcells, 'max_growth': 1.3}}
else:
    cell = a.h / math.ceil(a.h / a.cell)
    n = math.ceil(a.air / cell)
    mesh = {'cell': mm(cell), 'air_margin_cells': {'xy': n, 'below': n, 'above': n}}
if a.conformal: mesh['conformal'] = True
proj = {'noburf_project':1,'name':'swra117d-ref','variables':{},'materials':{'sub':{'eps_r':a.eps,'tan_delta':a.tand}},
  'stackup':[{'type':'copper','name':'bottom','material':'pec'},{'type':'dielectric','name':'core','material':'sub','thickness':mm(a.h)},{'type':'copper','name':'top','material':'pec'}],
  'board':{'outline':P(rect(X0,Y0,X1,Y1))},'geometry':{'bottom':bot,'top':top},
  'ports':[{'id':'feed','x':mm(port[0]),'y':mm(port[1]),'between':['bottom','top'],'reference_impedance_ohm':50}],
  'vias':vias,'boundaries':{f:pml for f in ['x_min','x_max','y_min','y_max','z_min','z_max']},'mesh':mesh,
  'analysis':{'f_min_ghz':a.fmin,'f_max_ghz':a.fmax,'n_freq':201,'loss_reference_ghz':2.44,'stop':{'energy_decay_db':a.decay,'max_steps':60000}},
  'outputs':{'zin_at_ghz':[2.44]}}
if a.stack == 'ti4':
    proj['stackup'] = [{'type':'copper','name':'bottom','material':'pec'},{'type':'dielectric','name':'d34','material':'sub','thickness':mm(0.25)},
        {'type':'copper','name':'l3','material':'pec'},{'type':'dielectric','name':'d23','material':'sub','thickness':mm(0.5)},
        {'type':'copper','name':'l2','material':'pec'},{'type':'dielectric','name':'d12','material':'sub','thickness':mm(0.25)},{'type':'copper','name':'top','material':'pec'}]
    g = proj['geometry']['bottom']
    proj['geometry']['l2'] = [dict(s, id='l2'+s['id']) for s in g]; proj['geometry']['l3'] = [dict(s, id='l3'+s['id']) for s in g]
    proj['ports'][0]['between'] = ['l2','top']
if a.stack == '3l':
    proj['stackup'] = [{'type':'copper','name':'bottom','material':'pec'},{'type':'dielectric','name':'d23','material':'sub','thickness':mm(a.h-0.25)},
        {'type':'copper','name':'l2','material':'pec'},{'type':'dielectric','name':'d12','material':'sub','thickness':mm(0.25)},{'type':'copper','name':'top','material':'pec'}]
    g = proj['geometry']['bottom']
    proj['geometry']['l2'] = [dict(s, id='l2'+s['id']) for s in g]
    proj['ports'][0]['between'] = ['l2','top']
json.dump(proj, open(a.out,'w'), indent=1)
