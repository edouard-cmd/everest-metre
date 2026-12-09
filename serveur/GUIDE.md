# Brancher la publication automatique d'Everest

L'appli a deux portes : **Devis** pour chiffrer un toit à distance (métré laser, déplacement et gazole), **Chantier** pour poster depuis le terrain (photos, quelques mots au micro, le post s'écrit tout seul). L'appli prépare et programme les posts. Ce petit serveur garde les accès Facebook, Instagram et Google, et publie à l'heure dite, téléphone éteint. Il tourne sur l'offre gratuite de Cloudflare : pas d'abonnement, pas d'outil tiers entre Everest et ses comptes.

Tant qu'il n'est pas branché, l'appli marche en **mode préparation** : elle prévient à l'heure prévue et on publie en deux touches (photos et texte partent ensemble dans le partage du téléphone).

**Ordre conseillé.** Lance d'abord la demande d'accès Google (étape 4) : Google met jusqu'à 14 jours à répondre. Pendant ce temps, fais le serveur et Meta.

Ce qu'il faut sous la main : un ordinateur avec Node.js, le compte Facebook qui administre la page d'Everest, le compte Instagram d'Everest, le compte Google propriétaire ou gestionnaire de la fiche d'établissement.

---

## 1. Le serveur (15 minutes)

1. Crée un compte gratuit sur [cloudflare.com](https://dash.cloudflare.com/sign-up).
2. Dans un terminal, depuis ce dossier `serveur` :
   ```bash
   npm install
   npx wrangler login
   npx wrangler kv namespace create EV
   ```
   Recopie l'`id` affiché à la place de `A_REMPLACER` dans `wrangler.toml`.
3. Choisis la clé d'accès de l'appli (une longue suite au hasard) et pose-la :
   ```bash
   openssl rand -hex 24          # affiche une clé, copie-la
   npx wrangler secret put APP_KEY
   ```
4. Mets le serveur en ligne :
   ```bash
   npx wrangler deploy
   ```
   Wrangler donne son adresse, du type `https://everest-publication.<ton-compte>.workers.dev`. Ouvre `…/confidentialite` pour vérifier qu'il répond.
5. Dans l'appli : **Réglages → Serveur de publication**, colle l'adresse et la clé, puis **Tester la connexion**.

## 2. Instagram (5 minutes, dans l'appli Instagram)

1. Passe le compte d'Everest en **compte professionnel** (Paramètres → Type de compte et outils).
2. Relie-le à la **page Facebook** d'Everest (depuis la page : Paramètres → Comptes liés → Instagram, ou depuis Meta Business Suite).

Sans ce lien, Facebook se connecte mais Instagram reste grisé.

## 3. L'appli Meta pour Facebook et Instagram (20 minutes)

Sur [developers.facebook.com](https://developers.facebook.com), connecté avec le compte qui gère la page d'Everest :

1. **Mes applications → Créer une application**, type **Entreprise**. Nom : « Everest publication ».
2. Ajoute le produit **Facebook Login for Business** (Connexion Facebook pour les entreprises).
   - Paramètres : dans **URI de redirection OAuth valides**, mets `https://everest-publication.<ton-compte>.workers.dev/auth/meta/retour`.
   - **Configurations → Créer** : jeton d'accès utilisateur, avec les autorisations `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, `instagram_content_publish`, `business_management`. Copie l'**ID de configuration**.
3. **Paramètres de l'application → Général** : copie l'**ID de l'application** et la **clé secrète**. Renseigne :
   - URL de la politique de confidentialité : `https://everest-publication.<ton-compte>.workers.dev/confidentialite`
   - URL de suppression des données : `https://everest-publication.<ton-compte>.workers.dev/suppression`
   - une icône et une catégorie.
4. Pose les secrets sur le serveur :
   ```bash
   npx wrangler secret put META_APP_ID
   npx wrangler secret put META_APP_SECRET
   npx wrangler secret put META_CONFIG_ID
   ```
5. **Rôles** : le compte Facebook qui se connectera doit avoir un rôle dans l'appli (administrateur ou testeur). Si c'est lui qui a créé l'appli, c'est déjà le cas.
6. Dans l'appli Everest : **Réseaux → Comptes → Connecter** (Facebook). Coche la page d'Everest et son compte Instagram, valide. La page de retour dit ce qui est connecté.

**Tester sans que personne ne voie.** Tant que l'appli Meta est en mode **Développement**, ce qu'elle publie n'est visible que des personnes qui ont un rôle dessus. C'est le moment de programmer un post d'essai sur Facebook et Instagram et de vérifier qu'il part bien.

**Passer en ligne.** Une fois l'essai concluant, bascule l'appli Meta en mode **En ligne** (Live) en haut du tableau de bord : les posts deviennent visibles de tous. Seuls des comptes qui ont un rôle dans l'appli s'y connectent, ce qui suffit pour Everest : les autorisations en accès standard couvrent ce cas sans examen de l'appli par Meta. Si Meta refusait malgré tout une autorisation après le passage en ligne, il faudra demander l'accès avancé à ces autorisations (examen de l'appli et vérification de l'entreprise).

## 4. La fiche Google (30 minutes, puis jusqu'à 14 jours d'attente)

Sur [console.cloud.google.com](https://console.cloud.google.com), avec le compte qui gère la fiche :

1. Crée un projet « Everest publication ». Note son **numéro de projet** (page d'accueil du projet).
2. **Demande l'accès à l'API des fiches d'établissement** : formulaire de contact de l'API Google Business Profile, choix « Application for Basic API Access », avec le numéro de projet et l'adresse mail du compte qui gère la fiche. Google répond par mail, en 14 jours environ. Tant que ce n'est pas accordé, le quota de l'API affiche 0 ; une fois accordé, il passe à 300 requêtes par minute.
3. Dans **API et services → Bibliothèque**, active : *My Business Account Management API*, *My Business Business Information API* et *Google My Business API*.
4. **Écran de consentement OAuth** : type Externe, nom « Everest publication », ton adresse mail, et le champ d'application `https://www.googleapis.com/auth/business.manage`. Puis passe le **statut de publication en « En production »** : en mode test, Google coupe l'accès au bout de 7 jours. Il n'y a pas de validation à demander pour un usage privé ; à la connexion, Google affichera « appli non validée » : clique sur *Paramètres avancés* puis continuer.
5. **Identifiants → Créer un ID client OAuth**, type *Application Web*. URI de redirection autorisé : `https://everest-publication.<ton-compte>.workers.dev/auth/google/retour`. Pose l'ID et le secret :
   ```bash
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```
6. Quand Google a donné son accord : dans l'appli Everest, **Réseaux → Comptes → Connecter** (Fiche Google). Si tu le fais avant l'accord, l'appli garde la connexion et indique « accès en attente ».

Bon à savoir sur les posts Google : une seule photo par post, 1 500 caractères, pas de hashtags (l'appli les retire), et Google refuse souvent les posts qui contiennent un numéro de téléphone : le bouton « Appeler » est là pour ça.

## 5. La voix et la rédaction des posts (rien à faire)

Sur le chantier, l'artisan prend ses photos, appuie sur le micro et raconte ce qu'il fait. Le serveur met ses mots par écrit (Whisper, en français, avec le vocabulaire du métier) puis rédige le post sans rien inventer, en gardant la ville et pas l'adresse du client.

C'est déjà branché par la ligne `[ai]` de `wrangler.toml` : Cloudflare l'offre jusqu'à 10 000 unités par jour, soit largement plus qu'une dizaine de posts quotidiens (une minute de voix coûte une cinquantaine d'unités).

Option : pour une rédaction encore plus soignée, pose une clé de l'API Claude (`npx wrangler secret put ANTHROPIC_API_KEY`). C'est payé à l'usage, quelques centimes par mois pour un artisan. Sans clé, tout marche avec le modèle gratuit de Cloudflare.

---

## Comment ça tourne ensuite

- Toutes les 5 minutes, le serveur publie les posts arrivés à l'heure. Si un réseau répond mal, il réessaie deux fois à 10 minutes d'écart, sans jamais republier sur un réseau où c'est déjà parti.
- L'appli récupère le résultat à chaque ouverture : lien vers le post publié, ou la raison du refus, réseau par réseau.
- Les photos envoyées au serveur s'effacent seules au bout de 90 jours.
- Le jeton de la page Facebook ne périme pas tant que le mot de passe du compte ne change pas et que l'accès n'est pas retiré. Si un jour un réseau affiche « accès expiré », il suffit de reconnecter le compte depuis Réseaux → Comptes.

## Vérifier le serveur après une modification

```bash
npm test             # essais avec Meta et Google simulés
npx wrangler deploy  # remise en ligne
```
