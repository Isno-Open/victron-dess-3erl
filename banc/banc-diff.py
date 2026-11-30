#!/usr/bin/env python3
"""Compare, tick par tick, ce que le faux GX a recu de deux versions du flux.

Sert a repondre a UNE question : la correction a-t-elle change autre chose que ce
qu'elle devait changer ? Les quatre plages partagent `dess_consignes.js`, donc une
regression sur la nuit, le matin ou le soir ne se verrait pas en ne rejouant que la
fenetre.
"""
import json, os, pathlib, subprocess, sys

REPERE = 'banc/tick'
# ⚠️ CE SUJET N'EST PAS UNE DECISION DU FLUX : c'est le `birthTopic` du courtier, publie
# quand le client MQTT se connecte (« en ligne ») ou se perd (« hors ligne »). Il tombe
# donc au hasard des redemarrages du conteneur, et il m'a fait compter un ecart de plus.
HORS_SUJET = {'isno/energie/gx'}


def lire(fichier):
    brut = subprocess.run(['docker', 'exec', 'isno-faux-gx', 'cat', fichier],
                          capture_output=True, text=True).stdout.splitlines()
    ticks = []
    for ligne in brut:
        bouts = ligne.split('|', 1)
        if len(bouts) != 2:
            continue
        sujet, charge = bouts
        if sujet == REPERE:
            ticks.append({'heure': charge, 'vu': {}})
        elif ticks:
            # ⚠️ Les lignes d'AVANT le premier repere sont l'etat RETENU du broker, pas
            # des ecritures de cette course : un abonne qui arrive les recoit toutes.
            ticks[-1]['vu'][sujet] = charge
    return ticks


# Le prefixe des fichiers de capture, pour pouvoir comparer plusieurs bouchons.
PREFIXE = next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--prefixe=')), 'cap')
total = 0
for plage in [a for a in sys.argv[1:] if not a.startswith('--')]:
    a = lire(f'/tmp/{PREFIXE}-avant-{plage}.log')
    b = lire(f'/tmp/{PREFIXE}-apres-{plage}.log')
    # ⚠️ ZERO TICK N'EST PAS « AUCUN ECART ». Sans ce refus, une course vide rendait un
    # vert rassurant. C'est arrive le 2026-10-15 : le repere etait casse et le
    # comparateur a conclu sur rien.
    if not a or not b:
        print(f'  {plage:8} : {len(a)} tick avant, {len(b)} apres -> RIEN A COMPARER')
        total += 1
        continue
    if len(a) != len(b):
        print(f'  {plage:8} : {len(a)} ticks avant, {len(b)} apres -> incomparable')
        total += 1
        continue
    ecarts = []
    for ta, tb in zip(a, b):
        assert ta['heure'] == tb['heure'], 'les reperes ne concordent pas'
        for sujet in sorted((set(ta['vu']) | set(tb['vu'])) - HORS_SUJET):
            av, ap = ta['vu'].get(sujet), tb['vu'].get(sujet)
            if av != ap:
                ecarts.append((ta['heure'], sujet.split('/')[-1]
                               if sujet.startswith('W/') else sujet, av, ap))
    if not ecarts:
        print(f'  {plage:8} : {len(a)} ticks, AUCUN ecart')
        continue
    champs = sorted({e[1] for e in ecarts})
    print(f'  {plage:8} : {len(a)} ticks, {len(ecarts)} ecarts sur {champs}')
    for e in ecarts[:12]:
        print(f'      {e[0]}  {e[1]:18} {str(e[2]):28} -> {e[3]}')
    if len(ecarts) > 12:
        print(f'      ... et {len(ecarts) - 12} autres')
    total += len(ecarts)
print(f'\n  total : {total} ecart(s)')
