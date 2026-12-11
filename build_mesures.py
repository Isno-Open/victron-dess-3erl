"""Engendre l'onglet « Mesures et historiques » : tout ce qui alimente le contexte global
que les regles DESS lisent (consommation, prevision solaire, etat du BMS, lever du soleil,
gain de la fenetre, cumul vendu).

⚠️ JUSQU'AU 2026-11-29 CET ONGLET VIVAIT SEULEMENT SUR LE GX, fait a la main dans
l'editeur. Le depot n'en engendrait que sept noeuds, et une modification faite sur le GX
n'etait sauvee nulle part. Il a ete sorti par tools/extraire_onglet.py, et il se modifie
maintenant ICI :

  - onglets/mesures.json   le squelette : les noeuds, leurs fils, leur place ;
  - mesures/*.js           le code des noeuds `function` propres a cet onglet ;
  - les .js de la racine   ceux qui servaient deja ailleurs, sans copie ;
  - plus bas               le suivi de consommation et de la vente, ecrit en Python
                           comme le reste du build.

Les valeurs de l'installation (adresse de Home Assistant, position des panneaux,
services Victron) sont des renvois {{clef}} dans le squelette. Depuis le 2026-11-30, ils
ne se resolvent plus en VALEURS mais en LECTURES des variables globales de Node-RED
(installation.env_installation) : un service devient `${VEBUS_SERVICE}`, une adresse un
gabarit `{{{ha_url}}}` que le message porte, pose par l'inject qui declenche la requete.
Changer d'installation se fait alors dans l'editeur, sans reconstruire. Les proprietes de l'onglet sont CALCULEES : exactement les clefs que
ses regles lisent, pas une de plus. Sur le GX, l'onglet en portait 24, dont des valeurs
perimees (TARIF_HH a 0,035, SOC_PLEINE_PCT a 95) que personne ne lisait plus.
"""
import json, pathlib, re, sys

import installation

INST = installation.charger()
read = lambda n: pathlib.Path(n).read_text()

# ⚠️ Un renvoi dans une URL devient un gabarit {{{clef}}} : la requete http le remplit
# depuis msg.clef (triple accolade, sinon Mustache echappe les « / » de l'adresse). Les
# inject qui declenchent ces requetes posent msg.clef depuis les variables globales :
# voir A_POSER plus bas.
DANS_LE_MESSAGE = {
    "ha_url": ("env", "HA_URL"),
    # forecast.solar : /latitude/longitude/inclinaison/azimut/kWc
    "prevision_solaire": ("jsonata",
        '$env("PANNEAUX_LATITUDE") & "/" & $env("PANNEAUX_LONGITUDE") & "/" & '
        '$env("PANNEAUX_INCLINAISON") & "/" & $env("PANNEAUX_AZIMUT") & "/" & '
        '$env("P_PV_CRETE_KW")'),
}
RENVOIS = {
    **{k: "{{{" + k + "}}}" for k in DANS_LE_MESSAGE},
    # Une propriete ENTIERE en ${VAR} : Node-RED la remplace avant de creer le noeud.
    "battery_service": "${BATTERY_SERVICE}",
    "solarcharger_service": "${SOLARCHARGER_SERVICE}",
    "vebus_service": "${VEBUS_SERVICE}",
    # Les noms ne servent qu'a l'affichage dans l'editeur.
    "battery_name": INST["gx"]["battery_name"],
    "solarcharger_name": INST["gx"]["solarcharger_name"],
    "vebus_name": INST["gx"]["vebus_name"],
}


def resoudre(texte):
    """Remplace chaque {{clef}}. Une clef inconnue arrete le build : un renvoi non resolu
    partirait tel quel dans une URL, et la requete echouerait en silence sur le GX."""
    def un(m):
        clef = m.group(1)
        if clef not in RENVOIS:
            sys.exit(f"onglets/mesures.json : renvoi {{{{{clef}}}}} inconnu de build_mesures.py")
        return RENVOIS[clef]
    return re.sub(r"\{\{([a-z_]+)\}\}", un, texte)


# ⚠️ LE SUIVI DE CONSOMMATION, ajoute le 2026-10-12 sur la regle posee par Olivier :
# « il faut pas faire selon un profil mais selon une conso plutot algorithmes que
# deterministe ». Il vit sur l'onglet des mesures, et pose sa moyenne en GLOBAL pour que
# les quatre regles la lisent. Voir load_tracker.js.
def onglet_conso():
    TAB = "dess_mesures"
    n = []
    n.append({"id": "m_load_in", "type": "victron-input-system", "z": TAB,
        "service": "com.victronenergy.system/0", "path": "/Ac/Consumption/L1/Power",
        "serviceObj": {"service": "com.victronenergy.system/0", "name": "Venus system"},
        "pathObj": {"path": "/Ac/Consumption/L1/Power", "type": "float",
                    "name": "Consommation maison L1"},
        "name": "conso maison", "onlyChanges": False, "roundValues": "false",
        "x": 160, "y": 620, "wires": [["m_load_calc"]]})
    # ⚠️ LE GAIN DE LA VENTE, integre en continu. Multiplier les kWh du jour par le PREP
    # courant donnerait un chiffre faux : le 2026-10-12 il est passe de -177 a +275 dans
    # la meme journee. Voir sell_tracker.js.
    n.append({"id": "m_sell_in", "type": "victron-input-system", "z": TAB,
        "service": "com.victronenergy.system/0", "path": "/Ac/Grid/L1/Power",
        "serviceObj": {"service": "com.victronenergy.system/0", "name": "Venus system"},
        "pathObj": {"path": "/Ac/Grid/L1/Power", "type": "float", "name": "Puissance reseau"},
        "name": "puissance reseau", "onlyChanges": False, "roundValues": "false",
        "x": 160, "y": 700, "wires": [["m_sell_sign"]]})
    n.append({"id": "m_sell_sign", "type": "function", "z": TAB,
        "name": "-> watts INJECTES",
        "func": ("// ⚠️ Le GX compte le reseau POSITIF a l'achat : l'injection est donc le negatif,\n"
                 "// et seulement lui. Sans ce signe, on compterait les achats comme des ventes.\n"
                 "const w = Number(msg.payload);\n"
                 "if (!Number.isFinite(w)) return null;\n"
                 "msg.payload = w < 0 ? -w : 0;\n"
                 "return msg;"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 390, "y": 700, "wires": [["m_sell_calc"]]})
    # ⚠️ L'AMORCE. Le compteur Victron a vendu 10,53 kWh entre le 06/10, premier jour de
    # vente avec 3ERL, et la mise en place de ce noeud. Sans amorce, le cumul repartirait
    # de zero a chaque deploiement et le chiffre affiche serait faux.
    #
    # ⚠️ LES CHIFFRES VIENNENT DE 3ERL, PAS DE MOI. Releve par Olivier le 2026-10-13 :
    # son tableau de bord 3ERL donne, pour octobre,
    #
    #     production valorisee   12,5 kWh
    #     valorisation            0,84 EUR    ->  0,0672 EUR/kWh
    #
    # alors que mon comptage sur le compteur Victron donnait 10,53 kWh, soit 19 % de
    # moins. 3ERL lit le compteur ENEDIS au point de livraison et applique le reglement
    # reel : c'est lui qui fait foi, et c'est sur lui que l'amorce se cale.
    #
    # ⚠️ L'ECART DE 19 % N'EST PAS EXPLIQUE. Deux pistes, non departagees : le Victron
    # mesure a l'onduleur et pas au point de livraison, et mon releve de depart (28,77 kWh)
    # a ete pris EN COURS de journee le 06 alors que 3ERL compte le jour entier. Tant que
    # ce n'est pas tranche, le compteur local reste une INDICATION, et 3ERL la reference.
    #
    # ⚠️ Et la courbe de 3ERL passe SOUS ZERO les 09 et 12 octobre : des injections ont eu
    # lieu a PREP negatif, et elles ont coute. Le filet ne les a donc pas toutes arretees.
    # A comprendre, c'est note dans le journal d'exploitation de l'auteur.
    n.append({"id": "m_sell_seed", "type": "inject", "z": TAB,
        "name": "amorcer le cumul vendu", "props": [{"p": "payload"}],
        "repeat": "", "crontab": "", "once": True, "onceDelay": "12",
        "topic": "", "payload": "{\"kwh\":12.5,\"eur\":0.84}", "payloadType": "json",
        "x": 180, "y": 760, "wires": [["m_sell_seed_fn"]]})
    n.append({"id": "m_sell_seed_fn", "type": "function", "z": TAB,
        "name": "si vide, poser",
        "func": ("// ⚠️ ON N'ECRASE PAS un cumul deja accumule : l'amorce ne sert qu'au premier\n"
                 "// demarrage. Sans ce garde, chaque redeploiement remettrait le compteur a 10,53\n"
                 "// et effacerait les ventes depuis.\n"
                 "const vu = Number(global.get('sellTotalKwh'));\n"
                 "const vuE = Number(global.get('sellTotalEur'));\n"
                 "// ⚠️ chaque cumul s'amorce separement : les kWh peuvent etre poses sans que\n"
                 "// les euros le soient, et l'inverse ne doit pas effacer l'autre.\n"
                 "let fait = [];\n"
                 "if (!Number.isFinite(vu) || vu === 0) { global.set('sellTotalKwh', Number(msg.payload.kwh)); fait.push(msg.payload.kwh + ' kWh'); }\n"
                 "if (!Number.isFinite(vuE) || vuE === 0) { global.set('sellTotalEur', Number(msg.payload.eur)); fait.push(msg.payload.eur + ' EUR'); }\n"
                 "node.status(fait.length\n"
                 "    ? { fill: 'blue', shape: 'dot', text: 'amorce : ' + fait.join(', ') }\n"
                 "    : { fill: 'grey', shape: 'ring', text: 'deja compte, on ne touche pas' });\n"
                 "return null;"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 420, "y": 760, "wires": [[]]})
    n.append({"id": "m_sell_calc", "type": "function", "z": TAB,
        "name": "gain de la vente", "func": read("sell_tracker.js"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 620, "y": 700, "wires": [["m_publish"]]})
    n.append({"id": "m_load_calc", "type": "function", "z": TAB,
        "name": "moyenne glissante", "func": read("load_tracker.js"),
        "outputs": 1, "timeout": 10, "noerr": 0, "initialize": "", "finalize": "",
        "libs": [], "x": 400, "y": 620, "wires": [["m_publish"]]})
    return n



squelette = json.loads(resoudre(read("onglets/mesures.json")))
TAB = next(n["id"] for n in squelette if n["type"] == "tab")
flow = []
for n in squelette:
    n = dict(n)
    if "func_fichier" in n:
        code = read(n.pop("func_fichier"))
        if n.pop("func_fin_de_ligne", True) is False:
            code = code[:-1] if code.endswith("\n") else code
        n["func"] = code
    flow.append(n)
flow += onglet_conso()


# ⚠️ CE QUE LA PROJECTION DE LA FENETRE LIT SUR LE GX, ajoute le 2026-11-30. window_fill.js
# lisait ces quatre valeurs en global depuis le 15/10, et RIEN dans le flux ne les posait :
# seuls le banc et rejeu-fenetre.js les fournissaient, si bien que la projection de l'heure
# du plein n'a jamais tourne sur le GX. check_contexte.py le refusait, a raison. Elles se
# LISENT, comme le plancher : les declarer creerait une seconde definition, qui divergerait
# le jour ou l'abonnement ou le reglage DVCC change.
LECTURES_GX = [
    # (id, type de noeud, service, chemin, nom du chemin, clef globale, nom du noeud)
    ("m_gx_aclim", "victron-input-vebus", "${VEBUS_SERVICE}", "/Ac/ActiveIn/CurrentLimit",
     "Active input current limit (A)", "acLimitAFromGx", "limite de courant d entree"),
    ("m_gx_gridv", "victron-input-vebus", "${VEBUS_SERVICE}", "/Ac/ActiveIn/L1/V",
     "Input voltage phase 1 (V)", "gridVoltageFromGx", "tension du reseau"),
    ("m_gx_chglim", "victron-input-ess", "com.victronenergy.settings",
     "/Settings/SystemSetup/MaxChargeCurrent", "DVCC Charge current limit (A)",
     "chargeLimitAFromGx", "courant de charge DVCC"),
    ("m_gx_battv", "victron-input-system", "com.victronenergy.system/0", "/Dc/Battery/Voltage",
     "Battery voltage (V)", "batteryVoltageFromGx", "tension du pack"),
]


def lectures_gx():
    n = []
    for i, (ident, typ, service, chemin, libelle, clef, nom) in enumerate(LECTURES_GX):
        y = 900 + i * 60
        n.append({"id": ident, "type": typ, "z": TAB, "service": service, "path": chemin,
                  "serviceObj": {"service": service, "name": nom},
                  "pathObj": {"path": chemin, "type": "float", "name": libelle},
                  "name": nom, "onlyChanges": True, "roundValues": "false",
                  "x": 160, "y": y, "wires": [[ident + "_ctx"]]})
        n.append({"id": ident + "_ctx", "type": "change", "z": TAB, "name": "-> " + clef,
                  "rules": [{"t": "set", "p": clef, "pt": "global", "to": "payload", "tot": "msg"}],
                  "action": "", "property": "", "from": "", "to": "", "reg": False,
                  "x": 420, "y": y, "wires": []})
    return n


flow += lectures_gx()

# Chaque inject qui declenche une requete a gabarit pose ce que le gabarit attend. Un
# gabarit sans inject qui le remplit partirait vide, et la requete viserait « /api/... ».
par_id = {n["id"]: n for n in flow}
for http in (n for n in flow if n["type"] == "http request"):
    for clef in re.findall(r"\{\{\{([a-z_]+)\}\}\}", http.get("url", "")):
        sources = [n for n in flow if any(http["id"] in s for s in n.get("wires", []))]
        if not sources or any(s["type"] != "inject" for s in sources):
            sys.exit(f"{http.get('name')} : son gabarit {clef} doit etre pose par un inject")
        vt, v = DANS_LE_MESSAGE[clef]
        for s in sources:
            props = s.setdefault("props", [{"p": "payload"}])
            if not any(p["p"] == clef for p in props):
                props.append({"p": clef, "vt": vt, "v": v})

# Les proprietes de l'onglet : exactement ce que ses regles lisent.
lues = []
for n in flow:
    for clef in re.findall(r"env\.get\('([A-Z_0-9]+)'\)", n.get("func", "")):
        if clef not in lues:
            lues.append(clef)
# Ce qui DESIGNE l'installation (GX_NAME, PORTAL_ID...) vit dans le noeud global-config
# (installation.env_installation) : une regle peut le lire, l'onglet ne le redeclare pas.
globales = {nom for nom, _, _ in INST.env_installation()}
inconnues = [k for k in lues if k not in installation.TYPES and k not in globales]
if inconnues:
    sys.exit("lue(s) par l'onglet mais declaree(s) nulle part : " + ", ".join(inconnues))
onglet = next(n for n in flow if n["type"] == "tab")
onglet["env"] = [{"name": k, "value": INST.env(k), "type": installation.TYPES[k].type_nodered}
                 for k in lues if k in installation.TYPES]

ids = {n["id"] for n in flow}
for n in flow:
    for sortie in n.get("wires", []):
        for cible in sortie:
            assert cible in ids, f"fil casse : {n['id']} -> {cible}"
pathlib.Path("flow-mesures.json").write_text(json.dumps(flow, ensure_ascii=False, indent=2))
print(f"onglet Mesures : {len(flow) - 1} noeuds, {len(lues)} proprietes lues ({', '.join(lues)})")
print("tous les fils pointent sur un noeud existant")
