# Fabrique les deux jeux de flux du banc, a partir du flux DEPLOYE.
#
# Les fichiers se cherchent dans le dossier du script, ou dans $BANC_DIR : il faut y
# avoir pose flows-plat.json, le flux lu sur le GX par GET /flows.
#
# ⚠️ TROIS MODIFICATIONS, ET SEULEMENT TROIS, toutes necessaires au banc et declarees :
#   1. les deux courtiers MQTT pointent sur le FAUX broker (`faux-gx`) ;
#   2. les declencheurs horaires sont desarmes (pas de cron), le banc declenche a la main ;
#   3. un onglet « BANC » est ajoute, qui pose le contexte global lu dans un fichier.
# Le code des fonctions, les fils et l'environnement des onglets ne sont PAS touches.
import json, os, pathlib, sys

S = pathlib.Path(os.environ.get('BANC_DIR', pathlib.Path(__file__).resolve().parent))
P = pathlib.Path(os.environ.get("PROJET_DIR", pathlib.Path(__file__).resolve().parent.parent))
deploye = json.loads((S / 'flows-plat.json').read_text())

# Les onglets que `build_dess.py` engendre, reperes par leur nom et non par leur
# identifiant : le deploye porte des identifiants historiques pour deux d'entre eux.
ENGENDRES = {'Source 3ERL', 'Carburant', 'DESS nuit', 'DESS matin', 'DESS fenetre', 'DESS soir'}

ONGLET_BANC = 'banc'
BANC = [
    {'id': ONGLET_BANC, 'type': 'tab', 'label': 'BANC',
     'info': 'Ajoute par le banc. Pose le contexte global lu dans /data/banc-contexte.json.'},
    {'id': 'banc_ctx', 'type': 'inject', 'z': ONGLET_BANC, 'name': 'poser le contexte',
     'props': [{'p': 'payload'}], 'repeat': '', 'crontab': '', 'once': False,
     'payload': '', 'payloadType': 'date', 'x': 160, 'y': 80, 'wires': [['banc_ctx_fn']]},
    {'id': 'banc_ctx_fn', 'type': 'function', 'z': ONGLET_BANC, 'name': 'contexte depuis le fichier',
     'func': ("const fs = global.get('fs');\n"
              "const d = JSON.parse(fs.readFileSync('/data/banc-contexte.json', 'utf8'));\n"
              "Object.keys(d).forEach(k => global.set(k, d[k]));\n"
              "node.status({ fill: 'blue', shape: 'dot', text: Object.keys(d).length + ' clefs' });\n"
              "return null;"),
     'outputs': 1, 'timeout': 10, 'noerr': 0, 'initialize': '', 'finalize': '', 'libs': [],
     'x': 420, 'y': 80, 'wires': [[]]},
]


# ⚠️ LE SOC N'EST PAS UN GLOBAL : il vit dans le contexte de l'ONGLET, sous
# `#:(memoryOnly)::socBatterie`, pose par le noeud `{nom}_ctx` que le noeud Victron
# alimente. Le banc n'a pas de Victron, alors il injecte DANS CE MEME noeud : le chemin
# teste reste celui de la production, seule la source du nombre change.
def injecteurs_soc(flow):
    n = []
    for cible in [x for x in flow if x['type'] == 'change' and x['id'].endswith('_ctx')]:
        nom = cible['id'][:-4]
        n.append({'id': f'banc_soc_{nom}', 'type': 'inject', 'z': cible['z'],
                  'name': 'BANC poser le SOC', 'props': [{'p': 'payload'}],
                  'repeat': '', 'crontab': '', 'once': False,
                  'payload': '', 'payloadType': 'date',
                  'x': 160, 'y': 1040, 'wires': [[f'banc_soc_{nom}_fn']]})
        n.append({'id': f'banc_soc_{nom}_fn', 'type': 'function', 'z': cible['z'],
                  'name': 'BANC le SOC du fichier',
                  'func': ("const fs = global.get('fs');\n"
                           "const d = JSON.parse(fs.readFileSync('/data/banc-contexte.json', 'utf8'));\n"
                           "msg.payload = Number(d.socBatterie);\n"
                           "return msg;"),
                  'outputs': 1, 'timeout': 10, 'noerr': 0, 'initialize': '', 'finalize': '',
                  'libs': [], 'x': 420, 'y': 1040, 'wires': [[cible['id']]]})
    return n


def adapter(flow):
    sortie = []
    for n in flow:
        n = json.loads(json.dumps(n))
        if n['type'] == 'mqtt-broker':
            n['broker'] = 'faux-gx'
            n['port'] = '1883'
            n['name'] = 'BANC ' + n.get('name', '')
            n.pop('credentials', None)
        if n['type'] == 'inject':
            n['repeat'] = ''
            n['crontab'] = ''
            n['once'] = False
        sortie.append(n)
    return sortie


def verifier(flow, nom):
    ids = {n['id'] for n in flow}
    for n in flow:
        for sortie in n.get('wires', []):
            for cible in sortie:
                assert cible in ids, f'{nom} : fil casse {n["id"]} -> {cible}'
        for champ in ('broker', 'z'):
            v = n.get(champ)
            if v and champ == 'z' and n['type'] != 'tab':
                assert v in ids, f'{nom} : {n["id"]} sur un onglet absent {v}'
            # ⚠️ sur un noeud `mqtt-broker`, `broker` est un NOM DE MACHINE, pas une
            # reference : seuls les noeuds mqtt in/out designent un courtier par son id.
            if v and champ == 'broker' and n['type'] != 'mqtt-broker':
                assert v in ids, f'{nom} : {n["id"]} sur un courtier absent {v}'
    # Aucun courtier ne doit viser autre chose que le faux.
    for n in flow:
        if n['type'] == 'mqtt-broker':
            assert n['broker'] == 'faux-gx', f'{nom} : courtier {n["id"]} vise {n["broker"]}'
    print(f'  {nom} : {len(flow)} noeuds, fils et courtiers verifies')


avant = adapter(deploye) + BANC + injecteurs_soc(deploye)
verifier(avant, 'avant')
(S / 'flows-banc-avant.json').write_text(json.dumps(avant, ensure_ascii=False, indent=2))

# APRES : on retire les onglets engendres du deploye, et on met ceux d'aujourd'hui.
noms = {n['id']: n.get('label') for n in deploye if n['type'] == 'tab'}
a_retirer = {i for i, label in noms.items() if label and label.strip() in ENGENDRES}
garde = [n for n in deploye if n['id'] not in a_retirer and n.get('z') not in a_retirer]
neuf = json.loads((P / 'flow-dess.json').read_text())
apres = adapter(garde + neuf) + BANC + injecteurs_soc(garde + neuf)
verifier(apres, 'apres')
(S / 'flows-banc-apres.json').write_text(json.dumps(apres, ensure_ascii=False, indent=2))
print(f'  onglets retires : {sorted(noms[i] for i in a_retirer)}')
