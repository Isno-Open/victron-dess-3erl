"""Lit et vérifie la déclaration de l'installation : `installation.json`.

⚠️ POURQUOI CE FICHIER EXISTE. Jusqu'au 2026-11-29, les valeurs qui décrivent
l'installation (capacité du pack, puissances, horaires du contrat, identifiant du GX,
position des panneaux, adresse de Home Assistant) étaient écrites dans le code, à quatre
endroits : `build_dess.py`, `build_flow.py`, le flux déployé lui-même pour deux onglets,
et `tools/installation.json`. Deux conséquences, les deux mesurées :

  - le flux ne pouvait pas servir à quelqu'un d'autre sans éditer le code ;
  - les copies divergeaient. Le 2026-11-29, l'onglet « Comptage 3ERL » du GX décidait
    encore avec `SOC_PLEINE_PCT` à 95 quand les onglets DESS étaient à 100.

Ici, une seule déclaration. Le code la lit, et rien d'autre ne porte ces valeurs.

⚠️ ET ELLE REFUSE PLUTÔT QUE DE DEVINER. Une clef absente, un type faux, une valeur hors
de ses bornes : le build s'arrête en disant laquelle. Une valeur manquante qui partirait
dans le flux deviendrait `undefined` dans Node-RED, puis NaN, et NaN traverse tous les
calculs sans lever quoi que ce soit.

Deux familles de valeurs, et la différence compte :

  - INSTALLATION et CONTRAT : ce qui décrit votre matériel et ce que vous avez signé.
    Aucune valeur par défaut : c'est à vous de la déclarer, une valeur d'une autre
    installation serait fausse chez vous sans que rien ne le dise.
  - MÉTHODE : les réglages du calcul (fenêtres de moyenne, bornes de plausibilité).
    Ils ont une valeur par défaut éprouvée, qu'on peut surcharger.

Usage :
    import installation
    inst = installation.charger()            # INSTALLATION=<chemin> pour un autre fichier
    inst.parametre('CAPA_UTILE_KWH')
"""
import json
import os
import pathlib
import sys

RACINE = pathlib.Path(__file__).resolve().parent
CHEMIN = RACINE / 'installation.json'


class Num:
    """Un nombre borné. Les bornes refusent une faute de frappe, pas un choix."""
    def __init__(self, mini, maxi):
        self.mini, self.maxi = mini, maxi

    def verifier(self, nom, v):
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            return f'{nom} : un nombre est attendu, reçu {v!r}'
        if not (self.mini <= v <= self.maxi):
            return f'{nom} : {v} est hors des bornes [{self.mini}, {self.maxi}]'
        return None

    type_nodered = 'num'


class Bool:
    def verifier(self, nom, v):
        return None if isinstance(v, bool) else f'{nom} : true ou false attendu, reçu {v!r}'

    type_nodered = 'bool'


class Texte:
    def verifier(self, nom, v):
        return None if isinstance(v, str) and v.strip() else f'{nom} : un texte non vide est attendu, reçu {v!r}'

    type_nodered = 'str'


class Paliers:
    """Les paliers d'absorption : une liste croissante de {jusquA, kw}."""
    def verifier(self, nom, v):
        if not isinstance(v, list) or not v:
            return f'{nom} : une liste de paliers est attendue'
        precedent = 0
        for p in v:
            if not isinstance(p, dict) or set(p) != {'jusquA', 'kw'}:
                return f'{nom} : chaque palier porte exactement jusquA et kw, reçu {p!r}'
            if not (precedent < p['jusquA'] <= 100) or not (0 < p['kw'] <= 100):
                return f'{nom} : palier {p!r} hors bornes ou non croissant'
            precedent = p['jusquA']
        if precedent != 100:
            return f'{nom} : le dernier palier doit aller jusqu à 100 %'
        return None

    type_nodered = 'json'


# Ce que le flux lit dans les propriétés de ses onglets. L'ordre est celui des onglets.
# (nom, type, défaut) : défaut None = valeur d'installation, à déclarer.
PARAMETRES = [
    # --- le pack, le chargeur, le compteur, les panneaux
    ('CAPA_UTILE_KWH', Num(0.5, 500), None),
    ('P_CHARGE_MAX_KW', Num(0.1, 100), None),
    ('P_CHARGEUR_RESEAU_KW', Num(0.1, 100), None),
    ('RENDEMENT_FENETRE', Num(0.05, 1), None),
    ('P_RESEAU_MAX_KW', Num(0.5, 100), None),
    ('P_PV_CRETE_KW', Num(0.05, 100), None),
    # --- le contrat de fourniture : la fenêtre de recharge et les heures creuses
    ('FENETRE_DEBUT_H', Num(0, 24), None),
    ('FIN_HEURES_CREUSES_H', Num(0, 24), None),
    # --- méthode : la consommation mesurée
    ('CONSO_FENETRE_MIN', Num(1, 240), 30),
    ('CONSO_PAS_S', Num(1, 600), 20),
    ('CONSO_FACTEUR_MIN', Num(0.1, 1), 0.8),
    ('CONSO_FACTEUR_MAX', Num(1, 10), 1.25),
    ('VENTE_ECART_MAX_H', Num(0.01, 24), 0.25),
    ('CONSO_COUVERTURE_MIN_MIN', Num(0, 240), 10),
    ('FENETRE_FIN_H', Num(0, 24), None),
    # (TARIFS_GRILLES vient de tarifs.json, pas d'ici)
    ('COUT_USURE_EUR_KWH', Num(0, 5), None),
    ('PART_PRODUCTEUR', Num(0, 1), None),
    ('PREP_PEREMPTION_MIN', Num(5, 600), 45),
    # --- la voiture
    ('STATION_CARBURANT_ID', Texte(), None),
    ('CARBURANT_VOITURE', Texte(), None),
    # --- le pack
    ('SOC_PLEINE_PCT', Num(50, 100), None),
    ('PALIERS_CHARGE', Paliers(), None),
    ('ABSORPTION_NEGLIGEABLE_KW', Num(0, 100), 0.5),
    ('CHARGE_NOCTURNE_ACTIVE', Bool(), None),
    ('CPI_SEUIL_W', Num(0, 10000), None),
    ('TENSION_NOMINALE_V', Num(12, 1000), None),
    ('EQUILIBRAGE_CELL_V', Num(2, 5), None),
    ('EQUILIBRAGE_ECART_V', Num(0.001, 1), None),
    ('DEMARRAGE_MARGE_H', Num(0, 24), 3),
]
TYPES = {nom: t for nom, t, _ in PARAMETRES}

# Les sections hors paramètres : ce que le build et les outils lisent directement.
SECTIONS = {
    'gx': {
        'portal_id': Texte(),
        'gx_name': Texte(),
        'vebus_service': Texte(),
        'vebus_name': Texte(),
        'battery_service': Texte(),
        'battery_name': Texte(),
        'solarcharger_service': Texte(),
        'solarcharger_name': Texte(),
    },
    'panneaux': {
        'latitude': Num(-90, 90),
        'longitude': Num(-180, 180),
        'inclinaison': Num(0, 90),
        'azimut': Num(-180, 180),
    },
    'home_assistant': {
        'url': Texte(),
    },
}


class Installation:
    def __init__(self, doc):
        self.doc = doc

    def parametre(self, nom):
        if nom not in TYPES:
            raise KeyError(f'{nom} : paramètre inconnu de installation.py')
        p = self.doc.get('parametres', {})
        if nom in p:
            return p[nom]
        defaut = {n: d for n, _, d in PARAMETRES}[nom]
        if defaut is None:
            raise KeyError(f'{nom} : non déclaré')
        return defaut

    def env(self, nom):
        """La valeur telle que Node-RED la porte dans les propriétés d'un onglet."""
        v, t = self.parametre(nom), TYPES[nom]
        if isinstance(t, Bool):
            return 'true' if v else 'false'
        if isinstance(t, Paliers):
            return json.dumps(v, separators=(',', ':'))
        return str(v)

    def env_installation(self):
        """Ce qui désigne CETTE installation, en variables Node-RED : (nom, valeur, type).

        ⚠️ Depuis le 2026-11-30, ces valeurs ne s'écrivent plus dans les nœuds. Elles
        vivent avec les paramètres dans le nœud `global-config` du flux, que l'éditeur de
        Node-RED montre sous Paramètres > Environment, et les nœuds les lisent : sujets
        MQTT par JSONata, URL par gabarit, services Victron par `${...}`. Changer de GX ou
        d'adresse se fait donc dans l'éditeur, sans reconstruire le flux. Le contrôle
        `tools/check_identite.py` refuse qu'une de ces valeurs réapparaisse en dur.
        """
        gx, p = self.doc['gx'], self.doc['panneaux']
        return [
            ('PORTAL_ID', gx['portal_id'], 'str'),
            ('GX_NAME', gx['gx_name'], 'str'),
            ('HA_URL', self.doc['home_assistant']['url'].rstrip('/'), 'str'),
            ('VEBUS_SERVICE', gx['vebus_service'], 'str'),
            ('BATTERY_SERVICE', gx['battery_service'], 'str'),
            ('SOLARCHARGER_SERVICE', gx['solarcharger_service'], 'str'),
            ('PANNEAUX_LATITUDE', str(p['latitude']), 'num'),
            ('PANNEAUX_LONGITUDE', str(p['longitude']), 'num'),
            ('PANNEAUX_INCLINAISON', str(p['inclinaison']), 'num'),
            ('PANNEAUX_AZIMUT', str(p['azimut']), 'num'),
        ]

    def __getitem__(self, section):
        return self.doc[section]


def verifier(doc):
    """Rend la liste des erreurs. PURE : aucune lecture de disque."""
    erreurs = []
    if not isinstance(doc, dict):
        return ['la déclaration doit être un objet JSON']
    params = doc.get('parametres')
    if not isinstance(params, dict):
        erreurs.append('la section « parametres » manque')
        params = {}
    for nom, t, defaut in PARAMETRES:
        if nom in params:
            e = t.verifier(nom, params[nom])
            if e:
                erreurs.append(e)
        elif defaut is None:
            erreurs.append(f'{nom} : non déclaré, et c est une valeur de votre installation')
    inconnus = sorted(k for k in params if k not in TYPES and not k.startswith('_'))
    for k in inconnus:
        erreurs.append(f'{k} : paramètre inconnu (faute de frappe ?)')
    for section, champs in SECTIONS.items():
        s = doc.get(section)
        if not isinstance(s, dict):
            erreurs.append(f'la section « {section} » manque')
            continue
        for champ, t in champs.items():
            if champ not in s:
                erreurs.append(f'{section}.{champ} : non déclaré')
            else:
                e = t.verifier(f'{section}.{champ}', s[champ])
                if e:
                    erreurs.append(e)
    p = {n: (params.get(n) if n in params else d) for n, _, d in PARAMETRES}
    try:
        if p['FENETRE_DEBUT_H'] >= p['FENETRE_FIN_H']:
            erreurs.append('FENETRE_DEBUT_H doit précéder FENETRE_FIN_H')
        if p['CONSO_FACTEUR_MIN'] >= p['CONSO_FACTEUR_MAX']:
            erreurs.append('CONSO_FACTEUR_MIN doit être inférieur à CONSO_FACTEUR_MAX')
    except TypeError:
        pass   # une valeur absente ou mal typée est déjà signalée au-dessus
    return erreurs


def chemin():
    return pathlib.Path(os.environ.get('INSTALLATION', CHEMIN))


def charger(chemin_fichier=None):
    """Lit la déclaration et la vérifie. Arrête le programme sur la première lecture fausse."""
    c = pathlib.Path(chemin_fichier) if chemin_fichier else chemin()
    if not c.exists():
        sys.exit(f'{c} est introuvable : copiez installation.example.json en installation.json, '
                 f'puis déclarez-y votre installation')
    try:
        doc = json.loads(c.read_text(encoding='utf-8'))
    except ValueError as e:
        sys.exit(f'{c} : JSON illisible ({e})')
    erreurs = verifier(doc)
    if erreurs:
        sys.exit(f'{c} refusé :\n  - ' + '\n  - '.join(erreurs))
    return Installation(doc)


if __name__ == '__main__':
    charger()
    print(f'{chemin()} : déclaration complète et dans ses bornes')
