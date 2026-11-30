#!/usr/bin/env python3
"""Lit ce que le FAUX GX a recu, et le remet en face des heures rejouees.

Le decoupage se fait sur le repere `banc/tick` que le pilote publie avant chaque tick :
les horodatages de la capture sont l'heure reelle, et les deux branches de la consigne
publient en parallele, donc ni l'heure ni l'ordre des sujets ne peuvent servir de borne.
"""
import json, os, pathlib, subprocess, sys

S = pathlib.Path(os.environ.get('BANC_DIR', pathlib.Path(__file__).resolve().parent))
REPERE = 'banc/tick'
# L'identifiant du GX vient de la declaration unique, a la racine du depot.
_PORTAL = json.loads((pathlib.Path(__file__).resolve().parent.parent / 'installation.json').read_text())['gx']['portal_id']
BASE = 'W/' + _PORTAL + '/settings/0/Settings/DynamicEss/Schedule/'
fichier = sys.argv[1] if len(sys.argv) > 1 else '/tmp/capture.log'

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
        ticks[-1]['vu'][sujet] = charge

fichier_b = next((a.split('=', 1)[1] for a in sys.argv[2:] if a.startswith('--bouchon=')),
                 'bouchon.json')
bouchon = json.loads((S / fichier_b).read_text())
attendu = {pt['heure']: pt['soc'] for pt in bouchon}
print(f'  ticks captures : {len(ticks)} pour {len(bouchon)} points')
manque = [t['heure'] for t in ticks if t['heure'] not in attendu]
assert not manque, f'ticks inconnus : {manque}'

creneaux = sorted({int(s[len(BASE):].split('/')[0]) for t in ticks for s in t['vu']
                   if s.startswith(BASE)})
val = lambda vu, s: json.loads(vu[s])['value'] if s in vu else None
# ⚠️ ON DISTINGUE « pas ecrit » DE « ecrit a zero ». Les confondre m'a fait lire des
# cibles absentes la ou elles etaient ecrites.
vente = lambda v: 'OUI' if v == 1 else (' . ' if v == 0 else ' - ')

print(f'  creneaux ecrits : {creneaux}   (- = pas ecrit, . = 0, OUI = 1)')
print()
print('  heure   soc    ' + '  '.join(f'c{c}' for c in creneaux)
      + '   ecrit  cible  bride  pleine  raison')
print('  ' + '-' * 108)
for t in ticks:
    vu = t['vu']
    feed = [vente(val(vu, f'{BASE}{c}/AllowGridFeedIn')) for c in creneaux]
    print(f"  {t['heure']}  {attendu[t['heure']].rjust(5)}  " + '  '.join(feed)
          + f"   {str(len([s for s in vu if s.startswith(BASE)])).rjust(4)}"
          + f"   {str(val(vu, f'{BASE}{creneaux[0]}/TargetSoc')).rjust(4)}"
          + f"   {str(vu.get('isno/energie/filet_bride')).rjust(5)}"
          + f"   {str(vu.get('isno/energie/filet_batterie_pleine')).rjust(5)}"
          + f"   {vu.get('isno/energie/filet_raison', '')[:44]}")
