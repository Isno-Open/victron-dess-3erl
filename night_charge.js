// Faut-il charger la batterie au reseau pendant les heures creuses ?
//
// LA QUESTION. De 00h a 06h le reseau coute 0,1998, et de 06h a 15h il coute 0,2448.
// Si la journee qui vient ne produit pas assez pour couvrir la maison, on achetera de
// toute facon : autant acheter la nuit, moins cher, que le matin.
//
// MAIS presque jamais, et c'est le point. La fenetre Happy Heures fait entrer jusqu'a
// 7,1 kWh a 0,035, soit six fois moins que les heures creuses. Charger la nuit ne vaut
// donc le coup QUE si le deficit depasse ce que la fenetre pourra apporter.
//
// ⚠️ CES 7,1 kWh SONT CEUX DU CHARGEUR, et ce commentaire a eu raison seul pendant deux
// jours : du 14 au 16 octobre le code en comptait 10,0, parce qu'il lisait le plafond du
// PACK au lieu de celui du chargeur. Un commentaire juste au-dessus d'un code qui dit
// autre chose est pire qu'un commentaire absent, on le croit. Voir plus bas.
//
// Mesure du 2026-10-06 : consommation moyenne 12,36 kWh/jour sur quatorze jours, et une
// prevision de 5,84 kWh pour le 7 octobre, pourtant annonce pluvieux. Deficit 6,5 kWh,
// donc sous les 7,1 de la fenetre : meme un jour de pluie, il ne faut pas charger.
// La regle ne se declenchera qu'en plein hiver ou apres plusieurs jours gris.
//
// ⚠️ La prevision vient de Home Assistant, qui tourne sur une AUTRE machine que le GX.
// Si elle manque, on NE CHARGE PAS : acheter a 0,1998 sur une supposition est pire que
// de ne rien faire, puisque la fenetre a 0,035 vient de toute facon.
//
// ⚠️ CONTEXTE GLOBAL, ET NON `flow`. Le contexte de flux est CLOISONNE PAR ONGLET dans
// Node-RED : une valeur posee dans « Mesures et historiques » n'arrive jamais aux regles,
// qui vivent dans les onglets DESS. Releve le 2026-10-07 : les quatre regles tournaient
// depuis la veille sur leurs valeurs de repli, sans que rien ne le signale, parce que
// chaque lecture rendait `undefined` et que le code a justement prevu ce cas.
//
// C'est le prix de la separation en quatre onglets : ce qui les traverse doit etre global.

const STRATEGY = { targetSoc: 0, selfConsumption: 1 };
const RESTRICTION = { none: 0, batteryToGrid: 1, gridToBattery: 2, both: 3 };

const usableKwh = Number(env.get('CAPA_UTILE_KWH'));
// ⚠️ LE PLANCHER VIENT DU GX, PAS DE L'ONGLET. `PLANCHER_SOC` a ete retire des
// proprietes des onglets quand le plancher est devenu une lecture du GX, et ce fichier a
// continue de le demander. `env.get` d'une clef absente rend `undefined`, donc `Number`
// rend NaN, donc `inBatteryKwh` NaN, donc `shortfallKwh` NaN, donc `charge` FAUX.
//
// Mesure du 2026-10-16 sur le banc : la charge nocturne ne pouvait PLUS se declencher,
// quelle que soit la saison, et rien ne le disait. Les essais ne l'ont pas vu parce que
// leur harnais declarait la clef que la production n'a plus : un harnais plus riche que
// le reel donne une assurance fausse.
//
// Meme source que `dess_consignes.js`, qui lit deja cette valeur ainsi.
const floorSoc = Number(global.get('minimumSocFromGx'));
const floorOk = Number.isFinite(floorSoc);
// ⚠️ CE QUE LA FENETRE APPORTE VIENT DU CHARGEUR, PAS DU PACK. Deux plafonds, et ils ne
// disent pas la meme chose :
//
//     P_CHARGE_MAX_KW        5,0 kW    ce que la BATTERIE accepte, toutes sources
//     P_CHARGEUR_RESEAU_KW   3,55 kW   ce que le chargeur peut tirer du RESEAU
//
// La question posee ici est « combien de kWh le reseau pourra mettre dans le pack pendant
// la fenetre », donc c'est le second, et lui seul. Le solaire de la journee est deja
// deduit plus bas par `correctedKwh` : le compter une seconde fois dans l'apport de la
// fenetre faisait annoncer 10,0 kWh la ou le reseau n'en fait entrer que 7,1.
//
// Le chargeur de l'EasySolar-II 48/5000/70-50 fait 70 A, soit 3,55 kW sous 50,7 V. C'est
// une donnee de plaque, pas un reglage : le debridage du 2026-10-14 a porte le DVCC
// (70 vers 100 A) et DESS (3,55 vers 5,0 kW), jamais le chargeur. Le defaut est ne ce
// jour-la : les deux valeurs etaient confondues tant qu'elles valaient toutes deux 3,55.
const gridChargerKw = Number(env.get('P_CHARGEUR_RESEAU_KW'));
// ⚠️ ET IL REFUSE SI LA CLEF MANQUE. Sans ce test, une clef absente rendait NaN, donc un
// apport de fenetre NaN, donc `charge` faux : on ne chargeait plus jamais la nuit, et
// aucun message ne l'aurait dit. Meme defaut que la prevision absente, plus bas.
const chargerOk = Number.isFinite(gridChargerKw) && gridChargerKw > 0;
// ⚠️ CALCULEE, jamais declaree : voir daily_use.js. Une consommation ecrite dans les
// proprietes de l'onglet serait juste le jour de la mesure et fausse ensuite.
const dailyKwh = Number(global.get('dailyUseKwh'));
const windowStart = Number(env.get('FENETRE_DEBUT_H'));
const windowEnd = Number(env.get('FENETRE_FIN_H'));

// La prevision de production, posee dans le contexte par le noeud qui interroge
// Home Assistant. Un nombre, en kWh, ou rien.
const forecastRaw = global.get('solarTomorrowKwh');
// ⚠️ Number(null) vaut 0, et Number(undefined) vaut NaN. Sans ce test, une prevision
// ABSENTE passait pour « zero kWh attendu », donc un deficit maximal, donc une charge
// au reseau decidee sur une donnee qui n'existe pas. Releve en ecrivant les essais.
const forecastMissing = forecastRaw === null || forecastRaw === undefined || forecastRaw === '';
const forecastKwh = Number(forecastRaw);
const forecastOk = !forecastMissing && Number.isFinite(forecastKwh) && forecastKwh >= 0;

// ⚠️ La prevision est CORRIGEE par le biais mesure sur les jours passes : voir
// forecast_bias.js. Sans historique, le facteur vaut 1 et rien ne change.
const rawFactor = Number(global.get('forecastFactor'));
const factor = Number.isFinite(rawFactor) && rawFactor > 0 ? rawFactor : 1.0;
const correctedKwh = forecastOk ? forecastKwh * factor : null;
// Sans historique de consommation, on ne conclut pas non plus.
const useOk = Number.isFinite(dailyKwh) && dailyKwh > 0;

const soc = Number(msg.soc);
// Ce que la fenetre apporte, au RESEAU seul. Borne haute assumee : le taper du BQ34Z100
// la reduit quand le pack approche le plein, mais la regle ne se declenche justement que
// sur un pack bas. Surestimer l'apport fait charger MOINS souvent la nuit, donc acheter
// moins a 0,1998 : l'erreur penche du bon cote.
const windowKwh = chargerOk ? gridChargerKw * (windowEnd - windowStart) : null;

// Le deficit de la journee qui vient, une fois le solaire deduit.
const deficitKwh = (forecastOk && useOk) ? Math.max(0, dailyKwh - correctedKwh) : null;
// Ce que la batterie contient deja au-dessus du plancher, et qui comptera.
const inBatteryKwh = Number.isFinite(soc) ? Math.max(0, (soc - floorSoc) / 100 * usableKwh) : 0;
// Ce qu'il manquera encore apres la fenetre et apres ce qu'on a deja.
const shortfallKwh = (deficitKwh === null || windowKwh === null || !floorOk) ? null
    : Math.max(0, deficitKwh - windowKwh - inBatteryKwh);

const charge = shortfallKwh !== null && shortfallKwh > 0;
// On ne charge que ce qui manque, pas a fond : chaque kWh de trop est paye 0,1998
// alors qu'il serait entre a 0,035 pendant la fenetre.
const targetSoc = charge
    ? Math.min(100, soc + 100 * shortfallKwh / usableKwh)
    : null;

let pourquoi;
if (!chargerOk) pourquoi = 'P_CHARGEUR_RESEAU_KW absent : on ne charge pas';
else if (!floorOk) pourquoi = 'plancher du GX inconnu : on ne charge pas';
else if (!forecastOk) pourquoi = 'prevision absente : on ne charge pas';
else if (!useOk) pourquoi = 'consommation pas encore mesuree : on ne charge pas';
else if (!charge) pourquoi = 'deficit ' + deficitKwh.toFixed(1) + ' kWh couvert par la fenetre ('
    + windowKwh.toFixed(1) + ') et la batterie (' + inBatteryKwh.toFixed(1) + ')';
else pourquoi = 'il manquera ' + shortfallKwh.toFixed(1) + ' kWh : on charge jusqu a '
    + targetSoc.toFixed(0) + ' % en heures creuses';

node.status({ fill: charge ? 'yellow' : 'green', shape: 'dot', text: pourquoi.slice(0, 48) });

msg.charge = charge;
msg.chargeTargetSoc = targetSoc;
msg.chargeWhy = pourquoi;
msg.chargeDetail = {
    forecastKwh: forecastOk ? forecastKwh : null,
    factor: Math.round(factor * 1000) / 1000,
    correctedKwh: correctedKwh === null ? null : Math.round(correctedKwh * 100) / 100,
    dailyKwh: useOk ? Math.round(dailyKwh * 100) / 100 : null,
    deficitKwh: deficitKwh === null ? null : Math.round(deficitKwh * 10) / 10,
    windowKwh: windowKwh === null ? null : Math.round(windowKwh * 10) / 10,
    inBatteryKwh: Math.round(inBatteryKwh * 10) / 10,
    shortfallKwh: shortfallKwh === null ? null : Math.round(shortfallKwh * 10) / 10,
};
return msg;
