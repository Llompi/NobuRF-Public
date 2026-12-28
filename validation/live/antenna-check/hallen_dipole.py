"""Center-fed thin-wire dipole by Hallen's integral equation (exact kernel), pulse basis, point matching at segment
centers and the wire end, delta-gap feed (Balanis, Antenna Theory, ch. 8). Independent of NobuRF.
A strip of width w is taken as a wire of radius w/4."""
import numpy as np, sys
from scipy.integrate import quad
c0 = 299792458.0; eta = 376.730313
def zin(L, a, f, N=101):
    k = 2*np.pi*f/c0; dz = L/N; zt = -L/2 + dz*np.arange(N+1); zc = (zt[:-1]+zt[1:])/2
    pts = np.append(zc, L/2)
    A = np.zeros((N+1, N+1), complex); b = np.zeros(N+1, complex)
    for m, zm in enumerate(pts):
        for n in range(N):
            g = lambda zp: np.exp(-1j*k*np.sqrt((zm-zp)**2+a*a))/(4*np.pi*np.sqrt((zm-zp)**2+a*a))
            lo, hi = zt[n], zt[n+1]
            brk = [zm] if lo < zm < hi else None
            re = quad(lambda t: g(t).real, lo, hi, points=brk, limit=200)[0]
            im = quad(lambda t: g(t).imag, lo, hi, points=brk, limit=200)[0]
            A[m, n] = re + 1j*im
        A[m, N] = 1j/eta*np.cos(k*zm)          # C term moved left
        b[m] = -1j/eta*0.5*np.sin(k*abs(zm))   # V = 1
    x = np.linalg.solve(A, b)
    return 1.0/x[N//2]
if __name__ == '__main__':
    L, w = float(sys.argv[1]), float(sys.argv[2]); N = int(sys.argv[6]) if len(sys.argv) > 6 else 101
    for f in np.linspace(float(sys.argv[3]), float(sys.argv[4]), int(sys.argv[5])):
        Zi = zin(L*1e-3, w/4*1e-3, f*1e9, N)
        print(f'{f:.4f} {Zi.real:8.2f} {Zi.imag:8.2f}', flush=True)
