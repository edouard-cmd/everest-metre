/* Everest — Réglages : l'entreprise, le départ et le véhicule, le rythme de publication, le serveur, la sauvegarde. */
(function () {
  const { $, esc, nf, ic, toast } = UI;
  const root = () => $('#view-reglages');

  function page() {
    const r = Store.reglages();
    const j = r.rythme.jours || [];
    const ordreJ = [1, 2, 3, 4, 5, 6, 0];
    root().innerHTML = '<div class="page" style="max-width:760px">'
      + '<div class="page-head sec"><div><h1>Réglages</h1><p>Tout reste sur ce téléphone, sauf ce que tu envoies au serveur de publication.</p></div></div>'

      + '<div class="card"><h2>Entreprise</h2>'
      + champ('eNom', 'Nom affiché sur les posts', r.entreprise.nom)
      + champ('eVille', 'Ville', r.entreprise.ville)
      + champ('eTel', 'Téléphone', r.entreprise.tel, 'tel', 'Pour le bouton « Appeler » de la fiche Google')
      + champ('eSite', 'Site web', r.entreprise.site, 'url', 'Pour le bouton « En savoir plus »')
      + '</div>'

      + '<div class="card"><h2>Déplacements</h2>'
      + champ('dAdr', 'Adresse de départ', r.depart.adresse, 'text', r.depart.lat != null ? 'Trouvée sur la carte ✓' : 'Le dépôt ou le domicile : sert au calcul des kilomètres')
      + '<div class="row" style="gap:10px">' + champ('vConso', 'Conso (L/100)', r.vehicule.conso, 'number', '', 'step="0.1" min="0"') + champ('vCv', 'Puissance (CV)', r.vehicule.cv, 'number', '', 'step="1" min="3" max="7"') + '</div>'
      + '<div class="row" style="gap:10px">' + champ('vKm', 'Km par an', r.vehicule.kmAn, 'number', 'Fixe la tranche du barème', 'step="500" min="0"') + champ('vPrix', 'Gazole (€/L)', r.vehicule.prix, 'number', 'Remplacé par le prix du jour quand il est trouvé', 'step="0.001" min="0"') + '</div>'
      + '<label class="switch" style="margin-top:8px"><span style="font-weight:600">Véhicule électrique <small class="muted" style="display:block;font-weight:500">Barème majoré de 20 %</small></span><input type="checkbox" id="vElec"' + (r.vehicule.elec ? ' checked' : '') + '></label>'
      + '</div>'

      + '<div class="card"><h2>Métré</h2><div class="field"><span>Débords de toit par défaut</span><div class="seg">'
      + [['m', 'Mesurés'], ['0', 'Aucun'], ['0.3', '30 cm'], ['0.5', '50 cm']].map(([v, l]) => '<button data-deb="' + v + '" aria-pressed="' + ((v === 'm' && r.debord == null) || Number(v) === r.debord && v !== 'm') + '">' + l + '</button>').join('')
      + '</div><small>« Mesurés » lit les débords dans le relevé laser, côté par côté.</small></div></div>'

      + '<div class="card"><h2>Rythme de publication</h2><div class="field"><span>Jours</span><div class="row-wrap">'
      + ordreJ.map((d) => '<button class="chip" data-jr="' + d + '" aria-pressed="' + (j.indexOf(d) >= 0) + '">' + UI.JOURS_L[d].slice(0, 3) + '</button>').join('') + '</div>'
      + '<small>' + (j.length ? j.length + ' post' + (j.length > 1 ? 's' : '') + ' par semaine. Les jours sans post apparaissent comme créneaux libres dans l\'agenda.' : 'Aucun jour : l\'agenda ne proposera pas de créneau.') + '</small></div>'
      + champ('rH', 'Heure', r.rythme.heure, 'time', 'En fin de journée, les gens regardent leur téléphone')
      + '<label class="field"><span>Signature (hashtags)</span><textarea id="rSig" rows="2">' + esc(r.signature) + '</textarea><small>Ajoutée sous les posts Facebook et Instagram, jamais sur Google.</small></label>'
      + '</div>'

      + '<div class="card"><h2>Serveur de publication</h2><p class="muted" style="margin:6px 0 0;font-size:15px">Une fois branché, il publie à l\'heure prévue même téléphone éteint. <a href="https://github.com/edouard-cmd/everest-metre/blob/main/serveur/GUIDE.md" target="_blank" rel="noopener">Guide d\'installation</a></p>'
      + champ('sUrl', 'Adresse du serveur', r.serveur.url, 'url', '', 'placeholder="https://everest-publication.xxx.workers.dev"')
      + champ('sCle', 'Clé d\'accès', r.serveur.cle, 'password', '', 'autocomplete="off"')
      + '<div class="row-wrap" style="margin-top:12px"><button class="btn btn-sm btn-dark" id="sTest">Tester la connexion</button><span id="sRes" class="muted" style="align-self:center;font-size:15px"></span></div></div>'

      + '<div class="card"><h2>Sauvegarde</h2><p class="muted" style="margin:6px 0 0;font-size:15px">' + Store.chantiers().length + ' chantiers et ' + Store.posts().length + ' posts sur ce téléphone. Les photos restent dans le téléphone et ne sont pas dans le fichier.</p>'
      + '<div class="row-wrap" style="margin-top:12px"><button class="btn btn-sm" id="bExp">' + ic('save', 'ic-s') + 'Exporter</button><button class="btn btn-sm" id="bImp">Importer</button><input type="file" id="bFile" accept="application/json" hidden></div></div>'

      + '<p class="muted" style="text-align:center;font-size:14px;margin:22px 0 0">Everest · version 3 en test · <a href="../">ancienne version</a></p>'
      + '</div>';
    lier();
  }
  function champ(id, label, val, type, aide, attrs) {
    return '<label class="field grow"><span>' + esc(label) + '</span><input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val == null ? '' : val) + '" ' + (attrs || '') + '>' + (aide ? '<small>' + esc(aide) + '</small>' : '') + '</label>';
  }
  const num = (v, d) => { const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : d; };

  function lier() {
    const r = root();
    const ent = () => Store.majReglages({ entreprise: { nom: $('#eNom').value.trim(), ville: $('#eVille').value.trim(), tel: $('#eTel').value.trim(), site: $('#eSite').value.trim() } });
    ['eNom', 'eVille', 'eTel', 'eSite'].forEach((i) => r.querySelector('#' + i).addEventListener('change', ent));
    const veh = () => Store.majReglages({ vehicule: { conso: num($('#vConso').value, 8.5), cv: num($('#vCv').value, 5), kmAn: num($('#vKm').value, 15000), prix: num($('#vPrix').value, 1.75), elec: $('#vElec').checked } });
    ['vConso', 'vCv', 'vKm', 'vPrix', 'vElec'].forEach((i) => r.querySelector('#' + i).addEventListener('change', veh));
    r.querySelector('#dAdr').addEventListener('change', async (e) => {
      const v = e.target.value.trim();
      if (!v) { Store.majReglages({ depart: { adresse: '', lon: null, lat: null } }); return; }
      try { const l = await EM.adresses(v); if (!l.length) throw new Error(); Store.majReglages({ depart: { adresse: l[0].label, lon: l[0].lon, lat: l[0].lat } }); toast('Départ : ' + l[0].label); }
      catch (er) { Store.majReglages({ depart: { adresse: v, lon: null, lat: null } }); toast('Adresse non trouvée, vérifie-la'); }
      page();
    });
    r.querySelectorAll('[data-deb]').forEach((b) => b.onclick = () => { Store.majReglages({ debord: b.dataset.deb === 'm' ? null : Number(b.dataset.deb) }); page(); });
    r.querySelectorAll('[data-jr]').forEach((b) => b.onclick = () => {
      const d = +b.dataset.jr, j = (Store.reglages().rythme.jours || []).slice(), k = j.indexOf(d);
      if (k >= 0) j.splice(k, 1); else j.push(d);
      Store.majReglages({ rythme: { jours: j } }); page();
    });
    r.querySelector('#rH').addEventListener('change', (e) => Store.majReglages({ rythme: { heure: e.target.value || '18:00' } }));
    r.querySelector('#rSig').addEventListener('change', (e) => Store.majReglages({ signature: e.target.value.trim() }));
    const srv = () => Store.majReglages({ serveur: { url: $('#sUrl').value.trim().replace(/\/+$/, ''), cle: $('#sCle').value.trim() } });
    ['sUrl', 'sCle'].forEach((i) => r.querySelector('#' + i).addEventListener('change', srv));
    r.querySelector('#sTest').onclick = async () => {
      srv(); const out = $('#sRes'); out.textContent = 'Test…';
      const e = await Social.statut(true);
      if (!e.branche) out.textContent = 'Saisis l\'adresse et la clé.';
      else if (e.erreur) out.innerHTML = '<span style="color:var(--err)">' + esc(e.erreur) + '</span>';
      else out.innerHTML = '<span style="color:var(--ok)">Connecté ✓</span> ' + [e.meta && e.meta.page ? 'Facebook' : null, e.meta && e.meta.instagram ? 'Instagram' : null, e.google && e.google.lieu ? 'Google' : null].filter(Boolean).join(', ');
    };
    r.querySelector('#bExp').onclick = () => {
      const data = { version: 3, date: new Date().toISOString(), reglages: Object.assign({}, Store.reglages(), { serveur: { url: Store.reglages().serveur.url, cle: '' } }), chantiers: Store.chantiers(), posts: Store.posts().map((p) => Object.assign({}, p)) };
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
      a.download = 'everest-sauvegarde-' + UI.inputDate(new Date()) + '.json'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };
    r.querySelector('#bImp').onclick = () => r.querySelector('#bFile').click();
    r.querySelector('#bFile').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const d = JSON.parse(await f.text());
        if (!d || d.version !== 3) throw new Error();
        if (!(await UI.confirmer('Importer la sauvegarde ?', d.chantiers.length + ' chantiers et ' + d.posts.length + ' posts viendront s\'ajouter à ceux du téléphone.', 'Importer'))) return;
        const ids = new Set(Store.chantiers().map((c) => c.id));
        d.chantiers.reverse().forEach((c) => { if (!ids.has(c.id)) Store.enregistrerChantier(c); });
        const pids = new Set(Store.posts().map((p) => p.id));
        Store.majPosts(Store.posts().concat(d.posts.filter((p) => !pids.has(p.id))));
        toast('Sauvegarde importée'); page();
      } catch (er) { toast('Ce fichier n\'est pas une sauvegarde Everest'); }
    };
  }

  UI.vue('reglages', { afficher() { page(); root().scrollTop = 0; } });
})();
