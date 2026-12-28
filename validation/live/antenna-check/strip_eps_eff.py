"""Quasi-static eps_eff of a printed strip beside a ground edge (2D Laplace, finite differences), independent of NobuRF."""
import numpy as np, scipy.sparse as sp, scipy.sparse.linalg as spl, sys
def eps_eff(gap_mm, w_mm, h_mm, epsr, sub_past_strip_mm, d=0.05, half=25.0, bottom_ground=True):
    xs = np.arange(-half, half + d/2, d); ys = np.arange(-half, half + d/2, d)
    nx, ny = len(xs), len(ys)
    X, Y = np.meshgrid(xs, ys, indexing='ij')
    x_strip0, x_strip1 = gap_mm, gap_mm + w_mm
    x_sub_end = x_strip1 + sub_past_strip_mm
    # cell permittivity (cells between nodes)
    xc = (xs[:-1] + xs[1:]) / 2; yc = (ys[:-1] + ys[1:]) / 2
    XC, YC = np.meshgrid(xc, yc, indexing='ij')
    def solve(er):
        epsc = np.where((YC < 0) & (YC > -h_mm) & (XC < x_sub_end), er, 1.0)
        fixed = np.zeros((nx, ny), bool); val = np.zeros((nx, ny))
        top = np.abs(Y) < d/2; bot = np.abs(Y + h_mm) < d/2
        g = top & (X <= 0)
        if bottom_ground: g |= bot & (X <= 0)
        s = top & (X >= x_strip0 - 1e-9) & (X <= x_strip1 + 1e-9)
        edge = (np.abs(X) > half - d/2) | (np.abs(Y) > half - d/2)
        fixed |= g | s | edge; val[s] = 1.0
        idx = -np.ones((nx, ny), int); free = ~fixed; idx[free] = np.arange(free.sum())
        rows, cols, data = [], [], []; rhs = np.zeros(free.sum())
        # edge permittivities for the four neighbour links of node (i,j): average of the two cells sharing the link
        def epsl(i0, j0, i1, j1):
            pass
        I, J = np.nonzero(free)
        diag = np.zeros(len(I))
        E = np.pad(epsc, 1, constant_values=1.0)  # E[i+1,j+1] = cell (i,j) between nodes i,i+1 and j,j+1
        links = [(1, 0, lambda i, j: (E[i+1, j+1] + E[i+1, j]) / 2), (-1, 0, lambda i, j: (E[i, j+1] + E[i, j]) / 2),
                 (0, 1, lambda i, j: (E[i+1, j+1] + E[i, j+1]) / 2), (0, -1, lambda i, j: (E[i+1, j] + E[i, j]) / 2)]
        for di, dj, ef in links:
            w = ef(I, J); diag += w
            I2, J2 = I + di, J + dj
            nb_free = free[I2, J2]
            rows.append(idx[I, J][nb_free]); cols.append(idx[I2, J2][nb_free]); data.append(-w[nb_free])
            rhs[idx[I, J][~nb_free]] += w[~nb_free] * val[I2[~nb_free], J2[~nb_free]]
        rows.append(idx[I, J]); cols.append(idx[I, J]); data.append(diag)
        A = sp.csr_matrix((np.concatenate(data), (np.concatenate(rows), np.concatenate(cols))), shape=(free.sum(), free.sum()))
        v = val.copy(); v[free] = spl.spsolve(A, rhs)
        # energy = C/2 * V^2 : sum eps |grad|^2 over cells
        gx = (v[1:, :-1] - v[:-1, :-1] + v[1:, 1:] - v[:-1, 1:]) / (2*d)
        gy = (v[:-1, 1:] - v[:-1, :-1] + v[1:, 1:] - v[1:, :-1]) / (2*d)
        return np.sum(epsc * (gx**2 + gy**2)) * d * d
    return solve(epsr) / solve(1.0)
if __name__ == '__main__':
    for args in [(3.75, 0.5, 1.6, 4.4, 2.05), (3.75, 0.5, 1.6, 4.4, 20.0), (0.5, 0.5, 1.6, 4.4, 20), (3.75, 0.5, 1.6, 4.4, 2.05, False)]:
        print(args, round(eps_eff(*args[:5], bottom_ground=(args[5] if len(args) > 5 else True)), 3))
