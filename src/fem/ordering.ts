/**
 * Fill-reducing orderings for the sparse direct solvers (sparse.ts LdlFactor,
 * supernodal.ts SupernodalLdl), in addition to the geometric
 * nestedDissection of sparse.ts:
 *
 * - approximateMinimumDegree: AMD of Amestoy, Davis and Duff ("An approximate
 *   minimum degree ordering algorithm", SIAM J. Matrix Anal. Appl. 17(4),
 *   1996) on the quotient graph, with element absorption, mass elimination,
 *   supervariable detection by hashing, aggressive absorption and the
 *   approximate external degree. Dense-row removal is not implemented
 *   (finite-element graphs have none).
 * - separatorNestedDissection: geometric bisection along each axis, the cut
 *   edges turned into a minimum vertex separator (Konig: a minimum vertex
 *   cover of the bipartite cut graph from a maximum matching), the axis with
 *   the smallest separator kept, and AMD on the leaves.
 *
 * All take the matrix graph from a Csc with a symmetric pattern.
 *
 * Measured by tests/fem_supernodal.test.ts.
 */
import type { Csc } from './sparse';

/** Adjacency (CSR, no self loops) of the symmetric pattern of a. */
export function adjacencyOf(a: Csc): { start: Int32Array; neighbor: Int32Array } {
  const n = a.n;
  const start = new Int32Array(n + 1);
  for (let j = 0; j < n; j++) {
    let count = 0;
    for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) if (a.row[p] !== j) count++;
    start[j + 1] = start[j] + count;
  }
  const neighbor = new Int32Array(start[n]);
  for (let j = 0; j < n; j++) {
    let at = start[j];
    for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) if (a.row[p] !== j) neighbor[at++] = a.row[p];
  }
  return { start, neighbor };
}

/** AMD order of the symmetric pattern of a: unknown perm[k] is eliminated k-th. */
export function approximateMinimumDegree(a: Csc): Int32Array {
  const { start, neighbor } = adjacencyOf(a);
  return approximateMinimumDegreeOfGraph(a.n, start, neighbor);
}

const flip = (i: number) => -i - 2;

/**
 * AMD on a graph given as symmetric CSR adjacency without self loops.
 * Quotient-graph storage: node i (variable or element) owns
 * iw[pe[i] .. pe[i] + len[i]); for a variable the first elen[i] entries are
 * its adjacent elements and the rest its adjacent variables, for an element
 * the list is its variables. Dead nodes have pe < 0.
 */
export function approximateMinimumDegreeOfGraph(n: number, adjacencyStart: Int32Array, adjacency: Int32Array): Int32Array {
  const order = new Int32Array(n);
  if (n === 0) return order;
  const edges = adjacencyStart[n];
  let iwLength = Math.max(edges + Math.ceil(edges / 5) + 2 * n, 64);
  let iw = new Int32Array(iwLength);
  iw.set(adjacency.subarray(0, edges));
  const pe = new Int32Array(n);
  const len = new Int32Array(n);
  const elen = new Int32Array(n);
  const nv = new Int32Array(n);
  const degree = new Int32Array(n);
  // W flags exceed 2^31 on large graphs; doubles are exact far beyond what is needed.
  const w = new Float64Array(n);
  const head = new Int32Array(n).fill(-1);
  const next = new Int32Array(n).fill(-1);
  const last = new Int32Array(n).fill(-1);
  const hashHead = new Int32Array(n).fill(-1);
  const hashNext = new Int32Array(n).fill(-1);
  const hashOf = new Int32Array(n);
  const memberNext = new Int32Array(n).fill(-1);
  const memberTail = new Int32Array(n);
  const savedFirst = new Int32Array(n);
  let ordered = 0;

  const insertDegree = (i: number, d: number) => {
    const h = head[d];
    next[i] = h;
    last[i] = -1;
    if (h !== -1) last[h] = i;
    head[d] = i;
  };
  const removeDegree = (i: number) => {
    const before = last[i];
    const after = next[i];
    if (after !== -1) last[after] = before;
    if (before !== -1) next[before] = after;
    else head[degree[i]] = after;
  };
  const emit = (i: number) => {
    for (let m = i; m !== -1; m = memberNext[m]) order[ordered++] = m;
  };

  for (let i = 0; i < n; i++) {
    pe[i] = adjacencyStart[i];
    len[i] = adjacencyStart[i + 1] - adjacencyStart[i];
    nv[i] = 1;
    w[i] = 1;
    degree[i] = len[i];
    memberTail[i] = i;
    insertDegree(i, degree[i]);
  }
  let pfree = edges;
  let wflg = 2;
  let lemax = 0;
  let eliminated = 0;
  let minimumDegree = 0;

  /** Squeeze the live lists to the front of iw (each list head is tagged with flip(owner) during the scan). */
  const compact = () => {
    for (let j = 0; j < n; j++) {
      if (pe[j] < 0) continue;
      if (len[j] === 0) {
        pe[j] = -1;
        continue;
      }
      savedFirst[j] = iw[pe[j]];
      iw[pe[j]] = flip(j);
    }
    let destination = 0;
    for (let p = 0; p < pfree;) {
      const tag = iw[p];
      if (tag >= 0) {
        p++;
        continue;
      }
      const j = flip(tag);
      const length = len[j];
      pe[j] = destination;
      iw[destination] = savedFirst[j];
      for (let q = 1; q < length; q++) iw[destination + q] = iw[p + q];
      destination += length;
      p += length;
    }
    pfree = destination;
  };

  while (eliminated < n) {
    // 1. Pivot: a variable of minimum approximate degree.
    while (head[minimumDegree] === -1) minimumDegree++;
    const me = head[minimumDegree];
    removeDegree(me);
    const elementCountOfMe = elen[me];
    let pivotCount = nv[me];
    eliminated += pivotCount;
    nv[me] = -pivotCount;
    emit(me);
    let degreeOfMe = 0;

    // 2. The new element Lme: union of the absorbed elements and me's variables.
    let pme1: number;
    let pme2: number;
    if (elementCountOfMe === 0) {
      pme1 = pe[me];
      pme2 = pme1 - 1;
      for (let p = pme1; p < pme1 + len[me]; p++) {
        const i = iw[p];
        const nvi = nv[i];
        if (nvi <= 0) continue;
        degreeOfMe += nvi;
        nv[i] = -nvi;
        iw[++pme2] = i;
        removeDegree(i);
      }
    } else {
      let bound = len[me] - elementCountOfMe;
      for (let p = pe[me]; p < pe[me] + elementCountOfMe; p++) {
        const e = iw[p];
        if (pe[e] >= 0) bound += len[e];
      }
      if (pfree + bound > iwLength) {
        compact();
        if (pfree + bound > iwLength) {
          iwLength = Math.ceil(1.5 * (pfree + bound)) + n;
          const grown = new Int32Array(iwLength);
          grown.set(iw.subarray(0, pfree));
          iw = grown;
        }
      }
      pme1 = pfree;
      let slot = pfree;
      const listOfMe = pe[me];
      for (let kn = 0; kn < elementCountOfMe; kn++) {
        const e = iw[listOfMe + kn];
        if (pe[e] < 0) continue;
        for (let p = pe[e]; p < pe[e] + len[e]; p++) {
          const i = iw[p];
          const nvi = nv[i];
          if (nvi <= 0) continue;
          degreeOfMe += nvi;
          nv[i] = -nvi;
          iw[slot++] = i;
          removeDegree(i);
        }
        pe[e] = flip(me); // element absorbed
        w[e] = 0;
      }
      for (let p = listOfMe + elementCountOfMe; p < listOfMe + len[me]; p++) {
        const i = iw[p];
        const nvi = nv[i];
        if (nvi <= 0) continue;
        degreeOfMe += nvi;
        nv[i] = -nvi;
        iw[slot++] = i;
        removeDegree(i);
      }
      pme2 = slot - 1;
      pfree = slot;
    }
    pe[me] = pme1;
    len[me] = pme2 - pme1 + 1;
    elen[me] = -2; // me is an element now

    // 3. |Le \ Lme| for every element e adjacent to a variable of Lme, as w[e] - wflg.
    for (let pme = pme1; pme <= pme2; pme++) {
      const i = iw[pme];
      const elementCount = elen[i];
      if (elementCount <= 0) continue;
      const nvi = -nv[i];
      const wnvi = wflg - nvi;
      for (let p = pe[i]; p < pe[i] + elementCount; p++) {
        const e = iw[p];
        let we = w[e];
        if (we >= wflg) we -= nvi;
        else if (we !== 0) we = degree[e] + wnvi;
        w[e] = we;
      }
    }

    // 4. Approximate degrees, pruning of the lists, mass elimination, hashing.
    for (let pme = pme1; pme <= pme2; pme++) {
      const i = iw[pme];
      const p1 = pe[i];
      const p2 = p1 + elen[i] - 1;
      let pn = p1;
      let hash = 0;
      let externalDegree = 0;
      for (let p = p1; p <= p2; p++) {
        const e = iw[p];
        const we = w[e];
        if (we === 0) continue; // dead element
        const outside = we - wflg;
        if (outside > 0) {
          externalDegree += outside;
          iw[pn++] = e;
          hash += e;
        } else {
          // Aggressive absorption: e is inside Lme.
          pe[e] = flip(me);
          w[e] = 0;
        }
      }
      elen[i] = pn - p1 + 1; // + me
      const p3 = pn;
      const p4 = p1 + len[i];
      for (let p = p2 + 1; p < p4; p++) {
        const j = iw[p];
        const nvj = nv[j];
        if (nvj <= 0) continue; // in Lme, eliminated or not principal
        externalDegree += nvj;
        iw[pn++] = j;
        hash += j;
      }
      if (elen[i] === 1 && p3 === pn) {
        // Mass elimination: i is adjacent to me only.
        pe[i] = flip(me);
        const nvi = -nv[i];
        degreeOfMe -= nvi;
        pivotCount += nvi;
        eliminated += nvi;
        nv[i] = 0;
        elen[i] = -1;
        emit(i);
      } else {
        degree[i] = Math.min(degree[i], externalDegree);
        iw[pn] = iw[p3];
        iw[p3] = iw[p1];
        iw[p1] = me;
        len[i] = pn - p1 + 1;
        hash %= n;
        hashOf[i] = hash;
        hashNext[i] = hashHead[hash];
        hashHead[hash] = i;
      }
    }
    degree[me] = degreeOfMe;
    lemax = Math.max(lemax, degreeOfMe);
    wflg += lemax + 1;

    // 5. Supervariables: variables of Lme with identical lists merge.
    for (let pme = pme1; pme <= pme2; pme++) {
      const i0 = iw[pme];
      if (nv[i0] >= 0) continue;
      const bucket = hashOf[i0];
      let i = hashHead[bucket];
      if (i === -1) continue;
      hashHead[bucket] = -1;
      while (i !== -1) {
        const length = len[i];
        const elementCount = elen[i];
        for (let p = pe[i] + 1; p < pe[i] + length; p++) if (w[iw[p]] !== 0) w[iw[p]] = wflg;
        let previous = i;
        let j = hashNext[i];
        while (j !== -1) {
          let same = len[j] === length && elen[j] === elementCount;
          for (let p = pe[j] + 1; same && p < pe[j] + length; p++) if (w[iw[p]] !== wflg) same = false;
          const following = hashNext[j];
          if (same) {
            // j joins supervariable i.
            pe[j] = flip(i);
            nv[i] += nv[j];
            nv[j] = 0;
            elen[j] = -1;
            memberNext[memberTail[i]] = j;
            memberTail[i] = memberTail[j];
            hashNext[previous] = following;
          } else {
            previous = j;
          }
          j = following;
        }
        wflg++;
        i = hashNext[i];
      }
    }

    // 6. Back to the degree lists; drop absorbed variables from Lme.
    let kept = pme1;
    const remaining = n - eliminated;
    for (let pme = pme1; pme <= pme2; pme++) {
      const i = iw[pme];
      const nvi = -nv[i];
      if (nvi <= 0) continue;
      nv[i] = nvi;
      const d = Math.min(degree[i] + degreeOfMe - nvi, remaining - nvi);
      degree[i] = d;
      insertDegree(i, d);
      if (d < minimumDegree) minimumDegree = d;
      iw[kept++] = i;
    }
    nv[me] = pivotCount;
    len[me] = kept - pme1;
    if (len[me] === 0) {
      pe[me] = -1;
      w[me] = 0;
    }
    if (elementCountOfMe !== 0) pfree = kept;
  }
  if (ordered !== n) throw new Error(`approximate minimum degree ordered ${ordered} of ${n} unknowns`);
  return order;
}

export interface SeparatorNestedDissectionOptions {
  /** Parts at most this large are ordered by AMD instead of being split. Default 256. */
  leafSize?: number;
}

/**
 * Nested dissection with minimum vertex separators: at each level try a
 * median split along each coordinate axis, turn the cut edges into a
 * minimum vertex cover (the smallest separator that disconnects the two
 * halves through those edges), keep the axis with the smallest separator,
 * order the halves recursively and the separator last; parts of at most
 * leafSize unknowns are ordered by AMD.
 */
export function separatorNestedDissection(
  a: Csc,
  x: ArrayLike<number>, y: ArrayLike<number>, z: ArrayLike<number>,
  options: SeparatorNestedDissectionOptions = {},
): Int32Array {
  const n = a.n;
  const leafSize = options.leafSize ?? 256;
  const { start, neighbor } = adjacencyOf(a);
  const coordinates = [x, y, z];
  const order = new Int32Array(n);
  let ordered = 0;
  // side: 0 outside the current part, 1 left half, 2 right half.
  const side = new Int8Array(n);
  const localIndex = new Int32Array(n).fill(-1);
  const isSeparator = new Uint8Array(n);
  const matching = new MatchingWorkspace(n);

  const orderLeaf = (part: Int32Array) => {
    const m = part.length;
    for (let t = 0; t < m; t++) localIndex[part[t]] = t;
    const localStart = new Int32Array(m + 1);
    for (let t = 0; t < m; t++) {
      let count = 0;
      const v = part[t];
      for (let p = start[v]; p < start[v + 1]; p++) if (localIndex[neighbor[p]] >= 0) count++;
      localStart[t + 1] = localStart[t] + count;
    }
    const localNeighbor = new Int32Array(localStart[m]);
    for (let t = 0; t < m; t++) {
      let at = localStart[t];
      const v = part[t];
      for (let p = start[v]; p < start[v + 1]; p++) {
        const u = localIndex[neighbor[p]];
        if (u >= 0) localNeighbor[at++] = u;
      }
    }
    const localOrder = approximateMinimumDegreeOfGraph(m, localStart, localNeighbor);
    for (let t = 0; t < m; t++) order[ordered++] = part[localOrder[t]];
    for (let t = 0; t < m; t++) localIndex[part[t]] = -1;
  };

  const split = (part: Int32Array): void => {
    const m = part.length;
    if (m <= leafSize) {
      orderLeaf(part);
      return;
    }
    let bestSeparator: Int32Array | null = null;
    let bestAxisOrder: Int32Array | null = null;
    for (const coordinate of coordinates) {
      const sorted = Int32Array.from(part).sort((p, q) => coordinate[p] - coordinate[q] || p - q);
      const half = m >> 1;
      for (let t = 0; t < m; t++) side[sorted[t]] = t < half ? 1 : 2;
      const separator = matching.minimumVertexSeparator(sorted.subarray(0, half), side, start, neighbor);
      for (let t = 0; t < m; t++) side[sorted[t]] = 0;
      if (bestSeparator === null || separator.length < bestSeparator.length) {
        bestSeparator = separator;
        bestAxisOrder = sorted;
      }
    }
    const sorted = bestAxisOrder!;
    const separator = bestSeparator!;
    for (const v of separator) isSeparator[v] = 1;
    const half = m >> 1;
    const left: number[] = [];
    const right: number[] = [];
    for (let t = 0; t < m; t++) {
      const v = sorted[t];
      if (isSeparator[v]) continue;
      (t < half ? left : right).push(v);
    }
    for (const v of separator) isSeparator[v] = 0;
    if (left.length === 0 || right.length === 0) {
      orderLeaf(part);
      return;
    }
    split(Int32Array.from(left));
    split(Int32Array.from(right));
    for (const v of separator) order[ordered++] = v;
  };

  split(Int32Array.from({ length: n }, (_, k) => k));
  if (ordered !== n) throw new Error(`nested dissection ordered ${ordered} of ${n} unknowns`);
  return order;
}

/** Hopcroft-Karp on the bipartite graph of cut edges, and the Konig vertex cover from it. */
class MatchingWorkspace {
  private readonly mate: Int32Array;
  private readonly level: Int32Array;
  private readonly visited: Int32Array;
  private stamp = 0;

  constructor(n: number) {
    this.mate = new Int32Array(n).fill(-1);
    this.level = new Int32Array(n);
    this.visited = new Int32Array(n);
  }

  /**
   * Minimum set of vertices covering every edge between side 1 and side 2.
   * `leftHalf` lists the side-1 vertices.
   */
  minimumVertexSeparator(leftHalf: Int32Array, side: Int8Array, start: Int32Array, neighbor: Int32Array): Int32Array {
    const mate = this.mate;
    const level = this.level;
    // Left boundary: side-1 vertices with a neighbor on side 2.
    const boundary: number[] = [];
    for (const v of leftHalf) {
      for (let p = start[v]; p < start[v + 1]; p++) {
        if (side[neighbor[p]] === 2) {
          boundary.push(v);
          break;
        }
      }
    }
    // Greedy initial matching.
    for (const v of boundary) {
      for (let p = start[v]; p < start[v + 1]; p++) {
        const u = neighbor[p];
        if (side[u] === 2 && mate[u] === -1) {
          mate[u] = v;
          mate[v] = u;
          break;
        }
      }
    }
    const queue = new Int32Array(boundary.length);
    const stackVertex = new Int32Array(boundary.length + 1);
    const stackPosition = new Int32Array(boundary.length + 1);
    const infinity = 1 << 30;
    for (;;) {
      // BFS layers from the free left vertices.
      let head = 0;
      let tail = 0;
      for (const v of boundary) {
        if (mate[v] === -1) {
          level[v] = 0;
          queue[tail++] = v;
        } else {
          level[v] = infinity;
        }
      }
      let found = false;
      while (head < tail) {
        const v = queue[head++];
        for (let p = start[v]; p < start[v + 1]; p++) {
          const u = neighbor[p];
          if (side[u] !== 2) continue;
          const w = mate[u];
          if (w === -1) found = true;
          else if (level[w] === infinity) {
            level[w] = level[v] + 1;
            queue[tail++] = w;
          }
        }
      }
      if (!found) break;
      // DFS augmentations along the layers (iterative).
      this.stamp++;
      const stamp = this.stamp;
      for (const root of boundary) {
        if (mate[root] !== -1) continue;
        let top = 0;
        stackVertex[0] = root;
        stackPosition[0] = start[root];
        this.visited[root] = stamp;
        let augmented = false;
        while (top >= 0 && !augmented) {
          const v = stackVertex[top];
          let p = stackPosition[top];
          let descended = false;
          for (; p < start[v + 1]; p++) {
            const u = neighbor[p];
            if (side[u] !== 2) continue;
            const w = mate[u];
            if (w === -1) {
              // Augment along the stack: v_top - u, then each v_t gets the right vertex it was entered through.
              let right = u;
              for (let t = top; t >= 0; t--) {
                const leftVertex = stackVertex[t];
                const previousRight = mate[leftVertex];
                mate[leftVertex] = right;
                mate[right] = leftVertex;
                right = previousRight;
              }
              augmented = true;
              break;
            }
            if (this.visited[w] !== stamp && level[w] === level[v] + 1) {
              this.visited[w] = stamp;
              stackPosition[top] = p + 1;
              top++;
              stackVertex[top] = w;
              stackPosition[top] = start[w];
              descended = true;
              break;
            }
          }
          if (augmented || descended) continue;
          top--;
        }
      }
    }
    // Konig: Z = vertices reachable from free left vertices by alternating paths;
    // cover = (left boundary \ Z) + (right vertices in Z).
    this.stamp++;
    const stamp = this.stamp;
    let head = 0;
    let tail = 0;
    for (const v of boundary) {
      if (mate[v] === -1) {
        this.visited[v] = stamp;
        queue[tail++] = v;
      }
    }
    const rightReached: number[] = [];
    while (head < tail) {
      const v = queue[head++];
      for (let p = start[v]; p < start[v + 1]; p++) {
        const u = neighbor[p];
        if (side[u] !== 2 || this.visited[u] === stamp) continue;
        this.visited[u] = stamp;
        rightReached.push(u);
        const w = mate[u];
        if (w !== -1 && this.visited[w] !== stamp) {
          this.visited[w] = stamp;
          queue[tail++] = w;
        }
      }
    }
    const cover: number[] = [];
    for (const v of boundary) if (this.visited[v] !== stamp) cover.push(v);
    for (const u of rightReached) cover.push(u);
    // Reset the matching for the next call.
    for (const v of boundary) {
      const u = mate[v];
      if (u !== -1) mate[u] = -1;
      mate[v] = -1;
    }
    return Int32Array.from(cover);
  }
}
