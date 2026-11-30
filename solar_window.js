// A quelle heure le solaire commence-t-il a couvrir la maison, et jusqu'a quand ?
//
// POURQUOI CE CALCUL REMPLACE UNE CONSTANTE. La reserve nocturne depend du moment ou
// le solaire prend le relais. On l'approchait par « le lever plus une heure ». Mesure
// du 2026-10-06 sur le profil horaire reel :
//
//   6 octobre, beau    lever 7h56, production utile des 9h00   -> 1,07 h
//   7 octobre, pluie   lever 7h58, production utile des 11h00  -> 3,03 h
//
// Deux heures d'ecart sur une journee, et davantage en hiver ou le soleil reste bas.
// La constante etait juste un jour sur deux.
//
// Ce calcul prend tout a la fois : la SAISON, par la hauteur du soleil dans la journee,
// la METEO, par la nebulosite prevue, et l'ORIENTATION, puisque la prevision est faite
// pour cette installation. Rien a declarer, rien a ajuster deux fois par an.
//
// L'ENTREE est le profil horaire de Forecast.Solar, un objet { "AAAA-MM-JJ HH:MM": watts }.
// LA SORTIE est l'heure de debut et de fin de production utile, en heures decimales.
//
// ⚠️ CONTEXTE GLOBAL, ET NON `flow`. Le contexte de flux est CLOISONNE PAR ONGLET dans
// Node-RED : une valeur posee dans « Mesures et historiques » n'arrive jamais aux regles,
// qui vivent dans les onglets DESS. Releve le 2026-10-07 : les quatre regles tournaient
// depuis la veille sur leurs valeurs de repli, sans que rien ne le signale, parce que
// chaque lecture rendait `undefined` et que le code a justement prevu ce cas.
//
// C'est le prix de la separation en quatre onglets : ce qui les traverse doit etre global.

const watts = msg.payload && msg.payload.result ? msg.payload.result : null;
if (!watts || typeof watts !== 'object') {
    node.warn('solar_window : profil horaire absent');
    return null;
}

// La consommation a couvrir : la moyenne mesuree, ramenee en watts. C'est elle qui
// definit « utile » : produire 200 W quand la maison en tire 500 ne sert a rien.
// ⚠️ Pas de repli ecrit en dur : sans consommation mesuree, on ne conclut pas. Un
// seuil invente ferait sortir une heure de reprise fausse, et personne ne le verrait.
const dailyKwh = Number(global.get('dailyUseKwh'));
if (!Number.isFinite(dailyKwh) || dailyKwh <= 0) {
    node.warn('solar_window : consommation pas encore mesuree');
    return null;
}
const loadW = dailyKwh * 1000 / 24;

/** Regroupe le profil par jour, en heures decimales. */
const byDay = {};
for (const key in watts) {
    const jour = key.slice(0, 10);
    const h = Number(key.slice(11, 13)) + Number(key.slice(14, 16)) / 60;
    const w = Number(watts[key]);
    if (!Number.isFinite(h) || !Number.isFinite(w)) continue;
    (byDay[jour] = byDay[jour] || []).push([h, w]);
}

/** Premiere et derniere heure ou la production depasse la consommation. */
const utile = function (points) {
    const tries = points.slice().sort((a, b) => a[0] - b[0]);
    let debut = null, fin = null;
    for (const [h, w] of tries) {
        if (w > loadW) { if (debut === null) debut = h; fin = h; }
    }
    return { start: debut, end: fin };
};

const jours = Object.keys(byDay).sort();
const out = {};
for (const j of jours) out[j] = utile(byDay[j]);

// Le jour qui nous interesse : celui du message, sinon aujourd'hui.
const cible = msg.forDay || (msg.now ? String(msg.now).slice(0, 10)
    : new Date().toISOString().slice(0, 10));
const choisi = out[cible] || null;

// ⚠️ Un jour entierement couvert ne depasse JAMAIS la consommation : start et end sont
// alors null. Ce n'est pas une panne, c'est une journee sans apport solaire utile, et
// la regle nocturne doit en tenir compte, pas l'ignorer.
const aucunApport = choisi !== null && choisi.start === null;

// ⚠️ L'ECART METEO ENTRE DEUX JOURS, idee d'Olivier le 2026-10-06 : « le temps en plus
// ou en moins que la meteo donne sur une journee precedente et suivante ».
//
// Un modele est bien plus juste en DIFFERENTIEL qu'en absolu : son biais systematique,
// l'ombrage qu'il ignore, l'orientation approximative, s'annule quand on prend un ecart.
// Le profil annonce 9h aujourd'hui et 11h demain : ce +2 h est fiable meme si les deux
// valeurs absolues sont decalees de vingt minutes.
//
// On peut donc corriger la MESURE du CPI de ce que la meteo va changer :
//
//     estimation = mesure du CPI + derive astronomique + ecart meteo
//
// Chacun des trois termes apporte ce que les deux autres ignorent : la mesure porte
// l'ombrage et le site, l'astronomie porte la date, l'ecart porte le changement de temps.
const demain = jours[jours.indexOf(cible) + 1];
const suivant = demain ? out[demain] : null;
const ecartMeteo = (choisi && suivant && choisi.start !== null && suivant.start !== null)
    ? suivant.start - choisi.start
    : null;

global.set('solarUsefulStart', choisi ? choisi.start : null);
global.set('solarUsefulEnd', choisi ? choisi.end : null);
global.set('solarNoUsefulDay', aucunApport);
global.set('solarWeatherShift', ecartMeteo);

// Le profil previsionnel du jour vise, en watts par heure : c'est lui que night_need.js
// integre pour savoir ce que la batterie devra reellement fournir.
const profilHoraire = {};
for (const [h, w] of (byDay[cible] || [])) {
    const k = String(Math.floor(h));
    // plusieurs points dans la meme heure : on garde le plus fort, c'est celui qui
    // decide si la production couvre la maison.
    if (profilHoraire[k] === undefined || w > profilHoraire[k]) profilHoraire[k] = w;
}
// ⚠️ ON N'ECRASE PAS UNE PREVISION CONNUE PAR DU VIDE. Defaut mesure le 2026-10-11 a
// 1h du matin : la source Forecast.Solar ne rend plus le detail horaire la nuit, les
// capteurs `power_production_next_*` tombent a 0 et `msg.payload.result` ne contient
// plus le jour en cours. `hourlyForecastW` passait donc a null, et night_need.js
// calculait le besoin nocturne comme si le soleil ne se levait pas.
//
// Or la prevision du 11 EXISTAIT : elle avait ete posee a 23h, quand le 11 etait encore
// « demain ». C'est la meme donnee meteo, elle n'a pas vieilli en une heure.
//
// On garde donc la derniere prevision connue, A CONDITION qu'elle porte le jour qu'on
// vise. Le jour part avec elle, et night_need.js refuse si les deux ne concordent pas :
// une prevision d'hier pour aujourd'hui serait fausse, et le silence couterait plus que
// l'absence.
const connuJour = global.get('hourlyForecastDay');
const connuProfil = global.get('hourlyForecastW');
if (Object.keys(profilHoraire).length) {
    global.set('hourlyForecastW', profilHoraire);
    global.set('hourlyForecastDay', cible);
} else if (connuJour === cible && connuProfil && Object.keys(connuProfil).length) {
    node.warn('solar_window : la source ne donne plus ' + cible
            + ', on garde la prevision deja posee pour ce jour');
} else {
    global.set('hourlyForecastW', null);
    global.set('hourlyForecastDay', null);
}

// ⚠️ ET ON POSE TOUS LES JOURS CONNUS, PAS SEULEMENT LA CIBLE. Pose par Olivier le
// 2026-10-13 : « si fais-le, sinon on le fera jamais ».
//
// Le besoin de pointe concerne LE MATIN SUIVANT, qui est demain des qu'on calcule
// l'apres-midi. Avec un seul jour pose, ce calcul etait impossible hors de la nuit, et
// un tick de 16h rendait zero : la production de 16h depasse la consommation des la
// premiere heure, aucune heure de pointe n'etait comptee et le seuil tombait au plancher.
//
// On garde donc une table par jour. Chacune est remplacee quand la source la redonne, et
// les jours passes sont elagues pour que le contexte ne grossisse pas sans fin.
const parJour = global.get('hourlyForecastByDay') || {};
for (const j in byDay) {
    const t = {};
    for (const [h, w] of byDay[j]) {
        const k = String(Math.floor(h));
        if (t[k] === undefined || w > t[k]) t[k] = w;
    }
    if (Object.keys(t).length) parJour[j] = t;
}
// ⚠️ on ne garde que le jour vise et les suivants : une prevision d'hier ne sert a rien
// et ferait croire a une donnee fraiche.
for (const j in parJour) { if (j < cible) delete parJour[j]; }
global.set('hourlyForecastByDay', parJour);

// ⚠️ UNE TRACE PUBLIEE, parce que les journaux du GX ne sont pas accessibles : son root
// est inconnu. Sans elle, impossible de savoir si ce bloc s'execute, et j'ai perdu une
// demi-heure a interroger un contexte qui ne montrait rien.
msg.forecastJours = Object.keys(parJour).sort().join(' ');

const hm = (h) => h === null ? 'jamais'
    : Math.floor(h) + 'h' + String(Math.round((h % 1) * 60)).padStart(2, '0');
node.status({ fill: aucunApport ? 'yellow' : 'green', shape: 'dot',
    text: cible + ' : utile de ' + (choisi ? hm(choisi.start) : '?')
        + ' a ' + (choisi ? hm(choisi.end) : '?') });

return [{ payload: {
    at: new Date().toISOString(),
    forDay: cible,
    loadW: Math.round(loadW),
    start: choisi ? choisi.start : null,
    end: choisi ? choisi.end : null,
    noUsefulDay: aucunApport,
    nextDay: demain || null,
    nextStart: suivant ? suivant.start : null,
    weatherShiftHours: ecartMeteo === null ? null : Math.round(ecartMeteo * 100) / 100,
    allDays: out,
} }];
