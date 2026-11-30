"""Essais de `tools/check_env.py`, mutations comprises.

⚠️ CE QUI EST EPROUVE ICI N'EST PAS SEULEMENT LA REGLE, C'EST QU'ELLE SAIT REFUSER.
CLAUDE.md : un controle qui ne peut pas echouer est pire qu'un controle absent, et la
mutation doit porter sur l'APPEL, pas seulement sur la regle. Chaque mutation ci-dessous
casse une ligne precise de l'outil et exige que le resultat change.

Usage : python3 test-check-env.py
"""
import json
import pathlib
import re
import subprocess
import sys
import tempfile

TOOL = pathlib.Path(__file__).parent / 'tools' / 'check_env.py'
WORK = pathlib.Path(tempfile.mkdtemp(prefix='check-env-'))

ok, ko = 0, 0


def tab(ident, label, **env):
    return {'id': ident, 'type': 'tab', 'label': label,
            'env': [{'name': k, 'value': v} for k, v in env.items()]}


def fn(ident, z, name, code):
    return {'id': ident, 'type': 'function', 'z': z, 'name': name, 'func': code}


def run(flow, tool=TOOL):
    """Lance l'outil sur un flux et rend (code de sortie, sortie)."""
    path = WORK / ('flow-%d.json' % abs(hash(json.dumps(flow, sort_keys=True))))
    path.write_text(json.dumps(flow))
    r = subprocess.run([sys.executable, str(tool), str(path)],
                       capture_output=True, text=True)
    return r.returncode, r.stdout


def mutate(label, pattern, replacement):
    """Fabrique une copie de l'outil avec UNE ligne cassee, et rend son chemin."""
    src = TOOL.read_text()
    out = re.sub(pattern, replacement, src, count=1)
    assert out != src, 'la mutation « %s » n a rien remplace' % label
    path = WORK / ('mutant-%s.py' % label)
    path.write_text(out)
    return path


def check(titre, condition, detail=''):
    global ok, ko
    if condition:
        ok += 1
        print('  ok   %s' % titre)
    else:
        ko += 1
        print('  KO   %s%s' % (titre, ('\n       ' + detail) if detail else ''))


# --- Les flux d'essai ------------------------------------------------------------
LECTURE = "const p = env.get('TARIF_HH');\nreturn msg;"
COMMENTAIRE = "// le seuil vient de env.get('TARIF_HH'), pas d ici\nreturn msg;"

# Deux onglets, la meme valeur : rien a signaler.
aligne = [tab('t1', 'A', TARIF_HH='0.03674'), tab('t2', 'B', TARIF_HH='0.03674'),
          fn('n1', 't1', 'lit', LECTURE), fn('n2', 't2', 'lit', LECTURE)]

# Deux valeurs, et les deux cotes la LISENT : une decision est prise sur une valeur perimee.
divergent = [tab('t1', 'A', TARIF_HH='0.035'), tab('t2', 'B', TARIF_HH='0.03674'),
             fn('n1', 't1', 'lit', LECTURE), fn('n2', 't2', 'lit', LECTURE)]

# Deux valeurs, mais un seul cote la lit : divergence DORMANTE, pas une decision fausse.
dormant = [tab('t1', 'A', TARIF_HH='0.035'), tab('t2', 'B', TARIF_HH='0.03674'),
           fn('n1', 't1', 'lit', LECTURE)]

# Le piege du 2026-10-16 : un COMMENTAIRE qui cite `env.get`. Ce n'est pas une lecture.
commente = [tab('t1', 'A', TARIF_HH='0.035'), tab('t2', 'B', TARIF_HH='0.03674'),
            fn('n1', 't1', 'lit', LECTURE), fn('n2', 't2', 'commentaire', COMMENTAIRE)]

# « 0.7 » et « 0.70 » sont la MEME valeur, ecrite autrement.
ecriture = [tab('t1', 'A', PART_PRODUCTEUR='0.7'), tab('t2', 'B', PART_PRODUCTEUR='0.70'),
            fn('n1', 't1', 'lit', "env.get('PART_PRODUCTEUR');"),
            fn('n2', 't2', 'lit', "env.get('PART_PRODUCTEUR');")]


# --- Le second controle : une clef LUE que personne ne declare ---------------------
#
# ⚠️ C'EST LE DEFAUT QUI NE LAISSE AUCUNE TRACE, et le controle n'en voyait rien avant le
# 2026-10-16. `PLANCHER_SOC` avait quitte les onglets, deux regles continuaient de le
# demander, et elles calculaient sur NaN depuis des jours.

# Une clef lue sur un onglet qui ne la declare pas : la regle calcule sur NaN.
non_declaree = [tab('t1', 'A'), fn('n1', 't1', 'lit le plancher',
                                   "const f = Number(env.get('PLANCHER_SOC'));\nreturn msg;")]

# ⚠️ LE VOISIN NE COMPTE PAS. Les proprietes sont PROPRES A CHAQUE ONGLET : une clef
# declaree sur l'onglet B ne sert a rien a un noeud de l'onglet A. Un controle qui
# regarderait la declaration globalement laisserait passer exactement ce cas.
declaree_ailleurs = [tab('t1', 'A'), tab('t2', 'B', PLANCHER_SOC='20'),
                     fn('n1', 't1', 'lit le plancher',
                        "const f = Number(env.get('PLANCHER_SOC'));\nreturn msg;"),
                     fn('n2', 't2', 'lit aussi',
                        "const f = Number(env.get('PLANCHER_SOC'));\nreturn msg;")]

# La meme clef, declaree la ou elle est lue : rien a signaler.
bien_declaree = [tab('t1', 'A', PLANCHER_SOC='20'),
                 fn('n1', 't1', 'lit le plancher',
                    "const f = Number(env.get('PLANCHER_SOC'));\nreturn msg;")]

# Un COMMENTAIRE qui cite une clef absente n'est pas une lecture : meme piege que plus
# haut, et il doit etre evite aussi par le second controle.
citee_en_commentaire = [tab('t1', 'A'),
                        fn('n1', 't1', 'commentaire',
                           "// autrefois on lisait env.get('PLANCHER_SOC')\nreturn msg;")]


# --- Depuis le 2026-11-30 : les variables GLOBALES (noeud global-config) ------------
def glob(**env):
    return {'id': 'g', 'type': 'global-config',
            'env': [{'name': k, 'value': v} for k, v in env.items()]}

# Une clef globale couvre tous les onglets : c'est tout l'interet.
globale = [glob(PLANCHER_SOC='20'), tab('t1', 'A'), tab('t2', 'B'),
           fn('n1', 't1', 'lit', "env.get('PLANCHER_SOC');"),
           fn('n2', 't2', 'lit', "env.get('PLANCHER_SOC');")]

# ⚠️ Une clef globale ET d'onglet : l'onglet masque la globale, et un reglage fait dans
# l'editeur ne l'atteint pas.
masquee = [glob(PLANCHER_SOC='20'), tab('t1', 'A', PLANCHER_SOC='25'),
           fn('n1', 't1', 'lit', "env.get('PLANCHER_SOC');")]

# Une lecture JSONata, une propriete de type env, un ${X} : des lectures comme env.get.
def inject(i, z, props):
    return {'id': i, 'type': 'inject', 'z': z, 'props': props}
jsonata_absente = [tab('t1', 'A'), inject('k', 't1', [
    {'p': 'topic', 'vt': 'jsonata', 'v': '"R/" & $env("PORTAL_ID") & "/keepalive"'}])]
env_absente = [tab('t1', 'A'), inject('k', 't1', [{'p': 'ha_url', 'vt': 'env', 'v': 'HA_URL'}])]
dollar_absente = [tab('t1', 'A'), {'id': 'v', 'type': 'victron-input-vebus', 'z': 't1',
                                   'service': '${VEBUS_SERVICE}'}]


print('--- la regle ---')
code, out = run(globale)
check('une clef globale couvre tous les onglets', code == 0, 'code %d\n%s' % (code, out))

code, out = run(masquee)
check('une clef globale masquee par un onglet refuse',
      code == 1 and 'masque' in out, 'code %d\n%s' % (code, out))

for nom, f in (('$env() en JSONata', jsonata_absente), ('une propriete de type env', env_absente),
               ('un ${X}', dollar_absente)):
    code, out = run(f)
    check('%s non declare refuse' % nom, code == 1 and 'qui ne la declare pas' in out,
          'code %d\n%s' % (code, out))

code, out = run(aligne)
check('un flux aligne passe', code == 0, out)

code, out = run(divergent)
check('une divergence LUE des deux cotes refuse', code == 1 and 'DECIDE' in out, out)

code, out = run(dormant)
check('une divergence dormante passe, en le disant',
      code == 0 and 'tous ses lecteurs' in out, out)

code, out = run(commente)
check('un commentaire citant env.get n est pas une lecture',
      code == 0 and 'DECIDE' not in out, out)

code, out = run(non_declaree)
check('une clef lue que personne ne declare refuse',
      code == 1 and 'qui ne la declare pas' in out, 'code %d\n%s' % (code, out))

code, out = run(declaree_ailleurs)
check('une clef declaree sur l onglet VOISIN refuse quand meme',
      code == 1 and 'qui ne la declare pas' in out, 'code %d\n%s' % (code, out))

code, out = run(bien_declaree)
check('une clef declaree la ou elle est lue passe', code == 0, 'code %d\n%s' % (code, out))

code, out = run(citee_en_commentaire)
check('un commentaire citant une clef absente n est pas une lecture',
      code == 0, 'code %d\n%s' % (code, out))

code, out = run(ecriture)
check('0.7 et 0.70 ne sont pas une divergence', code == 0 and 'PART' not in out, out)


print('--- les mutations : l outil sait-il encore refuser ? ---')

# 1. Le REFUS lui-meme. Sans lui, l'outil decrit le defaut et rend 0 : la CI passerait.
m = mutate('sans-refus', r'    sys\.exit\(1\)', '    pass')
code, out = run(divergent, m)
check('retirer le refus -> la divergence ne fait plus echouer',
      code == 0 and 'DECIDE' in out, 'code %d' % code)

# 2. Le retrait des commentaires. Sans lui, un commentaire accuse son onglet a tort.
m = mutate('sans-commentaires', r"    src = re\.sub\(r'//\[\^\\n\]\*', '', src\)", '    pass')
code, out = run(commente, m)
check('garder les commentaires -> faux positif sur l onglet qui ne lit pas',
      code == 1 and 'DECIDE' in out, 'code %d\n%s' % (code, out))

# 3. La comparaison numerique. Sans elle, « 0.70 » devient une divergence.
m = mutate('sans-nombres', r'        return len\(\{float\(v\) for v in values\}\) == 1',
           '        return False')
code, out = run(ecriture, m)
check('comparer les textes -> 0.7 contre 0.70 fait du bruit',
      code == 1 and 'PART_PRODUCTEUR' in out, 'code %d\n%s' % (code, out))

# 4. La separation lue / dormante. Sans elle, une divergence sans effet refuse aussi,
#    et un controle qui crie au loup finit ignore.
m = mutate('sans-separation',
           r'    \(read_divergences if len\(values_read\) > 1 else dormant\)\.append',
           '    read_divergences.append')
code, out = run(dormant, m)
check('tout traiter pareil -> une divergence dormante refuse a tort',
      code == 1, 'code %d\n%s' % (code, out))


# 5. LA MUTATION SUR L'APPEL, et c'est celle qui compte. La regle peut etre juste et ne
#    servir a rien si son resultat ne rejoint pas le verdict. Mesure du 2026-09-13 citee
#    dans CLAUDE.md : `verifierBande` avait ses essais verts, et retirer son appel ne
#    cassait rien.
m = mutate('appel-retire', r'if read_divergences or missing or masquees:',
           'if read_divergences or masquees:')
code, out = run(non_declaree, m)
check('retirer `missing` du verdict -> le defaut est imprime mais le code reste 0',
      code == 0, 'code %d\n%s' % (code, out))

# 6. La collecte. Sans elle, aucune clef non declaree n'est meme vue.
m = mutate('collecte-retiree', r'    for name in lus:', '    for name in []:')
code, out = run(non_declaree, m)
check('ne plus collecter les lectures -> le defaut devient invisible',
      code == 0 and 'qui ne la declare pas' not in out, 'code %d\n%s' % (code, out))

# 7. La comparaison PAR ONGLET. Sans elle, une clef declaree sur le voisin suffirait.
m = mutate('declaration-globale',
           r'        if name not in declared_by_tab\.get\(tab, set\(\)\) and name not in globales:',
           '        if name not in declared and name not in globales:')
code, out = run(declaree_ailleurs, m)
check('regarder les declarations globalement -> le voisin couvre a tort',
      code == 0, 'code %d\n%s' % (code, out))


# 8. Le refus des clefs masquees : retire du verdict, le defaut passe.
m = mutate('masquees-ignorees', r'if read_divergences or missing or masquees:',
           'if read_divergences or missing:')
code, out = run(masquee, m)
check('retirer `masquees` du verdict -> la clef masquee passe', code == 0, 'code %d\n%s' % (code, out))

# 9. Les lectures JSONata. Sans leur collecte, un sujet MQTT vide part sans un mot.
m = mutate('sans-jsonata', r"    lus \+= re\.findall\(r'\\\$env", "    lus += [] and re.findall(r'\\$env")
code, out = run(jsonata_absente, m)
check('ne plus lire $env() -> la clef absente passe', code == 0, 'code %d\n%s' % (code, out))


print('\n%d ok, %d KO' % (ok, ko))
sys.exit(1 if ko else 0)
