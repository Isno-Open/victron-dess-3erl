# Pilotage d'une batterie Victron selon le prix du réseau

Un flux Node-RED qui tourne sur le GX Victron (Cerbo GX, EasySolar-II GX…) et pilote
**Dynamic ESS** créneau par créneau : quand charger la batterie au réseau, quand la
garder, quand laisser partir le surplus solaire, selon les tarifs du contrat et le prix
de revente du jour.

Il est écrit pour une installation précise, et le dit : un contrat **Engie Happy
Heures** (une fenêtre de recharge à prix bas l'après-midi), la revente du surplus à
**3ERL** (rémunérée sur le prix de marché), une batterie **Pylontech**. Les valeurs de
l'installation se déclarent dans un fichier ; la logique, elle, suppose ce type de
contrat. Voir [Limites](#limites).

## Ce qu'il fait

- **Quatre plages** (nuit, matin, fenêtre, soir) écrivent les 48 créneaux de Dynamic ESS.
  Chacune ne tourne que quand sa plage la concerne.
- **La nuit** : garde la réserve nécessaire jusqu'au retour du solaire, et ne charge au
  réseau en heures creuses que si le calcul, usure comprise, le juge rentable.
- **Le matin** : trace une trajectoire de décharge jusqu'à la fenêtre de recharge.
- **La fenêtre** : remplit la batterie au tarif le plus bas, en projetant l'heure à
  laquelle elle cessera d'absorber.
- **La vente** : ne s'ouvre que si le prix du jour bat le coût de rachat, ou si la
  batterie est pleine (on ne jette pas le surplus).
- **La batterie ne part jamais vers le réseau.** Ce n'est pas un réglage : le bit est
  forcé à l'endroit unique qui écrit vers le GX (`dess_schedule.js`).

Le pourquoi de chaque règle, chiffres à l'appui, est dans [REGLES.md](REGLES.md) et
[ARCHITECTURE.md](ARCHITECTURE.md).

## Ce qu'il faut

- Un GX Victron avec **Node-RED** (Venus OS Large) et la palette Victron.
- Dynamic ESS disponible sur le GX.
- Un courtier MQTT pour Home Assistant (facultatif pour le pilotage, utilisé pour
  publier l'état et relire les historiques au démarrage).
- Python 3 et Node.js sur le poste qui construit le flux.

## Installer

```bash
# 1. Déclarer l'installation
cp installation.example.json installation.json
$EDITOR installation.json          # chaque valeur est commentée dans le modèle
$EDITOR tarifs.json                # les tarifs de VOTRE contrat, par date d'effet
python3 installation.py            # refuse une valeur absente ou hors bornes

# 2. Les essais
node --test test-*.js
for t in test-*.py; do python3 "$t" || break; done

# 3. Construire
python3 construire.py              # produit flows.json, puis le contrôle
```

Le flux est **un seul flux Node-RED, en sept onglets** : les quatre plages DESS, la
source 3ERL, le carburant, les mesures et historiques. `construire.py` lance les deux
générateurs (`build_dess.py`, `build_mesures.py`), réunit leurs produits dans
`flows.json`, et passe les contrôles sur le flux complet. Si un contrôle échoue, il ne
laisse pas de `flows.json` derrière lui.

`flows.json` est un **produit** : il ne se versionne pas, et son code ne s'édite pas dans
Node-RED (une modification faite dans l'éditeur est perdue au prochain build).

**Ses réglages, en revanche, se changent dans l'éditeur.** Depuis le 2026-11-30, toutes les
valeurs du flux vivent en un seul endroit, les **variables d'environnement globales** de
Node-RED (menu > Paramètres > onglet Environment, nœud `global-config`) : les paramètres de
`installation.json`, les tarifs, et ce qui désigne l'installation (identifiant du GX,
adresse de Home Assistant, services Victron, position des panneaux). Chaque onglet en
hérite ; aucun nœud ne les porte en dur, et `tools/check_identite.py` le vérifie. Un
réglage changé là prend effet au déploiement suivant, sans Python. ⚠️ Il sera écrasé si
l'on réimporte un `flows.json` reconstruit : reportez-le aussi dans `installation.json`.

### Première mise en service

1. Dans Node-RED sur le GX, importez **une seule fois** `flows-courtiers.json` (menu >
   Importer) : les deux courtiers MQTT auxquels le flux renvoie, `night_broker` (le GX) et
   `ha_broker` (Home Assistant). Ouvrez `ha_broker` et saisissez l'utilisateur et le mot de
   passe de votre courtier : ils restent dans les identifiants de Node-RED, hors du flux.
2. Importez `flows.json` (menu > Importer), vérifiez les variables dans
   menu > Paramètres > onglet Environment, puis déployez.
3. Importez **une seule fois** `flows-mode-dess.json` (après `flows.json` : son bouton lit
   l'identifiant du GX dans les variables globales), déployez, et cliquez sur le bouton
   « Dynamic ESS en mode Node-RED » : il écrit `DynamicEss/Mode = 4`, le mode où Node-RED
   écrit le planning. Ce mode n'existe ni dans le menu du GX (Off / Auto) ni dans VRM. Le menu
   du GX affiche ensuite « Inconnu » : c'est normal. L'onglet peut alors être supprimé.
3. Sur les nœuds `http request` de l'onglet « Mesures et historiques » qui appellent
   Home Assistant, posez le **jeton d'accès** dans leurs identifiants (authentification
   Bearer). Il ne s'écrit jamais dans installation.json ni dans le dépôt.
4. Suivez ses décisions les premiers jours : chaque plage publie sa consigne et sa raison
   dans Home Assistant (sujets `isno/energie/…`), et `tools/gx.py planning` montre les 48
   créneaux tels que le GX les a reçus.

### Avant chaque déploiement

```bash
python3 construire.py                                   # contrôles compris
python3 tools/compare_flux.py <flux lu sur le GX> flows.json   # chaque écart doit être voulu
```

## Les fichiers

| Fichier | Rôle |
|---|---|
| `installation.json` | la déclaration de votre installation (hors dépôt) |
| `installation.example.json` | le modèle commenté |
| `installation.py` | lit et vérifie la déclaration |
| `tarifs.json`, `tarifs.py` | les grilles de tarifs, par date d'effet |
| `construire.py` | construit `flows.json` et le contrôle |
| `assembler.py` | réunit toutes les variables dans le nœud `global-config` |
| `build_dess.py`, `build_mesures.py` | engendrent les onglets à partir des `.js` |
| `*.js` à la racine | les règles, chacune avec son fichier `test-*.js` |
| `onglets/mesures.json`, `mesures/*.js` | le squelette et le code de l'onglet des mesures |
| `tools/` | lecture du GX, contrôles, comparaison et extraction de flux |
| `banc/` | un Node-RED isolé pour rejouer une journée sans toucher au GX |

## Limites

- **3ERL** : la source de prix, le bridage et la part reversée sont au cœur de la
  décision de vente. Avec un autre agrégateur, ou sans revente, il faut adapter
  `source_3erl.js`, `garde_3erl.js` et `dess_consignes.js`.
- **Une fenêtre de recharge par jour** (Happy Heures) et des heures creuses de nuit. Un
  contrat Tempo ou à prix dynamique demande d'autres règles, pas seulement d'autres
  valeurs.
- **Pylontech** : les seuils d'équilibrage et les paliers d'absorption sont mesurés sur
  des US3000C. Mesurez les vôtres.
- **Home Assistant** : quatre valeurs (lever du soleil, démarrage du MPPT, gain mesuré de
  la fenêtre) sont lues dans HA. Les entités et leurs automatisations sont dans le paquet
  `ha/pilotage-energie.yaml` : copiez-le dans `/config/packages/`, et adaptez les deux
  capteurs marqués « À ADAPTER ».

## Licence

GPL-3.0, voir `LICENSE`. Vous pouvez utiliser, modifier et redistribuer ce flux ; une
version modifiée que vous distribuez reste sous la même licence, sources comprises.
