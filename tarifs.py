"""Choisit la grille de tarifs en vigueur a une date, parmi celles declarees.

⚠️ POURQUOI CE FICHIER EXISTE. Le 2026-10-19 Engie a annonce le renouvellement du
contrat au 1er decembre, avec les heures pleines et creuses en hausse de 19,2 %. Les
tarifs etaient alors declares en UN seul jeu dans la table ENV de `build_dess.py` : la
seule facon de noter les prix a venir etait donc un commentaire, a recopier a la main le
bon jour. Un commentaire ne s'applique pas tout seul, et celui-la aurait decide d'un
achat d'electricite.

Les valeurs vivent dans `tarifs.json`, ce fichier ne fait que choisir. La separation est
voulue : `en_vigueur()` est PURE, donc eprouvable sans toucher au disque, et c'est elle
qui decide.

⚠️ ET IL REFUSE PLUTOT QUE DE DEVINER. Une grille sans date, deux grilles le meme jour,
un tarif illisible, une date anterieure a toute grille connue : chacun de ces cas leve.
Retomber silencieusement sur la grille la plus ancienne ferait acheter de l'electricite
au mauvais prix sans que rien ne le dise, et c'est exactement le defaut qu'on vient de
corriger ailleurs.

Usage :
    import tarifs
    tarifs.tarifs_en_vigueur()                      # a aujourd hui
    tarifs.tarifs_en_vigueur('2026-12-01')          # a une date donnee
"""
import datetime
import json
import pathlib

CHEMIN = pathlib.Path(__file__).resolve().parent / 'tarifs.json'

# ⚠️ LES TROIS CLEFS SONT EXIGEES, pas optionnelles. Une grille qui n'en porterait que
# deux laisserait la troisieme a sa valeur precedente, donc un melange de deux grilles
# qui n'a jamais existe au catalogue du fournisseur.
CLEFS = ('TARIF_HP', 'TARIF_HC', 'TARIF_HH')


def lire(chemin=CHEMIN):
    """La declaration, telle qu'elle est ecrite. Seule fonction qui touche le disque."""
    with open(chemin, encoding='utf-8') as f:
        return json.load(f)


def _date(texte, quoi):
    try:
        return datetime.date.fromisoformat(str(texte))
    except (TypeError, ValueError):
        raise ValueError(f'{quoi} : date illisible, attendu AAAA-MM-JJ, recu {texte!r}')


def en_vigueur(grilles, a_la_date):
    """La grille la plus recente dont la date d'effet est passee. PURE, sans disque.

    `grilles` est la liste declaree, dans n'importe quel ordre. `a_la_date` est une
    chaine AAAA-MM-JJ ou un `datetime.date`.
    """
    if not grilles:
        raise ValueError('aucune grille de tarifs declaree')
    quand = a_la_date if isinstance(a_la_date, datetime.date) else _date(a_la_date, 'date demandee')

    datees = []
    vues = {}
    for i, g in enumerate(grilles):
        effet = _date(g.get('effet'), f'grille n°{i}')
        if effet in vues:
            raise ValueError(f'deux grilles au {effet} : la n°{vues[effet]} et la n°{i}')
        vues[effet] = i
        datees.append((effet, g))

    # ⚠️ ON TRIE, on ne suppose pas l'ordre du fichier. Une grille ajoutee en tete par
    # inadvertance ne doit pas changer la reponse.
    datees.sort(key=lambda c: c[0])
    passees = [(e, g) for e, g in datees if e <= quand]
    if not passees:
        premiere = datees[0][0]
        raise ValueError(f'aucune grille en vigueur au {quand} : la plus ancienne '
                         f'declaree prend effet le {premiere}')
    effet, grille = passees[-1]

    valeurs = {}
    for clef in CLEFS:
        brut = grille.get(clef)
        if brut is None:
            raise ValueError(f'grille du {effet} : {clef} absente')
        try:
            v = float(brut)
        except (TypeError, ValueError):
            raise ValueError(f'grille du {effet} : {clef} illisible, recu {brut!r}')
        # ⚠️ Un tarif nul ou negatif n'est pas un tarif. Zero passerait les controles
        # numeriques et rendrait « completer la batterie » gagnant a coup sur.
        if v <= 0:
            raise ValueError(f'grille du {effet} : {clef} vaut {v}, ce n est pas un tarif')
        valeurs[clef] = str(brut)
    return effet, valeurs


def pour_le_flux(grilles):
    """La grille telle qu'elle part dans les proprietes des onglets Node-RED.

    ⚠️ ON N'EMPORTE QUE CE QUE LES REGLES LISENT : la date d'effet et les trois tarifs.
    Les sources et l'abonnement restent dans tarifs.json. Un flux n'est pas l'endroit ou
    garder la preuve d'un tarif, et une propriete d'onglet se lit dans l'editeur
    par-dessus l'epaule de n'importe qui.

    ⚠️ ET ELLE TRIE, pour que la propriete reste lisible quand on l'ouvre dans l'editeur.
    `tariff_grid.js` ne suppose pas l'ordre de son cote, c'est verifie chez lui : ce tri
    est un confort de lecture, pas un controle.
    """
    return json.dumps(
        [{c: g[c] for c in ('effet',) + CLEFS} for g in sorted(grilles, key=lambda g: g['effet'])],
        separators=(',', ':'))


def tarifs_en_vigueur(a_la_date=None, chemin=CHEMIN):
    """Les trois tarifs applicables, lus puis choisis. Rend (date d'effet, valeurs)."""
    quand = a_la_date if a_la_date is not None else datetime.date.today()
    return en_vigueur(lire(chemin).get('grilles', []), quand)


if __name__ == '__main__':
    import sys
    quand = sys.argv[1] if len(sys.argv) > 1 else None
    effet, valeurs = tarifs_en_vigueur(quand)
    print(f"grille en vigueur le {quand or datetime.date.today()} : effet au {effet}")
    for clef in CLEFS:
        print(f'  {clef:<12} {valeurs[clef]}')
