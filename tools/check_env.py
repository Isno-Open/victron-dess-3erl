"""Refuse qu'une meme valeur declaree porte deux valeurs selon l'onglet.

⚠️ POURQUOI CE CONTROLE EXISTE. Les valeurs du pilotage, le tarif des Happy Heures, la
capacite utile, la puissance de charge, sont declarees dans les PROPRIETES de chaque
onglet Node-RED. Il y a donc huit copies de la meme table, et rien ne les tient
ensemble. CLAUDE.md le dit en une phrase : deux copies ne restent jamais identiques, et
rien ne le signale.

Mesure du 2026-10-16 a 12h50 sur le flux vivant du GX. Six onglets avaient ete reposes
le 15/10, deux ne l'avaient pas ete, et ils portaient encore les valeurs d'avant :

    TARIF_HH          0,035 sur deux onglets, 0,03674 sur six
    SOC_PLEINE_PCT       95 sur deux onglets,     100 sur six
    P_CHARGE_MAX_KW    3,55 sur deux onglets,     5,0 sur six

Et la divergence ne se voit pas de l'exterieur : chaque onglet lit SA copie, sans
erreur ni avertissement, et prend ses decisions dessus.

CE QUE LE CONTROLE SEPARE, ET POURQUOI C'EST LE POINT. Une divergence ne compte que si
un onglet LIT la clef qui diverge. Sur les trois ci-dessus, `P_CHARGE_MAX_KW` n'etait lu
que par les onglets DESS, qui portaient tous la meme valeur : la divergence etait reelle
et sans effet. Les deux autres etaient lues par `decide.js`, qui ecrit sur le GX, et
decidait donc avec un seuil de vente de 50,0 au lieu de 52,5 EUR/MWh.

Un controle qui crie au loup sur les trois cas se fait ignorer au bout d'une semaine.
Celui-ci rend donc 1 sur une divergence LUE, et se contente d'un avertissement sur une
divergence dormante.

LE SECOND CONTROLE, AJOUTE LE 2026-10-16 : UNE CLEF LUE QUI N'EST DECLAREE NULLE PART.
C'est le defaut symetrique, et il est plus grave que la divergence, parce qu'il ne laisse
aucune trace. `env.get` d'une clef absente rend `undefined`, `Number(undefined)` rend NaN,
et NaN traverse tous les calculs sans lever quoi que ce soit.

Mesure du 2026-10-16 : `PLANCHER_SOC` a quitte les onglets le jour ou le plancher est
devenu une lecture du GX, et DEUX regles ont continue de le demander.

    night_charge.js    inBatteryKwh NaN  ->  la charge nocturne ne pouvait PLUS se
                                             declencher, en aucune saison
    morning_path.js    Math.max(NaN, x)  ->  les 18 creneaux du matin rendaient NaN, donc
                                             la trajectoire descendante etait perdue

Les deux fichiers avaient leurs essais, tous verts, parce que le HARNAIS declarait la clef
que la production n'a plus. Un harnais plus riche que le reel donne une assurance fausse.

DEPUIS LE 2026-11-30, LES VARIABLES SONT GLOBALES. construire.py les remonte toutes dans
le noeud `global-config` (assembler.py), que chaque onglet herite. Le controle accepte
donc une clef declaree globalement, et refuse une clef declaree A LA FOIS globalement et
sur un onglet : Node-RED prend alors celle de l'onglet, et un changement fait dans
Parametres > Environment ne l'atteindrait pas. C'est la divergence de 2026-10-16 sous une
autre forme. Les lectures comptent aussi celles des expressions JSONata (`$env("X")`),
des proprietes de type « env » et des proprietes entieres en `${X}`.

Usage : python3 tools/check_env.py <flows-complet.json>
"""
import json
import re
import sys

path = sys.argv[1] if len(sys.argv) > 1 else 'flow-dess.json'
doc = json.load(open(path))
nodes = doc['flows'] if isinstance(doc, dict) else doc

tabs = {n['id']: n.get('label') or n['id'] for n in nodes if n.get('type') == 'tab'}

# Ce que le noeud global-config DECLARE, pour tous les onglets.
globales = {e['name'] for n in nodes if n.get('type') == 'global-config'
            for e in (n.get('env') or [])}

# Ce que chaque onglet DECLARE.
declared = {}
for n in nodes:
    if n.get('type') != 'tab':
        continue
    for e in (n.get('env') or []):
        declared.setdefault(e['name'], {}).setdefault(str(e.get('value')), []).append(tabs[n['id']])

# Ce que chaque onglet LIT. ⚠️ Les commentaires sont retires AVANT la recherche : le
# nom d'une valeur cite dans une explication n'est pas une lecture, et le 2026-10-16 un
# commentaire de `bms_state.js` a fait croire a une lecture de `P_CHARGE_MAX_KW` qui
# n'existait pas. Un controle qui confond les deux accuse le mauvais onglet.
readers = {}
# Ce que chaque noeud DEMANDE a `env.get`, declare ou non : {clef: {onglet: [noeuds]}}
asked = {}
for n in nodes:
    if n.get('type') == 'tab':
        continue
    src = n.get('func') or ''
    src = re.sub(r'/\*[\s\S]*?\*/', '', src)
    src = re.sub(r'//[^\n]*', '', src)
    src += json.dumps(n.get('rules', []) or []) + json.dumps(n.get('props', []) or [])
    for name in declared:
        if re.search(r"env\.get\(['\"]" + re.escape(name) + r"['\"]", src) or ('"' + name + '"') in src:
            readers.setdefault(name, set()).add(tabs.get(n.get('z'), '?'))
    # ⚠️ ET TOUTES LES CLEFS LUES, y compris celles que PERSONNE ne declare : la boucle
    # ci-dessus ne peut voir que les clefs declarees, donc elle est aveugle au defaut
    # exactement inverse, qui est le plus silencieux des deux.
    lus = re.findall(r"env\.get\(['\"]([A-Za-z0-9_]+)['\"]\)", src)
    lus += re.findall(r'\$env\(\\?"([A-Za-z0-9_]+)\\?"\)', json.dumps(n))
    lus += [p.get('v') for p in (n.get('props') or []) if p.get('vt') == 'env']
    lus += re.findall(r'"\$\{([A-Za-z0-9_]+)\}"', json.dumps(n))
    for name in lus:
        asked.setdefault(name, {}).setdefault(tabs.get(n.get('z'), '?'), []).append(
            n.get('name') or n['id'])

# ⚠️ « 0.7 » et « 0.70 » sont la MEME valeur, ecrite autrement. Les signaler ferait du
# bruit dans un controle dont tout l'interet est qu'on le croie.
def same_number(values):
    try:
        return len({float(v) for v in values}) == 1
    except (TypeError, ValueError):
        return False

read_divergences, dormant = [], []
for name, by_value in sorted(declared.items()):
    if len(by_value) < 2 or same_number(by_value):
        continue
    who = readers.get(name, set())
    tabs_of = {t: v for v, ts in by_value.items() for t in ts}
    # La divergence COMPTE si deux lecteurs de cette clef n'en lisent pas la meme valeur.
    values_read = {tabs_of[t] for t in who if t in tabs_of}
    (read_divergences if len(values_read) > 1 else dormant).append((name, by_value, who))

for name, by_value, who in read_divergences:
    print('%s : DECIDE a deux valeurs differentes' % name)
    for value, in_tabs in by_value.items():
        lues = [t for t in in_tabs if t in who]
        print('   %-10s %s%s' % (value, ', '.join(in_tabs),
                                 '   <- LUE ici' if lues else ''))

for name, by_value, who in dormant:
    print('%s : declaree a deux valeurs, mais %s' % (
        name, 'tous ses lecteurs portent la meme' if who else 'lue nulle part'))
    for value, in_tabs in by_value.items():
        print('   %-10s %s' % (value, ', '.join(in_tabs)))

# ⚠️ UNE CLEF LUE SUR UN ONGLET QUI NE LA DECLARE PAS. Le defaut muet : `undefined` puis
# NaN, et aucun calcul ne proteste. On compare onglet par onglet, et non globalement : une
# clef declaree sur l'onglet voisin ne sert a rien, le contexte des proprietes est propre
# a chaque onglet.
declared_by_tab = {}
for n in nodes:
    if n.get('type') == 'tab':
        declared_by_tab[tabs[n['id']]] = {e['name'] for e in (n.get('env') or [])}

missing = []
for name, by_tab in sorted(asked.items()):
    for tab, nodes_of in sorted(by_tab.items()):
        if name not in declared_by_tab.get(tab, set()) and name not in globales:
            missing.append((name, tab, nodes_of))

for name, tab, nodes_of in missing:
    print('%s : LUE sur « %s » qui ne la declare pas' % (name, tab))
    for nom in nodes_of:
        print('   noeud %s   -> env.get rend undefined, donc NaN' % nom)

# ⚠️ UNE CLEF GLOBALE MASQUEE PAR UN ONGLET : l'onglet gagne, sans rien dire.
masquees = sorted((name, tab) for tab, names in declared_by_tab.items()
                  for name in names if name in globales)
for name, tab in masquees:
    print('%s : declaree globalement ET sur « %s », qui masque la valeur globale' % (name, tab))

if read_divergences or missing or masquees:
    if read_divergences:
        print('\n%d clef(s) divergente(s) ET lue(s) : une decision est prise sur une valeur perimee'
              % len(read_divergences))
    if missing:
        print('\n%d lecture(s) d\'une clef non declaree : la regle calcule sur NaN sans le dire'
              % len(missing))
    if masquees:
        print('\n%d clef(s) globale(s) masquee(s) par un onglet' % len(masquees))
    sys.exit(1)
print('\naucune divergence lue (%d dormante(s)), et toute clef lue est declaree' % len(dormant))
