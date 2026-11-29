# Mois Sans 🥦

PWA pour relever le défi d'un **mois sans sucre / sans malbouffe** (inspirée de Tabac Info Service) :
diagnostic, économies, bénéfices santé, bouton « envie de craquer », suivi calendrier, recettes, et **défi à plusieurs**.

- 100 % fichiers statiques dans `public/` (aucun serveur à gérer).
- Comptes, sauvegarde et groupes : **Supabase** (palier gratuit).
- Sans configuration Supabase, l'appli marche quand même, avec des données locales.

## Mise en ligne (≈ 15 min, gratuit)

### 1. Créer le projet Supabase
1. Crée un compte sur <https://supabase.com> puis **New project** (choisis une région en Europe, note le mot de passe de la base, tu n'en auras pas besoin ensuite).
2. Menu **SQL Editor → New query**, colle tout le contenu de [`supabase/schema.sql`](supabase/schema.sql), clique **Run**. Tu dois voir « Success ».
3. Menu **Authentication → Sign In / Providers → Email** : pour un usage simple entre proches, désactive **Confirm email** (sinon chaque inscrit devra cliquer sur un lien reçu par mail avant de se connecter).
4. Menu **Project Settings → API** : copie **Project URL** et la clé **anon / publishable**.
   ⚠️ Ne copie jamais la clé `service_role`.

### 2. Renseigner la config
Colle ces deux valeurs dans [`public/config.js`](public/config.js) (elles sont publiques, la sécurité repose sur les règles RLS du schéma).

### 3. Publier le site (au choix)
- **Netlify Drop** (le plus simple) : va sur <https://app.netlify.com/drop> et glisse-y le **dossier `public`**. Tu obtiens un lien HTTPS.
- **GitHub Pages** : Settings → Pages → Source « GitHub Actions » ; le workflow `.github/workflows/pages.yml` publie `public/` à chaque push sur `main`.

### 4. Dernier réglage Supabase
**Authentication → URL Configuration** : mets l'adresse de ton site dans **Site URL**.

### 5. (Optionnel) Éviter la mise en pause
Le palier gratuit met le projet en pause après ~1 semaine sans activité. Le workflow `keepalive.yml` l'interroge chaque jour :
ajoute les secrets `SUPABASE_URL` et `SUPABASE_ANON_KEY` dans GitHub (Settings → Secrets and variables → Actions).

## Tester en local
```bash
npm start   # http://localhost:3000
```

## Sécurité
- Chaque utilisateur ne lit que son propre profil ; les groupes ne sont accessibles qu'à leurs membres via des fonctions SQL (`security definer`).
- Les autres membres voient uniquement : pseudo, date de départ, record, économies, nombre de produits évités.
- Les bénéfices santé sont des repères généraux, pas un avis médical.
