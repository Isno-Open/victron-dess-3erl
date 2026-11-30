"""Sort un onglet fait à la main dans l'éditeur Node-RED, pour qu'il devienne une source.

⚠️ POURQUOI CET OUTIL EXISTE. Deux onglets sur huit vivaient seulement sur le GX : une
modification faite dans l'éditeur n'était sauvée nulle part, et le dépôt ne pouvait pas
reconstruire le flux. Cet outil les sort UNE fois ; ensuite on modifie la source, et le
build reconstruit l'onglet.

Ce qu'il produit :
  - `onglets/<nom>.json`, le squelette : chaque nœud tel quel, sauf le code des nœuds
    `function`, remplacé par le nom du fichier qui le porte (clef `func_fichier`) ;
  - un fichier `.js` par nœud `function` dont le code n'existe pas déjà dans le dépôt.
    S'il existe déjà à l'identique (par exemple `ha_publish.js`), le squelette y renvoie,
    et il n'y a toujours qu'une copie.

Les valeurs de l'installation (adresses, identifiants, position) se remplacent par des
renvois `{{clef}}`, que le build résout depuis installation.json. Les remplacements se
donnent en argument, la valeur littérale puis le renvoi.

Usage :
    python3 tools/extraire_onglet.py <flows.json> <id de l'onglet> <nom> \\
        [--remplacer "<valeur>=<clef>" ...]
"""
import argparse
import json
import pathlib

RACINE = pathlib.Path(__file__).resolve().parent.parent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('flows')
    ap.add_argument('onglet')
    ap.add_argument('nom')
    ap.add_argument('--remplacer', action='append', default=[])
    a = ap.parse_args()

    doc = json.loads(pathlib.Path(a.flows).read_text(encoding='utf-8'))
    tous = doc['flows'] if isinstance(doc, dict) else doc
    noeuds = [n for n in tous if n['id'] == a.onglet or n.get('z') == a.onglet]
    if not noeuds:
        raise SystemExit(f'onglet {a.onglet} introuvable')

    existants = {p.name: p.read_text(encoding='utf-8').strip() for p in RACINE.glob('*.js')}
    dossier = RACINE / a.nom
    dossier.mkdir(exist_ok=True)
    remplacements = [r.split('=', 1) for r in a.remplacer]

    for n in noeuds:
        if n['type'] != 'function':
            continue
        code = n.pop('func')
        trouve = [nom for nom, texte in existants.items() if texte == code.strip()]
        if trouve:
            n['func_fichier'] = trouve[0]
        else:
            fichier = dossier / f"{n['id']}.js"
            fichier.write_text(code if code.endswith('\n') else code + '\n', encoding='utf-8')
            n['func_fichier'] = f'{a.nom}/{fichier.name}'
            n['func_fin_de_ligne'] = code.endswith('\n')

    texte = json.dumps(noeuds, ensure_ascii=False, indent=1)
    for valeur, clef in remplacements:
        texte = texte.replace(valeur, '{{' + clef + '}}')
    sortie = RACINE / 'onglets' / f'{a.nom}.json'
    sortie.parent.mkdir(exist_ok=True)
    sortie.write_text(texte + '\n', encoding='utf-8')
    print(f'{sortie} : {len(noeuds)} nœuds')


if __name__ == '__main__':
    main()
