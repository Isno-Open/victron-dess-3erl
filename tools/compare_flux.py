"""Compare deux flux Node-RED et dit ce qui change, nœud par nœud.

⚠️ POURQUOI CET OUTIL EXISTE. Un remaniement du build (sortir une valeur du code,
engendrer un onglet qui vivait à la main sur le GX) ne doit RIEN changer au flux qui
pilote la batterie. La seule preuve recevable est la comparaison du flux produit avec
celui de référence, pas la relecture du diff du générateur.

Ce qu'il tolère, et rien d'autre : l'écriture d'un nombre dans les propriétés d'un
onglet. Node-RED lit `0.70` et `0.7` comme la même valeur, puisque le type `num` les
convertit ; les comparer comme du texte crierait au loup sur une différence qui n'en est
pas une.

Usage :
    python3 tools/compare_flux.py <reference.json> <produit.json> [--onglets=a,b]
Rend 0 si les deux flux sont équivalents, 1 sinon.
"""
import json
import sys


def noeuds(chemin):
    doc = json.load(open(chemin, encoding='utf-8'))
    return doc['flows'] if isinstance(doc, dict) else doc


def normaliser(n):
    n = dict(n)
    if isinstance(n.get('env'), list):
        env = []
        for e in n['env']:
            e = dict(e)
            if e.get('type') == 'num':
                e['value'] = float(e['value'])
            env.append(e)
        n['env'] = env
    return n


def comparer(ref, prod):
    r = {n['id']: normaliser(n) for n in ref}
    p = {n['id']: normaliser(n) for n in prod}
    ecarts = []
    for i in sorted(set(r) | set(p)):
        if i not in p:
            ecarts.append(f'{i} : absent du flux produit')
        elif i not in r:
            ecarts.append(f'{i} : absent de la référence')
        elif r[i] != p[i]:
            champs = sorted(k for k in set(r[i]) | set(p[i]) if r[i].get(k) != p[i].get(k))
            ecarts.append(f'{i} : diffère sur {", ".join(champs)}')
    return ecarts


if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if len(args) != 2:
        sys.exit(__doc__)
    ecarts = comparer(noeuds(args[0]), noeuds(args[1]))
    for e in ecarts:
        print(e)
    print(f'{len(ecarts)} écart(s)' if ecarts else 'équivalents')
    sys.exit(1 if ecarts else 0)
