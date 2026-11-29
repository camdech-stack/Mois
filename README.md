# Mois Sans 🥦

PWA pour relever le défi d'un **mois sans sucre / sans malbouffe**, inspirée de Tabac Info Service.

## Fonctionnalités

- **Questionnaire diagnostic** : habitudes, moments à risque, estimation hebdomadaire (produits + €) et conseils.
- **Économies** : produits évités et euros économisés, calculés en continu depuis le diagnostic.
- **Bénéfices santé** progressifs (24 h → 1 mois), avec anneaux de progression.
- **« J'ai envie de craquer »** : minuteur de 10 min, respiration guidée, message d'encouragement, raisons personnelles, alternatives.
- **Compteur** depuis le dernier écart (modifiable), record, défi 30 jours, bouton « J'ai craqué » (le record est conservé).
- **Suivi** calendrier / liste : jours tenus, écarts, envies surmontées, humeur du jour.
- **Défi à plusieurs** : compte (e-mail + mot de passe), groupes avec code d'invitation, classement, mur d'encouragements.
- **Recettes sans sucre** (17), filtres, recherche, favoris.
- Fonctionne **hors-ligne** (service worker) et sans compte (données dans le navigateur).

## Lancer

```bash
npm start        # http://localhost:3000   (PORT et DATA_DIR configurables)
npm test         # test de l'API
```

Aucune dépendance : un serveur Node ≥ 18 sert les fichiers de `public/` et l'API (`server.js`).
Les comptes/groupes sont stockés dans `data/db.json` (mots de passe hachés avec scrypt).

## Mise en production

- Servir en **HTTPS** (obligatoire pour l'installation PWA et le service worker) derrière un reverse proxy.
- Sauvegarder le dossier `DATA_DIR`. Pour plus de volume, remplacer le fichier JSON par une vraie base (SQLite/Postgres).
- Les bénéfices santé sont des repères généraux, pas un avis médical : à faire relire par un professionnel avant diffusion publique.
