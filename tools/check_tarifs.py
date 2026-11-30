"""Refuse que les tarifs de ce depot et ceux de Home Assistant divergent.

⚠️ POURQUOI CE CONTROLE EXISTE. Jusqu'au 2026-10-18, les tarifs d'achat n'etaient
declares NULLE PART dans ce depot. Ils vivaient dans les COMMENTAIRES, cites 39 fois
dans 9 fichiers, sous la forme d'un raisonnement deja resolu que le code appliquait sans
pouvoir le refaire. Et Home Assistant en portait sa propre copie, dans des
`input_number` qui servent a calculer les couts affiches.

Mesure du 2026-10-18, qui a motive ce fichier :

    | tarif          | commentaires du code | Home Assistant | facture, aout 2026 |
    | heures pleines | 0,2448               | 0,2448         | 0,24547            |
    | heures creuses | 0,1998               | 0,1998         | 0,19147            |
    | Happy Heures   | 0,03674 (le build)   | 0,035          | 0,03674            |

Donc trois sources, et AUCUNE des deux premieres ne portait les vraies valeurs sur les
heures pleines et creuses. Consequence directe, mesuree le meme jour : la marge de la
decision « geler plutot que completer la batterie la nuit » etait annoncee a 28 % alors
qu'elle vaut 13 %. Le code se croyait a l'abri deux fois plus qu'il ne l'etait.

QUI EST PROPRIETAIRE. Ce depot, et c'est une decision d'Olivier, le 2026-10-18 :

  « prend pas mqtt tu as raison pour des tarifs qui change 2 fois l'annee faire
    l'inverse si ils sont pas a jour dans ha la faire quand on les changes ici »

Un tarif est une donnee de contrat, pas une mesure : il se declare. Le lire au tick par
MQTT ajouterait un point de panne pour une valeur qui change deux fois par an, et la
panne serait muette. Donc le build declare, HA consomme, et ce controle garantit que la
copie ne derive pas en silence. CLAUDE.md le dit : si une copie est reellement
inevitable, alors la CI refuse la divergence.

Usage :
    python3 tools/check_tarifs.py              compare et refuse (code 1) si ca diverge
    python3 tools/check_tarifs.py --pousser    ecrit les valeurs du build dans HA

⚠️ `--pousser` MODIFIE Home Assistant. Il n'est jamais implicite.
"""
import json
import os
import sys
import urllib.error
import urllib.request

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# La declaration unique de l'installation, a la racine (hors depot). Elle s'appelait
# tools/installation.json jusqu'au 2026-11-29.
CONF = os.environ.get('INSTALLATION', os.path.join(RACINE, 'installation.json'))

# ⚠️ Les tarifs sont des flottants : on ne compare pas avec `==`. Un dix-millieme d'euro
# par kWh est en dessous de ce qu'une facture distingue, et au-dessus du bruit de
# representation d'un flottant.
TOLERANCE = 1e-6


def _module_grilles():
    """Charge tarifs.py par son chemin, depuis tools/ comme depuis la racine.

    ⚠️ PAR SON CHEMIN, et non par `import tarifs` : ce fichier vit dans tools/, donc le
    dossier du depot n'est pas sur le chemin d'import quand on l'appelle d'ailleurs.
    """
    import importlib.util
    chemin = os.path.join(RACINE, 'tarifs.py')
    spec = importlib.util.spec_from_file_location('tarifs_grilles', chemin)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def tarifs_declares(a_la_date=None):
    """Les trois tarifs que ce depot declare, a la date du jour ou a une date donnee.

    ⚠️ ILS NE SONT PLUS LUS DANS LA TABLE ENV. Jusqu'au 2026-10-19 ce controle lisait
    `build_dess.py` par expression reguliere, parce que les tarifs y etaient des
    litteraux. Ils vivent desormais dans tarifs.json, une grille PAR DATE D'EFFET, pour
    qu'une hausse annoncee puisse etre declaree avant d'entrer en vigueur. La lecture par
    regex rendrait maintenant trois valeurs absentes, donc trois divergences, donc un
    refus permanent.
    """
    _, valeurs = _module_grilles().tarifs_en_vigueur(a_la_date)
    return valeurs


def comparer(declares, dans_ha, correspondance):
    """Le coeur du controle, SANS reseau, pour qu'il soit eprouvable.

    Rend la liste des lignes du rapport et la liste des clefs qui divergent.
    """
    lignes = []
    divergences = []
    for clef in sorted(correspondance):
        entite = correspondance[clef]
        brut = declares.get(clef)
        attendu = None
        if brut is not None:
            try:
                attendu = float(brut)
            except ValueError:
                attendu = None
        vu = dans_ha.get(entite)

        if attendu is None:
            verdict = 'PAS DECLAREE DANS LE BUILD'
            divergences.append(clef)
        elif vu is None:
            verdict = 'ABSENTE DE HA'
            divergences.append(clef)
        elif abs(attendu - vu) <= TOLERANCE:
            verdict = 'ok'
        else:
            verdict = 'DIVERGE'
            divergences.append(clef)

        lignes.append({
            'clef': clef,
            'entite': entite,
            'build': attendu,
            'ha': vu,
            'verdict': verdict,
        })
    return lignes, divergences


def jeton_ha(conf):
    """Le jeton longue duree, depuis Vaultwarden. Jamais en dur, jamais dans le depot.

    ⚠️ PAR `bw`, ET NON PAR `secrets.py`. Le module python d'Olivier, documente dans
    CLAUDE.md sous `/home/olivier/secrets.py`, N'EXISTE PLUS : constate le 2026-10-18 en
    ecrivant ce fichier. On passe donc par le client officiel, dont la session vit dans
    `~/.bw-session`, comme CLAUDE.md le decrit par ailleurs.
    """
    import subprocess
    chemin = os.path.expanduser('~/.bw-session')
    if not os.path.exists(chemin):
        raise SystemExit("coffre verrouille : BW_PASSWORD=... bw unlock --passwordenv "
                         "BW_PASSWORD --raw > ~/.bw-session")
    env = dict(os.environ, BW_SESSION=open(chemin).read().strip())
    # ⚠️ `bw get password` REFUSE cette entree : elle n'est pas de type « login », et le
    # client rend « Not a login ». On lit donc l'element entier et on cherche le jeton la
    # ou il peut etre. Constate le 2026-10-18.
    r = subprocess.run(['bw', 'get', 'item', conf['ha_secret']],
                       capture_output=True, text=True, env=env, timeout=60)
    if r.returncode != 0 or not r.stdout.strip():
        raise SystemExit('entree introuvable dans le coffre : ' + r.stderr.strip()[:200])
    item = json.loads(r.stdout)
    jeton = ((item.get('login') or {}).get('password') or '').strip()
    if not jeton:
        for champ in (item.get('fields') or []):
            v = str(champ.get('value') or '')
            if v.startswith('eyJ'):
                jeton = v.strip()
                break
    if not jeton:
        jeton = (item.get('notes') or '').strip()
    if not jeton:
        raise SystemExit("l'entree du coffre ne porte aucun jeton")
    return jeton


def lire_ha(conf, jeton, entites):
    """L'etat de chaque entite, par l'API REST. Rend {entite: valeur} ou la clef manque."""
    vus = {}
    for entite in entites:
        url = conf['ha_url'] + '/api/states/' + entite
        req = urllib.request.Request(url, headers={'Authorization': 'Bearer ' + jeton})
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                etat = json.load(r).get('state')
            vus[entite] = float(etat)
        except (urllib.error.HTTPError, urllib.error.URLError, ValueError, TypeError):
            pass
    return vus


def pousser_ha(conf, jeton, a_poser):
    """Ecrit les valeurs du build dans HA. ⚠️ MODIFIE L'INSTALLATION."""
    poses = []
    for entite, valeur in a_poser:
        url = conf['ha_url'] + '/api/services/input_number/set_value'
        corps = json.dumps({'entity_id': entite, 'value': valeur}).encode()
        req = urllib.request.Request(
            url, data=corps,
            headers={'Authorization': 'Bearer ' + jeton,
                     'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                r.read()
            poses.append((entite, valeur, 'pose'))
        except (urllib.error.HTTPError, urllib.error.URLError) as e:
            poses.append((entite, valeur, 'ECHEC ' + str(e)))
    return poses


def main():
    pousser = '--pousser' in sys.argv[1:]
    doc = json.load(open(CONF, encoding='utf-8'))
    # Vue a plat de ce que cet outil lit : adresse et secret de HA, entites des tarifs.
    conf = {'ha_url': doc['home_assistant']['url'].rstrip('/'),
            'ha_secret': doc.get('acces', {}).get('ha_secret', ''),
            'tarifs_ha': doc['home_assistant']['tarifs']}
    correspondance = conf['tarifs_ha']
    declares = tarifs_declares()
    jeton = jeton_ha(conf)
    dans_ha = lire_ha(conf, jeton, list(correspondance.values()))

    lignes, divergences = comparer(declares, dans_ha, correspondance)

    print(f"{'clef':<22}{'build':>12}{'HA':>12}   verdict")
    for l in lignes:
        b = '-' if l['build'] is None else f"{l['build']:.5f}"
        h = '-' if l['ha'] is None else f"{l['ha']:.5f}"
        print(f"{l['clef']:<22}{b:>12}{h:>12}   {l['verdict']}")

    if not divergences:
        print(f'\n{len(lignes)} tarif(s) : aucune divergence')
        return 0

    print(f'\n{len(divergences)} divergence(s) : ' + ', '.join(divergences))
    print('ce depot est PROPRIETAIRE : la bonne valeur est celle du build')

    if not pousser:
        print('pour mettre Home Assistant a jour : python3 tools/check_tarifs.py --pousser')
        return 1

    a_poser = [(l['entite'], l['build']) for l in lignes
               if l['verdict'] == 'DIVERGE' and l['build'] is not None]
    if not a_poser:
        print("rien a pousser : les divergences ne viennent pas d'un ecart de valeur")
        return 1
    print('\nmise a jour de Home Assistant :')
    for entite, valeur, etat in pousser_ha(conf, jeton, a_poser):
        print(f'  {entite:<40} {valeur:.5f}  {etat}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
