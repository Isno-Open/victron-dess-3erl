# Le jeu de test du 15 octobre 2026 : l'apres-midi qui a perdu 25 minutes de vente

Ce jeu rejoue une journee REELLE dans un Node-RED isole. Il existe parce qu'un essai
unitaire ne peut pas repondre a la question qui compte : **est-ce que le flux, celui qui
tourne vraiment, ecrit la bonne chose au bon moment ?**

## Ce qu'il contient

`bouchon.json` : **25 points**, un toutes les cinq minutes de 15h00 a 17h00, releves sur
l'installation le 2026-10-15.

| champ | ce que c'est |
|---|---|
| `heure` | l'instant local, `HH:MM` |
| `soc` | l'etat de charge mesure, en % |
| `pv` | la production solaire, en W |
| `maison` | la consommation de la maison, en W |
| `tension` | la tension du reseau, en V |
| `mppt` | l'etat du regulateur solaire |
| `prep` | le PREP publie par 3ERL a cette minute |

Les bornes du jeu :

```
15h00   SOC 40 %    PV 1 941 W   PREP 267,45   mppt_active
16h30   SOC 99 %                 PREP 264,20   voltage_current_limited
17h00   SOC 100 %   PV   550 W   PREP 246,48   voltage_current_limited
```

⚠️ **Le PREP ne descend JAMAIS sous 52,5 de toute la periode.** C'est ce qui rend le jeu
utile : le filet de vente n'a aucune raison de brider, donc tout ce qu'on observe vient
de la regle de la fenetre, et de rien d'autre.

## Le defaut qu'il reproduit

De 16h25 a 16h50 la batterie reste a 99 % et n'absorbe plus que 240 W sur 4 600
disponibles. Le surplus solaire ne part nulle part : ni dans la batterie, qui ne le prend
plus, ni sur le reseau, parce que la vente reste fermee jusqu'a 100 %.

```
16h27   SOC 99 %, la batterie n'absorbe plus que 240 W
16h30   le regulateur passe de mppt_active a voltage_current_limited
16h52   SOC 100 %, mais la consigne datait de 16h50
17h00   changement de plage, la vente s'ouvre, le MPPT repart
```

**Un point de SOC a pris 25,3 minutes**, soit un quart de la fenetre, alors qu'un point en
coute 1,3 de 41 a 88 %.

## Ce qu'il doit donner

| | code du 15/10 au matin | code corrige |
|---|---|---|
| 15h00 a 16h25 | vente fermee | vente fermee |
| 16h30 a 16h50 | **vente fermee** | **vente OUVERTE** |
| 16h55 a 17h00 | vente ouverte | vente ouverte |

Et, sur les quatre plages comparees au tick pres :

```
nuit      25 ticks   aucun ecart
matin     25 ticks   aucun ecart
soir      25 ticks   aucun ecart
fenetre   25 ticks   20 ecarts, tous AllowGridFeedIn 0 -> 1
                     de 16h30 a 16h50, sur les quatre creneaux
```

**20 ecarts, et ce sont les 20 attendus** : cinq ticks fois quatre creneaux. Si un jour il
y en a 21, ou s'il en apparait un sur la nuit, le matin ou le soir, c'est une regression.

## Comment le rejouer

```bash
export BANC_RUNTIME=<le dossier ou tourne docker compose>
curl -sk https://127.0.0.1:21881/flows -o banc/flows-plat.json   # le flux VIVANT
python3 banc/banc-build.py

for jeu in avant apres; do
  cp banc/flows-banc-$jeu.json $BANC_RUNTIME/data/flows.json
  docker restart isno-nodered-banc && sleep 12
  for p in nuit matin soir fenetre; do
    python3 banc/banc-rejeu.py --plage=$p --sortie=/tmp/cap-$jeu-$p.log
  done
done
python3 banc/banc-diff.py nuit matin soir fenetre
```

`banc-rejeu.py --sans-gx` prive le contexte de `chargeLimitAFromGx`,
`batteryVoltageFromGx`, `acLimitAFromGx` et `gridVoltageFromGx` : **la vente doit decider
pareil**, seule la projection doit renoncer. Verifie le 15/10, resultat identique au tick
pres.

## Ce que ce jeu NE prouve pas

- **les paliers de charge tiennent sur UN seul jour propre.** Le 13/10 la configuration a
  change ce jour-la, le 14/10 il y a eu deux interventions en pleine fenetre. Le 15/10 est
  le seul jour exploitable, et c'est celui qui a servi a les poser. Un deuxieme jour peut
  les dementir ;
- **les noeuds Victron ne tournent pas sur le banc** : ils echouent sur dbus, ce qui est
  voulu, mais cela veut dire que le chemin reel du SOC n'est pas eprouve ici. Le banc
  injecte dans le meme noeud `{nom}_ctx`, pas dans le noeud Victron ;
- **l'heure est figee par tick.** Rien ne dit comment le flux se comporte sur une
  transition reelle, ni au changement d'heure ;
- **la consommation de la maison est un profil horaire**, pas la mesure a la minute. Ecart
  mesure sur la tranche 15h30-15h40 : 1 636 W.

## Les trois pieges du montage, tous rencontres le 15/10

**L'heure.** Le flux lit `new Date()`. L'horloge du processus se deplace par
`settings.js`, qui lit l'instant dans `/data/banc-heure.txt`. Les declencheurs horaires
sont desarmes par `banc-build.py`, sinon le cron tournerait sur une heure figee.

**Le SOC n'est pas un global.** Il vit dans le contexte de l'ONGLET, sous
`#:(memoryOnly)::socBatterie`. Un `global.set` depuis un autre onglet ne l'atteint jamais.

**La capture.** Un `echo >>` dans le fichier de `mosquitto_sub` est perdu : il garde le
fichier ouvert. Un fichier par course. Et le decoupage en ticks se fait sur le repere
`banc/tick`, parce que la consigne a deux sorties qui publient en parallele.

## Le second jeu : la nuit du 14 au 15 octobre, celle qui etait bonne

`bouchon-nuit.json` : **32 points**, un tous les quarts d'heure de 23h00 a 06h45, SOC et
PREP tires de l'historique de Home Assistant.

```
23h00   SOC 74 %   PREP 229
03h00   SOC 58 %   PREP -14    <- le filet doit brider
06h45   SOC 45 %   PREP 212
```

⚠️ **CE JEU EXISTE PARCE QUE L'AUTRE NE SUFFISAIT PAS.** Le 2026-10-15 j'ai annonce
« aucun ecart sur les quatre plages » alors que le banc avait rejoue la plage nuit sur
des instants de **15h a 17h**. Les regles lisent l'heure : une plage rejouee hors de ses
heures ne prouve rien sur son comportement reel.

Ce qu'il doit donner :

```
32 ticks   12 creneaux (0 a 11), 72 ecritures par tick
           vente 0 partout, autoconsommation, aucune cible de SOC
03h00      le filet bride : « PREP negatif (-14) : injecter COUTE »
           et AUCUN ecart entre les deux versions
```

Pour le rejouer :

```bash
python3 banc/banc-rejeu.py --plage=nuit --bouchon=bouchon-nuit.json \
                           --sortie=/tmp/nuit-apres-nuit.log
python3 banc/banc-diff.py nuit --prefixe=nuit
```

⚠️ **Le comparateur refuse de conclure sur zero tick**, et c'est volontaire : la premiere
course de nuit a rendu « 0 ticks, AUCUN ecart » parce que le repere portait une heure avec
une espace, qui coupait la commande en deux. Un vert qui porte sur rien est pire qu'un
rouge.

## Le troisieme jeu : la matinee du 16 octobre

`bouchon-matin.json` : **36 points**, un tous les quarts d'heure de 06h00 a 14h45, SOC et
PREP tires de l'historique de Home Assistant (`sensor.gx_device_dc_battery_charge` et
`sensor.pilotage_energie_isno_prep_releve`).

```
06h00   SOC 40 %   PREP 155
06h30   SOC 38 %   PREP 205
14h45   SOC 37 %   PREP 239
```

⚠️ **CE JEU EXISTE PARCE QUE LA PLAGE MATIN N'AVAIT JAMAIS ETE REJOUEE A SES HEURES.** Le
banc avait la fenetre (15h-17h) et la nuit (23h-06h45), et c'est tout. Or `morning_path.js`
ne planifie que les creneaux A VENIR : rejoue a 19h, il rend la cible unique pour les
dix-huit creneaux du matin, donc il a l'air de marcher meme casse. Le defaut du plancher
de SOC, trouve le 2026-10-16, ne pouvait se voir qu'a des heures du matin.

Ce qu'il doit donner, le plancher de SOC etant lu sur le GX depuis la correction :

```
36 ticks
avant   306 ecritures Soc, TOUTES a 35      la cible unique, la trajectoire est perdue
apres   633 ecritures Soc, dont 36, 37, 38  la trajectoire descendante existe
tick de 06h15   creneau 12 a 37, puis la descente rejoint 35
```

L'ecart est modeste ce jour-la parce que le SOC du matin valait 40 pour une cible de 35,
donc cinq points de marge. Ce qui compte n'est pas l'amplitude mais la nature : avant, les
dix-huit creneaux rendaient NaN et le planning les jetait en silence.

Pour le rejouer :

```bash
python3 banc/banc-rejeu.py --plage=matin --bouchon=bouchon-matin.json \
                           --solaire-demain=5.272 --sortie=/tmp/matin-apres.log
python3 banc/banc-diff.py matin --prefixe=matin
```

⚠️ **`--solaire-demain` POSE AUSSI LA TABLE HORAIRE**, et sans elle la moitie de la chaine
ne tourne pas : `night_need.js` renonce faute de `hourlyForecastByDay`, les quatre sujets
du besoin nocturne sortent vides, et la charge nocturne ne peut rien relever puisqu'elle
compare a une cible absente. Le jeu de nuit a annonce « aucun ecart » dans ces conditions.

La table est DERIVEE du total donne, et non ecrite a part : deux previsions qui se
contredisent feraient calculer la cible et la charge sur des journees differentes.
