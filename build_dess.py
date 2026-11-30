"""Engendre les quatre onglets DESS depuis les fichiers .js, pour que le code reste
lisible et verifiable hors du JSON. Le JSON est un produit, pas une source a editer.

⚠️ Ce fichier est la SOURCE du flux deploye. Si Node-RED perd sa configuration, c'est
lui qui la reconstruit. Toute modification faite a la main dans l'editeur sera perdue
au prochain passage ici : la modifier ICI, puis deployer.

Les quatre plages ne se chevauchent pas, donc les quatre onglets tournent cote a cote
sans se coordonner. C'est ce qui permet de les separer.
"""
import json, pathlib, sys

import installation

# ⚠️ LES VALEURS DE L'INSTALLATION NE S'ECRIVENT PLUS ICI. Elles vivent dans
# installation.json, verifie par installation.py, et le build s'arrete sur la premiere
# valeur absente ou hors bornes. Les commentaires de ENV, plus bas, disent ce que chaque
# valeur signifie et comment l'auteur a mesure la sienne : ce sont des explications,
# plus des declarations.
INST = installation.charger()
KEEPALIVE = '"R/" & $env("PORTAL_ID") & "/keepalive"'
BROKER = "night_broker"            # noeud mqtt-broker vers 127.0.0.1:1883 sur le GX
BROKER_HA = "ha_broker"            # Mosquitto de Home Assistant, pour l'etat du filet
read = lambda n: pathlib.Path(n).read_text()

# ⚠️ LE CHOIX DE LA GRILLE SE PARTAGE, IL NE SE RECOPIE PAS. Node-RED n'offre aucun
# `import` dans un noeud function : la seule facon de donner la meme definition a deux
# regles est de la concatener devant chacune. Les harnais font la meme concatenation, et
# tariff_grid.js reste donc la source unique, ce que CLAUDE.md exige.
GRILLE_JS = "tariff_grid.js"
read_tarifs = lambda n: read(GRILLE_JS) + "\n" + read(n)

# Les plages, leurs creneaux, et QUAND chaque onglet tourne.
#
# ⚠️ Un onglet ne tourne QUE quand sa plage le concerne. Releve le 2026-10-06 sur une
# question d'Olivier, « pourquoi faire ce calcul a 14h00 ? » : les quatre onglets
# tournaient 24 h sur 24, donc l'onglet nuit calculait a 14h un seuil de reserve
# nocturne et ecrivait les creneaux 0 a 11, ceux de la nuit DEJA PASSEE. Calcul sans
# objet, ecriture sans effet, 96 fois par jour.
#
# Chaque fenetre d'activite couvre sa plage et deborde avant, pour que les creneaux
# soient ecrits quand DESS en a besoin, et apres, pour qu'une correction reste possible
# pendant que la plage se deroule.
#
# ⚠️ LES MINUTES SUIVENT CELLES DE 3ERL, elles ne sont pas choisies par symetrie.
# api_lisezmoi.json dit : « L'API est mise a jour aux minutes 3, 18, 33, 48 et quelques
# secondes. » Les quatre onglets interrogent donc a la minute 5, soit deux minutes apres,
# et se decalent entre eux par les SECONDES, pas par les minutes.
#
# Avant le 2026-10-14, les minutes etaient 1, 3, 5, 7 par symetrie : « nuit » interrogeait
# deux minutes AVANT la mise a jour et « matin » PILE pendant. Les deux lisaient donc le
# prix du quart d'heure precedent. Mesure ce jour-la : le PREP est tombe de 273,83 a 15,63
# a 14h00, et la vente n'a ete fermee qu'a 14h18:56. Pendant ces 18 minutes, on a vendu a
# 0,0109 EUR/kWh ce qui valait 0,1764 stocke, soit 0,41 EUR sur l'heure.
#
# Le champ des secondes est accepte par cronosjs, que Node-RED 4.1 utilise pour l'inject :
# six champs, les secondes en tete. Verifie avant d'ecrire ceci.
# ⚠️ LES PLAGES TOURNENT SUR LES QUARTS D'HEURE RONDS, PAS SUR LA CADENCE DE 3ERL.
#
# Elles tournaient aux minutes 5, 20, 35 et 50, deux minutes apres les publications de
# 3ERL (3, 18, 33, 48). C'etait justifie quand chaque plage APPELAIT l'API elle-meme.
# Depuis le 2026-10-14 la source est separee : elle appelle, elle pose le prix dans le
# contexte, et les plages n'ont plus qu'a le lire. Le calage sur 3ERL n'etait plus qu'un
# reste.
#
# Olivier, le 2026-10-15 : « ca prouve que tu mets autre chose que l'appel api dans le
# cron de 3erl, je t'ai dit non depuis le debut ».
#
# ⚠️ ET AUCUN TICK NE TOMBAIT SUR UNE OUVERTURE DE CRENEAU. Les creneaux DESS s'ouvrent
# aux minutes 00 et 30 ; les ticks passaient a 05, 20, 35, 50. La fenetre Happy Heures
# s'ouvrait donc a 15h00 sur une consigne ecrite a 14h50, et le creneau de 16h30 sur
# celle de 16h20. Sur les quarts d'heure ronds, un tick tombe sur chaque ouverture.
#
# ⚠️ Le prix y est moins frais, 12 min au lieu de 2. Sans consequence : il est de toute
# facon RETROSPECTIF, il decrit le quart d'heure ecoule. Et la peremption est controlee
# a part, par PREP_PEREMPTION_MIN, qui vaut 45 min.
PLAGES = [
    #  nom      premier dernier  secondes+minutes          heures d'activite
    ("nuit",      0, 11, "10 0,15,30,45",  "23,0-7"),   # la nuit, et l'heure qui la precede
    ("matin",    12, 29, "20 0,15,30,45",  "5-15"),     # des avant le lever, jusqu'a la fenetre
    ("fenetre",  30, 33, "30 0,15,30,45",  "13-17"),    # deux heures avant l'ouverture
    ("soir",     34, 47, "40 0,15,30,45",  "16-23"),    # avant 17h, jusqu'a minuit
]

# Les parametres, declares sur chaque onglet.
#
# ⚠️ REGLE POSEE PAR OLIVIER le 2026-10-06 : **seules les valeurs de l'INSTALLATION et du
# CONTRAT se declarent ici.** Tout le reste se mesure ou se derive.
#
#   se DECLARE      ce qui decrit le materiel ou un contrat signe : capacite du pack,
#                   puissances, horaires et prix Engie, part 3ERL, seuil du CPI.
#   se MESURE       ce qui varie dans le temps : consommation horaire, biais de prevision,
#                   heure de demarrage du MPPT.
#   se DERIVE       ce qui decoule des deux premiers : bornes de plausibilite, cible de
#                   charge a 15h, seuil de vente, seuil de reserve nocturne.
#
# Une valeur en watts, en kWh ou en heures qui ne decrit PAS l'installation n'a donc rien
# a faire ici : c'est soit une mesure, soit une consequence.
#
# ⚠️ LES TROIS TARIFS NE SONT PLUS ECRITS DANS CETTE TABLE. Ils vivent dans tarifs.json,
# une grille PAR DATE D'EFFET, et c'est tarifs.py qui choisit celle qui s'applique. Le
# 2026-10-19 Engie a annonce le renouvellement du contrat au 1er decembre, avec les
# heures pleines et creuses en hausse de 19,2 % : avec un seul jeu de valeurs ici, la
# seule facon de noter les prix a venir etait un commentaire, a recopier a la main le bon
# jour. Un commentaire ne s'applique pas tout seul, et celui-la aurait decide d'un achat.
import tarifs as _grilles

TARIFS_EFFET, TARIFS = _grilles.tarifs_en_vigueur()

# ⚠️ EN CHAINE, et non en type `json` : une propriete d'onglet de type `json` est parsee
# par Node-RED, donc une grille mal formee y casserait au deploiement, loin de la regle
# qui la lit. En chaine, c'est `tariff_grid.js` qui la parse, et il sait refuser en le
# disant. On ne garde que ce que les regles lisent : les sources et l'abonnement restent
# dans tarifs.json, ils n'ont rien a faire dans un flux.
TARIFS_GRILLES = _grilles.pour_le_flux(_grilles.lire()["grilles"])

ENV = [
    ("CAPA_UTILE_KWH", INST.env("CAPA_UTILE_KWH"), "num"),      # capacite utile mesuree du pack
    # ⚠️ 5,0 ET NON 3,55 depuis le 2026-10-15. Ce n'est qu'un REPLI : le code prend en
    # priorite `bmsAcceptedKw`, ce que la batterie accepte a l'instant. Mais le repli
    # servait encore l'ancien bridage : le DVCC etait a 70 A et DESS limitait la charge
    # a 3,55 kW. Les deux sont passes a 100 A et 5 kW le 2026-10-14, et le BMS annonce
    # desormais 5,328 kW. Un repli a 3,55 sous-estimait donc de 33 % le jour ou le BMS
    # se tait, et la cible du matin restait trop haute de quatorze points.
    #
    # 5,0 et non 5,33 : on reste sur la valeur que DESS a pour `BatteryChargeLimit`,
    # pour que les deux disent la meme chose. Le BMS, lui, reste maitre au-dessus.
    ("P_CHARGE_MAX_KW", INST.env("P_CHARGE_MAX_KW"), "num"),       # repli si le BMS ne dit rien
    # ⚠️ A NE PAS CONFONDRE AVEC LA PRECEDENTE. Celle du dessus dit ce que la BATTERIE
    # accepte, toutes sources confondues. Celle-ci dit ce que le chargeur peut tirer du
    # RESEAU, et c'est la seule qui reponde a « combien la fenetre peut-elle faire
    # entrer » ou « combien les heures creuses peuvent-elles faire entrer ».
    #
    # 70 A sous 50,7 V, soit 3,55 kW. C'est la plaque de l'EasySolar-II 48/5000/70-50 :
    # le 70 du nom est le chargeur, et le 5000 est la DECHARGE de l'onduleur. Donnee de
    # materiel, elle ne change que si la machine change.
    #
    # ⚠️ Et le chargeur n'a PAS ete debride le 2026-10-14. Ce jour-la le DVCC est passe
    # de 70 a 100 A et DESS de 3,55 a 5,0 kW, ce qui a fait passer P_CHARGE_MAX_KW de
    # 3,55 a 5,0. Comme `night_charge.js` lisait cette clef pour l'apport de la fenetre,
    # il a cru a 10,0 kWh d'apport reseau au lieu de 7,1, et a sous-charge la nuit
    # pendant deux jours. Les deux valeurs se ressemblaient parce qu'elles avaient ete
    # egales, pas parce qu'elles disent la meme chose.
    ("P_CHARGEUR_RESEAU_KW", INST.env("P_CHARGEUR_RESEAU_KW"), "num"),  # chargeur de l'EasySolar, 70 A
    # ⚠️ La puissance de pointe n'est pas tenue jusqu'au bout : le taper du BQ34Z100 la
    # fait decroitre en fin de charge. Mesure du 09/10 : 65 points en deux heures quand
    # la pointe en promettait 87, soit 75 %.
    ("RENDEMENT_FENETRE", INST.env("RENDEMENT_FENETRE"), "num"),
    ("P_RESEAU_MAX_KW", INST.env("P_RESEAU_MAX_KW"), "num"),       # ce que le compteur laisse entrer
    ("P_PV_CRETE_KW", INST.env("P_PV_CRETE_KW"), "num"),        # puissance crete des panneaux
    ("FENETRE_DEBUT_H", INST.env("FENETRE_DEBUT_H"), "num"),        # Happy Heures du contrat Engie
    ("FIN_HEURES_CREUSES_H", INST.env("FIN_HEURES_CREUSES_H"), "num"),    # au-dela, le reseau passe en heures pleines
    # ⚠️ La consommation se MESURE en continu, elle ne se predit pas par un profil : le
    # profil sous-estimait de 23 % les heures du matin. Voir load_tracker.js.
    ("CONSO_FENETRE_MIN", INST.env("CONSO_FENETRE_MIN"), "num"),      # la fenetre glissante de la moyenne
    # ⚠️ Le noeud victron publie a 1 Hz : sans ce pas, 600 points ne couvrent que 10 min
    # et la fenetre declaree au-dessus ne sert a rien. Mesure le 2026-10-12 a 9h.
    ("CONSO_PAS_S", INST.env("CONSO_PAS_S"), "num"),            # un point gardé toutes les N secondes
    # ⚠️ BORNES ETROITES. Le profil est deja au bon niveau (11,77 contre 11,75 kWh
    # mesures) : la mesure ne corrige qu'un ecart modeste. Sans ces bornes, 1 058 W
    # releves a 23h donnaient un besoin de 6,02 kWh pour un reel de 1,1.
    ("CONSO_FACTEUR_MIN", INST.env("CONSO_FACTEUR_MIN"), "num"),
    ("CONSO_FACTEUR_MAX", INST.env("CONSO_FACTEUR_MAX"), "num"),
    # ⚠️ au-dela de cet ecart entre deux mesures, on n'integre pas : Node-RED a redemarre
    # ou la source s'est tue, et integrer inventerait de l'energie vendue.
    ("VENTE_ECART_MAX_H", INST.env("VENTE_ECART_MAX_H"), "num"),
    ("CONSO_COUVERTURE_MIN_MIN", INST.env("CONSO_COUVERTURE_MIN_MIN"), "num"),  # minutes mesurees avant de s'y fier
    ("FENETRE_FIN_H", INST.env("FENETRE_FIN_H"), "num"),
    # ⚠️ LA GRILLE ENTIERE, ET NON LES TROIS TARIFS DU JOUR. Les regles choisissent
    # elles-memes celle qui s'applique, a chaque tick : voir tariff_grid.js. Le
    # renouvellement du 1er decembre 2026 passera donc a minuit, sans redeploiement.
    #
    # Avant le 2026-10-20 le build injectait trois nombres figes, ceux de la grille du
    # jour de la construction. Il fallait donc se souvenir de reconstruire et de deployer
    # le 1er decembre, sinon le pilotage decidait tout decembre avec les prix de novembre,
    # et la decision « geler ou completer la batterie » aurait garde le mauvais signe.
    # Personne ne garantit ce souvenir.
    #
    # Les valeurs et leurs sources restent dans tarifs.json, dont ce depot est
    # proprietaire, par decision d'Olivier le 2026-10-18.
    #
    # Jusqu'au 2026-10-18 ils n'etaient declares NULLE PART : ils vivaient dans les
    # COMMENTAIRES, cites 39 fois dans 9 fichiers, sous la forme d'un raisonnement deja
    # resolu que le code appliquait sans pouvoir le refaire. Deux consequences, les deux
    # mesurees ce jour-la : les commentaires portaient 0,2448 et 0,1998, qui ne sont la
    # grille d'AUCUNE periode connue ; et la marge de la decision « geler plutot que
    # completer » etait donc annoncee a 28 % alors qu'elle valait 13 %.
    ("TARIFS_GRILLES", TARIFS_GRILLES, "str"),
    # ⚠️ CE QU'UN KWH COUTE A LA BATTERIE, et c'est lui qui tranche le gel nocturne.
    #
    # Completer la reserve au reseau est gagnant si et seulement si :
    #
    #     TARIF_HC + usure  <  TARIF_HP        donc  usure < 0,054
    #
    # Le calcul de l'usure, depuis la facture et la datasheet :
    #
    #     pack                        3500 EUR   facture, aussi dans HA
    #     cycles a 90 % de decharge   6000       datasheet US3000C
    #     energie par cycle           9,59 kWh   3 x 3,552 kWh x 0,90
    #     energie cyclable totale    57540 kWh
    #     usure                      0,0608 EUR/kWh
    #
    # 0,0608 contre un seuil de 0,054 : completer est PERDANT de 13 %, donc on gele. La
    # regle calcule desormais cette comparaison au lieu de l'appliquer, et elle
    # basculerait d'elle-meme si Engie creusait l'ecart ou si le pack durait plus
    # longtemps. Le point de bascule est a 7680 cycles.
    ("COUT_USURE_EUR_KWH", INST.env("COUT_USURE_EUR_KWH"), "num"),
    ("PART_PRODUCTEUR", INST.env("PART_PRODUCTEUR"), "num"),      # part du PREP que 3ERL reverse
    # ⚠️ AU-DELA, LE PRIX NE VAUT PLUS RIEN. 3ERL publie toutes les 15 minutes : un prix
    # de plus de trois creneaux est le signe que leur publication est bloquee, pas que
    # RTE tarde. Mesure le 2026-10-15 : leur api.json est reste fige quatre heures et
    # demie pendant que RTE publiait normalement, et leur propre `rte_indispo_depuis`
    # valait `null`. Releve dans le journal d exploitation de l auteur.
    ("PREP_PEREMPTION_MIN", INST.env("PREP_PEREMPTION_MIN"), "num"),    # trois creneaux de 15 min
    # --- la voiture et son carburant
    # ⚠️ LA STATION, PAS UNE MOYENNE. Releve le 2026-10-15, les cinq stations de la
    # commune de l'auteur allaient de 1,990 a 2,279 EUR le litre d'E10 : 15 % d'ecart,
    # davantage que la marge qu'on cherche a mesurer. L'identifiant est celui du flux
    # officiel prix-carburants.gouv.fr.
    ("STATION_CARBURANT_ID", INST.env("STATION_CARBURANT_ID"), "str"),
    ("CARBURANT_VOITURE", INST.env("CARBURANT_VOITURE"), "str"),     # la Sealion 5 DM-i roule a l'E10
    # ⚠️ 100 ET NON 95, depuis le 2026-10-14. A 95 %, la vente s'ouvrait AVANT la fin de
    # la phase de taper, et le courant de charge devenait instable : le surplus part au
    # reseau, revient, repart. Or la datasheet de la jauge BQ34Z100 dit que « les
    # terminaisons prematurees arrivent avec une charge pulsee et des demarrages et
    # arrets aleatoires du courant de charge » : chaque oscillation fait REDEMARRER la
    # qualification a zero. Mesure le 2026-10-08, charge solaire par ciel variable :
    # cinq points de SOC en cinquante minutes, quand le chargeur en fait trente-cinq
    # par heure. Voir BATTERIE.md.
    #
    # ⚠️ EFFET DE BORD ACCEPTE : l'exception « batterie pleine », qui ouvre la vente
    # quand le prix est sous le seuil pour ne pas JETER le surplus, ne se declenchera
    # plus qu'a 100 %. Entre 95 et 100, on ecrete au lieu de vendre a bas prix. C'est
    # le prix a payer pour que la charge se termine.
    ("SOC_PLEINE_PCT", INST.env("SOC_PLEINE_PCT"), "num"),        # la vente ne s'ouvre qu'une fois le taper fini
    # ⚠️ LES PALIERS D'ABSORPTION, releves le 2026-10-15 en chronometrant le temps passe
    # sur chaque pourcentage pendant la fenetre :
    #
    #     41 a 88 %   1,3 min par point    ~4,6 kW   remarquablement stable
    #     89 a 98 %   1,1 a 4,4 min        ~2,7 kW   palier intermediaire
    #     99 %       25,3 min              0,24 kW   un QUART de la fenetre pour UN point
    #
    # Ils servent a PROJETER l'heure ou la batterie cessera d'avaler, donc a ouvrir la
    # vente sur le bon creneau. Rien n'est ecrit dans le GX : son reglage reste a 100 A.
    #
    # ⚠️ RESERVE D'OLIVIER le jour meme : « tu base cela sur des constats, pas sur que ca
    # tienne dans le temps, on voit demain ». Les 13 et 14/10 ne valident rien (reglage
    # modifie le 13, passe de 70 a 100 A le 14 EN PLEINE FENETRE). A rejouer demain avec
    # ces valeurs figees, sans les retoucher, pour la premiere vraie prediction.
    ("PALIERS_CHARGE", INST.env("PALIERS_CHARGE"), "json"),
    # En dessous, la batterie n'avale plus rien d'utile et le surplus doit partir. Large
    # a dessein : l'ecart mesure entre le palier intermediaire et le dernier va de 2,74 a
    # 0,24 kW, donc toute valeur entre 0,3 et 2,5 donne le meme verdict.
    ("ABSORPTION_NEGLIGEABLE_KW", INST.env("ABSORPTION_NEGLIGEABLE_KW"), "num"),
    # ⚠️ A true depuis le 2026-10-06. Le drapeau ne protegeait de rien que le code ne
    # protege deja : sans consommation mesuree ou sans prevision, night_charge.js refuse
    # de conclure, et trois essais le verifient. Le laisser a false ne faisait que
    # retarder de six jours une regle qui n'agira pas avant l'hiver.
    ("CHARGE_NOCTURNE_ACTIVE", INST.env("CHARGE_NOCTURNE_ACTIVE"), "bool"),
    # --- le CPI et le site : du materiel, pas du reglage
    ("CPI_SEUIL_W", INST.env("CPI_SEUIL_W"), "num"),            # seuil du CPI Dold IL5881
    # --- le pack et son BMS
    ("TENSION_NOMINALE_V", INST.env("TENSION_NOMINALE_V"), "num"),     # tension nominale du pack
    ("EQUILIBRAGE_CELL_V", INST.env("EQUILIBRAGE_CELL_V"), "num"),  # seuil Pylontech : une cellule au-dessus
    ("EQUILIBRAGE_ECART_V", INST.env("EQUILIBRAGE_ECART_V"), "num"), # ET un ecart superieur
    ("DEMARRAGE_MARGE_H", INST.env("DEMARRAGE_MARGE_H"), "num"),       # ecart au lever au-dela duquel ce n'est pas un demarrage
    # ⚠️ PORTAL_ID n'est plus ici : il fait partie de ce qui DESIGNE l'installation,
    # avec l'adresse de HA et les services Victron (installation.env_installation), et
    # construire.py le pose dans les variables globales avec eux.
]

# ⚠️ ET LE CONTROLE EST APPELE, pas seulement ecrit. CLAUDE.md : « un controle que
# personne n'appelle ne protege rien ». Si une clef de tarif cessait d'etre injectee, ou
# si son nom divergeait de celui de la grille, les regles liraient `undefined`, donc NaN,
# donc l'arbitrage retomberait silencieusement sur le gel par defaut. Ici le build refuse
# plutot que de deployer ce flux-la.
_noms = {k for k, _, _ in ENV}
# ⚠️ Le type porte par l'onglet doit etre celui que installation.py verifie : sinon une
# valeur verifiee comme nombre partirait comme texte, et Node-RED la lirait autrement.
for _k, _v, _t in ENV:
    if _k in installation.TYPES and installation.TYPES[_k].type_nodered != _t:
        sys.exit(f'{_k} : type {_t} dans ENV, {installation.TYPES[_k].type_nodered} dans installation.py')
if "TARIFS_GRILLES" not in _noms:
    sys.exit('la grille de tarifs est absente de ENV')
# ⚠️ ET LES ANCIENNES CLEFS NE DOIVENT PAS REVENIR A COTE. Deux sources pour un tarif,
# c'est la divergence qui attend : une regle lirait la grille, une autre le nombre fige,
# et rien ne le signalerait. C'est exactement ce qui est arrive a TARIF_HH, reste a 0,035
# sur deux onglets pendant que six portaient 0,03674.
_doublons = sorted(set(_grilles.CLEFS) & _noms)
if _doublons:
    sys.exit('tarif declare DEUX fois, dans la grille et en dur : ' + ', '.join(_doublons))

# ⚠️ La clef s'appelle socBatterie et non soc : « soc » est deja utilise en contexte
# GLOBAL par les onglets « Ignore AC » et « Winter EDF rouge », pour autre chose. Deux
# sens pour un nom finissent toujours par se croiser.
SOC_PATH = {"path": "/Dc/Battery/Soc", "type": "float", "name": "Battery SOC"}
# ⚠️ Le plancher se LIT sur le GX, il ne se declare pas : il y existe deja, et DESS en
# derive son MinimumSoc. Le redeclarer ici en ferait une troisieme definition.
FLOOR_PATH = {"path": "/Settings/CGwacs/BatteryLife/MinimumSocLimit", "type": "float",
              "name": "Minimum SOC (unless grid fails)"}

def onglet(nom, premier, dernier, minutes, heures):
    TAB = f"dess_{nom}"
    n = []
    n.append({"id": TAB, "type": "tab", "label": f"DESS {nom}", "disabled": False,
        "info": (f"Ecrit les creneaux {premier} a {dernier} du planning Dynamic ESS,\n"
                 f"soit la plage « {nom} ».\n\n"
                 f"⚠️ Il ne tourne qu'aux heures {heures} : ailleurs, le calcul serait\n"
                 f"sans objet et l'ecriture sans effet, les creneaux etant passes.\n\n"
                 "Les quatre plages ne se chevauchent pas, donc les quatre onglets\n"
                 "tournent cote a cote sans se coordonner.\n\n"
                 "⚠️ SOURCE : ~/projects/3erl-injection/build_dess.py et les .js a cote.\n"
                 "Une modification faite ici sera perdue au prochain deploiement.\n\n"
                 "Regles, sources et pieges dans REGLES.md.\n"),
        "env": [{"name": k, "value": v, "type": t} for k, v, t in ENV]})
    n.append({"id": f"{nom}_tick", "type": "inject", "z": TAB,
        "name": f"plage {nom}, toutes les 15 min", "props": [{"p": "payload"}],
        "repeat": "", "crontab": f"{minutes} {heures} * * *", "once": True, "onceDelay": "20",
        "topic": "", "payload": "", "payloadType": "date", "x": 160, "y": 100,
        "wires": [[f"{nom}_api"]]})
    # ⚠️ PLUS D'APPEL A 3ERL ICI. L'onglet « source 3ERL » appelle l'API et pose le
    # resultat dans le contexte ; les plages le LISENT. Avant le 2026-10-14, cinq
    # onglets appelaient l'API a cinq instants differents, et rien ne garantissait
    # qu'ils voient le meme prix.
    n.append({"id": f"{nom}_api", "type": "function", "z": TAB,
        "name": "lire le prix pose par la source", "func": read("lire_3erl.js"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 360, "y": 100, "wires": [[f"{nom}_prep"]]})
    n.append({"id": f"{nom}_prep", "type": "change", "z": TAB, "name": f"plage = {nom}",
        # ⚠️ Le prix est deja dans msg, pose par « lire le prix ». Ce noeud n'ajoute
        # plus que le SOC et le nom de la plage.
        "rules": [
            {"t": "set", "p": "soc", "pt": "msg", "to": "#:(memoryOnly)::socBatterie", "tot": "flow"},
            {"t": "set", "p": "plageNom", "pt": "msg", "to": nom, "tot": "str"}],
        "action": "", "property": "", "from": "", "to": "", "reg": False,
        "x": 580, "y": 100,
        "wires": [[f"{nom}_need" if nom == "nuit"
                   else (f"{nom}_fill" if nom == "fenetre" else f"{nom}_consigne")]]})
    # ⚠️ L'ESTIMATION NE CONCERNE QUE LA FENETRE. Elle projette l'heure ou la batterie
    # cessera d'avaler, pour que la vente s'ouvre sur le bon creneau au lieu d'etre
    # constatee un quart d'heure trop tard. Mesure du 2026-10-15 : la batterie a cesse
    # d'avaler a 16h27, la vente ne s'est ouverte qu'a 17h.
    if nom == "fenetre":
        n.append({"id": f"{nom}_fill", "type": "function", "z": TAB,
            "name": "projeter la fin de charge", "func": read("window_fill.js"),
            "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
            "libs": [], "x": 680, "y": 180, "wires": [[f"{nom}_consigne"]]})
    n.append({"id": f"{nom}_consigne", "type": "function", "z": TAB,
        "name": "calculer la consigne", "func": read_tarifs("dess_consignes.js"), "outputs": 1,
        "timeout": 10, "noerr": 0, "initialize": "", "finalize": "", "libs": [],
        "x": 780, "y": 100,
        # ⚠️ DEUX DESTINATAIRES sur la meme sortie : la consigne poursuit son chemin, et
        # l'etat du filet part vers HA en parallele. Le second noeud ne touche pas msg.
        "wires": [[f"{nom}_charge" if nom == "nuit"
                   else (f"{nom}_path" if nom == "matin" else f"{nom}_sched"),
                   f"{nom}_filet"]]})
    # ⚠️ La trajectoire DECROISSANTE ne concerne que le matin : c'est la seule plage ou
    # la cible doit descendre progressivement. Ailleurs elle est constante par nature.
    if nom == "matin":
        n.append({"id": f"{nom}_path", "type": "function", "z": TAB,
            "name": "trajectoire decroissante", "func": read("morning_path.js"),
            "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
            "libs": [], "x": 790, "y": 170, "wires": [[f"{nom}_sched"]]})

    # ⚠️ Le besoin nocturne s'INTEGRE heure par heure : voir night_need.js. Il doit venir
    # AVANT la consigne, qui le traduit en seuil de SOC. Absent du flux le 2026-10-07
    # parce que son cablage n'etait que dans un script ad hoc, pas ici : la regle nuit
    # tournait donc sans lui, et ne gelait jamais.
    if nom == "nuit":
        n.append({"id": f"{nom}_need", "type": "function", "z": TAB,
            "name": "besoin integre jusqu a la reprise", "func": read("night_need.js"),
            "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
            "libs": [], "x": 680, "y": 160, "wires": [[f"{nom}_consigne"]]})

    # ⚠️ La charge nocturne ne concerne QUE la plage nuit : elle ecrit les memes creneaux
    # que la regle de reserve, donc elle vit dans le meme onglet. Les separer obligerait
    # les deux a se coordonner, ce que l'architecture evite partout ailleurs.
    if nom == "nuit":
        n.append({"id": f"{nom}_charge", "type": "function", "z": TAB,
            "name": "faut-il charger en heures creuses ?", "func": read("night_charge.js"),
            "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
            "libs": [], "x": 780, "y": 170, "wires": [[f"{nom}_charge_apply"]]})
        n.append({"id": f"{nom}_charge_apply", "type": "function", "z": TAB,
            "name": "appliquer a la consigne",
            "func": ("// La charge nocturne RELEVE la cible de la plage nuit, elle ne la remplace pas :\n"
                     "// la reserve calculee reste un plancher. Et tant que le drapeau est a false,\n"
                     "// la regle calcule et publie sans rien changer, comme un drapeau d'observation le\n"
                     "// faisait pour l'injection.\n"
                     "const actif = env.get('CHARGE_NOCTURNE_ACTIVE') === true\n"
                     "           || env.get('CHARGE_NOCTURNE_ACTIVE') === 'true';\n"
                     "if (msg.charge && Number.isFinite(msg.chargeTargetSoc)) {\n"
                     "    if (actif && msg.chargeTargetSoc > msg.consigne.soc) {\n"
                     "        msg.consigne.soc = msg.chargeTargetSoc;\n"
                     "        msg.consigne.strategy = 0;          // cible SOC, donc il charge\n"
                     "        msg.consigne.restrictions = 1;      // le reseau vers la batterie est permis\n"
                     "        msg.pourquoi = 'charge en heures creuses : ' + msg.chargeWhy;\n"
                     "    } else if (!actif) {\n"
                     "        msg.pourquoi = msg.pourquoi + ' | charge nocturne SUGGEREE mais inactive';\n"
                     "    }\n"
                     "}\n"
                     "node.status({ fill: msg.charge ? 'yellow' : 'green', shape: 'dot',\n"
                     "    text: (actif ? '' : '[inactif] ') + (msg.chargeWhy || '').slice(0, 42) });\n"
                     # ⚠️ LA SECONDE SORTIE PUBLIE LA DECISION VERS HA. `charge_nocturne` etait
                     # declaree dans `ha_publish.js` et alimentee par PERSONNE : le capteur
                     # existait dans Home Assistant et restait « unknown » a vie. Releve le
                     # 2026-10-16, le jour ou la charge nocturne a recommence a pouvoir se
                     # declencher : elle aurait agi en hiver sans qu'aucun indicateur ne le
                     # montre.
                     #
                     # ⚠️ UNE SORTIE A PART, et non le fil du filet deplace ici. Faire passer
                     # le filet par ce noeud le rendrait muet si la regle de charge echouait,
                     # alors qu'il n'a aucun besoin d'elle.
                     #
                     # La chaine vide quand il n'y a rien a demander : c'est le patron de
                     # `num()` dans le noeud du filet, et HA affiche alors « unknown », ce qui
                     # est la verite. Zero voudrait dire « cible de 0 % ».
                     "const versHa = { topic: 'isno/energie/charge_nocturne',\n"
                     "    payload: (msg.charge && Number.isFinite(msg.chargeTargetSoc))\n"
                     "        ? String(Math.round(msg.chargeTargetSoc * 10) / 10) : '',\n"
                     "    retain: true };\n"
                     "return [msg, versHa];"),
            "outputs": 2, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
            "libs": [], "x": 790, "y": 230,
            "wires": [[f"{nom}_sched"], [f"{nom}_filet_mqtt"]]})
    n.append({"id": f"{nom}_sched", "type": "function", "z": TAB,
        "name": "ecrire les creneaux", "func": read("dess_schedule.js"), "outputs": 2,
        "timeout": 10, "noerr": 0, "initialize": "", "finalize": "", "libs": [],
        "x": 980, "y": 100, "wires": [[f"{nom}_mqtt"], [f"{nom}_log"]]})
    # ⚠️ Le noeud victron-output refuse un chemin a index comme Schedule/3/Soc : il est
    # declare « {schedule} » dans services.json. On ecrit donc par MQTT local, ce qui
    # demande un keepalive, sinon le GX cesse de publier au bout d'une minute.
    n.append({"id": f"{nom}_mqtt", "type": "mqtt out", "z": TAB, "name": "vers le GX",
        "topic": "", "qos": "0", "retain": "false", "respTopic": "", "contentType": "",
        "userProps": "", "correl": "", "expiry": "", "broker": BROKER,
        "x": 1180, "y": 60, "wires": []})
    n.append({"id": f"{nom}_ka", "type": "inject", "z": TAB, "name": "keepalive",
        # Le sujet se compose a l'execution depuis PORTAL_ID : Node-RED ne remplace
        # ${VAR} que dans une propriete ENTIERE, pas au milieu d'un sujet.
        "props": [{"p": "topic", "vt": "jsonata", "v": KEEPALIVE},
                  {"p": "payload", "v": "", "vt": "str"}],
        "repeat": "30", "crontab": "", "once": True, "onceDelay": "8",
        "topic": "", "payload": "", "payloadType": "str",
        "x": 980, "y": 40, "wires": [[f"{nom}_mqtt"]]})
    # ⚠️ L'ETAT DU FILET PART VERS HA, ajoute le 2026-10-10 apres un angle mort.
    #
    # A 14h01, le planning autorisait la vente alors que le PREP valait 48,05, sous le
    # seuil de 50. Un recalcul l'a refermee aussitot : la regle est donc juste, le PREP
    # avait du depasser 50 a un tick precedent puis redescendre. Mais RIEN ne permettait
    # de le verifier apres coup, et c'est cela le defaut.
    #
    # La batterie s'etait videe de 1 055 W pour vendre a 0,0336 le kWh, qu'on rachetera
    # le soir a 0,2448 : environ 0,09 EUR perdus, usure comprise. Petit, mais invisible.
    #
    # ⚠️ `filet_plage` dit QUEL ONGLET a decide en dernier, pas quelle plage court. Au
    # deploiement, les quatre injects portent `once`, donc les quatre onglets calculent
    # d'affilee et le dernier ecrase : « soir » s'affichait a 14h. En regime normal les
    # plages ne se chevauchent pas et le nom est juste.
    n.append({"id": f"{nom}_filet", "type": "function", "z": TAB,
        "name": "l'etat du filet -> HA",
        "func": ("// `retain` pour que HA retrouve l'etat apres un redemarrage, comme le reste.\n"
                 "const f = msg.filet;\n"
                 "if (!f) return null;\n"
                 "const c = msg.cibles || {};\n"
                 "const d = msg.needDetail || {};\n"
                 # ⚠️ AVANT le bloc nocturne, qui s'en sert : un `const` n'est pas remonte.
                 "const B = 'isno/energie/';\n"
                 "const txt = function (x) { return x === null || x === undefined ? '' : String(x); };\n"
                 "const num = function (x) { return Number.isFinite(x) ? String(x) : ''; };\n"
                 # ⚠️ LES VALEURS NOCTURNES NE PARTENT QUE DE L'ONGLET NUIT. Sans ce garde,
                 # la plage matin publiait du vide par-dessus et effacait le diagnostic de la
                 # nuit, juste au moment ou on voulait le relire. Constate au deploiement du
                 # 2026-10-13 : six valeurs passees a vide par un seul tick du matin.
                 # ⚠️ LE PREP PART EN GLOBAL : sell_tracker.js en a besoin pour integrer
                 # le gain en continu, et il vit sur l'onglet des mesures.
                 "if (Number.isFinite(f.prep)) global.set('prepCourant', f.prep);\n"
                 # ⚠️ ET SEULEMENT DANS SES HEURES. Releve par Olivier le 2026-10-13 :
                 # « le SOC a tenir c'est 20 %, c'est irrealiste ». Il avait raison.
                 #
                 # Les injects portent `once`, donc CHAQUE DEPLOIEMENT fait tourner les
                 # quatre onglets, y compris « nuit », a l'heure du deploiement. Calcule a
                 # 16h, le besoin nocturne vaut ZERO : la production prevue de 16h (608 W)
                 # depasse deja la consommation (560 W), le calcul s'arrete a la premiere
                 # heure et ne compte aucune heure de pointe. Le seuil tombe alors au
                 # plancher, 20 %, et ecrase la valeur juste calculee le matin.
                 #
                 # Mesure le jour meme, avec le profil et la prevision reels :
                 #
                 #     calcul a 07h01   pointe 0,714 kWh   couvert a 9h   2 heures
                 #     calcul a 16h01   pointe 0           couvert a 16h  0 heure
                 #     calcul a 23h01   pointe 3 heures comptees
                 #
                 # Le besoin nocturne n'a de sens que calcule PENDANT la nuit. Hors de ses
                 # heures, l'onglet ne publie donc rien plutot qu'un chiffre faux.
                 # ⚠️ LA RESTRICTION HORAIRE A ETE RETIREE le 2026-10-13 : elle masquait le
                 # defaut au lieu de le corriger. Depuis que la pointe vise le MATIN SUIVANT
                 # au lieu de partir de l'heure courante, elle donne la meme reponse a 2h,
                 # 7h ou 16h, et l'onglet peut publier a toute heure.
                 "const nocturne = '" + nom + "' !== 'nuit' ? [] : [\n"
                 "    { topic: B + 'soc_a_tenir_nuit', payload: num(c.socToHoldNight), retain: true },\n"
                 "    { topic: B + 'besoin_pointe_kwh', payload: num(c.peakNeedKwh), retain: true },\n"
                 "    { topic: B + 'reprise_prevue_h', payload: num(d.reprisePrevue), retain: true },\n"
                 "    { topic: B + 'heures_pointe', payload: num(d.heuresPointe), retain: true },\n"
                 "    { topic: B + 'conso_facteur', payload: num(d.facteurConso), retain: true },\n"
                 "    { topic: B + 'seuil_nuit_brut', payload: num(c.socToHoldNightBrut), retain: true },\n"
                 "];\n"
                 "node.status({ fill: f.curtail ? 'yellow' : 'green', shape: 'dot',\n"
                 "    text: (f.curtail ? 'bride : ' : 'vente ouverte, ') + txt(f.raison).slice(0, 38) });\n"
                 "return [[\n"
                 "    { topic: B + 'prep_seuil',   payload: num(f.seuil), retain: true },\n"
                 "    { topic: B + 'filet_bride',  payload: f.curtail ? 'ON' : 'OFF', retain: true },\n"
                 "    { topic: B + 'filet_raison', payload: txt(f.raison) || 'rien ne bride', retain: true },\n"
                 "    { topic: B + 'filet_plage', payload: '" + nom + "', retain: true },\n"
                 "    { topic: B + 'filet_batterie_pleine', payload: f.batteryFull ? 'ON' : 'OFF', retain: true },\n"
                 # ⚠️ LES DEUX CIBLES, trouvees vides le 2026-10-10 a 19h. Elles etaient
                 # DECLAREES dans ha_publish.js, donc Home Assistant creait bien les deux
                 # entites, mais aucun noeud ne leur envoyait jamais de valeur : elles
                 # affichaient « indisponible » depuis le premier jour.
                 #
                 # Ce sont pourtant les deux chiffres qui expliquent les decisions : le
                 # seuil que le gel nocturne tient, et la place laissee pour la fenetre.
                 # Une entite declaree que rien n'alimente est pire qu'une entite absente :
                 # elle donne l'impression d'une mesure qui n'existe pas.
                 "    { topic: B + 'cible_soc_15h', payload: num(c.targetAtWindow), retain: true },\n"
                 # ⚠️ PUBLIE PAR LES QUATRE PLAGES, et non dans le bloc nocturne. Avec
                 # `retain`, une valeur que seule la nuit publierait resterait a ON toute
                 # la journee : c'est la plage qui prend la main qui doit l'eteindre.
                 "    { topic: B + 'gel_actif', payload: c.nightHoldActive ? 'ON' : 'OFF', retain: true },\n"
                 # ⚠️ DE QUOI DIAGNOSTIQUER UNE OSCILLATION DU SEUIL. Releve par Olivier le
                 # 2026-10-13 : 41 % a 3h, 32,5 % a 4h, 40 % a 5h. J'avais attribue l'ecart
                 # a la consommation, et c'etait faux : le facteur est borne a 1,25. La cause
                 # est la reprise solaire qui se decale quand la prevision se reactualise,
                 # ajoutant ou retirant des heures entieres au calcul. Rien ne le publiait.
                 "].concat(nocturne)];"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 790, "y": 300, "wires": [[f"{nom}_filet_mqtt"]]})
    n.append({"id": f"{nom}_filet_mqtt", "type": "mqtt out", "z": TAB, "name": "vers HA",
        "topic": "", "qos": "0", "retain": "true", "respTopic": "", "contentType": "",
        "userProps": "", "correl": "", "expiry": "", "broker": BROKER_HA,
        "x": 1000, "y": 300, "wires": []})
    n.append({"id": f"{nom}_log", "type": "debug", "z": TAB, "name": f"consigne {nom}",
        "active": True, "tosidebar": True, "console": False, "tostatus": False,
        "complete": "payload", "targetType": "msg", "statusVal": "", "statusType": "auto",
        "x": 1180, "y": 140, "wires": []})
    # ⚠️ Le noeud victron-input avec onlyChanges BLOQUE le message quand la valeur n'a
    # pas change : branche en serie, la chaine ne part jamais. Il alimente donc le
    # contexte, et la chaine le lit. Sans onlyChanges, il declencherait tout a chaque
    # mise a jour dbus, soit toutes les cinq secondes.
    n.append({"id": f"{nom}_soc", "type": "victron-input-system", "z": TAB,
        "service": "com.victronenergy.system/0", "path": "/Dc/Battery/Soc",
        "serviceObj": {"service": "com.victronenergy.system/0", "name": "Venus system"},
        "pathObj": SOC_PATH, "initial": "", "name": "SOC", "onlyChanges": True,
        "x": 360, "y": 220, "wires": [[f"{nom}_ctx"]]})
    # ⚠️ Le plancher se LIT sur le GX : il y existe deja, et le redeclarer dans l'onglet
    # en faisait une troisieme definition de la meme verite. Changer le plancher dans la
    # Remote Console laissait alors nos regles calculer avec l'ancienne valeur, sans que
    # rien ne le signale. Releve par Olivier le 2026-10-07.
    n.append({"id": f"{nom}_floor", "type": "victron-input-settings", "z": TAB,
        "service": "com.victronenergy.settings",
        "path": "/Settings/CGwacs/BatteryLife/MinimumSocLimit",
        "serviceObj": {"service": "com.victronenergy.settings", "name": "Venus settings"},
        "pathObj": FLOOR_PATH, "initial": "", "name": "plancher du GX",
        "onlyChanges": True, "x": 360, "y": 300, "wires": [[f"{nom}_floorctx"]]})
    n.append({"id": f"{nom}_floorctx", "type": "change", "z": TAB,
        "name": "-> contexte plancher",
        # ⚠️ GLOBAL : le plancher traverse les onglets, comme toutes les mesures.
        "rules": [{"t": "set", "p": "minimumSocFromGx", "pt": "global",
                   "to": "payload", "tot": "msg"}],
        "action": "", "property": "", "from": "", "to": "", "reg": False,
        "x": 600, "y": 300, "wires": []})
    n.append({"id": f"{nom}_ctx", "type": "change", "z": TAB, "name": "-> contexte socBatterie",
        "rules": [{"t": "set", "p": "#:(memoryOnly)::socBatterie", "pt": "flow",
                   "to": "payload", "tot": "msg"}],
        "action": "", "property": "", "from": "", "to": "", "reg": False,
        "x": 580, "y": 220, "wires": []})
    return n

# ⚠️ Un parametre declare deux fois est une divergence qui attend : les deux copies ne
# resteront pas identiques, et Node-RED garde la derniere sans rien dire. Constate le
# 2026-10-06 sur SOC_PLEINE_PCT. Le build refuse donc.
noms = [k for k, _, _ in ENV]
doublons = sorted({n for n in noms if noms.count(n) > 1})
assert not doublons, f"parametre(s) declare(s) deux fois : {doublons}"

flow = []
def onglet_carburant():
    """Releve le prix du carburant a la station d'Olivier, deux fois par jour.

    ⚠️ POURQUOI DANS LE FLUX ET NON EN DUR. Un kWh mis dans la voiture vaut l'essence
    qu'il evite, entre 0,64 et 0,96 EUR selon l'autonomie reelle, contre 0,175 vendu a
    3ERL au bon prix. C'est la destination la plus rentable de toutes, et le prix du
    carburant decide de l'arbitrage. Il bouge chaque semaine.

    ⚠️ DEUX FOIS PAR JOUR SUFFIT. Mesure le 2026-10-15 : le prix de la station datait de
    29,7 heures. Les stations changent leurs prix tous les un a deux jours, et l'API ne
    propose pas de webhook.

    Source : data.economie.gouv.fr, Ministeres economiques et financiers, Licence
    Ouverte v2. C'est le flux qui alimente prix-carburants.gouv.fr.
    """
    TAB = "dess_carburant"
    API = ("https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/"
           "prix-des-carburants-en-france-flux-instantane-v2/records")
    n = [{"id": TAB, "type": "tab", "label": "Carburant", "disabled": False,
          "info": ("Releve le prix du carburant a la station declaree, deux fois par\n"
                   "jour, depuis le flux officiel du Ministere de l'Economie.\n\n"
                   "Pose `carburant` dans le contexte global et publie vers HA.\n\n"
                   "Engendre par build_dess.py, ne pas editer ici."),
          "env": [{"name": k, "value": v, "type": ty} for k, v, ty in ENV]}]
    n.append({"id": "carb_tick", "type": "inject", "z": TAB,
        "name": "deux fois par jour, 7h12 et 19h12",
        "props": [{"p": "payload"}], "repeat": "", "once": True, "onceDelay": "25",
        "crontab": "12 7,19 * * *", "topic": "", "payload": "", "payloadType": "date",
        "x": 170, "y": 100, "wires": [["carb_url"]]})
    # ⚠️ L'URL SE CONSTRUIT depuis le parametre : la station ne s'ecrit pas dans l'adresse.
    n.append({"id": "carb_url", "type": "function", "z": TAB, "name": "viser la station",
        "func": ("const id = env.get('STATION_CARBURANT_ID');\n"
                 "if (!id) { node.warn('STATION_CARBURANT_ID absent'); return null; }\n"
                 "msg.url = '" + API + "?where=id%3D%22' + id + '%22&limit=1';\n"
                 "return msg;"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 380, "y": 100, "wires": [["carb_api"]]})
    n.append({"id": "carb_api", "type": "http request", "z": TAB,
        "name": "prix carburants, data.economie.gouv.fr", "method": "GET", "ret": "obj",
        "paytoqs": "ignore", "url": "", "tls": "", "persist": False, "proxy": "",
        "insecureHTTPParser": False, "authType": "", "senderr": False, "headers": [],
        "x": 640, "y": 100, "wires": [["carb_pose"]]})
    n.append({"id": "carb_pose", "type": "function", "z": TAB,
        "name": "poser le prix dans le contexte", "func": read("carburant.js"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 900, "y": 100, "wires": [["carb_pub"]]})
    n.append({"id": "carb_pub", "type": "function", "z": TAB, "name": "-> HA",
        "func": ("const c = msg.carburant;\n"
                 "if (!c) return null;\n"
                 "const B = 'isno/energie/';\n"
                 "const num = function (x) { return Number.isFinite(x) ? String(x) : ''; };\n"
                 "const txt = function (x) { return x === null || x === undefined ? '' : String(x); };\n"
                 "return [[\n"
                 "    { topic: B + 'carburant_prix', payload: num(c.prix), retain: true },\n"
                 "    { topic: B + 'carburant_type', payload: txt(c.carburant), retain: true },\n"
                 "    { topic: B + 'carburant_maj', payload: txt(c.maj), retain: true },\n"
                 "    { topic: B + 'carburant_age_h', payload: num(c.ageHeures), retain: true },\n"
                 "    { topic: B + 'carburant_station', payload: txt(c.adresse), retain: true },\n"
                 "]];"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 1120, "y": 100, "wires": [["carb_mqtt"]]})
    n.append({"id": "carb_mqtt", "type": "mqtt out", "z": TAB, "name": "vers HA",
        "topic": "", "qos": "0", "retain": "true", "respTopic": "", "contentType": "",
        "userProps": "", "correl": "", "expiry": "", "broker": BROKER_HA,
        "x": 1310, "y": 100, "wires": []})
    return n


def onglet_source_3erl():
    """L'onglet qui appelle 3ERL, seul, et pose le prix dans le contexte global.

    ⚠️ IL TOURNE AVANT LES PLAGES. Les plages partent aux secondes 10, 20, 30 et 40 de
    la minute 5 ; la source part a la seconde 0. Elle a donc pose le prix quand elles
    le lisent.

    ⚠️ ET IL REESSAIE. 3ERL dit : « Si nous n'avons pas pu obtenir les donnees de RTE,
    nous relancons un appel chaque minute. » Mesure le 2026-10-14 : pour le creneau de
    14h15, l'API n'a bascule qu'a 14h20:14. Sans reessai, on aurait attendu 14h35. Le
    garde evite d'appeler quand on a deja le prix du creneau courant, comme 3ERL le
    demande : « Inutile d'appeler notre API dans les 18 minutes qui suivent
    Heure_Update. »
    """
    TAB = "dess_source_3erl"
    # ⚠️ L'ENV VA SUR LE TAB, comme pour les onglets de plage. Sur un noeud « group »,
    # les fonctions de l'onglet ne le voient pas : env.get rend undefined partout.
    n = [{"id": TAB, "type": "tab", "label": "Source 3ERL", "disabled": False,
          "info": ("Le seul endroit qui appelle https://3erl.fr/api.json.\n\n"
                   "Pose `prep3erl` et `prepCourant` dans le contexte global. Les quatre\n"
                   "onglets DESS les lisent, ils n'appellent plus l'API.\n\n"
                   "Engendre par build_dess.py, ne pas editer ici."),
          "env": [{"name": k, "value": v, "type": ty} for k, v, ty in ENV]}]
    # ⚠️ CHAQUE MINUTE de 5 a 17 apres le quart d'heure. Le garde, lui, decide s'il faut
    # vraiment appeler : on ne bombarde pas l'API, on rattrape un retard de RTE.
    n.append({"id": "src_tick", "type": "inject", "z": TAB,
        "name": "chaque minute, de 5 a 17 apres le quart",
        "props": [{"p": "payload"}], "repeat": "", "once": True, "onceDelay": "12",
        "crontab": "0 5-17,20-32,35-47,50-59 * * * *",
        "topic": "", "payload": "", "payloadType": "date",
        "x": 170, "y": 100, "wires": [["src_garde"]]})
    n.append({"id": "src_garde", "type": "function", "z": TAB,
        "name": "faut-il appeler ?", "func": read("garde_3erl.js"), "outputs": 1,
        "timeout": 10, "noerr": 0, "initialize": "", "finalize": "", "libs": [],
        "x": 420, "y": 100, "wires": [["src_api"]]})
    n.append({"id": "src_api", "type": "http request", "z": TAB,
        "name": "prix et drapeaux 3ERL", "method": "GET", "ret": "obj",
        "paytoqs": "ignore", "url": "https://3erl.fr/api.json", "tls": "",
        "persist": False, "proxy": "", "insecureHTTPParser": False, "authType": "",
        "senderr": False, "headers": [], "x": 620, "y": 100, "wires": [["src_pose"]]})
    n.append({"id": "src_pose", "type": "function", "z": TAB,
        "name": "poser le prix dans le contexte", "func": read("source_3erl.js"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 850, "y": 100, "wires": [["src_pub"]]})
    # ⚠️ LA SOURCE PUBLIE LE PRIX, pas les quatre plages. C'etait le defaut : douze
    # sujets MQTT ecrits par quatre onglets, le dernier gagnant.
    n.append({"id": "src_pub", "type": "function", "z": TAB,
        "name": "l'etat de la source -> HA",
        "func": ("const e = msg.prep3erl;\n"
                 "if (!e) return null;\n"
                 "const B = 'isno/energie/';\n"
                 "const num = function (x) { return Number.isFinite(x) ? String(x) : ''; };\n"
                 "const txt = function (x) { return x === null || x === undefined ? '' : String(x); };\n"
                 "return [[\n"
                 "    { topic: B + 'prep_releve', payload: num(e.prep), retain: true },\n"
                 "    { topic: B + 'prep_heure_update', payload: txt(e.heureUpdate), retain: true },\n"
                 "    { topic: B + 'prep_moyen_jour', payload: num(e.prd4), retain: true },\n"
                 "    { topic: B + 'prep_profil', payload: txt(e.profil), retain: true },\n"
                 "    { topic: B + 'bridage_3erl', payload: e.bridage === 1 ? 'ON' : 'OFF', retain: true },\n"
                 "]];"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 1080, "y": 100, "wires": [["src_mqtt_ha"]]})
    n.append({"id": "src_mqtt_ha", "type": "mqtt out", "z": TAB, "name": "vers HA",
        "topic": "", "qos": "0", "retain": "true", "respTopic": "", "contentType": "",
        "userProps": "", "correl": "", "expiry": "", "broker": BROKER_HA,
        "x": 1290, "y": 100, "wires": []})
    return n


# ⚠️ LA SOURCE 3ERL EN PREMIER, et dans le meme fichier que les plages : elle est
# engendree ici, elle se deploie avec elles, et le controle des fils la couvre.
flow += onglet_source_3erl()
flow += onglet_carburant()
for nom, a, b, minutes, heures in PLAGES:
    flow += onglet(nom, a, b, minutes, heures)

pathlib.Path("flow-dess.json").write_text(json.dumps(flow, ensure_ascii=False, indent=2))

# ⚠️ LE SUIVI DE CONSOMMATION N'EST PLUS ENGENDRE ICI depuis le 2026-11-29 : il vit sur
# l'onglet « Mesures et historiques », que build_mesures.py engendre maintenant en entier.
ids = {n["id"] for n in flow}
for n in flow:
    for sortie in n.get("wires", []):
        for cible in sortie:
            assert cible in ids, f"fil casse : {n['id']} -> {cible}"
print(f"onglets : {len(PLAGES)} plages + 1 source + carburant, noeuds : {len(flow)}")
print("tous les fils pointent sur un noeud existant")
_grilles_dans_flux = json.loads(TARIFS_GRILLES)
print(f"tarifs : {len(_grilles_dans_flux)} grilles dans le flux, "
      f"celle du {TARIFS_EFFET} s'applique aujourd'hui ("
      + ", ".join(f"{c}={TARIFS[c]}" for c in _grilles.CLEFS) + ")")
print("         la bascule se fera seule le "
      + ", le ".join(g["effet"] for g in _grilles_dans_flux
                     if g["effet"] > str(TARIFS_EFFET)))
