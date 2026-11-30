"""Eprouve tools/check_tarifs.py, sans reseau et sans coffre.

⚠️ POURQUOI CE HARNAIS EXISTE SEPAREMENT DU CONTROLE. `check_tarifs.py` fait deux choses
de nature differente : il LIT (Home Assistant, Vaultwarden, le build) et il COMPARE. La
lecture ne s'eprouve pas hors ligne, la comparaison si, et c'est elle qui decide. Le
contrôle est donc ecrit pour que `comparer()` soit une fonction pure, et c'est elle que
ce harnais attaque.

⚠️ ET LA MUTATION PORTE SUR L'APPEL. CLAUDE.md : « un controle que personne n'appelle ne
protege rien. La mutation doit porter sur l'appel, pas seulement sur la regle. » Les
mutations 5 et 6 ci-dessous cassent le lien entre la comparaison et le code de sortie,
pas la comparaison elle-meme.
"""
import importlib.util
import io
import os
import re
import subprocess
import sys
import tempfile

RACINE = os.path.dirname(os.path.abspath(__file__))
CIBLE = os.path.join(RACINE, 'tools', 'check_tarifs.py')

spec = importlib.util.spec_from_file_location('ct', CIBLE)
ct = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ct)

n = 0
ko = 0


def check(label, got, want):
    global n, ko
    n += 1
    if got != want:
        ko += 1
        print(f'  ECHEC {label}  attendu {want!r}, obtenu {got!r}')
    else:
        print(f'  ok    {label}')


CORR = {'TARIF_HP': 'input_number.tarif_engie_hp',
        'TARIF_HC': 'input_number.tarif_engie_hc',
        'TARIF_HH': 'input_number.tarif_engie_hh'}

print('\n== la comparaison ==')

# le cas sain : les deux cotes disent la meme chose
lignes, div = ct.comparer(
    {'TARIF_HP': '0.24547', 'TARIF_HC': '0.19147', 'TARIF_HH': '0.03674'},
    {'input_number.tarif_engie_hp': 0.24547,
     'input_number.tarif_engie_hc': 0.19147,
     'input_number.tarif_engie_hh': 0.03674}, CORR)
check('tout concorde -> aucune divergence', div, [])
check('  et trois lignes de rapport', len(lignes), 3)
check('  toutes ok', sorted({l['verdict'] for l in lignes}), ['ok'])

# LE CAS REEL DU 2026-10-18 : Home Assistant porte les trois anciennes valeurs
lignes, div = ct.comparer(
    {'TARIF_HP': '0.24547', 'TARIF_HC': '0.19147', 'TARIF_HH': '0.03674'},
    {'input_number.tarif_engie_hp': 0.2448,
     'input_number.tarif_engie_hc': 0.1998,
     'input_number.tarif_engie_hh': 0.035}, CORR)
check('les trois divergent', sorted(div), ['TARIF_HC', 'TARIF_HH', 'TARIF_HP'])
check('  et le rapport le dit sur chacune',
      sorted({l['verdict'] for l in lignes}), ['DIVERGE'])
check('  en gardant la valeur du build comme reference',
      [l['build'] for l in lignes if l['clef'] == 'TARIF_HP'], [0.24547])

# ⚠️ LA TOLERANCE EXISTE PARCE QUE CE SONT DES FLOTTANTS, pas pour absorber un ecart
# reel. Un dixieme de centime par kWh doit etre vu : sur 1000 kWh c'est un euro.
lignes, div = ct.comparer({'TARIF_HP': '0.24547'},
                          {'input_number.tarif_engie_hp': 0.24547000001},
                          {'TARIF_HP': CORR['TARIF_HP']})
check('un bruit de flottant passe', div, [])
lignes, div = ct.comparer({'TARIF_HP': '0.24547'},
                          {'input_number.tarif_engie_hp': 0.2455},
                          {'TARIF_HP': CORR['TARIF_HP']})
check('trois millions_iemes d euro NE passent PAS', div, ['TARIF_HP'])

print('\n== les absences, qui ne doivent pas passer pour des accords ==')
lignes, div = ct.comparer({}, {'input_number.tarif_engie_hp': 0.2448},
                          {'TARIF_HP': CORR['TARIF_HP']})
check('pas declaree dans le build -> refus', div, ['TARIF_HP'])
check('  et le verdict le nomme', lignes[0]['verdict'], 'PAS DECLAREE DANS LE BUILD')

lignes, div = ct.comparer({'TARIF_HP': '0.24547'}, {}, {'TARIF_HP': CORR['TARIF_HP']})
check('absente de HA -> refus', div, ['TARIF_HP'])
check('  et le verdict le nomme', lignes[0]['verdict'], 'ABSENTE DE HA')

# ⚠️ UNE VALEUR ILLISIBLE N'EST PAS UNE VALEUR EGALE. Si la table du build portait une
# chaine non numerique, `float()` leve, et le contrôle doit refuser, pas passer.
lignes, div = ct.comparer({'TARIF_HP': 'a revoir'},
                          {'input_number.tarif_engie_hp': 0.2448},
                          {'TARIF_HP': CORR['TARIF_HP']})
check('valeur illisible dans le build -> refus', div, ['TARIF_HP'])

print('\n== la lecture des tarifs declares ==')
# ⚠️ ILS NE VIENNENT PLUS DE LA TABLE ENV. Jusqu'au 2026-10-19 ce contrôle lisait
# build_dess.py par expression reguliere. Les tarifs vivent desormais dans tarifs.json,
# une grille PAR DATE D'EFFET, pour qu'une hausse annoncee soit declarable avant d'entrer
# en vigueur. Voir test-tarifs.py pour le choix de la grille lui-meme.
declares = ct.tarifs_declares()
check('les trois tarifs sont rendus', sorted(declares),
      ['TARIF_HC', 'TARIF_HH', 'TARIF_HP'])
check('et rien d autre, le contrôle ne compare que ceux-la', len(declares), 3)
# ⚠️ LA DATE EST EXPLICITE. Comparer a « la grille d'aujourd'hui » rendrait cet essai
# vert jusqu'au 30 novembre et rouge le 1er decembre, sans qu'une ligne ait change.
a_decembre = ct.tarifs_declares('2026-12-01')
check('une date donnee choisit sa grille', a_decembre['TARIF_HP'], '0.29252')
check('  et ce n est pas celle du 19 octobre',
      ct.tarifs_declares('2026-10-19')['TARIF_HP'], '0.24547')
# ⚠️ ON N'IMPORTE PAS LE BUILD : `build_dess.py` ecrit le flux et affiche son
# compte-rendu des l'import. Le contrôle passe donc par tarifs.py, qui n'a aucun effet.
src = io.open(CIBLE, encoding='utf-8').read()
check('le contrôle n importe PAS le build', 'import build_dess' in src, False)

print('\n== L APPEL : le code de sortie dit-il la divergence ? ==')
# ⚠️ C'EST ICI QUE SE JOUE L'UTILITE DU CONTROLE. `comparer()` peut etre parfaite et le
# programme rendre 0 quand meme : alors personne ne voit rien. On remplace donc les
# seules parties qui touchent le reseau et le coffre, et on appelle `main()` pour de
# vrai, comme la ligne de commande le fait.
_vrai_jeton, _vrai_lire, _vrais_declares = ct.jeton_ha, ct.lire_ha, ct.tarifs_declares
ct.jeton_ha = lambda conf: 'faux-jeton'


def _simule(declares, dans_ha):
    ct.tarifs_declares = lambda chemin=None: declares
    ct.lire_ha = lambda conf, jeton, entites: dans_ha
    garde = sys.argv
    sys.argv = [garde[0]]          # jamais --pousser dans un essai
    try:
        return ct.main()
    finally:
        sys.argv = garde


BUILD_OK = {'TARIF_HP': '0.24547', 'TARIF_HC': '0.19147', 'TARIF_HH': '0.03674'}
HA_OK = {'input_number.tarif_engie_hp': 0.24547,
         'input_number.tarif_engie_hc': 0.19147,
         'input_number.tarif_engie_hh': 0.03674}
HA_VIEUX = {'input_number.tarif_engie_hp': 0.2448,
            'input_number.tarif_engie_hc': 0.1998,
            'input_number.tarif_engie_hh': 0.035}
check('tout concorde -> code 0', _simule(BUILD_OK, HA_OK), 0)
check('ca diverge -> code 1', _simule(BUILD_OK, HA_VIEUX), 1)
check('HA muet -> code 1', _simule(BUILD_OK, {}), 1)
ct.jeton_ha, ct.lire_ha, ct.tarifs_declares = _vrai_jeton, _vrai_lire, _vrais_declares

if '--sans-mutations' not in sys.argv:
    print('\n== mutations : le contrôle sait-il echouer ? ==')
MUTATIONS = [
    ('1. la tolerance avale tout',
     'elif abs(attendu - vu) <= TOLERANCE:', 'elif True:'),
    ('2. une divergence n est plus comptee',
     "            verdict = 'DIVERGE'\n            divergences.append(clef)",
     "            verdict = 'DIVERGE'"),
    ('3. une absence de HA passe pour un accord',
     "            verdict = 'ABSENTE DE HA'\n            divergences.append(clef)",
     "            verdict = 'ok'"),
    ('4. les tarifs declares ne sont plus lus',
     "    _, valeurs = _module_grilles().tarifs_en_vigueur(a_la_date)\n    return valeurs",
     "    return {}"),
    ('5. L APPEL : le code de sortie ne dit plus la divergence',
     "    if not divergences:\n        print(f'\\n{len(lignes)} tarif(s) : aucune divergence')\n        return 0",
     "    if True:\n        print(f'\\n{len(lignes)} tarif(s) : aucune divergence')\n        return 0"),
    ('6. L APPEL : la comparaison n est plus faite du tout',
     "    lignes, divergences = comparer(declares, dans_ha, correspondance)",
     "    lignes, divergences = comparer(declares, dans_ha, {})"),
]
original = io.open(CIBLE, encoding='utf-8').read()
moi = os.path.abspath(__file__)
# ⚠️ LE PROCESSUS RELANCE NE DOIT PAS MUTER A SON TOUR. Sans ce drapeau, chaque mutation
# relance un harnais qui relance six harnais : la recursion saturerait la machine.
for label, avant, apres in ([] if '--sans-mutations' in sys.argv else MUTATIONS):
    if original.count(avant) != 1:
        print(f'  ECHEC {label} : motif absent ou multiple ({original.count(avant)})')
        ko += 1
        n += 1
        continue
    io.open(CIBLE, 'w', encoding='utf-8').write(original.replace(avant, apres))
    try:
        r = subprocess.run([sys.executable, moi, '--sans-mutations'],
                           capture_output=True, text=True, timeout=120)
        rouge = r.returncode != 0
    finally:
        io.open(CIBLE, 'w', encoding='utf-8').write(original)
    n += 1
    if rouge:
        print(f'  ok    {label} -> le harnais rougit')
    else:
        ko += 1
        print(f'  ECHEC {label} -> LE HARNAIS RESTE VERT, la mutation n est pas couverte')

print(f'\n  {ko} ECHEC(S) sur {n}' if ko else f'\n  TOUS LES TESTS PASSENT ({n})')
sys.exit(1 if ko else 0)
