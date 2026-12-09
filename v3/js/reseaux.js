/* Everest — Réseaux : l'agenda des posts, la file à publier, les idées tirées des chantiers, les comptes branchés,
   et l'éditeur de post (photos, texte, réseaux, date) avec l'aperçu réseau par réseau. */
(function () {
  const { $, esc, nf, ic, toast } = UI;
  const S = { onglet: 'agenda', vue: null, semaine: UI.lundi(new Date()), mois: new Date(new Date().getFullYear(), new Date().getMonth(), 1), jour: UI.jour0(new Date()) };
  const root = () => $('#view-reseaux');
  const large = () => window.matchMedia('(min-width: 900px)').matches;
  const STATUT = { brouillon: ['Brouillon', 'pill'], planifie: ['Programmé', 'pill pill-acc'], publie: ['Publié', 'pill pill-ok'], erreur: ['À reprendre', 'pill pill-err'], partiel: ['En partie publié', 'pill pill-warn'] };
  const enRetard = (p) => p.statut === 'planifie' && p.date && new Date(p.date) <= new Date() && !Social.srv();
  const tries = () => Store.posts().slice().sort((a, b) => new Date(a.date || a.cree) - new Date(b.date || b.cree));

  /* ---------- une ligne de post (aussi utilisée dans la fiche chantier) ---------- */
  function lignePost(p) {
    const st = enRetard(p) ? ['À publier maintenant', 'pill pill-warn'] : (STATUT[p.statut] || STATUT.brouillon);
    return '<button class="post" data-post="' + esc(p.id) + '"><span class="thumb" data-thumb="' + esc((p.photos || [])[0] || '') + '">' + ic('image') + '</span>'
      + '<span class="body"><span class="meta"><time>' + (p.date ? esc(UI.quand(p.date)) : 'Sans date') + '</time><span class="nets">' + (p.reseaux || []).map(Social.badge).join('') + '</span><span class="' + st[1] + '">' + st[0] + '</span></span>'
      + '<p>' + esc((p.texte || '').slice(0, 220) || 'Post sans texte') + '</p></span></button>';
  }
  async function vignettes(r) {
    for (const el of r.querySelectorAll('[data-thumb]')) { const id = el.dataset.thumb; if (!id) continue; const u = await Store.urlPhoto(id); if (u) el.innerHTML = '<img src="' + u + '" alt="">'; }
  }

  /* ---------- page ---------- */
  async function page() {
    const ps = Store.posts();
    const futurs = ps.filter((p) => p.statut === 'planifie' && new Date(p.date) > new Date()).sort((a, b) => new Date(a.date) - new Date(b.date));
    const sem0 = UI.lundi(new Date()), sem1 = UI.ajJours(sem0, 7);
    const semaine = ps.filter((p) => p.date && new Date(p.date) >= sem0 && new Date(p.date) < sem1 && p.statut !== 'brouillon');
    const reg = Store.reglages();
    const retard = ps.filter(enRetard).length;
    const srv = Social.srv();
    if (!S.vue) S.vue = large() ? 'mois' : 'semaine';
    let h = '<div class="page">';
    h += '<div class="page-head sec"><div><h1>Réseaux</h1><p>' + (futurs.length ? 'Prochain post ' + esc(UI.quand(futurs[0].date)) : 'Aucun post programmé') + '</p></div><a class="nets" id="rsComptes" href="#/reseaux/comptes" style="text-decoration:none"></a></div>';
    h += '<div class="seg" role="tablist" style="margin-bottom:12px">' + [['agenda', 'Agenda'], ['file', 'À publier' + (retard ? ' · ' + retard : '')], ['idees', 'Idées'], ['comptes', 'Comptes']].map(([k, v]) => '<button role="tab" data-onglet="' + k + '" aria-pressed="' + (S.onglet === k) + '">' + v + '</button>').join('') + '</div>';
    if (retard && S.onglet !== 'file') h += '<button class="note note-warn" style="display:block;width:100%;text-align:left;border:0;margin-bottom:12px;font-weight:600" data-onglet="file">' + retard + ' post' + (retard > 1 ? 's' : '') + ' à publier maintenant →</button>';
    if (S.onglet === 'agenda') {
      const libres14 = Social.creneauxLibres(new Date(), 14).length;
      h += '<div class="kpis"><div class="kpi"><span class="num">' + semaine.filter((p) => p.statut === 'publie').length + '<span class="muted" style="font-size:.66em"> / ' + Math.max(semaine.length, (reg.rythme.jours || []).length) + '</span></span><small>publiés cette semaine</small></div>'
        + '<div class="kpi"><span class="num">' + futurs.length + '</span><small>programmé' + (futurs.length > 1 ? 's' : '') + '</small></div>'
        + '<div class="kpi"><span class="num">' + libres14 + '</span><small>créneau' + (libres14 > 1 ? 'x libres' : ' libre') + ' sur 14 j</small></div></div>';
    }
    h += '<div id="rsCorps">' + ({ agenda, file, idees, comptes })[S.onglet]() + '</div></div>';
    h += '<button class="fab" id="rsNew">' + ic('plus') + 'Nouveau post</button>';
    root().innerHTML = h;
    lier(root());
    vignettes(root());
    badgesComptes();
  }

  function lier(r) {
    r.querySelectorAll('[data-onglet]').forEach((b) => b.onclick = () => { UI.aller('#/reseaux/' + b.dataset.onglet); });
    r.querySelectorAll('[data-post]').forEach((b) => b.onclick = () => composer({ id: b.dataset.post }));
    r.querySelectorAll('[data-slot]').forEach((b) => b.onclick = () => composer({ date: b.dataset.slot }));
    r.querySelectorAll('[data-idee]').forEach((b) => b.onclick = () => { const i = JSON.parse(b.dataset.idee); composer(i); });
    r.querySelectorAll('[data-vue]').forEach((b) => b.onclick = () => { S.vue = b.dataset.vue; page(); });
    r.querySelectorAll('[data-nav]').forEach((b) => b.onclick = () => {
      const d = +b.dataset.nav;
      if (S.vue === 'mois') S.mois = new Date(S.mois.getFullYear(), S.mois.getMonth() + d, 1);
      else { S.semaine = UI.ajJours(S.semaine, 7 * d); S.jour = d ? S.semaine : S.jour; }
      if (!d) { S.semaine = UI.lundi(new Date()); S.mois = new Date(new Date().getFullYear(), new Date().getMonth(), 1); S.jour = UI.jour0(new Date()); }
      page();
    });
    r.querySelectorAll('[data-jour]').forEach((b) => b.onclick = () => { S.jour = new Date(+b.dataset.jour); const el = root().querySelector('[data-titre-jour="' + b.dataset.jour + '"]'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); page(); });
    r.querySelectorAll('[data-cellj]').forEach((c) => c.addEventListener('click', (e) => { if (e.target.closest('button')) return; const d = new Date(+c.dataset.cellj); S.vue = 'semaine'; S.semaine = UI.lundi(d); S.jour = d; page(); }));
    r.querySelectorAll('[data-fait]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); const p = Store.post(b.dataset.fait); Store.enregistrerPost(Object.assign({}, p, { statut: 'publie', resultats: { manuel: true } })); toast('Noté comme publié'); page(); });
    r.querySelectorAll('[data-partage]').forEach((b) => b.onclick = async (e) => { e.stopPropagation(); const p = Store.post(b.dataset.partage); const res = await Social.partager(p, b.dataset.res); if (res === 'copie') toast('Texte copié : colle-le dans l\'appli du réseau'); });
    r.querySelectorAll('[data-connect]').forEach((b) => b.onclick = () => connecter(b.dataset.connect));
    const n = r.querySelector('#rsNew'); if (n) n.onclick = () => composer({});
  }

  /* ---------- agenda ---------- */
  function postsDuJour(d) { return tries().filter((p) => p.date && UI.memeJour(p.date, d)); }
  function agenda() {
    const outils = '<div class="row" style="margin-bottom:10px"><div class="seg"><button data-vue="semaine" aria-pressed="' + (S.vue === 'semaine') + '">Semaine</button><button data-vue="mois" aria-pressed="' + (S.vue === 'mois') + '">Mois</button></div><span class="grow"></span>'
      + '<button class="icon-btn" data-nav="-1" aria-label="Précédent">' + ic('chev-l') + '</button><button class="btn btn-ghost btn-sm" data-nav="0">Aujourd\'hui</button><button class="icon-btn" data-nav="1" aria-label="Suivant">' + ic('chev-r') + '</button></div>';
    return outils + (S.vue === 'mois' ? mois() : semaine());
  }
  function semaine() {
    const auj = UI.jour0(new Date());
    const libres = Social.creneauxLibres(S.semaine, 7);
    const fin = UI.ajJours(S.semaine, 6);
    let h = '<div class="day-title" style="margin-top:0">' + S.semaine.getDate() + ' ' + (S.semaine.getMonth() !== fin.getMonth() ? UI.MOIS[S.semaine.getMonth()] + ' ' : '') + '– ' + fin.getDate() + ' ' + UI.MOIS[fin.getMonth()] + '</div>';
    h += '<div class="week">';
    for (let i = 0; i < 7; i++) {
      const d = UI.ajJours(S.semaine, i), ps = postsDuJour(d), lib = libres.filter((x) => UI.memeJour(x, d)).length;
      h += '<button class="day' + (UI.memeJour(d, auj) ? ' today' : '') + '" data-jour="' + d.getTime() + '" aria-pressed="' + UI.memeJour(d, S.jour) + '"><small>' + UI.JOURS[d.getDay()].replace('.', '') + '</small><span class="num">' + d.getDate() + '</span><span class="dots">' + ps.slice(0, 3).map(() => '<i></i>').join('') + (lib ? '<i class="slot"></i>' : '') + '</span></button>';
    }
    h += '</div>';
    let rien = true;
    for (let i = 0; i < 7; i++) {
      const d = UI.ajJours(S.semaine, i);
      const ps = postsDuJour(d), lib = libres.filter((x) => UI.memeJour(x, d));
      if (!ps.length && !lib.length) continue;
      rien = false;
      h += '<div class="day-title" data-titre-jour="' + d.getTime() + '">' + UI.JOURS_L[d.getDay()] + ' ' + d.getDate() + ' ' + UI.MOIS[d.getMonth()] + (UI.memeJour(d, auj) ? ' · aujourd\'hui' : '') + '</div>';
      h += ps.map((p) => lignePost(p) + (enRetard(p) ? actionsManuelles(p) : '')).join('');
      h += lib.map((x) => '<button class="slot-row" data-slot="' + x.toISOString() + '">' + ic('plus') + '<span class="grow"><b>Créneau libre à ' + UI.heure(x) + '</b><br><small class="muted">Ton rythme prévoit un post ce jour-là</small></span>' + ic('chev-r', 'ic-s') + '</button>').join('');
    }
    if (rien) h += '<div class="empty"><b>Semaine calme</b>Aucun post ni créneau prévu. Règle ton rythme de publication dans Réglages, ou crée un post.</div>';
    return h;
  }
  function mois() {
    const m0 = S.mois, auj = UI.jour0(new Date());
    const d0 = UI.lundi(m0);
    const libres = Social.creneauxLibres(d0, 42);
    let h = '<div class="day-title" style="margin-top:0">' + UI.MOIS[m0.getMonth()] + ' ' + m0.getFullYear() + '</div><div class="month">';
    ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'].forEach((j) => { h += '<div class="dh">' + j + '</div>'; });
    for (let i = 0; i < 42; i++) {
      const d = UI.ajJours(d0, i);
      if (i >= 35 && d.getMonth() !== m0.getMonth()) break;
      const ps = postsDuJour(d), lib = libres.filter((x) => UI.memeJour(x, d));
      h += '<div class="cell' + (d.getMonth() !== m0.getMonth() ? ' out' : '') + (UI.memeJour(d, auj) ? ' today' : '') + '" data-cellj="' + d.getTime() + '"><span class="d">' + d.getDate() + '</span>'
        + ps.map((p) => '<button class="ev st-' + (enRetard(p) ? 'erreur' : p.statut) + '" data-post="' + esc(p.id) + '"><span class="nets" style="flex:0 0 auto">' + (p.reseaux || []).slice(0, 3).map((r) => '<i style="width:7px;height:7px;border-radius:50%;display:inline-block;background:' + ({ facebook: 'var(--fb)', instagram: 'var(--ig)', google: '#34A853' })[r] + '"></i>').join('') + '</span><span>' + UI.hhmm(p.date) + ' ' + esc((p.texte || 'Post').slice(0, 40)) + '</span></button>').join('')
        + lib.map((x) => '<button class="ev slot" data-slot="' + x.toISOString() + '"><span>+ créneau ' + UI.hhmm(x) + '</span></button>').join('')
        + '</div>';
    }
    return h + '</div>';
  }
  function actionsManuelles(p) {
    return '<div class="row" style="margin:6px 0 0 82px;gap:8px;flex-wrap:wrap"><button class="btn btn-primary btn-sm" data-partage="' + esc(p.id) + '">' + ic('share', 'ic-s') + 'Partager</button><button class="btn btn-sm" data-fait="' + esc(p.id) + '">' + ic('check', 'ic-s') + 'C\'est publié</button></div>';
  }

  /* ---------- à publier ---------- */
  function file() {
    const ps = tries();
    const retard = ps.filter(enRetard);
    const err = ps.filter((p) => p.statut === 'erreur' || p.statut === 'partiel');
    const brouillons = ps.filter((p) => p.statut === 'brouillon').reverse();
    const prog = ps.filter((p) => p.statut === 'planifie' && !enRetard(p));
    const pub = ps.filter((p) => p.statut === 'publie').reverse().slice(0, 12);
    const bloc = (titre, l, extra) => l.length ? '<div class="day-title">' + titre + '</div>' + l.map((p) => lignePost(p) + (extra ? extra(p) : '') + resultats(p)).join('') : '';
    const h = bloc('À publier maintenant', retard, actionsManuelles) + bloc('À reprendre', err) + bloc('Programmés', prog) + bloc('Brouillons', brouillons) + bloc('Publiés récemment', pub);
    return h || '<div class="empty"><b>Rien en attente</b>Crée un post depuis un chantier ou depuis l\'onglet Idées.</div>';
  }
  function resultats(p) {
    const r = p.resultats; if (!r || r.manuel) return '';
    const l = Social.ORDRE.filter((k) => r[k]).map((k) => r[k].ok
      ? (r[k].url ? '<a class="pill pill-ok" href="' + esc(r[k].url) + '" target="_blank" rel="noopener">' + Social.RESEAUX[k].court + ' ✓ voir</a>' : '<span class="pill pill-ok">' + Social.RESEAUX[k].court + ' ✓</span>')
      : '<span class="pill pill-err" title="' + esc(r[k].erreur || '') + '">' + Social.RESEAUX[k].court + ' : ' + esc((r[k].erreur || 'échec').slice(0, 60)) + '</span>');
    return l.length ? '<div class="row-wrap" style="margin:6px 0 0 82px">' + l.join('') + '</div>' : '';
  }

  /* ---------- idées ---------- */
  function idees() {
    const ps = Store.posts();
    const out = [];
    Store.chantiers().slice(0, 30).forEach((c) => {
      const deja = ps.filter((p) => p.chantierId === c.id);
      const n = (c.photos || []).length;
      if (c.statut === 'termine' && n >= 2 && !deja.some((p) => p.modele === 'avantapres')) out.push({ t: 'Avant / après à ' + (c.ville || Chantiers.rue(c.label)), s: n + ' photos · chantier terminé', i: { chantierId: c.id, modele: 'avantapres', photos: c.photos.slice(0, 4) }, ic: 'image' });
      else if (n && !deja.length) out.push({ t: 'Montrer le chantier de ' + (c.ville || Chantiers.rue(c.label)), s: n + ' photo' + (n > 1 ? 's' : '') + ' pas encore postée' + (n > 1 ? 's' : ''), i: { chantierId: c.id, modele: 'encours', photos: c.photos.slice(0, 4) }, ic: 'roof' });
      else if (!n && (c.statut === 'encours' || c.statut === 'signe')) out.push({ t: 'Photos à prendre à ' + (c.ville || Chantiers.rue(c.label)), s: 'Chantier ' + Chantiers.nomStatut(c.statut).toLowerCase() + ' sans photo : la prochaine visite est le bon moment', lien: '#/chantiers/' + c.id, ic: 'camera' });
    });
    const dernier = (m) => ps.filter((p) => p.modele === m).map((p) => new Date(p.date || p.cree)).sort((a, b) => b - a)[0];
    const vieux = (m, j) => { const d = dernier(m); return !d || (Date.now() - d) / 864e5 > j; };
    if (vieux('conseil', 14)) out.push({ t: 'Un conseil de couvreur', s: 'Rien à photographier cette semaine ? Un conseil utile rassure et se partage', i: { modele: 'conseil' }, ic: 'bulb' });
    if (vieux('dispo', 30)) out.push({ t: 'Annoncer tes disponibilités', s: 'Une fois par mois, ça déclenche des demandes de devis', i: { modele: 'dispo' }, ic: 'calendar' });
    if (vieux('avis', 30)) out.push({ t: 'Partager un avis client', s: 'Recopie un avis Google reçu : la preuve la plus forte', i: { modele: 'avis' }, ic: 'check' });
    return out.map((x) => x.lien
      ? '<a class="idea" href="' + x.lien + '" style="text-decoration:none">' + ic(x.ic) + '<span class="grow"><b>' + esc(x.t) + '</b><small>' + esc(x.s) + '</small></span>' + ic('chev-r', 'ic-s') + '</a>'
      : '<button class="idea" style="width:100%;text-align:left" data-idee=\'' + esc(JSON.stringify(x.i)) + '\'>' + ic(x.ic) + '<span class="grow"><b>' + esc(x.t) + '</b><small>' + esc(x.s) + '</small></span><span class="btn btn-sm">Préparer</span></button>').join('')
      || '<div class="empty"><b>Pas d\'idée en attente</b>Ajoute des photos à tes chantiers : les idées de posts viendront d\'elles.</div>';
  }

  /* ---------- comptes ---------- */
  let etatComptes = null;
  function comptes() {
    const srv = Social.srv();
    if (!srv) {
      return '<div class="note note-acc" style="margin-bottom:12px"><b>Mode préparation.</b> Tu prépares et programmes ici. À l\'heure dite, l\'appli te prévient et tu publies en deux touches : photos et texte partent ensemble.</div><div class="card"><h2>Brancher la publication automatique</h2><p style="margin:8px 0 0;line-height:1.5">Trois réglages à faire une seule fois, sans abonnement : un petit serveur gratuit (Cloudflare) qui garde les accès et publie à l\'heure prévue, une appli Meta pour Facebook et Instagram, un accès Google pour la fiche d\'établissement. Le guide pas à pas est sur GitHub.</p>'
        + '<div class="row-wrap" style="margin-top:14px"><a class="btn btn-dark" href="https://github.com/edouard-cmd/everest-metre/blob/main/serveur/GUIDE.md" target="_blank" rel="noopener">' + ic('link', 'ic-s') + 'Ouvrir le guide</a><a class="btn" href="#/reglages">Saisir l\'adresse du serveur</a></div></div>'
        + Social.ORDRE.map((r) => '<div class="card acc-card">' + Social.badge(r) + '<div class="grow"><b>' + Social.RESEAUX[r].nom + '</b><br><small class="muted">En mode préparation : partage manuel en deux touches</small></div></div>').join('');
    }
    const e = etatComptes;
    if (!e) { Social.statut(true).then((x) => { etatComptes = x; if (S.onglet === 'comptes') page(); }); return '<div class="note">Connexion au serveur…</div>'; }
    if (e.erreur) return '<div class="note note-warn">Le serveur ne répond pas : ' + esc(e.erreur) + '. Vérifie l\'adresse et la clé dans <a href="#/reglages">Réglages</a>.</div>';
    const m = e.meta || {}, g = e.google || {};
    const carte = (r, ok, nom, detail, bouton) => '<div class="card acc-card">' + Social.badge(r) + '<div class="grow"><b>' + Social.RESEAUX[r].nom + '</b><br><small class="muted">' + (ok ? esc(nom) : esc(detail)) + '</small></div>'
      + (ok ? '<span class="pill pill-ok">Connecté</span>' : '') + (bouton ? '<button class="btn btn-sm' + (ok ? '' : ' btn-primary') + '" data-connect="' + bouton + '">' + (ok ? 'Reconnecter' : 'Connecter') + '</button>' : '') + '</div>';
    return carte('facebook', m.page, m.page && ('Page ' + m.page.nom), 'Connecte le compte qui gère la page Facebook', 'meta')
      + carte('instagram', m.instagram, m.instagram && ('@' + m.instagram.nom), m.page ? 'Le compte Instagram doit être professionnel et relié à la page Facebook' : 'Se connecte en même temps que Facebook', m.page ? null : null)
      + carte('google', g.lieu, g.lieu && g.lieu.nom, g.attente ? 'Accès à l\'API Google en attente de validation (jusqu\'à 14 jours)' : 'Connecte le compte Google qui gère la fiche', 'google')
      + (e.prochain ? '<p class="muted" style="font-size:14px">Le serveur vérifie toutes les 5 minutes s\'il y a un post à publier. Prochain : ' + esc(UI.quand(e.prochain)) + '.</p>' : '<p class="muted" style="font-size:14px">Le serveur vérifie toutes les 5 minutes s\'il y a un post à publier.</p>');
  }
  function connecter(qui) {
    const s = Social.srv(); if (!s) return;
    window.open(s.url + '/auth/' + qui + '/debut?k=' + encodeURIComponent(s.cle), '_blank');
    toast('Termine la connexion dans l\'onglet ouvert, puis reviens ici', 4000);
    const t = setInterval(async () => { const x = await Social.statut(true); etatComptes = x; if (UI.courante() === 'reseaux' && S.onglet === 'comptes') page(); }, 5000);
    setTimeout(() => clearInterval(t), 120000);
  }
  async function badgesComptes() {
    const el = $('#rsComptes'); if (!el) return;
    if (!Social.srv()) { el.innerHTML = '<span class="pill">Mode préparation</span>'; return; }
    const e = await Social.statut();
    if (!$('#rsComptes')) return;
    if (e.erreur) { $('#rsComptes').innerHTML = '<span class="pill pill-err">Serveur injoignable</span>'; return; }
    const on = [['facebook', e.meta && e.meta.page], ['instagram', e.meta && e.meta.instagram], ['google', e.google && e.google.lieu]];
    $('#rsComptes').innerHTML = on.map(([r, ok]) => '<span style="opacity:' + (ok ? 1 : 0.3) + '" title="' + Social.RESEAUX[r].nom + (ok ? ' connecté' : ' non connecté') + '">' + Social.badge(r) + '</span>').join('');
  }

  /* ================= éditeur de post ================= */
  function composer(init) {
    init = init || {};
    const exist = init.id ? Store.post(init.id) : null;
    const reg = Store.reglages();
    const P = exist ? JSON.parse(JSON.stringify(exist)) : {
      texte: '', reseaux: ['facebook', 'instagram', 'google'], photos: init.photos || [], chantierId: init.chantierId || null,
      modele: init.modele || null, cta: 'CALL', statut: 'brouillon', date: init.date || null
    };
    if (!exist && init.modele) P.texte = Social.modele(init.modele, P.chantierId ? Store.chantier(P.chantierId) : null);
    let quand = exist ? (exist.date ? 'choisir' : 'creneau') : (init.date ? 'choisir' : 'creneau');
    let dateChoisie = P.date ? new Date(P.date) : Social.prochainCreneau();
    let apercu = P.reseaux[0] || 'facebook';
    const ch = () => P.chantierId ? Store.chantier(P.chantierId) : null;
    const dejaPublie = exist && exist.statut === 'publie';

    const c = UI.ouvrir(UI.tete(exist ? 'Modifier le post' : 'Nouveau post') + '<div class="compose"><div id="cpForm"></div><div class="preview-col" id="cpPrev"></div></div><div class="modal-foot" id="cpFoot"></div>');
    const form = c.querySelector('#cpForm'), prev = c.querySelector('#cpPrev'), foot = c.querySelector('#cpFoot');

    function rendreForm() {
      const c0 = ch();
      const dispo = [].concat(P.photos, ((c0 && c0.photos) || []).filter((x) => P.photos.indexOf(x) < 0));
      let h = '';
      if (c0) h += '<p class="muted" style="margin:0 0 4px;font-weight:600">' + ic('roof', 'ic-s') + ' ' + esc(Chantiers.rue(c0.label)) + ', ' + esc(c0.ville || '') + '</p>';
      h += '<div class="field"><span>Photos <small style="display:inline;text-transform:none;letter-spacing:0;font-weight:600;color:var(--muted)">· touche pour choisir et ordonner</small></span><div class="photos" id="cpPhotos"><button class="add" id="cpAdd">' + ic('camera') + 'Ajouter</button>'
        + dispo.map((id) => { const k = P.photos.indexOf(id); return '<button class="ph" data-ph="' + esc(id) + '" aria-pressed="' + (k >= 0) + '">' + (k >= 0 ? '<span class="n">' + (k + 1) + '</span>' : '') + '</button>'; }).join('')
        + '</div><input type="file" id="cpFile" accept="image/*" multiple hidden></div>';
      h += '<div class="field"><span>Modèle</span><div class="tpl">' + Social.MODELES.map((m) => '<button class="chip" data-tpl="' + m.id + '" aria-pressed="' + (P.modele === m.id) + '">' + ic(m.ic) + m.nom + '</button>').join('') + '</div></div>';
      h += '<label class="field"><span>Texte <b class="counter" id="cpCount"></b></span><textarea id="cpTexte" rows="7" placeholder="Ce qu\'on fait, où, ce que ça change pour le client…">' + esc(P.texte) + '</textarea>' + (P._avant ? '<button type="button" class="btn btn-ghost btn-sm" id="cpRetablir" style="margin-top:4px">Rétablir mon texte</button>' : '')
        + '</label><label class="switch" style="margin-top:6px"><span style="font-size:15px;font-weight:600">Ajouter les hashtags de la signature <small class="muted" style="display:block;font-weight:500">' + esc(reg.signature || 'aucune signature dans Réglages') + '</small></span><input type="checkbox" id="cpHash"' + (P.hashtags !== false ? ' checked' : '') + '></label>';
      h += '<div class="field"><span>Où publier</span>' + Social.ORDRE.map((r) => '<button class="net-toggle" data-net="' + r + '" aria-pressed="' + (P.reseaux.indexOf(r) >= 0) + '">' + Social.badge(r) + '<b>' + Social.RESEAUX[r].nom + '<small>' + ({ facebook: 'Page de l\'entreprise', instagram: 'Photo obligatoire · 2 200 caractères', google: 'Fiche d\'établissement · 1 photo · 1 500 caractères' })[r] + '</small></b><span class="tick">' + (P.reseaux.indexOf(r) >= 0 ? ic('check', 'ic-s') : '') + '</span></button>').join('') + '</div>';
      if (P.reseaux.indexOf('google') >= 0) h += '<label class="field"><span>Bouton sur la fiche Google</span><select id="cpCta"><option value="CALL"' + (P.cta === 'CALL' ? ' selected' : '') + '>Appeler</option><option value="LEARN_MORE"' + (P.cta === 'LEARN_MORE' ? ' selected' : '') + (reg.entreprise.site ? '' : ' disabled') + '>En savoir plus (site web)</option><option value=""' + (!P.cta ? ' selected' : '') + '>Aucun bouton</option></select></label>';
      if (!dejaPublie) {
        const cr = Social.prochainCreneau();
        h += '<div class="field"><span>Quand</span><div class="seg" style="width:100%"><button data-quand="creneau" aria-pressed="' + (quand === 'creneau') + '">' + esc(UI.quand(cr).replace(' à ', ' ')) + '</button><button data-quand="choisir" aria-pressed="' + (quand === 'choisir') + '">Autre date</button><button data-quand="maintenant" aria-pressed="' + (quand === 'maintenant') + '">Maintenant</button></div>'
          + (quand === 'choisir' ? '<div class="row" style="margin-top:8px"><input class="input grow" type="date" id="cpDate" value="' + UI.inputDate(dateChoisie) + '" min="' + UI.inputDate(new Date()) + '"><input class="input" style="width:130px" type="time" id="cpHeure" value="' + UI.hhmm(dateChoisie) + '"></div>' : '')
          + '<small>' + (quand === 'creneau' ? 'Prochain créneau libre de ton rythme de publication.' : quand === 'maintenant' ? (Social.srv() ? 'Part dès que tu valides.' : 'Ouvre le partage du téléphone avec les photos et le texte.') : '') + '</small></div>';
      }
      h += '<div id="cpPb"></div>';
      form.innerHTML = h;
      majProblemes();
      lierForm();
      compteur();
      chargerPhotos();
      rendreFoot();
    }
    function majProblemes() {
      const el = form.querySelector('#cpPb'); if (!el) return;
      const pb = Social.problemes(P);
      el.innerHTML = pb.length ? '<div class="note note-warn" style="margin-top:14px">' + pb.map((x) => esc(x.msg)).join('<br>') + '</div>' : '';
    }
    function compteur() {
      const el = form.querySelector('#cpCount'); if (!el) return;
      const r = P.reseaux.slice().sort((a, b) => Social.RESEAUX[a].max - Social.RESEAUX[b].max)[0];
      if (!r) { el.textContent = ''; return; }
      const n = Social.texte(P, r).length, max = Social.RESEAUX[r].max;
      el.textContent = nf(n) + (max < 10000 ? ' / ' + nf(max) + ' (' + Social.RESEAUX[r].court + ')' : '');
      el.classList.toggle('over', n > max);
    }
    async function chargerPhotos() {
      for (const el of form.querySelectorAll('.ph[data-ph]')) { const u = await Store.urlPhoto(el.dataset.ph); if (u) el.insertAdjacentHTML('afterbegin', '<img src="' + u + '" alt="">'); }
      rendreApercu();
    }
    function lierForm() {
      form.querySelector('#cpAdd').onclick = () => form.querySelector('#cpFile').click();
      form.querySelector('#cpFile').onchange = async (e) => {
        const files = Array.from(e.target.files || []); e.target.value = '';
        for (const f of files) {
          try {
            const id = await Store.ajouterPhoto(f, { chantierId: P.chantierId });
            P.photos.push(id);
            if (P.chantierId) { const cc = ch(); Store.majChantier(P.chantierId, { photos: (cc.photos || []).concat([id]) }); }
          } catch (er) { toast('Une photo n\'a pas pu être lue'); }
        }
        rendreForm();
      };
      form.querySelectorAll('.ph[data-ph]').forEach((b) => b.onclick = () => { const id = b.dataset.ph, k = P.photos.indexOf(id); if (k >= 0) P.photos.splice(k, 1); else P.photos.push(id); rendreForm(); });
      form.querySelectorAll('[data-tpl]').forEach((b) => b.onclick = () => {
        const nouv = Social.modele(b.dataset.tpl, ch());
        // le texte écrit à la main est gardé de côté, on peut le rétablir
        if (P.texte.trim() && P.texte !== Social.modele(P.modele, ch())) P._avant = P.texte;
        P.modele = b.dataset.tpl; P.texte = nouv; rendreForm();
      });
      const ta = form.querySelector('#cpTexte');
      ta.oninput = () => { P.texte = ta.value; P._avant = null; compteur(); clearTimeout(ta._t); ta._t = setTimeout(() => { majProblemes(); rendreApercu(); }, 250); };
      form.querySelector('#cpHash').onchange = (e) => { P.hashtags = e.target.checked; compteur(); majProblemes(); rendreApercu(); };
      const ret = form.querySelector('#cpRetablir'); if (ret) ret.onclick = () => { P.texte = P._avant; P._avant = null; P.modele = null; rendreForm(); };
      form.querySelectorAll('[data-net]').forEach((b) => b.onclick = () => { const r = b.dataset.net, k = P.reseaux.indexOf(r); if (k >= 0) P.reseaux.splice(k, 1); else P.reseaux.push(r); P.reseaux.sort((a, z) => Social.ORDRE.indexOf(a) - Social.ORDRE.indexOf(z)); if (P.reseaux.indexOf(apercu) < 0) apercu = P.reseaux[0] || 'facebook'; rendreForm(); });
      const cta = form.querySelector('#cpCta'); if (cta) cta.onchange = () => { P.cta = cta.value; rendreApercu(); };
      form.querySelectorAll('[data-quand]').forEach((b) => b.onclick = () => { quand = b.dataset.quand; rendreForm(); });
      const dI = form.querySelector('#cpDate'), hI = form.querySelector('#cpHeure');
      const majD = () => { if (!dI.value) return; const [y, m, d] = dI.value.split('-').map(Number); const [hh, mm] = (hI.value || '18:00').split(':').map(Number); dateChoisie = new Date(y, m - 1, d, hh, mm); rendreFoot(); };
      if (dI) { dI.onchange = majD; hI.onchange = majD; }
    }

    async function rendreApercu() {
      const reg2 = Store.reglages();
      const nom = esc(reg2.entreprise.nom || 'Everest');
      const urls = []; for (const id of P.photos.slice(0, apercu === 'google' ? 1 : 4)) { const u = await Store.urlPhoto(id); if (u) urls.push(u); }
      const n = Math.min(urls.length, 4);
      const media = n ? '<div class="pv-media n' + n + '">' + urls.slice(0, n).map((u) => '<img src="' + u + '" alt="">').join('') + '</div>' : '';
      const t = esc(Social.texte(P, apercu));
      let h = '<div class="field" style="margin-top:0"><span>Aperçu</span><div class="seg" style="margin-bottom:10px">' + (P.reseaux.length ? P.reseaux : ['facebook']).map((r) => '<button data-pv="' + r + '" aria-pressed="' + (r === apercu) + '">' + Social.RESEAUX[r].nom + '</button>').join('') + '</div>';
      if (apercu === 'instagram') {
        h += '<div class="pv pv-ig"><div class="pv-head"><span class="av"></span><b>' + esc((reg2.entreprise.nom || 'everest').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '')) + '</b></div>'
          + (n ? '<div class="pv-media n1">' + '<img src="' + urls[0] + '" alt="">' + '</div>' + (urls.length > 1 ? '<div style="text-align:center;padding:6px;color:#0095F6;font-size:18px;letter-spacing:3px">' + urls.map((_, i) => i ? '·' : '•').join('') + '</div>' : '') : '<div class="pv-empty">Instagram a besoin d\'au moins une photo</div>')
          + '<div class="pv-text"><b>' + esc((reg2.entreprise.nom || 'everest').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '')) + '</b>' + t + '</div></div>';
      } else if (apercu === 'google') {
        h += '<div class="pv pv-g"><div class="pv-head"><span class="av"></span><div><b>' + nom + '</b><small>Sur Google · ' + esc(reg2.entreprise.ville || '') + '</small></div></div>' + media + '<div class="pv-text" style="padding-top:10px">' + t + '</div>'
          + (P.cta ? '<div class="pv-cta">' + (P.cta === 'CALL' ? 'Appeler' : 'En savoir plus') + '</div>' : '') + '</div>';
      } else {
        h += '<div class="pv"><div class="pv-head"><span class="av"></span><div><b>' + nom + '</b><small>' + esc(quand === 'maintenant' ? 'À l\'instant' : UI.quand(dateFinale())) + ' · 🌍</small></div></div><div class="pv-text">' + t + '</div>' + media + '<div class="pv-bar"><span>J\'aime</span><span>Commenter</span><span>Partager</span></div></div>';
      }
      prev.innerHTML = h + '</div>';
      prev.querySelectorAll('[data-pv]').forEach((b) => b.onclick = () => { apercu = b.dataset.pv; rendreApercu(); });
    }
    function dateFinale() { return quand === 'maintenant' ? new Date() : quand === 'creneau' ? Social.prochainCreneau() : dateChoisie; }

    function rendreFoot() {
      const srv = Social.srv();
      const lab = dejaPublie ? 'Enregistrer' : quand === 'maintenant' ? (srv ? 'Publier maintenant' : 'Partager maintenant') : 'Programmer';
      foot.innerHTML = (exist ? '<button class="icon-btn" id="cpDel" aria-label="Supprimer le post" style="color:var(--err)">' + ic('trash') + '</button>' : '')
        + (dejaPublie ? '' : '<button class="btn grow" id="cpBrouillon">Brouillon</button>')
        + '<button class="btn btn-primary grow" id="cpOk">' + ic(quand === 'maintenant' ? 'send' : 'clock', 'ic-s') + lab + '</button>';
      foot.querySelector('#cpOk').onclick = valider;
      const b = foot.querySelector('#cpBrouillon'); if (b) b.onclick = () => { delete P._avant; P.statut = 'brouillon'; P.date = quand === 'maintenant' ? null : dateFinale().toISOString(); Store.enregistrerPost(P); if (exist && exist.serveur) Social.retirer(exist); UI.fermer(); toast('Brouillon gardé'); rafraichir(); };
      const d = foot.querySelector('#cpDel'); if (d) d.onclick = async () => { UI.fermer(); if (await UI.confirmer('Supprimer ce post ?', dejaPublie ? 'Il disparaît de l\'agenda. Ce qui est déjà en ligne reste en ligne.' : 'Il ne sera pas publié.', 'Supprimer')) { await Social.retirer(exist); Store.supprimerPost(exist.id); rafraichir(); toast('Post supprimé'); } };
    }

    async function valider() {
      delete P._avant;
      if (dejaPublie) { Store.enregistrerPost(P); UI.fermer(); rafraichir(); return; }
      const graves = Social.problemes(P).filter((x) => x.grave);
      if (graves.length) { toast(graves[0].msg, 3500); return; }
      P.statut = 'planifie'; P.date = dateFinale().toISOString();
      const ok = foot.querySelector('#cpOk'); ok.disabled = true;
      try {
        if (Social.srv()) {
          if (quand === 'maintenant') { ok.textContent = 'Publication…'; const r = await Social.publierMaintenant(Store.enregistrerPost(P)); toast(r.statut === 'publie' ? 'Publié' : 'Publication en partie refusée : voir le détail', 3500); }
          else { ok.textContent = 'Envoi au serveur…'; await Social.envoyer(Store.enregistrerPost(P)); toast('Programmé ' + UI.quand(P.date)); }
        } else {
          const p = Store.enregistrerPost(P);
          if (quand === 'maintenant') {
            const res = await Social.partager(p, P.reseaux[0]);
            if (res === 'partage') { Store.enregistrerPost(Object.assign({}, p, { statut: 'publie', resultats: { manuel: true } })); toast('Partagé'); }
            else if (res === 'copie') toast('Texte copié. Les photos sont dans le chantier : publie depuis l\'appli du réseau', 4500);
          } else toast('Programmé ' + UI.quand(P.date) + ' : l\'appli te le rappellera');
        }
        UI.fermer(); rafraichir();
      } catch (e) {
        console.warn(e); ok.disabled = false; rendreFoot();
        Store.enregistrerPost(Object.assign({}, P, { statut: 'brouillon' }));
        toast('Envoi impossible (' + e.message + '). Gardé en brouillon.', 4500);
      }
    }
    rendreForm();
  }

  function rafraichir() { majPoint(); if (UI.courante() === 'reseaux') page(); }
  function majPoint() { const d = $('#dotReseaux'); if (d) d.hidden = !Store.posts().some(enRetard); }

  UI.vue('reseaux', {
    afficher(args) { const o = args[0]; S.onglet = ['agenda', 'file', 'idees', 'comptes'].indexOf(o) >= 0 ? o : 'agenda'; if (o === 'comptes') etatComptes = null; page(); }
  });
  Store.on('posts', majPoint);
  setInterval(majPoint, 60000);
  window.Reseaux = { composer, lignePost, vignettes, majPoint, page };
})();
