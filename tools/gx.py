"""Lit le GX a travers le tunnel, sans rien y changer.

⚠️ POURQUOI CET OUTIL EXISTE. La veille du pilotage se refait toutes les heures, et les
scripts de lecture vivaient dans le bloc-notes de la session : perdus a la session
suivante, reecrits de memoire, et deja divergents sur le portail et le port.

TROIS PIEGES QU'IL EVITE, tous payes une fois :

 1. **Le GX ne republie pas les sujets `N/` sans keepalive.** Un abonnement reste muet
    et on croit a une panne. Chaque lecture publie donc `R/<portail>/keepalive` d'abord.

 2. **`POST /inject/{id}` de Node-RED rend « OK » et ne declenche rien.** Trois
    diagnostics bases dessus ne mesuraient rien. Le seul indicateur honnete est
    `ticks` : les ecritures `W/` partent a chaque tick, que la decision change ou non.

 3. **`last_updated` de l'API de Home Assistant est en UTC.** Le 2026-10-16 cela m'a
    fait croire vingt minutes que la publication etait gelee depuis 10h40, alors qu'il
    etait 12h40. Cet outil n'affiche que des heures locales.

Usage :
    python3 tools/gx.py etat                  l'instantane : SOC, solaire, maison, reseau
    python3 tools/gx.py planning              les 48 creneaux DESS, heure locale
    python3 tools/gx.py ticks [secondes]      les ecritures `W/`, regroupees par tick
    python3 tools/gx.py lire <motif> [...]    n'importe quels sujets `N/`
"""
import datetime
import json
import pathlib
import sys
import time

import paho.mqtt.client as mqtt

# La declaration unique de l'installation, a la racine (hors depot). Ces outils n'en lisent
# que l'identifiant du GX et la section « acces ».
_DOC = json.loads((pathlib.Path(__file__).resolve().parent.parent / 'installation.json').read_text())
CONF = dict(_DOC.get('acces', {}), portal_id=_DOC['gx']['portal_id'])
PORTAL = CONF['portal_id']

# Ce que « etat » releve, et le nom court sous lequel il l'affiche.
SNAPSHOT = {
    'system/0/Dc/Battery/Soc': 'SOC %',
    'system/0/Dc/Battery/Power': 'batterie W',
    'system/0/Dc/Pv/Power': 'solaire W',
    'system/0/Ac/ConsumptionOnOutput/L1/Power': 'maison W',
    'system/0/Ac/Grid/L1/Power': 'reseau W',
    'settings/0/Settings/DynamicEss/Mode': 'DESS mode',
    'settings/0/Settings/DynamicEss/OperatingMode': 'DESS operating',
}
SCHEDULE_FIELDS = ['Start', 'Duration', 'AllowGridFeedIn', 'TargetSoc',
                   'Strategy', 'Restrictions', 'Flags']


def subscribe(patterns, seconds=6.0, keepalive=True):
    """S'abonne a des sujets `N/` et rend {sujet relatif: valeur}."""
    received = {}
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                         client_id='veille-%d' % int(time.time()))

    def on_connect(cl, _u, _f, _rc, _p=None):
        for p in patterns:
            cl.subscribe('N/%s/%s' % (PORTAL, p))
        # ⚠️ sans ce keepalive, le GX ne republie rien et la lecture rend zero sujet.
        if keepalive:
            cl.publish('R/%s/keepalive' % PORTAL, '')

    def on_message(_cl, _u, msg):
        try:
            value = json.loads(msg.payload.decode()).get('value')
        except (ValueError, UnicodeDecodeError):
            value = msg.payload.decode(errors='replace')
        received[msg.topic.replace('N/%s/' % PORTAL, '')] = value

    client.on_connect = on_connect
    client.on_message = on_message
    client.connect(CONF['mqtt_host'], CONF['mqtt_port'], 20)
    client.loop_start()
    time.sleep(seconds)
    client.loop_stop()
    return received


def cmd_etat():
    got = subscribe(list(SNAPSHOT))
    print(datetime.datetime.now().strftime('%d/%m %H:%M:%S'))
    for topic, label in SNAPSHOT.items():
        value = got.get(topic)
        shown = ('%.0f' % value) if isinstance(value, float) else value
        print('  %-16s %s' % (label, '(muet)' if value is None else shown))
    pv, house, batt = (got.get('system/0/Dc/Pv/Power'),
                       got.get('system/0/Ac/ConsumptionOnOutput/L1/Power'),
                       got.get('system/0/Dc/Battery/Power'))
    if None not in (pv, house, batt):
        # Le surplus que personne n'absorbe est celui qu'on perd si la vente est fermee.
        print('  %-16s %.0f W' % ('surplus', float(pv) - float(house) - float(batt)))


def cmd_planning():
    got = subscribe(['settings/0/Settings/DynamicEss/Schedule/+/+'], seconds=8.0)
    slots = {}
    for topic, value in got.items():
        parts = topic.split('/Schedule/')[1].split('/')
        slots.setdefault(int(parts[0]), {})[parts[1]] = value
    print('n   debut local       duree  vente    cible  strat  restr  flags')
    # ⚠️ UNE CIBLE AFFICHEE N'EST PAS UNE CIBLE ACTIVE. `dess_schedule.js` n'ecrit la cible
    # que pour la strategie « cible SOC » : en autoconsommation DESS l'ignore, donc le GX
    # garde la DERNIERE valeur ecrite, parfois vieille de plusieurs heures.
    #
    # Releve le 2026-10-16 a 19h20 : le creneau 47 affichait 77 % au milieu d'une serie qui
    # descendait vers 45,43, et j'ai cherche l'anomalie pendant dix minutes. Il n'y en avait
    # pas : 77 etait un residu qu'aucun tick ne reecrit, et que DESS n'applique pas.
    #
    # Une valeur qu'on affiche comme une consigne alors qu'elle n'en est pas est un
    # indicateur faux, et c'est le quatrieme de la journee.
    #
    # ⚠️ ET LA PREUVE, parce que la nuit du 15 au 16 semblait dire le contraire : le gel
    # avait maintenu 40 % avec, croyais-je, la strategie d'autoconsommation. Mesure du
    # 2026-10-16 a 19h20 sur `sensor.gx_device_dynamic_ess_target_soc` :
    #
    #     valeur 0,0, derniere mise a jour 17h00 locale
    #
    # 17h00 est exactement le passage du creneau 33 (fenetre, strategie 0, cible 100) au
    # creneau 34 (soir, strategie 1). DESS a donc mis sa cible a ZERO en entrant en
    # autoconsommation : il ignore bien celle du creneau. Le gel nocturne, lui, passe par
    # la strategie « cible SOC », pas par l'autoconsommation.
    AUTOCONSOMMATION = 1
    for n in sorted(slots):
        s = slots[n]
        start = s.get('Start')
        when = (datetime.datetime.fromtimestamp(start).strftime('%d/%m %H:%M')
                if start else '?')
        cible = s.get('TargetSoc')
        if s.get('Strategy') == AUTOCONSOMMATION and cible is not None:
            cible = '(%s)' % cible          # entre parentheses : posee mais sans effet
        print('%-3d %-16s %5s %6s %8s %6s %6s %6s' % (
            n, when, s.get('Duration'), s.get('AllowGridFeedIn'), cible,
            s.get('Strategy'), s.get('Restrictions'), s.get('Flags')))
    print('--- %d creneaux ---' % len(slots))
    print('une cible entre parentheses est posee sur le GX mais SANS EFFET : la strategie')
    print('est l autoconsommation, DESS ignore la cible, et le plancher du GX decide.')
    missing = [n for n, s in slots.items()
               if any(f not in s for f in SCHEDULE_FIELDS)]
    if missing:
        print('⚠️ champs manquants sur les creneaux %s (relance, le GX publie par vagues)'
              % ', '.join(map(str, missing)))


def cmd_ticks(seconds):
    """Capture les ecritures `W/`. Un tick en produit une rafale, sinon rien."""
    lines = []
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                         client_id='veille-ticks-%d' % int(time.time()))
    prefix = 'W/%s/settings/0/Settings/DynamicEss/' % PORTAL
    client.on_connect = lambda cl, _u, _f, _rc, _p=None: cl.subscribe('W/%s/#' % PORTAL)
    client.on_message = lambda _cl, _u, m: lines.append(
        (time.time(), m.topic.replace(prefix, '')))
    client.connect(CONF['mqtt_host'], CONF['mqtt_port'], 20)
    client.loop_start()
    deadline = time.time() + seconds
    while time.time() < deadline:
        time.sleep(1)
    client.loop_stop()

    # ⚠️ ZERO ECRITURE N'EST PAS UN SUCCES. Le 2026-10-15, un comparateur a conclu
    # « aucun ecart » sur zero tick, et j'ai failli le lire comme un vert. Les ticks
    # tombent aux minutes 0, 15, 30 et 45 : une capture plus courte peut tomber entre
    # deux, et c'est alors une mesure absente, pas une mesure rassurante.
    if not lines:
        print('AUCUNE ecriture en %.0f s. Ce n est PAS un succes : les ticks tombent aux'
              ' minutes 0, 15, 30 et 45, la capture est peut-etre tombee entre deux.'
              % seconds)
        return 2

    bursts, current = [], [lines[0]]
    for line in lines[1:]:
        if line[0] - current[-1][0] < 5:
            current.append(line)
        else:
            bursts.append(current)
            current = [line]
    bursts.append(current)

    for burst in bursts:
        slots = sorted({int(t.split('/')[1]) for _, t in burst if t.startswith('Schedule/')})
        print('%s  %3d ecritures  creneaux %s' % (
            datetime.datetime.fromtimestamp(burst[0][0]).strftime('%H:%M:%S'), len(burst),
            ('%d..%d' % (slots[0], slots[-1])) if slots else 'aucun'))
        fields = {}
        for _, topic in burst:
            if topic.startswith('Schedule/'):
                fields[topic.split('/')[2]] = fields.get(topic.split('/')[2], 0) + 1
        if fields:
            print('     ' + ', '.join('%s x%d' % kv for kv in sorted(fields.items())))
        others = sorted({t for _, t in burst if not t.startswith('Schedule/')})
        if others:
            print('     hors planning : ' + ', '.join(others))
    return 0


def main():
    args = sys.argv[1:]
    command = args[0] if args else 'etat'
    if command == 'etat':
        cmd_etat()
    elif command == 'planning':
        cmd_planning()
    elif command == 'ticks':
        return cmd_ticks(float(args[1]) if len(args) > 1 else 300)
    elif command == 'lire':
        if len(args) < 2:
            print(__doc__)
            return 2
        for topic, value in sorted(subscribe(args[1:]).items()):
            print('%-62s %s' % (topic, value))
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
