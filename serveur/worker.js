/*
 * Everest — serveur de publication (Cloudflare Workers, offre gratuite).
 *
 * Il garde les accès Facebook, Instagram et Google (jamais dans le téléphone),
 * reçoit les posts programmés depuis l'appli et les publie à l'heure dite :
 * une tâche planifiée passe toutes les 5 minutes.
 *
 * Stockage : un espace KV « EV »
 *   meta      accès Meta (page choisie, son jeton, compte Instagram relié)
 *   google    accès Google (jeton de renouvellement, fiche choisie)
 *   posts     tous les posts envoyés par l'appli
 *   m:<id>    photos envoyées par l'appli, servies publiquement sur /m/<id>
 *             (Instagram et Google viennent les chercher à cette adresse)
 *   s:<id>    état temporaire d'une connexion en cours (10 minutes)
 *
 * Voix et rédaction : Workers AI (liaison « AI », gratuit jusqu'à 10 000 unités par jour).
 *   /api/transcrire  note vocale (WAV) → texte, Whisper large v3 turbo en français
 *   /api/rediger     ce que l'artisan a dit → post prêt à publier
 *   Avec le secret ANTHROPIC_API_KEY, la rédaction passe par Claude (payant à l'usage, quelques centimes par mois).
 *
 * Secrets (wrangler secret put …) : APP_KEY, META_APP_ID, META_APP_SECRET,
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, et META_CONFIG_ID si l'appli Meta
 *   utilise « Facebook Login for Business ». ANTHROPIC_API_KEY en option.
 * Variables (wrangler.toml) : APP_ORIGIN, GRAPH_VERSION, MODELE_TEXTE.
 */

const SCOPES_META = 'pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management';
const SCOPE_GOOGLE = 'https://www.googleapis.com/auth/business.manage';
const ESSAIS = 3;

/* ---------------- outils ---------------- */
const graph = (env) => 'https://graph.facebook.com/' + (env.GRAPH_VERSION || 'v26.0');
const id = () => Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(2)).join('').slice(0, 10);
function cors(env) {
  return {
    'Access-Control-Allow-Origin': env.APP_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'content-type,x-everest-key',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
const json = (env, data, status) => new Response(JSON.stringify(data), { status: status || 200, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, cors(env)) });
const err = (env, msg, status) => json(env, { erreur: msg }, status || 400);
function page(titre, corps, status) {
  return new Response('<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + titre + '</title>'
    + '<style>body{font:17px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 18px;color:#14181B}h1{font-size:26px}a.b{display:block;margin:10px 0;padding:14px 16px;border:1.5px solid #CFC7BB;border-radius:12px;color:#14181B;text-decoration:none;font-weight:600}a.b:hover{border-color:#A02D05}.ok{color:#23774A}.ko{color:#B42318}</style>'
    + '<h1>' + titre + '</h1>' + corps + '</html>', { status: status || 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function cleOk(env, k) {
  if (!env.APP_KEY || !k || k.length !== env.APP_KEY.length) return false;
  let d = 0; for (let i = 0; i < k.length; i++) d |= k.charCodeAt(i) ^ env.APP_KEY.charCodeAt(i);
  return d === 0;
}
async function lire(env, k, def) { const v = await env.EV.get(k, 'json'); return v == null ? def : v; }
const ecrire = (env, k, v, opts) => env.EV.put(k, JSON.stringify(v), opts);

async function fb(env, chemin, params, methode) {
  const u = new URL(graph(env) + chemin);
  let init = { method: methode || 'GET' };
  if (init.method === 'GET') Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, v));
  else init.body = new URLSearchParams(params || {});
  const r = await fetch(u, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && (j.error.error_user_msg || j.error.message)) || ('Meta ' + r.status));
  return j;
}
const attendre = (ms) => new Promise((ok) => setTimeout(ok, ms));
/* Erreur qu'un nouvel essai ne réglera pas (compte non connecté, photo manquante) : pas de relance. */
// fin de connexion : un bouton qui ramène dans l'appli (sur iPhone, l'appli installée s'ouvre derrière)
const RETOUR_APPLI = '<p><a class="b" href="https://edouard-cmd.github.io/everest-metre/v3/#/reseaux/comptes">Revenir dans l\'appli Everest</a></p>';
const definitif = (msg) => { const e = new Error(msg); e.definitif = true; return e; };

/* ---------------- Facebook ---------------- */
async function publierFacebook(env, meta, texte, medias) {
  const p = meta.page; if (!p) throw definitif('page Facebook non connectée');
  const urls = medias.map((m) => m.url).slice(0, 10);
  let r;
  if (!urls.length) r = await fb(env, '/' + p.id + '/feed', { message: texte, access_token: p.token }, 'POST');
  else if (urls.length === 1) r = await fb(env, '/' + p.id + '/photos', { url: urls[0], caption: texte, published: 'true', access_token: p.token }, 'POST');
  else {
    const ids = [];
    for (const u of urls) ids.push((await fb(env, '/' + p.id + '/photos', { url: u, published: 'false', access_token: p.token }, 'POST')).id);
    const q = { message: texte, access_token: p.token };
    ids.forEach((m, i) => { q['attached_media[' + i + ']'] = JSON.stringify({ media_fbid: m }); });
    r = await fb(env, '/' + p.id + '/feed', q, 'POST');
  }
  const pid = r.post_id || r.id;
  return { id: pid, url: 'https://www.facebook.com/' + pid };
}

/* ---------------- Instagram ---------------- */
async function conteneurPret(env, cid, token) {
  for (let i = 0; i < 12; i++) {
    const s = await fb(env, '/' + cid, { fields: 'status_code', access_token: token });
    if (s.status_code === 'FINISHED') return;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('Instagram a refusé la photo');
    await attendre(2500);
  }
  throw new Error('Instagram met trop de temps à traiter la photo');
}
async function publierInstagram(env, meta, texte, medias) {
  const ig = meta.instagram, t = meta.page && meta.page.token;
  if (!ig || !t) throw definitif('compte Instagram non relié à la page');
  const urls = medias.map((m) => m.ig || m.url).slice(0, 10);
  if (!urls.length) throw definitif('Instagram demande au moins une photo');
  let cid;
  if (urls.length === 1) cid = (await fb(env, '/' + ig.id + '/media', { image_url: urls[0], caption: texte, access_token: t }, 'POST')).id;
  else {
    const enfants = [];
    for (const u of urls) enfants.push((await fb(env, '/' + ig.id + '/media', { image_url: u, is_carousel_item: 'true', access_token: t }, 'POST')).id);
    for (const e of enfants) await conteneurPret(env, e, t);
    cid = (await fb(env, '/' + ig.id + '/media', { media_type: 'CAROUSEL', children: enfants.join(','), caption: texte, access_token: t }, 'POST')).id;
  }
  await conteneurPret(env, cid, t);
  const r = await fb(env, '/' + ig.id + '/media_publish', { creation_id: cid, access_token: t }, 'POST');
  let url = null;
  try { url = (await fb(env, '/' + r.id, { fields: 'permalink', access_token: t })).permalink; } catch (e) { /* le lien n'est pas indispensable */ }
  return { id: r.id, url };
}

/* ---------------- Google (fiche d'établissement) ---------------- */
async function jetonGoogle(env, g) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: g.refresh, grant_type: 'refresh_token' }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error === 'invalid_grant' ? 'accès Google expiré : reconnecte la fiche' : 'Google refuse le renouvellement de l\'accès');
  return j.access_token;
}
async function gapi(token, url, opts) {
  const r = await fetch(url, Object.assign({ headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' } }, opts || {}));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = (j.error && j.error.message) || ('Google ' + r.status);
    const e = new Error(r.status === 429 && /quota/i.test(m) ? 'accès à l\'API Google pas encore accordé (demande en cours d\'examen)' : m);
    e.status = r.status; throw e;
  }
  return j;
}
async function publierGoogle(env, g, texte, medias, cta, site) {
  if (!g || !g.lieu) throw definitif('fiche Google non connectée');
  const t = await jetonGoogle(env, g);
  const corps = { languageCode: 'fr', summary: texte.slice(0, 1500), topicType: 'STANDARD' };
  if (medias[0]) corps.media = [{ mediaFormat: 'PHOTO', sourceUrl: medias[0].url }];
  if (cta === 'CALL') corps.callToAction = { actionType: 'CALL' };
  else if (cta === 'LEARN_MORE' && site) corps.callToAction = { actionType: 'LEARN_MORE', url: site };
  const r = await gapi(t, 'https://mybusiness.googleapis.com/v4/' + g.lieu.compte + '/' + g.lieu.name + '/localPosts', { method: 'POST', body: JSON.stringify(corps) });
  return { id: r.name, url: r.searchUrl || null };
}

/* ---------------- publication d'un post ---------------- */
async function publier(env, post) {
  const meta = await lire(env, 'meta', {}), google = await lire(env, 'google', {});
  const res = Object.assign({}, post.resultats || {});
  for (const r of post.reseaux || []) {
    if (res[r] && res[r].ok) continue; // déjà parti, on ne republie pas
    const texte = (post.textes && post.textes[r]) || '';
    try {
      let x;
      if (r === 'facebook') x = await publierFacebook(env, meta, texte, post.medias || []);
      else if (r === 'instagram') x = await publierInstagram(env, meta, texte, post.medias || []);
      else if (r === 'google') x = await publierGoogle(env, google, texte, post.medias || [], post.cta, post.site);
      else continue;
      res[r] = Object.assign({ ok: true, le: new Date().toISOString() }, x);
    } catch (e) {
      res[r] = { ok: false, erreur: String(e.message || e).slice(0, 300), definitif: !!e.definitif, le: new Date().toISOString() };
    }
  }
  const l = (post.reseaux || []).map((r) => res[r] && res[r].ok);
  const tous = l.every(Boolean), aucun = !l.some(Boolean);
  post.resultats = res;
  post.essais = (post.essais || 0) + 1;
  if (tous) { post.statut = 'publie'; delete post.prochainEssai; }
  else if (post.essais < ESSAIS && (post.reseaux || []).some((r) => res[r] && !res[r].ok && !res[r].definitif)) { post.statut = 'planifie'; post.prochainEssai = new Date(Date.now() + 10 * 60e3).toISOString(); }
  else post.statut = aucun ? 'erreur' : 'partiel';
  return post;
}

async function tour(env) {
  const posts = await lire(env, 'posts', []);
  const now = Date.now();
  let change = false;
  for (const p of posts) {
    if (p.statut !== 'planifie' || !p.date) continue;
    if (new Date(p.date).getTime() > now) continue;
    if (p.prochainEssai && new Date(p.prochainEssai).getTime() > now) continue;
    await publier(env, p); change = true;
  }
  if (change) await ecrire(env, 'posts', posts);
  return change;
}

/* ---------------- connexions ---------------- */
async function etatOAuth(env, qui) {
  const s = id(); await ecrire(env, 's:' + s, { qui, le: Date.now() }, { expirationTtl: 600 }); return s;
}
async function verifEtat(env, s, qui) {
  if (!s) return false;
  const v = await lire(env, 's:' + s, null);
  if (!v || v.qui !== qui) return false;
  await env.EV.delete('s:' + s); return true;
}

async function metaDebut(env, origine) {
  const s = await etatOAuth(env, 'meta');
  const u = new URL('https://www.facebook.com/' + (env.GRAPH_VERSION || 'v26.0') + '/dialog/oauth');
  u.searchParams.set('client_id', env.META_APP_ID);
  u.searchParams.set('redirect_uri', origine + '/auth/meta/retour');
  u.searchParams.set('state', s);
  u.searchParams.set('response_type', 'code');
  if (env.META_CONFIG_ID) u.searchParams.set('config_id', env.META_CONFIG_ID); else u.searchParams.set('scope', SCOPES_META);
  return Response.redirect(u.toString(), 302);
}
async function metaRetour(env, url, origine) {
  if (url.searchParams.get('error')) return page('Connexion annulée', '<p>Facebook n\'a pas donné l\'accès : ' + esc(url.searchParams.get('error_description') || url.searchParams.get('error')) + '.</p>');
  if (!(await verifEtat(env, url.searchParams.get('state'), 'meta'))) return page('Lien expiré', '<p>Relance la connexion depuis l\'appli (Réseaux → Comptes).</p>', 400);
  try {
    const court = await fb(env, '/oauth/access_token', { client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, redirect_uri: origine + '/auth/meta/retour', code: url.searchParams.get('code') });
    const long = await fb(env, '/oauth/access_token', { grant_type: 'fb_exchange_token', client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, fb_exchange_token: court.access_token });
    const comptes = await fb(env, '/me/accounts', { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: '100', access_token: long.access_token });
    const pages = (comptes.data || []).map((p) => ({ id: p.id, nom: p.name, token: p.access_token, ig: p.instagram_business_account ? { id: p.instagram_business_account.id, nom: p.instagram_business_account.username } : null }));
    if (!pages.length) return page('Aucune page trouvée', '<p class="ko">Ce compte Facebook ne gère aucune page, ou la page n\'a pas été cochée pendant la connexion. Relance la connexion et coche la page de l\'entreprise.</p>');
    const meta = { pages, maj: new Date().toISOString() };
    if (pages.length === 1) choisirPage(meta, pages[0].id);
    await ecrire(env, 'meta', meta);
    if (pages.length === 1) return page('Facebook connecté', resumeMeta(meta));
    const s = await etatOAuth(env, 'page');
    return page('Quelle page ?', '<p>Ce compte gère plusieurs pages. Choisis celle de l\'entreprise :</p>' + pages.map((p) => '<a class="b" href="/auth/meta/page?id=' + encodeURIComponent(p.id) + '&s=' + s + '">' + esc(p.nom) + (p.ig ? ' · Instagram @' + esc(p.ig.nom) : '') + '</a>').join(''));
  } catch (e) {
    return page('Connexion impossible', '<p class="ko">' + esc(e.message) + '</p><p>Vérifie que ton compte a un rôle dans l\'appli Meta (voir le guide), puis relance la connexion.</p>', 400);
  }
}
function choisirPage(meta, pid) {
  const p = meta.pages.find((x) => x.id === pid); if (!p) return false;
  meta.page = { id: p.id, nom: p.nom, token: p.token };
  meta.instagram = p.ig; return true;
}
function resumeMeta(meta) {
  return '<p class="ok">Page « ' + esc(meta.page.nom) + ' » connectée.</p>'
    + (meta.instagram ? '<p class="ok">Instagram @' + esc(meta.instagram.nom) + ' relié.</p>' : '<p class="ko">Pas de compte Instagram professionnel relié à cette page : passe le compte Instagram en professionnel et relie-le à la page (Paramètres de la page → Comptes liés), puis reconnecte.</p>')
    + RETOUR_APPLI;
}

async function googleDebut(env, origine) {
  const s = await etatOAuth(env, 'google');
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
  u.searchParams.set('redirect_uri', origine + '/auth/google/retour');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPE_GOOGLE);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('state', s);
  return Response.redirect(u.toString(), 302);
}
async function listerFiches(token) {
  const out = [];
  const comptes = await gapi(token, 'https://mybusinessaccountmanagement.googleapis.com/v1/accounts');
  for (const c of comptes.accounts || []) {
    const l = await gapi(token, 'https://mybusinessbusinessinformation.googleapis.com/v1/' + c.name + '/locations?readMask=name,title,storefrontAddress&pageSize=100');
    (l.locations || []).forEach((x) => out.push({ compte: c.name, name: x.name, nom: x.title, ville: x.storefrontAddress && x.storefrontAddress.locality }));
  }
  return out;
}
async function googleRetour(env, url, origine) {
  if (url.searchParams.get('error')) return page('Connexion annulée', '<p>Google n\'a pas donné l\'accès.</p>');
  if (!(await verifEtat(env, url.searchParams.get('state'), 'google'))) return page('Lien expiré', '<p>Relance la connexion depuis l\'appli (Réseaux → Comptes).</p>', 400);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ code: url.searchParams.get('code'), client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: origine + '/auth/google/retour', grant_type: 'authorization_code' }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) return page('Connexion impossible', '<p class="ko">' + esc(j.error_description || j.error || 'Google n\'a pas renvoyé d\'accès') + '</p>', 400);
  const g = Object.assign(await lire(env, 'google', {}), { maj: new Date().toISOString() });
  if (j.refresh_token) g.refresh = j.refresh_token;
  if (!g.refresh) return page('Connexion incomplète', '<p class="ko">Google n\'a pas donné d\'accès durable. Retire l\'accès de l\'appli dans ton compte Google (Sécurité → Accès tiers) puis reconnecte.</p>', 400);
  try {
    const lieux = await listerFiches(j.access_token);
    g.lieux = lieux; g.attente = false;
    if (!lieux.length) { await ecrire(env, 'google', g); return page('Aucune fiche trouvée', '<p class="ko">Ce compte Google ne gère aucune fiche d\'établissement. Connecte le compte propriétaire ou gestionnaire de la fiche.</p>'); }
    if (lieux.length === 1) { g.lieu = lieux[0]; await ecrire(env, 'google', g); return page('Fiche Google connectée', '<p class="ok">« ' + esc(lieux[0].nom) + ' » est connectée.</p>' + RETOUR_APPLI); }
    await ecrire(env, 'google', g);
    const s = await etatOAuth(env, 'lieu');
    return page('Quelle fiche ?', lieux.map((x) => '<a class="b" href="/auth/google/lieu?n=' + encodeURIComponent(x.name) + '&s=' + s + '">' + esc(x.nom) + (x.ville ? ' · ' + esc(x.ville) : '') + '</a>').join(''));
  } catch (e) {
    g.attente = e.status === 429 || e.status === 403;
    await ecrire(env, 'google', g);
    return page(g.attente ? 'Connexion gardée, accès en attente' : 'Connexion impossible',
      g.attente ? '<p>Ton compte Google est bien connecté, mais Google n\'a pas encore ouvert l\'accès à l\'API des fiches pour ce projet (demande examinée en 14 jours environ). Reviens connecter la fiche quand tu auras reçu l\'accord.</p>'
        : '<p class="ko">' + esc(e.message) + '</p>');
  }
}

/* ---------------- voix et rédaction ---------------- */
const VOCABULAIRE = 'Chantier de couverture et charpente : toiture, couverture, ardoise, tuiles, faîtage, faîtières, arêtier, noue, rive, égout, gouttière, chéneau, zinguerie, solin, chevrons, liteaux, voliges, écran sous-toiture, Velux, démoussage, closoir, abergement, lucarne, croupe, longère.';
function base64(buf) {
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
async function transcrire(env, buf) {
  if (!env.AI) throw new Error('transcription non activée sur le serveur');
  const audio = base64(buf);
  let r;
  try { r = await env.AI.run('@cf/openai/whisper-large-v3-turbo', { audio, language: 'fr', task: 'transcribe', vad_filter: true, initial_prompt: VOCABULAIRE }); }
  catch (e) { r = await env.AI.run('@cf/openai/whisper-large-v3-turbo', { audio, language: 'fr' }); }
  return String((r && (r.text || (r.result && r.result.text))) || '').trim();
}
const CONSIGNE = (ent) => 'Tu écris les posts Facebook, Instagram et fiche Google de ' + (ent || 'une entreprise de charpente-couverture') + ', une entreprise artisanale de charpente et couverture en Normandie. '
  + 'On te donne ce que l\'artisan a dit à voix haute sur un chantier (transcription brute, avec hésitations et mots mal reconnus) et quelques informations. Tu en fais un post court, vrai et vivant, dans la voix de l\'entreprise (« nous »).\n'
  + 'Règles :\n'
  + '- Seulement des faits présents dans la dictée ou les informations. N\'invente ni matériau, ni durée, ni chiffre, ni avis de client, ni nom.\n'
  + '- Corrige les mots du métier mal reconnus quand le sens est évident (faîtage, noue, rive, liteaux, voliges, écran sous-toiture, zinguerie, ardoise, tuiles…).\n'
  + '- Ni nom ni adresse de client : la ville suffit.\n'
  + '- 2 à 4 phrases courtes, en 1 ou 2 paragraphes, 600 caractères au plus. Ton simple, fier du travail bien fait, sans superlatifs publicitaires. Un emoji au plus.\n'
  + '- Termine par une invitation sobre (devis, message).\n'
  + '- Pas de hashtag, pas de numéro de téléphone, pas de lien.\n'
  + 'Réponds uniquement avec le texte du post, sans guillemets ni commentaire.';
function nettoyer(t) {
  t = String(t || '').trim()
    .replace(/^(voici|voilà)[^\n]*:\s*\n+/i, '')
    .replace(/^["«»“”\s]+|["«»“”\s]+$/g, '')
    .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t;
}
async function rediger(env, b) {
  const c = b.contexte || {};
  const infos = [
    c.ville ? 'Ville du chantier : ' + c.ville : null,
    c.statut ? 'Avancement : ' + c.statut : null,
    c.surface ? 'Toiture relevée : ' + c.surface + ' m²' + (c.pans ? ', ' + c.pans + ' pans' : '') + (c.pente ? ', pente ' + c.pente + '°' : '') : null,
    c.photos ? 'Photos jointes au post : ' + c.photos : null,
  ].filter(Boolean).join('\n');
  const demande = (infos ? infos + '\n\n' : '') + 'Dictée :\n« ' + String(b.dictee || '').slice(0, 4000) + ' »';
  const sys = CONSIGNE(c.entreprise);
  if (env.ANTHROPIC_API_KEY) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.MODELE_CLAUDE || 'claude-haiku-5-5', max_tokens: 700, system: sys, messages: [{ role: 'user', content: demande }] }),
    });
    const j = await r.json().catch(() => ({}));
    const t = j.content && j.content.map((x) => x.text || '').join('');
    if (r.ok && t) return nettoyer(t);
  }
  if (!env.AI) throw new Error('rédaction non activée sur le serveur');
  const msgs = { messages: [{ role: 'system', content: sys }, { role: 'user', content: demande }], max_tokens: 600, temperature: 0.5 };
  const modeles = [env.MODELE_TEXTE || '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/mistralai/mistral-small-3.1-24b-instruct'];
  let derniere = null;
  for (const m of modeles) {
    try { const r = await env.AI.run(m, msgs); const t = nettoyer(r && (r.response || (r.result && r.result.response))); if (t) return t; }
    catch (e) { derniere = e; }
  }
  throw derniere || new Error('rédaction vide');
}

/* ---------------- routes ---------------- */
async function api(req, env, url) {
  const m = req.method, p = url.pathname;
  if (p === '/api/status' && m === 'GET') {
    const meta = await lire(env, 'meta', {}), g = await lire(env, 'google', {}), posts = await lire(env, 'posts', []);
    const prochain = posts.filter((x) => x.statut === 'planifie' && x.date).map((x) => x.date).sort()[0] || null;
    return json(env, {
      meta: { page: meta.page ? { id: meta.page.id, nom: meta.page.nom } : null, instagram: meta.instagram || null, pages: (meta.pages || []).length },
      google: { lieu: g.lieu ? { nom: g.lieu.nom } : null, attente: !!g.attente && !g.lieu, connecte: !!g.refresh },
      prochain, posts: posts.length, ia: !!env.AI, claude: !!env.ANTHROPIC_API_KEY,
    });
  }
  if (p === '/api/posts' && m === 'GET') {
    const posts = await lire(env, 'posts', []);
    return json(env, { posts: posts.map((x) => ({ id: x.id, statut: x.statut, date: x.date, resultats: x.resultats || {} })) });
  }
  if (p === '/api/media' && m === 'POST') {
    const type = req.headers.get('content-type') || 'image/jpeg';
    if (!/^image\/(jpeg|png)$/.test(type)) return err(env, 'photo en JPEG ou PNG uniquement');
    const buf = await req.arrayBuffer();
    if (buf.byteLength > 8e6) return err(env, 'photo trop lourde (8 Mo au plus)');
    if (buf.byteLength < 1000) return err(env, 'photo vide');
    const k = id();
    await env.EV.put('m:' + k, buf, { metadata: { type }, expirationTtl: 90 * 86400 });
    return json(env, { id: k, url: url.origin + '/m/' + k + (type === 'image/png' ? '.png' : '.jpg') });
  }
  const mp = p.match(/^\/api\/posts\/([\w-]{1,64})(\/publier)?$/);
  if (mp) {
    const pid = mp[1];
    const posts = await lire(env, 'posts', []);
    const i = posts.findIndex((x) => x.id === pid);
    if (m === 'PUT' && !mp[2]) {
      const b = await req.json().catch(() => null);
      if (!b || !Array.isArray(b.reseaux) || !b.textes) return err(env, 'post incomplet');
      const prec = i >= 0 ? posts[i] : {};
      const post = {
        id: pid, date: b.date || null, statut: b.statut === 'brouillon' ? 'brouillon' : 'planifie',
        reseaux: b.reseaux.filter((r) => ['facebook', 'instagram', 'google'].includes(r)),
        textes: b.textes, medias: (b.medias || []).slice(0, 10), cta: b.cta || '', site: b.site || '',
        resultats: prec.resultats || {}, essais: 0, recu: new Date().toISOString(),
      };
      if (prec.statut === 'publie') return err(env, 'post déjà publié', 409);
      if (i >= 0) posts[i] = post; else posts.push(post);
      // on garde les 300 derniers posts
      posts.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      await ecrire(env, 'posts', posts.slice(-300));
      return json(env, { ok: true, statut: post.statut, resultats: post.resultats });
    }
    if (m === 'DELETE' && !mp[2]) {
      if (i >= 0) { posts.splice(i, 1); await ecrire(env, 'posts', posts); }
      return json(env, { ok: true });
    }
    if (m === 'POST' && mp[2]) {
      if (i < 0) return err(env, 'post inconnu', 404);
      const post = posts[i];
      post.statut = 'planifie'; delete post.prochainEssai;
      await publier(env, post);
      await ecrire(env, 'posts', posts);
      return json(env, { statut: post.statut, resultats: post.resultats });
    }
  }
  if (p === '/api/transcrire' && m === 'POST') {
    const buf = await req.arrayBuffer();
    if (buf.byteLength < 2000) return err(env, 'enregistrement vide');
    if (buf.byteLength > 12e6) return err(env, 'enregistrement trop long (3 minutes au plus)');
    return json(env, { texte: await transcrire(env, buf) });
  }
  if (p === '/api/rediger' && m === 'POST') {
    const b = await req.json().catch(() => null);
    if (!b || !String(b.dictee || '').trim()) return err(env, 'rien à rédiger');
    return json(env, { texte: await rediger(env, b) });
  }
  if (p === '/api/tour' && m === 'POST') return json(env, { change: await tour(env) });
  return err(env, 'route inconnue', 404);
}

const CONFIDENTIALITE = '<p>Ce service sert uniquement à l\'entreprise Everest Charpente Couverture pour publier ses propres actualités sur sa page Facebook, son compte Instagram et sa fiche Google.</p>'
  + '<p><b>Données utilisées :</b> les accès donnés par l\'entreprise à sa page Facebook, à son compte Instagram professionnel et à sa fiche d\'établissement Google, ainsi que les textes et photos des posts qu\'elle prépare. Aucune donnée de visiteurs ou de clients n\'est collectée.</p>'
  + '<p><b>Conservation :</b> les photos sont effacées automatiquement au bout de 90 jours ; les accès sont gardés tant que l\'entreprise utilise le service et supprimés sur simple demande ou en retirant l\'accès depuis Facebook ou Google.</p>'
  + '<p><b>Partage :</b> aucune donnée n\'est vendue ni transmise à des tiers. Les contenus sont envoyés uniquement à Meta et Google pour être publiés.</p>'
  + '<p><b>Suppression des données :</b> écrire à l\'entreprise ou retirer l\'accès de l\'application dans les paramètres Facebook (Paramètres → Intégrations professionnelles) ou Google (Compte → Sécurité → Accès tiers) ; tout est alors effacé du service.</p>';

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
    try {
      if (p === '/' || p === '') return page('Everest — publication', '<p>Serveur de publication de l\'appli Everest. Rien à voir ici.</p><p><a href="/confidentialite">Politique de confidentialité</a></p>');
      if (p === '/confidentialite') return page('Politique de confidentialité', CONFIDENTIALITE);
      if (p === '/suppression') return page('Suppression des données', CONFIDENTIALITE);
      const mm = p.match(/^\/m\/([\w]+)\.(jpg|png)$/);
      if (mm && req.method === 'GET') {
        const o = await env.EV.getWithMetadata('m:' + mm[1], 'arrayBuffer');
        if (!o || !o.value) return new Response('introuvable', { status: 404 });
        return new Response(o.value, { headers: { 'content-type': (o.metadata && o.metadata.type) || 'image/jpeg', 'cache-control': 'public, max-age=86400' } });
      }
      if (p === '/auth/meta/debut') return cleOk(env, url.searchParams.get('k')) ? metaDebut(env, url.origin) : page('Accès refusé', '<p>Clé incorrecte.</p>', 403);
      if (p === '/auth/meta/retour') return metaRetour(env, url, url.origin);
      if (p === '/auth/meta/page') {
        if (!(await verifEtat(env, url.searchParams.get('s'), 'page'))) return page('Lien expiré', '<p>Relance la connexion depuis l\'appli.</p>', 400);
        const meta = await lire(env, 'meta', {});
        if (!meta.pages || !choisirPage(meta, url.searchParams.get('id'))) return page('Page inconnue', '<p>Relance la connexion.</p>', 400);
        await ecrire(env, 'meta', meta);
        return page('Facebook connecté', resumeMeta(meta));
      }
      if (p === '/auth/google/debut') return cleOk(env, url.searchParams.get('k')) ? googleDebut(env, url.origin) : page('Accès refusé', '<p>Clé incorrecte.</p>', 403);
      if (p === '/auth/google/retour') return googleRetour(env, url, url.origin);
      if (p === '/auth/google/lieu') {
        if (!(await verifEtat(env, url.searchParams.get('s'), 'lieu'))) return page('Lien expiré', '<p>Relance la connexion depuis l\'appli.</p>', 400);
        const g = await lire(env, 'google', {});
        const l = (g.lieux || []).find((x) => x.name === url.searchParams.get('n'));
        if (!l) return page('Fiche inconnue', '<p>Relance la connexion.</p>', 400);
        g.lieu = l; await ecrire(env, 'google', g);
        return page('Fiche Google connectée', '<p class="ok">« ' + esc(l.nom) + ' » est connectée.</p>' + RETOUR_APPLI);
      }
      if (p.startsWith('/api/')) {
        if (!cleOk(env, req.headers.get('x-everest-key'))) return err(env, 'clé d\'accès incorrecte', 401);
        return api(req, env, url);
      }
      return new Response('introuvable', { status: 404 });
    } catch (e) {
      return p.startsWith('/api/') ? err(env, String(e.message || e), 500) : page('Erreur', '<p class="ko">' + esc(e.message || e) + '</p>', 500);
    }
  },
  async scheduled(event, env) {
    await tour(env);
  },
};

// exporté pour les tests
export { publier, tour };
