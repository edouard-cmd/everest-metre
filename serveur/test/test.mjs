// Banc d'essai du serveur : KV en mémoire, Meta et Google simulés.
import assert from 'node:assert/strict';
import worker, { tour } from '../worker.js';

class KV {
  constructor() { this.m = new Map(); }
  async get(k, t) { const v = this.m.get(k); if (!v) return null; return t === 'json' ? JSON.parse(v.v) : v.v; }
  async getWithMetadata(k) { const v = this.m.get(k); return v ? { value: v.v, metadata: v.meta } : { value: null }; }
  async put(k, v, o) { this.m.set(k, { v, meta: o && o.metadata }); }
  async delete(k) { this.m.delete(k); }
}
const ia = [];
const AI = { async run(m, input) { ia.push({ m, input }); if (m.includes('whisper')) { if (!input.audio) throw new Error('audio manquant'); return { text: ' on refait le faîtage et les rives de la longère ' }; } return { response: 'Voici le post :\n\n« À Reviers, nous refaisons le faîtage et les rives d\'une longère. #toiture #couvreur\n\nUn projet ? Écrivez-nous. »' }; } };
const env = { AI, EV: new KV(), APP_KEY: 'cle-de-test-123456', META_APP_ID: 'app1', META_APP_SECRET: 's1', GOOGLE_CLIENT_ID: 'g1', GOOGLE_CLIENT_SECRET: 'gs', APP_ORIGIN: 'https://edouard-cmd.github.io', GRAPH_VERSION: 'v26.0' };
const ctx = { waitUntil: (p) => p };
const O = 'https://everest-publication.test';
const appels = [];
let pannes = { ig: 0 };

globalThis.fetch = async (u, init) => {
  const url = new URL(String(u)); const body = init && init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
  const corps = init && typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : null;
  appels.push({ m: (init && init.method) || 'GET', u: url.origin + url.pathname, body, corps });
  const J = (d, s) => new Response(JSON.stringify(d), { status: s || 200, headers: { 'content-type': 'application/json' } });
  const p = url.pathname;
  if (url.host === 'graph.facebook.com') {
    if (p.endsWith('/oauth/access_token')) return J({ access_token: url.searchParams.get('grant_type') ? 'LONG' : 'COURT' });
    if (p.endsWith('/me/accounts')) return J({ data: [{ id: 'P1', name: 'Everest Charpente Couverture', access_token: 'PTOK', instagram_business_account: { id: 'IG1', username: 'everest.couverture' } }] });
    if (p.endsWith('/P1/photos')) return J(body.published === 'false' ? { id: 'PH' + Math.random().toString(36).slice(2, 6) } : { id: 'PH9', post_id: 'P1_100' });
    if (p.endsWith('/P1/feed')) return J({ id: 'P1_200' });
    if (p.endsWith('/IG1/media')) { if (pannes.ig > 0) { pannes.ig--; return J({ error: { message: 'Media download has failed.' } }, 400); } return J({ id: 'C' + Math.random().toString(36).slice(2, 6) }); }
    if (/\/C\w+$/.test(p)) return J({ status_code: 'FINISHED' });
    if (p.endsWith('/IG1/media_publish')) return J({ id: 'M77' });
    if (p.endsWith('/M77')) return J({ permalink: 'https://www.instagram.com/p/abc/' });
  }
  if (url.host === 'oauth2.googleapis.com') return J({ access_token: 'GAT', refresh_token: body.grant_type === 'authorization_code' ? 'GREF' : undefined });
  if (url.host === 'mybusinessaccountmanagement.googleapis.com') return J({ accounts: [{ name: 'accounts/42' }] });
  if (url.host === 'mybusinessbusinessinformation.googleapis.com') return J({ locations: [{ name: 'locations/7', title: 'Everest Charpente Couverture', storefrontAddress: { locality: 'Frénouville' } }] });
  if (url.host === 'mybusiness.googleapis.com') return J({ name: 'accounts/42/locations/7/localPosts/9', searchUrl: 'https://local.google.com/place?x' });
  return J({ error: { message: 'inattendu ' + url } }, 500);
};
const req = (chemin, o) => worker.fetch(new Request(O + chemin, o), env, ctx);
const H = { 'x-everest-key': env.APP_KEY };

// 1. clé
assert.equal((await req('/api/status')).status, 401);
let r = await req('/api/status', { headers: H }); assert.equal(r.status, 200);
assert.equal(r.headers.get('access-control-allow-origin'), 'https://edouard-cmd.github.io');
console.log('✓ clé d\'accès et CORS');

// 2. connexion Meta
r = await req('/auth/meta/debut?k=mauvaise'); assert.equal(r.status, 403);
r = await req('/auth/meta/debut?k=' + env.APP_KEY); assert.equal(r.status, 302);
const loc = new URL(r.headers.get('location')); assert.equal(loc.host, 'www.facebook.com'); assert.match(loc.searchParams.get('scope'), /instagram_content_publish/);
r = await req('/auth/meta/retour?code=abc&state=' + loc.searchParams.get('state')); const t = await r.text();
assert.match(t, /Page « Everest Charpente Couverture » connectée/); assert.match(t, /Instagram @everest.couverture relié/);
r = await req('/auth/meta/retour?code=abc&state=' + loc.searchParams.get('state')); assert.equal(r.status, 400); // état à usage unique
console.log('✓ connexion Facebook + Instagram');

// 3. connexion Google
r = await req('/auth/google/debut?k=' + env.APP_KEY); const gl = new URL(r.headers.get('location'));
assert.equal(gl.searchParams.get('access_type'), 'offline');
r = await req('/auth/google/retour?code=xyz&state=' + gl.searchParams.get('state')); assert.match(await r.text(), /« Everest Charpente Couverture » est connectée/);
r = await (await req('/api/status', { headers: H })).json();
assert.equal(r.meta.page.nom, 'Everest Charpente Couverture'); assert.equal(r.meta.instagram.nom, 'everest.couverture'); assert.equal(r.google.lieu.nom, 'Everest Charpente Couverture');
console.log('✓ connexion fiche Google, statut complet');

// 4. photos
const img = new Uint8Array(5000).fill(7);
r = await (await req('/api/media', { method: 'POST', headers: Object.assign({ 'content-type': 'image/jpeg' }, H), body: img })).json();
assert.match(r.url, /^https:\/\/everest-publication\.test\/m\/\w+\.jpg$/);
const photo = await req(new URL(r.url).pathname); assert.equal(photo.status, 200); assert.equal((await photo.arrayBuffer()).byteLength, 5000);
const medias = [{ url: r.url }, { url: r.url, ig: r.url }, { url: r.url }];
console.log('✓ envoi et service des photos');

// 5. post programmé dans le futur : rien ne part ; à l'heure : tout part
const corps = (id, date, reseaux, m) => ({ method: 'PUT', headers: Object.assign({ 'content-type': 'application/json' }, H), body: JSON.stringify({ id, date, statut: 'planifie', reseaux, cta: 'CALL', textes: { facebook: 'Texte FB #toiture', instagram: 'Texte IG #toiture', google: 'Texte Google' }, medias: m }) });
await req('/api/posts/p1', corps('p1', new Date(Date.now() + 3600e3).toISOString(), ['facebook', 'instagram', 'google'], medias));
assert.equal(await tour(env), false);
await req('/api/posts/p1', corps('p1', new Date(Date.now() - 60e3).toISOString(), ['facebook', 'instagram', 'google'], medias));
appels.length = 0;
await worker.scheduled({}, env, ctx);
let posts = (await (await req('/api/posts', { headers: H })).json()).posts;
let p1 = posts.find((p) => p.id === 'p1');

assert.equal(p1.statut, "publie");
assert.equal(p1.resultats.facebook.url, 'https://www.facebook.com/P1_200');
assert.equal(p1.resultats.instagram.url, 'https://www.instagram.com/p/abc/');
assert.equal(p1.resultats.google.url, 'https://local.google.com/place?x');
const feed = appels.find((a) => a.u.endsWith('/P1/feed'));
assert.equal(feed.body.message, 'Texte FB #toiture'); assert.ok(feed.body['attached_media[2]']);
const carrousel = appels.find((a) => a.u.endsWith('/IG1/media') && a.body.media_type === 'CAROUSEL');
assert.equal(carrousel.body.children.split(',').length, 3);
const gpost = appels.find((a) => a.u.includes('mybusiness.googleapis.com'));
assert.equal(gpost.u, 'https://mybusiness.googleapis.com/v4/accounts/42/locations/7/localPosts');
assert.deepEqual(gpost.corps.callToAction, { actionType: 'CALL' }); assert.equal(gpost.corps.media.length, 1);
await worker.scheduled({}, env, ctx);
assert.equal(appels.filter((a) => a.u.endsWith('/media_publish')).length, 1); // pas de double publication
console.log('✓ publication FB (3 photos), Instagram (carrousel), Google (photo + Appeler), sans doublon');

// 6. Instagram en panne : Facebook part, Instagram réessaie puis abandonne proprement
pannes.ig = 99;
await req('/api/posts/p2', corps('p2', new Date(Date.now() - 60e3).toISOString(), ['facebook', 'instagram'], [{ url: medias[0].url }]));
await worker.scheduled({}, env, ctx);
let p2 = (await env.EV.get('posts', 'json')).find((p) => p.id === 'p2');
assert.equal(p2.statut, 'planifie'); assert.ok(p2.prochainEssai); assert.equal(p2.resultats.facebook.ok, true); assert.equal(p2.resultats.instagram.ok, false);
const nFb = appels.filter((a) => a.u.endsWith('/P1/photos')).length;
for (let i = 0; i < 2; i++) { const all = await env.EV.get('posts', 'json'); all.find((p) => p.id === 'p2').prochainEssai = new Date(0).toISOString(); await env.EV.put('posts', JSON.stringify(all)); await worker.scheduled({}, env, ctx); }
p2 = (await env.EV.get('posts', 'json')).find((p) => p.id === 'p2');
assert.equal(p2.statut, 'partiel'); assert.match(p2.resultats.instagram.erreur, /Media download has failed/);
assert.equal(appels.filter((a) => a.u.endsWith('/P1/photos')).length, nFb); // Facebook pas republié
console.log('✓ panne Instagram : 3 essais, Facebook jamais en double, statut « en partie publié »');

// 7. publier maintenant + suppression
pannes.ig = 0;
await req('/api/posts/p3', corps('p3', new Date().toISOString(), ['instagram'], [{ url: medias[0].url }]));
r = await (await req('/api/posts/p3/publier', { method: 'POST', headers: H })).json();
assert.equal(r.statut, 'publie');
r = await req('/api/posts/p3', corps('p3', new Date().toISOString(), ['instagram'], []));
assert.equal(r.status, 409);
await req('/api/posts/p3', { method: 'DELETE', headers: H });
assert.ok(!(await env.EV.get('posts', 'json')).some((p) => p.id === 'p3'));
console.log('✓ publier maintenant, post publié verrouillé, suppression');

// 8. pages publiques
assert.match(await (await req('/confidentialite')).text(), /Politique de confidentialité/);
console.log('✓ page de confidentialité (exigée par Meta pour passer en Live)');

// 9. compte non connecté : pas de relance inutile
const g0 = await env.EV.get('google', 'json'); await env.EV.delete('google');
await req('/api/posts/p4', corps('p4', new Date(Date.now() - 60e3).toISOString(), ['google'], [{ url: medias[0].url }]));
await worker.scheduled({}, env, ctx);
const p4 = (await env.EV.get('posts', 'json')).find((p) => p.id === 'p4');
assert.equal(p4.statut, 'erreur'); assert.match(p4.resultats.google.erreur, /non connectée/);
await env.EV.put('google', JSON.stringify(g0));
console.log('✓ compte non connecté : erreur directe, sans relance');
// 10. voix → texte → post
const wav = new Uint8Array(48000).fill(1);
r = await (await req('/api/transcrire', { method: 'POST', headers: Object.assign({ 'content-type': 'audio/wav' }, H), body: wav })).json();
assert.equal(r.texte, 'on refait le faîtage et les rives de la longère');
const w = ia.find((x) => x.m.includes('whisper')); assert.equal(w.input.language, 'fr'); assert.equal(typeof w.input.audio, 'string');
assert.equal((await req('/api/transcrire', { method: 'POST', headers: H, body: new Uint8Array(10) })).status, 400);
r = await (await req('/api/rediger', { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, H), body: JSON.stringify({ dictee: r.texte, contexte: { entreprise: 'Everest', ville: 'Reviers', photos: 2 } }) })).json();
assert.equal(r.texte, 'À Reviers, nous refaisons le faîtage et les rives d\'une longère.\n\nUn projet ? Écrivez-nous.');
const l = ia.find((x) => x.m.includes('llama')); assert.match(l.input.messages[1].content, /Ville du chantier : Reviers/); assert.match(l.input.messages[0].content, /N'invente/);
assert.equal((await (await req('/api/status', { headers: H })).json()).ia, true);
console.log('✓ voix transcrite en français, post rédigé et nettoyé (préambule, guillemets, hashtags retirés)');
console.log('\nTous les essais passent.');
