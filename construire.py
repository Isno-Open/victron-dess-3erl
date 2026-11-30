"""Construit le flux complet en un seul fichier, `flows.json`, et le contrôle.

Le flux qui tourne sur le GX est UN flux Node-RED, en sept onglets. Il est engendré par
deux scripts, pour des raisons d'histoire : `build_dess.py` (les quatre plages DESS, la
source 3ERL, le carburant) et `build_mesures.py` (les mesures et historiques). Ce script
les lance, réunit leurs produits en un fichier à importer, et refuse de le laisser là si
un contrôle échoue.

Usage : python3 construire.py
"""
import json
import pathlib
import subprocess
import sys

RACINE = pathlib.Path(__file__).resolve().parent
ETAPES = ['build_dess.py', 'build_mesures.py']
PRODUITS = ['flow-dess.json', 'flow-mesures.json']
SORTIE = RACINE / 'flows.json'
# ⚠️ A IMPORTER UNE SEULE FOIS, a la premiere installation : les deux courtiers MQTT auxquels
# le flux renvoie par leur identifiant. Sans eux, les noeuds MQTT importes pointeraient sur
# un courtier inexistant. Ils ne portent AUCUN identifiant de connexion : le nom d'utilisateur
# et le mot de passe du courtier de Home Assistant se saisissent dans l'editeur, et Node-RED
# les garde dans son fichier d'identifiants, hors du flux.
# Ne pas le reimporter sur une installation qui tourne : il remplacerait des courtiers deja
# regles.
COURTIERS = RACINE / 'flows-courtiers.json'
# ⚠️ A IMPORTER UNE SEULE FOIS AUSSI : l'onglet qui donne la main a Node-RED sur Dynamic ESS.
# Le mode 4 (Node-RED) n'existe ni dans le menu du GX (Off / Auto) ni dans VRM : il ne se
# pose que par l'ecriture du reglage. Un bouton, un clic, et c'est fait ; l'onglet peut
# ensuite etre supprime. Le flux, lui, n'ecrit jamais ce reglage.
MODE_DESS = RACINE / 'flows-mode-dess.json'


def lancer(*commande):
    r = subprocess.run([sys.executable, *commande], cwd=RACINE, capture_output=True, text=True)
    print(r.stdout.rstrip())
    if r.returncode != 0:
        print(r.stderr.rstrip(), file=sys.stderr)
        SORTIE.unlink(missing_ok=True)
        sys.exit(f'{commande[0]} a échoué : flows.json n est pas produit')


for etape in ETAPES:
    lancer(etape)

flux = []
for produit in PRODUITS:
    flux += json.loads((RACINE / produit).read_text(encoding='utf-8'))
ids = [n['id'] for n in flux]
doublons = sorted({i for i in ids if ids.count(i) > 1})
if doublons:
    sys.exit(f'identifiant(s) en double entre les produits : {doublons}')

import urllib.parse
sys.path.insert(0, str(RACINE))
import installation
from assembler import assembler
_inst = installation.charger()
# ⚠️ Toutes les variables en UN endroit, le nœud global-config : voir assembler.py.
flux, _erreurs = assembler(flux, _inst.env_installation())
# ⚠️ La position des nœuds se CALCULE depuis les fils (disposer.py), et le flux est refusé
# si deux nœuds se recouvrent encore : c'est ce que l'utilisateur voit en premier.
from disposer import disposer, chevauchements
ONGLETS_ENGENDRES = [n['id'] for n in flux if n['type'] == 'tab' and n['id'] != 'dess_mesures']
disposer(flux, ONGLETS_ENGENDRES)
_err_pos = [f'{o} : {a} recouvre {b}' for o in ONGLETS_ENGENDRES for a, b in chevauchements(flux, o)]
if _err_pos:
    sys.exit('nœuds qui se recouvrent dans l éditeur :\n  - ' + '\n  - '.join(_err_pos))
if _erreurs:
    sys.exit('variables du flux refusées :\n  - ' + '\n  - '.join(_erreurs))
SORTIE.write_text(json.dumps(flux, ensure_ascii=False, indent=2), encoding='utf-8')
_ha = urllib.parse.urlparse(_inst['home_assistant']['url']).hostname
_courtier = lambda i, nom, hote: {
    'id': i, 'type': 'mqtt-broker', 'name': nom, 'broker': hote, 'port': '1883',
    'clientid': '', 'autoConnect': True, 'usetls': False, 'protocolVersion': '4',
    'keepalive': '60', 'cleansession': True, 'autoUnsubscribe': True,
    'birthTopic': '', 'closeTopic': '', 'willTopic': '', 'sessionExpiry': ''}
COURTIERS.write_text(json.dumps([
    _courtier('night_broker', 'GX local', 'localhost'),
    _courtier('ha_broker', 'Mosquitto de HA', _ha),
], ensure_ascii=False, indent=2), encoding='utf-8')

_tab = 'mise_en_service_dess'
MODE_DESS.write_text(json.dumps([
    {'id': _tab, 'type': 'tab', 'label': 'Mise en service DESS', 'disabled': False,
     'info': ("Donne la main a Node-RED sur Dynamic ESS : ecrit DynamicEss/Mode = 4.\n\n"
              "A faire UNE fois, a la mise en service : cliquer sur le bouton du noeud\n"
              "« Dynamic ESS en mode Node-RED », puis verifier sur le GX que\n"
              "Parametres > Configuration Systeme > ESS > Dynamic ESS affiche « Inconnu ».\n"
              "L'onglet peut ensuite etre supprime.\n\n"
              "Pour rendre la main a VRM : le meme noeud avec 0 (arret), puis choisir\n"
              "« Auto » dans le menu du GX.")},
    {'id': 'mes_mode4', 'type': 'inject', 'z': _tab, 'name': 'Dynamic ESS en mode Node-RED',
     'repeat': '', 'crontab': '',
     'once': False, 'onceDelay': '', 'topic': '', 'payload': '{"value": 4}', 'payloadType': 'str',
     # Le sujet se compose depuis PORTAL_ID, la variable globale que flows.json apporte :
     # cet onglet s'importe donc APRES flows.json.
     'props': [{'p': 'payload'},
               {'p': 'topic', 'vt': 'jsonata',
                'v': '"W/" & $env("PORTAL_ID") & "/settings/0/Settings/DynamicEss/Mode"'}],
     'x': 220, 'y': 100, 'wires': [['mes_out']]},
    {'id': 'mes_out', 'type': 'mqtt out', 'z': _tab, 'name': 'vers le GX', 'topic': '', 'qos': '0',
     'retain': 'false', 'respTopic': '', 'contentType': '', 'userProps': '', 'correl': '',
     'expiry': '', 'broker': 'night_broker', 'x': 470, 'y': 100, 'wires': []},
], ensure_ascii=False, indent=2), encoding='utf-8')

# ⚠️ LES CONTROLES PORTENT SUR LE FLUX COMPLET. Sur un seul produit, une clef posée par
# l'autre paraîtrait orpheline, et le contrôle crierait au loup.
lancer('tools/check_env.py', str(SORTIE))
lancer('tools/check_identite.py', str(SORTIE))
lancer('tools/check_contexte.py', str(SORTIE))
onglets = [n['label'] for n in flux if n['type'] == 'tab']
_glob = next(n for n in flux if n['type'] == 'global-config')
print(f'\nflows.json : {len(onglets)} onglets, {len(flux)} nœuds ({", ".join(onglets)})')
print(f'            {len(_glob["env"])} variables globales, à régler dans l éditeur : '
      'Paramètres > Environment')
print('flows-courtiers.json : les deux courtiers MQTT, a importer une seule fois')
print('flows-mode-dess.json : le bouton qui passe Dynamic ESS en mode Node-RED, une seule fois')
