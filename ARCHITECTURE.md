# Le pilotage énergie, vue d'ensemble

État au 14 octobre 2026. Ce document décrit le flux Node-RED qui tourne sur le GX
Victron, et ce qui le fait agir.

Il a été écrit après avoir constaté qu'une vue partielle mène à des conclusions fausses :
j'avais conclu que cinq variables étaient orphelines en ne regardant que les sources du
dépôt. Quatre d'entre elles sont posées par un onglet qui n'y est pas.

## 1. Le périmètre

**6 onglets actifs, 158 nœuds.** Quatre sont engendrés par `build_dess.py`.

| Onglet | Nœuds | Dans le dépôt ? | Ce qu'il fait |
|---|---|---|---|
| `DESS nuit` | 17 | oui | créneaux 0..11, réserve nocturne, charge en heures creuses |
| `DESS matin` | 15 | oui | créneaux 12..29, trajectoire décroissante |
| `DESS fenetre` | 14 | oui | créneaux 30..33, remplissage en Happy Heures |
| `DESS soir` | 14 | oui | créneaux 34..47, la batterie sert |
| `Mesures et historiques` | 58 | **non** | alimente presque tout le contexte global |
| `Comptage 3ERL (gains)` | 19 | **non** | compte l'injection et les gains, sert `/3erl/gains` |

⚠️ Deux onglets sur six ne sont pas versionnés. Une modification faite dans l'éditeur y
survit, contrairement aux quatre DESS qui sont réécrits à chaque déploiement.

Le flux contient aussi deux onglets **désactivés**, `Ignore AC` et `Winter EDF rouge`.
Ce sont des essais anciens, jamais mis en service. Le contrat est Engie avec Happy
Heures, pas EDF Tempo. Ils ne font pas partie de l'architecture et sont à supprimer.

## 2. Toutes les entrées

### Sources externes

| Source | Ce qu'elle donne | Qui l'appelle | Cadence |
|---|---|---|---|
| `3erl.fr/api.json` | PREP, Bridage, mode dégradé, RTE indispo | **5 onglets** | 15 min, à 5 instants différents |
| `api.forecast.solar` | production prévue, par heure et par jour | Mesures | 1 h et 1 fois par jour |
| Home Assistant, API | lever du soleil, démarrage MPPT d'hier, gain mesuré de la fenêtre | Mesures | 1 h et 1 fois par jour |
| Home Assistant, MQTT | `isno/energie/+`, relecture de l'état retenu | Mesures | au démarrage |

### Sources internes, le GX

| Chemin Victron | Ce qu'il donne | Lu par |
|---|---|---|
| `system /Dc/Battery/Soc` | le niveau de batterie | les 4 DESS, Comptage |
| `system /Ac/Consumption/L1/Power` | la consommation maison | Mesures |
| `system /Ac/Grid/L1/Power` | l'échange réseau, signé | Mesures |
| `settings .../MinimumSocLimit` | le plancher de SOC | les 4 DESS |
| `battery /Info/MaxChargeCurrent` | courant de charge accepté | Mesures |
| `battery /Info/FullChargeRequest` | le BMS réclame une charge complète | Mesures |
| `battery /System/MaxCellVoltage` | cellule la plus haute | Mesures |
| `battery /System/MinCellVoltage` | cellule la plus basse | Mesures |
| `battery /System/NrOfModulesBlockingCharge` | modules bloquant la charge | Mesures |
| `solarcharger /History/Daily/1/Yield` | ce qui a été produit hier | Mesures |
| `vebus /Energy/InverterToAcIn1` | compteur d'injection | Comptage |
| `vebus /Energy/InverterToAcOut` | batterie vers maison | Mesures |
| `vebus /Energy/AcIn1ToAcOut` | réseau vers maison | Mesures |

## 3. Les sorties

| Qui écrit | Où | Quoi |
|---|---|---|
| `DESS nuit/matin/fenetre/soir` | le GX, par MQTT | les 48 créneaux : `TargetSoc`, `Strategy`, `Restrictions`, `AllowGridFeedIn`, `Flags` |
| `Comptage 3ERL` | fichier `gains.json` | les cumuls d'injection |
| `Mesures et historiques` | HA, MQTT retenu | l'état et les mesures |
| les 4 DESS | HA, MQTT retenu | l'état du filet |

**Seuls les quatre onglets DESS écrivent sur le GX**, et ils écrivent des créneaux
disjoints. Aucun conflit d'écriture n'existe aujourd'hui.

⚠️ Le plancher `MinimumSocLimit` est LU du GX et écrit par personne dans Node-RED. Il
vient de la Remote Console. Le redéclarer ailleurs créerait une divergence qui attend.

## 4. Les quatre onglets DESS, en détail

### La chaîne

```
inject (cron)
   │
http request  ──────────►  https://3erl.fr/api.json
   │
change « plage = <nom> »     pose prep, bridage, degrade, rteDown, soc, plageNom
   │
   ├─► (nuit) besoin intégré jusqu'à la reprise     night_need.js
   │
calculer la consigne                                 dess_consignes.js
   │                      ╲
   │                       ╲──►  l'état du filet vers HA      (MQTT retenu)
   │
   ├─► (matin) trajectoire décroissante              morning_path.js
   ├─► (nuit) faut-il charger en heures creuses ?    night_charge.js
   │
écrire les créneaux                                   dess_schedule.js
   │
mqtt out  ──────────────►  le GX, 127.0.0.1:1883
```

Un `keepalive` toutes les 30 secondes accompagne chaque onglet : sans lui, le GX cesse
de publier au bout d'une minute.

### Les plages et leur cadence

| Onglet | Créneaux | Heures couvertes | Tourne aux minutes | Heures d'activité |
|---|---|---|---|---|
| `nuit` | 0..11 | 00h00..06h00 | 1, 16, 31, 46 | 23h, et 0h à 7h |
| `matin` | 12..29 | 06h00..15h00 | 3, 18, 33, 48 | 5h à 15h |
| `fenetre` | 30..33 | 15h00..17h00 | 5, 20, 35, 50 | 13h à 17h |
| `soir` | 34..47 | 17h00..24h00 | 7, 22, 37, 52 | 16h à 23h |

Et un cinquième appelant, hors DESS :

| `Comptage 3ERL` | aucun créneau | toute la journée | 4, 19, 34, 49 | en continu |

Les minutes sont décalées de deux pour que deux onglets n'écrivent jamais ensemble.
Voir la section 7 : ce décalage est la cause d'un défaut mesuré.

### Ce que DESS lit dans chaque créneau

| Champ | Ce qu'il dit |
|---|---|
| `TargetSoc` | le niveau à viser. ⚠️ DESS lit `TargetSoc`, pas `Soc`. Prouvé par mutation. |
| `Strategy` | 0 = viser la cible, 1 = autoconsommation |
| `Restrictions` | 1 = batterie vers réseau interdit, 3 = les deux sens interdits |
| `AllowGridFeedIn` | 1 = la vente est permise, 0 = DESS décide seul |
| `Flags` | 1 = charge rapide |

### Le filet 3ERL

Le seuil se calcule, il ne s'écrit pas :

```
seuil = TARIF_HH / PART_PRODUCTEUR x 1000
      = 0,035 / 0,70 x 1000
      = 50 EUR/MWh
```

En dessous, vendre rapporte moins que le rachat ne coûtera.

| Cas | Décision | La batterie pleine change-t-elle quelque chose ? |
|---|---|---|
| `Bridage` à 1, mode dégradé, RTE indispo | interdit | non |
| prix négatif | interdit, injecter COÛTE | non |
| prix positif sous 50 | arbitrage économique | oui, on vend plutôt que de jeter |
| prix inconnu | on ne vend pas à l'aveugle | oui |

⚠️ Si le seuil n'est pas calculable, on bride. Un filet qui s'ouvre parce qu'il lui
manque une information n'est pas un filet.

### Les cibles, par plage

| Plage | Cible | Stratégie | Pourquoi |
|---|---|---|---|
| `fenetre` | 100 % | cible SOC + charge rapide | le réseau y coûte 0,035, six fois moins qu'en heures creuses |
| `matin` | la place que la fenêtre comblera | cible SOC, décroissante | ne pas racheter en heures pleines une place déjà faite |
| `soir` | le plancher du GX | autoconsommation | la tranche la plus chère, la batterie sert |
| `nuit` | la réserve calculée | selon qu'elle tient ou non | geler si la nuit est trop longue |

## 5. Le contexte global

40 variables. Elles sont le seul lien entre les onglets : il n'y a aucun fil entre eux.

### Qui pose quoi

| Posé par | Variables |
|---|---|
| `Mesures et historiques` | `bmsAcceptedKw`, `bmsBalancing`, `bmsBlockingCharge`, `bmsFullChargeRequest`, `dailyUseKwh`, `forecastFactor`, `hourlyForecastW`, `hourlyForecastByDay`, `hourlyForecastDay`, `hourlyUseKwh`, `loadMeanW`, `loadCoverageMin`, `loadLastW`, `loadSamples`, `solarUsefulStart`, `solarUsefulEnd`, `solarNoUsefulDay`, `solarWeatherShift`, `solarTomorrowKwh`, `windowGainPoints`, `mpptStartHoursYesterday`, `mpptStartSunriseRef`, `sellDay*`, `sellSlot*`, `sellTotal*`, `prepCourant` |
| les 4 DESS | `gelNocturneDecide`, `socToHoldNightMax` |
| un nœud `change` de chaque DESS | `minimumSocFromGx` (lu du GX) |

### À quoi servent les principales

| Variable | À quoi elle sert |
|---|---|
| `minimumSocFromGx` | le plancher. ⚠️ LU DU GX, jamais redéclaré : le redéclarer créerait une divergence qui attend |
| `windowGainPoints` | le gain MESURÉ de la fenêtre, en points de SOC. Sans lui, un calcul théorique sert de repli |
| `bmsFullChargeRequest` | le BMS réclame une charge complète : on ne garde alors aucune place |
| `bmsAcceptedKw` | ce que le BMS accepte, pour dimensionner la fenêtre |
| `loadMeanW` | consommation moyenne glissante sur 30 min, mesurée et non prédite |
| `loadCoverageMin` | minutes réellement mesurées, avant de s'y fier |
| `solarUsefulStart` | l'heure où le solaire prend le relais de la maison, pas celle du lever |
| `solarWeatherShift` | le décalage dû à la météo |
| `hourlyForecastByDay` | la prévision par jour, pour viser le lendemain |
| `socToHoldNightMax` | le maximum vu du seuil nocturne, pour qu'il ne redescende pas |
| `prepCourant` | le prix du moment, pour valoriser la vente en continu |
| `sellSlotPrep` | le prix FIGÉ du créneau de 15 min, pour valoriser au bon prix |

### ⚠️ Une seule vraie orpheline

`sunriseHoursFromHa` est lue par les quatre onglets DESS, et **posée par personne**.

L'onglet Mesures a bien un nœud « lever du soleil, à 00h20 » qui interroge
`sensor.sun_next_rising`, mais le résultat ne va pas dans cette variable.

Conséquence : `dess_consignes.js` utilise son repli partout où elle intervient.

## 6. Les paramètres

Aucune valeur du domaine n'est écrite dans le code. 26 paramètres déclarés sur chaque
onglet DESS, lus par `env.get`.

| Paramètre | Valeur | Ce qu'il décrit |
|---|---|---|
| `CAPA_UTILE_KWH` | 10,13 | capacité utile mesurée du pack |
| `P_CHARGE_MAX_KW` | 5,0 | ce que la BATTERIE accepte, repli si le BMS ne dit rien |
| `P_CHARGEUR_RESEAU_KW` | 3,55 | ce que le chargeur tire du RESEAU, 70 A sous 50,7 V |
| `RENDEMENT_FENETRE` | 0,75 | la pointe n'est pas tenue jusqu'au bout |
| `P_RESEAU_MAX_KW` | 6,0 | ce que le compteur laisse entrer |
| `P_PV_CRETE_KW` | 4,25 | puissance crête des panneaux |
| `FENETRE_DEBUT_H` / `FIN_H` | 15 / 17 | les Happy Heures du contrat Engie |
| `FIN_HEURES_CREUSES_H` | 6 | au-delà, le réseau passe en heures pleines |
| `TARIF_HH` | 0,03674 | prix du kWh pendant les Happy Heures, grille d'août 2026 |
| `PART_PRODUCTEUR` | 0,70 | part du PREP que 3ERL reverse |
| `SOC_PLEINE_PCT` | 100 | la vente ne s'ouvre qu'une fois le taper fini |
| `CONSO_FENETRE_MIN` | 30 | fenêtre glissante de la consommation mesurée |
| `CONSO_PAS_S` | 20 | un point gardé toutes les N secondes |
| `CONSO_COUVERTURE_MIN_MIN` | 10 | minutes mesurées avant de s'y fier |
| `CONSO_FACTEUR_MIN` / `MAX` | 0,8 / 1,25 | bornes du facteur de consommation |
| `VENTE_ECART_MAX_H` | 0,25 | au-delà, on n'intègre pas : Node-RED a redémarré |
| `CHARGE_NOCTURNE_ACTIVE` | true | la charge en heures creuses agit |
| `CPI_SEUIL_W` | 10 | seuil du CPI Dold IL5881 |
| `TENSION_NOMINALE_V` | 48 | tension nominale du pack |
| `EQUILIBRAGE_CELL_V` | 3,450 | seuil Pylontech d'équilibrage |
| `CONTRAT_ACTIF`, `ECHECS_AVANT_BRIDAGE`, `PORTAL_ID` | | contrat, tolérance, identifiant du portail |

Deux valeurs ne sont PAS déclarées ici, volontairement :

- le **plancher de SOC** vient du GX. Le redéclarer créerait une divergence.
- le **PREP** vient de 3ERL à chaque appel. Il n'est jamais reconstruit depuis le spot.

## 7. Les défauts connus, mesurés le 14 octobre 2026

### a. Le filet réagit jusqu'à 18 minutes trop tard

```
14:00    3ERL calcule le prix de 14h00-14h15 : 15,63 EUR/MWh
14:01    l'API renvoie encore 273,83, l'ancienne valeur
14:03    l'onglet « matin » interroge, lit 273,83, écrit AllowGridFeedIn = 1
~14:05   l'API bascule sur 15,63
14:18    l'onglet « matin » interroge, lit 15,63, écrit AllowGridFeedIn = 0
14:18:56 la vente s'arrête, confirmé par relevé MQTT
```

**LA CAUSE EXACTE, et elle est documentée par 3ERL.** Le `Commentaires` de l'API
renvoie vers `api_lisezmoi.json`, qui dit :

> « L'API est mise à jour aux minutes **3, 18, 33, 48** et quelques secondes. Si nous
> n'avons pas pu obtenir les données de RTE, nous relançons un appel chaque minute.
> Inutile d'appeler notre API dans les 18 minutes qui suivent Heure_Update. »

Nos minutes d'interrogation, comparées à celles-là :

| Onglet | Interroge aux minutes | Écart | Conséquence |
|---|---|---|---|
| `nuit` | 1, 16, 31, 46 | **2 min AVANT** | lit TOUJOURS le prix du quart d'heure précédent |
| `matin` | 3, 18, 33, 48 | **PILE DESSUS** | course perdue, « et quelques secondes » |
| `fenetre` | 5, 20, 35, 50 | +2 min | correct |
| `soir` | 7, 22, 37, 52 | +4 min | correct |
| `Comptage 3ERL` | 4, 19, 34, 49 | +1 min | limite |

**Deux onglets sur quatre lisent systématiquement un prix périmé d'un quart d'heure.**
Et c'est l'onglet `matin` qui possédait le créneau en cours le 14 octobre à 14h.

J'avais choisi ces minutes pour décaler les onglets entre eux, sans jamais lire les
règles d'usage de l'API. Les minutes 1, 3, 5, 7 ont été posées par symétrie, pas par
mesure.

Ce qu'il en a coûté, PREP à 15,63 :

```
vendre ce kWh              0,0109 EUR/kWh   (15,63 x 0,70 / 1000)
le stocker pour le soir    0,1764 EUR/kWh   (0,2448 moins 0,0684 d'usure)
écart                      0,1655 EUR/kWh
soit, sur l'heure          0,41 EUR
```

Et à 14h15 le PREP est passé à **-4,34**, négatif. Injecter coûte alors, et 3ERL déduit
cette énergie de la valeur des périodes positives.

### b. Une panne de 3ERL fige toute la planification

```
nœuds catch dans le flux DESS : 0
```

Le nœud `http request` est en tête de chaîne. Si `3erl.fr` est injoignable, il lève une
erreur et ne transmet rien : aucune cible n'est écrite.

Or les cibles ne dépendent pas de 3ERL. Elles dépendent du BMS, de la prévision, de la
consommation mesurée et du SOC. Elles sont prises en otage par une source dont elles
n'ont pas besoin.

Si l'API répond mal, en revanche, c'est bien géré : essai fait, le filet rend
« prix inconnu » et bride, et les cibles se calculent.

### c. `sunriseHoursFromHa` lue et jamais posée

Voir section 5.

### d. Couper la vente ne crée pas de place

Avec une cible à 35 % et la batterie à 36 %, rien n'absorbe le surplus solaire. Fermer
`AllowGridFeedIn` ne fait qu'écrêter la production. Le kWh ne part plus au réseau, mais
il n'entre pas non plus dans la batterie.

## 8. Comment déployer

```bash
cd ~/projects/3erl-injection
python3 installation.py            # la déclaration de l'installation est complète
node --test test-*.js              # les essais d'abord
python3 build_dess.py              # engendre flow-dess.json
python3 build_flow.py              # engendre flow-3erl.json (Comptage 3ERL)
python3 build_mesures.py           # engendre flow-mesures.json (Mesures et historiques)
python3 tools/check_contexte.py    # cohérence du contexte, sur le flux complet
```

⚠️ Depuis le 2026-11-29, les huit onglets sont engendrés par le dépôt. Avant, « Mesures
et historiques » et « Comptage 3ERL » n'existaient que sur le GX, et la table du
périmètre plus haut le dit encore : elle décrit l'état du 14 octobre.

⚠️ `check_contexte.py` ne regarde que les sources du dépôt. Il signale 19 variables
« posées nulle part » dont 18 le sont par l'onglet Mesures. Il faudrait qu'il lise aussi
le flux déployé, sinon il crie au loup et on cesse de l'écouter.

Déploiement vers Node-RED, puis vérification sur le flux réellement déployé, jamais sur
la source seule.

# 9. L'architecture proposée

Les défauts de la section 7 ne sont pas quatre bogues indépendants. Ils viennent tous
d'un même choix : **chaque onglet est autonome, de la source jusqu'à l'écriture**.

Un onglet appelle l'API, décide, et écrit. Quatre onglets font donc quatre appels, à
quatre instants, et écrivent chacun de leur côté. Rien ne garantit qu'ils voient la même
chose, ni qu'ils ne se contredisent pas.

## 9.1 Les trois principes

**Un champ, un seul écrivain.** Deux écrivains sur la même valeur, c'est une divergence
qui attend, et le dernier arrivé gagne au hasard de l'ordonnancement.

**Une décision ne dépend que de ses sources.** La cible de batterie n'a pas besoin du
prix. Elle ne doit pas s'arrêter quand le prix manque.

**Une décision périmée vaut une décision absente.** Un prix vieux de deux heures n'est
pas un prix. Le refus sûr prend alors le relais.

## 9.2 Le schéma

```
   LES SOURCES                        LES DÉCIDEURS                    L'ÉCRIVAIN
   ───────────                        ─────────────                    ──────────

   3ERL  ──────────────────────►  ┌──────────────────┐
   prix, bridage, dégradé, RTE    │  DÉCISION PRIX   │
                                  │  vendre ou non   │──┐
                                  │  + horodatage    │  │
                                  └──────────────────┘  │
                                                        │
   Victron batterie  ─────────►   ┌──────────────────┐  │
   SOC, BMS, cellules             │ DÉCISION BATTERIE│  │
   Forecast.Solar  ───────────►   │  où doit être    │──┤
   prévision par heure            │  la batterie     │  │
   Mesures  ──────────────────►   │  + horodatage    │  │
   conso glissante, profil        └──────────────────┘  │
   GX settings  ──────────────►                         │
   plancher de SOC                                      ▼
                                              ┌────────────────────┐
                                              ┌────────────────────┐
                                              │   ÉTAT PARTAGÉ     │
                                              │ la dernière        │
                                              │ décision de chacun │
                                              │ avec son âge       │
                                              └─────────┬──────────┘
                                                        │
                                                        ▼
                                              ┌────────────────────┐
                                              │  UN SEUL ÉCRIVAIN  │
                                              │  fusionne, vérifie │
                                              │  l'âge, écrit      │
                                              └─────────┬──────────┘
                                                        │
                                                        ▼
                                                      le GX
```

## 9.3 Les décideurs

Chacun lit ses propres sources, à sa propre cadence, et ne produit **qu'une décision**.
Aucun n'écrit vers le GX.

| Décideur | Sources | Cadence | Produit |
|---|---|---|---|
| **prix** | 3ERL seul | toutes les 2 à 5 min | `vendre: oui/non`, la raison, l'horodatage |
| **batterie** | BMS, prévision, mesures, SOC, plancher | par plage, comme aujourd'hui | `TargetSoc` par créneau, `Strategy`, `Restrictions`, `Flags`, l'horodatage |

Le décideur « prix » peut tourner vite : il ne fait qu'un appel HTTP et une comparaison.
C'est ce qui corrige le défaut 7.a.

Le décideur « batterie » ne touche plus à 3ERL. C'est ce qui corrige le défaut 7.b : une
panne de 3ERL ne l'empêche plus de produire sa décision.

## 9.4 L'écrivain unique

Un seul nœud écrit vers le GX. Il est déclenché par n'importe quelle décision nouvelle,
et il lit l'état partagé.

```
    pour chacun des 48 créneaux :

      TargetSoc, Strategy,     ←  décision batterie
      Restrictions, Flags         si elle a moins de PEREMPTION_CIBLE_MIN

      AllowGridFeedIn          ←  décision prix
                                  si elle a moins de PEREMPTION_PRIX_MIN
                                  sinon : 0, refus sûr
```

Les champs ne se recouvrent pas, donc aucune contradiction n'est possible. Ce n'est plus
une discipline à respecter, c'est une propriété de la structure.

## 9.5 La péremption

| Décision | Péremption | Ce qui se passe au-delà | Pourquoi ce délai |
|---|---|---|---|
| prix | `PEREMPTION_PRIX_MIN` | `AllowGridFeedIn = 0`, on ne vend pas | le prix change tous les quarts d'heure |
| batterie | `PEREMPTION_CIBLE_MIN` | on garde la dernière et on le signale | la cible bouge avec la saison |

Ces trois délais sont des paramètres déclarés, pas des nombres dans le code.

⚠️ La péremption du prix est ce qui rend l'architecture sûre. Sans elle, une API morte
laisserait l'écrivain réutiliser indéfiniment un vieux « vendre : oui ».

## 9.6 Pas de conflit d'écriture à démêler

Seuls les quatre onglets DESS écrivent sur le GX, et sur des créneaux disjoints. Passer
à un écrivain unique ne demande donc de reprendre personne d'autre.

⚠️ Les deux onglets désactivés contiennent chacun une sortie Victron, dont un
`victron-output-ess` sur `MinimumSocLimit`. Les réactiver sans les reprendre mettrait un
second écrivain sur le plancher que les quatre DESS lisent. Ils sont à supprimer, pas à
laisser dormir : il suffit d'un clic pour les armer, et rien ne rappelle ce qu'ils
feraient.

## 9.7 Ce que ça corrige

| Défaut | Corrigé par |
|---|---|
| 7.a, le filet réagit trop tard | le décideur prix tourne toutes les 2 à 5 min, indépendamment des plages |
| 7.b, une panne de 3ERL fige tout | le décideur batterie ne lit plus 3ERL |
| 7.c, `sunriseHoursFromHa` orpheline | indépendant, à corriger dans l'onglet Mesures |
| 7.d, couper la vente ne crée pas de place | le décideur batterie peut relever la cible quand le prix est bas et que la batterie peut absorber |

Le défaut 7.d mérite une note. Aujourd'hui, le filet et la cible sont calculés dans la
même fonction, mais ils ne se parlent pas : le filet ferme la vente sans que la cible
bouge. En séparant les décideurs, il faut **explicitement** passer la décision de prix au
décideur batterie, pour qu'il puisse relever la cible.

C'est le seul endroit où les deux décisions se rencontrent, et il doit être nommé :

```
   prix sous le seuil  ET  la batterie peut encore absorber
      ──►  viser plus haut, le solaire vaut plus stocké que vendu
```

Et le calcul qui le justifie, avec les valeurs du 14 octobre :

```
vendre à PREP 15,63      0,0109 EUR/kWh
stocker pour le soir     0,1764 EUR/kWh
```

⚠️ Ce calcul bascule exactement au seuil de 50 EUR/MWh, le même que celui du filet. Ce
n'est pas une coïncidence : les deux comparent la vente au rachat. Un seul seuil, donc,
pas deux.

## 9.8 Les appels à 3ERL

Aujourd'hui, **cinq onglets** appellent `3erl.fr/api.json` toutes les 15 minutes, à cinq
instants différents, soit 480 appels par jour.

Avec un décideur unique à 5 minutes : 288 appels par jour, tous avec la même valeur.
À 2 minutes : 720, mais une seule source de vérité.

⚠️ 3ERL dit : « Inutile d'appeler notre API dans les 18 minutes qui suivent
Heure_Update. » Appeler plus souvent ne sert donc à rien, SAUF pour rattraper un retard
de publication, qui arrive quand RTE tarde.

La bonne stratégie n'est donc pas une cadence rapide, mais :

1. interroger à partir de la minute **5** (après 3, 18, 33, 48 « et quelques secondes »)
2. si `Heure_Update` n'a pas changé, réessayer **chaque minute** jusqu'à ce qu'il change
3. puis se taire pendant 13 minutes

C'est exactement ce que 3ERL fait avec RTE de son côté.

## 9.9 Comment y aller

L'architecture actuelle marche, et elle a été éprouvée. La remplacer d'un bloc serait
risqué. Un ordre possible, du plus sûr au plus large :

1. **Mesurer d'abord.** Vérifier le délai de publication de 3ERL sur plusieurs quarts
   d'heure, et lire les limites d'appel de l'API.
2. **Sortir le décideur prix.** Un onglet qui ne fait que lire 3ERL et poser une décision
   dans le contexte, avec son horodatage. Il n'écrit rien sur le GX.
3. **Faire écrire `AllowGridFeedIn` par lui seul**, sur les 48 créneaux, et retirer ce
   champ des quatre onglets DESS. C'est le changement qui corrige le défaut mesuré.
4. **Ajouter le contrôle** qui refuse si un onglet DESS écrit `AllowGridFeedIn`, et
   vérifier qu'il sait échouer.
5. **Couper 3ERL des onglets DESS**, ce qui corrige le défaut 7.b.
6. **Unifier l'écriture** vers un écrivain unique, en dernier.

Chaque étape laisse le système en état de marche, et chacune se vérifie sur le flux
déployé, pas sur la source.
