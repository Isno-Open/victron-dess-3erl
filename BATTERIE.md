# Ce que fait vraiment la batterie, et pourquoi la fin de charge traine

Releve le 2026-10-08, en analysant le firmware du BMS et la documentation du composant
qu'il pilote. Ce document existe parce que la fin de charge conditionne la cible du
matin, et qu'on la modelisait faux.

## Le materiel

| | |
|---|---|
| pack | 3 x Pylontech **US3000C**, 74 Ah chacun, **222 Ah** au total |
| fabrication | 6 janvier 2023 (serie `K230106C30600128`, le `C3` designe le chipset recent) |
| firmware BMS | **v1.8**, revision materielle B009 |
| jauge | **Texas Instruments BQ34Z100**, algorithme *Impedance Track* |
| SOH | 95 % |

⚠️ **L'algorithme n'est pas propriétaire Pylontech.** Le firmware du BMS pilote une
jauge TI dont la documentation est publique. Tous les parametres que le firmware nomme
sont les registres standard de cette puce.

## L'algorithme de fin de charge

La charge ne s'arrete pas sur un seuil de tension. Elle s'arrete quand la jauge
**qualifie** une terminaison, ce qui demande TROIS conditions simultanees, maintenues
sur **deux fenetres consecutives** :

```
1.  courant moyen       <  Taper Current
2.  capacite accumulee  >  0,25 mAh par fenetre
3.  tension             >  tension de charge - Cell Taper Voltage
```

Valeurs par defaut chez TI :

| Parametre | Defaut | Pour notre pack de 222 Ah |
|---|---|---|
| `Taper Current` | 100 mA, typique **C/10 a C/20** | **11 a 22 A** |
| `Cell Taper Voltage` | exemple 100 mV | la porte d'entree |
| `Current Taper Window` | **40 secondes** | deux fenetres = 80 s minimum |
| `Min Taper Capacity` | 0,25 mAh | |
| `TCA Set %` | 99 % | ou le bit « charge terminee » tombe |

⚠️ **Les valeurs que Pylontech a programmees ne sont PAS dans le firmware** : la jauge
est une puce externe avec sa propre data flash, programmee en usine. Le firmware STM32
la lit et l'affiche, il ne la contient pas. Cherche sans succes dans le binaire.

## LE POINT QUI CHANGE NOS REGLES

> The reason for making two Current Taper qualifications is to prevent false current
> taper qualifications. **False primary terminations happen with pulse charging and with
> random starting and stopping of the charge current.**

**Un courant de charge instable fait redemarrer la qualification a zero.**

Mesure du 2026-10-08, charge au solaire par ciel variable :

| Heure | SOC | Puissance acceptee |
|---|---|---|
| 15h00 | 95 % | 1 956 W |
| 15h10 | | 1 134 W |
| 15h30 | 98 % | 730 W |
| 15h40 | 99 % | **275 W** |
| 15h50 | 100 % | 24 W |

**Cinq points en cinquante minutes**, alors que le chargeur peut en faire trente-cinq
par heure. Le solaire oscillait entre 276 et 3 574 W en dix minutes : chaque eclaircie
invalidait la qualification en cours.

Ce n'est donc ni la chimie, ni l'equilibrage : c'est l'algorithme qui recommence.

### Ce qu'on en tire

⚠️ **Mieux vaut finir la charge sur le RESEAU que sur le solaire.** Le reseau donne un
courant stable, la qualification aboutit en 80 secondes au lieu de cinquante minutes.

C'est un argument de plus pour la cible du matin : arriver bas a 15h fait que **toute**
la charge, phase de taper comprise, se deroule au reseau, a courant constant.

Et c'est pourquoi le gain mesure de 63 points, releve le 07/10 sur une charge
majoritairement reseau, est **optimiste** pour une charge solaire.

## L'equilibrage des cellules : negligeable

| | |
|---|---|
| methode | passif, resistances de 51 ohms |
| courant derive | **50 mA** par cellule |
| declenchement | une cellule > 3,450 V **et** ecart > 30 mV **et** en charge |
| vitesse | **des jours, voire des semaines** pour 100 mV |

Mesure du jour : ecart **19 a 26 mV**, aucune alarme. Une condition sur deux, il
n'equilibre pas.

⚠️ **Il ne faut PAS en faire une entree de decision** : 50 mA sur un pack qui encaisse
3,5 kW, c'est trois ordres de grandeur en dessous. Il ne pesera jamais sur une fenetre
de deux heures.

⚠️ Mais verifier que DVCC laisse la place : Victron impose **52,87 V**, soit 3,525 V par
cellule, au-dessus du seuil de 3,450 V. Un GX regle a 52,4 V, comme certains le
conseillent, **empecherait tout equilibrage**.

## Ce que le GX donne deja, et qu'il faut utiliser

| Chemin | Usage |
|---|---|
| `Info/MaxChargeCurrent` | ce que la batterie accepte A L'INSTANT, le resultat du taper |
| `Info/FullChargeRequest` | le BMS reclame une charge complete pour equilibrer |
| `System/Max/MinCellVoltage` | l'ecart entre cellules |
| `System/Max/MinCellTemperature` | la temperature decide de la plage de tension (JEITA T1 a T4) |
| `NrOfModulesBlockingCharge` | si un module refuse |

⚠️ `P_CHARGE_MAX_KW = 3,55` est une constante DECLAREE, alors que `Info/MaxChargeCurrent`
donne la limite reelle, qui varie avec le SOC et la temperature.

## La courbe OCV, trouvee dans le firmware

Table a l'offset `0x009400` du binaire, en millivolts :

```
2214  2374  2856  2908  2918  2964  3001  3041  3076
3117  3194  3278  3316  3356  3394  3430  3462  3499  3534  3691
```

C'est la tension a vide en fonction du SOC, la signature chimique de la cellule LFP :
montee raide, long plateau entre 3,2 et 3,4 V, remontee en fin. C'est elle que
*Impedance Track* utilise pour estimer la charge restante.

## Sources

- [BQ34Z100 datasheet](https://www.ti.com/lit/ds/symlink/bq34z100.pdf)
- [SLUA664, Configuring the bq34z100 Data Flash](https://www.ti.com/lit/an/slua664/slua664.pdf)
- [Pylontech US3000C balancing](https://communityarchive.victronenergy.com/questions/207176/pylontech-us3000c-balancing.html)
- firmware `US_C_V3.1_Crc.bin`, distribue par Effekta

---

## Les 110 A du 16 octobre : le DVCC ne s'applique PAS au regulateur solaire

Releve pendant la fenetre du 16/10 : la limite `MaxChargeCurrent` du systeme vaut **100 A**,
et le courant batterie est monte a **110 A**. Trois fois.

```
15h25   110 A    solaire 2 617 W
15h27   101 A    solaire 1 709 W
15h40   103 A    solaire 1 745 W
```

Ce n'est ni un bug ni un derapage de regulation. C'est documente.

L'installation a **`Allow DC MPPT to export` actif** (`Settings/CGwacs/OvervoltageFeedIn`
vaut 1), et la documentation DVCC de Victron dit, section 11.4.1 point 6 :

> DVCC charge current limits are not applied to DC MPPTs when ESS is enabled with
> Allow DC MPPT to export.

La section 11.6 le repete : avec l'excedent PV en couplage DC autorise, le systeme **ne
limite pas** le courant du PV vers la batterie, pour que l'export reste possible. Seules
les limites de TENSION restent actives, et la limite de courant posee sur le chargeur
solaire lui-meme reste en vigueur.

**Donc les 100 A s'appliquent au chargeur de l'onduleur, pas au MPPT.** Quand le solaire
bondit, il ajoute ses amperes par-dessus.

### Et ce que la batterie en pense : les 111 A sont le courant RECOMMANDE

| | par module US3000C | les 3 modules |
|---|---|---|
| recommande | 37 A | **111 A** |
| maximum continu | 74 A | 222 A |
| pointe 15 s | 90 A | 270 A |

`Info/MaxChargeCurrent` annonce **111 A**, soit exactement trois fois 37 : c'est le
courant **recommande** du fabricant, pas un maximum. Les 110 A mesures etaient donc a
99 % du recommande et a la MOITIE du maximum continu. Aucun risque.

⚠️ **Les deux consignes d'Olivier ne sont pas compatibles** : « ne pas depasser 100 A par
principe » et « ne pas brider le solaire ». Tenir les 100 A strictement demanderait de
poser une limite sur le regulateur solaire, qui briderait le solaire meme quand il pourrait
servir la maison. Laisse en l'etat, les 110 A restant sous le recommande. Une marge
possible sans rien brider : baisser la consigne de l'onduleur a 90 A.

## L'equilibrage quotidien n'ameliore rien : huit jours mesures

Hypothese d'Olivier le 16/10 : « plus on equilibre la batterie tous les jours, plus elle
est rapide a faire ». Mesuree sur l'historique de Home Assistant.

```
jour     SOC max   zone lente (95 % -> max)   ecart cellules max
06/10     100 %          37 min                   35 mV
07/10      95 %           0 min                   17 mV
08/10     100 %          47 min                   35 mV
09/10      91 %             -                       -
10/10     100 %          26 min                   33 mV
11/10      99 %           6 min                   34 mV
12/10     100 %          29 min                   32 mV
13/10     100 %          21 min                   32 mV
14/10     100 %          32 min                   34 mV
15/10     100 %          33 min                   33 mV
```

**L'ecart ne bouge pas : 32 a 35 mV, sept jours de suite montes a 100 %.** Et la physique
l'explique : l'equilibrage derive 50 mA, les cellules font 74 Ah, donc deplacer 1 % de
charge d'une cellule demande 740 mAh, soit **quinze heures**. Trente minutes par jour en
deplacent 25 mAh, soit 0,03 %. C'est invisible.

Une trace quand meme, donnee telle quelle : les jours a 100 % dont la VEILLE etait aussi
a 100 % (13, 14, 15) font 29 min de zone lente en moyenne, contre 35 min pour les autres
(06, 08, 10, 12). Six minutes dans le sens de l'hypothese, mais trois valeurs contre
quatre et une dispersion de 21 a 47 minutes : **cela ne prouve rien**.

Ce qui reste plausible, et que ce releve ne tranche pas : monter a 100 % tous les jours
aide peut-etre la JAUGE a qualifier son taper, ce qui n'est pas l'equilibrage.
