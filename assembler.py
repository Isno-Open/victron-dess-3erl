"""Réunit les variables du flux en UN endroit : le nœud `global-config` de Node-RED.

⚠️ POURQUOI, décidé le 2026-11-30. Jusque-là, chaque onglet portait sa propre copie des
paramètres (31 sur chacun des six onglets DESS, sept onglets en tout), et les valeurs
qui désignent l'installation (identifiant du GX, adresse de Home Assistant, services
Victron) étaient écrites dans les nœuds eux-mêmes. Régler le flux exigeait donc Python
et une reconstruction. Olivier : « dommage qu'on puisse pas mettre les paramètres ».

Node-RED 4 a des variables d'environnement GLOBALES, que l'éditeur montre sous
Paramètres > Environment, et que chaque onglet hérite : `env.get`, `$env()` en JSONata et
`${VAR}` les trouvent toutes. Elles vivent dans un nœud `global-config` du flux. En y
mettant tout, un `flows.json` construit une fois se règle ensuite dans l'éditeur.

Deux refus, chacun avec son témoin dans test-assembler.py :
  - une même variable à deux valeurs entre deux onglets : la remonter choisirait l'une
    au hasard de l'ordre, sans rien dire ;
  - une même variable posée à la fois par les onglets et par l'installation : deux
    sources pour une valeur, c'est la divergence qui attend.
"""

ID_GLOBAL = 'pilotage_variables'


def assembler(flux, env_installation):
    """Rend (flux sans variables d'onglet + un nœud global-config, liste des erreurs)."""
    erreurs = []
    variables = {}          # nom -> (valeur, type, onglet d'origine)
    for n in flux:
        if n.get('type') != 'tab':
            continue
        for e in n.get('env') or []:
            nom, val, typ = e['name'], str(e.get('value')), e.get('type', 'str')
            if nom in variables and variables[nom][:2] != (val, typ):
                erreurs.append(f'{nom} : {variables[nom][0]} sur « {variables[nom][2]} », '
                               f'{val} sur « {n.get("label")} »')
            variables.setdefault(nom, (val, typ, n.get('label')))
    for nom, val, typ in env_installation:
        if nom in variables:
            erreurs.append(f'{nom} : posé par un onglet ET par l installation')
        variables[nom] = (str(val), typ, 'installation')
    if any(n.get('type') == 'global-config' for n in flux):
        erreurs.append('le flux porte déjà un nœud global-config : il n en faut qu un')

    sortie = []
    for n in flux:
        if n.get('type') == 'tab':
            n = {k: v for k, v in n.items() if k != 'env'}
        sortie.append(n)
    sortie.insert(0, {
        'id': ID_GLOBAL, 'type': 'global-config', 'name': 'Variables du pilotage',
        'env': [{'name': k, 'value': v[0], 'type': v[1]} for k, v in sorted(variables.items())],
        'modules': {}})
    return sortie, erreurs
