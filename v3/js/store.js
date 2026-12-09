/* Everest — données locales : chantiers, posts, réglages (localStorage) et photos (IndexedDB).
   Tout vit sur l'appareil tant que le serveur de publication n'est pas branché. */
(function () {
  const K = { ch: 'everest-v3-chantiers', posts: 'everest-v3-posts', reg: 'everest-v3-reglages', vieux: 'everest-metre-releves' };
  const lire = (k, def) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? def : v; } catch (e) { return def; } };
  const ecrire = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  const uid = (p) => (p || '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const ecoute = {};
  const emettre = (t) => (ecoute[t] || []).forEach((f) => { try { f(); } catch (e) { console.warn(e); } });

  /* ---------- réglages ---------- */
  const REG_DEF = {
    entreprise: { nom: 'Everest Charpente Couverture', tel: '', ville: 'Frénouville', site: '' },
    depart: { adresse: '', lon: null, lat: null },
    vehicule: { conso: 8.5, prix: 1.75, cv: 5, kmAn: 15000, elec: false },
    debord: null,
    serveur: { url: '', cle: '' },
    rythme: { jours: [2, 5], heure: '18:00' },
    signature: '#couvreur #charpente #toiture #Calvados #Normandie'
  };
  function reglages() {
    const r = lire(K.reg, {});
    const out = JSON.parse(JSON.stringify(REG_DEF));
    Object.keys(r).forEach((k) => { out[k] = (r[k] && typeof r[k] === 'object' && !Array.isArray(r[k])) ? Object.assign(out[k] || {}, r[k]) : r[k]; });
    // départ et véhicule repris de l'ancienne appli au premier lancement
    if (!r.depart) { try { const d = localStorage.getItem('em_depart'); if (d) out.depart.adresse = d; } catch (e) {} }
    if (!r.vehicule) { const v = lire('em_dep', null); if (v) Object.assign(out.vehicule, v); }
    return out;
  }
  function majReglages(patch) {
    const r = reglages();
    Object.keys(patch).forEach((k) => { r[k] = (patch[k] && typeof patch[k] === 'object' && !Array.isArray(patch[k])) ? Object.assign(r[k] || {}, patch[k]) : patch[k]; });
    ecrire(K.reg, r); emettre('reglages'); return r;
  }

  /* ---------- chantiers ---------- */
  function migrer() {
    if (localStorage.getItem(K.ch) != null) return;
    const vieux = lire(K.vieux, []);
    const ch = vieux.map((r) => ({
      id: 'c' + r.id, label: r.label, ville: r.ville || '', lon: r.lon, lat: r.lat,
      date: r.date, dev: r.dev, emprise: r.emprise, pente: r.pente, debord: r.debord,
      note: r.note || '', mini: r.mini || null, rings: r.rings || [], statut: 'devis', photos: [], pans: [], repris: true
    }));
    ecrire(K.ch, ch);
  }
  function chantiers() { migrer(); return lire(K.ch, []); }
  function chantier(id) { return chantiers().find((c) => c.id === id) || null; }
  function enregistrerChantier(c) {
    const list = chantiers();
    if (!c.id) c.id = uid('c');
    // un même toit relevé deux fois remplace l'ancien relevé, photos et notes gardées
    const i = list.findIndex((x) => x.id === c.id || (x.label === c.label && !c._nouveau));
    if (i >= 0) { c = Object.assign({}, list[i], c, { id: list[i].id, photos: c.photos || list[i].photos || [] }); list.splice(i, 1); }
    delete c._nouveau;
    c.maj = new Date().toISOString();
    list.unshift(c);
    ecrire(K.ch, list.slice(0, 200)); emettre('chantiers');
    return c;
  }
  function majChantier(id, patch) {
    const list = chantiers(); const i = list.findIndex((x) => x.id === id);
    if (i < 0) return null;
    list[i] = Object.assign({}, list[i], patch, { maj: new Date().toISOString() });
    ecrire(K.ch, list); emettre('chantiers'); return list[i];
  }
  function supprimerChantier(id) { ecrire(K.ch, chantiers().filter((c) => c.id !== id)); emettre('chantiers'); }

  /* ---------- posts ---------- */
  function posts() { return lire(K.posts, []); }
  function post(id) { return posts().find((p) => p.id === id) || null; }
  function enregistrerPost(p) {
    const list = posts();
    if (!p.id) { p.id = uid('p'); p.cree = new Date().toISOString(); }
    p.maj = new Date().toISOString();
    const i = list.findIndex((x) => x.id === p.id);
    if (i >= 0) list[i] = Object.assign({}, list[i], p); else list.push(p);
    ecrire(K.posts, list); emettre('posts'); return p;
  }
  function majPosts(liste) { ecrire(K.posts, liste); emettre('posts'); }
  function supprimerPost(id) { ecrire(K.posts, posts().filter((p) => p.id !== id)); emettre('posts'); }

  /* ---------- photos (IndexedDB) ---------- */
  let dbP = null;
  function db() {
    if (dbP) return dbP;
    dbP = new Promise((ok, ko) => {
      const r = indexedDB.open('everest-v3', 1);
      r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'id' }); };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ko(r.error);
    });
    return dbP;
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((ok, ko) => {
      const t = d.transaction('photos', mode); const s = t.objectStore('photos');
      const r = fn(s);
      t.oncomplete = () => ok(r && 'result' in r ? r.result : undefined);
      t.onerror = () => ko(t.error);
    });
  }
  /* Photo réduite à 2048 px de côté, en JPEG : assez pour Instagram et la fiche Google, léger pour le téléphone. */
  function reduire(file, max) {
    max = max || 2048;
    return new Promise((ok, ko) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        c.toBlob((b) => b ? ok({ blob: b, w, h }) : ko(new Error('photo')), 'image/jpeg', 0.86);
      };
      img.onerror = () => { URL.revokeObjectURL(url); ko(new Error('photo illisible')); };
      img.src = url;
    });
  }
  async function ajouterPhoto(file, meta) {
    const r = await reduire(file);
    const p = Object.assign({ id: uid('ph'), blob: r.blob, w: r.w, h: r.h, date: new Date().toISOString() }, meta || {});
    await tx('readwrite', (s) => s.put(p));
    return p.id;
  }
  async function photo(id) { return tx('readonly', (s) => s.get(id)); }
  async function supprimerPhoto(id) { return tx('readwrite', (s) => s.delete(id)); }
  const urls = {};
  async function urlPhoto(id) {
    if (urls[id]) return urls[id];
    const p = await photo(id).catch(() => null);
    if (!p) return null;
    urls[id] = URL.createObjectURL(p.blob);
    return urls[id];
  }

  window.Store = {
    uid, on: (t, f) => { (ecoute[t] = ecoute[t] || []).push(f); },
    reglages, majReglages, REG_DEF,
    chantiers, chantier, enregistrerChantier, majChantier, supprimerChantier,
    posts, post, enregistrerPost, majPosts, supprimerPost,
    ajouterPhoto, photo, urlPhoto, supprimerPhoto
  };
})();
