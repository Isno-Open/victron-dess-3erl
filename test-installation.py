"""Essais de installation.py : la déclaration refuse ce qu'elle doit refuser, ET le build
l'appelle vraiment.

⚠️ La seconde moitié compte autant que la première. Un contrôle éprouvé à part, que le
build n'appellerait plus, ne protégerait rien : chaque essai « appelé » lance donc le
VRAI build sur une déclaration cassée, et exige qu'il refuse.
"""
import copy
import json
import os
import pathlib
import subprocess
import sys
import tempfile

import installation

RACINE = pathlib.Path(__file__).resolve().parent
EXEMPLE = json.loads((RACINE / 'installation.example.json').read_text(encoding='utf-8'))
echecs = 0


def verifie(nom, obtenu, attendu):
    global echecs
    ok = obtenu == attendu
    echecs += 0 if ok else 1
    print(('ok   ' if ok else 'ECHEC') + ' ' + nom + ('' if ok else f' : obtenu {obtenu!r}, attendu {attendu!r}'))


def sans(doc, *chemin):
    d = copy.deepcopy(doc)
    cible = d
    for c in chemin[:-1]:
        cible = cible[c]
    del cible[chemin[-1]]
    return d


def avec(doc, valeur, *chemin):
    d = copy.deepcopy(doc)
    cible = d
    for c in chemin[:-1]:
        cible = cible[c]
    cible[chemin[-1]] = valeur
    return d


# --- la règle
verifie('l exemple fourni est accepté', installation.verifier(EXEMPLE), [])
verifie('une valeur d installation absente est refusée',
        any('CAPA_UTILE_KWH' in e for e in installation.verifier(sans(EXEMPLE, 'parametres', 'CAPA_UTILE_KWH'))), True)
verifie('une valeur de méthode absente prend son défaut',
        installation.verifier(sans(EXEMPLE, 'parametres', 'CONSO_PAS_S')) if 'CONSO_PAS_S' in EXEMPLE['parametres'] else [], [])
verifie('un nombre hors bornes est refusé',
        any('hors des bornes' in e for e in installation.verifier(avec(EXEMPLE, 1000, 'parametres', 'SOC_PLEINE_PCT'))), True)
verifie('un nombre écrit en texte est refusé',
        any('un nombre est attendu' in e for e in installation.verifier(avec(EXEMPLE, '10.13', 'parametres', 'CAPA_UTILE_KWH'))), True)
verifie('un booléen écrit en texte est refusé',
        any('true ou false' in e for e in installation.verifier(avec(EXEMPLE, 'true', 'parametres', 'CHARGE_NOCTURNE_ACTIVE'))), True)
verifie('une faute de frappe dans un nom est refusée',
        any('inconnu' in e for e in installation.verifier(avec(EXEMPLE, 1, 'parametres', 'CAPA_UTILE_KHW'))), True)
verifie('une fenêtre inversée est refusée',
        any('précéder' in e for e in installation.verifier(avec(EXEMPLE, 18, 'parametres', 'FENETRE_DEBUT_H'))), True)
verifie('des paliers qui ne vont pas jusqu à 100 % sont refusés',
        any('100' in e for e in installation.verifier(
            avec(EXEMPLE, [{'jusquA': 90, 'kw': 4}], 'parametres', 'PALIERS_CHARGE'))), True)
verifie('une section absente est refusée',
        any('gx' in e for e in installation.verifier(sans(EXEMPLE, 'gx'))), True)
verifie('un champ de section absent est refusé',
        any('panneaux.latitude' in e for e in installation.verifier(sans(EXEMPLE, 'panneaux', 'latitude'))), True)

# --- la traduction vers Node-RED
inst = installation.Installation(EXEMPLE)
verifie('un booléen part en true/false', inst.env('CHARGE_NOCTURNE_ACTIVE') in ('true', 'false'), True)
verifie('les paliers partent en JSON compact', inst.env('PALIERS_CHARGE').startswith('[{"jusquA":'), True)


# --- et le build l'APPELLE : chaque générateur doit refuser une déclaration cassée
def build_refuse(script, doc):
    with tempfile.TemporaryDirectory() as tmp:
        chemin = pathlib.Path(tmp) / 'installation.json'
        chemin.write_text(json.dumps(doc), encoding='utf-8')
        # Le build écrit ses produits dans le dossier courant : on le lance ailleurs, pour
        # ne jamais écraser les vrais flux avec ceux d'une déclaration cassée.
        for f in RACINE.glob('*.js'):
            (pathlib.Path(tmp) / f.name).write_text(f.read_text(encoding='utf-8'), encoding='utf-8')
        for f in ('tarifs.json',):
            (pathlib.Path(tmp) / f).write_text((RACINE / f).read_text(encoding='utf-8'), encoding='utf-8')
        r = subprocess.run([sys.executable, str(RACINE / script)], cwd=tmp,
                           env=dict(os.environ, INSTALLATION=str(chemin), PYTHONPATH=str(RACINE)),
                           capture_output=True, text=True)
        return r.returncode != 0 and 'CAPA_UTILE_KWH' in (r.stderr + r.stdout)


casse = sans(EXEMPLE, 'parametres', 'CAPA_UTILE_KWH')
for script in ('build_dess.py', 'build_mesures.py'):
    if (RACINE / script).exists():
        verifie(f'{script} refuse une déclaration incomplète', build_refuse(script, casse), True)

print(f'\n{echecs} échec(s)')
sys.exit(1 if echecs else 0)
