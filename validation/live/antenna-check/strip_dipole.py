"""Center-fed strip dipole for docs/research/live-enclosure/ANTENNA-SOLVE-CHECK.md: arms on two copper layers one cell
apart in air, joined at the center by the lumped port.  python3 strip_dipole.py <length mm> <width mm> <cell mm> <out.json>"""
import json, math, sys
L, w, cell, out = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
gap = cell  # the two arms sit one cell apart in z, joined at the center by the port column
mm = lambda v: f'{round(v,4)} mm'
R = lambda x0,y0,x1,y1: [[mm(x0),mm(y0)],[mm(x1),mm(y0)],[mm(x1),mm(y1)],[mm(x0),mm(y1)]]
ov = 2.0 * cell
n = math.ceil(12.3 / cell)
pml = {'type':'pml','cells':8}
p = {'noburf_project':1,'name':'strip-dipole','variables':{},'materials':{},
 'stackup':[{'type':'copper','name':'bottom','material':'pec'},{'type':'dielectric','name':'gap','material':'air','thickness':mm(gap)},{'type':'copper','name':'top','material':'pec'}],
 'board':{'outline':R(-L/2-1,-2,L/2+1,2)},
 'geometry':{'top':[{'id':'armA','op':'add','polygon':R(-ov,-w/2,L/2,w/2)}],'bottom':[{'id':'armB','op':'add','polygon':R(-L/2,-w/2,ov,w/2)}]},
 'ports':[{'id':'feed','x':mm(0),'y':mm(0),'between':['bottom','top'],'reference_impedance_ohm':50}],
 'boundaries':{f:pml for f in ['x_min','x_max','y_min','y_max','z_min','z_max']},
 'mesh':{'cell':mm(cell),'air_margin_cells':{'xy':n,'below':n,'above':n},'conformal':True},
 'analysis':{'f_min_ghz':1.8,'f_max_ghz':3.2,'n_freq':141,'loss_reference_ghz':2.5,'stop':{'energy_decay_db':50,'max_steps':60000}},
 'outputs':{'zin_at_ghz':[2.5]}}
json.dump(p, open(out,'w'), indent=1)
