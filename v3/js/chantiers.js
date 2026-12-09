/* Everest — Chantiers : tous les toits relevés, leur avancement, leurs photos et leurs posts. */
(function () {
  const { $, esc, nf, ic, toast } = UI;
  const STATUTS = [['devis', 'Devis'], ['signe', 'Signé'], ['encours', 'En cours'], ['termine', 'Terminé']];
  const PILL = { devis: 'pill', signe: 'pill pill-acc', encours: 'pill pill-warn', termine: 'pill pill-ok' };
  const nomStatut = (s) => (STATUTS.find((x) => x[0] === s) || STATUTS[0])[1];
  let filtre = 'tous', cherche = '';
  const root = () => $('#view-chantiers');

  function miniSvg(c) {
    if (!c.mini || c.mini.length < 3) return ic('roof');
    const d = 'M' + c.mini.map((p) => (6 + p[0] * 64).toFixed(1) + ' ' + (6 + p[1] * 64).toFixed(1)).join('L') + 'Z';
    return '<svg viewBox="0 0 76 76" width="76" height="76" aria-hidden="true"><path d="' + d + '" fill="#FFE7DC" stroke="#A02D05" stroke-width="2.5" stroke-linejoin="round"/></svg>';
  }
  const rue = (l) => String(l || '').split(/\s\d{5}\s/)[0];

  function liste() {
    const tous = Store.chantiers();
    const q = cherche.toLowerCase();
    const l = tous.filter((c) => (filtre === 'tous' || (c.statut || 'devis') === filtre) && (!q || (c.label + ' ' + (c.ville || '') + ' ' + (c.client || '')).toLowerCase().includes(q)));
    const n = (s) => tous.filter((c) => (c.statut || 'devis') === s).length;
    root().innerHTML = '<div class="page">'
      + '<div class="page-head sec"><div><h1>Chantiers</h1><p>' + tous.length + ' toit' + (tous.length > 1 ? 's' : '') + ' relevé' + (tous.length > 1 ? 's' : '') + '</p></div><a class="btn btn-primary btn-sm" href="#/devis">' + ic('plus', 'ic-s') + 'Mesurer</a></div>'
      + '<div class="toolbar"><input class="input grow" id="chQ" type="search" placeholder="Adresse, ville ou client" value="' + esc(cherche) + '" style="min-width:220px"></div>'
      + '<div class="seg" role="group" aria-label="Filtrer" style="margin-bottom:14px"><button data-f="tous" aria-pressed="' + (filtre === 'tous') + '">Tous</button>'
      + STATUTS.map(([k, v]) => '<button data-f="' + k + '" aria-pressed="' + (filtre === k) + '">' + v + (n(k) ? ' <span class="muted">' + n(k) + '</span>' : '') + '</button>').join('') + '</div>'
      + (l.length ? '<div class="grid-cards">' + l.map((c) =>
        '<a class="ch-card" href="#/chantiers/' + encodeURIComponent(c.id) + '" style="text-decoration:none">'
        + '<span class="mini" data-ph="' + esc((c.photos || [])[0] || '') + '">' + miniSvg(c) + '</span>'
        + '<span class="body"><b>' + esc(rue(c.label)) + '</b><small>' + esc(c.ville || '') + ' · ' + UI.dateCourte(c.date) + '</small>'
        + '<span class="row" style="gap:8px;margin-top:auto"><span class="num">' + (c.dev ? nf(c.dev, 0) + ' m²' : '—') + '</span><span class="grow"></span><span class="' + PILL[c.statut || 'devis'] + '">' + nomStatut(c.statut) + '</span></span></span></a>').join('') + '</div>'
        : '<div class="empty"><b>' + (tous.length ? 'Rien ici' : 'Pas encore de chantier') + '</b>' + (tous.length ? 'Aucun chantier ne correspond.' : 'Mesure un toit puis enregistre-le : il apparaîtra ici avec ses photos.') + '</div>')
      + '</div>';
    const r = root();
    r.querySelectorAll('[data-f]').forEach((b) => b.onclick = () => { filtre = b.dataset.f; liste(); });
    const qi = r.querySelector('#chQ'); qi.oninput = () => { cherche = qi.value; const p = qi.selectionStart; liste(); const n2 = root().querySelector('#chQ'); n2.focus(); n2.setSelectionRange(p, p); };
    r.querySelectorAll('.mini[data-ph]').forEach(async (el) => { const id = el.dataset.ph; if (!id) return; const u = await Store.urlPhoto(id); if (u) el.innerHTML = '<img src="' + u + '" alt="">'; });
  }

  async function detail(id) {
    const c = Store.chantier(id);
    if (!c) { UI.aller('#/chantiers'); return; }
    const posts = Store.posts().filter((p) => p.chantierId === id).sort((a, b) => new Date(b.date || b.cree) - new Date(a.date || a.cree));
    const L = c.lineaires || {};
    root().innerHTML = '<div class="page" style="max-width:820px">'
      + '<a class="btn btn-ghost btn-sm" href="#/chantiers" style="margin:-6px 0 4px -10px">' + ic('chev-l', 'ic-s') + 'Chantiers</a>'
      + '<div class="page-head"><div><h1>' + esc(rue(c.label)) + '</h1><p>' + esc([c.cp, c.ville].filter(Boolean).join(' ')) + ' · relevé le ' + UI.dateCourte(c.date) + '</p></div></div>'
      + '<div class="seg" role="group" aria-label="Avancement" style="margin-bottom:14px">' + STATUTS.map(([k, v]) => '<button data-st="' + k + '" aria-pressed="' + ((c.statut || 'devis') === k) + '">' + v + '</button>').join('') + '</div>'
      + '<div class="card"><div class="row" style="align-items:flex-end;gap:14px;flex-wrap:wrap">'
      + '<div><span class="eyebrow">Surface développée</span><div class="num" style="font-size:46px;line-height:1">' + (c.dev ? nf(c.dev, 1) : '—') + '<span style="font-size:22px"> m²</span></div></div>'
      + '<div class="grow"></div><a class="btn btn-sm" href="#/devis/c/' + encodeURIComponent(c.id) + '">' + ic('roof', 'ic-s') + 'Voir sur la carte</a></div>'
      + '<div class="kv" style="grid-template-columns:repeat(auto-fill,minmax(130px,1fr))">'
      + '<div><small>Pente</small><span class="num">' + (c.pente ? Math.round(c.pente) + '°' : '—') + '</span></div>'
      + '<div><small>Pans</small><span class="num">' + (c.nPans || (c.pans || []).length || '—') + '</span></div>'
      + '<div><small>Emprise</small><span class="num">' + (c.emprise ? nf(c.emprise, 0) + ' m²' : '—') + '</span></div>'
      + (L.faitage > 0.5 ? '<div><small>Faîtage</small><span class="num">' + nf(L.faitage, 1) + ' m</span></div>' : '')
      + (L.egout > 0.5 ? '<div><small>Égout</small><span class="num">' + nf(L.egout, 1) + ' m</span></div>' : '')
      + (c.traj ? '<div><small>Trajet A/R</small><span class="num">' + nf(c.traj.km * 2, 0) + ' km</span></div>' : '')
      + '</div>' + (c.repris ? '<p class="muted" style="font-size:13.5px;margin:10px 0 0">Relevé repris de l\'ancienne appli : rouvre-le sur la carte pour avoir le détail des pans.</p>' : '') + '</div>'
      + '<div class="card"><div class="row" style="margin-bottom:10px"><h2 class="grow">Photos</h2><span class="muted" style="font-size:14px">' + (c.photos || []).length + '</span></div>'
      + '<div class="photos" id="chPhotos"></div><input type="file" id="chFile" accept="image/*" multiple hidden>'
      + '<a class="btn btn-sm" href="#/chantier/' + encodeURIComponent(c.id) + '" style="margin-top:12px">' + ic('mic', 'ic-s') + 'Photos et post depuis le chantier</a></div>'
      + '<div class="card"><label class="field" style="margin:0"><span>Client</span><input id="chClient" value="' + esc(c.client || '') + '" placeholder="Nom du client (reste sur ton téléphone)"></label>'
      + '<label class="field"><span>Notes</span><textarea id="chNote" placeholder="Accès, état de la couverture, matériaux…">' + esc(c.note || '') + '</textarea></label></div>'
      + '<div class="card"><div class="row" style="margin-bottom:6px"><h2 class="grow">Posts</h2><button class="btn btn-primary btn-sm" id="chPost">' + ic('send', 'ic-s') + 'Créer un post</button></div>'
      + (posts.length ? posts.map(Reseaux.lignePost).join('') : '<p class="muted" style="margin:6px 0 0">Aucun post sur ce chantier. Une photo avant et une après font souvent le meilleur post de la semaine.</p>') + '</div>'
      + '<button class="btn btn-ghost" id="chSuppr" style="margin-top:14px;color:var(--err)">' + ic('trash', 'ic-s') + 'Supprimer ce chantier</button>'
      + '</div>';
    const r = root();
    r.querySelectorAll('[data-st]').forEach((b) => b.onclick = () => { Store.majChantier(id, { statut: b.dataset.st }); detail(id); if (b.dataset.st === 'termine' && (c.photos || []).length) toast('Chantier terminé : pense au post avant / après'); });
    const cl = r.querySelector('#chClient'); cl.oninput = () => Store.majChantier(id, { client: cl.value });
    const no = r.querySelector('#chNote'); no.oninput = () => Store.majChantier(id, { note: no.value });
    r.querySelector('#chPost').onclick = () => Reseaux.composer({ chantierId: id, photos: (c.photos || []).slice(0, 4), modele: (c.statut === 'termine' ? 'avantapres' : 'encours') });
    r.querySelector('#chSuppr').onclick = async () => { if (await UI.confirmer('Supprimer ce chantier ?', 'Le relevé, les notes et les photos de ' + rue(c.label) + ' seront effacés de ce téléphone. Les posts déjà publiés restent en ligne.', 'Supprimer')) { (c.photos || []).forEach((p) => Store.supprimerPhoto(p)); Store.supprimerChantier(id); UI.aller('#/chantiers'); } };
    r.querySelectorAll('[data-post]').forEach((b) => b.onclick = () => Reseaux.composer({ id: b.dataset.post }));
    Reseaux.vignettes(r);
    photos(id);
  }

  async function photos(id) {
    const c = Store.chantier(id); const box = $('#chPhotos'); if (!box) return;
    const ids = c.photos || [];
    box.innerHTML = '<button class="add" id="chAdd">' + ic('camera') + 'Ajouter</button>' + ids.map((p) => '<button class="ph" data-ph="' + esc(p) + '" aria-label="Photo"></button>').join('');
    box.querySelector('#chAdd').onclick = () => $('#chFile').click();
    $('#chFile').onchange = async (e) => {
      const files = Array.from(e.target.files || []); e.target.value = '';
      if (!files.length) return;
      toast('Ajout de ' + files.length + ' photo' + (files.length > 1 ? 's' : '') + '…');
      const nouv = [];
      for (const f of files) { try { nouv.push(await Store.ajouterPhoto(f, { chantierId: id })); } catch (er) { toast('Une photo n\'a pas pu être lue'); } }
      const cur = Store.chantier(id);
      Store.majChantier(id, { photos: (cur.photos || []).concat(nouv) });
      photos(id);
    };
    for (const el of box.querySelectorAll('.ph')) {
      const u = await Store.urlPhoto(el.dataset.ph);
      if (u) el.innerHTML = '<img src="' + u + '" alt="" loading="lazy">';
      el.onclick = async () => {
        const pid = el.dataset.ph;
        const m = UI.ouvrir(UI.tete('Photo') + '<img src="' + u + '" alt="" style="width:100%;border-radius:12px;display:block">'
          + '<div class="modal-foot"><button class="btn grow" id="phDel" style="color:var(--err)">' + ic('trash', 'ic-s') + 'Retirer</button><button class="btn btn-primary grow" id="phPost">' + ic('send', 'ic-s') + 'Poster</button></div>');
        m.querySelector('#phDel').onclick = () => { const cur = Store.chantier(id); Store.majChantier(id, { photos: (cur.photos || []).filter((x) => x !== pid) }); Store.supprimerPhoto(pid); UI.fermer(); photos(id); };
        m.querySelector('#phPost').onclick = () => { UI.fermer(); Reseaux.composer({ chantierId: id, photos: [pid], modele: 'encours' }); };
      };
    }
  }

  UI.vue('chantiers', {
    afficher(args) { if (args[0]) detail(args[0]); else liste(); root().scrollTop = 0; }
  });
  Store.on('posts', () => { if (UI.courante() === 'chantiers') { const h = location.hash.split('/'); if (h[2]) { const y = root().scrollTop; detail(decodeURIComponent(h[2])); root().scrollTop = y; } } });
  window.Chantiers = { STATUTS, nomStatut, rue, miniSvg };
})();
