"""Range les nœuds des onglets engendrés pour qu'aucun ne cache un autre dans l'éditeur.

⚠️ POURQUOI, relevé le 2026-11-30 sur la capture de l'onglet « DESS nuit » : les positions
étaient écrites à la main dans build_dess.py, nœud par nœud, et chaque nœud ajouté depuis
octobre s'était posé sur un autre (« besoin » sous « faut-il charger en heures creuses ? »,
les textes d'état les uns sur les autres). Un utilisateur qui importe le flux voyait ce
fouillis. La position se CALCULE donc ici, depuis les fils, et plus aucune ne s'écrit à la
main dans les onglets engendrés.

La règle : une colonne par rang dans la chaîne (le plus long chemin depuis une source), et
dans chaque colonne une ligne par nœud, rangée comme ses prédécesseurs pour croiser le
moins de fils possible. Chaque colonne prend la largeur de son nœud le plus large, et une
colonne sur deux descend d'une demi-ligne pour que le texte d'état, écrit sous le nœud,
ne passe pas sous le voisin.
"""

ECART = 70         # px entre deux colonnes, en plus de la largeur du nœud le plus large
LIGNE = 60         # px : une demi-ligne ; deux nœuds d'une même colonne sont à 2 x LIGNE
MARGE_X, MARGE_Y = 140, 60


def disposer(flux, onglets):
    """Recalcule x et y des nœuds des onglets donnés. Rend le flux, modifié sur place."""
    for onglet in onglets:
        noeuds = [n for n in flux if n.get('z') == onglet]
        ids = {n['id'] for n in noeuds}
        sorties = {n['id']: [w for s in n.get('wires', []) for w in s if w in ids] for n in noeuds}
        entrees = {i: [] for i in ids}
        for src, cibles in sorties.items():
            for c in cibles:
                entrees[c].append(src)
        # Le rang : le plus long chemin depuis une source. Un cycle n'est pas attendu dans
        # ces onglets ; s'il y en avait un, la borne arrête la remontée au lieu de boucler.
        rang = {}

        def rang_de(i, pile=()):
            if i in rang:
                return rang[i]
            if i in pile or len(pile) > len(ids):
                return 0
            r = 0 if not entrees[i] else 1 + max(rang_de(e, pile + (i,)) for e in entrees[i])
            rang[i] = r
            return r

        for i in ids:
            rang_de(i)
        # Une source qui n'alimente qu'un nœud plus loin (le keepalive, qui va droit au
        # mqtt out) se place juste avant lui, et non en tête de l'onglet.
        for i in ids:
            if not entrees[i] and sorties[i]:
                rang[i] = max(0, min(rang[c] for c in sorties[i]) - 1)
        # Les lignes, colonne par colonne : chacun prend la place moyenne de ses
        # prédécesseurs, puis les collisions se résolvent en descendant.
        ligne = {}
        ordre_initial = {n['id']: k for k, n in enumerate(noeuds)}
        for col in sorted(set(rang.values())):
            dans = [i for i in ids if rang[i] == col]
            voulu = {i: (sum(ligne[e] for e in entrees[i] if e in ligne) / len([e for e in entrees[i] if e in ligne])
                         if any(e in ligne for e in entrees[i]) else ordre_initial[i] * 0.01)
                     for i in dans}
            prises = set()
            for i in sorted(dans, key=lambda i: (voulu[i], ordre_initial[i])):
                l = max(0, round(voulu[i]))
                while l in prises:
                    l += 1
                prises.add(l)
                ligne[i] = l
        # Les colonnes prennent la largeur de leur nœud le plus large : un nom long
        # (« besoin integre jusqu a la reprise ») ne déborde plus sur le voisin.
        largeur_col = {}
        for n in noeuds:
            c = rang[n['id']]
            largeur_col[c] = max(largeur_col.get(c, 0), largeur(n))
        x_col, x = {}, MARGE_X
        for c in sorted(largeur_col):
            x_col[c] = x + largeur_col[c] / 2
            x += largeur_col[c] + ECART
        # ⚠️ UN NŒUD SUR DEUX DESCEND D'UNE DEMI-LIGNE. Le texte d'état s'écrit sous le nœud et
        # déborde à droite, souvent plus loin que la colonne suivante : décalé, le voisin
        # n'est plus sur sa trajectoire.
        for n in noeuds:
            c = rang[n['id']]
            n['x'] = round(x_col[c])
            n['y'] = MARGE_Y + ligne[n['id']] * 2 * LIGNE + (c % 2) * LIGNE
    return flux


def largeur(n):
    """La largeur d'un nœud dans l'éditeur, estimée depuis son nom (7 px par caractère,
    plus l'icône et les ports)."""
    return max(120, 7 * len(n.get('name') or n.get('type', '')) + 70)


def chevauchements(flux, onglet, hauteur=40):
    """Les paires de nœuds d'un onglet dont les cadres se recouvrent, largeur réelle comprise."""
    n = [m for m in flux if m.get('z') == onglet]
    return [(a['id'], b['id']) for k, a in enumerate(n) for b in n[k + 1:]
            if abs(a['x'] - b['x']) < (largeur(a) + largeur(b)) / 2 + 20 and abs(a['y'] - b['y']) < hauteur]
