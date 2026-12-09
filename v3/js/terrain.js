/* Everest — écran Chantier : sur place, au téléphone. Des photos, quelques mots à voix haute,
   le post s'écrit tout seul et part sur Facebook, Instagram et la fiche Google. */
(function () {
  const { $, esc, nf, ic, toast } = UI;
  const CLE = 'everest-v3-terrain';
  const root = () => $('#view-chantier');
  const vide = () => ({ photos: [], dictee: '', texte: '', ia: false, chantierId: null, lieu: null, reseaux: ['facebook', 'instagram', 'google'], fini: null });
  let T = (() => { try { return Object.assign(vide(), JSON.parse(localStorage.getItem(CLE)) || {}); } catch (e) { return vide(); } })();
  const garder = () => { try { const x = Object.assign({}, T); delete x.fini; localStorage.setItem(CLE, JSON.stringify(x)); } catch (e) {} };
  let enreg = null;            // enregistrement en cours
  let occupe = null;           // 'transcription' | 'redaction' | 'publication'
  let position = null;

  /* ================= lieu : le chantier reconnu par la position ================= */
  const dist = (a, b) => { const R = 6371e3, r = Math.PI / 180; const dl = (b.lat - a.lat) * r, dn = (b.lon - a.lon) * r; const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
  function localiser(force) {
    if (!navigator.geolocation || (T.lieu && !force)) return;
    navigator.geolocation.getCurrentPosition(async (p) => {
      position = { lat: p.coords.latitude, lon: p.coords.longitude };
      if (T.chantierId && !force) return;
      const proches = Store.chantiers().map((c) => ({ c, d: dist(position, c) })).sort((a, b) => a.d - b.d);
      if (proches[0] && proches[0].d < 150) choisirChantier(proches[0].c.id, true);
      else {
        let a = null; try { a = await EM.inverse(position.lon, position.lat); } catch (e) {}
        const m = a && a.label && a.label.match(/^(.*?)\s(\d{5})\s+(.+)$/);
        T.lieu = { ville: (a && a.ville) || (m && m[3]) || '', rue: m ? m[1] : '', auto: true }; T.chantierId = null;
        garder(); rendre();
      }
    }, () => {}, { enableHighAccuracy: true, timeout: 12000, maximumAge: 120000 });
  }
  function choisirChantier(id, auto) {
    const c = Store.chantier(id); if (!c) return;
    T.chantierId = id; T.lieu = { ville: c.ville || '', rue: Chantiers.rue(c.label), auto: !!auto };
    garder(); rendre();
  }
  function fenetreLieu() {
    const ch = Store.chantiers().map((c) => ({ c, d: position ? dist(position, c) : null }))
      .sort((a, b) => (a.d == null ? 1e12 : a.d) - (b.d == null ? 1e12 : b.d)).slice(0, 20);
    const m = UI.ouvrir(UI.tete('Quel chantier ?') + '<div class="list">'
      + ch.map(({ c, d }) => '<button class="pan-row" style="width:100%;background:none;border-left:0;border-right:0;border-top:0;text-align:left" data-ch="' + esc(c.id) + '"><b>' + esc(Chantiers.rue(c.label)) + '<br><small class="muted" style="font-weight:600">' + esc(c.ville || '') + ' · ' + Chantiers.nomStatut(c.statut) + '</small></b><span class="muted">' + (d != null ? (d < 1000 ? nf(d, 0) + ' m' : nf(d / 1000, 1) + ' km') : '') + '</span></button>').join('')
      + '</div><div class="modal-foot"><button class="btn grow" id="lxAucun">Aucun chantier enregistré</button><button class="btn btn-dark grow" id="lxGps">' + ic('pin', 'ic-s') + 'Ma position</button></div>');
    m.querySelectorAll('[data-ch]').forEach((b) => b.onclick = () => { UI.fermer(); choisirChantier(b.dataset.ch); });
    m.querySelector('#lxAucun').onclick = () => { UI.fermer(); T.chantierId = null; T.lieu = null; garder(); localiser(true); rendre(); };
    m.querySelector('#lxGps').onclick = () => { UI.fermer(); T.chantierId = null; T.lieu = null; localiser(true); toast('Recherche de ta position…'); };
  }

  /* ================= voix ================= */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  function modeVoix() {
    if (Social.srv() && navigator.mediaDevices && window.MediaRecorder) return 'serveur';
    if (SR) return 'navigateur';
    return 'clavier';
  }
  /* Son enregistré → WAV mono 16 kHz : le format que la transcription lit partout, et léger (2 Mo la minute). */
  async function versWav(blob) {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = new AC();
    const buf = await ac.decodeAudioData(await blob.arrayBuffer());
    ac.close && ac.close();
    const n = Math.max(1, Math.ceil(buf.duration * 16000));
    const oc = new OfflineAudioContext(1, n, 16000);
    const src = oc.createBufferSource(); src.buffer = buf; src.connect(oc.destination); src.start();
    const s = (await oc.startRendering()).getChannelData(0);
    const out = new DataView(new ArrayBuffer(44 + s.length * 2));
    const ecr = (o, t) => { for (let i = 0; i < t.length; i++) out.setUint8(o + i, t.charCodeAt(i)); };
    ecr(0, 'RIFF'); out.setUint32(4, 36 + s.length * 2, true); ecr(8, 'WAVE'); ecr(12, 'fmt ');
    out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, 16000, true);
    out.setUint32(28, 32000, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); ecr(36, 'data'); out.setUint32(40, s.length * 2, true);
    for (let i = 0; i < s.length; i++) { const v = Math.max(-1, Math.min(1, s[i])); out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
    return new Blob([out.buffer], { type: 'audio/wav' });
  }
  async function demarrer() {
    const mode = modeVoix();
    if (mode === 'clavier') {
      const ta = $('#tDictee'); ta.focus();
      toast('Touche le micro du clavier pour dicter', 3500);
      return;
    }
    if (mode === 'navigateur') {
      const r = new SR(); r.lang = 'fr-FR'; r.continuous = true; r.interimResults = true;
      const base = T.dictee ? T.dictee.trim() + ' ' : '';
      r.onresult = (e) => { let t = ''; for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; T.dictee = base + t; const ta = $('#tDictee'); if (ta) ta.value = T.dictee; };
      r.onerror = (e) => { toast(e.error === 'not-allowed' ? 'Autorise le micro pour dicter' : 'Dictée interrompue'); arreter(); };
      r.onend = () => { if (enreg && enreg.r === r) arreter(); };
      enreg = { r, t0: Date.now(), mode }; r.start();
    } else {
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch (e) { toast('Autorise le micro pour enregistrer'); return; }
      const mr = new MediaRecorder(stream); const morceaux = [];
      mr.ondataavailable = (e) => { if (e.data && e.data.size) morceaux.push(e.data); };
      enreg = { mr, stream, morceaux, t0: Date.now(), mode };
      mr.start(1000);
    }
    if (navigator.vibrate) navigator.vibrate(15);
    enreg.minuteur = setInterval(() => { const el = $('#tTemps'); const s = Math.floor((Date.now() - enreg.t0) / 1000); if (el) el.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); if (s >= 180) arreter(); }, 250);
    rendre();
  }
  async function arreter() {
    const e = enreg; if (!e) return;
    enreg = null; clearInterval(e.minuteur);
    if (navigator.vibrate) navigator.vibrate(10);
    if (e.mode === 'navigateur') { try { e.r.stop(); } catch (er) {} garder(); rendre(); if (T.dictee.trim()) rediger(); return; }
    await new Promise((ok) => { e.mr.onstop = ok; try { e.mr.stop(); } catch (er) { ok(); } });
    e.stream.getTracks().forEach((t) => t.stop());
    if (Date.now() - e.t0 < 1200) { toast('Trop court : garde le doigt… ou parle un peu plus longtemps'); rendre(); return; }
    occupe = 'transcription'; rendre();
    try {
      const wav = await versWav(new Blob(e.morceaux, { type: e.mr.mimeType || 'audio/webm' }));
      const t = await Social.transcrire(wav);
      if (!t.trim()) throw new Error('rien entendu');
      T.dictee = (T.dictee ? T.dictee.trim() + ' ' : '') + t.trim();
      garder(); occupe = null; rendre();
      rediger();
    } catch (er) {
      console.warn(er); occupe = null; rendre();
      toast('Transcription impossible (' + er.message + '). Écris ou dicte au clavier.', 4500);
    }
  }

  /* ================= rédaction ================= */
  async function rediger() {
    if (!T.dictee.trim()) { toast('Raconte d\'abord ce que tu fais sur le chantier'); return; }
    occupe = 'redaction'; rendre();
    const c = T.chantierId ? Store.chantier(T.chantierId) : null;
    const ctx = {
      ville: (T.lieu && T.lieu.ville) || (c && c.ville) || '',
      statut: c ? Chantiers.nomStatut(c.statut) : '',
      surface: c && c.dev ? Math.round(c.dev) : null, pans: c ? (c.nPans || (c.pans || []).length) : null, pente: c && c.pente ? Math.round(c.pente) : null,
      photos: T.photos.length
    };
    const r = await Social.rediger(T.dictee, ctx);
    T.texte = r.texte; T.ia = r.ia; occupe = null; garder(); rendre();
    const el = $('#tPost'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ================= publication ================= */
  function postDuBrouillon(statut, date) {
    return { texte: T.texte, reseaux: T.reseaux.slice(), photos: T.photos.slice(), chantierId: T.chantierId, modele: 'terrain', cta: 'CALL', statut, date };
  }
  async function publier(quand) {
    const P = postDuBrouillon('planifie', quand === 'plustard' ? Social.prochainCreneau().toISOString() : new Date().toISOString());
    const graves = Social.problemes(P).filter((x) => x.grave);
    if (graves.length) { toast(graves[0].msg, 3500); return; }
    occupe = 'publication'; rendre();
    try {
      let p = Store.enregistrerPost(P), res = null;
      if (Social.srv()) {
        if (quand === 'plustard') { await Social.envoyer(p); res = { plustard: p.date }; }
        else { p = await Social.publierMaintenant(p); res = { post: p }; }
      } else if (quand === 'plustard') res = { plustard: p.date };
      else {
        const s = await Social.partager(p, P.reseaux[0]);
        if (s === 'partage') { Store.enregistrerPost(Object.assign({}, p, { statut: 'publie', resultats: { manuel: true } })); res = { manuel: true }; }
        else if (s === 'copie') { toast('Texte copié. Ouvre Facebook ou Instagram et colle-le avec les photos.', 5000); res = { copie: true, post: p }; }
        else { occupe = null; rendre(); return; }
      }
      if (T.chantierId) { const c = Store.chantier(T.chantierId); if (c) Store.majChantier(T.chantierId, { photos: Array.from(new Set((c.photos || []).concat(T.photos))) }); }
      T = Object.assign(vide(), { chantierId: T.chantierId, lieu: T.lieu, reseaux: T.reseaux, fini: res });
      garder();
    } catch (e) {
      console.warn(e); toast('Envoi impossible (' + e.message + '). Le post est gardé dans Réseaux → À publier.', 5000);
    }
    occupe = null; rendre(); root().scrollTop = 0;
  }

  /* ================= affichage ================= */
  function rendre() {
    const r = root(); if (!r) return;
    const y = r.scrollTop;
    const mode = modeVoix();
    const lieu = T.lieu ? esc([T.lieu.rue, T.lieu.ville].filter(Boolean).join(', ')) : 'Lieu du chantier';
    let h = '<div class="page terrain">';
    h += '<button class="lieu" id="tLieu">' + ic('pin', 'ic-s') + '<span class="grow">' + lieu + (T.chantierId ? '' : (T.lieu ? ' <small>· pas de chantier enregistré ici</small>' : ' <small>· touche pour choisir</small>')) + '</span>' + ic('chev-r', 'ic-s') + '</button>';
    if (T.fini) h += bilan();
    // 1. photos
    h += '<section class="etape"><div class="etape-t"><i>1</i><b>Photos</b><span class="muted">' + (T.photos.length ? T.photos.length + ' photo' + (T.photos.length > 1 ? 's' : '') : '') + '</span></div>'
      + '<div class="row" style="gap:10px"><label class="gros-btn grow">' + ic('camera') + '<span>Prendre une photo</span><input type="file" id="tCam" accept="image/*" capture="environment" hidden></label>'
      + '<label class="gros-btn second">' + ic('image') + '<span>Galerie</span><input type="file" id="tGal" accept="image/*" multiple hidden></label></div>'
      + (T.photos.length ? '<div class="bande" id="tBande">' + T.photos.map((id, i) => '<span class="vign" data-ph="' + esc(id) + '"><button class="vign-x" data-retire="' + esc(id) + '" aria-label="Retirer la photo ' + (i + 1) + '">' + ic('x', 'ic-s') + '</button></span>').join('') + '</div>' : '')
      + '</section>';
    // 2. voix
    const rec = !!enreg;
    h += '<section class="etape"><div class="etape-t"><i>2</i><b>Raconte ce que tu fais</b></div>'
      + '<div class="micro-zone"><button class="micro' + (rec ? ' rec' : '') + '" id="tMic" aria-pressed="' + rec + '" aria-label="' + (rec ? 'Arrêter l\'enregistrement' : 'Parler') + '"' + (occupe ? ' disabled' : '') + '>' + ic(rec ? 'stop' : 'mic') + '</button>'
      + '<div class="micro-txt">' + (rec ? '<b>J\'écoute… <span id="tTemps">0:00</span></b><span>Touche pour terminer</span>'
        : occupe === 'transcription' ? '<b>Je mets tes mots par écrit…</b><span>quelques secondes</span>'
          : '<b>' + (mode === 'clavier' ? 'Dicte au clavier' : 'Touche et parle') + '</b><span>' + (mode === 'clavier' ? 'Le micro du clavier écrit pour toi' : 'Ce que tu fais, où, pour qui, ce que ça change') + '</span>') + '</div></div>'
      + '<label class="field" style="margin-top:10px"><span>Ce que tu as dit</span><textarea id="tDictee" rows="3" placeholder="Ex. : on refait la couverture en ardoise d\'une longère à Reviers, on a changé deux chevrons abîmés, le client voulait garder le style d\'origine…">' + esc(T.dictee) + '</textarea></label>'
      + '</section>';
    // 3. post
    h += '<section class="etape" id="tPost"><div class="etape-t"><i>3</i><b>Le post</b>' + (T.texte && T.ia ? '<span class="pill pill-acc">' + ic('sparkle', 'ic-s') + 'rédigé pour toi</span>' : '') + '</div>';
    if (occupe === 'redaction') h += '<div class="note">' + ic('sparkle', 'ic-s') + ' Rédaction du post…</div>';
    else if (!T.texte) h += '<button class="btn btn-dark btn-block" id="tRediger"' + (T.dictee.trim() ? '' : ' disabled') + '>' + ic('sparkle', 'ic-s') + 'Écrire le post</button>';
    else {
      h += '<textarea class="input" id="tTexte" rows="7" style="width:100%;line-height:1.45">' + esc(T.texte) + '</textarea>'
        + '<div class="row" style="justify-content:space-between;margin-top:4px"><button class="btn btn-ghost btn-sm" id="tRefaire">' + ic('sparkle', 'ic-s') + 'Réécrire</button><button class="btn btn-ghost btn-sm" id="tDetail">Aperçu et options</button></div>'
        + '<div class="row-wrap" style="margin-top:8px">' + Social.ORDRE.map((r) => '<button class="chip" data-net="' + r + '" aria-pressed="' + (T.reseaux.indexOf(r) >= 0) + '">' + Social.badge(r) + Social.RESEAUX[r].nom + '</button>').join('') + '</div>';
      // sur le chantier, seulement ce qui bloque ou ce que Google refuserait
      const pb = Social.problemes(postDuBrouillon('planifie', null)).filter((x) => x.grave || /téléphone/.test(x.msg));
      if (pb.length) h += '<div class="note note-warn" style="margin-top:10px">' + pb.map((x) => esc(x.msg)).join('<br>') + '</div>';
      h += '<div class="pub"><button class="btn btn-primary btn-block" id="tPublier"' + (occupe ? ' disabled' : '') + '>' + ic('send', 'ic-s') + (occupe === 'publication' ? 'Publication…' : Social.srv() ? 'Publier maintenant' : 'Publier') + '</button>'
        + '<button class="btn btn-ghost btn-sm" id="tPlusTard"' + (occupe ? ' disabled' : '') + '>' + ic('clock', 'ic-s') + 'Plutôt ' + esc(UI.quand(Social.prochainCreneau())) + '</button></div>';
      if (!Social.srv()) h += '<p class="muted" style="font-size:13.5px;margin:8px 0 0">Comptes pas encore branchés : « Publier » ouvre le partage du téléphone avec les photos, le texte est copié.</p>';
    }
    h += '</section>';
    if (T.photos.length || T.dictee || T.texte) h += '<button class="btn btn-ghost btn-sm" id="tVider" style="margin-top:6px;color:var(--muted)">' + ic('trash', 'ic-s') + 'Tout effacer et recommencer</button>';
    // derniers posts
    const der = Store.posts().filter((p) => p.statut !== 'brouillon').sort((a, b) => new Date(b.date || b.cree) - new Date(a.date || a.cree)).slice(0, 3);
    if (der.length) h += '<div class="day-title">Derniers posts</div>' + der.map(Reseaux.lignePost).join('');
    h += '</div>';
    r.innerHTML = h;
    lier(r);
    r.scrollTop = y;
    vignettes();
  }
  function bilan() {
    const f = T.fini;
    let t = '';
    if (f.plustard) t = 'Programmé ' + esc(UI.quand(f.plustard)) + '. Tu le retrouves dans Réseaux.';
    else if (f.manuel) t = 'Partagé. Pense à le faire aussi sur les autres réseaux depuis Réseaux → À publier.';
    else if (f.copie) t = 'Texte copié : colle-le dans Facebook ou Instagram avec les photos. Le post reste dans Réseaux → À publier.';
    else if (f.post) {
      const r = f.post.resultats || {};
      t = Social.ORDRE.filter((k) => r[k]).map((k) => r[k].ok ? (r[k].url ? '<a href="' + esc(r[k].url) + '" target="_blank" rel="noopener">' + Social.RESEAUX[k].nom + ' ✓</a>' : Social.RESEAUX[k].nom + ' ✓') : '<span style="color:var(--err)">' + Social.RESEAUX[k].nom + ' : ' + esc(r[k].erreur || 'refusé') + '</span>').join(' · ') || 'Envoyé.';
    }
    return '<div class="note ' + (f.post && f.post.statut !== 'publie' ? 'note-warn' : 'note-ok') + '" style="margin-bottom:12px"><b>' + (f.post && f.post.statut !== 'publie' ? 'Publication en partie refusée' : 'C\'est parti') + '</b><br>' + t + '</div>';
  }
  async function vignettes() {
    for (const el of root().querySelectorAll('.vign[data-ph]')) { const u = await Store.urlPhoto(el.dataset.ph); if (u && !el.querySelector('img')) el.insertAdjacentHTML('afterbegin', '<img src="' + u + '" alt="">'); }
    Reseaux.vignettes(root());
  }
  async function ajouterPhotos(files) {
    if (!files.length) return;
    T.fini = null;
    for (const f of files) { try { T.photos.push(await Store.ajouterPhoto(f, { chantierId: T.chantierId })); } catch (e) { toast('Une photo n\'a pas pu être lue'); } }
    garder(); rendre();
  }
  function lier(r) {
    r.querySelector('#tLieu').onclick = fenetreLieu;
    r.querySelector('#tCam').onchange = (e) => { const f = Array.from(e.target.files || []); e.target.value = ''; ajouterPhotos(f); };
    r.querySelector('#tGal').onchange = (e) => { const f = Array.from(e.target.files || []); e.target.value = ''; ajouterPhotos(f); };
    r.querySelectorAll('[data-retire]').forEach((b) => b.onclick = () => { T.photos = T.photos.filter((x) => x !== b.dataset.retire); garder(); rendre(); });
    r.querySelector('#tMic').onclick = () => { T.fini = null; enreg ? arreter() : demarrer(); };
    const d = r.querySelector('#tDictee'); d.oninput = () => { T.dictee = d.value; garder(); const b = $('#tRediger'); if (b) b.disabled = !T.dictee.trim(); };
    const red = r.querySelector('#tRediger'); if (red) red.onclick = rediger;
    const ref = r.querySelector('#tRefaire'); if (ref) ref.onclick = rediger;
    const tx = r.querySelector('#tTexte'); if (tx) tx.oninput = () => { T.texte = tx.value; garder(); };
    r.querySelectorAll('[data-net]').forEach((b) => b.onclick = () => { const k = b.dataset.net, i = T.reseaux.indexOf(k); if (i >= 0) T.reseaux.splice(i, 1); else T.reseaux.push(k); T.reseaux.sort((a, z) => Social.ORDRE.indexOf(a) - Social.ORDRE.indexOf(z)); garder(); rendre(); });
    const pub = r.querySelector('#tPublier'); if (pub) pub.onclick = () => publier('maintenant');
    const pl = r.querySelector('#tPlusTard'); if (pl) pl.onclick = () => publier('plustard');
    const det = r.querySelector('#tDetail'); if (det) det.onclick = () => { const p = Store.enregistrerPost(postDuBrouillon('brouillon', null)); T = Object.assign(vide(), { chantierId: T.chantierId, lieu: T.lieu, reseaux: T.reseaux }); garder(); rendre(); Reseaux.composer({ id: p.id }); };
    const v = r.querySelector('#tVider'); if (v) v.onclick = async () => { if (await UI.confirmer('Tout effacer ?', 'Les photos restent dans le téléphone et dans le chantier ; le texte et la dictée sont effacés.', 'Effacer')) { T = Object.assign(vide(), { chantierId: T.chantierId, lieu: T.lieu }); garder(); rendre(); } };
    r.querySelectorAll('[data-post]').forEach((b) => b.onclick = () => Reseaux.composer({ id: b.dataset.post }));
  }

  UI.vue('chantier', {
    afficher(args) {
      if (args[0]) choisirChantier(args[0]);
      rendre(); localiser(false);
    },
    quitter() { if (enreg) arreter(); }
  });
  Store.on('posts', () => { if (UI.courante() === 'chantier' && !enreg && !occupe) rendre(); });
  window.Terrain = { etat: () => T };
})();
