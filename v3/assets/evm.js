
/*
 * Everest Mètre — maquette LiDAR pour la carte 2D de l'appli.
 * Charge le nuage LiDAR HD (COPC) autour des bâtiments choisis, puis construit
 * la maquette propre (EV3.modeleToit). Renvoie pans et arêtes en lon/lat, prêts
 * à dessiner par-dessus la photo : un dessin reste net à tous les zooms.
 * proj4 et laz-perf ne sont chargés qu'au premier besoin.
 */
(function () {
  'use strict';
  const GEOPF = 'https://data.geopf.fr';
  const CDN_LAZ = 'https://cdn.jsdelivr.net/npm/laz-perf@0.0.7/lib/web/';
  const CDN_PROJ = 'https://cdn.jsdelivr.net/npm/proj4@2.12.1/dist/proj4.js';
  const L93 = '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
  const COUCHES = ['IGNF_LIDAR-HD_METADONNEE:metadata', 'IGNF_NUAGES-DE-POINTS-LIDAR-HD:dalle'];
  const MARGE = 12; // m autour des bâtiments : il faut du sol pour la hauteur

  const charger = (src) => new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = ok; s.onerror = () => ko(new Error('chargement ' + src));
    document.head.appendChild(s);
  });

  let projP = null;
  function proj() {
    if (!projP) {
      projP = (async () => {
        if (!window.proj4) await charger(CDN_PROJ);
        window.proj4.defs('EPSG:2154', L93);
        return window.proj4;
      })().catch((e) => { projP = null; throw e; });
    }
    return projP;
  }

  let libs = null;
  function bibliotheques() {
    if (!libs) {
      libs = (async () => {
        await proj();
        if (!window.createLazPerf) await charger(CDN_LAZ + 'laz-perf.js');
        return window.createLazPerf({ locateFile: (f) => CDN_LAZ + f });
      })().catch((e) => { libs = null; throw e; });
    }
    return libs;
  }

  async function fetchRange(url, debut, fin) {
    const ctl = new AbortController();
    const r = await fetch(url, { headers: { Range: 'bytes=' + debut + '-' + fin }, signal: ctl.signal });
    if (r.status !== 206) { ctl.abort(); throw new Error('lecture LiDAR refusée (HTTP ' + r.status + ')'); }
    return new Uint8Array(await r.arrayBuffer());
  }

  async function dalles(box) {
    const bbox = box.minX + ',' + box.minY + ',' + box.maxX + ',' + box.maxY + ',EPSG:2154';
    for (const couche of COUCHES) {
      const p = new URLSearchParams({ SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature', TYPENAMES: couche, SRSNAME: 'EPSG:2154', OUTPUTFORMAT: 'application/json', COUNT: '8', BBOX: bbox });
      let r;
      try { r = await fetch(GEOPF + '/wfs/ows?' + p); } catch (e) { continue; }
      if (!r.ok) continue; // couche renommée : on essaie la suivante
      const j = await r.json();
      return (j.features || []).map((f) => { const p = f.properties || {}; return { url: p.url || p.url_npl, date: p.date_debut_acquisition || null }; }).filter((d) => d.url);
    }
    throw new Error('index des dalles LiDAR indisponible');
  }

  /**
   * anneaux : [{ id, ring: [[lon, lat], ...] }] (contours des bâtiments choisis).
   * Renvoie { modeles: [...] } aligné sur anneaux (null quand la maquette n'est pas fiable),
   * ou { erreur } quand le LiDAR ne couvre pas le secteur.
   */
  // Aire vraie d'une face plane en 3D
  function aire3d(pts) {
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      sx += (a[1] - b[1]) * (a[2] + b[2]); sy += (a[2] - b[2]) * (a[0] + b[0]); sz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return Math.hypot(sx, sy, sz) / 2;
  }

  /**
   * anneaux : [{ id, ring: [[lon, lat], ...] }] (contours des bâtiments choisis).
   * voisins : [[lon, lat], ...][] (autres bâtiments BD TOPO : un côté qui les touche est mitoyen).
   * Renvoie { modeles: [...] } aligné sur anneaux. Chaque modèle porte la MESURE du toit
   * (surface pan par pan, débords lus dans le nuage) et, quand elle est cohérente, la
   * MAQUETTE (faces et arêtes typées). null quand le LiDAR ne voit pas le bâtiment.
   */
  async function maquettes(anneaux, voisins, avance) {
    const pas = (x) => { try { if (avance) avance(x); } catch (e) {} };
    if (!window.EV3) throw new Error('moteur EV3 absent');
    const EV3 = window.EV3;
    const laz = await bibliotheques();
    const p4 = window.proj4;
    const versL93 = (ring) => {
      const r = ring.map(([lon, lat]) => p4('EPSG:4326', 'EPSG:2154', [lon, lat]));
      const f = r[0], l = r[r.length - 1];
      if (r.length && (f[0] !== l[0] || f[1] !== l[1])) r.push([f[0], f[1]]);
      return { type: 'Polygon', coordinates: [r] };
    };
    const geoms = anneaux.map((a) => versL93(a.ring));
    const vgeoms = (voisins || []).filter((r) => r && r.length > 2).map(versL93);
    const bb = EV3.polygonsBounds(geoms.map((g) => g.coordinates));
    const box = { minX: bb.minX - MARGE, minY: bb.minY - MARGE, maxX: bb.maxX + MARGE, maxY: bb.maxY + MARGE };
    pas(0.06);
    const tuiles = await dalles(box);
    pas(0.12);
    if (!tuiles.length) return { erreur: 'nocov', modeles: anneaux.map(() => null) };
    const parts = [];
    // avancement du téléchargement : chaque morceau reçu rapproche de la fin de la dalle en cours
    let fait = 0.12;
    for (let i = 0; i < tuiles.length; i++) {
      const fin = 0.12 + 0.62 * (i + 1) / tuiles.length;
      const lire = async (u, a, b) => { const r = await fetchRange(u, a, b); fait += (fin - fait) * 0.18; pas(fait); return r; };
      parts.push(await EV3.loadCopcBox(tuiles[i].url, box, { fetchRange: lire, lazPerf: laz }));
      fait = fin; pas(fait);
    }
    pas(0.76);
    await new Promise((ok) => setTimeout(ok, 40)); // laisse l'écran afficher l'étape avant le calcul
    const n = parts.reduce((s, p) => s + p.count, 0);
    const P = { x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n), cls: new Uint8Array(n), count: n };
    let k = 0;
    for (const p of parts) { P.x.set(p.x, k); P.y.set(p.y, k); P.z.set(p.z, k); P.cls.set(p.cls, k); k += p.count; }
    const inv = (x, y) => p4('EPSG:2154', 'EPSG:4326', [x, y]);
    const date = tuiles.map((t) => t.date).filter(Boolean)[0] || null;
    const modeles = geoms.map((g) => {
      try {
        const rec = EV3.recalerEmprise(P, g);
        // les voisins ont le même décalage BD TOPO que le bâtiment
        const vs = vgeoms.map((v) => ({ type: 'MultiPolygon', coordinates: EV3.toPolygons(v).map((p) => p.map((r) => r.map(([x, y]) => [x + rec.dx, y + rec.dy]))) }));
        const res = EV3.analyseRoof(P, rec.geom, { voisins: vs });
        if (!res.pans.length) return null;
        const D = res.debord;
        const alertes = [];
        const sansPt = res.surfaceSansPan / Math.max(1, res.emprise);
        if (sansPt > 0.1) alertes.push(Math.round(res.surfaceSansPan) + ' m² sans point LiDAR (ardoise sombre, arbre) comptés au pan voisin');
        if (res.pointsExpliques / Math.max(1, res.pointsToit) < 0.8) alertes.push('lucarnes, cheminées ou végétation : à vérifier sur place');
        if (D && D.partMesuree < 0.5) alertes.push('débords peu lisibles sur le relevé');
        if (res.surfaceHorsBatiment > 3) alertes.push(Math.round(res.surfaceHorsBatiment) + ' m² de l\'emprise cadastrale sans toit (retirés)');
        const mesure = {
          surfacePans: res.surfaceReelle,
          debordReel: D ? D.surfaceReelle : 0, debordSol: D ? D.surfaceSol : 0,
          debordMoyen: D ? D.moyen : null, kDebord: D ? D.kDebord : 0, kCoin: D ? D.kCoin : 0,
          surfaceToiture: res.surfaceToiture, emprise: res.emprise,
          pans: res.pans.map((p) => { let sx = 0, sy = 0; for (const c of p.cells) { sx += c[0]; sy += c[1]; } const nc = Math.max(1, p.cells.length); return { pente: p.pente, az: p.azimut, sol: p.surfaceSol, reel: p.surfaceReelle, rampant: p.rampant, h: EV3.planeZ(p.plane, sx / nc, sy / nc) - res.zSol }; }),
          hEgout: res.egout, hFaitage: res.faitage, date, alertes,
        };
        // Maquette dessinée sur le contour du toit mesuré, gardée seulement si elle
        // colle à la mesure (sinon seuls la surface et les pans sont donnés).
        let m = null;
        try {
          const cg = D && D.contourMesure ? { type: 'MultiPolygon', coordinates: D.contourMesure } : rec.geom;
          const mm = EV3.modeleToit(res, cg);
          const a3 = mm.faces.reduce((s, f) => s + aire3d(f.pts), 0);
          if (mm.faces.length && mm.couverture > 0.85 && mm.couverture < 1.15 && Math.abs(a3 / Math.max(1, res.surfaceToiture) - 1) < 0.08) m = mm;
        } catch (e) { console.warn('[maquette]', e); }
        const contour = (D && D.contourMesure ? D.contourMesure : EV3.toPolygons(rec.geom)).map((rings) => rings[0].map((q) => inv(q[0], q[1])));
        return {
          mesure, contour,
          faces: m ? m.faces.map((f) => ({ pan: f.pan, ll: f.pts.map((q) => inv(q[0], q[1])), z: f.pts.map((q) => Math.round(q[2] * 100) / 100) })) : [],
          aretes: m ? m.aretes.map((e) => ({ type: e.type, long: e.long, a: inv(e.a[0], e.a[1]), b: inv(e.b[0], e.b[1]) })) : [],
          lineaires: m ? m.lineaires : null,
          surface: res.surfaceToiture,
        };
      } catch (e) {
        console.warn('[mesure LiDAR]', e);
        return null;
      }
    });
    return { modeles, octets: parts.reduce((s, p) => s + p.bytes, 0) };
  }

  /*
   * Photo 5 cm du PCRS (flux national IGN des PCRS publiés en données ouvertes).
   * Là où une collectivité l'a publiée, elle prend le relais de la photo 20 cm au zoom fin ;
   * ailleurs le flux répond 404 et la tuile reste vide. La couverture s'étend toute seule.
   * Le flux ne sert le 5 cm qu'en Lambert 93 : chaque tuile est demandée en L93 puis recalée
   * sur la carte (rotation de quelques degrés entre les deux projections).
   */
  const URL_PCRS = 'https://pcrs-proxy.ign.fr/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=pcrs_wms&STYLES=&CRS=EPSG:2154&FORMAT=image/png&TRANSPARENT=true';
  function couchePCRS(L) {
    const Couche = L.GridLayer.extend({
      // en dessous du niveau 20 le flux renvoie une photo de repli partout : on ne l'interroge qu'au zoom fin
      options: { minZoom: 20, maxZoom: 22, maxNativeZoom: 21, keepBuffer: 2, zIndex: 2 },
      createTile(coords, done) {
        const tile = document.createElement('canvas');
        tile.width = tile.height = 256;
        this._dessiner(coords, tile).then(
          (ok) => { tile._pcrs = ok; done(ok ? null : new Error('pas de PCRS ici'), tile); },
          (e) => done(e, tile));
        return tile;
      },
      async _dessiner(coords, tile) {
        const p4 = await proj();
        const map = this._map, z = coords.z, sz = 256;
        const coin = (px, py) => {
          const ll = map.unproject([coords.x * sz + px, coords.y * sz + py], z);
          return p4('EPSG:4326', 'EPSG:2154', [ll.lng, ll.lat]);
        };
        const P0 = coin(0, 0), P1 = coin(sz, 0), P2 = coin(0, sz), P3 = coin(sz, sz);
        const xs = [P0[0], P1[0], P2[0], P3[0]], ys = [P0[1], P1[1], P2[1], P3[1]];
        const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
        const cote = Math.hypot(P1[0] - P0[0], P1[1] - P0[1]);
        const W = Math.ceil((sz * (maxX - minX)) / cote), H = Math.ceil((sz * (maxY - minY)) / cote);
        const r = await fetch(URL_PCRS + '&BBOX=' + [minX, minY, maxX, maxY].map((v) => v.toFixed(2)).join(',') + '&WIDTH=' + W + '&HEIGHT=' + H);
        if (r.status !== 200) return false;
        const b = await r.blob();
        if (!/^image\//.test(b.type)) return false;
        const img = await createImageBitmap(b);
        // affine L93 -> pixel de tuile, calée sur trois coins
        const e1x = P1[0] - P0[0], e1y = P1[1] - P0[1], e2x = P2[0] - P0[0], e2y = P2[1] - P0[1];
        const k = sz / (e1x * e2y - e2x * e1y);
        const a11 = k * e2y, a12 = -k * e2x, a21 = -k * e1y, a22 = k * e1x;
        const t1 = -(a11 * P0[0] + a12 * P0[1]), t2 = -(a21 * P0[0] + a22 * P0[1]);
        const sx = (maxX - minX) / W, sy = (maxY - minY) / H;
        const g = tile.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.setTransform(a11 * sx, a21 * sx, -a12 * sy, -a22 * sy, a11 * minX + a12 * maxY + t1, a21 * minX + a22 * maxY + t2);
        g.drawImage(img, 0, 0);
        return true;
      },
      // vrai si au moins une tuile 5 cm est affichée dans la vue
      couvre() { return Object.values(this._tiles || {}).some((t) => t.current && t.el._pcrs); },
    });
    return new Couche();
  }

  window.EVM = { maquettes, couchePCRS, proj };
})();

