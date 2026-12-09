/* Everest — écran Métré : la carte en plein écran, la recherche par-dessus, la fiche dans un panneau qui se tire.
   Le calcul reste celui du moteur (EM pour les données IGN, EVM + EV3 pour la mesure LiDAR pan par pan). */
(function () {
  const { $, esc, nf, ic, toast } = UI;
  const TILE = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
  const PANC = ['#D9480F', '#E8863F', '#A02D05', '#F0B27A', '#7A2204', '#C96A2B'];
  const ARETES = { faitage: '#E63946', arretier: '#FF9F1C', noue: '#3A86FF', egout: '#2EC4B6', rive: '#F1F1F1' };
  const NOMS_AR = { faitage: 'Faîtage', aretiers: 'Arêtiers', noues: 'Noues', rives: 'Rives', egout: 'Égout' };
  const COUL_AR = { faitage: ARETES.faitage, aretiers: ARETES.arretier, noues: ARETES.noue, rives: '#B8B2A8', egout: ARETES.egout };

  let map = null, couches = {}, S = null;
  const large = () => window.matchMedia('(min-width: 900px)').matches;
  const etatVide = () => ({ etape: 'vide', adresse: null, recherche: null, origin: null, bats: [], sel: [], maq: null, metres: [], tot: null, debord: Store.reglages().debord, traj: null, chantierId: null, note: '', erreur: null });

  /* ================= carte ================= */
  function initCarte() {
    if (map) return;
    map = L.map('map', { zoomControl: false, attributionControl: false, minZoom: 5, maxZoom: 20.5, zoomSnap: 0.25, zoomDelta: 0.5, tap: false, wheelPxPerZoomLevel: 90 })
      .setView([49.1829, -0.3707], 12.5);
    L.tileLayer(TILE, { maxZoom: 22, maxNativeZoom: 19, keepBuffer: 3 }).addTo(map);
    if (window.EVM && EVM.couchePCRS) {
      const pcrs = EVM.couchePCRS(L).addTo(map);
      pcrs.on('load', () => map.setMaxZoom(pcrs.couvre() ? 21.5 : 20.5));
    }
    couches.bats = L.layerGroup().addTo(map);
    couches.maq = L.layerGroup().addTo(map);
    couches.cotes = L.layerGroup().addTo(map);
    couches.regle = L.layerGroup().addTo(map);
    map.on('zoomend', majCotes);
    appuiLong();
    regle.init();
  }

  /* Appui long (doigt) ou clic droit (souris) : on mesure le toit qui est dessous. */
  function appuiLong() {
    const el = map.getContainer(); let t = null, dep = null, dernier = 0;
    const tirer = (latlng) => { if (Date.now() - dernier < 900 || regle.actif) return; dernier = Date.now(); if (navigator.vibrate) navigator.vibrate(12); releverIci(latlng); };
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      clearTimeout(t); dep = { x: e.clientX, y: e.clientY, e };
      t = setTimeout(() => { if (dep) tirer(map.mouseEventToLatLng(dep.e)); dep = null; }, 560);
    });
    const annuler = () => { clearTimeout(t); dep = null; };
    el.addEventListener('pointermove', (e) => { if (dep && Math.hypot(e.clientX - dep.x, e.clientY - dep.y) > 10) annuler(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((n) => el.addEventListener(n, annuler));
    map.on('zoomstart movestart', annuler);
    el.addEventListener('touchstart', (e) => { if (e.touches.length > 1) annuler(); }, { passive: true });
    map.on('contextmenu', (e) => tirer(e.latlng));
  }

  /* Cadre la vue sur les bâtiments en laissant la place au panneau. */
  function cadrer(pts, anime) {
    if (!pts.length || !S.origin) return;
    const ll = EM.unlocal(pts, S.origin);
    const b = L.latLngBounds(ll.map((c) => [c[1], c[0]]));
    const zone = $('#sheet').parentElement.getBoundingClientRect();
    const st = $('#sheet').dataset.state;
    const hSheet = st === 'peek' ? 132 : st === 'resume' ? 250 : zone.height * 0.52;
    const opt = large()
      ? { paddingTopLeft: [60, 90], paddingBottomRight: [416 + 60, 60] }
      : { paddingTopLeft: [40, 84], paddingBottomRight: [70, hSheet + 24] };
    map.flyToBounds(b, Object.assign(opt, { maxZoom: 20.25, duration: anime === false ? 0 : 0.9 }));
  }

  /* ================= dessin ================= */
  const ll = (c) => [c[1], c[0]];
  /* Les toits autour de l'adresse restent dessinés : on en touche un, il est mesuré. */
  function dessinerBats() {
    couches.bats.clearLayers();
    if (!S.bats.length || !S.origin) return;
    const fiche = S.etape === 'fiche' || S.etape === 'mesure';
    S.bats.forEach((b) => {
      const on = S.sel.indexOf(b.id) >= 0;
      const mod = maqDe(b.id);
      if (on && fiche && mod && mod.faces && mod.faces.length) return; // la maquette LiDAR dessine le toit
      const poly = L.polygon(EM.unlocal(b.pts, S.origin).map(ll), on
        ? { color: '#FF7A3D', weight: 3.5, fillColor: '#FF7A3D', fillOpacity: fiche ? 0.12 : 0.28, dashArray: S.etape === 'mesure' ? '8 8' : null }
        : { color: '#FFFFFF', weight: fiche ? 1.5 : 2, opacity: fiche ? 0.75 : 1, fillColor: '#FFFFFF', fillOpacity: fiche ? 0.04 : 0.1, dashArray: '6 6' });
      if (S.etape === 'choix' || S.etape === 'fiche') poly.on('click', (e) => { L.DomEvent.stopPropagation(e); toucherBat(b.id); });
      poly.addTo(couches.bats);
    });
  }
  function maqDe(id) {
    if (!S.maq || S.maq.statut !== 'ok') return null;
    const i = selection().findIndex((b) => b.id === id);
    return i >= 0 ? S.maq.modeles[i] : null;
  }
  function dessinerMaquette() {
    couches.maq.clearLayers(); couches.cotes.clearLayers();
    if (S.etape !== 'fiche') return;
    S.metres.forEach((m, i) => {
      const mod = S.maq && S.maq.statut === 'ok' ? S.maq.modeles[i] : null;
      let bas = null;
      if (mod && mod.faces && mod.faces.length) {
        // toucher le toit mesuré ouvre le détail
        mod.faces.forEach((f) => L.polygon(f.ll.map(ll), { stroke: false, fillColor: PANC[f.pan % PANC.length], fillOpacity: 0.38 }).on('click', (e) => { L.DomEvent.stopPropagation(e); etatFiche('full'); }).addTo(couches.maq));
        mod.aretes.filter((e) => ARETES[e.type]).forEach((e) => {
          L.polyline([ll(e.a), ll(e.b)], { color: '#14181B', opacity: 0.55, weight: 7, lineCap: 'round', interactive: false }).addTo(couches.maq);
          L.polyline([ll(e.a), ll(e.b)], { color: ARETES[e.type], weight: 3.5, lineCap: 'round', interactive: false }).addTo(couches.maq);
        });
        mod.faces.forEach((f) => f.ll.forEach((c) => { if (!bas || c[1] < bas[1]) bas = c; }));
      } else if (mod && mod.contour && mod.contour.length) {
        mod.contour.forEach((r) => L.polygon(r.map(ll), { color: '#FF7A3D', weight: 3.5, fill: false, interactive: false }).addTo(couches.maq));
      }
      if (!bas) { const c = EM.unlocal(m.pts, S.origin); c.forEach((q) => { if (!bas || q[1] < bas[1]) bas = q; }); }
      if (bas && S.metres.length > 1) {
        L.marker([bas[1], bas[0]], { interactive: false, icon: L.divIcon({ className: '', iconSize: null, html: '<div class="map-label" style="transform:translate(-50%,8px)"><small>' + esc(m.label.toUpperCase()) + '</small>' + nf(m.dev, 1) + ' m²</div>' }) }).addTo(couches.maq);
      }
    });
    majCotes();
  }
  /* Cotes des arêtes, seulement quand on est assez près pour les lire. */
  function majCotes() {
    couches.cotes.clearLayers();
    if (!map || S.etape !== 'fiche' || !S.maq || S.maq.statut !== 'ok' || map.getZoom() < 19.5) return;
    S.maq.modeles.forEach((mod) => {
      if (!mod || !mod.aretes) return;
      mod.aretes.forEach((e) => {
        if (!ARETES[e.type] || e.long < 1.2) return;
        const a = map.latLngToContainerPoint(ll(e.a)), b = map.latLngToContainerPoint(ll(e.b));
        if (Math.hypot(b.x - a.x, b.y - a.y) < 64) return;
        const mid = [(e.a[1] + e.b[1]) / 2, (e.a[0] + e.b[0]) / 2];
        L.marker(mid, { interactive: false, icon: L.divIcon({ className: '', iconSize: null, html: '<div class="edge-label" style="--c:' + ARETES[e.type] + ';transform:translate(-50%,-50%)">' + nf(e.long, 2) + ' m</div>' }) }).addTo(couches.cotes);
      });
    });
  }

  /* ================= panneau ================= */
  const sheet = () => $('#sheet');
  function etatPanneau(s) { sheet().dataset.state = s; if (s !== 'full') $('#sheetBody').scrollTop = 0; setTimeout(() => map && map.invalidateSize({ pan: false }), 300); }
  /* Fiche sur téléphone : un résumé en bas de la carte, et le détail en plein écran.
     Le détail prend une entrée d'historique : le retour du téléphone le referme. */
  let razApresRetour = false;
  function etatFiche(s) {
    if (large() || S.etape !== 'fiche') return;
    if (s === 'full') {
      etatPanneau('full');
      if (!(history.state && history.state.everest === 'detail')) history.pushState({ everest: 'detail' }, '', location.hash);
    } else {
      etatPanneau('resume');
      if (history.state && history.state.everest === 'detail') history.back();
    }
  }
  function initPanneau() {
    const sh = sheet(), grip = $('#sheetGrip');
    let y0 = null, h0 = 0, bouge = false;
    const debut = (e) => { if (large()) return; y0 = e.clientY; h0 = sh.getBoundingClientRect().height; bouge = false; sh.style.transition = 'none'; (e.target.setPointerCapture && e.target.setPointerCapture(e.pointerId)); };
    const deplacer = (e) => {
      if (y0 == null) return;
      const dy = e.clientY - y0; if (Math.abs(dy) > 4) bouge = true;
      const max = sh.parentElement.getBoundingClientRect().height - 70;
      sh.style.height = Math.max(110, Math.min(max, h0 - dy)) + 'px';
    };
    const fin = (e) => {
      if (y0 == null) return;
      const dy = e.clientY - y0; y0 = null; sh.style.transition = ''; const hcur = sh.getBoundingClientRect().height; sh.style.height = '';
      const H = sh.parentElement.getBoundingClientRect().height;
      if (S.etape === 'fiche') { // résumé ou plein écran, rien entre les deux
        if (!bouge) { etatFiche(sh.dataset.state === 'full' ? 'resume' : 'full'); return; }
        etatFiche(hcur - dy * 0.15 > H * 0.45 ? 'full' : 'resume');
        return;
      }
      const ordre = ['peek', 'half', 'full'];
      if (!bouge) { const i = ordre.indexOf(sh.dataset.state); etatPanneau(ordre[(i + 1) % 3]); return; }
      const cibles = { peek: 132, half: H * 0.52, full: H - 70 };
      let best = 'half', bd = 1e9;
      Object.keys(cibles).forEach((k) => { const d = Math.abs(cibles[k] - (hcur - dy * 0.15)); if (d < bd) { bd = d; best = k; } });
      etatPanneau(best);
    };
    [grip].forEach((el) => { el.addEventListener('pointerdown', debut); el.addEventListener('pointermove', deplacer); el.addEventListener('pointerup', fin); el.addEventListener('pointercancel', fin); });
    sh.addEventListener('pointerdown', (e) => { if (e.target.closest('[data-drag]') && !e.target.closest('button,a,input,select,textarea')) debut(e); });
    sh.addEventListener('pointermove', deplacer); sh.addEventListener('pointerup', fin);
  }

  function rendre() {
    const b = $('#sheetBody');
    const html = ({ vide: vueVide, recherche: vueRecherche, choix: vueChoix, mesure: vueMesure, fiche: vueFiche, nocov: vueNocov, erreur: vueErreur })[S.etape]();
    b.innerHTML = html;
    lier(b);
  }
  const entete = () => S.adresse ? '<div class="addr" data-drag><div class="grow"><h2>' + esc(S.adresse.label.split(/\s\d{5}\s/)[0]) + '</h2><p>' + esc([S.adresse.cp, S.adresse.ville].filter(Boolean).join(' ') || S.adresse.label) + (S.adresse.proche ? ' · <span class="approx">adresse la plus proche</span>' : '') + '</p></div>'
    + (S.etape === 'fiche' ? '<button class="reduire" data-act="reduire" aria-label="Revenir à la carte">' + ic('chev-r', 'ic-s rot-bas') + 'Carte</button>' : '')
    + '<button class="fermer-fiche" data-act="fermer" aria-label="Fermer et faire une nouvelle recherche">' + ic('x') + '</button></div>' : '';

  function vueVide() {
    const ch = Store.chantiers().slice(0, 4);
    return '<div class="peek-hint" data-drag>' + ic('roof') + '<div><b>Quel toit on chiffre ?</b><span>Tape l\'adresse du client, puis touche le toit. Ailleurs : appui long sur un toit.</span></div></div>'
      + (ch.length ? '<div class="section"><span class="eyebrow">Derniers chantiers</span><div class="list">' + ch.map((c) =>
        '<button class="pan-row" style="width:100%;border-left:0;border-right:0;border-top:0;background:none;text-align:left" data-act="rouvrir" data-id="' + esc(c.id) + '"><b>' + esc(c.label.split(/\s\d{5}\s/)[0]) + '<br><small class="muted" style="font-weight:600">' + esc(c.ville || '') + ' · ' + UI.dateCourte(c.date) + '</small></b><span class="num">' + (c.dev ? nf(c.dev, 0) + ' m²' : '') + '</span></button>').join('') + '</div><a class="btn btn-ghost btn-sm" href="#/chantiers" style="margin-top:6px">Tous les chantiers ' + ic('chev-r', 'ic-s') + '</a></div>' : '');
  }
  function vueRecherche() {
    return entete() + '<div class="steps"><div class="step" data-s="run"><i></i>Recherche du bâtiment au cadastre IGN</div></div>';
  }
  function vueErreur() {
    return entete() + '<div class="note note-warn" style="margin-top:12px">' + esc(S.erreur || 'Les données IGN ne répondent pas.') + '</div>'
      + '<button class="btn btn-dark btn-block" style="margin-top:12px" data-act="reessayer">Réessayer</button>';
  }
  function vueNocov() {
    return entete() + '<div class="note" style="margin-top:12px">Aucun bâtiment trouvé à cet endroit. Approche la carte et fais un appui long sur le toit voulu.</div>';
  }
  function vueChoix() {
    return entete()
      + '<p style="margin:12px 0 0;font-weight:600">Quel toit mesurer ? <span class="muted" style="font-weight:500">Touche-le sur la photo, ou coche-les ici pour en mesurer plusieurs.</span></p>'
      + '<div class="bat-list">' + S.bats.map((b) => {
        const on = S.sel.indexOf(b.id) >= 0;
        return '<button class="bat" aria-pressed="' + on + '" data-act="bat" data-id="' + esc(b.id) + '"><span class="tick">' + (on ? ic('check', 'ic-s') : '') + '</span><span class="grow"><b>' + esc(b.label) + '</b><small>' + nf(b.aire, 0) + ' m² au sol' + (b.props && b.props.usage_1 ? ' · ' + esc(b.props.usage_1.toLowerCase()) : '') + '</small></span></button>';
      }).join('') + '</div>'
      + '<button class="btn btn-primary btn-block" data-act="mesurer"' + (S.sel.length ? '' : ' disabled') + '>Mesurer ' + (S.sel.length > 1 ? 'les ' + S.sel.length + ' toits' : 'ce toit') + '</button>';
  }
  function vueMesure() {
    const st = S.maq ? S.maq.etape || 1 : 1;
    const l = ['Contour du bâtiment (cadastre IGN)', 'Nuage de points LiDAR HD de l\'IGN', 'Pans, pentes et arêtes', 'Débords de toit'];
    return entete() + '<div class="steps">' + l.map((t, i) => '<div class="step" data-s="' + (i < st ? 'done' : i === st ? 'run' : '') + '"><i>' + (i < st ? '✓' : i + 1) + '</i>' + t + '</div>').join('') + '</div>'
      + '<p class="muted" style="font-size:14px;margin:0">La première mesure du jour prend une quinzaine de secondes, le temps de charger le relevé laser.</p>';
  }

  function vueFiche() {
    const t = S.tot, m0 = S.metres[0] || {};
    const lidar = S.metres.length && S.metres.every((m) => m.mesureLidar);
    const reg = Store.reglages();
    const deb = S.metres.length === 1 ? m0.debord : null;
    let h = entete();
    // résumé (téléphone) : la surface, l'essentiel, et le bouton qui ouvre tout le détail en plein écran
    h += '<div class="resume" data-drag><div class="resume-l"><div class="resume-chiffre"><span class="num">' + nf(t.dev, 1) + '</span><span>m²</span></div>'
      + '<p>' + [Math.round(t.pente) + '° de pente', t.pans.length ? t.pans.length + ' pan' + (t.pans.length > 1 ? 's' : '') : '', nf(t.emprise, 0) + ' m² au sol'].filter(Boolean).join(' · ') + (lidar ? '' : ' · <b>estimation</b>') + '</p></div></div>'
      + '<div class="resume-btns"><button class="btn btn-primary" data-act="detail">Voir le détail' + ic('chev-r', 'ic-s rot-haut') + '</button><button class="btn" data-act="3d">' + ic('cube') + '3D</button></div>';
    h += '<div class="detail">';
    h += '<div class="hero' + (lidar ? '' : ' estim') + '"><span class="eyebrow">Surface de toiture développée</span>'
      + '<div class="big"><span class="num">' + nf(t.dev, 1) + '</span><span>m²</span></div>'
      + '<p>' + (lidar ? 'Mesurée pan par pan dans le relevé laser IGN' + (m0.dateLidar ? ' (' + esc(String(m0.dateLidar).slice(0, 4)) + ')' : '') + ', débords compris.' : 'Estimée sur le contour et la hauteur du bâtiment : le relevé laser ne couvre pas encore ce toit. À vérifier sur place.') + '</p></div>';
    h += '<div class="stats">'
      + '<div class="stat"><small>Pente moyenne</small><span class="num">' + Math.round(t.pente) + '°</span><small style="text-transform:none;letter-spacing:0">' + Math.round(t.pentePct) + ' %</small></div>'
      + '<div class="stat"><small>Emprise au sol</small><span class="num">' + nf(t.emprise, 0) + ' m²</span><small style="text-transform:none;letter-spacing:0">débords compris</small></div>'
      + (m0.hEgout ? '<div class="stat"><small>Hauteur égout</small><span class="num">' + nf(m0.hEgout, 1) + ' m</span></div><div class="stat"><small>Hauteur faîtage</small><span class="num">' + nf(m0.hFaitage, 1) + ' m</span></div>' : '')
      + '</div>';
    // débords
    h += '<div class="section"><span class="eyebrow">Débords de toit</span><div class="seg" role="group" aria-label="Débords">'
      + [['mesure', lidar ? 'Mesurés' + (deb != null && S.debord == null ? ' · ' + nf(deb * 100, 0) + ' cm' : '') : 'Auto'], [0, 'Aucun'], [0.3, '30 cm'], [0.5, '50 cm']].map(([v, lab]) =>
        '<button data-act="debord" data-v="' + v + '" aria-pressed="' + ((v === 'mesure' && S.debord == null) || v === S.debord) + '">' + lab + '</button>').join('') + '</div></div>';
    // pans
    if (t.pans.length) {
      h += '<div class="section"><span class="eyebrow">' + t.pans.length + ' pan' + (t.pans.length > 1 ? 's' : '') + '</span><ul class="list">'
        + t.pans.map((p, i) => '<li class="pan-row"><i class="sw" style="background:' + PANC[i % PANC.length] + '"></i><b>' + esc(p.nom) + (S.metres.length > 1 ? ' <small class="muted">· ' + esc(p.bat) + '</small>' : '') + '</b><span>' + Math.round(p.pente) + '°</span><span class="num">' + nf(p.dev, 1) + ' m²</span></li>').join('') + '</ul></div>';
    }
    // linéaires
    const lin = Object.keys(NOMS_AR).filter((k) => t[k] > 0.5);
    if (lin.length && lidar) {
      h += '<div class="section"><span class="eyebrow">Longueurs</span><ul class="list">'
        + lin.map((k) => '<li class="pan-row"><i class="sw" style="background:' + COUL_AR[k] + ';height:4px;border-radius:2px"></i><b>' + NOMS_AR[k] + '</b><span class="num">' + nf(t[k], 1) + ' m</span></li>').join('') + '</ul></div>';
    }
    // alertes
    const al = [].concat(...S.metres.map((m) => m.alertes || []));
    if (al.length) h += '<div class="note note-warn section">' + al.map(esc).join('<br>') + '</div>';
    // déplacement
    h += '<div class="section"><span class="eyebrow">Déplacement</span>';
    if (!reg.depart.adresse) h += '<div class="note">Indique ton adresse de départ dans <a href="#/reglages">Réglages</a> pour avoir les kilomètres et le coût du trajet.</div>';
    else if (!S.traj) h += '<div class="note">Calcul du trajet depuis ' + esc(reg.depart.adresse) + '…</div>';
    else if (S.traj.erreur) h += '<div class="note note-warn">' + esc(S.traj.erreur) + '</div>';
    else {
      const c = EM.cout(S.traj.km, Object.assign({}, reg.vehicule, S.traj.prix ? { prix: S.traj.prix } : {}));
      h += '<div class="kv"><div><small>Aller-retour</small><span class="num">' + nf(c.kmAR, 0) + ' km</span></div>'
        + '<div><small>Trajet aller</small><span class="num">' + (S.traj.min ? Math.round(S.traj.min) + ' min' : '—') + '</span></div>'
        + '<div class="hl"><small>Carburant A/R</small><span class="num">' + nf(c.carburant, 2) + ' €</span></div>'
        + '<div class="hl"><small>Indemnité A/R</small><span class="num">' + nf(c.indemnite, 2) + ' €</span></div></div>'
        + '<p class="muted" style="font-size:13.5px;margin:8px 0 0">Gazole à ' + nf(c.reglages.prix, 3) + ' €/L' + (S.traj.prix ? ' (prix du jour autour du départ)' : '') + ', ' + nf(c.reglages.conso, 1) + ' L/100. Barème fiscal ' + c.reglages.cv + ' CV : ' + nf(c.taux, 3) + ' €/km.</p>';
    }
    h += '</div>';
    // note
    h += '<label class="field section"><span>Note de chantier</span><textarea id="ficheNote" rows="3" placeholder="Accès, état de la couverture, matériaux…">' + esc(S.note) + '</textarea></label>';
    // outils
    h += '<div class="more">'
      + '<button class="tool" data-act="3d">' + ic('cube') + '3D</button>'
      + '<button class="tool" data-act="route">' + ic('route') + 'Itinéraire</button>'
      + '<button class="tool" data-act="partager">' + ic('share') + 'Partager</button>'
      + '<button class="tool" data-act="autre">' + ic('edit') + 'Autre toit</button></div>';
    h += '<div class="actions"><button class="btn btn-primary" data-act="enregistrer">' + ic(S.chantierId ? 'check' : 'save') + (S.chantierId ? 'Enregistré' : 'Enregistrer') + '</button>'
      + '<button class="btn" data-act="copier">' + ic('copy') + 'Copier le métré</button></div>';
    h += '</div>';
    return h;
  }

  function lier(root) {
    root.querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', () => action(el.dataset.act, el)));
    const n = root.querySelector('#ficheNote');
    if (n) n.addEventListener('input', () => { S.note = n.value; if (S.chantierId) Store.majChantier(S.chantierId, { note: n.value }); });
  }

  async function action(a, el) {
    if (a === 'fermer') return fermerFiche();
    if (a === 'detail') return etatFiche('full');
    if (a === 'reduire') return etatFiche('resume');
    if (a === 'bat') return basculer(el.dataset.id);
    if (a === 'mesurer') return mesurer();
    if (a === 'reessayer') return S.adresse && choisirAdresse(S.adresse);
    if (a === 'rouvrir') return ouvrirChantier(el.dataset.id);
    if (a === 'debord') { const v = el.dataset.v; S.debord = v === 'mesure' ? null : Number(v); calculer(); rendre(); dessinerMaquette(); return; }
    if (a === 'autre') { if (history.state && history.state.everest === 'detail') history.back(); S.etape = 'choix'; S.maq = null; S.chantierId = null; rendre(); dessinerBats(); dessinerMaquette(); etatPanneau('half'); cadrer([].concat(...S.bats.map((b) => b.pts))); return; }
    if (a === '3d') return voir3d();
    if (a === 'route') return itineraire();
    if (a === 'partager') return partager();
    if (a === 'enregistrer') { enregistrer(); toast('Chantier enregistré'); rendre(); return; }
    if (a === 'copier') {
      const txt = texteFiche();
      if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => toast('Métré copié : colle-le dans ton devis'), () => partager());
      else partager();
    }
  }

  /* ================= sortir d'une fiche ================= */
  /* La croix (fiche ou recherche) vide la carte pour une nouvelle recherche.
     Le retour du téléphone referme d'abord le détail, puis ramène à l'écran d'où l'on venait (Chantier). */
  function remettreAZero() {
    regle.stop();
    Object.assign(S, etatVide());
    couches.bats.clearLayers(); couches.maq.clearLayers(); couches.cotes.clearLayers();
    $('#q').value = ''; $('#qClear').hidden = true;
    rendre(); etatPanneau('peek');
  }
  function fermerFiche() {
    if (history.state && history.state.everest === 'detail') { razApresRetour = true; history.back(); return; }
    remettreAZero();
  }
  window.addEventListener('popstate', (e) => {
    if (!$('#vue3d').hidden && !(e.state && e.state.everest === '3d')) { fermer3d(true); return; }
    if (!S) return;
    if (razApresRetour) { razApresRetour = false; remettreAZero(); return; }
    if (UI.courante() !== 'devis') return;
    if (!(e.state && e.state.everest === 'detail') && sheet().dataset.state === 'full' && S.etape === 'fiche' && !large()) etatPanneau('resume');
  });

  /* ================= déroulé ================= */
  const selection = () => S.bats.filter((b) => S.sel.indexOf(b.id) >= 0);
  function basculer(id) {
    S.sel = S.sel.indexOf(id) >= 0 ? S.sel.filter((x) => x !== id) : S.sel.concat([id]);
    dessinerBats(); rendre();
  }
  function poserAdresse(a) {
    $('#q').value = a.label; $('#qClear').hidden = false;
  }
  async function choisirAdresse(a, forcerPt) {
    regle.stop();
    Object.assign(S, etatVide(), { adresse: a, recherche: a, etape: 'recherche' });
    poserAdresse(a); couches.maq.clearLayers(); couches.cotes.clearLayers(); couches.bats.clearLayers();
    rendre(); etatPanneau('peek');
    map.flyTo([a.lat, a.lon], 19.25, { duration: 1 });
    let data = null;
    try { data = await EM.batiments(a.lon, a.lat, 48); }
    catch (e) { console.warn(e); S.etape = 'erreur'; S.erreur = 'Le cadastre IGN ne répond pas. Vérifie le réseau puis réessaie.'; rendre(); return; }
    if (S.adresse !== a) return;
    if (!data || !data.batiments.length) { S.etape = 'nocov'; S.origin = { lon: a.lon, lat: a.lat }; rendre(); return; }
    S.origin = data.origin; S.bats = data.batiments;
    let cible = null;
    if (forcerPt) {
      const p = EM.local([[forcerPt.lng, forcerPt.lat]], S.origin)[0];
      cible = S.bats.find((b) => EM.inPoly(p.x, p.y, b.pts));
      if (!cible) { let d0 = 1e9; S.bats.forEach((b) => { const d = Math.hypot(b.c.x - p.x, b.c.y - p.y); if (d < d0) { d0 = d; cible = b; } }); if (d0 > 30) cible = null; }
    } else if (S.bats[0].contient) cible = S.bats[0];
    if (cible) {
      S.sel = [cible.id];
      if (forcerPt) { const a2 = await adresseDuBat(cible); if (S.recherche !== a) return; if (a2) { S.adresse = a2; S.recherche = a2; poserAdresse(a2); } }
      return mesurer();
    }
    S.sel = [S.bats[0].id]; S.etape = 'choix';
    rendre(); dessinerBats(); etatPanneau('half');
    cadrer([].concat(...S.bats.slice(0, 4).map((b) => b.pts)));
  }
  async function releverIci(latlng) {
    if (S.etape === 'recherche' || S.etape === 'mesure') return;
    toast('Mesure du toit touché…', 1600);
    const a = { label: latlng.lat.toFixed(5) + ', ' + latlng.lng.toFixed(5), lon: latlng.lng, lat: latlng.lat };
    choisirAdresse(a, latlng);
  }

  /* Adresse d'un bâtiment : le point adresse posé dans son emprise, sinon le plus proche de ses murs
     (et pas l'adresse tapée dans la recherche quand on a touché la maison d'à côté). */
  function distBord(pts, x, y) {
    let d = Infinity;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const ax = pts[j].x, ay = pts[j].y, dx = pts[i].x - ax, dy = pts[i].y - ay, l2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
      d = Math.min(d, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    return d;
  }
  async function adresseDuBat(b) {
    if (!b || !S.origin) return null;
    const q = EM.unlocal([pointInterieur(b.pts)], S.origin)[0];
    let feats = [];
    for (const u of ['https://data.geopf.fr/geocodage/reverse?index=address&limit=8&lon=' + q[0] + '&lat=' + q[1],
      'https://api-adresse.data.gouv.fr/reverse/?limit=8&lon=' + q[0] + '&lat=' + q[1]]) {
      try {
        const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 4000);
        const r = await fetch(u, { signal: ctl.signal }); clearTimeout(tm);
        if (!r.ok) continue;
        feats = ((await r.json()).features || []).filter((f) => f.geometry && f.properties && f.properties.label);
        if (feats.length) break;
      } catch (e) {}
    }
    if (!feats.length) return null;
    let best = null;
    for (const f of feats) {
      const c = f.geometry.coordinates, p = EM.local([c], S.origin)[0];
      const d = EM.inPoly(p.x, p.y, b.pts) ? 0 : distBord(b.pts, p.x, p.y);
      const score = d + (f.properties.type === 'housenumber' ? 0 : 12);
      if (!best || score < best.score) best = { f, d, score };
    }
    const pr = best.f.properties, c = best.f.geometry.coordinates;
    return { label: pr.label, ville: pr.city || '', cp: pr.postcode || '', lon: c[0], lat: c[1], proche: best.d > 1 };
  }
  /* Toucher un toit sur la carte : il est mesuré tout de suite, avec sa propre adresse. */
  async function toucherBat(id) {
    if (regle.actif || S.etape === 'recherche' || S.etape === 'mesure') return;
    const b = S.bats.find((x) => x.id === id); if (!b) return;
    if (S.etape === 'fiche' && S.sel.length === 1 && S.sel[0] === id) { etatFiche('full'); return; }
    const r = S.recherche;
    let a = null;
    if (r && S.origin) { const p = EM.local([[r.lon, r.lat]], S.origin)[0]; if (EM.inPoly(p.x, p.y, b.pts)) a = r; }
    S.sel = [id]; S.chantierId = null; S.note = ''; S.traj = null; S.debord = Store.reglages().debord;
    S.etape = 'mesure'; S.maq = { key: 'adresse', statut: 'calcul', modeles: [], etape: 0 };
    if (!a) S.adresse = Object.assign({}, S.adresse, { label: 'Toit touché', cp: '', ville: 'Recherche de son adresse…', proche: false });
    rendre(); dessinerBats(); dessinerMaquette(); etatPanneau('peek');
    if (!a) { const q = EM.unlocal([pointInterieur(b.pts)], S.origin)[0]; a = (await adresseDuBat(b)) || { label: 'Toit sans adresse connue', cp: '', ville: (S.adresse && S.adresse.ville) || '', lon: q[0], lat: q[1] }; }
    if (S.sel[0] !== id) return;
    S.adresse = a; poserAdresse(a);
    mesurer();
  }

  function cleMaq() {
    const anneaux = selection().map((b) => ({ id: b.id, ring: EM.unlocal(b.pts, S.origin) }));
    return { anneaux, key: JSON.stringify(anneaux.map((x) => [x.id, x.ring.length, x.ring[0]])) };
  }
  async function mesurer() {
    if (!S.sel.length) return;
    S.etape = 'mesure'; S.chantierId = S.chantierId || null;
    const { anneaux, key } = cleMaq();
    S.maq = { key, statut: 'calcul', modeles: [], etape: 1 };
    rendre(); dessinerBats(); etatPanneau('peek');
    cadrer([].concat(...selection().map((b) => b.pts)));
    trajet();
    const ids = S.sel;
    const voisins = S.bats.filter((b) => ids.indexOf(b.id) < 0).map((b) => EM.unlocal(b.pts, S.origin));
    const tic = setInterval(() => { if (S.maq && S.maq.key === key && S.maq.statut === 'calcul' && S.maq.etape < 3) { S.maq.etape++; if (S.etape === 'mesure') rendre(); } }, 2600);
    let r = null;
    try { r = (window.EVM && window.EV3) ? await EVM.maquettes(anneaux, voisins) : null; }
    catch (e) { console.warn('[maquette]', e); r = null; }
    clearInterval(tic);
    if (!S.maq || S.maq.key !== key) return;
    const modeles = (r && r.modeles) || [];
    S.maq = { key, statut: modeles.some(Boolean) ? 'ok' : 'vide', modeles };
    calculer();
    S.etape = 'fiche';
    rendre(); dessinerBats(); dessinerMaquette();
    etatPanneau(large() ? 'half' : 'resume');
    cadrer([].concat(...S.metres.map((m) => m.pts)));
  }
  function calculer() {
    const mq = S.maq && S.maq.statut === 'ok' ? S.maq.modeles : null;
    S.metres = selection().map((b, i) => {
      const mod = mq && mq[i];
      if (mod && mod.mesure) return EM.metreLidar(b, mod.mesure, S.debord, mod);
      return Object.assign(EM.metre(b, { debord: S.debord == null ? 0.4 : S.debord, forme: 'auto' }), { mesureLidar: false });
    });
    S.tot = EM.total(S.metres);
    if (S.chantierId) enregistrer();
  }

  let gazole = null;
  async function trajet() {
    const reg = Store.reglages(); const a = S.adresse;
    if (!reg.depart.adresse || !a) { S.traj = null; return; }
    try {
      let d = reg.depart;
      if (d.lon == null) { const l = await EM.adresses(d.adresse); if (!l.length) throw new Error('dep'); d = Object.assign({}, d, { lon: l[0].lon, lat: l[0].lat }); Store.majReglages({ depart: d }); }
      const r = await EM.itineraire({ lon: d.lon, lat: d.lat }, { lon: a.lon, lat: a.lat });
      if (!gazole || Date.now() - gazole.t > 6 * 3600e3) { try { const g = await EM.prixGazole(d.lon, d.lat); gazole = { prix: Math.round(g.prix * 1000) / 1000, t: Date.now() }; } catch (e) { gazole = null; } }
      if (S.adresse !== a) return;
      S.traj = { km: r.km, min: r.min, prix: gazole ? gazole.prix : null };
    } catch (e) { if (S.adresse === a) S.traj = { erreur: 'Itinéraire indisponible pour le moment.' }; }
    if (S.etape === 'fiche' && S.adresse === a) { const y = $('#sheetBody').scrollTop; rendre(); $('#sheetBody').scrollTop = y; }
  }

  /* ================= enregistrer, rouvrir ================= */
  function mini(pts) {
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    pts.forEach((p) => { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); });
    const k = Math.max(1, x1 - x0, y1 - y0);
    return pts.map((p) => [+((p.x - x0) / k).toFixed(3), +((y1 - p.y) / k).toFixed(3)]);
  }
  function enregistrer() {
    if (!S.tot) return null;
    const a = S.adresse, t = S.tot, m0 = S.metres[0];
    const c = Store.enregistrerChantier({
      id: S.chantierId || undefined, _nouveau: !S.chantierId,
      label: a.label, ville: a.ville || '', cp: a.cp || '', lon: a.lon, lat: a.lat,
      date: S.chantierId ? (Store.chantier(S.chantierId) || {}).date || new Date().toISOString() : new Date().toISOString(),
      dev: t.dev, emprise: t.emprise, pente: t.pente, nPans: t.pans.length, lidar: S.metres.every((m) => m.mesureLidar),
      pans: t.pans.map((p) => ({ nom: p.nom, dev: Math.round(p.dev * 10) / 10, pente: p.pente })),
      lineaires: { faitage: t.faitage, aretiers: t.aretiers, noues: t.noues, rives: t.rives, egout: t.egout },
      hEgout: m0 && m0.hEgout, hFaitage: m0 && m0.hFaitage,
      debord: S.debord, note: S.note, mini: m0 ? mini(m0.pts) : null,
      rings: selection().map((b) => ({ id: b.id, ring: EM.unlocal(b.pts, S.origin), props: { cleabs: b.props && b.props.cleabs, usage_1: b.props && b.props.usage_1, hauteur: b.props && b.props.hauteur, altitude_minimale_sol: b.props && b.props.altitude_minimale_sol, altitude_maximale_toit: b.props && b.props.altitude_maximale_toit } })),
      traj: S.traj && !S.traj.erreur ? { km: S.traj.km, min: S.traj.min } : null
    });
    S.chantierId = c.id;
    return c;
  }
  function ouvrirChantier(id) {
    const c = Store.chantier(id); if (!c) return;
    initCarte();
    const o = { lon: c.lon, lat: c.lat };
    const bats = (c.rings || []).map((r, i) => {
      const pts = EM.local(r.ring, o);
      return { id: r.id || ('h' + i), props: r.props || {}, ring: r.ring, pts, aire: EM.area(pts), c: EM.centroid(pts), label: i === 0 ? 'Bâtiment principal' : 'Bâtiment ' + (i + 1) };
    });
    Object.assign(S, etatVide(), { adresse: { label: c.label, ville: c.ville, cp: c.cp, lon: c.lon, lat: c.lat }, origin: o, bats, sel: bats.map((b) => b.id), debord: c.debord == null ? null : c.debord, note: c.note || '', chantierId: c.id });
    poserAdresse(S.adresse);
    if (!bats.length) return choisirAdresse(S.adresse);
    map.setView([c.lat, c.lon], 19, { animate: false });
    if (EM.releve) EM.releve(bats, o).catch(() => {});
    mesurer();
  }

  /* ================= outils de la fiche ================= */
  function pointInterieur(pts) {
    const c = EM.centroid(pts);
    const bord = (x, y) => { let d = Infinity; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const ax = pts[j].x, ay = pts[j].y, dx = pts[i].x - ax, dy = pts[i].y - ay, l2 = dx * dx + dy * dy || 1e-9; const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)); d = Math.min(d, Math.hypot(x - ax - t * dx, y - ay - t * dy)); } return d; };
    if (EM.inPoly(c.x, c.y, pts) && bord(c.x, c.y) > 1) return c;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    pts.forEach((q) => { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); });
    let best = c, bd = -1;
    for (let x = x0; x <= x1; x += 0.5) for (let y = y0; y <= y1; y += 0.5) { if (!EM.inPoly(x, y, pts)) continue; const d = bord(x, y); if (d > bd) { bd = d; best = { x, y }; } }
    return best;
  }
  function voir3d() {
    const a = S.adresse, b = selection()[0]; if (!a) return;
    let lat = a.lat, lon = a.lon, cible = '';
    if (b && S.origin) { const q = EM.unlocal([pointInterieur(b.pts)], S.origin)[0]; lon = q[0]; lat = q[1]; cible = (b.props && b.props.cleabs) || ''; }
    // dans l'appli, par-dessus la fiche : « ← Fiche », la croix ou le retour du téléphone y ramènent
    // un cadre neuf à chaque ouverture : il n'ajoute rien à l'historique du téléphone
    const f = document.createElement('iframe');
    f.id = 'vue3dFrame'; f.title = 'Le toit en 3D';
    f.src = '../3d.html?v=20261209d&depuis=v3#' + lat.toFixed(7) + ',' + lon.toFixed(7) + (cible ? ';' + cible : '');
    const o = $('#vue3d'); const old = $('#vue3dFrame'); if (old) old.remove();
    o.insertBefore(f, o.firstChild); o.hidden = false;
    history.pushState({ everest: '3d' }, '', location.hash);
  }
  function fermer3d(depuisRetour) {
    const o = $('#vue3d'); if (o.hidden) return;
    o.hidden = true; const f = $('#vue3dFrame'); if (f) f.remove();
    if (!depuisRetour && history.state && history.state.everest === '3d') history.back();
  }
  window.addEventListener('message', (e) => { if (e.origin === location.origin && e.data && e.data.everest === 'fermer3d') fermer3d(); });
  function itineraire() {
    const a = S.adresse; if (!a) return;
    const d = Store.reglages().depart;
    let u = 'https://www.google.com/maps/dir/?api=1&destination=' + a.lat + ',' + a.lon;
    if (d.lat != null) u += '&origin=' + d.lat + ',' + d.lon; else if (d.adresse) u += '&origin=' + encodeURIComponent(d.adresse);
    window.open(u, '_blank');
  }
  function texteFiche() {
    const t = S.tot, reg = Store.reglages();
    let s = 'EVEREST — ' + S.adresse.label + '\nSurface développée : ' + nf(t.dev, 1) + ' m²\nEmprise au sol : ' + nf(t.emprise, 1) + ' m²\nPente : ' + Math.round(t.pente) + '° (' + Math.round(t.pentePct) + ' %)';
    if (t.pans.length) s += '\nPans : ' + t.pans.map((p) => p.nom.replace('Pan ', '') + ' ' + nf(p.dev, 1) + ' m²').join(' · ');
    ['faitage', 'aretiers', 'noues', 'rives', 'egout'].forEach((k) => { if (t[k] > 0.5) s += '\n' + NOMS_AR[k] + ' : ' + nf(t[k], 1) + ' m'; });
    if (S.traj && !S.traj.erreur) { const c = EM.cout(S.traj.km, Object.assign({}, reg.vehicule, S.traj.prix ? { prix: S.traj.prix } : {})); s += '\nDéplacement A/R : ' + nf(c.kmAR, 0) + ' km · carburant ' + nf(c.carburant, 2) + ' € · indemnité ' + nf(c.indemnite, 2) + ' €'; }
    if (S.note) s += '\nNote : ' + S.note;
    return s;
  }
  function partager() {
    const txt = texteFiche();
    if (navigator.share) { navigator.share({ title: 'Everest — métré', text: txt }).catch(() => {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => toast('Fiche copiée'), () => toast('Copie impossible'));
  }

  /* ================= recherche ================= */
  function initRecherche() {
    const q = $('#q'), ul = $('#sugg'), clr = $('#qClear');
    let t = null, n = 0, liste = [], idx = -1;
    const fermerS = () => { ul.hidden = true; idx = -1; };
    const montrer = () => {
      ul.innerHTML = liste.map((a, i) => '<li role="option" aria-selected="' + (i === idx) + '"><button type="button" data-i="' + i + '"><b>' + esc(a.label.split(/\s\d{5}\s/)[0]) + '</b><small>' + esc([a.cp, a.ville].filter(Boolean).join(' ')) + '</small></button></li>').join('');
      ul.hidden = !liste.length;
    };
    q.addEventListener('input', () => {
      clr.hidden = !q.value; clearTimeout(t);
      const v = q.value.trim(); if (v.length < 3) { liste = []; fermerS(); return; }
      t = setTimeout(async () => { const k = ++n; try { const r = await EM.adresses(v); if (k === n) { liste = r; idx = -1; montrer(); } } catch (e) {} }, 220);
    });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && liste.length) { idx = (idx + 1) % liste.length; montrer(); e.preventDefault(); }
      if (e.key === 'ArrowUp' && liste.length) { idx = (idx - 1 + liste.length) % liste.length; montrer(); e.preventDefault(); }
      if (e.key === 'Escape') fermerS();
    });
    ul.addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (!b) return; const a = liste[+b.dataset.i]; fermerS(); q.blur(); choisirAdresse(a); });
    $('#searchForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const v = q.value.trim(); if (!v) return;
      let a = liste[idx >= 0 ? idx : 0];
      if (!a) { try { a = (await EM.adresses(v))[0]; } catch (er) { a = null; } }
      if (!a) { toast('Adresse introuvable'); return; }
      fermerS(); q.blur(); choisirAdresse(a);
    });
    clr.addEventListener('click', () => { liste = []; fermerS(); if (S.etape !== 'vide') { fermerFiche(); return; } q.value = ''; clr.hidden = true; q.focus(); });
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.map-search')) fermerS(); });
  }

  /* ================= règle ================= */
  const regle = {
    actif: false, pts: [],
    init() {
      $('#btnRuler').addEventListener('click', () => this.actif ? this.stop() : this.start());
      $('#rulerClose').addEventListener('click', () => this.stop());
      $('#rulerUndo').addEventListener('click', () => { this.pts.pop(); this.dessiner(); });
      map.on('click', (e) => { if (!this.actif) return; this.pts.push(e.latlng); this.dessiner(); });
    },
    start() { this.actif = true; this.pts = []; $('#btnRuler').setAttribute('aria-pressed', 'true'); $('#rulerChip').hidden = false; map.getContainer().style.cursor = 'crosshair'; this.dessiner(); },
    stop() { if (!this.actif) return; this.actif = false; this.pts = []; couches.regle.clearLayers(); $('#btnRuler').setAttribute('aria-pressed', 'false'); $('#rulerChip').hidden = true; map.getContainer().style.cursor = ''; },
    dessiner() {
      couches.regle.clearLayers(); let tot = 0;
      if (this.pts.length > 1) {
        L.polyline(this.pts, { color: '#14181B', weight: 7, opacity: 0.6 }).addTo(couches.regle);
        L.polyline(this.pts, { color: '#FFFFFF', weight: 3, dashArray: '8 6' }).addTo(couches.regle);
      }
      this.pts.forEach((p, i) => {
        L.marker(p, { interactive: false, icon: L.divIcon({ className: '', iconSize: null, html: '<div class="handle"></div>' }) }).addTo(couches.regle);
        if (i) {
          const d = map.distance(this.pts[i - 1], p); tot += d;
          const mid = L.latLng((p.lat + this.pts[i - 1].lat) / 2, (p.lng + this.pts[i - 1].lng) / 2);
          L.marker(mid, { interactive: false, icon: L.divIcon({ className: '', iconSize: null, html: '<div class="edge-label" style="--c:#fff;transform:translate(-50%,-50%)">' + nf(d, 2) + ' m</div>' }) }).addTo(couches.regle);
        }
      });
      $('#rulerLen').textContent = nf(tot, 2) + ' m';
      $('#rulerHint').textContent = this.pts.length < 2 ? 'Touche la photo pour poser des points' : this.pts.length + ' points';
    }
  };

  /* ================= position ================= */
  let posM = null;
  function localiser() {
    if (!navigator.geolocation) { toast('Position indisponible'); return; }
    navigator.geolocation.getCurrentPosition((p) => {
      const ll2 = [p.coords.latitude, p.coords.longitude];
      if (posM) posM.remove();
      posM = L.layerGroup([
        L.circle(ll2, { radius: Math.min(p.coords.accuracy || 20, 300), color: '#1A73E8', weight: 1, fillColor: '#1A73E8', fillOpacity: 0.13, interactive: false }),
        L.circleMarker(ll2, { radius: 8, color: '#fff', weight: 3, fillColor: '#1A73E8', fillOpacity: 1, interactive: false })
      ]).addTo(map);
      map.flyTo(ll2, 19, { duration: 0.9 });
      toast('Appui long sur un toit pour le mesurer');
    }, () => toast('Autorise la position dans le navigateur'), { enableHighAccuracy: true, timeout: 10000 });
  }

  /* ================= vue ================= */
  let pret = false;
  UI.vue('devis', {
    afficher(args) {
      if (!pret) {
        pret = true; S = etatVide();
        initCarte(); initPanneau(); initRecherche();
        $('#btnLocate').addEventListener('click', localiser);
        $('#vue3dFermer').addEventListener('click', () => fermer3d());
        $('#btnZoomIn').addEventListener('click', () => map.zoomIn());
        $('#btnZoomOut').addEventListener('click', () => map.zoomOut());
        rendre();
        Store.on('chantiers', () => { if (S.etape === 'vide') rendre(); });
      }
      setTimeout(() => map.invalidateSize(), 30);
      if (args[0] === 'c' && args[1]) { history.replaceState(null, '', '#/devis'); ouvrirChantier(args[1]); }
    },
    quitter() { regle.stop(); }
  });
  window.Metre = { ouvrirChantier, etat: () => S, carte: () => map };
})();
