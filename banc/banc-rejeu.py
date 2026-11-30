#!/usr/bin/env python3
"""Rejoue l'apres-midi du 15 octobre DANS le Node-RED du banc.

⚠️ Ce n'est plus une imitation : le flux tourne, les noeuds `mqtt out` publient, et on
lit ce que le faux GX a recu. Rien ne peut sortir : le reseau du banc est `internal`.

Pour chaque point du bouchon :
  1. l'heure du processus est deplacee (fichier lu par l'horloge du banc) ;
  2. le contexte global est pose (onglet BANC) ;
  3. le SOC est pose par le noeud `{nom}_ctx`, celui-la meme que Victron alimente ;
  4. le declencheur de la plage est tire, comme le cron le ferait.
"""
import datetime, json, os, pathlib, subprocess, sys, time

# DEUX CHEMINS, et les confondre a produit trois courses vides le 2026-10-15 : le
# bouchon et les flux vivent a cote du script, mais le dossier `data` du conteneur vit la
# ou docker compose a ete lance. `BANC_RUNTIME` designe ce dernier.
S = pathlib.Path(os.environ.get('BANC_DIR', pathlib.Path(__file__).resolve().parent))
RUNTIME = pathlib.Path(os.environ.get('BANC_RUNTIME', S / 'nrtest'))
NR, GX = 'isno-nodered-banc', 'isno-faux-gx'
# La plage a rejouer. Les quatre partagent `dess_consignes.js` : une regression sur
# l'une des trois autres ne se verrait pas en ne rejouant que la fenetre.
PLAGE = next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--plage=')), 'fenetre')
# ⚠️ UN REPERE PUBLIE AVANT CHAQUE TICK. Sans lui, impossible de decouper la capture :
# la consigne a DEUX sorties, le planning et le filet publient en parallele, et leurs
# lignes s'entremelent. Mon premier decoupage, sur le dernier sujet du filet, attribuait
# la fin d'un tick au suivant et affichait des cibles absentes qui ne l'etaient pas.
REPERE = 'banc/tick'
# Sans les quatre valeurs du GX, seule la PROJECTION doit renoncer ; la vente, elle,
# doit continuer de decider. `--sans-gx` verifie exactement cela.
SANS_GX = '--sans-gx' in sys.argv
# ⚠️ LA NUIT D'HIVER NE SE REJOUE PAS AVEC LA PREVISION D'OCTOBRE. La regle de charge
# nocturne ne se declenche QUE si la journee qui vient ne couvre pas la consommation, ce
# qui n'arrive pas avec les 11,21 kWh du 15 octobre. Sa branche « on charge » n'avait donc
# jamais tourne dans un vrai moteur, seulement sous `vm` dans les essais unitaires.
#
# Releve le 2026-10-16 : c'est exactement la branche que la correction du chargeur rend
# plus frequente, et c'etait la seule qui n'etait pas couverte par un rejeu.
ARG_SOLAIRE = next((a.split('=', 1)[1] for a in sys.argv
                    if a.startswith('--solaire-demain=')), None)
SOLAIRE_DEMAIN = float(ARG_SOLAIRE) if ARG_SOLAIRE is not None else 11.21

# ⚠️ ET LA TABLE HORAIRE AVEC, SINON LA PLAGE NUIT RESTE MUETTE. Releve le 2026-10-16 :
# avec `hourlyForecastByDay` vide, `night_need.js` renonce, a juste titre, et les quatre
# sujets du besoin nocturne sortent VIDES. Consequence, la cible de nuit n'existe pas, et
# `nuit_charge_apply` ne peut rien relever puisqu'il compare a une cible absente. Le jeu
# de nuit annoncait donc « aucun ecart » sur une chaine dont la moitie ne tournait pas.
#
# La table est DERIVEE du meme total que `solarTomorrowKwh`, et non ecrite a part : deux
# previsions qui se contredisent feraient calculer la cible et la charge sur des journees
# differentes. Une seule source, mise a l'echelle sur une forme relevee en production.
#
# ⚠️ POSEE SEULEMENT SI L'OPTION EST DONNEE. Les deux jeux de reference (la fenetre du 15
# et la nuit du 14 au 15) ont ete compares avec une table VIDE : la remplir par defaut
# changerait leur resultat et invaliderait les ecarts documentes dans JEU-DE-TEST.md.
FORME_W = {8: 0, 9: 362, 10: 652, 11: 877, 12: 1117, 13: 1258,
           14: 1105, 15: 724, 16: 542, 17: 365, 18: 162}


def table_horaire(total_kwh):
    """La forme relevee le 2026-10-16, mise a l'echelle pour totaliser `total_kwh`."""
    somme = sum(FORME_W.values()) / 1000.0
    k = (total_kwh / somme) if somme > 0 else 0
    return {str(h): round(w * k) for h, w in FORME_W.items()}

CONSO = [0.533, 0.474, 0.416, 0.404, 0.401, 0.362, 0.385, 0.410, 0.456, 0.485, 0.421,
         0.466, 0.612, 0.692, 0.504, 0.435, 0.560, 0.605, 0.627, 0.630, 0.773, 0.702,
         0.670, 0.613]


def dans(conteneur, commande):
    r = subprocess.run(['docker', 'exec', conteneur, 'sh', '-c', commande],
                       capture_output=True, text=True)
    return r.stdout


def tirer(noeud):
    return dans(NR, f"curl -s -o /dev/null -w '%{{http_code}}' -X POST localhost:1880/inject/{noeud}")


def ecrire(nom, contenu):
    cible = RUNTIME / 'data' / nom
    # ⚠️ ON REFUSE D'ECRIRE A COTE. Sans ce garde, chaque ecriture levait une exception
    # qu'une boucle avec `2>&1 >/dev/null` avalait, et les captures etaient vides en
    # ayant l'air d'avoir tourne.
    if not cible.parent.is_dir():
        raise SystemExit(f'le dossier du banc est introuvable : {cible.parent}\n'
                         f'pose BANC_RUNTIME sur le dossier ou tourne docker compose')
    cible.write_text(contenu)


# ⚠️ UN BOUCHON PAR PERIODE. Rejouer la plage nuit sur des instants de 15h-17h ne dit
# RIEN de son comportement a 2h du matin : les regles lisent l'heure. C'est l'erreur que
# j'ai commise le 2026-10-15 en annoncant « aucun ecart » sur les quatre plages.
fichier = next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--bouchon=')),
               'bouchon.json')
bouchon = json.loads((S / fichier).read_text())
# Une capture par course, dans son propre fichier.
sortie = next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--sortie=')),
              '/tmp/capture.log')
dans(GX, "pkill mosquitto_sub; sleep 0.3; "
         f"(mosquitto_sub -h localhost -t '#' -v -F '%t|%p' > {sortie} 2>&1 &)")
time.sleep(1)

print(f"  banc : {len(bouchon)} points, plage « {PLAGE} », "
      f"valeurs du GX : {'ABSENTES' if SANS_GX else 'presentes'}, "
      f"solaire demain : {SOLAIRE_DEMAIN} kWh")
print('  heure   soc   prep     code')
print('  ' + '-' * 40)

for pt in bouchon:
    instant = pt.get('instant') or f"2026-10-15T{pt['heure']}:00+02:00"
    ctx = {
        'prep3erl': {'prep': float(pt['prep']), 'bridage': 0, 'rteDown': None,
                     'degrade': 'Non', 'bridageLongTerme': 0,
                     'heureUpdate': '15/10/2026 ' + pt['heure']},
        'socBatterie': float(pt['soc']),
        'minimumSocFromGx': 20,
        'hourlyUseKwh': {str(h): v for h, v in enumerate(CONSO)},
        'hourlyForecastByDay': {}, 'hourlyForecastDay': instant[:10],
        'windowGainPoints': 65, 'bmsAcceptedKw': 5.12,
        'bmsFullChargeRequest': False, 'bmsBalancing': False,
        'sunriseHoursFromHa': 8.17,
        # Ce dont la regle de NUIT a besoin, et que la fenetre ignore.
        'solarTomorrowKwh': SOLAIRE_DEMAIN, 'dailyUseKwh': 12.70, 'forecastFactor': 1.0,
        'socToHoldNightMax': None, 'gelNocturneDecide': False,
        'solarUsefulStart': 11, 'solarNoUsefulDay': False,
        'mpptStartHoursYesterday': 8.03, 'mpptStartSunriseRef': 8.17,
        'solarWeatherShift': 0,
    }
    ctx['prepCourant'] = ctx['prep3erl']
    if ARG_SOLAIRE is not None:
        table = table_horaire(SOLAIRE_DEMAIN)
        # le jour en cours et le lendemain : la regle de nuit cherche celui qui vient
        jour = instant[:10]
        demain = (datetime.date.fromisoformat(jour) + datetime.timedelta(days=1)).isoformat()
        ctx['hourlyForecastByDay'] = {jour: table, demain: table}
        ctx['hourlyForecastW'] = table
    if not SANS_GX:
        ctx.update({'acLimitAFromGx': 25,
                    'gridVoltageFromGx': float(pt.get('tension') or 237),
                    'chargeLimitAFromGx': 100, 'batteryVoltageFromGx': 52.24})
    ecrire('banc-heure.txt', instant)
    ecrire('banc-contexte.json', json.dumps(ctx, ensure_ascii=False))
    # ⚠️ LE MESSAGE SE CITE. Une heure qui contient une espace, comme « 14 23:00 »,
    # devenait deux arguments : le repere partait mutile et le comparateur ne trouvait
    # plus aucun tick. Il a alors annonce « aucun ecart » sur zero tick, le 2026-10-15.
    dans(GX, f"mosquitto_pub -h localhost -t {REPERE} -m '{pt['heure']}'")
    codes = [tirer('banc_ctx'), tirer(f'banc_soc_{PLAGE}'), tirer(f'{PLAGE}_tick')]
    time.sleep(0.6)
    print(f"  {pt['heure']:>11}  {pt['soc'].rjust(5)}  {pt['prep'].rjust(7)}   {' '.join(codes)}")

ecrire('banc-heure.txt', '')
print(f"  capture : {dans(GX, f'wc -l < {sortie}').strip()} lignes dans {sortie}")
