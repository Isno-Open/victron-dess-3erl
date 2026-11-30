"""Refuse qu'une valeur qui DÉSIGNE l'installation soit écrite en dur dans un nœud.

⚠️ POURQUOI. Depuis le 2026-11-30, l'identifiant du GX, l'adresse de Home Assistant, les
services Victron et la position des panneaux vivent dans les variables globales du flux
(nœud `global-config`), et les nœuds les LISENT. Une seule de ces valeurs recopiée dans un
nœud suffirait à ce qu'un changement fait dans l'éditeur n'atteigne pas ce nœud-là, sans
rien signaler : il continuerait d'écrire sur l'ancien GX ou d'interroger l'ancienne
adresse.

Ce qui est cherché : chaque valeur de `env_installation` qui est un texte assez long pour
ne pas se confondre avec autre chose (pas un « 0 » d'azimut), plus le nom d'hôte de Home
Assistant, plus la position des panneaux telle que forecast.solar l'attend.

Usage : python3 tools/check_identite.py <flows.json>   (lit installation.json)
"""
import json
import pathlib
import sys
import urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import installation  # noqa: E402

LONGUEUR_MIN = 6


def valeurs_interdites(inst):
    v = {val for _, val, _ in inst.env_installation() if len(str(val)) >= LONGUEUR_MIN}
    hote = urllib.parse.urlparse(inst['home_assistant']['url']).hostname
    if hote:
        v.add(hote)
    p = inst['panneaux']
    v.add(f"{p['latitude']}/{p['longitude']}")
    return sorted(v)


def trouver(flux, interdites):
    """Rend [(nœud, valeur)] pour chaque valeur trouvée hors du nœud global-config."""
    trouves = []
    for n in flux:
        if n.get('type') == 'global-config':
            continue
        texte = json.dumps(n, ensure_ascii=False)
        for v in interdites:
            if v in texte:
                trouves.append((n.get('name') or n.get('label') or n['id'], v))
    return trouves


if __name__ == '__main__':
    flux = json.load(open(sys.argv[1]))
    trouves = trouver(flux, valeurs_interdites(installation.charger()))
    for nom, v in trouves:
        print(f'« {nom} » porte en dur {v!r} : il ne suivra pas les variables globales')
    if trouves:
        sys.exit(1)
    print('aucune valeur de l installation écrite en dur : tout passe par les variables globales')
