"""Refuse qu'une clef de contexte soit posee d'un cote et lue de l'autre.

⚠️ POURQUOI CE CONTROLE EXISTE. Le contexte `flow` de Node-RED est cloisonne par
onglet, `global` ne l'est pas. Une clef posee en global et lue en flow ne communique
donc pas, et RIEN NE LE SIGNALE : la lecture rend `undefined`, et le code, qui prevoit
ce cas, retombe sur son repli.

Mesure du 2026-10-08 : `hourlyUseSeed` etait pose en global et lu en flow. L'amorcage
du profil horaire n'arrivait jamais, `night_need.js` rendait null, et la batterie n'a
pas ete gelee de la nuit. Elle est descendue de 95 % a 20 %.

⚠️ IL DOIT TOURNER SUR LE FLUX COMPLET, pas sur flow-dess.json : les clefs y sont lues
dans les onglets DESS et posees dans l'onglet Mesures. Sur un fichier partiel, le
controle ne voit qu'un cote et ne peut rien conclure, ce qui le rendrait muet.

Il signale deux choses :
  - une clef posee d'un cote et lue de l'autre ;
  - une clef LUE mais jamais posee, qui rendra toujours undefined.

Usage : python3 tools/check_contexte.py <flows-complet.json>
"""
import json, re, sys
from collections import defaultdict

chemin = sys.argv[1] if len(sys.argv) > 1 else 'flow-dess.json'
d = json.load(open(chemin))
f = d['flows'] if isinstance(d, dict) else d

# ⚠️ La PORTEE de `flow` est l'onglet, celle de `global` est le flux entier. Comparer
# les clefs sans tenir compte de l'onglet fait crier au loup sur deux usages legitimes
# du meme nom dans deux onglets differents, et on finit par ne plus croire le controle.
# La clef comparee est donc (onglet, nom) pour flow, et (global, nom) pour global.
pose, lit = defaultdict(set), defaultdict(set)
def portee(ctx, onglet):
    return 'global' if ctx == 'global' else 'flow@' + str(onglet)
for n in f:
    onglet = n.get('z')
    fn = n.get('func') or ''
    for m in re.finditer(r"(flow|global)\.(set|get)\('([A-Za-z]+)'", fn):
        ctx, verbe, cle = m.groups()
        (pose if verbe == 'set' else lit)[cle].add(portee(ctx, onglet))
    # ⚠️ Une pose DYNAMIQUE, `global.set(nom, v)`, echappe a la regex. Le code qui en
    # fait designe ses clefs par une table nommee, dont on lit les valeurs. Sans cela
    # le controle crie au loup sur des clefs parfaitement posees, et on finit par ne
    # plus le croire.
    for mt in re.finditer(r"(flow|global)\.set\(\s*([A-Za-z_]\w*)\s*,", fn):
        ctx, var = mt.groups()
        # la table qui a servi a calculer cette variable
        tab = re.search(r"const\s+\w+\s*=\s*\{([^}]*)\};\s*(?:[\s\S]*?)const\s+"
                        + re.escape(var) + r"\s*=", fn)
        if not tab: continue
        for mv in re.finditer(r":\s*'([A-Za-z]\w*)'", tab.group(1)):
            pose[mv.group(1)].add(portee(ctx, onglet))
    for r in n.get('rules', []) or []:
        p, pt = str(r.get('p', '')), r.get('pt')
        if pt in ('flow', 'global'):
            pose[p.split('::')[-1]].add(portee(pt, onglet))
        to, tot = str(r.get('to', '')), r.get('tot')
        if tot in ('flow', 'global'):
            lit[to.split('::')[-1]].add(portee(tot, onglet))

# ⚠️ Un flux partiel ne permet AUCUNE conclusion : si rien n'est pose, c'est qu'on ne
# regarde qu'une moitie du systeme, et le controle doit le dire plutot que de passer.
if not pose:
    raise SystemExit("aucune clef posee dans ce fichier : donnez le flux COMPLET")

soucis = []
for cle in sorted(set(pose) | set(lit)):
    cp, cl = pose.get(cle, set()), lit.get(cle, set())
    # Une lecture est servie si SA portee figure parmi les poses.
    orphelines = cl - cp
    if cp and orphelines:
        soucis.append((cle, f"lue en {','.join(sorted(orphelines))}, "
                            f"mais posee seulement en {','.join(sorted(cp))}"))
    elif cl and not cp:
        soucis.append((cle, f"LUE en {','.join(sorted(cl))} mais posee NULLE PART"))

for cle, quoi in soucis:
    print(f"  {cle} : {quoi}")
if soucis:
    raise SystemExit(f"{len(soucis)} clef(s) de contexte incoherente(s)")
print(f"  {len(set(pose) | set(lit))} clefs, aucune incoherence")
