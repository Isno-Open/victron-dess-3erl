"""Eprouve tarifs.py : le choix de la grille, et son INJECTION dans le flux construit.

⚠️ POURQUOI DEUX PARTIES. `en_vigueur()` est pure, donc elle s'eprouve sur des grilles
inventees, sans disque. Mais une fonction juste que personne n'appelle ne protege rien :
la seconde partie verifie que les tarifs de la grille arrivent VRAIMENT dans les
proprietes des onglets, et les mutations 7 et 8 cassent cet appel-la, pas la regle.

⚠️ ET LA DATE NE SE LIT PAS A L'HORLOGE. Un essai qui comparerait la grille retenue
« aujourd'hui » a celle d'aout 2026 passerait au vert jusqu'au 30 novembre et rougirait
le 1er decembre, sans qu'une ligne de code ait change. C'est le defaut corrige le
2026-10-18 dans test-decide.js, ou un essai lisait l'heure courante : il etait rouge
trois heures sur vingt-quatre. Toutes les dates de ce harnais sont donc explicites.
"""
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys

RACINE = os.path.dirname(os.path.abspath(__file__))
CIBLE = os.path.join(RACINE, 'tarifs.py')
BUILD = os.path.join(RACINE, 'build_dess.py')
FLUX = os.path.join(RACINE, 'flow-dess.json')

spec = importlib.util.spec_from_file_location('t', CIBLE)
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)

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


def refuse(label, grilles, quand, dans_le_message=None):
    """Le cas doit LEVER. Un refus silencieux serait pire qu'un mauvais prix."""
    global n, ko
    n += 1
    try:
        t.en_vigueur(grilles, quand)
    except ValueError as e:
        if dans_le_message and dans_le_message not in str(e):
            ko += 1
            print(f'  ECHEC {label}  leve, mais le message ne dit pas '
                  f'{dans_le_message!r} : {e}')
        else:
            print(f'  ok    {label}  ({e})')
        return
    except Exception as e:
        ko += 1
        print(f'  ECHEC {label}  leve {type(e).__name__} et non ValueError : {e}')
        return
    ko += 1
    print(f'  ECHEC {label}  N A PAS LEVE')


G_FEV = {'effet': '2026-02-01', 'TARIF_HP': '0.24575', 'TARIF_HC': '0.19175',
         'TARIF_HH': '0.03702'}
G_AOUT = {'effet': '2026-08-01', 'TARIF_HP': '0.24547', 'TARIF_HC': '0.19147',
          'TARIF_HH': '0.03674'}
G_DEC = {'effet': '2026-12-01', 'TARIF_HP': '0.29252', 'TARIF_HC': '0.22819',
         'TARIF_HH': '0.03674'}
TROIS = [G_FEV, G_AOUT, G_DEC]

print('\n== la grille retenue est la plus recente deja entree en vigueur ==')
check('le 19 octobre, c est celle d aout',
      t.en_vigueur(TROIS, '2026-10-19')[0].isoformat(), '2026-08-01')
# ⚠️ LA VEILLE DU CHANGEMENT, RIEN NE CHANGE. C'est tout l'interet de declarer une
# grille future : elle ne doit pas s'appliquer avant l'heure.
check('le 30 novembre, encore celle d aout',
      t.en_vigueur(TROIS, '2026-11-30')[1]['TARIF_HP'], '0.24547')
check('le 1er decembre, celle de decembre',
      t.en_vigueur(TROIS, '2026-12-01')[1]['TARIF_HP'], '0.29252')
check('  et elle le reste ensuite',
      t.en_vigueur(TROIS, '2027-06-30')[1]['TARIF_HP'], '0.29252')
check('le 15 mars, celle de fevrier',
      t.en_vigueur(TROIS, '2026-03-15')[1]['TARIF_HH'], '0.03702')
check('le jour meme de l effet le plus ancien, celle-la',
      t.en_vigueur(TROIS, '2026-02-01')[0].isoformat(), '2026-02-01')

# ⚠️ L'ORDRE DU FICHIER NE DOIT RIEN DECIDER. Une grille ajoutee en tete par inadvertance
# ne doit pas changer la reponse : le code trie, il ne suppose pas.
print('\n== l ordre du fichier ne change pas la reponse ==')
check('grilles a l envers', t.en_vigueur([G_DEC, G_AOUT, G_FEV], '2026-10-19')[1]['TARIF_HP'],
      '0.24547')
check('grilles melangees', t.en_vigueur([G_AOUT, G_DEC, G_FEV], '2026-10-19')[1]['TARIF_HP'],
      '0.24547')
check('une seule grille', t.en_vigueur([G_AOUT], '2026-10-19')[1]['TARIF_HC'], '0.19147')

print('\n== ce qui doit REFUSER, plutot que deviner ==')
refuse('aucune grille declaree', [], '2026-10-19', 'aucune grille')
# ⚠️ NE PAS RETOMBER SUR LA PLUS ANCIENNE. Une date anterieure a toute grille connue veut
# dire qu'on ne sait pas : repondre quand meme ferait acheter au mauvais prix en silence.
refuse('date anterieure a toute grille', TROIS, '2026-01-31', 'aucune grille en vigueur')
refuse('deux grilles le meme jour', [G_AOUT, dict(G_AOUT)], '2026-10-19', 'deux grilles')
refuse('grille sans date d effet', [{'TARIF_HP': '1', 'TARIF_HC': '1', 'TARIF_HH': '1'}],
       '2026-10-19', 'date illisible')
refuse('date d effet illisible', [dict(G_AOUT, effet='aout 2026')], '2026-10-19',
       'date illisible')
refuse('date demandee illisible', TROIS, 'demain', 'date illisible')
refuse('un tarif absent', [{'effet': '2026-08-01', 'TARIF_HP': '0.2', 'TARIF_HC': '0.1'}],
       '2026-10-19', 'TARIF_HH absente')
refuse('un tarif illisible', [dict(G_AOUT, TARIF_HP='a revoir')], '2026-10-19', 'illisible')
# ⚠️ ZERO PASSE TOUS LES CONTROLES NUMERIQUES, ET IL EST FAUX. Un TARIF_HP nul rendrait
# « completer la batterie au reseau » perdant a coup sur, et un TARIF_HC nul le rendrait
# gagnant a coup sur. Meme piege que `Number('')` qui vaut 0 et non NaN, releve le
# 2026-10-18 dans dess_consignes.js.
refuse('un tarif a zero', [dict(G_AOUT, TARIF_HC='0')], '2026-10-19', "n est pas un tarif")
refuse('un tarif negatif', [dict(G_AOUT, TARIF_HP='-0.2')], '2026-10-19',
       "n est pas un tarif")
refuse('un tarif a None', [dict(G_AOUT, TARIF_HH=None)], '2026-10-19', 'absente')

print('\n== le fichier reel ==')
declare = t.lire()
grilles = declare['grilles']
check('trois grilles declarees', len(grilles), 3)
check('la plus recente prend effet le 1er decembre 2026',
      max(g['effet'] for g in grilles), '2026-12-01')
effet, au_1er_dec = t.en_vigueur(grilles, '2026-12-01')
check('  heures pleines', au_1er_dec['TARIF_HP'], '0.29252')
check('  heures creuses', au_1er_dec['TARIF_HC'], '0.22819')
check('  Happy Heures inchangees', au_1er_dec['TARIF_HH'], '0.03674')
_, au_19_oct = t.en_vigueur(grilles, '2026-10-19')
check('les valeurs du 19 octobre sont celles verifiees a la source',
      [au_19_oct['TARIF_HP'], au_19_oct['TARIF_HC'], au_19_oct['TARIF_HH']],
      ['0.24547', '0.19147', '0.03674'])
check('la puissance souscrite est declaree', declare['puissance_souscrite_kva'], 6)
check('chaque grille porte sa source',
      all(g.get('source') for g in grilles), True)

# ⚠️ LE CALCUL QUI DECIDE DU GEL NOCTURNE, refait ici sur les deux grilles. C'est la
# consequence la plus importante du renouvellement, et elle doit etre visible dans un
# essai et non dans un commentaire : le signe de la comparaison s'inverse.
print('\n== l arbitrage de nuit s inverse au 1er decembre ==')
USURE = 0.0608            # COUT_USURE_EUR_KWH, declare dans build_dess.py
def completer_gagnant(v):
    return float(v['TARIF_HC']) + USURE < float(v['TARIF_HP'])
check('avec la grille d aout, completer est perdant, donc on gele',
      completer_gagnant(au_19_oct), False)
check('avec celle de decembre, completer devient gagnant',
      completer_gagnant(au_1er_dec), True)
check('  et la marge est mince, en centiemes de millieme d euro',
      round((float(au_1er_dec['TARIF_HP'])
             - float(au_1er_dec['TARIF_HC']) - USURE) * 100000), 353)

print('\n== ce qui part dans le flux ==')
# ⚠️ LE TRI S'EPROUVE SUR UN FICHIER DESORDONNE, et c'est pour ca que cette section
# existe. La mutation qui retirait le `sorted` restait VERTE tant qu'on ne regardait que
# le flux reel, parce que tarifs.json est deja dans l'ordre : une mutation equivalente
# sur les donnees du jour ne prouve rien.
desordre = [G_DEC, G_FEV, G_AOUT]
pose = json.loads(t.pour_le_flux(desordre))
check('la grille part triee, quel que soit l ordre du fichier',
      [g['effet'] for g in pose], ['2026-02-01', '2026-08-01', '2026-12-01'])
check('  et chaque entree ne porte que la date et les trois tarifs',
      sorted({c for g in pose for c in g}), sorted(('effet',) + t.CLEFS))
check('  une source ajoutee au fichier ne part PAS dans le flux',
      'source' in t.pour_le_flux([dict(G_AOUT, source='espace client')]), False)
check('  et c est du JSON compact, sans espace inutile',
      ' ' in t.pour_le_flux([G_AOUT]), False)

print('\n== L APPEL : la grille arrive-t-elle dans le flux construit ? ==')
# ⚠️ LE FLUX PORTE LA GRILLE ENTIERE, PLUS LES TROIS TARIFS DU JOUR. Les regles
# choisissent elles-memes, a chaque tick : voir tariff_grid.js et test-tariff-grid.js.
# Avant le 2026-10-20 le build injectait trois nombres figes, et il fallait se souvenir
# de redeployer le 1er decembre. Ici on verifie seulement que ce que le build met dans
# le flux est bien ce que tarifs.json declare, sans rien perdre ni rien ajouter.
flux = json.load(io.open(FLUX, encoding='utf-8'))
env_par_onglet = {}
for noeud in flux:
    if noeud.get('env'):
        env_par_onglet[noeud['id']] = {e['name']: e['value'] for e in noeud['env']}
check('des onglets portent des proprietes', len(env_par_onglet) >= 4, True)
brutes = {env.get('TARIFS_GRILLES') for env in env_par_onglet.values()}
check('tous portent la grille, et la meme', len(brutes) == 1 and brutes != {None}, True)
dans_le_flux = json.loads(brutes.pop())
declarees = t.lire()['grilles']
check('autant de grilles que de declarees', len(dans_le_flux), len(declarees))
check('triees par date d effet',
      [g['effet'] for g in dans_le_flux], sorted(g['effet'] for g in declarees))
# ⚠️ ET RIEN DE PLUS QUE CE QUE LES REGLES LISENT. Les sources et l'abonnement restent
# dans tarifs.json : un flux n'est pas l'endroit ou garder la preuve d'un tarif, et une
# propriete d'onglet se lit dans l'editeur par-dessus l'epaule de n'importe qui.
check('chaque grille ne porte que la date et les trois tarifs',
      sorted({c for g in dans_le_flux for c in g}),
      sorted(('effet',) + t.CLEFS))
par_effet = {g['effet']: g for g in declarees}
check('les valeurs sont celles du fichier, au centieme de millieme',
      all(all(g[c] == par_effet[g['effet']][c] for c in t.CLEFS) for g in dans_le_flux),
      True)

if '--sans-mutations' not in sys.argv:
    print('\n== mutations : le harnais sait-il echouer ? ==')

MUTATIONS = [
    (CIBLE, '1. la grille future s applique tout de suite',
     'passees = [(e, g) for e, g in datees if e <= quand]',
     'passees = list(datees)'),
    (CIBLE, '2. on prend la plus ancienne au lieu de la plus recente',
     'effet, grille = passees[-1]', 'effet, grille = passees[0]'),
    (CIBLE, '3. l ordre du fichier decide',
     'datees.sort(key=lambda c: c[0])', 'pass'),
    (CIBLE, '4. une date anterieure retombe sur la plus ancienne',
     'if not passees:', 'if False:'),
    (CIBLE, '5. un tarif a zero passe',
     'if v <= 0:', 'if False:'),
    (CIBLE, '6. deux grilles le meme jour ne genent plus',
     'if effet in vues:', 'if False:'),
    # ⚠️ LES DEUX SUIVANTES PORTENT SUR L'APPEL, pas sur la regle. CLAUDE.md : « un
    # controle que personne n'appelle ne protege rien ».
    (CIBLE, '7. la grille part dans le flux sans etre triee',
     "sorted(grilles, key=lambda g: g['effet'])", 'grilles'),
    (CIBLE, '8. le flux emporte aussi les sources et l abonnement',
     "[{c: g[c] for c in ('effet',) + CLEFS} for g in", '[dict(g) for g in'),
    # ⚠️ ET CELLE-CI PORTE SUR L'APPEL DANS LE BUILD, pas sur la fonction : si le
    # build cessait d'injecter la grille, les regles liraient `undefined`, donc elles
    # geleraient toutes les nuits sans jamais arbitrer. Le build refuse plutot que de
    # deployer ce flux-la, et c'est ce refus qu'on mute.
    (BUILD, '9. L APPEL : la grille n est plus injectee dans les onglets',
     '    ("TARIFS_GRILLES", TARIFS_GRILLES, "str"),\n', ''),
]

moi = os.path.abspath(__file__)
if '--sans-mutations' not in sys.argv:
    # ⚠️ LE BUILD ECRIT LE FLUX. Les mutations 7 et 8 le relancent, donc elles
    # ecraseraient flow-dess.json : on le met de cote et on le remet, quoi qu'il arrive.
    garde = {}
    for f in (FLUX,):
        garde[f] = io.open(f, encoding='utf-8').read()
    try:
        for fichier, label, avant, apres in MUTATIONS:
            original = io.open(fichier, encoding='utf-8').read()
            if original.count(avant) != 1:
                print(f'  ECHEC {label} : motif absent ou multiple '
                      f'({original.count(avant)})')
                ko += 1
                n += 1
                continue
            io.open(fichier, 'w', encoding='utf-8').write(original.replace(avant, apres))
            try:
                if fichier == BUILD:
                    # la mutation porte sur le build : on le rejoue, puis on relance le
                    # harnais, qui relit le flux produit.
                    r = subprocess.run([sys.executable, BUILD], capture_output=True,
                                       text=True, timeout=120, cwd=RACINE)
                    rouge = r.returncode != 0
                    if not rouge:
                        r = subprocess.run([sys.executable, moi, '--sans-mutations'],
                                           capture_output=True, text=True, timeout=120)
                        rouge = r.returncode != 0
                else:
                    r = subprocess.run([sys.executable, moi, '--sans-mutations'],
                                       capture_output=True, text=True, timeout=120)
                    rouge = r.returncode != 0
            finally:
                io.open(fichier, 'w', encoding='utf-8').write(original)
            n += 1
            if rouge:
                print(f'  ok    {label} -> le harnais rougit')
            else:
                ko += 1
                print(f'  ECHEC {label} -> LE HARNAIS RESTE VERT, '
                      'la mutation n est pas couverte')
    finally:
        # on rejoue le build sain, puis on remet les fichiers de cote par securite
        subprocess.run([sys.executable, BUILD], capture_output=True, text=True,
                       timeout=120, cwd=RACINE)
        for f, contenu in garde.items():
            if io.open(f, encoding='utf-8').read() != contenu:
                io.open(f, 'w', encoding='utf-8').write(contenu)
                print(f'  (flux remis en etat : {os.path.basename(f)})')

print(f'\n  {ko} ECHEC(S) sur {n}' if ko else f'\n  TOUS LES TESTS PASSENT ({n})')
sys.exit(1 if ko else 0)
