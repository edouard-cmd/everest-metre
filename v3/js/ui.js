/* Everest — petits outils d'interface partagés : échappement, formats, toast, fenêtre, routeur. */
(function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (n, d) => (isFinite(n) ? n : 0).toLocaleString('fr-FR', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  const ic = (id, cls) => '<svg class="ic' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + id + '"/></svg>';

  /* ---------- dates ---------- */
  const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
  const JOURS_L = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const jour0 = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const memeJour = (a, b) => jour0(a).getTime() === jour0(b).getTime();
  const lundi = (d) => { const x = jour0(d); const j = (x.getDay() + 6) % 7; x.setDate(x.getDate() - j); return x; };
  const ajJours = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const hhmm = (d) => { const x = new Date(d); return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0'); };
  const heure = (d) => { const x = new Date(d); return x.getHours() + ' h' + (x.getMinutes() ? ' ' + String(x.getMinutes()).padStart(2, '0') : ''); };
  function quand(d) {
    const x = new Date(d), auj = jour0(new Date());
    const diff = Math.round((jour0(x) - auj) / 864e5);
    const h = heure(x);
    if (diff === 0) return "aujourd'hui à " + h;
    if (diff === 1) return 'demain à ' + h;
    if (diff === -1) return 'hier à ' + h;
    if (diff > 1 && diff < 7) return JOURS_L[x.getDay()] + ' à ' + h;
    return JOURS[x.getDay()] + ' ' + x.getDate() + ' ' + MOIS[x.getMonth()] + ' à ' + h;
  }
  const dateCourte = (d) => { const x = new Date(d); return x.getDate() + ' ' + MOIS[x.getMonth()] + (x.getFullYear() !== new Date().getFullYear() ? ' ' + x.getFullYear() : ''); };
  const inputDate = (d) => { const x = new Date(d); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };

  /* ---------- toast ---------- */
  let tT = null;
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(tT); tT = setTimeout(() => { t.hidden = true; }, ms || 2600);
  }

  /* ---------- fenêtre ---------- */
  let surFermer = null, focusAvant = null;
  function ouvrir(html, opts) {
    const m = $('#modal'), c = $('#modalCard');
    focusAvant = document.activeElement;
    c.innerHTML = html; m.hidden = false;
    document.body.style.overflow = 'hidden';
    surFermer = (opts && opts.onClose) || null;
    const f = c.querySelector('[autofocus]') || c.querySelector('.modal-head h2');
    if (f) { if (!f.hasAttribute('tabindex') && f.tagName === 'H2') f.setAttribute('tabindex', '-1'); f.focus({ preventScroll: true }); }
    return c;
  }
  function fermer() {
    const m = $('#modal'); if (m.hidden) return;
    m.hidden = true; $('#modalCard').innerHTML = ''; document.body.style.overflow = '';
    const f = surFermer; surFermer = null; if (f) f();
    if (focusAvant && focusAvant.focus) focusAvant.focus({ preventScroll: true });
  }
  document.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) fermer(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) fermer(); });
  const tete = (titre, extra) => '<div class="modal-head"><h2 id="modalTitle">' + esc(titre) + '</h2>' + (extra || '') + '<button class="icon-btn" data-close aria-label="Fermer">' + ic('x') + '</button></div>';

  async function confirmer(titre, texte, oui) {
    return new Promise((ok) => {
      const c = ouvrir(tete(titre) + '<p style="margin:6px 0 0;font-size:16.5px;line-height:1.45">' + esc(texte) + '</p>'
        + '<div class="modal-foot"><button class="btn grow" data-close>Annuler</button><button class="btn btn-primary grow" id="cfOui">' + esc(oui || 'Confirmer') + '</button></div>',
        { onClose: () => ok(false) });
      c.querySelector('#cfOui').onclick = () => { surFermer = null; fermer(); ok(true); };
    });
  }

  /* ---------- routeur ---------- */
  const vues = {};
  let courante = null;
  const TITRES = { devis: 'Devis', chantier: 'Chantier', chantiers: 'Chantiers', reseaux: 'Réseaux', reglages: 'Réglages' };
  const ALIAS = { metre: 'devis' };          // anciens liens
  const ONGLET = { chantiers: 'devis' };     // la liste des chantiers vit sous l'onglet Devis
  /* Au lancement : le dernier onglet utilisé ; la première fois, Chantier sur téléphone, Devis sur ordinateur. */
  function accueil() {
    let d = null; try { d = localStorage.getItem('everest-v3-onglet'); } catch (e) {}
    if (d && vues[d]) return d;
    return window.matchMedia('(min-width: 900px)').matches ? 'devis' : 'chantier';
  }
  function route() {
    const brut = (location.hash || '').replace(/^#\/?/, '');
    if (!brut) { history.replaceState(null, '', '#/' + accueil()); }
    const h = (location.hash || '#/devis').slice(2).split('/');
    let nom = ALIAS[h[0]] || h[0];
    if (!vues[nom]) nom = accueil();
    const args = h.slice(1).map(decodeURIComponent);
    try { if (TITRES[nom] && !ONGLET[nom]) localStorage.setItem('everest-v3-onglet', nom); } catch (e) {}
    $$('.view').forEach((v) => { v.hidden = v.dataset.view !== nom; });
    $$('.tabs a').forEach((a) => { if (a.dataset.tab === (ONGLET[nom] || nom)) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    $('#topTitle').textContent = TITRES[nom];
    document.title = 'Everest — ' + TITRES[nom];
    const v = vues[nom];
    if (courante !== nom && vues[courante] && vues[courante].quitter) vues[courante].quitter();
    courante = nom;
    v.afficher && v.afficher(args);
  }
  function vue(nom, obj) { vues[nom] = obj; }
  const aller = (h) => { if (location.hash === h) route(); else location.hash = h; };

  window.UI = { $, $$, esc, nf, ic, toast, ouvrir, fermer, tete, confirmer, route, vue, aller,
    JOURS, JOURS_L, MOIS, jour0, memeJour, lundi, ajJours, hhmm, heure, quand, dateCourte, inputDate,
    courante: () => courante };
})();
