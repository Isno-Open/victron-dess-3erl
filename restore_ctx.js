// Remet dans le contexte ce que le courtier a garde, au demarrage du flux.
//
// ⚠️ TOUT EN GLOBAL. Le contexte `flow` est cloisonne par onglet : ces valeurs sont
// posees ici, dans « Mesures et historiques », et lues dans les quatre onglets DESS.
// Posees en flow, elles n'y arrivent jamais, et rien ne le signale : la lecture rend
// `undefined`, et le code, qui prevoit ce cas, retombe sur son repli.
//
// Mesure du 2026-10-08 : c'est exactement ce qui s'est passe. Le profil horaire et le
// lever n'arrivaient pas aux regles, `night_need.js` rendait null, la batterie n'a pas
// ete gelee et elle est descendue de 95 % a 20 % entre 17h et 6h.
//
// ⚠️ ET LE PROFIL SE TRAITE AVANT LA TABLE. Il n'y figure pas, puisque c'est un objet
// et non un nombre. Le tester apres le `return null` des clefs inconnues le rendait
// inatteignable : il n'a jamais ete restaure une seule fois.

// Les valeurs simples : un sujet MQTT, un nom dans le contexte.
const CIBLE = {
    conso_jour_moyenne: 'dailyUseKwh',
    facteur_prevision: 'forecastFactor',
    solaire_utile_debut: 'solarUsefulStart',
    solaire_utile_fin: 'solarUsefulEnd',
    prevision_du_jour: 'forecastYesterdayKwh',
    lever_du_soleil: 'sunriseHoursFromHa',
    mppt_demarrage_hier: 'mpptStartHoursYesterday',
    mppt_demarrage_jour: 'mpptStartToday',
    lever_de_reference: 'mpptStartSunriseRef',
    gain_fenetre: 'windowGainPoints',
};

const cle = String(msg.topic).split('/').pop();

// Le profil horaire est un OBJET : il se traite AVANT la table, ou il ne figure pas.
if (cle === 'profil_horaire') {
    let p = msg.payload;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { return null; } }
    if (!p || typeof p !== 'object') { node.warn('profil horaire illisible'); return null; }
    global.set('hourlyUseSeed', p);
    node.status({ fill: 'green', shape: 'dot',
        text: 'profil amorce, ' + Object.keys(p).length + ' heures' });
    return [{ payload: { restored: 'hourlyUseSeed', hours: Object.keys(p).length } }];
}

const nom = CIBLE[cle];
if (!nom) return null;
const v = Number(msg.payload);
if (!Number.isFinite(v)) return null;
global.set(nom, v);
node.status({ fill: 'green', shape: 'dot', text: nom + ' = ' + v });
return [{ payload: { restored: nom, value: v } }];
