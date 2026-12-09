/*
 * Everest Mètre 3D — moteur.
 * Lecture COPC du LiDAR HD IGN + détection des pans de toiture dans les points.
 *
 * Lecture COPC inspirée de lidar-explorer (MIT, maximvs101) : en-tête LAS 1.4,
 * VLR copc info, hiérarchie paginée, un chunk LAZ par nœud décodé par laz-perf.
 *
 * Tout calcul se fait en Lambert 93 (mètres). Fonctionne dans le navigateur et
 * sous Node (pour les tests) : tout est exposé sur globalThis.EV3.
 */
(function (root) {
  'use strict';

  // ------------------------------------------------------------------------
  // COPC
  // ------------------------------------------------------------------------
  const LAS_HEADER_SIZE = 375;
  const VLR_HEADER_SIZE = 54;
  const HEADER_PROBE = 2048;

  function ascii(bytes, off, len) {
    let s = '';
    for (let i = 0; i < len; i++) {
      const c = bytes[off + i];
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  function parseHeader(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (ascii(bytes, 0, 4) !== 'LASF') throw new Error('fichier non LAS');
    const fmtRaw = dv.getUint8(104);
    const h = {
      pointFormat: fmtRaw & 0x3f,
      pointLength: dv.getUint16(105, true),
      scale: [dv.getFloat64(131, true), dv.getFloat64(139, true), dv.getFloat64(147, true)],
      offset: [dv.getFloat64(155, true), dv.getFloat64(163, true), dv.getFloat64(171, true)],
      // Piège LAS : max avant min, par axe.
      bounds: {
        maxX: dv.getFloat64(179, true), minX: dv.getFloat64(187, true),
        maxY: dv.getFloat64(195, true), minY: dv.getFloat64(203, true),
        maxZ: dv.getFloat64(211, true), minZ: dv.getFloat64(219, true),
      },
      pointCount: Number(dv.getBigUint64(247, true)),
    };
    const vlrUser = ascii(bytes, LAS_HEADER_SIZE + 2, 16);
    const vlrId = dv.getUint16(LAS_HEADER_SIZE + 18, true);
    if (vlrUser !== 'copc' || vlrId !== 1) throw new Error('fichier non COPC');
    const d = LAS_HEADER_SIZE + VLR_HEADER_SIZE;
    h.center = [dv.getFloat64(d, true), dv.getFloat64(d + 8, true), dv.getFloat64(d + 16, true)];
    h.halfSize = dv.getFloat64(d + 24, true);
    h.spacing = dv.getFloat64(d + 32, true);
    h.rootHierOffset = Number(dv.getBigUint64(d + 40, true));
    h.rootHierSize = Number(dv.getBigUint64(d + 48, true));
    return h;
  }

  function parseHierarchyPage(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const nodes = [], pages = [];
    for (let i = 0; i + 32 <= bytes.length; i += 32) {
      const key = {
        d: dv.getInt32(i, true), x: dv.getInt32(i + 4, true),
        y: dv.getInt32(i + 8, true), z: dv.getInt32(i + 12, true),
      };
      const offset = Number(dv.getBigUint64(i + 16, true));
      const byteSize = dv.getInt32(i + 24, true);
      const pointCount = dv.getInt32(i + 28, true);
      // -1 : ce n'est pas un nœud mais une sous-page de hiérarchie.
      if (pointCount === -1) pages.push({ key, offset, byteSize });
      else if (pointCount > 0) nodes.push({ key, offset, byteSize, pointCount });
    }
    return { nodes, pages };
  }

  function keyBoundsXY(h, key) {
    const size = (2 * h.halfSize) / Math.pow(2, key.d);
    const minX = h.center[0] - h.halfSize + key.x * size;
    const minY = h.center[1] - h.halfSize + key.y * size;
    return { minX, minY, maxX: minX + size, maxY: minY + size };
  }

  function intersects(a, b) {
    return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
  }

  async function pool(items, n, fn) {
    let i = 0;
    const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        await fn(items[k], k);
      }
    });
    await Promise.all(workers);
  }

  /**
   * Charge tous les points d'une dalle COPC contenus dans `box` (L93, XY),
   * à pleine densité (tous les niveaux de l'octree).
   * fetchRange(url, start, endInclusive) -> Uint8Array
   */
  async function loadCopcBox(url, box, { fetchRange, lazPerf, onProgress } = {}) {
    const head = await fetchRange(url, 0, HEADER_PROBE - 1);
    const h = parseHeader(head);

    // Hiérarchie : on ne descend que dans les sous-pages qui touchent l'emprise.
    const nodes = [];
    const queue = [{ key: { d: 0, x: 0, y: 0, z: 0 }, offset: h.rootHierOffset, byteSize: h.rootHierSize }];
    while (queue.length) {
      const batch = queue.splice(0, queue.length);
      const pages = await Promise.all(
        batch.map((p) => fetchRange(url, p.offset, p.offset + p.byteSize - 1)),
      );
      for (const bytes of pages) {
        const { nodes: ns, pages: ps } = parseHierarchyPage(bytes);
        for (const n of ns) if (intersects(keyBoundsXY(h, n.key), box)) nodes.push(n);
        for (const p of ps) if (intersects(keyBoundsXY(h, p.key), box)) queue.push(p);
      }
    }

    const totalBytes = nodes.reduce((s, n) => s + n.byteSize, 0);
    let doneBytes = 0;
    const chunks = [];
    const L = lazPerf;
    let pointPtr = 0, scratchPtr = 0, scratchSize = 0;

    await pool(nodes, 4, async (node) => {
      const bytes = await fetchRange(url, node.offset, node.offset + node.byteSize - 1);
      // Décodage synchrone (le tas WASM n'est pas réentrant).
      if (bytes.length > scratchSize) {
        if (scratchPtr) L._free(scratchPtr);
        scratchPtr = L._malloc(bytes.length);
        scratchSize = bytes.length;
      }
      if (!pointPtr) pointPtr = L._malloc(h.pointLength);
      L.HEAPU8.set(bytes, scratchPtr);
      const dec = new L.ChunkDecoder();
      dec.open(h.pointFormat, h.pointLength, scratchPtr);
      const xs = [], ys = [], zs = [], cs = [];
      const [sx, sy, sz] = h.scale;
      const [ox, oy, oz] = h.offset;
      try {
        let heap = new DataView(L.HEAPU8.buffer);
        for (let i = 0; i < node.pointCount; i++) {
          dec.getPoint(pointPtr);
          if (heap.buffer.byteLength === 0) heap = new DataView(L.HEAPU8.buffer);
          const x = heap.getInt32(pointPtr, true) * sx + ox;
          const y = heap.getInt32(pointPtr + 4, true) * sy + oy;
          if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY) continue;
          xs.push(x); ys.push(y);
          zs.push(heap.getInt32(pointPtr + 8, true) * sz + oz);
          // Formats 6 à 10 : classification sur l'octet 16 ; formats 0-5 : octet 15 (5 bits).
          cs.push(h.pointFormat >= 6 ? heap.getUint8(pointPtr + 16) : heap.getUint8(pointPtr + 15) & 31);
        }
      } finally {
        dec.delete();
      }
      chunks.push({ xs, ys, zs, cs });
      doneBytes += node.byteSize;
      if (onProgress) onProgress(doneBytes / totalBytes, nodes.length);
    });

    let n = 0;
    for (const c of chunks) n += c.xs.length;
    const out = {
      x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n),
      cls: new Uint8Array(n), count: n, header: h, nodes: nodes.length, bytes: totalBytes,
    };
    let k = 0;
    for (const c of chunks) {
      for (let i = 0; i < c.xs.length; i++, k++) {
        out.x[k] = c.xs[i]; out.y[k] = c.ys[i]; out.z[k] = c.zs[i]; out.cls[k] = c.cs[i];
      }
    }
    return out;
  }

  // ------------------------------------------------------------------------
  // Géométrie 2D
  // ------------------------------------------------------------------------
  /** GeoJSON Polygon/MultiPolygon -> liste de polygones, chacun liste d'anneaux [[x,y]...]. */
  function toPolygons(geom) {
    const strip = (ring) => ring.map((c) => [c[0], c[1]]);
    if (geom.type === 'Polygon') return [geom.coordinates.map(strip)];
    if (geom.type === 'MultiPolygon') return geom.coordinates.map((p) => p.map(strip));
    return [];
  }

  function inRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function inPolygons(x, y, polys) {
    for (const rings of polys) {
      if (!inRing(x, y, rings[0])) continue;
      let hole = false;
      for (let r = 1; r < rings.length; r++) if (inRing(x, y, rings[r])) { hole = true; break; }
      if (!hole) return true;
    }
    return false;
  }

  function ringArea(ring) {
    let a = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
    }
    return Math.abs(a / 2);
  }

  function polygonsArea(polys) {
    let a = 0;
    for (const rings of polys) {
      a += ringArea(rings[0]);
      for (let r = 1; r < rings.length; r++) a -= ringArea(rings[r]);
    }
    return a;
  }

  function polygonsBounds(polys) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const rings of polys) for (const [x, y] of rings[0]) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY };
  }

  // ------------------------------------------------------------------------
  // Outils numériques
  // ------------------------------------------------------------------------
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Plus petit vecteur propre d'une matrice 3x3 symétrique (Jacobi). */
  function smallestEigenvector(m) {
    const a = [[m[0], m[1], m[2]], [m[1], m[3], m[4]], [m[2], m[4], m[5]]];
    const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 50; sweep++) {
      let off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
      if (off < 1e-14) break;
      for (let p = 0; p < 2; p++) for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-18) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq;
        }
      }
    }
    let idx = 0;
    if (a[1][1] < a[idx][idx]) idx = 1;
    if (a[2][2] < a[idx][idx]) idx = 2;
    return [v[0][idx], v[1][idx], v[2][idx]];
  }

  /** Plan par ACP sur un sous-ensemble d'indices. Normale orientée vers le haut. */
  function fitPlane(P, idx) {
    let cx = 0, cy = 0, cz = 0;
    for (const i of idx) { cx += P.x[i]; cy += P.y[i]; cz += P.z[i]; }
    const n = idx.length;
    cx /= n; cy /= n; cz /= n;
    let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
    for (const i of idx) {
      const dx = P.x[i] - cx, dy = P.y[i] - cy, dz = P.z[i] - cz;
      xx += dx * dx; xy += dx * dy; xz += dx * dz; yy += dy * dy; yz += dy * dz; zz += dz * dz;
    }
    let nv = smallestEigenvector([xx, xy, xz, yy, yz, zz]);
    if (nv[2] < 0) nv = [-nv[0], -nv[1], -nv[2]];
    const len = Math.hypot(nv[0], nv[1], nv[2]);
    nv = [nv[0] / len, nv[1] / len, nv[2] / len];
    return { n: nv, c: [cx, cy, cz] };
  }

  function distToPlane(pl, x, y, z) {
    return Math.abs(pl.n[0] * (x - pl.c[0]) + pl.n[1] * (y - pl.c[1]) + pl.n[2] * (z - pl.c[2]));
  }

  function planeZ(pl, x, y) {
    return pl.c[2] - (pl.n[0] * (x - pl.c[0]) + pl.n[1] * (y - pl.c[1])) / pl.n[2];
  }

  /** Grille de hachage 2D pour les recherches de voisinage. */
  function makeGrid(P, idx, cell) {
    const map = new Map();
    for (const i of idx) {
      const k = Math.floor(P.x[i] / cell) + ',' + Math.floor(P.y[i] / cell);
      let arr = map.get(k);
      if (!arr) map.set(k, (arr = []));
      arr.push(i);
    }
    return { map, cell };
  }

  function neighbours(G, P, x, y, r, alive) {
    const out = [];
    const c = G.cell;
    const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c);
    const y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c);
    const r2 = r * r;
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
      const arr = G.map.get(gx + ',' + gy);
      if (!arr) continue;
      for (const i of arr) {
        if (alive && !alive[i]) continue;
        const dx = P.x[i] - x, dy = P.y[i] - y;
        if (dx * dx + dy * dy <= r2) out.push(i);
      }
    }
    return out;
  }

  function hasNeighbour(G, P, x, y, r) {
    const c = G.cell, r2 = r * r;
    const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c);
    const y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
      const arr = G.map.get(gx + ',' + gy);
      if (!arr) continue;
      for (const i of arr) {
        const dx = P.x[i] - x, dy = P.y[i] - y;
        if (dx * dx + dy * dy <= r2) return true;
      }
    }
    return false;
  }

  /** Plus grande composante connexe (au sens d'une grille 2D) d'un ensemble d'indices. */
  function largestComponent(P, idx, cell) {
    const cells = new Map();
    for (const i of idx) {
      const k = Math.floor(P.x[i] / cell) + ',' + Math.floor(P.y[i] / cell);
      let arr = cells.get(k);
      if (!arr) cells.set(k, (arr = []));
      arr.push(i);
    }
    const seen = new Set();
    let best = [];
    for (const start of cells.keys()) {
      if (seen.has(start)) continue;
      const comp = [];
      const stack = [start];
      seen.add(start);
      while (stack.length) {
        const k = stack.pop();
        comp.push(...cells.get(k));
        const [gx, gy] = k.split(',').map(Number);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          const nk = (gx + dx) + ',' + (gy + dy);
          if (cells.has(nk) && !seen.has(nk)) { seen.add(nk); stack.push(nk); }
        }
      }
      if (comp.length > best.length) best = comp;
    }
    return best;
  }

  function median(arr) {
    if (!arr.length) return NaN;
    const s = Float64Array.from(arr).sort();
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function quantile(arr, q) {
    if (!arr.length) return NaN;
    const s = Float64Array.from(arr).sort();
    return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
  }

  // ------------------------------------------------------------------------
  // Analyse du toit
  // ------------------------------------------------------------------------
  const DEFAULTS = {
    seuil: 0.15,          // m : tolérance point/plan (précision altimétrique LiDAR HD ~10 cm)
    penteMax: 62,         // ° : au-delà, c'est un mur (ou la joue d'un décroché), pas un pan
    largeurMinRaide: 1.0, // m : un plan raide (> 40°) plus étroit que ça dans le sens de la pente est un mur ou un bord
    debordMax: 1.5,       // m : bord du toit cherché jusqu'à 1,5 m au-delà de l'emprise (débord + imprécision BD TOPO)
    iterations: 400,
    rayonTirage: 2.5,     // m : tirage des triplets dans un voisinage local
    celluleConnexe: 0.8,  // m : connexité d'un pan
    surfaceMinPan: 1.5,   // m² : en dessous, pas un pan (cheminée, antenne)
    maxPans: 14,
    celluleMetre: 0.25,   // m : maille de partition de l'emprise
    rayonAttribution: 1.5,// m : au-delà, la maille n'a pas de point pour la décider
    graine: 1234,
  };

  /**
   * P : {x,y,z,cls,count} en L93. footprint : GeoJSON (Polygon/MultiPolygon) L93.
   * Renvoie pans, partition de l'emprise, hauteurs et indicateurs de qualité.
   */
  function analyseRoof(P, footprint, opts = {}) {
    const o = Object.assign({}, DEFAULTS, opts);
    const polys = toPolygons(footprint);
    const emprise = polygonsArea(polys);
    const bb = polygonsBounds(polys);

    // Sol : points classés sol (2) autour du bâtiment.
    const solZ = [];
    for (let i = 0; i < P.count; i++) if (P.cls[i] === 2) solZ.push(P.z[i]);
    let zSol = median(solZ);
    if (!Number.isFinite(zSol)) {
      const all = []; for (let i = 0; i < P.count; i++) all.push(P.z[i]);
      zSol = quantile(all, 0.05);
    }

    // Points du toit : classe bâtiment (6) dans l'emprise.
    let roof = [];
    for (let i = 0; i < P.count; i++) {
      if (P.cls[i] === 6 && P.x[i] >= bb.minX && P.x[i] <= bb.maxX && P.y[i] >= bb.minY && P.y[i] <= bb.maxY
          && inPolygons(P.x[i], P.y[i], polys)) roof.push(i);
    }
    let source = 'classe bâtiment';
    if (roof.length < 50) {
      // Repli : tout ce qui dépasse 2 m au-dessus du sol dans l'emprise.
      roof = [];
      for (let i = 0; i < P.count; i++) {
        if (P.z[i] > zSol + 2 && inPolygons(P.x[i], P.y[i], polys)) roof.push(i);
      }
      source = 'hauteur > 2 m (classification absente)';
    }
    const densite = roof.length / Math.max(emprise, 1);
    const minPts = Math.max(15, Math.round(o.surfaceMinPan * densite));

    // RANSAC séquentiel avec tirage local et graine fixe : même toit, même résultat.
    const rand = rng(o.graine);
    const alive = new Uint8Array(P.count);
    for (const i of roof) alive[i] = 1;
    let remaining = roof.length;
    const G = makeGrid(P, roof, 1.0);
    const cosMax = Math.cos((o.penteMax * Math.PI) / 180);
    const planes = [];
    let echecs = 0;

    while (remaining >= minPts && planes.length < o.maxPans && echecs < 6) {
      const vivants = roof.filter((i) => alive[i]);
      let best = null, bestCount = 0;
      for (let it = 0; it < o.iterations; it++) {
        const a = vivants[Math.floor(rand() * vivants.length)];
        const voisins = neighbours(G, P, P.x[a], P.y[a], o.rayonTirage, alive);
        if (voisins.length < 3) continue;
        const b = voisins[Math.floor(rand() * voisins.length)];
        const c = voisins[Math.floor(rand() * voisins.length)];
        if (a === b || b === c || a === c) continue;
        const ux = P.x[b] - P.x[a], uy = P.y[b] - P.y[a], uz = P.z[b] - P.z[a];
        const vx = P.x[c] - P.x[a], vy = P.y[c] - P.y[a], vz = P.z[c] - P.z[a];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz);
        if (len < 1e-3) continue;
        nx /= len; ny /= len; nz /= len;
        if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
        if (nz < cosMax) continue;
        const pl = { n: [nx, ny, nz], c: [P.x[a], P.y[a], P.z[a]] };
        // Score sur le voisinage élargi : rapide et favorise les pans cohérents localement.
        const zone = neighbours(G, P, P.x[a], P.y[a], o.rayonTirage * 3, alive);
        let cnt = 0;
        for (const i of zone) if (distToPlane(pl, P.x[i], P.y[i], P.z[i]) < o.seuil) cnt++;
        if (cnt > bestCount) { bestCount = cnt; best = pl; }
      }
      if (!best) { echecs++; continue; }

      // Affinage : inliers sur tout le toit, ACP, puis plus grande composante connexe.
      let inl = vivants.filter((i) => distToPlane(best, P.x[i], P.y[i], P.z[i]) < o.seuil);
      if (inl.length < 3) { echecs++; continue; }
      let pl = fitPlane(P, inl);
      // Affinage en deux temps. Au premier, on serre la tolérance : un plan
      // « de compromis » posé entre deux pans parallèles décalés d'un ressaut
      // n'y garde qu'une bande de chaque côté, séparées par un trou ; la plus
      // grande composante connexe ne retient alors qu'un seul côté, et le
      // réajustement retombe sur le vrai pan. Au second, tolérance normale.
      for (let pass = 0; pass < 2; pass++) {
        const tol = pass === 0 ? o.seuil * 0.6 : o.seuil;
        let cand = vivants.filter((i) => distToPlane(pl, P.x[i], P.y[i], P.z[i]) < tol);
        if (pass === 0 && cand.length < Math.max(minPts, 30)) cand = vivants.filter((i) => distToPlane(pl, P.x[i], P.y[i], P.z[i]) < o.seuil);
        inl = largestComponent(P, cand, o.celluleConnexe);
        if (inl.length < 3) break;
        pl = fitPlane(P, inl);
      }
      if (inl.length < minPts || pl.n[2] < cosMax) { echecs++; continue; }
      for (const i of inl) alive[i] = 0;
      remaining -= inl.length;
      planes.push({ plane: pl, idx: inl });
      echecs = 0;
    }

    // Fusion des pans coplanaires voisins (un pan coupé en deux par une cheminée).
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < planes.length; i++) for (let j = i + 1; j < planes.length; j++) {
        const A = planes[i].plane, B = planes[j].plane;
        const dot = A.n[0] * B.n[0] + A.n[1] * B.n[1] + A.n[2] * B.n[2];
        if (dot < Math.cos((4 * Math.PI) / 180)) continue;
        if (distToPlane(A, B.c[0], B.c[1], B.c[2]) > 0.25 || distToPlane(B, A.c[0], A.c[1], A.c[2]) > 0.25) continue;
        const idx = planes[i].idx.concat(planes[j].idx);
        planes[i] = { plane: fitPlane(P, idx), idx };
        planes.splice(j, 1);
        merged = true;
        break outer;
      }
    }

    // Murs et joues de décroché : entre deux niveaux de toit, le LiDAR accroche
    // quelques points sur la paroi verticale, étalés par le bruit en une bande
    // très raide. Comptée comme un pan, cette bande pèse lourd (1/cos 70° ≈ 3).
    // Un vrai pan raide s'étend sur plus d'un mètre dans le sens de sa pente.
    for (let k = planes.length - 1; k >= 0; k--) {
      const [nx, ny, nz] = planes[k].plane.n;
      const pente = (Math.acos(Math.min(1, nz)) * 180) / Math.PI;
      let mur = pente > o.penteMax;
      if (!mur && pente > 40) {
        const h = Math.hypot(nx, ny) || 1;
        const s = planes[k].idx.map((i) => (P.x[i] * nx + P.y[i] * ny) / h);
        mur = quantile(s, 0.95) - quantile(s, 0.05) < o.largeurMinRaide;
      }
      if (mur) planes.splice(k, 1);
    }

    // Étiquette de pan par point. Le RANSAC donne les points d'une arête au
    // premier pan extrait ; on réattribue chaque point au pan le plus proche
    // parmi ceux présents à moins de 1,5 m, puis on réajuste les plans.
    const label = new Int16Array(P.count).fill(-1);
    for (let pass = 0; pass < 2; pass++) {
      const grids = planes.map((p) => makeGrid(P, p.idx, 1.0));
      const idxs = planes.map(() => []);
      for (const i of roof) {
        let best = -1, bd = o.seuil * 1.5;
        for (let k = 0; k < planes.length; k++) {
          const d = distToPlane(planes[k].plane, P.x[i], P.y[i], P.z[i]);
          if (d >= bd) continue;
          if (!hasNeighbour(grids[k], P, P.x[i], P.y[i], 1.5)) continue;
          bd = d; best = k;
        }
        label[i] = best;
        if (best >= 0) idxs[best].push(i);
      }
      for (let k = 0; k < planes.length; k++) {
        if (idxs[k].length >= 3) planes[k] = { plane: fitPlane(P, idxs[k]), idx: idxs[k] };
      }
    }
    const assigned = roof.filter((i) => label[i] >= 0);
    const GA = makeGrid(P, assigned, 1.0);

    // Partition de l'emprise : chaque maille prend le pan du point le plus proche.
    // Une maille sans point de pan à proximité reste du toit (ardoise sombre que
    // le laser lit mal, arbre en surplomb, cheminée) : elle prend le pan de ses
    // voisines. Seule exception : là où le laser voit le sol et rien au-dessus,
    // l'emprise BD TOPO déborde du bâtiment réel, et la maille ne compte pas.
    const cs = o.celluleMetre;
    const cells = planes.map(() => []);
    const nCellsPan = new Array(planes.length).fill(0);
    let nCellsTotal = 0;
    const videsXY = [], dehorsXY = [];
    const bas = [], hauts = [];
    for (let i = 0; i < P.count; i++) {
      if (P.x[i] < bb.minX - 1 || P.x[i] > bb.maxX + 1 || P.y[i] < bb.minY - 1 || P.y[i] > bb.maxY + 1) continue;
      if (P.z[i] < zSol + 1.5) bas.push(i); else hauts.push(i);
    }
    const GB = makeGrid(P, bas, 1.0), GH = makeGrid(P, hauts, 1.0);
    const labG = new Map();
    const KG = (gx, gy) => gx + ',' + gy;
    let vides = [];
    for (let gx = Math.floor(bb.minX / cs); gx * cs <= bb.maxX; gx++) {
      for (let gy = Math.floor(bb.minY / cs); gy * cs <= bb.maxY; gy++) {
        const x = (gx + 0.5) * cs, y = (gy + 0.5) * cs;
        if (!inPolygons(x, y, polys)) continue;
        nCellsTotal++;
        const vois = neighbours(GA, P, x, y, o.rayonAttribution, null);
        let bi = -1, bd = Infinity;
        for (const i of vois) {
          const d = (P.x[i] - x) ** 2 + (P.y[i] - y) ** 2;
          if (d < bd) { bd = d; bi = i; }
        }
        if (bi >= 0 && bd <= 0.25) { labG.set(KG(gx, gy), label[bi]); continue; }
        if (neighbours(GB, P, x, y, 0.35, null).length >= 2 && !neighbours(GH, P, x, y, 0.6, null).length) { dehorsXY.push([x, y]); continue; }
        if (bi >= 0) { labG.set(KG(gx, gy), label[bi]); continue; }
        vides.push([gx, gy]);
      }
    }
    const nCellsVides = vides.length;
    for (const [gx, gy] of vides) videsXY.push([(gx + 0.5) * cs, (gy + 0.5) * cs]);
    for (let pass = 0; pass < 400 && vides.length; pass++) {
      const reste = [], ajouts = [];
      for (const [gx, gy] of vides) {
        let v;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { v = labG.get(KG(gx + dx, gy + dy)); if (v !== undefined) break; }
        if (v !== undefined) ajouts.push([gx, gy, v]); else reste.push([gx, gy]);
      }
      if (!ajouts.length) break;
      for (const [gx, gy, v] of ajouts) labG.set(KG(gx, gy), v);
      vides = reste;
    }
    for (const [kk, k] of labG) {
      const [gx, gy] = kk.split(',').map(Number);
      nCellsPan[k]++;
      cells[k].push([(gx + 0.5) * cs, (gy + 0.5) * cs]);
    }
    // Les mailles recouvrent l'emprise au pas `cs` ; on recale sur l'aire exacte.
    const aireMaille = nCellsTotal ? emprise / nCellsTotal : cs * cs;

    const pans = planes.map((p, k) => {
      const [nx, ny, nz] = p.plane.n;
      const pente = (Math.acos(Math.min(1, nz)) * 180) / Math.PI;
      let az = (Math.atan2(nx, ny) * 180) / Math.PI;
      if (az < 0) az += 360;
      const sol = nCellsPan[k] * aireMaille;
      // rampant : longueur du pan dans le sens de la pente (mailles extrêmes)
      let rampant = 0;
      if (cells[k].length > 2 && Math.hypot(nx, ny) > 0.02) {
        const h = Math.hypot(nx, ny), sp = cells[k].map(([x, y]) => (x * nx + y * ny) / h);
        rampant = (quantile(sp, 0.98) - quantile(sp, 0.02) + cs) / nz;
      }
      return {
        plane: p.plane, rampant,
        pente, pentePct: Math.tan((pente * Math.PI) / 180) * 100,
        azimut: az,
        surfaceSol: sol,
        surfaceReelle: sol / nz,
        points: p.idx.length,
        cells: cells[k],
      };
    });

    // Ordre de lecture : les plus grands pans d'abord.
    const order = pans.map((_, k) => k).sort((a, b) => pans[b].surfaceSol - pans[a].surfaceSol);
    const remap = new Int16Array(pans.length);
    order.forEach((old, nw) => { remap[old] = nw; });
    const pansTries = order.map((k) => pans[k]);
    for (let i = 0; i < P.count; i++) if (label[i] >= 0) label[i] = remap[label[i]];

    // Hauteurs sur les points posés sur un pan : un point de mur ou d'annexe basse ne fixe pas l'égout.
    const zRoof = (assigned.length ? assigned : roof).map((i) => P.z[i]);
    const surfSolPans = pansTries.reduce((s, p) => s + p.surfaceSol, 0);
    const surfaceReelle = pansTries.reduce((s, p) => s + p.surfaceReelle, 0);
    const panAt = (x, y) => { const v = labG.get(KG(Math.floor(x / cs), Math.floor(y / cs))); return v === undefined ? -1 : remap[v]; };
    let debord = null;
    try { debord = pansTries.length ? mesurerDebord(P, polys, panAt, pansTries, zSol, o) : null; } catch (e) { debord = null; }
    return {
      emprise,
      zSol,
      egout: quantile(zRoof, 0.03) - zSol,
      faitage: quantile(zRoof, 0.99) - zSol,
      pans: pansTries,
      surfaceSolPans: surfSolPans,
      surfaceReelle,
      // Surface de couverture : pans dans l'emprise + débords de toit lus dans le LiDAR
      debord,
      surfaceToiture: surfaceReelle + (debord ? debord.surfaceReelle : 0),
      surfaceSansPan: nCellsVides * aireMaille,
      surfaceHorsBatiment: dehorsXY.length * aireMaille,
      dehorsXY,
      videsXY,
      pointsToit: roof.length,
      pointsExpliques: assigned.length,
      densite,
      label,
      roofIdx: roof,
      source,
      maille: cs,
    };
  }

  /**
   * Débords de toit mesurés dans le LiDAR, mur par mur.
   *
   * Le toit dépasse des murs (débord d'égout, débord de rive). Le relevé le
   * voit : les points du pan continuent au-delà du contour, dans le même plan.
   * Pour chaque côté du contour (redressé), on compte, tranche de 10 cm par
   * tranche de 10 cm vers l'extérieur, les points « bâtiment » posés sur le
   * plan du pan voisin (à 20 cm près). Le bord du toit est là où la densité
   * tombe sous la moitié de celle mesurée à l'intérieur. Un côté mitoyen
   * (un autre bâtiment le touche) n'a pas de débord. Un côté trop peu lu
   * prend la médiane des côtés mesurés.
   */
  // Contour du toit mesuré : chaque côté du contour poussé de son débord ;
  // les sommets se refont à l'intersection des côtés décalés.
  function contourDecale(reg, cotes) {
    try {
      return reg.map((rings, ri) => {
        const cs = cotes.filter((c) => c.ri === ri);
        if (cs.length < 3) return rings;
        const V = [];
        for (let i = 0; i < cs.length; i++) {
          const p = cs[(i - 1 + cs.length) % cs.length], c = cs[i];
          const dp = p.d || 0, dc = c.d || 0;
          const P0 = [p.a[0] + p.nx * dp, p.a[1] + p.ny * dp], u = [p.b[0] - p.a[0], p.b[1] - p.a[1]];
          const Q0 = [c.a[0] + c.nx * dc, c.a[1] + c.ny * dc], v = [c.b[0] - c.a[0], c.b[1] - c.a[1]];
          const det = u[0] * v[1] - u[1] * v[0];
          if (Math.abs(det) < 1e-9) { V.push(Q0); continue; }
          const t = ((Q0[0] - P0[0]) * v[1] - (Q0[1] - P0[1]) * v[0]) / det;
          V.push([P0[0] + t * u[0], P0[1] + t * u[1]]);
        }
        V.push([V[0][0], V[0][1]]);
        const a0 = ringArea(rings[0]), a1 = ringArea(V);
        if (!(a1 >= a0 * 0.98 && a1 <= a0 * 2.2)) return rings;
        return [V];
      });
    } catch (e) { return reg; }
  }

  function mesurerDebord(P, polys, panAt, pans, zSol, o) {
    const voisins = (o.voisins || []).map((g) => (Array.isArray(g) ? g : toPolygons(g)));
    const segs0 = [];
    for (const rings of polys) { const r = rings[0]; for (let i = 1; i < r.length; i++) segs0.push([r[i - 1], r[i]]); }
    const axe = axeBatiment(segs0);
    const reg = regulariserContour(polys, axe);
    const bb = polygonsBounds(reg);
    const dmax = o.debordMax;
    const cand = [];
    for (let i = 0; i < P.count; i++) {
      if (P.cls[i] !== 6 || P.z[i] < zSol + 1.5) continue;
      if (P.x[i] < bb.minX - dmax - 0.5 || P.x[i] > bb.maxX + dmax + 0.5 || P.y[i] < bb.minY - dmax - 0.5 || P.y[i] > bb.maxY + dmax + 0.5) continue;
      cand.push(i);
    }
    const G = makeGrid(P, cand, 1.0);
    const cos = pans.map((p) => p.plane.n[2]);
    const cotes = [];
    for (let ri = 0; ri < reg.length; ri++) {
      const rings = reg[ri];
      const r = rings[0];
      let a2 = 0;
      for (let i = 0; i + 1 < r.length; i++) a2 += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
      const sens = a2 > 0 ? 1 : -1;
      for (let i = 0; i + 1 < r.length; i++) {
        const A = r[i], B = r[i + 1], dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy);
        if (L < 0.05) continue;
        const ux = dx / L, uy = dy / L, nx = sens * uy, ny = -sens * ux; // normale extérieure
        // pans le long du côté, échantillonnés tous les 50 cm, à 30 cm à l'intérieur
        const ns = Math.max(1, Math.round(L / 0.5)), ech = [];
        for (let s = 0; s < ns; s++) {
          const t = (s + 0.5) / ns;
          ech.push(panAt(A[0] + dx * t - nx * 0.3, A[1] + dy * t - ny * 0.3));
        }
        const okP = ech.filter((k) => k >= 0);
        const facteur = okP.length ? okP.reduce((s, k) => s + 1 / Math.max(0.2, cos[k]), 0) / okP.length : 1;
        let nMit = 0;
        for (const t of [0.2, 0.5, 0.8]) {
          const x = A[0] + dx * t + nx * 0.4, y = A[1] + dy * t + ny * 0.4;
          if (voisins.some((vp) => inPolygons(x, y, vp))) nMit++;
        }
        const c = { ri, a: A, b: B, L, nx, ny, sens, facteur, mitoyen: nMit >= 2, d: null, mesure: false };
        cotes.push(c);
        if (c.mitoyen) { c.d = 0; c.mesure = true; continue; }
        if (L < 1.2 || !okP.length) continue;
        const nb = Math.round((dmax + 1.9) / 0.1), bins = new Array(nb).fill(0); // s de -1,5 à dmax+0,4
        const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2;
        for (const k of neighbours(G, P, mx, my, L / 2 + dmax + 1, null)) {
          const qx = P.x[k] - A[0], qy = P.y[k] - A[1];
          const t = qx * ux + qy * uy;
          if (t < 0.3 || t > L - 0.3) continue;
          const s = qx * nx + qy * ny;
          if (s < -1.5 || s >= dmax + 0.4) continue;
          const pan = ech[Math.min(ns - 1, Math.floor((t / L) * ns))];
          if (pan < 0) continue;
          if (distToPlane(pans[pan].plane, P.x[k], P.y[k], P.z[k]) > 0.2) continue;
          bins[Math.floor((s + 1.5) / 0.1)]++;
        }
        const inner = bins.slice(0, 13).reduce((s, v) => s + v, 0) / 13; // de -1,5 à -0,2, par tranche de 10 cm
        if (inner < 0.5) continue; // trop peu de points pour lire le bord
        // Le pan continue au-delà de la fenêtre : ce n'est pas un débord mais un
        // toit voisin dans le même plan (mitoyen mal saisi) ou un auvent accolé.
        const fin = bins.slice(nb - 4).reduce((s, v) => s + v, 0) / 4;
        if (fin >= 0.5 * inner) { c.d = 0; c.mesure = true; c.continu = true; continue; }
        // Bord du toit par intégration : les points au-delà de -0,2 m, divisés par
        // la densité intérieure, donnent la largeur de toit restante. Pas de seuil
        // à franchir : robuste aux trous d'un relevé clairsemé (ardoise sombre).
        // On n'intègre que la partie continue du pan : l'intégration s'arrête au
        // premier trou de 20 cm (deux tranches sous 30 % de la densité intérieure).
        // Une haie, un auvent ou un toit voisin plus loin ne s'ajoutent pas.
        let n = 0, bFin = 12;
        for (let b = 13; b < nb; b++) {
          if (bins[b] < 0.3 * inner && (b + 1 >= nb || bins[b + 1] < 0.3 * inner)) break;
          n += bins[b];
          if (bins[b] > 0) bFin = b;
        }
        // Jamais au-delà du dernier point lu : si le débord est mieux lu que l'intérieur
        // (zinc, tuile claire au bord d'une ardoise sombre), l'intégration le gonflerait.
        const etendue = -1.5 + (bFin + 2) * 0.1; // une tranche de marge : le dernier point n'est pas au ras du bord
        c.d = Math.max(0, Math.min(dmax, -0.2 + (n / inner) * 0.1, etendue));
        c.mesure = true;
      }
    }
    const mes = cotes.filter((c) => c.mesure && !c.mitoyen && c.L >= 1.2).map((c) => c.d);
    const med = mes.length >= 2 ? median(mes) : null;
    for (const c of cotes) if (c.d === null && med !== null) c.d = med;
    let sol = 0, reel = 0, lp = 0, ld = 0, lmes = 0, ltot = 0, kDebord = 0, kCoin = 0;
    for (let i = 0; i < cotes.length; i++) {
      const c = cotes[i];
      ltot += c.L;
      if (c.mesure) lmes += c.L;
      // pour un débord imposé d (m) : surface = kDebord·d + kCoin·d²
      if (!c.mitoyen) {
        kDebord += c.L * c.facteur;
        const n2 = cotes.find((q) => q !== c && !q.mitoyen && Math.abs(q.a[0] - c.b[0]) < 1e-6 && Math.abs(q.a[1] - c.b[1]) < 1e-6);
        if (n2) {
          const cr = (c.b[0] - c.a[0]) * (n2.b[1] - n2.a[1]) - (c.b[1] - c.a[1]) * (n2.b[0] - n2.a[0]);
          if (Math.sign(cr) === c.sens) kCoin += (c.facteur + n2.facteur) / 2;
        }
      }
      if (c.d === null) continue;
      sol += c.d * c.L; reel += c.d * c.L * c.facteur;
      if (!c.mitoyen) { lp += c.L; ld += c.d * c.L; }
      // coin saillant : le carré entre deux débords voisins
      const n = cotes.find((q) => q !== c && Math.abs(q.a[0] - c.b[0]) < 1e-6 && Math.abs(q.a[1] - c.b[1]) < 1e-6);
      if (n && n.d !== null && c.d > 0 && n.d > 0) {
        const cross = (c.b[0] - c.a[0]) * (n.b[1] - n.a[1]) - (c.b[1] - c.a[1]) * (n.b[0] - n.a[0]);
        if (Math.sign(cross) === c.sens) { sol += c.d * n.d; reel += c.d * n.d * (c.facteur + n.facteur) / 2; }
      }
    }
    return {
      cotes: cotes.map((c) => ({ a: c.a, b: c.b, L: c.L, d: c.d, n: [c.nx, c.ny], mesure: c.mesure, mitoyen: c.mitoyen, continu: !!c.continu })),
      surfaceSol: sol, surfaceReelle: reel, kDebord, kCoin,
      moyen: lp ? ld / lp : null,
      partMesuree: ltot ? lmes / ltot : 0,
      contour: reg,
      contourMesure: contourDecale(reg, cotes),
    };
  }

  /**
   * Contour d'un pan pour l'affichage : enveloppe convexe de ses mailles.
   * `ratio` = aire de l'enveloppe / aire des mailles ; proche de 1, le pan est
   * convexe (rectangle, trapèze, triangle) et l'enveloppe le dessine proprement.
   */
  function panOutline(cells, cs) {
    const h = cs / 2, pts = [];
    for (const [x, y] of cells) pts.push([x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]);
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
    const aire = cells.length * cs * cs;
    return { hull, ratio: aire ? ringArea(hull.concat([hull[0]])) / aire : Infinity };
  }

  /** Axe principal du bâtiment (en degrés, dans [0, 90[), d'après ses murs. */
  function axeBatiment(segs) {
    const hist = new Float64Array(90);
    for (const [a, b] of segs) {
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 0.5) continue;
      const d = ((((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) % 90) + 90) % 90;
      for (let t = -3; t <= 3; t++) hist[(Math.round(d) + t + 90) % 90] += L * (1 - Math.abs(t) / 4);
    }
    let th0 = 0;
    for (let i = 1; i < 90; i++) if (hist[i] > hist[th0]) th0 = i;
    // angle fin : moyenne pondérée des murs à moins de 4° de l'axe trouvé
    let sw = 0, sa = 0;
    for (const [a, b] of segs) {
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const d = ((((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) % 90) + 90) % 90;
      let e = d - th0; if (e > 45) e -= 90; if (e < -45) e += 90;
      if (Math.abs(e) <= 4) { sw += L; sa += L * e; }
    }
    return th0 + (sw ? sa / sw : 0);
  }

  /**
   * Remet un contour au carré, comme le ferait un dessinateur.
   *
   * Les murs à moins de 10° d'un axe du bâtiment sont alignés dessus ; les
   * micro-arêtes (< 60 cm) et les décrochements de moins de 45 cm sont effacés ;
   * un raccord court et de biais entre deux murs parallèles devient un
   * décrochement à angle droit ; chaque sommet est recalculé à l'intersection
   * de ses deux murs. Un mur franchement oblique est gardé tel quel. Si le
   * résultat est bancal (aire qui bouge de plus de 15 %, mur retourné, contour
   * qui se recoupe), on garde l'original.
   */
  function regulariserContour(polys, axe, opt = {}) {
    const TOL = Math.cos(((opt.tol ?? 10) * Math.PI) / 180);
    const LMIN = opt.lmin ?? 0.6, JOG = opt.jog ?? 2.5, DMIN = opt.dmin ?? 0.45;
    const r = (axe * Math.PI) / 180;
    const AX = [[Math.cos(r), Math.sin(r)], [-Math.sin(r), Math.cos(r)]];

    const anneau = (ring) => {
      const pts = ring.map((q) => [q[0], q[1]]);
      if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-9) pts.pop();
      const n0 = pts.length;
      if (n0 < 4) return null;
      let aire2 = 0;
      for (let i = 0; i < n0; i++) { const p = pts[i], q = pts[(i + 1) % n0]; aire2 += p[0] * q[1] - q[0] * p[1]; }
      const horaire = aire2 < 0;
      if (horaire) pts.reverse(); // on travaille en sens trigonométrique
      const aire0 = Math.abs(aire2) / 2;

      const mkEdge = (a, b) => {
        const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1e-9;
        let dir = [dx / len, dy / len], cls = -1;
        for (let c = 0; c < 2; c++) {
          const dot = dir[0] * AX[c][0] + dir[1] * AX[c][1];
          if (Math.abs(dot) >= TOL) { cls = c; dir = dot > 0 ? AX[c] : [-AX[c][0], -AX[c][1]]; break; }
        }
        return { mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], dir, cls, len, keep: false };
      };
      const E = pts.map((p, i) => mkEdge(p, pts[(i + 1) % n0]));
      const offset = (e1, e2) => Math.abs(e1.dir[0] * (e2.mid[1] - e1.mid[1]) - e1.dir[1] * (e2.mid[0] - e1.mid[0]));
      const dot = (e1, e2) => e1.dir[0] * e2.dir[0] + e1.dir[1] * e2.dir[1];
      const paralleles = (e1, e2) => Math.abs(dot(e1, e2)) > Math.cos((3 * Math.PI) / 180);
      const raccord = (e, versMid, mid, len) => {
        const nd = [-e.dir[1], e.dir[0]];
        const s = Math.sign(nd[0] * (versMid[0] - e.mid[0]) + nd[1] * (versMid[1] - e.mid[1])) || 1;
        return { mid, dir: [nd[0] * s, nd[1] * s], cls: e.cls >= 0 ? 1 - e.cls : -1, len, keep: true };
      };

      for (let pass = 0; pass < 40; pass++) {
        const n = E.length;
        if (n < 3) return null;
        let changed = false;
        // 1. micro-arêtes : on les retire, le sommet se reconstruit à l'intersection des voisins
        for (let i = 0; i < n && !changed; i++) {
          if (!E[i].keep && E[i].len < LMIN) { E.splice(i, 1); changed = true; }
        }
        if (changed) continue;
        // 2. raccord court et de biais entre deux murs parallèles
        for (let i = 0; i < n && !changed; i++) {
          const e = E[i], p = E[(i - 1 + n) % n], q = E[(i + 1) % n];
          if (e.keep || e.cls >= 0 || e.len >= JOG || !paralleles(p, q) || dot(p, q) < 0) continue;
          const d = offset(p, q);
          if (d < DMIN) E.splice(i, 1);
          else E[i] = raccord(p, q.mid, e.mid, d);
          changed = true;
        }
        if (changed) continue;
        // 3. deux murs consécutifs parallèles : même ligne → un seul mur ; sinon → décrochement à angle droit
        for (let i = 0; i < n && !changed; i++) {
          const e = E[i], q = E[(i + 1) % n];
          if (!paralleles(e, q)) continue;
          const d = offset(e, q);
          if (d < DMIN && dot(e, q) > 0) {
            const L = e.len + q.len;
            E[i] = { mid: [(e.mid[0] * e.len + q.mid[0] * q.len) / L, (e.mid[1] * e.len + q.mid[1] * q.len) / L], dir: e.dir, cls: e.cls, len: L, keep: e.keep || q.keep };
            E.splice((i + 1) % n, 1);
          } else {
            const j = [e.mid[0] + (e.dir[0] * e.len) / 2, e.mid[1] + (e.dir[1] * e.len) / 2];
            E.splice(i + 1, 0, raccord(e, q.mid, j, Math.max(d, 0.05)));
          }
          changed = true;
        }
        if (!changed) break;
      }

      // Sommets : intersection de deux murs consécutifs
      const n = E.length;
      if (n < 3) return null;
      const V = [];
      for (let i = 0; i < n; i++) {
        const e1 = E[(i - 1 + n) % n], e2 = E[i];
        const det = e1.dir[0] * e2.dir[1] - e1.dir[1] * e2.dir[0];
        if (Math.abs(det) < 1e-6) return null;
        const rx = e2.mid[0] - e1.mid[0], ry = e2.mid[1] - e1.mid[1];
        const t = (rx * e2.dir[1] - ry * e2.dir[0]) / det;
        V.push([e1.mid[0] + t * e1.dir[0], e1.mid[1] + t * e1.dir[1]]);
      }
      // Contrôles : aucun mur retourné, aire conservée, contour simple
      let aire = 0;
      for (let i = 0; i < n; i++) {
        const a = V[i], b = V[(i + 1) % n];
        if ((b[0] - a[0]) * E[i].dir[0] + (b[1] - a[1]) * E[i].dir[1] < 0.05) return null;
        aire += a[0] * b[1] - b[0] * a[1];
      }
      aire = Math.abs(aire) / 2;
      if (aire < aire0 * 0.85 || aire > aire0 * 1.15) return null;
      const croise = (p1, p2, p3, p4) => {
        const d = (p2[0] - p1[0]) * (p4[1] - p3[1]) - (p2[1] - p1[1]) * (p4[0] - p3[0]);
        if (Math.abs(d) < 1e-12) return false;
        const u = ((p3[0] - p1[0]) * (p4[1] - p3[1]) - (p3[1] - p1[1]) * (p4[0] - p3[0])) / d;
        const v = ((p3[0] - p1[0]) * (p2[1] - p1[1]) - (p3[1] - p1[1]) * (p2[0] - p1[0])) / d;
        return u > 1e-6 && u < 1 - 1e-6 && v > 1e-6 && v < 1 - 1e-6;
      };
      for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (croise(V[i], V[(i + 1) % n], V[j], V[(j + 1) % n])) return null;
      }
      if (horaire) V.reverse();
      V.push([V[0][0], V[0][1]]);
      return V;
    };

    return polys.map((rings) => rings.map((ring) => anneau(ring) || ring.map((q) => [q[0], q[1]])));
  }

  /**
   * Maquette propre du toit : un polygone plat par pan, bordé par les vraies
   * arêtes (intersections de plans) et par le contour du bâtiment.
   *
   * Méthode « plans d'abord » : le partage des mailles entre pans (issu des
   * points) dit QUI occupe QUOI ; les plans disent OÙ passent les arêtes.
   * Le contour est d'abord remis au carré. On trace le contour de chaque pan
   * sur la grille, on le simplifie, puis on cale chaque sommet : sur l'arête
   * entre deux pans (intersection de leurs plans), sur le point de rencontre
   * de trois pans, sur la ligne d'un ressaut, ou sur le contour du bâtiment.
   * Les arêtes se typent ensuite toutes seules : convexe + horizontale =
   * faîtage, convexe + pentue = arêtier, concave = noue ; sur le contour :
   * horizontale = égout, pentue = rive.
   */
  function modeleToit(res, geom) {
    const cs = res.maille;
    const pans = res.pans;
    const polysBrut = toPolygons(geom);
    const segsBrut = [];
    for (const rings of polysBrut) for (const r of rings) for (let i = 1; i < r.length; i++) segsBrut.push([r[i - 1], r[i]]);
    const axe = axeBatiment(segsBrut);
    // Contour remis au carré : c'est lui qui borde les pans et porte les murs.
    const polys = regulariserContour(polysBrut, axe);
    const segs = [];
    for (const rings of polys) for (const r of rings) for (let i = 1; i < r.length; i++) segs.push([r[i - 1], r[i]]);
    const emprise = polygonsArea(polys) || res.emprise;

    const PL = pans.map((p) => {
      const [nx, ny, nz] = p.plane.n, [cx, cy, cz] = p.plane.c;
      return { a: -nx / nz, b: -ny / nz, c: cz + (nx * cx + ny * cy) / nz };
    });
    const zOf = (k, x, y) => PL[k].a * x + PL[k].b * y + PL[k].c;
    // Deux pans de même orientation et même pente ne se croisent pas : entre eux
    // il y a un ressaut (un pan plus haut que l'autre), pas une arête.
    const parallele = (k, o) => {
      const n1 = [-PL[k].a, -PL[k].b, 1], n2 = [-PL[o].a, -PL[o].b, 1];
      const c = (n1[0] * n2[0] + n1[1] * n2[1] + 1) / (Math.hypot(...n1) * Math.hypot(...n2));
      return c > Math.cos((4 * Math.PI) / 180);
    };

    // Régularisation des plans : un vrai toit a ses pans d'équerre avec les murs
    // et ses égouts de niveau. Le LiDAR donne chaque pan à ± quelques degrés
    // près ; ces écarts font pencher le bas du toit. On cale donc l'orientation
    // de chaque pan sur les axes du bâtiment (si l'écart est < 12°), puis on met
    // à la même hauteur les égouts à moins de 40 cm les uns des autres — sauf
    // entre deux pans parallèles, dont l'écart est justement le ressaut.
    {
      pans.forEach((p, k) => {
        const [nx, ny, nz] = p.plane.n, h = Math.hypot(nx, ny);
        if (h < 0.05) return; // toit plat : rien à orienter
        const phi = (Math.atan2(ny, nx) * 180) / Math.PI;
        let best = null, bd = 12;
        for (let m = 0; m < 4; m++) {
          const c = axe + m * 90, d = Math.abs(((((phi - c) % 360) + 540) % 360) - 180);
          if (d < bd) { bd = d; best = c; }
        }
        if (best === null) return;
        const r = (best * Math.PI) / 180, n2 = [h * Math.cos(r), h * Math.sin(r), nz];
        const [cx, cy, cz] = p.plane.c;
        PL[k] = { a: -n2[0] / n2[2], b: -n2[1] / n2[2], c: cz + (n2[0] * cx + n2[1] * cy) / n2[2] };
      });
      const ze = pans.map((p, k) => (p.cells.length ? quantile(p.cells.map(([x, y]) => zOf(k, x, y)), 0.03) : NaN));
      const ordre = ze.map((_, k) => k).filter((k) => Number.isFinite(ze[k])).sort((i, j) => ze[i] - ze[j]);
      let groupe = [];
      const niveler = () => {
        if (groupe.length >= 2) {
          const m = groupe.reduce((t, k) => t + ze[k], 0) / groupe.length;
          for (const k of groupe) PL[k].c += m - ze[k];
        }
        groupe = [];
      };
      for (const k of ordre) {
        if (groupe.length && ze[k] - ze[groupe[0]] > 0.4) niveler();
        if (groupe.some((g) => parallele(g, k))) continue;
        groupe.push(k);
      }
      niveler();
    }

    // Construction de la maquette par un réseau de sommets partagés.
    // Les pans sont lus sur la grille des mailles, puis chaque limite est
    // redessinée sur sa vraie ligne : l'intersection de deux plans (faîtage,
    // arêtier, noue), le contour du toit (égout, rive) ou la ligne d'un ressaut.
    // Chaque coin n'existe qu'une fois et tous les pans qui s'y touchent en
    // reprennent la position ET la hauteur : pas de fente, pas d'arête en l'air.
    const construire = () => {
      const K = (i, j) => i + ',' + j;
      const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

      // --- contour du toit : anneaux ouverts, extérieur dans le sens trigonométrique
      const anneaux = [];
      for (const rings of polys) rings.forEach((ring, ri) => {
        let r = ring.map((q) => [q[0], q[1]]);
        if (r.length > 1 && dist(r[0], r[r.length - 1]) < 1e-9) r = r.slice(0, -1);
        if (r.length < 3) return;
        let a2 = 0;
        for (let i = 0; i < r.length; i++) { const u = r[i], v = r[(i + 1) % r.length]; a2 += u[0] * v[1] - v[0] * u[1]; }
        if ((a2 < 0) !== (ri > 0)) r.reverse();
        const cum = [0];
        for (let i = 0; i < r.length; i++) cum.push(cum[i] + dist(r[i], r[(i + 1) % r.length]));
        anneaux.push({ r, cum, L: cum[r.length] });
      });
      const surContour = (p) => {
        let best = null;
        anneaux.forEach((R, ri) => {
          const r = R.r;
          for (let i = 0; i < r.length; i++) {
            const a = r[i], b = r[(i + 1) % r.length], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1e-12;
            const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
            const q = [a[0] + t * dx, a[1] + t * dy], d = dist(q, p);
            if (!best || d < best.d) best = { ri, i, a, b, q, d, s: R.cum[i] + t * Math.sqrt(l2) };
          }
        });
        return best;
      };
      const coinsContour = [];
      for (const R of anneaux) for (const c of R.r) coinsContour.push(c);
      const coinProche = (p, rmax) => { let best = null, bd = rmax; for (const c of coinsContour) { const d = dist(c, p); if (d < bd) { bd = d; best = c; } } return best; };

      // --- grille des étiquettes, bornée au contour
      const bb = polygonsBounds(polys);
      const gx0 = Math.floor(bb.minX / cs) - 2, gx1 = Math.ceil(bb.maxX / cs) + 2;
      const gy0 = Math.floor(bb.minY / cs) - 2, gy1 = Math.ceil(bb.maxY / cs) + 2;
      const dedans = new Set();
      for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) if (inPolygons((gx + 0.5) * cs, (gy + 0.5) * cs, polys)) dedans.add(K(gx, gy));
      const lab = new Map();
      pans.forEach((p, k) => { for (const [x, y] of p.cells) { const kk = K(Math.floor(x / cs), Math.floor(y / cs)); if (dedans.has(kk)) lab.set(kk, k); } });
      const at = (i, j) => { const v = lab.get(K(i, j)); return v === undefined ? -1 : v; };
      const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      const N8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
      // mailles de l'emprise sans point : au pan voisin
      {
        let vides = [...dedans].filter((kk) => !lab.has(kk)).map((kk) => kk.split(',').map(Number));
        for (let pass = 0; pass < 200 && vides.length; pass++) {
          const reste = [], ajouts = [];
          for (const [i, j] of vides) {
            const cnt = new Map();
            for (const [di, dj] of N4) { const v = at(i + di, j + dj); if (v >= 0) cnt.set(v, (cnt.get(v) || 0) + 1); }
            if (!cnt.size) { reste.push([i, j]); continue; }
            ajouts.push([i, j, [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0]]);
          }
          if (!ajouts.length) break;
          for (const [i, j, v] of ajouts) lab.set(K(i, j), v);
          vides = reste;
        }
      }
      // hauteurs plausibles : un pan prolongé sur une zone où le LiDAR a peu de points peut
      // monter au-dessus du faîtage mesuré ou plonger sous l'égout. Ces mailles passent au
      // pan voisin dont le plan, lui, reste dans la plage des hauteurs du toit.
      {
        const zS = res.zSol, hF = res.faitage, hE = res.egout;
        if (Number.isFinite(zS) && Number.isFinite(hF) && Number.isFinite(hE) && hF > hE) {
          const zHaut = zS + hF + 0.6, zBas = zS + Math.max(0, hE - 1.5);
          const plausible = (k, i, j) => { const z = zOf(k, (i + 0.5) * cs, (j + 0.5) * cs); return z <= zHaut && z >= zBas; };
          // seuls les pans qui sortent franchement de la plage (1,2 m au-dessus du faîtage, 2,5 m sous l'égout) sont repris
          const suspect = new Set();
          for (const [kk, k] of lab) {
            const [i, j] = kk.split(',').map(Number), z = zOf(k, (i + 0.5) * cs, (j + 0.5) * cs);
            if (z > zS + hF + 1.2 || z < zS + Math.max(0, hE - 2.5)) suspect.add(k);
          }
          for (let pass = 0; pass < 200 && suspect.size; pass++) {
            const maj = [];
            for (const [kk, k] of lab) {
              if (!suspect.has(k)) continue;
              const [i, j] = kk.split(',').map(Number);
              if (plausible(k, i, j)) continue;
              const cnt = new Map();
              for (const [di, dj] of N8) { const v = at(i + di, j + dj); if (v >= 0 && v !== k && plausible(v, i, j)) cnt.set(v, (cnt.get(v) || 0) + 1); }
              if (!cnt.size) continue;
              maj.push([kk, [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0]]);
            }
            if (!maj.length) break;
            for (const [kk, v] of maj) lab.set(kk, v);
          }
        }
      }
      // deux pans voisins parallèles à moins de 45 cm l'un de l'autre sont le même pan
      // (bandes de vol du LiDAR légèrement décalées) : pas de ressaut, le petit rejoint le grand
      {
        const taille = new Map();
        for (const k of lab.values()) taille.set(k, (taille.get(k) || 0) + 1);
        const touche = new Set();
        for (const [kk, k] of lab) {
          const [i, j] = kk.split(',').map(Number);
          for (const [di, dj] of N4) { const o = at(i + di, j + dj); if (o >= 0 && o !== k) touche.add(Math.min(k, o) + '-' + Math.max(k, o)); }
        }
        const fusion = new Map();
        const racineF = (x) => { while (fusion.has(x)) x = fusion.get(x); return x; };
        for (const key of touche) {
          let [k, o] = key.split('-').map(Number);
          k = racineF(k); o = racineF(o);
          if (k === o || !parallele(k, o)) continue;
          const [grand, petit] = (taille.get(k) || 0) >= (taille.get(o) || 0) ? [k, o] : [o, k];
          let s = 0, n = 0;
          for (const [kk, v] of lab) if (racineF(v) === petit) { const [i, j] = kk.split(',').map(Number); s += Math.abs(zOf(grand, (i + 0.5) * cs, (j + 0.5) * cs) - zOf(petit, (i + 0.5) * cs, (j + 0.5) * cs)); n++; }
          if (n && s / n < 0.45) { fusion.set(petit, grand); taille.set(grand, (taille.get(grand) || 0) + (taille.get(petit) || 0)); }
        }
        if (fusion.size) for (const [kk, v] of [...lab]) lab.set(kk, racineF(v));
      }
      // petits îlots (< 0,8 m²) rendus au pan qui les entoure, puis lissage des bords en dents de scie
      for (let pass = 0; pass < 3; pass++) {
        const vus = new Set();
        let change = false;
        for (const [kk0, k] of [...lab]) {
          if (vus.has(kk0) || lab.get(kk0) !== k) continue;
          const comp = [kk0];
          vus.add(kk0);
          for (let q = 0; q < comp.length; q++) {
            const [i, j] = comp[q].split(',').map(Number);
            for (const [di, dj] of N4) { const nk = K(i + di, j + dj); if (!vus.has(nk) && lab.get(nk) === k) { vus.add(nk); comp.push(nk); } }
          }
          if (comp.length * cs * cs >= 0.8) continue;
          const cnt = new Map();
          for (const c of comp) {
            const [i, j] = c.split(',').map(Number);
            for (const [di, dj] of N8) { const v = at(i + di, j + dj); if (v >= 0 && v !== k) cnt.set(v, (cnt.get(v) || 0) + 1); }
          }
          if (!cnt.size) continue;
          const v = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0];
          for (const c of comp) lab.set(c, v);
          change = true;
        }
        if (!change) break;
      }
      for (let pass = 0; pass < 2; pass++) {
        const maj = [];
        for (const [kk, k] of lab) {
          const [i, j] = kk.split(',').map(Number);
          const cnt = new Map();
          for (const [di, dj] of N8) { const v = at(i + di, j + dj); if (v >= 0) cnt.set(v, (cnt.get(v) || 0) + 1); }
          let best = k, bn = cnt.get(k) || 0;
          for (const [l, n] of cnt) if (n > bn) { best = l; bn = n; }
          if (best !== k && bn >= 6) maj.push([kk, best]);
        }
        if (!maj.length) break;
        for (const [kk, l] of maj) lab.set(kk, l);
      }

      // --- droites candidates : intersection des plans de deux pans voisins (ou ligne du ressaut s'ils sont parallèles)
      const steps = new Map();
      const voisinage = new Map();
      for (const [kk, k] of lab) {
        const [i, j] = kk.split(',').map(Number);
        for (const [di, dj] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
          const o = at(i + di, j + dj);
          if (o < 0 || o === k) continue;
          const key = Math.min(k, o) + '-' + Math.max(k, o);
          if (!voisinage.has(key)) voisinage.set(key, []);
          voisinage.get(key).push([(i + 0.5 + di / 2) * cs, (j + 0.5 + dj / 2) * cs]);
        }
      }
      const rAxe = (axe * Math.PI) / 180;
      const candidates = [];
      // droite ajustée sur la limite observée entre deux pans (calée sur un axe du bâtiment quand elle en est proche)
      const droiteObservee = (ps) => {
        let mx = 0, my = 0;
        for (const p of ps) { mx += p[0]; my += p[1]; }
        mx /= ps.length; my /= ps.length;
        let sxx = 0, sxy = 0, syy = 0;
        for (const p of ps) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
        const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        let d = [Math.cos(ang), Math.sin(ang)];
        for (const c of [[Math.cos(rAxe), Math.sin(rAxe)], [-Math.sin(rAxe), Math.cos(rAxe)]]) {
          const dot = d[0] * c[0] + d[1] * c[1];
          if (Math.abs(dot) > Math.cos((10 * Math.PI) / 180)) { d = dot > 0 ? c : [-c[0], -c[1]]; break; }
        }
        return { A: -d[1], B: d[0], C: d[1] * mx - d[0] * my };
      };
      for (const [key, ps] of voisinage) {
        if (ps.length * cs < 0.6) continue;
        const [k, o] = key.split('-').map(Number);
        if (parallele(k, o)) {
          const L = droiteObservee(ps);
          steps.set(key, L);
          candidates.push(Object.assign({ i: k, j: o, marche: true }, L));
          continue;
        }
        const A = PL[k].a - PL[o].a, B = PL[k].b - PL[o].b, C = PL[k].c - PL[o].c, n = Math.hypot(A, B);
        let m = Infinity;
        if (n > 1e-9) {
          const L = { A: A / n, B: B / n, C: C / n };
          m = 0; for (const p of ps) m += Math.abs(L.A * p[0] + L.B * p[1] + L.C);
          m /= ps.length;
          // une intersection qui passe loin de la limite observée ne la décrit pas : on ne la propose pas
          if (m <= 2.5) candidates.push(Object.assign({ i: k, j: o }, L));
        }
        // limite observée loin de l'intersection des deux plans : une marche (rive au-dessus d'un toit plus bas)
        // (seulement si la marche est vraisemblable : moins de 1,5 m de haut en moyenne)
        if (m > 0.6 && ps.length * cs >= 1.5) {
          let dz = 0; for (const p of ps) dz += Math.abs(zOf(k, p[0], p[1]) - zOf(o, p[0], p[1]));
          if (dz / ps.length <= 1.5) candidates.push(Object.assign({ i: k, j: o, marche: true }, droiteObservee(ps)));
        }
      }

      // --- grille fine (10 cm) découpée par les droites candidates : chaque morceau prend un pan
      const g = 0.1;
      const fx0 = Math.floor(bb.minX / g) - 1, fy0 = Math.floor(bb.minY / g) - 1;
      const FW = Math.ceil(bb.maxX / g) + 2 - fx0, FH = Math.ceil(bb.maxY / g) + 2 - fy0;
      const nl = candidates.length;
      const morceau = new Int32Array(FW * FH).fill(-1);
      const signe = new Uint8Array(FW * FH * Math.max(1, nl));
      for (let v = 0; v < FH; v++) for (let u = 0; u < FW; u++) {
        const x = (fx0 + u + 0.5) * g, y = (fy0 + v + 0.5) * g;
        if (!inPolygons(x, y, polys)) continue;
        const p = v * FW + u;
        morceau[p] = -2;
        for (let l = 0; l < nl; l++) { const L = candidates[l]; signe[p * nl + l] = L.A * x + L.B * y + L.C > 0 ? 1 : 0; }
      }
      const memeSigne = (p, q) => { for (let l = 0; l < nl; l++) if (signe[p * nl + l] !== signe[q * nl + l]) return false; return true; };
      const nbM = [];
      for (let p0 = 0; p0 < FW * FH; p0++) {
        if (morceau[p0] !== -2) continue;
        const id = nbM.length, pile = [p0];
        morceau[p0] = id;
        let n = 0;
        while (pile.length) {
          const p = pile.pop(); n++;
          const u = p % FW, v = (p - u) / FW;
          for (const [du, dv] of N4) {
            const uu = u + du, vv = v + dv;
            if (uu < 0 || vv < 0 || uu >= FW || vv >= FH) continue;
            const q = vv * FW + uu;
            if (morceau[q] === -2 && memeSigne(p, q)) { morceau[q] = id; pile.push(q); }
          }
        }
        nbM.push(n);
      }
      const nM = nbM.length;
      // voix : les mailles du LiDAR tombées dans chaque morceau
      const voix = Array.from({ length: nM }, () => new Map());
      for (let v = 0; v < FH; v++) for (let u = 0; u < FW; u++) {
        const p = v * FW + u, m = morceau[p];
        if (m < 0) continue;
        const k = at(Math.floor(((fx0 + u + 0.5) * g) / cs), Math.floor(((fy0 + v + 0.5) * g) / cs));
        if (k >= 0) voix[m].set(k, (voix[m].get(k) || 0) + 1);
      }
      // voisinage des morceaux : longueur de limite et droite qui les sépare
      const contact = Array.from({ length: nM }, () => new Map());
      for (let v = 0; v < FH; v++) for (let u = 0; u < FW; u++) {
        const p = v * FW + u, m = morceau[p];
        if (m < 0) continue;
        for (const [du, dv] of [[1, 0], [0, 1]]) {
          if (u + du >= FW || v + dv >= FH) continue;
          const q = (v + dv) * FW + u + du, m2 = morceau[q];
          if (m2 < 0 || m2 === m) continue;
          let dl = -1, nd = 0;
          for (let l = 0; l < nl; l++) if (signe[p * nl + l] !== signe[q * nl + l]) { dl = l; nd++; }
          const cle = nd === 1 ? dl : -1;
          for (const [a, b] of [[m, m2], [m2, m]]) {
            const key = b + ':' + cle;
            contact[a].set(key, (contact[a].get(key) || 0) + g);
          }
        }
      }
      // choix du pan de chaque morceau : coller aux points, et ne faire se toucher deux pans que sur leur droite commune
      const LAMBDA = 0.3;
      const etiq = new Int32Array(nM).fill(-1);
      for (let m = 0; m < nM; m++) { let best = -1, bn = 0; for (const [k, n] of voix[m]) if (n > bn) { bn = n; best = k; } etiq[m] = best; }
      for (let pass = 0; pass < 50; pass++) {
        let change = false;
        for (let m = 0; m < nM; m++) {
          if (etiq[m] < 0) { // pas de point : le pan voisin le plus présent
            const cnt = new Map();
            for (const [key, len] of contact[m]) { const o = etiq[+key.split(':')[0]]; if (o >= 0) cnt.set(o, (cnt.get(o) || 0) + len); }
            let best = -1, bl = 0; for (const [k, l] of cnt) if (l > bl) { bl = l; best = k; }
            if (best >= 0) { etiq[m] = best; change = true; }
          }
        }
        for (let m = 0; m < nM; m++) {
          const cands = new Set(voix[m].keys());
          for (const key of contact[m].keys()) { const o = etiq[+key.split(':')[0]]; if (o >= 0) cands.add(o); }
          if (etiq[m] >= 0) cands.add(etiq[m]);
          let best = etiq[m], be = Infinity;
          for (const k of cands) {
            let e = (nbM[m] - (voix[m].get(k) || 0)) * g * g;
            for (const [key, len] of contact[m]) {
              const [o, l] = key.split(':').map(Number), lo = etiq[o];
              if (lo < 0 || lo === k) continue;
              const L = l >= 0 ? candidates[l] : null;
              if (L && ((L.i === k && L.j === lo) || (L.i === lo && L.j === k))) continue;
              e += LAMBDA * len;
            }
            if (e < be - 1e-9 || (Math.abs(e - be) < 1e-9 && k === etiq[m])) { be = e; best = k; }
          }
          if (best !== etiq[m]) { etiq[m] = best; change = true; }
        }
        if (!change) break;
      }
      // la grille des pans devient la grille fine
      lab.clear();
      for (let v = 0; v < FH; v++) for (let u = 0; u < FW; u++) {
        const m = morceau[v * FW + u];
        if (m >= 0 && etiq[m] >= 0) lab.set(K(fx0 + u, fy0 + v), etiq[m]);
      }
      // petits restes (< 0,6 m²) au pan qui les entoure
      for (let pass = 0; pass < 3; pass++) {
        const vus = new Set();
        let change = false;
        for (const [kk0, k] of [...lab]) {
          if (vus.has(kk0) || lab.get(kk0) !== k) continue;
          const comp = [kk0];
          vus.add(kk0);
          for (let q = 0; q < comp.length; q++) {
            const [i, j] = comp[q].split(',').map(Number);
            for (const [di, dj] of N4) { const nk = K(i + di, j + dj); if (!vus.has(nk) && lab.get(nk) === k) { vus.add(nk); comp.push(nk); } }
          }
          if (comp.length * g * g >= 0.6) continue;
          const cnt = new Map();
          for (const c of comp) {
            const [i, j] = c.split(',').map(Number);
            for (const [di, dj] of N4) { const v = at(i + di, j + dj); if (v >= 0 && v !== k) cnt.set(v, (cnt.get(v) || 0) + 1); }
          }
          if (!cnt.size) continue;
          const v = [...cnt.entries()].sort((x, y) => y[1] - x[1])[0][0];
          for (const c of comp) lab.set(c, v);
          change = true;
        }
        if (!change) break;
      }

      // --- limites entre étiquettes : arêtes de la grille, sens tel que `gauche` est à gauche
      const bords = new Map(); // clé -> { a, b, gauche, droite }
      const aretesDe = new Map(); // sommet -> clés des bords qui y touchent
      const ajouterBord = (cle, a, b, gauche, droite) => {
        bords.set(cle, { cle, a, b, gauche, droite });
        for (const v of [a, b]) { const kv = K(v[0], v[1]); if (!aretesDe.has(kv)) aretesDe.set(kv, []); aretesDe.get(kv).push(cle); }
      };
      for (let i = fx0 - 1; i <= fx0 + FW + 1; i++) for (let j = fy0 - 1; j <= fy0 + FH + 1; j++) {
        const dessus = at(i, j), dessous = at(i, j - 1), gche = at(i - 1, j);
        if (dessus !== dessous) ajouterBord('h' + i + ',' + j, [i, j], [i + 1, j], dessus, dessous);
        if (gche !== dessus) ajouterBord('v' + i + ',' + j, [i, j], [i, j + 1], gche, dessus);
      }
      const labelsAutour = (i, j) => new Set([at(i - 1, j - 1), at(i, j - 1), at(i - 1, j), at(i, j)]);
      const noeuds = new Set();
      for (const [kv, cles] of aretesDe) {
        const [i, j] = kv.split(',').map(Number);
        if (cles.length !== 2 || labelsAutour(i, j).size >= 3) noeuds.add(kv);
      }

      // --- chaînes : suites de bords entre deux nœuds, une seule paire d'étiquettes
      const chaines = [], chaineDe = new Map();
      const marcher = (depart, cle0) => {
        const verts = [depart], cles = [];
        let cle = cle0, v = depart;
        let gauche = null, droite = null;
        for (let garde = 0; garde < 100000; garde++) {
          const e = bords.get(cle);
          const sens = e.a[0] === v[0] && e.a[1] === v[1];
          const w = sens ? e.b : e.a;
          if (gauche === null) { gauche = sens ? e.gauche : e.droite; droite = sens ? e.droite : e.gauche; }
          cles.push(cle);
          verts.push(w);
          const kw = K(w[0], w[1]);
          if (noeuds.has(kw)) break;
          const suite = (aretesDe.get(kw) || []).find((c) => c !== cle && !chaineDe.has(c) && !cles.includes(c));
          if (!suite) break;
          cle = suite; v = w;
        }
        const ch = { id: chaines.length, verts, cles, s: K(verts[0][0], verts[0][1]), t: K(verts[verts.length - 1][0], verts[verts.length - 1][1]), gauche, droite };
        chaines.push(ch);
        for (const c of cles) chaineDe.set(c, ch.id);
      };
      for (const kv of noeuds) {
        const v = kv.split(',').map(Number);
        for (const cle of aretesDe.get(kv)) if (!chaineDe.has(cle)) marcher(v, cle);
      }
      for (const [cle, e] of bords) if (!chaineDe.has(cle)) { noeuds.add(K(e.a[0], e.a[1])); marcher(e.a, cle); }

      // --- petites chaînes (≤ 0,5 m, dents de scie) : leurs deux bouts ne font qu'un nœud
      const parent = new Map();
      const racine = (x) => { while (parent.has(x) && parent.get(x) !== x) x = parent.get(x); return x; };
      for (const ch of chaines) {
        if (ch.s === ch.t || ch.cles.length * g > 0.4) continue;
        const a = racine(ch.s), b = racine(ch.t);
        if (a !== b) parent.set(a, b);
        ch.ecrasee = true;
      }
      const noeudsDe = new Map();
      for (const kv of noeuds) { const r = racine(kv); if (!noeudsDe.has(r)) noeudsDe.set(r, []); noeudsDe.get(r).push(kv); }
      for (const ch of chaines) { ch.S = racine(ch.s); ch.T = racine(ch.t); if (ch.S === ch.T && ch.s !== ch.t) ch.ecrasee = true; }

      // --- droites d'appui : intersection de deux plans, ou ligne du ressaut entre deux pans parallèles
      const marchesObs = new Map();
      for (const L of candidates) if (L.marche && !parallele(L.i, L.j)) marchesObs.set(Math.min(L.i, L.j) + '-' + Math.max(L.i, L.j), L);
      const appui = (k, o) => {
        if (k < 0 || o < 0) return null;
        if (parallele(k, o)) return steps.get(Math.min(k, o) + '-' + Math.max(k, o)) || null;
        const mo = marchesObs.get(Math.min(k, o) + '-' + Math.max(k, o));
        if (mo && !candidates.some((L) => !L.marche && ((L.i === k && L.j === o) || (L.i === o && L.j === k)))) return mo;
        const A = PL[k].a - PL[o].a, B = PL[k].b - PL[o].b, C = PL[k].c - PL[o].c, n = Math.hypot(A, B);
        return n < 1e-9 ? null : { A: A / n, B: B / n, C: C / n };
      };
      const interDroites = (L1, L2) => {
        const det = L1.A * L2.B - L2.A * L1.B;
        if (Math.abs(det) < 0.05) return null; // presque parallèles : point mal défini
        return [(-L1.C * L2.B + L2.C * L1.B) / det, (-L1.A * L2.C + L2.A * L1.C) / det];
      };
      const moindresCarres = (Ls) => {
        let a = 0, b = 0, c = 0, d = 0, e = 0;
        for (const L of Ls) { a += L.A * L.A; b += L.A * L.B; c += L.B * L.B; d -= L.A * L.C; e -= L.B * L.C; }
        const det = a * c - b * b;
        if (det < 0.05) return null;
        return [(d * c - b * e) / det, (a * e - b * d) / det];
      };
      const surDroite = (p, L) => { const f = L.A * p[0] + L.B * p[1] + L.C; return [p[0] - f * L.A, p[1] - f * L.B]; };
      const droiteSeg = (a, b) => { const A = b[1] - a[1], B = -(b[0] - a[0]), n = Math.hypot(A, B) || 1e-12; return { A: A / n, B: B / n, C: -(A * a[0] + B * a[1]) / n }; };

      // --- position de chaque nœud
      const pos = new Map();
      for (const [r, kvs] of noeudsDe) {
        let rx = 0, ry = 0;
        for (const kv of kvs) { const [i, j] = kv.split(',').map(Number); rx += i * g; ry += j * g; }
        const brut = [rx / kvs.length, ry / kvs.length];
        const paires = new Map();
        for (const ch of chaines) {
          if (ch.ecrasee || (ch.S !== r && ch.T !== r)) continue;
          paires.set(Math.min(ch.gauche, ch.droite) + '|' + Math.max(ch.gauche, ch.droite), [ch.gauche, ch.droite]);
        }
        const auBord = [...paires.values()].some(([g, d]) => g < 0 || d < 0);
        const droites = [...paires.values()].map(([g, d]) => appui(g, d)).filter(Boolean);
        const pansIci = [...new Set([...paires.values()].flat().filter((l) => l >= 0))];
        let p = brut;
        if (auBord) {
          const sc = surContour(brut);
          if (sc) {
            const Lc = droiteSeg(sc.a, sc.b);
            const cands = droites.map((L) => interDroites(L, Lc)).filter((x) => x && dist(x, brut) < 1.2);
            if (cands.length) {
              const m = [cands.reduce((t, x) => t + x[0], 0) / cands.length, cands.reduce((t, x) => t + x[1], 0) / cands.length];
              p = surContour(m).q;
            } else p = sc.q;
            const c = coinProche(p, 0.35);
            if (c) p = c;
          }
        } else if (droites.length >= 2) {
          let x = null;
          if (pansIci.length === 3 && !pansIci.some((a, i) => pansIci.some((b, j) => i < j && parallele(a, b)))) x = interDroites(appui(pansIci[0], pansIci[1]), appui(pansIci[0], pansIci[2]));
          if (!x || dist(x, brut) > 1.2) x = moindresCarres(droites);
          if (x && dist(x, brut) < 1.2) p = x;
          else { const y = surDroite(brut, droites[0]); if (dist(y, brut) < 1.2) p = y; }
        } else if (droites.length === 1) {
          const y = surDroite(brut, droites[0]);
          if (dist(y, brut) < 1.2) p = y;
        }
        pos.set(r, p);
      }

      // --- tracé de chaque chaîne (sens canonique S -> T), calculé une seule fois
      const xy = ([i, j]) => [i * g, j * g];
      function dp(ptsIn, tol) {
        if (ptsIn.length < 3) return ptsIn.slice();
        const a = ptsIn[0], b = ptsIn[ptsIn.length - 1], L = dist(a, b) || 1e-9;
        let im = -1, dm = 0;
        for (let i = 1; i < ptsIn.length - 1; i++) {
          const d = Math.abs((b[0] - a[0]) * (a[1] - ptsIn[i][1]) - (a[0] - ptsIn[i][0]) * (b[1] - a[1])) / L;
          if (d > dm) { dm = d; im = i; }
        }
        if (dm <= tol) return [a, b];
        return dp(ptsIn.slice(0, im + 1), tol).slice(0, -1).concat(dp(ptsIn.slice(im), tol));
      }
      const traces = new Map();
      const trace = (ch) => {
        if (traces.has(ch.id)) return traces.get(ch.id);
        const P0 = pos.get(ch.S), P1 = pos.get(ch.T);
        let pts;
        if (ch.gauche < 0 || ch.droite < 0) {
          // le long du contour, coins compris
          const a = surContour(P0), b = surContour(P1);
          const echant = [0.25, 0.5, 0.75].map((f) => surContour(xy(ch.verts[Math.floor(f * (ch.verts.length - 1))])));
          const longGrille = ch.cles.length * g;
          if (!a || !b || a.ri !== b.ri) pts = [P0, P1];
          else {
            const R = anneaux[a.ri], L = R.L;
            const av = (x) => (((x - a.s) % L) + L) % L, ar = (x) => (((a.s - x) % L) + L) % L;
            const ferme = ch.S === ch.T;
            // sens du parcours : celui qui passe par les mailles de la chaîne, et le plus court si les deux conviennent
            const okAv = echant.every((e) => e && e.ri === a.ri && av(e.s) <= av(b.s) + 0.05);
            const okAr = echant.every((e) => e && e.ri === a.ri && ar(e.s) <= ar(b.s) + 0.05);
            let sens = okAv && !okAr ? 1 : okAr && !okAv ? -1 : (av(b.s) <= ar(b.s) ? 1 : -1);
            if (ferme) sens = 1;
            const longueur = ferme ? L : sens > 0 ? av(b.s) : ar(b.s);
            if (!ferme && longueur > 1.6 * longGrille + 2) sens = -sens; // le contour ne fait pas le tour du toit pour une petite chaîne
            const fin = ferme ? L : (sens > 0 ? av(b.s) : ar(b.s));
            const coins = [];
            R.r.forEach((c, i) => { const t = sens > 0 ? av(R.cum[i]) : ar(R.cum[i]); if (t > 0.03 && t < fin - 0.03) coins.push([t, c]); });
            coins.sort((u, v) => u[0] - v[0]);
            pts = [P0, ...coins.map((c) => c[1]), P1];
          }
        } else {
          const g = ch.verts.map(xy);
          const L = appui(ch.gauche, ch.droite);
          let dev = 0;
          const l = dist(P0, P1) || 1e-9;
          for (const q of g) dev = Math.max(dev, Math.abs((P1[0] - P0[0]) * (P0[1] - q[1]) - (P0[0] - q[0]) * (P1[1] - P0[1])) / l);
          if (ch.S !== ch.T && dev < 0.9) pts = [P0, P1];
          else {
            const s = dp(g, 0.35);
            s[0] = P0; s[s.length - 1] = P1;
            for (let i = 1; i < s.length - 1; i++) if (L) { const y = surDroite(s[i], L); if (dist(y, s[i]) < 0.5) s[i] = y; }
            pts = s;
          }
        }
        traces.set(ch.id, pts);
        return pts;
      };

      // --- faces : chaque morceau de pan est bordé par une suite de chaînes
      const faces2d = [];
      pans.forEach((p, k) => {
        const next = new Map();
        for (const e of bords.values()) {
          if (e.gauche === k) { const s = K(e.a[0], e.a[1]); if (!next.has(s)) next.set(s, []); next.get(s).push({ e, w: e.b }); }
          else if (e.droite === k) { const s = K(e.b[0], e.b[1]); if (!next.has(s)) next.set(s, []); next.get(s).push({ e, w: e.a }); }
        }
        const vus = new Set();
        for (const [s0, outs0] of next) {
          for (const o0 of outs0) {
            if (vus.has(o0.e.cle)) continue;
            const boucle = [];
            let cur = o0, garde = 0;
            while (cur && !vus.has(cur.e.cle) && garde++ < 100000) {
              vus.add(cur.e.cle);
              boucle.push(cur.e.cle);
              const outs = next.get(K(cur.w[0], cur.w[1])) || [];
              cur = outs.find((o) => !vus.has(o.e.cle)) || null;
            }
            // aire de la boucle sur la grille (sens trigonométrique = morceau de pan)
            let a2 = 0, v = s0.split(',').map(Number);
            for (const cle of boucle) {
              const e = bords.get(cle), w = e.a[0] === v[0] && e.a[1] === v[1] ? e.b : e.a;
              a2 += v[0] * w[1] - w[0] * v[1]; v = w;
            }
            if ((a2 * g * g) / 2 < 0.6) continue;
            // suite de chaînes (une boucle peut commencer au milieu d'une chaîne)
            const seq = [];
            for (const cle of boucle) { const id = chaineDe.get(cle); if (!seq.length || seq[seq.length - 1] !== id) seq.push(id); }
            if (seq.length > 1 && seq[0] === seq[seq.length - 1]) seq.pop();
            const pts = [], nds = new Set();
            const pousser = (q, nd) => { const last = pts[pts.length - 1]; if (!last || dist(q, last) > 0.05) { pts.push(q); if (nd) nds.add(pts.length - 1); } else if (nd) nds.add(pts.length - 1); };
            for (const id of seq) {
              const ch = chaines[id];
              if (ch.ecrasee) continue;
              let t = trace(ch);
              if (ch.droite === k && ch.gauche !== k) t = t.slice().reverse();
              t.forEach((q, i) => pousser(q, i === 0 || i === t.length - 1));
            }
            while (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 0.05) pts.pop();
            // nettoyage : pointes et sommets alignés (sauf les nœuds, partagés avec les voisins)
            for (let fini = false; !fini && pts.length > 3;) {
              fini = true;
              for (let i = 0; i < pts.length && pts.length > 3; i++) {
                const a = pts[(i - 1 + pts.length) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
                const ux = a[0] - b[0], uy = a[1] - b[1], vx = c[0] - b[0], vy = c[1] - b[1];
                const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
                const pointe = lu < 0.05 || lv < 0.05 || (ux * vx + uy * vy) / (lu * lv) > Math.cos((4 * Math.PI) / 180);
                if (pointe) { pts.splice(i, 1); fini = false; break; }
              }
            }
            if (pts.length >= 3 && ringArea(pts) >= 0.5) faces2d.push({ pan: k, pts });
          }
        }
      });

      // --- marches : limite entre deux pans qui ne passe pas par leur intersection
      // (ressaut entre pans parallèles, rive d'un toit au-dessus d'un toit plus bas).
      // Là, chaque pan garde sa hauteur et un petit mur ferme l'écart.
      const marcheEn = new Map();
      for (const ch of chaines) {
        if (ch.ecrasee || ch.gauche < 0 || ch.droite < 0) continue;
        const k = ch.gauche, o = ch.droite, t = trace(ch);
        let ecart = 0;
        for (const q of t) ecart = Math.max(ecart, Math.abs(zOf(k, q[0], q[1]) - zOf(o, q[0], q[1])));
        // marche reconnue : pans parallèles, ou limite observée retenue comme marche vraisemblable ;
        // ailleurs, une limite mal placée est refermée (les pans y partagent la même hauteur)
        ch.marche = (parallele(k, o) && ecart < 2.5) || (marchesObs.has(Math.min(k, o) + '-' + Math.max(k, o)) && ecart > 0.35 && ecart < 2.5);
        if (!ch.marche) continue;
        const pk = Math.min(k, o) + '-' + Math.max(k, o);
        for (const q of t) { const c = Math.round(q[0] * 200) + ',' + Math.round(q[1] * 200); if (!marcheEn.has(c)) marcheEn.set(c, new Set()); marcheEn.get(c).add(pk); }
      }

      // --- hauteur de chaque sommet : commune à tous les pans qui s'y touchent (sauf de part et d'autre d'une marche)
      const cleXY = (q) => Math.round(q[0] * 200) + ',' + Math.round(q[1] * 200);
      const pansAuSommet = new Map();
      for (const f of faces2d) for (const q of f.pts) { const c = cleXY(q); if (!pansAuSommet.has(c)) pansAuSommet.set(c, new Set()); pansAuSommet.get(c).add(f.pan); }
      const zCache = new Map();
      const zAu = (q, k) => {
        const c = cleXY(q) + '#' + k;
        if (zCache.has(c)) return zCache.get(c);
        const ks = [...(pansAuSommet.get(cleXY(q)) || new Set([k]))];
        if (!ks.includes(k)) ks.push(k);
        const z = new Map(ks.map((o) => [o, zOf(o, q[0], q[1])]));
        // groupes de pans qui se rejoignent vraiment à ce sommet
        const grp = new Map(ks.map((o) => [o, o]));
        const rac = (x) => { while (grp.get(x) !== x) x = grp.get(x); return x; };
        const marches = marcheEn.get(cleXY(q));
        for (const a of ks) for (const b of ks) {
          if (a >= b) continue;
          const dz = Math.abs(z.get(a) - z.get(b));
          if (marches && marches.has(a + '-' + b) && dz > 0.05) continue;
          if (!parallele(a, b) || dz < 0.12) grp.set(rac(a), rac(b));
        }
        const r = rac(k), membres = ks.filter((o) => rac(o) === r);
        const zm = membres.reduce((t, o) => t + z.get(o), 0) / membres.length;
        zCache.set(c, zm);
        return zm;
      };
      const faces = faces2d.map((f) => ({ pan: f.pan, pts: f.pts.map((q) => [q[0], q[1], zAu(q, f.pan)]) }));

      // --- arêtes typées, lues sur les chaînes
      const aretes = [], murs = [];
      for (const ch of chaines) {
        if (ch.ecrasee) continue;
        const k = ch.gauche, o = ch.droite;
        if (k < 0 && o < 0) continue;
        const t = trace(ch);
        for (let i = 0; i + 1 < t.length; i++) {
          const p = t[i], q = t[i + 1], l2 = dist(p, q);
          if (l2 < 0.05) continue;
          if (k < 0 || o < 0) {
            const pan = k >= 0 ? k : o;
            const a = [p[0], p[1], zAu(p, pan)], b = [q[0], q[1], zAu(q, pan)];
            const horiz = Math.abs(b[2] - a[2]) / l2 < Math.tan((8 * Math.PI) / 180);
            aretes.push({ type: horiz ? 'egout' : 'rive', a, b, long: Math.hypot(l2, b[2] - a[2]), paire: null, pan });
          } else if (ch.marche) {
            const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], haut = zOf(k, m[0], m[1]) >= zOf(o, m[0], m[1]) ? k : o, bas = haut === k ? o : k;
            const zh = [zAu(p, haut), zAu(q, haut)], zb = [zAu(p, bas), zAu(q, bas)];
            if (Math.max(zh[0] - zb[0], zh[1] - zb[1]) > 0.05 && Math.max(zh[0] - zb[0], zh[1] - zb[1]) < 2.5) murs.push({ pans: [haut, bas], pts: [[p[0], p[1], zh[0]], [q[0], q[1], zh[1]], [q[0], q[1], zb[1]], [p[0], p[1], zb[0]]] });
            const a = [p[0], p[1], zAu(p, haut)], b = [q[0], q[1], zAu(q, haut)];
            const horiz = Math.abs(b[2] - a[2]) / l2 < Math.tan((8 * Math.PI) / 180);
            aretes.push({ type: horiz ? 'egout' : 'rive', a, b, long: Math.hypot(l2, b[2] - a[2]), paire: Math.min(k, o) + '-' + Math.max(k, o), pan: haut });
          } else {
            const a = [p[0], p[1], zAu(p, k)], b = [q[0], q[1], zAu(q, k)];
            const dx = q[0] - p[0], dy = q[1] - p[1];
            // côté du pan de gauche : sous la ligne si l'arête est saillante (faîtage, arêtier), au-dessus si rentrante (noue)
            const ix = (p[0] + q[0]) / 2 - (dy / l2) * 0.5, iy = (p[1] + q[1]) / 2 + (dx / l2) * 0.5;
            const saillante = zOf(k, ix, iy) < zOf(o, ix, iy);
            const horiz = Math.abs(b[2] - a[2]) / l2 < Math.tan((8 * Math.PI) / 180);
            aretes.push({ type: saillante ? (horiz ? 'faitage' : 'arretier') : 'noue', a, b, long: Math.hypot(l2, b[2] - a[2]), paire: Math.min(k, o) + '-' + Math.max(k, o), pan: k });
          }
        }
      }
      // tronçons alignés bout à bout : une seule arête
      for (let fusion = true; fusion;) {
        fusion = false;
        boucle: for (let i = 0; i < aretes.length; i++) for (let j = i + 1; j < aretes.length; j++) {
          const e = aretes[i], f = aretes[j];
          if (e.type !== f.type || e.paire !== f.paire || (e.paire === null && e.pan !== f.pan)) continue;
          for (const [p0, p1, q0, q1] of [[e.a, e.b, f.a, f.b], [e.a, e.b, f.b, f.a], [e.b, e.a, f.a, f.b], [e.b, e.a, f.b, f.a]]) {
            if (Math.hypot(p1[0] - q0[0], p1[1] - q0[1], p1[2] - q0[2]) > 0.05) continue;
            const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], v = [q1[0] - q0[0], q1[1] - q0[1], q1[2] - q0[2]];
            const nu = Math.hypot(...u), nv = Math.hypot(...v);
            if (!nu || !nv || (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (nu * nv) < Math.cos((6 * Math.PI) / 180)) continue;
            aretes[i] = { type: e.type, a: p0, b: q1, long: Math.hypot(q1[0] - p0[0], q1[1] - p0[1], q1[2] - p0[2]), paire: e.paire, pan: e.pan };
            aretes.splice(j, 1);
            fusion = true;
            break boucle;
          }
        }
      }

      const lineaires = { faitage: 0, arretier: 0, noue: 0, egout: 0, rive: 0 };
      for (const e of aretes) if (e.type in lineaires) lineaires[e.type] += e.long;
      const aireFaces = faces.reduce((s, f) => s + ringArea(f.pts.map((q) => [q[0], q[1]])), 0);
      return { faces, murs, aretes, lineaires, couverture: aireFaces / Math.max(emprise, 1), contour: polys, axe, _steps: steps };
    };

    let M = construire();
    // Seconde passe : égouts au même niveau, mesurés sur la maquette elle-même.
    // Hauteur d'égout d'un pan = point bas de sa plus longue arête de mur (égout, sinon rive quasi horizontale).
    const zEg = pans.map(() => NaN);
    for (let k = 0; k < pans.length; k++) {
      const murs = M.aretes.filter((e) => e.pan === k && !e.paire && (e.type === 'egout' || e.type === 'rive'));
      const eg = murs.filter((e) => e.type === 'egout');
      const cand = eg.length ? eg : murs.filter((e) => Math.abs(e.a[2] - e.b[2]) <= 0.5);
      if (!cand.length) continue;
      const ref = cand.reduce((u, v) => (v.long > u.long ? v : u));
      zEg[k] = Math.min(ref.a[2], ref.b[2]);
    }
    const ordre2 = zEg.map((_, k) => k).filter((k) => Number.isFinite(zEg[k])).sort((i, j) => zEg[i] - zEg[j]);
    const decal = pans.map(() => 0);
    let grp = [];
    const appliquer = () => {
      if (grp.length >= 2) {
        const m = grp.reduce((t, k) => t + zEg[k], 0) / grp.length;
        for (const k of grp) decal[k] = m - zEg[k];
      }
      grp = [];
    };
    for (const k of ordre2) {
      if (grp.length && zEg[k] - zEg[grp[grp.length - 1]] > 0.4) appliquer();
      // deux pans parallèles séparés par un ressaut sont à des hauteurs différentes par construction
      if (grp.some((g) => M._steps.has(Math.min(g, k) + '-' + Math.max(g, k)))) continue;
      grp.push(k);
    }
    appliquer();
    if (decal.some((d) => Math.abs(d) > 0.02)) {
      decal.forEach((d, k) => { PL[k].c += d; });
      M = construire();
    }
    delete M._steps;
    return M;
  }

  const CARDINAUX = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  function cardinal(az) {
    return CARDINAUX[Math.round((((az % 360) + 360) % 360) / 45) % 8];
  }

  /**
   * Recale l'emprise BD TOPO sur le LiDAR.
   *
   * Les contours BD TOPO sont souvent décalés de 1 à 3 m par rapport au nuage
   * (mesuré à Bernières : un pan entier coupé net par le contour). On cherche la
   * translation qui met le plus de points « bâtiment » dedans et le moins de
   * points sol/végétation. Renvoie la géométrie décalée et le décalage appliqué.
   */
  function recalerEmprise(P, geom, { portee = 2.5, pas = 0.25 } = {}) {
    const polys = toPolygons(geom);
    const bb = polygonsBounds(polys);
    const solZ = [];
    for (let i = 0; i < P.count; i++) if (P.cls[i] === 2) solZ.push(P.z[i]);
    const zSol = solZ.length ? median(solZ) : -Infinity;

    // Masque de l'emprise au pas `pas`, avec une marge de `portee`.
    const ox = bb.minX - portee, oy = bb.minY - portee;
    const nx = Math.ceil((bb.maxX - bb.minX + 2 * portee) / pas);
    const ny = Math.ceil((bb.maxY - bb.minY + 2 * portee) / pas);
    const mask = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (inPolygons(ox + (i + 0.5) * pas, oy + (j + 0.5) * pas, polys)) mask[j * nx + i] = 1;
    }
    // Points utiles autour : +1 bâtiment en hauteur, -1 sol ou végétation.
    const px = [], py = [], pw = [];
    for (let i = 0; i < P.count; i++) {
      const x = P.x[i], y = P.y[i];
      if (x < bb.minX - 2 * portee || x > bb.maxX + 2 * portee || y < bb.minY - 2 * portee || y > bb.maxY + 2 * portee) continue;
      const c = P.cls[i];
      let w = 0;
      if (c === 6 && P.z[i] > zSol + 1.5) w = 1;
      else if (c >= 2 && c <= 5) w = -1;
      if (!w) continue;
      px.push(x); py.push(y); pw.push(w);
    }
    const steps = Math.round(portee / pas);
    let best = { dx: 0, dy: 0, score: -Infinity }, score0 = 0;
    for (let sx = -steps; sx <= steps; sx++) for (let sy = -steps; sy <= steps; sy++) {
      const dx = sx * pas, dy = sy * pas;
      let s = 0;
      for (let k = 0; k < px.length; k++) {
        // Point dans l'emprise décalée <=> point - décalage dans l'emprise d'origine.
        const i = Math.floor((px[k] - dx - ox) / pas), j = Math.floor((py[k] - dy - oy) / pas);
        if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
        if (mask[j * nx + i]) s += pw[k];
      }
      if (sx === 0 && sy === 0) score0 = s;
      const better = s > best.score || (s === best.score && Math.hypot(dx, dy) < Math.hypot(best.dx, best.dy));
      if (better) best = { dx, dy, score: s };
    }
    // On ne bouge que si le gain est net (évite un recalage sur du bruit).
    const nBat = pw.filter((w) => w > 0).length;
    if (best.score - score0 < Math.max(10, 0.06 * nBat)) best = { dx: 0, dy: 0, score: score0 };
    const shift = (ring) => ring.map((c) => [c[0] + best.dx, c[1] + best.dy]);
    const shifted = { type: 'MultiPolygon', coordinates: polys.map((rings) => rings.map(shift)) };
    return { geom: shifted, dx: best.dx, dy: best.dy, gain: best.score - score0 };
  }

  root.EV3 = {
    parseHeader, parseHierarchyPage, keyBoundsXY, loadCopcBox,
    toPolygons, inPolygons, polygonsArea, polygonsBounds,
    fitPlane, planeZ, analyseRoof, recalerEmprise, panOutline, modeleToit, regulariserContour, axeBatiment, cardinal, median, quantile, DEFAULTS,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);

