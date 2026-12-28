"""TI SWRA117D copper in air as thin wires (NEC2 method of moments): strip w -> wire radius w/4; ground plane as a wire grid."""
import sys, numpy as np, PyNEC
WG, LG, step = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3])
mm = 1e-3
# centre-line nodes. x along the edge, y>0 into the ground, ground edge at y=0.25 (as the KiCad footprint draws it)
E = 0.25
arm = [(-2.1,-4.9),(0,-4.9),(2.2,-4.9),(2.2,-2.26),(4.7,-2.26),(4.7,-4.9),(6.9,-4.9),(6.9,-2.26),(9.4,-2.26),(9.4,-4.9),(11.6,-4.9),(11.6,-0.71)]
wires = [(arm[i], arm[i+1], .125) for i in range(len(arm)-1)]
xc = 4.65
xs = sorted(set(np.round(np.r_[np.arange(xc-WG/2, -2.1-step/2, step), [-2.1, 0.0], np.arange(0+step, xc+WG/2+1e-6, step)], 4)))
ys = [E+i*step for i in range(int(round(LG/step))+1)]
wires += [((-2.1,E),(-2.1,-4.9),.225)]
feed = ((0,E),(0,-4.9),.125)
for y in ys: wires += [((xs[i],y),(xs[i+1],y),step/(2*np.pi)) for i in range(len(xs)-1)]
for x in xs: wires += [((x,ys[i]),(x,ys[i+1]),step/(2*np.pi)) for i in range(len(ys)-1)]
c = PyNEC.nec_context(); g = c.get_geometry(); tag = 1
def add(p, q, r):
    global tag
    L = np.hypot(q[0]-p[0], q[1]-p[1]); n = max(1, int(round(L/0.7)))
    g.wire(tag, n, p[0]*mm, p[1]*mm, 0, q[0]*mm, q[1]*mm, 0, r*mm, 1, 1); tag += 1
    return n
add(*feed)
for w in wires: add(*w)
c.geometry_complete(0); c.gn_card(-1,0,0,0,0,0,0,0)
F = np.arange(2.0, 3.81, .05); Z = []
c.ek_card(0) if hasattr(c,'ek_card') else None
c.fr_card(0, len(F), 1e3*F[0], 50.0); c.ex_card(0, 1, 1, 0, 1, 0, 0, 0, 0, 0); c.xq_card(0)
for i, f in enumerate(F):
    ip = c.get_input_parameters(i); Z.append(ip.get_impedance()[0])
Z = np.array(Z); s = 20*np.log10(abs((Z-50)/(Z+50)))
for i in range(0, len(F), 2): print(f'{F[i]:.2f} {Z[i].real:8.1f} {Z[i].imag:8.1f} {s[i]:6.2f}')
X = Z.imag; print('X=0 at', [round(float(F[i]+.05*X[i]/(X[i]-X[i+1])),3) for i in range(len(F)-1) if X[i]*X[i+1] < 0], 'best', F[s.argmin()], s.min(), 'segs', tag)
