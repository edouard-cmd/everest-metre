/* Everest — réseaux sociaux : règles par réseau, modèles de posts, créneaux, et lien avec le serveur de publication. */
(function () {
  const RESEAUX = {
    facebook: { nom: 'Facebook', court: 'FB', max: 63206, icone: 'fb', photosMax: 10 },
    instagram: { nom: 'Instagram', court: 'IG', max: 2200, icone: 'ig', photosMax: 10, photoObligatoire: true, hashtagsMax: 30 },
    google: { nom: 'Fiche Google', court: 'Google', max: 1500, icone: 'google', photosMax: 1, sansHashtag: true }
  };
  const ORDRE = ['facebook', 'instagram', 'google'];
  const badge = (n) => '<span class="net net-' + n + '" title="' + RESEAUX[n].nom + '"><svg class="ic" aria-hidden="true"><use href="#i-' + RESEAUX[n].icone + '"/></svg></span>';

  /* ---------- texte adapté à chaque réseau ---------- */
  const TEL = /(?:(?:\+|00)33\s?|0)[1-9](?:[\s.-]?\d{2}){4}/g;
  function texte(post, reseau) {
    const reg = Store.reglages();
    let t = (post.texte || '').trim();
    const sig = (post.hashtags !== false && reg.signature) ? reg.signature.trim() : '';
    if (reseau === 'google') {
      t = t.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    } else if (sig && !/#\S/.test(t)) {
      t = t + '\n\n' + sig;
    }
    return t;
  }
  /* Ce qui bloquerait la publication, réseau par réseau, dit simplement. */
  function problemes(post) {
    const out = [];
    const n = (post.photos || []).length;
    (post.reseaux || []).forEach((r) => {
      const R = RESEAUX[r], t = texte(post, r);
      if (t.length > R.max) out.push({ r, grave: true, msg: R.nom + ' : texte trop long de ' + (t.length - R.max) + ' caractères' });
      if (R.photoObligatoire && !n) out.push({ r, grave: true, msg: 'Instagram : il faut au moins une photo' });
      if (n > R.photosMax) out.push({ r, grave: false, msg: R.nom + ' : ' + (R.photosMax > 1 ? 'seules les ' + R.photosMax + ' premières photos partiront' : 'seule la première photo partira') });
      if (r === 'google' && TEL.test(t)) out.push({ r, grave: false, msg: 'Fiche Google : Google refuse souvent les posts avec un numéro de téléphone, le bouton « Appeler » suffit' });
      TEL.lastIndex = 0;
      if (r === 'instagram') { const h = (t.match(/#/g) || []).length; if (h > 30) out.push({ r, grave: true, msg: 'Instagram : 30 hashtags au maximum' }); }
      if (r === 'instagram' && /https?:\/\//.test(t)) out.push({ r, grave: false, msg: 'Instagram : les liens ne sont pas cliquables dans un post' });
    });
    if (!(post.texte || '').trim() && !n) out.push({ grave: true, msg: 'Le post est vide' });
    if (!(post.reseaux || []).length) out.push({ grave: true, msg: 'Choisis au moins un réseau' });
    return out;
  }

  /* ---------- modèles ---------- */
  const nf = (n, d) => (isFinite(n) ? n : 0).toLocaleString('fr-FR', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  const CONSEILS = [
    "Après un coup de vent, faites le tour de la maison : une tuile glissée ou une ardoise au sol, c'est de l'eau dans l'isolant à la prochaine pluie. Mieux vaut un petit passage maintenant qu'un plafond à refaire.",
    "Les feuilles tombées bouchent les gouttières et les descentes. L'eau déborde alors le long du mur et finit dans les fondations. Un nettoyage par an, à l'automne, évite bien des soucis.",
    "De la mousse sur le toit ? Elle garde l'humidité et soulève les tuiles avec le gel. On ne la retire jamais au nettoyeur haute pression : ça abîme la surface. Brossage doux et traitement adapté.",
    "Une tache au plafond sous les combles ne vient pas toujours de la tuile juste au-dessus. L'eau chemine le long des chevrons. Une recherche de fuite sérieuse commence par le grenier.",
    "Un faîtage scellé au mortier finit par se fissurer avec le temps. Les faîtages en closoir ventilé laissent respirer la toiture et tiennent bien mieux au vent.",
    "Avant de refaire l'isolation des combles, faites vérifier la couverture. Isoler sous un toit qui fuit, c'est jeter l'argent dans l'isolant mouillé.",
    "Les solins autour de la cheminée sont le premier point de fuite sur une toiture. Un contrôle tous les deux ou trois ans suffit souvent à éviter les dégâts."
  ];
  function contexte(ch) {
    const reg = Store.reglages();
    const c = ch || {};
    return {
      ville: c.ville || reg.entreprise.ville || 'chez nous',
      surface: c.dev ? nf(c.dev, 0) + ' m²' : '',
      pans: c.pans && c.pans.length ? c.pans.length : (c.nPans || 0),
      pente: c.pente ? Math.round(c.pente) + '°' : '',
      entreprise: reg.entreprise.nom || 'Everest',
      mois: UI.MOIS[(new Date().getMonth() + 1) % 12]
    };
  }
  const MODELES = [
    { id: 'avantapres', nom: 'Avant / après', ic: 'image',
      f: (x) => 'Avant / après à ' + x.ville + '.\n\n' + (x.surface ? 'Réfection de la couverture : ' + x.surface + ' de toiture' + (x.pans > 1 ? ' sur ' + x.pans + ' pans' : '') + (x.pente ? ', pente à ' + x.pente : '') + '.\n' : 'Réfection de la couverture.\n') + 'Dépose, contrôle de la charpente, liteaunage neuf, pose et finitions.\n\nUn projet de toiture ? On se déplace pour le devis, gratuitement.' },
    { id: 'encours', nom: 'Chantier en cours', ic: 'roof',
      f: (x) => 'En ce moment à ' + x.ville + ' 👷\n\n' + (x.surface ? x.surface + ' de toiture à reprendre' + (x.pans > 1 ? ', ' + x.pans + ' pans' : '') + '. ' : '') + 'Les photos de l\'avancée arrivent dans quelques jours.' },
    { id: 'conseil', nom: 'Conseil de couvreur', ic: 'bulb',
      f: () => 'Le conseil du couvreur\n\n' + CONSEILS[Math.floor(Date.now() / 6048e5) % CONSEILS.length] + '\n\nUne question sur votre toit ? Écrivez-nous en message.' },
    { id: 'avis', nom: 'Avis client', ic: 'check',
      f: (x) => '« Travail soigné, équipe à l\'heure et chantier propre. Je recommande. »\n\nMerci pour votre confiance ! Chantier réalisé à ' + x.ville + '.' },
    { id: 'dispo', nom: 'Disponibilités', ic: 'calendar',
      f: (x) => 'Il nous reste des créneaux en ' + x.mois + '.\n\nRéparation, recherche de fuite, démoussage, zinguerie, couverture neuve : on se déplace dans tout le Calvados pour le devis.\n\nÉcrivez-nous en message ou appelez-nous.' }
  ];
  const modele = (id, ch) => { const m = MODELES.find((x) => x.id === id); return m ? m.f(contexte(ch)) : ''; };

  /* ---------- rythme et créneaux ---------- */
  function creneau(d) {
    const reg = Store.reglages(); const [h, m] = (reg.rythme.heure || '18:00').split(':').map(Number);
    const x = new Date(d); x.setHours(h || 18, m || 0, 0, 0); return x;
  }
  /* Jours de publication prévus par le rythme et encore vides, sur n jours. */
  function creneauxLibres(depuis, n) {
    const reg = Store.reglages(); const jours = reg.rythme.jours || [];
    const ps = Store.posts().filter((p) => p.statut !== 'brouillon' && p.date);
    const out = [];
    for (let i = 0; i < n; i++) {
      const d = UI.ajJours(UI.jour0(depuis), i);
      if (jours.indexOf(d.getDay()) < 0) continue;
      const c = creneau(d);
      if (c < new Date()) continue;
      if (ps.some((p) => UI.memeJour(p.date, d))) continue;
      out.push(c);
    }
    return out;
  }
  function prochainCreneau() { return creneauxLibres(new Date(), 21)[0] || creneau(UI.ajJours(new Date(), 1)); }

  /* ---------- serveur de publication ---------- */
  const srv = () => { const s = Store.reglages().serveur || {}; return (s.url && s.cle) ? { url: s.url.replace(/\/+$/, ''), cle: s.cle } : null; };
  async function api(chemin, opts) {
    const s = srv(); if (!s) throw new Error('serveur non branché');
    opts = opts || {};
    const h = Object.assign({ 'x-everest-key': s.cle }, opts.headers || {});
    if (opts.json !== undefined) { h['content-type'] = 'application/json'; opts.body = JSON.stringify(opts.json); }
    const r = await fetch(s.url + chemin, { method: opts.method || 'GET', headers: h, body: opts.body });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
    if (!r.ok) throw new Error((j && j.erreur) || ('serveur ' + r.status));
    return j;
  }
  let etat = null, etatT = 0;
  async function statut(force) {
    if (!srv()) return { branche: false };
    if (!force && etat && Date.now() - etatT < 60000) return etat;
    try { etat = Object.assign({ branche: true }, await api('/api/status')); }
    catch (e) { etat = { branche: true, erreur: e.message }; }
    etatT = Date.now();
    return etat;
  }
  /* Photo recadrée pour Instagram (entre 4:5 et 1,91:1), sinon Instagram la refuse. */
  async function versionIG(ph) {
    const r = ph.w / ph.h; if (r >= 0.8 && r <= 1.91) return null;
    const img = await createImageBitmap(ph.blob);
    let sw = ph.w, sh = ph.h, sx = 0, sy = 0;
    if (r < 0.8) { sh = Math.round(ph.w / 0.8); sy = Math.round((ph.h - sh) / 2); } else { sw = Math.round(ph.h * 1.91); sx = Math.round((ph.w - sw) / 2); }
    const c = document.createElement('canvas'); c.width = sw; c.height = sh;
    c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.88));
  }
  async function envoyerMedia(blob) { return api('/api/media', { method: 'POST', body: blob, headers: { 'content-type': 'image/jpeg' } }); }
  /* Envoie (ou met à jour) un post sur le serveur, qui le publiera à l'heure dite. */
  async function envoyer(post) {
    const media = Object.assign({}, post.media || {});
    for (const id of post.photos || []) {
      if (media[id] && media[id].url) continue;
      const ph = await Store.photo(id); if (!ph) continue;
      const m = await envoyerMedia(ph.blob);
      const ig = (post.reseaux || []).indexOf('instagram') >= 0 ? await versionIG(ph) : null;
      media[id] = { url: m.url, ig: ig ? (await envoyerMedia(ig)).url : null };
    }
    const corps = {
      id: post.id, date: post.date, statut: post.statut, reseaux: post.reseaux, cta: post.cta == null ? 'CALL' : post.cta, site: Store.reglages().entreprise.site || '',
      textes: Object.fromEntries((post.reseaux || []).map((r) => [r, texte(post, r)])),
      medias: (post.photos || []).map((id) => media[id]).filter(Boolean)
    };
    const r = await api('/api/posts/' + encodeURIComponent(post.id), { method: 'PUT', json: corps });
    return Store.enregistrerPost(Object.assign({}, post, { media, serveur: true, resultats: r.resultats || post.resultats }));
  }
  async function publierMaintenant(post) {
    const p = await envoyer(Object.assign({}, post, { statut: 'planifie', date: new Date().toISOString() }));
    const r = await api('/api/posts/' + encodeURIComponent(p.id) + '/publier', { method: 'POST' });
    return Store.enregistrerPost(Object.assign({}, p, { statut: r.statut, resultats: r.resultats, date: p.date }));
  }
  async function retirer(post) { if (post.serveur && srv()) await api('/api/posts/' + encodeURIComponent(post.id), { method: 'DELETE' }).catch(() => {}); }
  /* Récupère sur le serveur ce qui a été publié (ou a échoué) depuis la dernière ouverture. */
  async function synchro() {
    if (!srv()) return false;
    try {
      const r = await api('/api/posts');
      const loin = {}; (r.posts || []).forEach((p) => { loin[p.id] = p; });
      let change = false;
      const list = Store.posts().map((p) => {
        const l = loin[p.id];
        if (!l || (l.statut === p.statut && JSON.stringify(l.resultats || {}) === JSON.stringify(p.resultats || {}))) return p;
        change = true; return Object.assign({}, p, { statut: l.statut, resultats: l.resultats });
      });
      if (change) Store.majPosts(list);
      return change;
    } catch (e) { return false; }
  }

  /* ---------- voix et rédaction ---------- */
  /* Transcription d'une note vocale (WAV 16 kHz) par le serveur. */
  async function transcrire(wav) {
    const r = await api('/api/transcrire', { method: 'POST', body: wav, headers: { 'content-type': 'audio/wav' } });
    return (r && r.texte) || '';
  }
  /* Post rédigé à partir de ce que l'artisan a dit sur le chantier. Sans serveur : mise en forme simple. */
  async function rediger(dictee, ctx) {
    ctx = ctx || {};
    if (srv()) {
      try {
        const reg = Store.reglages();
        const r = await api('/api/rediger', { method: 'POST', json: { dictee, contexte: Object.assign({ entreprise: reg.entreprise.nom, villeEntreprise: reg.entreprise.ville }, ctx) } });
        if (r && r.texte) return { texte: r.texte.trim(), ia: true };
      } catch (e) { console.warn('[rédaction]', e); }
    }
    return { texte: miseEnForme(dictee, ctx), ia: false };
  }
  function miseEnForme(dictee, ctx) {
    let t = String(dictee || '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    t = t.charAt(0).toUpperCase() + t.slice(1);
    if (!/[.!?…]$/.test(t)) t += '.';
    const lieu = ctx.ville ? 'Sur un chantier à ' + ctx.ville + '.\n\n' : '';
    return lieu + t + '\n\nUn projet de toiture ? Écrivez-nous en message.';
  }

  /* ---------- partage manuel (sans serveur) ---------- */
  async function partager(post, reseau) {
    const t = texte(post, reseau || 'facebook');
    const files = [];
    for (const id of (post.photos || []).slice(0, 10)) { const ph = await Store.photo(id); if (ph) files.push(new File([ph.blob], 'everest-' + (files.length + 1) + '.jpg', { type: 'image/jpeg' })); }
    try { if (navigator.clipboard) await navigator.clipboard.writeText(t); } catch (e) {}
    if (navigator.canShare && files.length && navigator.canShare({ files })) {
      try { await navigator.share({ files, text: t }); return 'partage'; } catch (e) { if (e.name === 'AbortError') return 'annule'; }
    }
    return 'copie';
  }

  window.Social = { RESEAUX, ORDRE, badge, texte, problemes, MODELES, modele, contexte, creneau, creneauxLibres, prochainCreneau,
    srv, api, statut, envoyer, publierMaintenant, retirer, synchro, partager, transcrire, rediger, miseEnForme };
})();
