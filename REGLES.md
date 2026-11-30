# Règles de pilotage de l'installation, et ce qui les fonde

Établi le 2026-10-06, après le raccordement 3ERL (CAE validée la veille).

Toutes les valeurs de ce document sont **mesurées ou déclarées**, jamais estimées.
Les quatre fois où j'ai estimé, Olivier a dû me corriger : les phases du chargeur
qui ne valent pas pour du lithium, l'abonnement oublié, l'usure comptée d'un seul
côté, et un prix de vente trois fois trop haut. D'où cette règle de méthode :
**si un nombre n'a pas de source, il est faux.**

## Les grandeurs, et d'où elles viennent

| Grandeur | Valeur | Source |
|---|---|---|
| Tarif heures pleines | 0,2448 €/kWh | `input_number.tarif_engie_hp` |
| Tarif heures creuses | 0,1998 | `input_number.tarif_engie_hc` |
| Tarif Happy Heures | 0,035 | `input_number.tarif_engie_hh` |
| Plages | HC 00h-06h, HH 15h-17h, HP le reste | `sensor.tranche_tarifaire_actuelle` |
| Part producteur 3ERL | 0,70 du PREP positif | documentation 3ERL |
| Prix de vente réel | 0,07 à 0,08 €/kWh en moyenne annuelle | documentation 3ERL |
| Capacité utile | 10,13 kWh | `sensor.batterie_capacite_utile_aujourdhui` |
| Plancher de décharge | 20 % | `MinimumSocLimit` du GX |
| Puissance de charge | 3,7 kW (70 A × 53 V) | limite de l'onduleur, relevée |
| Rendement aller-retour | 0,90 | `SystemEfficiency` du GX |
| Consommation nocturne | 0,62 kW | historique HA, hiver 2025-2026 |
| Production | 974 kWh/kWc, soit 4 139 kWh/an | compteur MPPT, 978 jours |

⚠️ **Le PREP instantané n'est pas une moyenne.** 203 €/MWh un matin d'octobre à
10h30 ne vaut pas pour l'année. La moyenne documentée donne 0,075 €/kWh de vente.

⚠️ **L'abonnement est hors de portée.** 171 € sur 255 € de facture complète, soit
67 %. Seuls les 84 € de consommation sont optimisables.

## Les quatre règles

### 1. La batterie sert là où le réseau est cher

| Tranche | Prix | La batterie doit-elle servir ? |
|---|---|---|
| heures pleines | 0,2448 | oui, en priorité |
| heures creuses | 0,1998 | oui, si elle a de la réserve |
| Happy Heures | 0,035 | **jamais**, le réseau est six fois moins cher |

### 2. Viser 100 % à 17h, donc 27 % à 15h

La fenêtre de 15h à 17h passe `3,7 kW × 2 h = 7,4 kWh`, soit 73 % de la batterie.
Pour finir à 100 %, il faut donc partir de **27 %**.

Mesuré : en été la batterie est à 70 % à 15h, donc **59 % de la fenêtre est
perdue**. En hiver elle encaisse 5,1 kWh sur les 7,4 possibles, donc elle sert.
C'est ce qui justifie les deux périodes qu'Olivier distinguait d'instinct.

### 3. Vendre ou stocker, selon la place restante

Le seuil se calcule depuis les deux contrats, il ne s'écrit pas :

```
fenêtre encore libre : seuil = TARIF_HH / PART_3ERL           = 50 €/MWh
fenêtre saturée      : seuil = TARIF_HP × RENDEMENT / PART    = 315 €/MWh
```

Le second n'arrive jamais : au-delà de la fenêtre, on stocke toujours.

### 4. Réserver la batterie si elle ne tient pas jusqu'au lever

**La règle que cherchait Olivier.** À chaque relevé :

```
lever_prévu = heure de bascule du chargeur vers « il produit », la veille
durée       = lever_prévu − maintenant
besoin      = durée × consommation_nocturne
disponible  = (SOC − plancher) / 100 × capacité_utile

si disponible < besoin  →  réserver, acheter en heures creuses
sinon                   →  la laisser servir
```

**Pourquoi** : le système est myope. Il puise sans se demander s'il finira la nuit,
et le manque se paie en heures pleines le matin au lieu d'avoir été acheté en
heures creuses. Olivier : « même l'été on consomme de la batterie alors qu'on ne
sait pas qu'on ne va pas finir la nuit sur batterie ». Le défaut n'est pas saisonnier.

Seuils que cela produit, sans qu'aucun soit écrit :

| Lever de la veille | SOC minimal à minuit |
|---|---|
| 06h00, juin | 57 % |
| 07h43, octobre | 67 % |
| 09h00, décembre | 75 % |

**Aucune date, aucune saison, aucune météo.** Le seuil se déplace tout seul, et il
montera quand la batterie vieillira, puisque sa capacité utile baissera.

## L'indicateur qui rend tout cela possible

`solarcharger/273/State` sur le GX, ou `sensor.mptt_maison_state` dans HA.

Le CPI Dold IL5881 s'alimente dès **10 V côté panneaux** et commande la borne H du
Remote on/off du chargeur. Donc l'état du chargeur marque le **vrai** début et la
**vraie** fin de production, météo et ombrage compris. Bascules relevées : 07h39 à
19h44 fin septembre, 07h45 à 19h42 début octobre, à la minute.

C'est bien meilleur qu'un calcul astronomique, qui donnait 10,5 h de jour en
octobre quand la mesure en donne 12.

⚠️ `TimeInFloat` du chargeur vaut toujours 0 et ne prouve RIEN : la batterie est au
lithium, DVCC désactive l'algorithme interne, et l'état est `252 External control`.
Les phases Bulk, Absorption et Float ne s'appliquent pas.

## Ce que chaque règle rapporte

| Règle | Gain annuel | Nature |
|---|---|---|
| Bridage levé (fait le 06/10) | 47 € | revenu 3ERL, 630 kWh qui étaient perdus |
| Fenêtre saturée en été (règle 2) | ~60 € | revenu moins rachat |
| Réserve nocturne (règle 4) | ~13 € | économie HC contre HP |

Soit de l'ordre de **120 €**, pour 84 € de consommation facturée. Le revenu 3ERL
couvrirait 47 % de la facture complète.

⚠️ Ce n'est pas une baisse de facture : la consommation **augmente** (on rachète en
Happy Heures) et un revenu la dépasse.

## Dynamic ESS en mode 4, l'architecture retenue

`Mode = 4` est le mode Node-RED : c'est le flux qui ecrit le planning, et DESS
l'execute. La documentation Victron precise que le mode 4 et le mode 1, ou VRM
calcule, **ne doivent jamais tourner ensemble** : ils se contrediraient, et le mode
est ce qui les separe.

Le planning compte **48 creneaux de 30 minutes**, indices 0 a 47, a partir de minuit
local. Six champs par creneau : `Start` en Unix UTC, `Duration` en secondes, `Soc`
vise a la FIN du creneau, `Strategy`, `Restrictions`, `AllowGridFeedIn`.

Les quatre plages ne se chevauchent pas, donc **quatre onglets separes** les ecrivent
sans se coordonner :

| Onglet | Plage | Creneaux | Consigne |
|---|---|---|---|
| DESS nuit | 00h-06h | 0 a 11 | gele le SOC si elle ne tient pas jusqu'au lever |
| DESS matin | 06h-15h | 12 a 29 | vise la place que la fenetre comblera |
| DESS fenetre | 15h-17h | 30 a 33 | 100 %, le reseau y est le moins cher |
| DESS soir | 17h-00h | 34 a 47 | autoconsommation, tranche la plus chere |

### ⚠️ LA BATTERIE NE PART JAMAIS VERS LE RÉSEAU. C'est interdit à vie.

Règle posée par Olivier le 2026-10-13, confirmée le 2026-10-15 : « la batterie c'est
définitif, c'est interdit à vie ». Ce n'est pas un réglage, ni un état qui pourrait
changer selon le prix, la saison ou le PREP du jour. Il n'y a pas de cas où on
rediscute.

Le chiffre qui la fonde : vendre un kWh de batterie rapporte 0,0336 et coûte 1,47
d'usure amortie, contre 0,64 pour le même kWh pris au réseau. Chaque cycle vendu est
perdu deux fois, à l'achat et à la revente.

**Comment elle est tenue, et pas seulement écrite.** Les quatre règles mettent bien
`RESTRICTION.batteryToGrid` dans leurs six consignes. Mais c'était une discipline, pas
une garantie : `dess_schedule.js` écrivait `consigne.restrictions` tel quel, donc une
consigne future qui aurait oublié le bit, ou qui l'aurait laissé `undefined`, ouvrait la
batterie sans que rien ne le dise.

Depuis le 2026-10-15, le bit est **forcé au seul endroit qui écrit**, par un OU binaire :
`0` devient `1`, `2` devient `3`, et `1` et `3` ne bougent pas. Aucune consigne ne peut
desserrer cela, et le verrou prévient quand il a dû corriger, pour que la règle fautive
ne reste pas cachée.

Douze essais l'éprouvent sur les 48 créneaux, avec des consignes à 0, 2, absente, nulle,
illisible et négative. Quatre mutations vérifiées :

| Mutation | Résultat attendu |
|---|---|
| retirer l'**appel** du verrou | rouge |
| `|` devient `&` | rouge |
| le verrou corrige en silence | rouge |
| une règle oublie le bit | les essais de la règle rougissent, le planning reste sûr |

⚠️ **Le bit réseau vers batterie, lui, reste ce que la règle décide** : le verrou ne
ferme pas tout, sinon il casserait la charge du matin.

### Le filet de securite 3ERL est DANS les consignes

⚠️ Sans lui, DESS autoriserait l'injection meme quand 3ERL demande de brider. Or
**injecter a prix negatif est DEDUIT** par 3ERL de la valeur injectee en periode de
prix positifs : le bridage protege un revenu, et il est reglementaire quand RTE est
indisponible.

### L'exception « batterie pleine », posee par Olivier

> « batterie pleine, on a le droit de vendre »

Elle ne se deduit d'aucune autre regle, et elle a ete **perdue deux fois le meme jour**
en reconstruisant la logique pour DESS. Elle est donc nommee, commentee dans le code,
et portee par dix essais.

⚠️ **Trois niveaux, a ne pas confondre.** Erreur commise le 2026-10-06 et relevee par
Olivier : « ton mqtt doit brider ».

| Cas | Batterie pleine | Batterie avec de la place |
|---|---|---|
| 3ERL bride, degrade, RTE indisponible | **jamais** | **jamais** |
| **PREP negatif ou nul** | **jamais** | **jamais** |
| PREP positif sous le seuil | on vend | on garde |
| prix inconnu | on vend | on garde |

Un prix **negatif** n'est pas un mauvais arbitrage, c'est une perte seche : 3ERL
**deduit** cette energie de la valeur injectee en periode de prix positifs. Jeter le
surplus coute zero, l'injecter coute de l'argent. La batterie pleine n'y change donc
rien. `decide.js` portait deja cette distinction, avec un `prep > 0` dans sa condition,
et elle avait ete perdue en passant a DESS.

Un prix **positif sous le seuil** est un vrai arbitrage : vendre rapporte moins que le
rachat ne coutera. Mais si la batterie est pleine, l'alternative n'est plus de stocker,
c'est de JETER. L'arbitrage ne tient plus, et on vend.

⚠️ **Et si le seuil n'est pas calculable, on bride.** Un parametre absent rendait le
seuil `NaN`, et toute comparaison avec `NaN` etant fausse, l'injection restait
autorisee. Un filet qui s'ouvre parce qu'il lui manque une information n'est pas un
filet. Deux essais le verifient.

### PREN et PREP : le PREP est minore

Observation d'Olivier, confirmee par la documentation RTE : le PREN, prix des ecarts
negatifs, et le PREP, celui des ecarts positifs, encadrent le prix spot et se suivent,
mais **le PREP est systematiquement plus bas**. L'ecart vient du coefficient **k**,
que RTE fixe trois mois a l'avance et **qui change chaque mois** : il faut donc le
recuperer regulierement si l'on veut prevoir le PREP.

Consequence pratique : on utilise le PREP **tel que 3ERL le publie**, sans le
reconstruire depuis le spot. Le seuil de decision etant a 50 EUR/MWh et le PREP
oscillant entre 50 et 200, une approximation ne suffirait pas.

### Les prix spot, pour la prevision

`api.energy-charts.info/price?bzn=FR` repond sans jeton, en pas de 15 minutes, et
donne les prix **du lendemain** des leur publication. Verifie le 2026-10-06 : 96
points sur 24 h, dont 35 dans le futur.

Correlation mesuree ce jour : spot moyen du 05/10 a 169,8 EUR/MWh contre un `PRD4`
de 161,36, soit **5 % d'ecart**. La documentation RTE le confirme : « le PRE oscille
autour du prix spot, mais peut diverger considerablement en periode de tension ».

Cela ouvre la prevision du prix de vente, donc une vraie planification. A faire apres
avoir mesure la decote reelle sur plusieurs semaines, avec les PREP que le flux
enregistre deja.

⚠️ Mesure du 2026-10-06 : le PREP est passe de **203,65 a 10h30** a **157,18 a 15h**
puis **56,78 a 15h28**. Le seuil de 50 n'est donc pas theorique.

## Persistance : MQTT retenu, et decouverte par Home Assistant

Les historiques, consommation moyenne, biais de prevision et fenetre solaire, vivaient
dans le contexte MEMOIRE de Node-RED : un redemarrage du GX et tout repartait de zero,
donc plus aucune decision pendant une a deux semaines.

Le drapeau **`retain`** de MQTT regle cela sans rien ajouter : le courtier garde la
derniere valeur, et la renvoie a qui s'abonne. Node-RED se reabonne a ses propres sujets
au demarrage et retrouve son etat.

Le courtier est **`core-mosquitto`**, l'extension de Home Assistant, sur
`<adresse de Home Assistant>:1883`. Verifie le 2026-10-06 : le GX, sur le VLAN 20, l'atteint bien
(requete HTTP vers HA en 8123, code 200), et le compte `olivier` y est accepte, les
connexions anonymes etant refusees.

Les entites sont creees par **decouverte automatique** : on publie une description sur
`homeassistant/sensor/isno_<nom>/config`, et HA cree l'entite seul. Rien a declarer a la
main, donc rien qui diverge entre ce que le code publie et ce que HA attend. Le patron
suit celui des tarifs Engie deja en place : des valeurs nommees, visibles dans
l'interface, historisees par le recorder.

⚠️ **`Number(null)` vaut ZERO, pas NaN.** Rencontre DEUX FOIS le meme jour : une
prevision absente devenait « zero kWh attendu », donc un deficit maximal et un achat
au reseau ; une valeur absente devenait « 0 » dans HA, soit une consommation nulle. Le
test porte sur la valeur BRUTE, avant la conversion, jamais apres.

## Regle 5 : charger en heures creuses, ou non

Posee le 2026-10-06. Elle vit dans l'onglet **DESS nuit**, pas dans un cinquieme onglet :
elle ecrit les memes creneaux que la reserve nocturne, donc les separer obligerait les
deux a se coordonner, ce que l'architecture evite partout ailleurs.

```
deficit = consommation mesuree - (prevision x facteur de biais)
manque  = deficit - ce que la fenetre apporte - ce que la batterie contient deja
si manque > 0  ->  charger en heures creuses, juste ce qui manque
```

⚠️ **Elle est INACTIVE** (`CHARGE_NOCTURNE_ACTIVE = false`) tant que le facteur de biais
n'est pas etabli, soit six jours de mesures. Elle calcule et publie sans rien changer.

Avec 12,36 kWh/jour mesures et **6,38 kWh** de fenetre Happy Heures (63 points mesures,
et non les 7,1 kWh que le calcul theorique annoncait), elle ne se declenchera qu'en plein
hiver ou apres plusieurs jours gris. Le contrat couvre presque tous les cas.

### D'ou vient l'heure de reprise du solaire : trois sources, dans cet ordre

Ordre corrige par Olivier le 2026-10-06, apres plusieurs allers-retours. Il le disait
depuis le debut : **prendre la veille du CPI comme estimation.**

| Rang | Source | Nature |
|---|---|---|
| 1 | profil horaire previsionnel | repond a « a quelle heure DEMAIN la production depassera la maison » |
| 2 | **demarrage du MPPT, CORRIGE DE LA DERIVE** | mesure du CPI + mouvement du soleil |
| 3 | lever de `sun.sun` (Home Assistant) | dernier recours : ignore le ciel |

### La combinaison, et pourquoi elle vaut mieux que chaque source seule

Idee d'Olivier : « tu peux combiner l'heure cpi lever/coucher avec le nombre de minutes
en plus moins par jour ». Elle repare le seul defaut qui reléguait la mesure au rang 2.

```
estimation = demarrage mesure + (lever d aujourd hui - lever au jour de la mesure)
```

La MESURE porte la meteo, l'ombrage et l'orientation du site. L'ASTRONOMIE porte le
mouvement du soleil. **Aucune des deux ne sait faire les deux**, et leur somme fait les
deux. On garde donc, avec chaque mesure, le lever du jour ou elle a ete faite.

La derive n'est pas negligeable :

| Periode | Derive du lever |
|---|---|
| equinoxe de mars | **-2,1 min/jour** |
| solstice de juin | +0,2 |
| octobre | **+1,5 min/jour** |
| solstice de decembre | +0,5 |

Dix minutes s'accumulent en une semaine d'octobre. Sans correction, une mesure vieille
de quelques jours, apres un week-end couvert par exemple, derive sans que rien ne le
signale.

⚠️ Sans lever de reference, la derive vaut ZERO et la mesure brute sert telle quelle :
mieux vaut aucune correction qu'une correction fausse.

**Le CPI s'alimente des que les panneaux franchissent 10 V** et commande la borne H du
MPPT. L'heure de ce demarrage est donc un releve, pas un modele. Mesure sur cinq jours :

| Jour | Demarrage reel | Lever astronomique | Ecart |
|---|---|---|---|
| 03/10, degage | **7h39** | 7h51 | -12 min |
| 04/10, couvert | **8h07** | 7h53 | +14 min |

Ces **28 minutes d'amplitude** sont de la meteo, et l'astronomie ne les voit pas. L'ecart
moyen du calcul astronomique n'est que de +3 minutes, donc il n'est pas « faux » : il est
simplement AVEUGLE a ce qui fait justement varier le demarrage.

⚠️ **Le lever ne se recalcule pas chez nous.** `sun.sun` le connait, et les automations
du CPI s'en servent deja. Un calcul maison en aurait fait une deuxieme definition de la
meme verite, ce que CLAUDE.md interdit. Le fichier `sunrise.js`, soixante lignes
d'algorithme NOAA, a ete supprime.

### Le debut de production utile, mesure et non declare

Le profil HORAIRE de Forecast.Solar donne les watts attendus heure par heure. On y lit
l'heure ou la production depasse la consommation mesuree. Mesure du 2026-10-06 :

| Jour | Lever | Production utile | Retard |
|---|---|---|---|
| 6 octobre, beau | 7h56 | 9h00 | 1,07 h |
| 7 octobre, pluie | 7h58 | **11h00** | **3,03 h** |

Une constante d'une heure se trompait de deux heures d'un jour a l'autre, et davantage
en hiver ou le soleil reste bas. Ce calcul prend la SAISON, la METEO et l'ORIENTATION
ensemble, sans rien declarer.

Effet sur la reserve nocturne, batterie a 80 % a minuit :

| Modele | Seuil | Decision |
|---|---|---|
| constante d'une heure | 74,6 % | la batterie sert |
| fenetre mesuree, utile a 11h | **87,2 %** | **gel** |
| journee sans apport utile | 100 % | gel |

## Le besoin nocturne : une INTEGRATION, pas une multiplication

Releve par Olivier le 2026-10-06, en deux temps : « combien tu estimes la production du
matin ? » puis « tu utilises une valeur fixe c'est interdit et pas viable ».

L'ancien modele cherchait une heure pivot et multipliait : `besoin = heures x constante`.
Deux defauts.

**1. Le solaire REDUIT la decharge avant de la couvrir.** A 8h du matin il donne 97 W
pour 456 consommes : la batterie n'en fournit que 359, pas 456.

**2. La consommation n'est pas une constante.** Mesure sur 335 heures :

| Heure | Mesure |
|---|---|
| minuit | 533 W |
| 5h | **362 W** |
| 13h | 692 W |
| 20h | **773 W** |

La nuit (0h a 6h) vaut **432 W**, quand le parametre declare valait 620. Une
surestimation de 43 % : tous les seuils de reserve etaient trop hauts.

On integre donc :

```
besoin = somme sur chaque heure de max(0, consommation mesuree - production prevue)
```

Resultat sur la nuit du 6 au 7 octobre : **3,94 kWh** contre 6,2 par l'ancien modele,
soit **57 % d'ecart**.

Plus d'heure pivot, plus de seuil a choisir, plus de « retard de production » a declarer.

## Ce qui se declare, ce qui se mesure, ce qui se derive

⚠️ **Regle posee par Olivier** : « ni aucune autre valeur en watt etc, seules les valeurs
de l'installation peuvent l'etre ».

| | Critere | Exemples |
|---|---|---|
| **se DECLARE** | decrit le materiel ou un contrat signe | capacite 10,13 kWh, charge 3,55 kW, compteur 6 kW, crete 4,25 kWc, horaires et prix Engie, part 3ERL, seuil du CPI |
| **se MESURE** | varie dans le temps | profil horaire de consommation, biais de prevision, demarrage du MPPT, lever |
| **se DERIVE** | decoule des deux premiers | bornes de plausibilite, cible de 15h, seuil de vente, besoin nocturne |

Les parametres declares sont passes de **28 a 14**. Ce qui a disparu :

| Valeur | Devenue |
|---|---|
| `CONSO_NUIT_KW = 0,620` | profil horaire mesure |
| `RETARD_PRODUCTION_H = 1,0` | inutile, l'integration le remplace |
| `DEFAULT_LOAD_W = 500` | supprime : sans mesure, on refuse de conclure |
| `CONSO_JOUR_MAX_KWH = 80` | derive : `(6 + 4,25) x 24` |
| bornes de demarrage | derivees du lever, plus ou moins une marge |
| `LATITUDE` / `LONGITUDE` | inutiles, le lever vient de HA |

⚠️ **Les fenetres de lissage et les bornes de rejet sont des CONSTANTES DE METHODE**, pas
des valeurs du produit : elles sont dans le code et nommees comme telles. Une fenetre de
quatorze jours est un choix d'algorithme, au meme titre que prendre une moyenne plutot
qu'une mediane. La declarer laisserait croire qu'on la regle comme un tarif.

⚠️ **Le build REFUSE un parametre declare deux fois.** Constate sur `SOC_PLEINE_PCT` :
Node-RED garde la derniere valeur sans rien dire, et les deux copies auraient diverge.
Controle eprouve : doublon introduit volontairement, `AssertionError`, remis en etat.

## L'amorcage par des mesures faites ailleurs

Le flux met cinq jours a constituer son profil horaire, pendant lesquels il ne peut rien
conclure. Or Home Assistant avait deja l'historique. Le profil mesure sur 335 heures est
donc publie une fois sur `isno/energie/profil_horaire`, retenu par le courtier, et relu
au demarrage.

Ce n'est pas une valeur en dur : ce sont des mesures, simplement faites ailleurs. Les
releves du flux s'y ajoutent et prennent le dessus a mesure que la fenetre se remplit.

## Deux defauts trouves le 2026-10-07, au premier vrai test

### 1. Des creneaux dates d'un jour deja passe

Chaque onglet ecrivait ses creneaux par rapport a SON minuit. L'onglet nuit tourne de 23h
a 7h : a 23h, il datait les creneaux 0 a 11 du jour courant, donc d'une nuit **ecoulee**.

Constate a 10h24 : les creneaux 0 a 2 portaient le 06/10, et DESS annoncait executer un
creneau de 14h30 alors qu'il etait 10h24.

**Correction** : un creneau represente une heure de la journee, pas une date. Il vise donc
sa PROCHAINE occurrence. Le creneau en cours compte comme present, pas comme passe, sinon
on le repousserait au lendemain alors que DESS est en train de l'executer.

### 2. La consigne de SOC ecrite dans le mauvais champ

⚠️ La documentation Victron decrit `Soc` comme « SOC at end of block; will charge/discharge
to get there ». **Sur cette version de Venus OS, c'est `TargetSoc` qui commande.**

Prouve par mutation, sans biais :

| Ce qu'on ecrit | Ce que DESS vise |
|---|---|
| `Soc = 51`, `TargetSoc = 51` | 51 |
| `Soc = 78`, `TargetSoc = 51` | **51** |

⚠️ **Un premier test avait conclu trop vite** : j'avais remis `TargetSoc` a 30 juste avant
d'ecrire `Soc`, donc DESS visait 30 a cause de cela. Olivier a demande de verifier la
documentation, ce qui a revele la contradiction et impose un test propre.

**Correction** : on ecrit LES DEUX, avec la meme valeur issue du meme calcul. La doc est
respectee, le comportement mesure aussi, et aucune divergence n'est possible.

**Consequence** : du 06/10 au 07/10 10h, aucune consigne de SOC n'a ete appliquee. Seules
les restrictions et l'autorisation d'injection l'etaient. La nuit du 6 au 7 s'est donc
deroulee en autoconsommation simple, sans gel ni arbitrage.

### Ce que les prix de VRM font, et ne font pas

Olivier a signale un prix de vente a **0,00** dans VRM. Verification :

- **aucun prix sur le GX** : 2 069 chemins parcourus, aucun n'en porte, et les huit champs
  d'un creneau n'en contiennent pas ;
- la documentation parle bien de « buy price formula and sell price formula », mais c'est
  la configuration du **module Node-RED officiel**, celui qui calcule le planning. Nous ne
  l'utilisons pas : notre logique lit le PREP de 3ERL ;
- **preuve que la vente fonctionne** : le 06/10 de 14h a 16h, la puissance reseau est
  descendue a -2 242 W, moyenne -1 374 W sur une heure.

⚠️ Ce 0,00 reste a corriger : il rend le panneau « Costs and earnings » inutilisable, et
il bloquerait vraiment la vente si l'on repassait en mode 1.

## 2026-10-07 : quatre defauts trouves en regardant le systeme tourner

### 1. Le contexte `flow` est CLOISONNE PAR ONGLET

⚠️ Le plus grave, et le plus silencieux. Les valeurs mesurees, gain de la fenetre,
demarrage du MPPT, profil horaire, fenetre solaire, etaient posees dans l'onglet
« Mesures et historiques » et lues dans les onglets DESS. **Elles n'y arrivaient
jamais.**

Les quatre regles tournaient donc depuis la veille sur leurs valeurs de repli. Rien
n'echouait, rien ne le signalait : chaque lecture rendait `undefined`, et le code a
justement prevu ce cas.

C'est le prix de la separation en quatre onglets : **ce qui les traverse doit etre
GLOBAL**. Quinze fonctions et quatre regles `change` sont passees de `flow` a `global`.

Effet immediat : la cible du matin est passee de 29,9 % a **37 %**.

### 2. Le plancher etait declare TROIS fois

`PLANCHER_SOC` dans les onglets, `MinimumSocLimit` dans le GX, et `MinimumSoc` que DESS
en derive. Changer le plancher dans la Remote Console aurait laisse nos regles calculer
avec l'ancienne valeur, sans que rien ne le signale.

Il se LIT desormais sur le GX, par un noeud `victron-input-settings`.

### 3. La cible de 20 % le soir ne servait a rien

Le soir et la nuit sont en `Strategy = 1`, autoconsommation : DESS **ignore la cible**
et laisse la batterie descendre jusqu'au plancher. Ecrire 20 ne faisait que recopier le
plancher en laissant croire que la valeur agissait.

On n'ecrit plus de cible quand la strategie est l'autoconsommation. Le gel nocturne, lui,
en porte une : c'est une vraie consigne.

### 4. Le ralentissement lithium n'etait pas pris en compte

⚠️ Releve par Olivier. La cible de 15h se calculait par `puissance x duree`, soit
3,55 kW x 2 h = 7,1 kWh, donc 70 points. Mesure du jour :

| Heure | SOC | Puissance |
|---|---|---|
| 15h00 | 35 % | 3 440 W |
| 16h40 | 89 % | 3 535 W |
| **16h50** | **94 %** | **3 275 W** |
| 17h00 | **95 %** | fin de fenetre |

**63 points gagnes, pas 70.** Le chargeur passe en tension constante vers 90 % et la
puissance chute. Viser 30 % au lieu de 37 faisait descendre la batterie sept points plus
bas que ce que la fenetre pouvait combler, soit 0,7 kWh a racheter en heures pleines.

Le gain est donc MESURE chaque jour par deux automations Home Assistant, et la cible en
decoule. Une batterie qui vieillit en gagnera moins, la cible montera d'elle-meme.

## La mesure du CPI vit dans Home Assistant

⚠️ Elle vivait dans le contexte memoire de Node-RED, et six deploiements dans la journee
l'ont effacee six fois. Le MPPT avait pourtant bien demarre a 7h44.

Elle est portee par deux automations et trois `input_number`, selon le patron des tarifs
Engie deja en place :

| Brique | Role |
|---|---|
| `automation.mppt_relever_l_heure_de_demarrage` | detecte le franchissement de 10 W |
| `automation.mppt_basculer_la_mesure_a_minuit` | la mesure du jour devient celle d'hier, avec son lever de reference |
| `input_number.demarrage_mppt_hier` | la mesure |
| `input_number.lever_au_jour_de_la_mesure` | pour corriger la derive |

Node-RED les LIT, il ne les mesure plus. Un redeploiement ne peut donc plus les perdre.

## Les trois destinations, et pourquoi le systeme tient

Chaque kWh a trois sorties : la maison (evite 0,1998 ou 0,2448), la batterie (differe la
valeur, moins l'usure et le rendement), le reseau (0,70 x PREP, soit 0,10 a 0,15).

Et l'achat a trois prix : **0,035 / 0,1998 / 0,2448**, soit SEPT FOIS d'ecart entre les
extremes. Avec une telle dispersion, presque toutes les decisions sont evidentes, et une
erreur de modele de 10 ou 20 % ne les renverse pas.

Un seul endroit est serre : vendre ou garder quand le PREP tourne autour de 50 EUR/MWh.
C'est precisement la que le filet est le plus soigne.

⚠️ **Corollaire** : remplir la batterie a fond pendant la fenetre reste gagnant MEME si
le lendemain est tres ensoleille. Les 3,65 kWh de trop coutent 0,128 EUR a 0,035 ; s'ils
ne peuvent pas etre consommes, ils se revendent 0,365 EUR. Le bilan reste positif, et
c'est pourquoi la prevision du lendemain n'entre PAS dans la cible de la fenetre : elle
ajouterait une dependance a une prevision qui se trompe de 10 a 30 %, pour arbitrer sur
un ecart de 0,24 EUR au mieux.

### 5. Le besoin integre n'etait pas cable

⚠️ Trouve le 2026-10-07 au soir, en auditant les docs. Le noeud `nuit_need`, qui porte
`night_need.js`, etait **absent du flux** : son cablage n'existait que dans un script ad
hoc, pas dans `build_dess.py`. Chaque reconstruction depuis la source le perdait.

La regle nuit tournait donc sans besoin calcule, donc sans jamais geler.

**Lecon** : ce qui n'est pas dans le generateur n'existe pas. Un cablage ajoute a la main
survit jusqu'au prochain `build_dess.py`, et disparait sans bruit.

La chaine de l'onglet nuit est desormais :

```
tick -> API 3ERL -> plage -> besoin integre -> consigne -> charge nocturne -> creneaux -> GX
```

Et celle du matin :

```
tick -> API 3ERL -> plage -> consigne -> trajectoire decroissante -> creneaux -> GX
```

## 2026-10-08 : la nuit sans gel, et ce qu'elle a revele

### La cause : le contexte n'etait pas restaure

⚠️ Le noeud qui remet les mesures dans le contexte au demarrage avait DEUX defauts :

**Il posait en `flow`** (`flow.set(nom, v)`) alors que les regles lisent en `global`.
Aucune mesure n'arrivait donc aux quatre onglets DESS.

**Et le profil horaire n'etait jamais restaure** : il ne figure pas dans la table des
valeurs simples, donc le `return null` des clefs inconnues s'executait AVANT le bloc qui
le traite. Pas une seule fois depuis qu'il existe.

Consequence mesuree : `night_need.js` ne recevait aucun profil, rendait `null`, la regle
nuit ne gelait jamais, et la batterie est descendue de **95 % a 20 % entre 17h et 6h**.

Le fichier est reecrit sous le nom `restore_ctx.js` : tout en global, et le profil traite
AVANT la table. Quatorze essais, dont ceux du profil que l'ancien code n'atteignait pas.

### Un controle pour que ca ne revienne pas

`tools/check_contexte.py` refuse qu'une clef soit posee d'un cote et lue de l'autre.

⚠️ Il connait la PORTEE reelle : `flow` est par onglet, `global` est global. Comparer sans
cela faisait crier au loup sur deux usages legitimes du meme nom dans deux onglets
differents, et on finit par ne plus croire un controle qui se trompe.

⚠️ Il comprend aussi les poses DYNAMIQUES, `global.set(nom, v)`, en lisant la table qui
a servi a calculer la variable.

⚠️ Et il REFUSE un flux partiel : sur `flow-dess.json`, les clefs sont lues mais posees
ailleurs, donc il ne voit qu'un cote et ne peut rien conclure. Il doit tourner sur le
flux COMPLET.

Eprouve par mutation : une lecture passee en flow est refusee, un poseur passe en flow
aussi. 34 clefs, aucune incoherence.

### Une collision de nom

`soc` etait utilise en contexte GLOBAL par les onglets « Ignore AC » et « Winter EDF
rouge », pour autre chose, et en `flow` par les onglets DESS. Deux sens pour un nom
finissent toujours par se croiser : la clef des regles s'appelle desormais `socBatterie`.

### L'ancienne programmation du GX tournait encore

⚠️ Le creneau 0 de `BatteryLife/Schedule/Charge` etait **actif** :

```
Start 54000 s (15h00)   Duration 7200 s (2 h)   Soc 100 %   Day 7 (tous les jours)
```

C'est exactement la fenetre Happy Heures, donc **la meme chose que notre regle DESS**.
Reste de `battery_night.js`, non nettoye en passant au mode 4.

Consequence : la charge du 07/10, de 32 a 95 %, ne prouve RIEN sur notre regle. Les deux
systemes voulaient la meme chose, et rien ne dit lequel a travaille.

Desactive le 08/10 (`Day = -7`, le reste du creneau conserve) pour que DESS soit seul
maitre, et que l'apres-midi serve de preuve.

## Le gel nocturne : un calcul marginal, et non un reglage de saison

Pose par Olivier le 2026-10-10 : « je veux un savant entre cout gel usure », puis « on
protege la batterie les jours ou la nuit est trop longue, donc l'hiver ».

### Le calcul

```
garder un kWh de plus la nuit :
  cout     0,1998 (achat en heures creuses)
         - 0,0684 (usure de la batterie evitee)
         = 0,1314 EUR/kWh

  rapporte 0,2448 s'il evite une HEURE PLEINE le matin   ->  +0,1134   GARDER
           0,035  s'il evite la fenetre Happy Heures     ->  -0,0964   NE PAS GARDER
```

**Il faut donc garder EXACTEMENT ce qui sera consomme en heures pleines.** Un kWh de
plus serait rachete a 0,035 pendant la fenetre : on aurait paye 0,1998 pour economiser
0,035.

### L'usure, le terme que j'avais oublie

⚠️ Premiere conclusion, fausse : « le gel coute 0,17 EUR, il faut le desactiver ».
J'avais omis que le gel **evite de cycler la batterie**.

```
pack 3 x Pylontech US3000C, 3 500 EUR, 10,66 kWh, 6 000 cycles a 80 % de DoD
usure = 3500 / (6000 x 10,66 x 0,80) = 0,0684 EUR/kWh
```

Ce terme suffit a inverser la conclusion. Releve par Olivier : « tu oublies un truc a
considerer, l'usure de la batterie ».

### Pourquoi il n'y a PAS de drapeau saisonnier

La quantite a garder est `conso(fin des heures creuses -> reprise solaire)`, et la
reprise solaire vient du profil horaire et de la prevision. La saison y est donc deja :

| Saison | Reprise | A garder | Gain |
|---|---|---|---|
| decembre | 12h | **2,20 kWh** | 0,25 EUR |
| octobre | 11h | 1,44 | 0,16 |
| mars | 9h30 | 1,25 | 0,14 |
| **juin** | **7h** | **0,19** | 0,02 |

En ete, le solaire revient a sept heures : il n'y a presque rien a garder, et le gel ne
se declenche pratiquement pas. En hiver, la nuit est longue, la reprise tardive, et il
garde 22 points.

⚠️ **Un drapeau « hiver » aurait ete une valeur a tenir a la main**, et une date arbitraire.
Le calcul s'en passe.

### Deux besoins, a ne pas confondre

| | Ce qu'il dit |
|---|---|
| `nightNeedKwh` | tout ce que la batterie devra fournir : elle TIENT ou non |
| `peakNeedKwh` | la part qui tombe en heures pleines : ce qu'il faut GARDER |

Mesure de la nuit du 9 au 10 : la regle a gele a 40 % en utilisant le besoin TOTAL,
alors que la part de pointe n'en demandait que 32. Environ 0,08 EUR achetes pour rien.

## ⚠️ Forecast.Solar : 12 appels par heure, et le GX a son propre compteur

Mesure le 2026-10-13, apres une demi-heure perdue. En relançant `m_win_tick` sept fois
pour verifier une correction, j'ai epuise le quota du GX. Le noeud sortait alors sur son
garde-fou `msg.payload.result` absent, sans rien poser, et la table de prevision restait
vide.

```
statusCode   429
message      Rate limit for API calls reached.
```

⚠️ **J'ai verifie le quota depuis MA machine**, qui a un compteur distinct, et conclu a
tort qu'il en restait huit. Le quota se compte par appelant : celui du GX ne se lit pas
d'ailleurs.

### Ce qu'il faut faire

- Ne pas relancer en boucle un noeud qui appelle une API limitee. Deux essais, puis on
  attend le tick suivant.
- Pour savoir ce qu'une requete rend vraiment depuis le GX, publier le `statusCode` en
  MQTT : les journaux de Node-RED ne sont pas lisibles, le root du GX etant inconnu.
- `solar_window.js` publie desormais `forecast_jours`, les jours que la prevision couvre.
  Vide veut dire que l'appel a echoue, et cela se voit tout de suite.

## Pieges du module Node-RED de Victron, tous payes cher le 2026-10-06

**Les libelles du `pathObj` doivent etre EXACTS**, pris dans le `services.json` du
module, jamais inventes. Pour `/State` du chargeur, le nom est « Charge state » et la
declaration porte un champ `enum`. Avec « Charger State » et sans l'enum, le module
refuse de charger et **le runtime ne demarre AUCUN flux**, sans un mot par l'API
d'administration ni dans l'editeur. Deux heures perdues a chercher ailleurs.

**L'instance du service est obligatoire** : `com.victronenergy.system/0`, pas
`com.victronenergy.system`.

**Un chemin a index n'est pas ecrivable par `victron-output-ess`.** La declaration du
creneau porte `{schedule}`, et le noeud refuse qu'on le remplace par un numero. On
ecrit donc par le broker MQTT du GX, sur `W/<portal>/...`, avec son keepalive.

**Un chemin non declare casse tout** : `/History/Daily/1/TimeInBulk` n'est pas dans
`services.json` (seuls `MaxPower` et `Yield` y sont pour l'historique).

**`onlyChanges: true` empeche la resynchronisation** : si quelqu'un change un reglage
a la main, la regle ne le corrige jamais puisque sa propre valeur n'a pas change.

**Et un noeud `victron-input` DECLENCHE la chaine a chaque mise a jour dbus.** Branche
en tete, il faisait ecrire les reglages du GX toutes les 5 secondes. Les entrees
alimentent donc le contexte de flux, et seul le tick decide.

## Les unites des registres de puissance ne sont pas uniformes

| Registre | Unite |
|---|---|
| `MaxFeedInPower` | **pas de 100 W** |
| `MaxDischargePower` | **watts** |
| `MaxChargePower` | **non documente** |

D'ou la regle : n'ecrire que **0** et **-1** sur `MaxChargePower`, qui ont le meme sens
dans toutes les conventions. C'est la lecon du matin, ou le flux demandait 425 kW en
croyant demander 4250 W.

## Ce qui reste ouvert

- **Dynamic ESS en `Mode 4`** (Node-RED) : les nœuds `victron-output-dess` existent
  sur le GX, version 1.6.64. Il ferait l'optimisation sur la journée entière, avec
  `Restrictions = 1` pour interdire la vente depuis la batterie. Meilleure voie à
  terme ; le flux fournirait les prix, DESS déciderait.
- ⚠️ `Restrictions` vaut **2** aujourd'hui, soit l'inverse : réseau vers batterie
  interdit, ce qui bloquerait la recharge en Happy Heures. Reste de mai 2024.
- `OperatingMode` vaut **−1**, non initialisé.
- Les tarifs vivent dans HA, le flux ne les connaît pas : il faut les lui déclarer
  pour que les seuils se calculent.
- Deux trous de données dans HA : capteur solaire à zéro de février 2025 à mai 2026,
  et séries `victron_*` arrêtées au 4 juin 2026.
