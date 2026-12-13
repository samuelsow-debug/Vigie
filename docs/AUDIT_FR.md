# VIGIE · Audit du 12 décembre 2026

Version examinée 1.58.0 du dépôt [samuelsow-debug/Vigie](https://github.com/samuelsow-debug/Vigie), révision `6e8f5e9`. Les corrections portent sur les six sections de l’application, le chargement des données et le stockage dans le navigateur. Les seuils opérationnels et les formules de calcul GDP restent inchangés.

## Changements qui comptent pendant un quart

| Priorité | Risque observé | Comportement après correction |
| --- | --- | --- |
| Haute | Un ATIS manuel avec une heure sans date pouvait redevenir récent le lendemain. | La date du bulletin est déterminée à partir du moment du collage, y compris à minuit UTC. Les saisies de démonstration et du mode réel sont séparées. |
| Haute | Un ancien bulletin manuel pouvait provenir d’un exercice. | Les saisies sans mode d’origine restent consultables dans le dernier mode enregistré. Elles sont exclues de la sélection des pistes et des alertes. Pour les remplacer, ouvrir **Pistes et NOTAM → ATIS et détails** et coller un bulletin vérifié. |
| Haute | Une réponse lente pouvait remplacer une réponse plus récente ou modifier la base de comparaison des alertes. | Les demandes remplacées sont annulées et leurs résultats tardifs ignorés. Les bulletins antérieurs ne font plus reculer la référence de comparaison des pistes. |
| Haute | Une réponse NOTAM partielle pouvait faire disparaître une fermeture. Des données manquantes pouvaient donner un message rassurant. | Une station sans réponse est traitée en échec. En cas de panne, les données conservées gardent leur horodatage. Les annulations et remplacements explicites sont pris en compte. Le message indiquant que rien ne requiert d’attention est masqué si les données requises manquent. |
| Haute | Certains aéroports d’une longue liste pouvaient manquer en fin de réponse. | Les requêtes sont regroupées par lots de 20 stations pour la météo, les NOTAM et les ATIS, et de 32 pour AADC. La fusion évite les doublons NOTAM. Une requête en échec ne valide pas une liste tronquée. |
| Haute | La mise à jour AADC pouvait précéder la lecture du journal ETA. | Les lectures simultanées attendent le même historique. Les observations marquées comme anciennes et les données simulées restent hors du journal réel. |
| Moyenne | Des panneaux restaient vides après déverrouillage ou en cas de perte de connexion. | Les requêtes redémarrent après authentification. L’éditeur des aéroports de Demande reste accessible en cas de panne. Une erreur de chargement d’une section laisse les autres accessibles. |
| Moyenne | Les détails NOTAM pouvaient rester derrière la chronologie en plein écran. Le menu et la météo étaient difficiles à parcourir en mode paysage. | Les détails s’ouvrent au premier plan. Les raccourcis ne changent plus de page pendant la saisie. Le menu, le défilement et le retour à l’aéroport consulté fonctionnent sur les dimensions tactiles testées. |
| Moyenne | La suppression ou la pause d’un aéroport laissait parfois une sélection invisible. Des réglages endommagés pouvaient bloquer la session. | La sélection suit la liste active. Les champs valides sont conservés. Si l’enregistrement local échoue, un avertissement signale que des changements risquent de disparaître à la fermeture. |
| Ergonomie | La recherche pouvait privilégier une correspondance partielle. | Les codes OACI et IATA exacts passent en tête. La recherche tolère les accents et les traits d’union. La sélection au clavier et le retour du focus sont pris en charge. |

## Mesures et contrôles

- **JavaScript initial** — le fichier d’entrée de production passe de 388,89 à 256,33 ko après compression gzip, soit une baisse de 34,1 %. Les vues secondaires se chargent à l’ouverture. Ce chiffre mesure le fichier d’entrée, sans les polices, les données ni les sections différées. Il ne mesure pas la durée du chargement.
- **Code** — vérification TypeScript et compilation de production. La suite Vitest contient 534 tests répartis dans 42 fichiers, contre 486 tests dans la révision de départ.
- **Navigation** — 90 contrôles d’interaction et 260 configurations d’affichage sous Chromium en français et en anglais, de 360 à 1 920 pixels. Les contrôles recherchent les dépassements, commandes coupées, chevauchements, commandes sans nom et erreurs JavaScript.
- **Cas ciblés** — plein écran natif et simulé, rotation, sélection et recherche au clavier, reprise après déverrouillage, sources indisponibles, conservation des données et séparation entre démonstration et réel.
- **Démonstration autonome** — le fichier séparé `Vigie-Demo.html` s’ouvre dans un navigateur avec des exemples fictifs. Les six sections et le fond de carte intégré ont été ouverts hors ligne. Les services externes sont indisponibles et les préférences de cet aperçu sont temporaires.

## Avant mise en production

Les essais utilisent des données de démonstration et des réponses locales simulées. Ils ne valident ni les flux réels de production, ni les couches nécessitant des clés, ni Safari sur un iPad physique. L’audit ne certifie pas la conformité opérationnelle de VIGIE.

1. Sur une prévisualisation privée avec les variables serveur habituelles, comparer les horodatages, les pistes et les avis de CYUL, CYYZ, CYYC et CYVR aux sources autorisées. Vérifier aussi le retour des données après une coupure.
2. Sur iPad, ouvrir un NOTAM en plein écran, faire pivoter l’appareil, puis revenir à la météo. Vérifier les deux langues et les deux thèmes.
3. Si un ATIS manuel a été saisi avant cette version, consulter le texte archivé et le remplacer par un bulletin actuel vérifié si nécessaire.
4. Pour un retour arrière, remettre en service la version précédente depuis l’hébergeur. Une ancienne version ignore la séparation des modes. Éviter de la rouvrir avec les mêmes données locales sans avoir vérifié les saisies manuelles.

## Reproduire les vérifications

Depuis le dossier du projet, avec Node.js 24 et npm, lancer les commandes suivantes. L’archive contient les sources suivies par Git. Aucune clé privée de production n’est fournie.

```sh
npm ci
npm run typecheck
npm run build
npm test
npm start
```

Ouvrir [VIGIE en local](http://localhost:8787). Dans un second terminal avec Python, Playwright et Chromium, définir `CHROME_BIN` si Chrome est installé ailleurs que dans `/usr/bin/google-chrome`.

```sh
python3 e2e/refresh_auth.py
python3 e2e/workspace.py
python3 e2e/responsive_navigation.py
python3 e2e/feed_health.py
python3 e2e/scope_edit.py
python3 e2e/interact.py
python3 e2e/layout_sweep.py
```

## Intégrer les corrections à une copie Git existante

Le projet complet contient déjà tous les changements. Pour appliquer seulement le correctif, placer `Vigie-correctifs.patch` dans le dossier parent d’une copie propre du dépôt. Depuis le dépôt, créer une branche de revue et appliquer le commit.

```sh
git switch -c audit/fiabilite-interface 6e8f5e9fee815a2a4676f3f3c944a6acc9e401ad
git apply --check ../Vigie-correctifs.patch
git am ../Vigie-correctifs.patch
git push -u origin audit/fiabilite-interface
```

Cette séquence publie une branche distincte pour revue. Elle laisse la branche principale intacte.
