# Le banc : un Node-RED isole, pour rejouer une journee sans toucher au GX

⚠️ **Le reseau du banc est `internal: true`** : aucune route vers le LAN. Verifie depuis
l'interieur du conteneur, et non affirme : le GX, Home Assistant et la passerelle rendent
tous `ENETUNREACH`. Sans cette ligne, le conteneur JOIGNAIT le vrai GX en
`<adresse du GX>:1883`, et les noeuds `mqtt out` du flux y auraient ecrit.

## Monter le banc

```bash
mkdir -p data mosq && cp mosquitto.conf mosq/
docker compose up -d
# la palette Victron, pour que le flux charge sans modification
(cd data && npm install @victronenergy/node-red-contrib-victron@1.7.29)
# l'horloge du banc et l'acces fichier, a coller dans data/settings.js
#   - le contenu de horloge-settings.js juste avant `module.exports = {`
#   - `fs: require('fs'),` dans `functionGlobalContext`
```

## Rejouer une journee

```bash
export BANC_RUNTIME=.          # le dossier ou tourne docker compose (celui qui contient data/)
python3 banc-build.py                    # fabrique les deux jeux de flux
cp flows-banc-avant.json data/flows.json && docker restart isno-nodered-banc
python3 banc-rejeu.py --sortie=/tmp/capture-avant.log
python3 banc-lire.py /tmp/capture-avant.log
```

`banc-rejeu.py --sans-gx` prive le contexte des quatre valeurs du GX : la vente doit
decider pareil, seule la projection doit renoncer.

## Les trois pieges, tous rencontres

**L'heure.** Le flux lit `new Date()`. L'horloge du processus se deplace par
`settings.js`, qui lit l'instant dans `/data/banc-heure.txt`. Fichier vide = heure reelle.
Les declencheurs horaires sont desarmes par `banc-build.py`, sinon le cron tournerait sur
une heure figee dans le passe.

**Le SOC n'est pas un global.** Il vit dans le contexte de l'ONGLET, sous
`#:(memoryOnly)::socBatterie`. Le banc l'injecte donc dans le noeud `{nom}_ctx` que
Victron alimente en production, et non a cote.

**La capture.** Un `echo >>` dans le fichier de `mosquitto_sub` est perdu : il garde le
fichier ouvert et ecrit a son propre offset. Un fichier par course. Et le decoupage en
ticks se fait sur le repere `banc/tick` publie avant chaque tick : la consigne a deux
sorties, le planning et le filet publient en parallele, leurs lignes s'entremelent, donc
aucun sujet du flux ne peut servir de borne.
