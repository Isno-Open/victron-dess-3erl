"""Essais de l'assemblage des variables (assembler.py) et du contrôle des valeurs en dur
(tools/check_identite.py), mutations comprises.

⚠️ CLAUDE.md : un contrôle qu'on n'a pas vu échouer ne protège rien, et la mutation doit
porter sur l'APPEL. La dernière partie construit donc le flux dans une copie du dépôt,
remet une valeur en dur dans le build, et exige que construire.py refuse ; puis retire
l'appel du contrôle, et exige que le même défaut passe. Si les deux donnent le même
résultat, l'appel ne sert à rien.

Usage : python3 test-assembler.py
"""
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile

RACINE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(RACINE))
sys.path.insert(0, str(RACINE / 'tools'))
from assembler import assembler  # noqa: E402
import check_identite  # noqa: E402

ok, ko = 0, 0


def check(titre, condition, detail=''):
    global ok, ko
    if condition:
        ok += 1
        print('  ok   %s' % titre)
    else:
        ko += 1
        print('  KO   %s%s' % (titre, ('\n       ' + str(detail)) if detail else ''))


def tab(i, label, **env):
    return {'id': i, 'type': 'tab', 'label': label,
            'env': [{'name': k, 'value': v, 'type': 'num'} for k, v in env.items()]}


print('assemblage')
flux, err = assembler([tab('a', 'A', X='1'), tab('b', 'B', X='1')], [('PORTAL_ID', 'abc', 'str')])
g = [n for n in flux if n['type'] == 'global-config']
check('un seul nœud global-config', len(g) == 1)
check('il porte les variables des onglets ET de l installation',
      {e['name'] for e in g[0]['env']} == {'X', 'PORTAL_ID'}, g)
check('les onglets ne portent plus rien', all('env' not in n for n in flux if n['type'] == 'tab'))
check('aucune erreur sur des onglets d accord', err == [], err)

_, err = assembler([tab('a', 'A', X='1'), tab('b', 'B', X='2')], [])
check('deux valeurs pour une variable : refusé', len(err) == 1 and 'X' in err[0], err)

_, err = assembler([tab('a', 'A', PORTAL_ID='zzz')], [('PORTAL_ID', 'abc', 'str')])
check('une variable posée par un onglet ET par l installation : refusé', len(err) == 1, err)

_, err = assembler([{'id': 'g', 'type': 'global-config', 'env': []}], [])
check('un second global-config : refusé', len(err) == 1, err)

print('valeurs en dur')
interdites = ['abcdef012345', 'com.victronenergy.vebus/275']
propre = [{'id': 'g', 'type': 'global-config', 'env': [{'name': 'PORTAL_ID', 'value': 'abcdef012345'}]},
          {'id': 'k', 'type': 'inject', 'props': [{'v': '"R/" & $env("PORTAL_ID")'}]}]
check('la valeur dans global-config seulement : accepté', check_identite.trouver(propre, interdites) == [])
sale = propre + [{'id': 'v', 'type': 'victron-input-vebus', 'service': 'com.victronenergy.vebus/275'}]
check('un service Victron écrit dans un nœud : trouvé', len(check_identite.trouver(sale, interdites)) == 1)

print('appel, dans construire.py (copie du dépôt)')
if not (RACINE / 'installation.json').exists():
    print('  --   installation.json absent : partie sautée')
else:
    def construire(mutations):
        d = pathlib.Path(tempfile.mkdtemp(prefix='assembler-'))
        shutil.copytree(RACINE, d / 'r', ignore=shutil.ignore_patterns('.git', 'sauvegardes', 'retires'))
        r = d / 'r'
        for fichier, avant, apres in mutations:
            t = (r / fichier).read_text()
            assert avant in t, f'mutation sans effet sur {fichier} : {avant[:40]}'
            (r / fichier).write_text(t.replace(avant, apres, 1))
        p = subprocess.run([sys.executable, 'construire.py'], cwd=r, capture_output=True, text=True)
        return p.returncode, p.stdout + p.stderr, r

    code, sortie, r = construire([])
    check('le dépôt tel quel se construit', code == 0, sortie[-400:])
    if code == 0:
        f = json.loads((r / 'flows.json').read_text())
        check('flows.json porte le global-config', any(n['type'] == 'global-config' for n in f))

    portal = json.loads((RACINE / 'installation.json').read_text())['gx']['portal_id']
    en_dur = ('build_dess.py', "KEEPALIVE = '\"R/\" & $env(\"PORTAL_ID\") & \"/keepalive\"'",
              f"KEEPALIVE = '\"R/{portal}/keepalive\"'")
    code, sortie, _ = construire([en_dur])
    check('l identifiant du GX remis en dur : construire.py refuse', code != 0, sortie[-300:])
    sans_appel = ('construire.py', "lancer('tools/check_identite.py', str(SORTIE))", 'pass')
    code, sortie, _ = construire([en_dur, sans_appel])
    check('MUTATION, appel retiré : le même défaut passe', code == 0, sortie[-300:])

    sans_disposition = ('construire.py', 'disposer(flux, ONGLETS_ENGENDRES)', 'pass')
    code, sortie, _ = construire([sans_disposition])
    check('MUTATION, mise en page retirée : construire.py refuse les nœuds qui se recouvrent',
          code != 0 and 'recouvre' in sortie, sortie[-300:])

print(f'\n{ok} ok, {ko} KO')
sys.exit(1 if ko else 0)
