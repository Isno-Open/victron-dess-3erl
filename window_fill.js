// A quelle heure la batterie sera-t-elle pleine ?
//
// C'EST L'INVERSE DE night_need.js, et c'est volontaire. Le nocturne cumule ce que la
// batterie devra FOURNIR pour savoir ce qu'il faut garder. Ici on cumule ce qu'elle peut
// RECEVOIR pour savoir quand elle n'aura plus de place. Memes profils mesures, meme
// refus quand un profil manque.
//
// POURQUOI UNE ESTIMATION PLUTOT QU'UN SOC A L'INSTANT T. Regle posee par Olivier le
// 2026-10-15, apres la mesure du jour :
//
//     16h30   le MPPT passe de mppt_active a voltage_current_limited
//     16h45   SOC 99 %, la vente reste fermee car la regle exigeait 100 % STRICT
//     16h52   SOC 100 %, mais la consigne datait de 16h50 et valait encore 99
//     17h00   la plage « soir » prend le relais, la vente s'ouvre, le MPPT repart
//
// Entre 16h30 et 17h00, le solaire a ete bride faute d'avoir ou aller. Un seuil lu a
// l'instant T arrive toujours en retard d'un quart d'heure, puisque la consigne ne se
// reecrit qu'aux minutes 5, 20, 35 et 50. Une trajectoire, elle, n'a pas de retard.
//
// ⚠️ LA CONSOMMATION DE LA MAISON MANGE LA PUISSANCE DISPONIBLE. C'est le meme profil
// `hourlyUseKwh` que le nocturne lit, pour un usage inverse : la nuit il dit ce que la
// batterie doit fournir, ici il dit ce qui ne restera pas pour la charger.
//
// ⚠️ LA LIMITE D'ENTREE EST EN AMPERES, PAS EN WATTS. Elle vaut 25 A depuis le
// 2026-10-15, et la tension relevee ce jour-la va de 228,1 a 244,8 V : la puissance
// disponible varie donc de 7 % selon l'heure. On lit les deux depuis le GX, qui en est
// le proprietaire, comme le plancher de SOC.

const usage = global.get('hourlyUseKwh');            // { "0": kWh, "1": kWh, ... }
const forecastByDay = global.get('hourlyForecastByDay');
const usableKwh = Number(env.get('CAPA_UTILE_KWH'));
// La periode a couvrir. Par defaut la fenetre Happy Heures, mais le message peut en
// imposer une autre : les heures creuses d'hiver chargent aussi au reseau.
const windowStart = Number.isFinite(Number(msg.fillFromHour))
    ? Number(msg.fillFromHour) : Number(env.get('FENETRE_DEBUT_H'));
const windowEnd = Number.isFinite(Number(msg.fillToHour))
    ? Number(msg.fillToHour) : Number(env.get('FENETRE_FIN_H'));
const packLimitKw = Number(env.get('P_CHARGE_MAX_KW'));
// ⚠️ LE PLAFOND DE CHARGE EST ANNONCE PAR LE BMS, il ne se modelise pas.
//
// Releve le 2026-10-15 sur la fenetre, CCL annonce contre courant reel :
//
//     15h05  44 %   111,0 A annonces  ->  100,1 A reels (le reglage du GX plafonne)
//     16h05  90 %    88,8 A           ->   87,3 A
//     16h10  91 %    66,6 A           ->   66,8 A
//     16h15  93 %    44,4 A           ->   46,4 A
//     16h55 100 %     0,0 A           ->    0,0 A
//
// Le courant reel SUIT le CCL a l'ampere pres. Les « paliers » que j'avais mesures
// (4,59 / 2,74 / 0,24 kW) n'etaient qu'une reconstruction de ce que la batterie publie
// deja, et c'est pourquoi ils ne tenaient pas d'un jour a l'autre : 2,87 kW le 14/10
// contre 4,59 le 15. Je mesurais l'effet au lieu de lire la cause.
//
// ⚠️ ET LA CHUTE DE 16h30 N'EST PAS LE CCL. A cet instant il vaut toujours 44,4 A, mais
// le courant tombe a 9,1 A. Ce qui change, c'est l'EQUILIBRAGE :
//
//     cellule la plus haute   3,420 V  ->  3,497 V
//     ecart entre cellules       7 mV  ->     25 mV
//
// Le chargeur reduit pour laisser les cellules se rejoindre, sans que le BMS baisse son
// plafond. Pack Pylontech, 15 cellules, consigne 53,2 V soit 3,55 V par cellule.
//
// ⚠️ RESERVE D'OLIVIER, 2026-10-15 : « tu base cela sur des constats, pas sur que ca
// tienne dans le temps, on voit demain ». Les marches sont donc declarees en FRACTION du
// CCL maximal, pas en amperes ni en kilowatts : elles survivent a un changement de
// reglage, de pack ou de capacite. Les 5 marches relevees valent 5/5, 4/5, 3/5, 2/5 et 0
// de 111 A.
const paliers = env.get('PALIERS_CHARGE');

// ⚠️ CES DEUX VALEURS VIENNENT DU GX, elles ne se redeclarent pas. Le reglage vit dans
// /Settings/.../AcCurrentLimit et la tension est une mesure. Les ecrire ici en creerait
// une seconde definition, qui divergerait le jour ou Olivier change l'abonnement.
const acLimitA = Number(global.get('acLimitAFromGx'));
const gridVoltage = Number(global.get('gridVoltageFromGx'));

// ⚠️ LE PLAFOND DU PACK EST CELUI DU BMS QUAND IL PARLE. Le parametre n'est qu'un repli,
// comme pour la charge nocturne : le BMS annonce 5,328 kW, le repli en declare 5,0.
// ⚠️ LU EN GLOBAL, la ou bms_state.js le pose et ou dess_consignes.js le lit. Jusqu'au
// 2026-11-30 il etait lu dans `msg`, que rien dans le flux ne remplissait : seuls le banc
// et rejeu-fenetre.js le fournissaient. Un harnais plus riche que le reel.
const bmsKw = Number(global.get('bmsAcceptedKw'));
// Le reglage du GX et la tension REELLE du pack, tous deux lus. 52,24 V releves le
// 2026-10-15 contre 51,2 V nominaux : 2 % d'ecart, qui n'a pas a etre devine.
const gxChargeA = Number(global.get('chargeLimitAFromGx'));
const packVoltage = Number(global.get('batteryVoltageFromGx'));

const soc = Number(msg.soc);
const now = msg.now ? new Date(msg.now) : new Date();
const hour = now.getHours() + now.getMinutes() / 60;

// ⚠️ UN PROFIL ABSENT N'EST PAS UN PROFIL DE ZERO. Le nocturne a paye cette lecon le
// 2026-10-11 : `hourlyForecastW` valait `undefined`, chaque heure rendait 0, et le gel
// a bondi de 0,98 a 4,52 kWh. On refuse, et le refus se traduit par « on ne vend pas ».
// Le palier qui s'applique a un niveau de charge donne.
const palierDe = function (s) {
    for (let i = 0; i < paliers.length; i++) {
        const b = Number(paliers[i].jusquA);
        const kw = Number(paliers[i].kw);
        if (Number.isFinite(b) && Number.isFinite(kw) && s < b) return kw;
    }
    return 0;
};

// ⚠️ DEUX SORTIES, DEUX BESOINS. Releve par Olivier le 2026-10-15 : « pourquoi faire,
// on a dit qu'on abandonnait la version ccl et compagnie ».
//
//   `fillPalierKw`    ce que la batterie avale AU NIVEAU COURANT. C'est la SEULE sortie
//                     qui decide de la vente, et elle ne demande que le SOC et la table.
//
//   `fillStopAtHour`  quand elle cessera d'avaler, et `fillFullAtHour` quand elle sera
//     et le plein     pleine. Celles-la demandent l'abonnement, la tension et le plafond
//                     du pack, parce qu'il faut INTEGRER dans le temps.
//
// Refuser tout en bloc quand une valeur d'integration manquait privait la vente du
// palier, qui n'en avait pas besoin. On sert donc le palier d'abord, et on renonce a la
// projection seule si elle n'est pas calculable.
const manquePalier = [];
if (!Number.isFinite(soc)) manquePalier.push('SOC');
if (!Array.isArray(paliers) || !paliers.length) manquePalier.push('paliers de charge');

if (manquePalier.length) {
    node.status({ fill: 'yellow', shape: 'ring', text: 'sans palier : ' + manquePalier.join(', ') });
    msg.fillPalierKw = null;
    msg.fillStopAtHour = null;
    msg.fillFullAtHour = null;
    msg.fillReason = 'palier inconnu : ' + manquePalier.join(', ');
    return msg;
}

// Ce qu'il faut EN PLUS pour projeter dans le temps.
const manques = [];
if (!usage || typeof usage !== 'object') manques.push('profil de consommation');
if (!Number.isFinite(acLimitA)) manques.push('limite d entree du GX');
if (!Number.isFinite(gridVoltage)) manques.push('tension du GX');
if (!Number.isFinite(usableKwh)) manques.push('capacite utile');

// ⚠️ LE PALIER, POSE IMMEDIATEMENT : c'est lui qui decide de la vente, et il ne depend
// que du niveau de charge. La fonction `palierDe` est declaree plus bas ; on la rappelle
// ici une fois l'integration faite, mais le palier lui-meme est pose avant de renoncer.

// Le profil de production du jour vise, comme le nocturne le resout.
const jourVise = (msg.now ? String(msg.now) : new Date().toISOString()).slice(0, 10);
const profilDuJour = (forecastByDay && typeof forecastByDay === 'object')
    ? forecastByDay[jourVise] : null;

const consoDe = function (h) {
    const v = Number(usage[String(h % 24)]);
    return Number.isFinite(v) ? v : null;
};
const prodDe = function (h) {
    if (!profilDuJour || typeof profilDuJour !== 'object') return 0;
    const v = Number(profilDuJour[String(h % 24)]);
    return Number.isFinite(v) ? v / 1000 : 0;
};

// ⚠️ SANS LES VALEURS D'INTEGRATION, on rend le palier et on renonce au reste.
if (manques.length) {
    node.status({ fill: 'yellow', shape: 'ring',
                  text: 'palier seul : ' + manques.join(', ') });
    msg.fillPalierKw = palierDe(soc);
    msg.fillStopAtHour = null;
    msg.fillFullAtHour = null;
    msg.fillReason = 'palier ' + Math.round(palierDe(soc) * 1000)
                   + ' W, sans projection : ' + manques.join(', ');
    return msg;
}

// La place qui reste a remplir, en kWh.
const placeKwh = Math.max(0, (100 - soc) / 100 * usableKwh);

// ⚠️ DEJA PLEINE : pas d'estimation a faire, et la vente peut s'ouvrir tout de suite.
if (placeKwh <= 0) {
    msg.fillFullAtHour = hour;
    msg.fillPalierKw = 0;          // pleine : elle n'avale plus rien
    msg.fillStopAtHour = hour;     // et elle n'avale deja plus : c'est maintenant
    msg.fillPlaceKwh = 0;
    msg.fillReason = 'deja pleine';
    node.status({ fill: 'green', shape: 'dot', text: 'pleine' });
    return msg;
}

// ⚠️ ON N'ESTIME QUE DANS LA FENETRE. Ailleurs, le remplissage au reseau n'a pas lieu :
// la question ne se pose pas et la regle de vente ne doit pas s'appuyer sur un chiffre
// calcule pour une autre periode.
const depart = Math.max(hour, windowStart);
// ⚠️ LE BMS RESTE MAITRE AU-DESSUS. Le palier est ce qu'on autorise ; s'il annonce
// moins, c'est lui qui decide, comme pour la charge nocturne.
// ⚠️ UN REPLI N'EST PAS UN PLAFOND. `P_CHARGE_MAX_KW` est documente dans le build comme
// « repli si le BMS ne dit rien » : s'en servir comme borne dure l'aurait rendu
// prioritaire sur les RELEVES, alors que c'est une declaration. Defaut attrape le
// 2026-10-15 par l'essai du palier absurde : avec 100 A et avec 1000 A autorises, les
// deux retombaient a 5 kW et donnaient la meme heure.
//
// On prend donc le plus bas des RELEVES disponibles, et le parametre seulement quand il
// n'y en a aucun.
const releves = [];
if (Number.isFinite(gxChargeA) && Number.isFinite(packVoltage) && gxChargeA > 0) {
    releves.push(gxChargeA * packVoltage / 1000);
}
if (Number.isFinite(bmsKw) && bmsKw > 0) releves.push(bmsKw);
const packKw = releves.length ? Math.min.apply(null, releves) : packLimitKw;
// Le palier qui s'applique a un SOC donne : la premiere borne qu'il n'a pas atteinte.

// La borne d'entree du premier palier ou l'absorption devient negligeable : c'est a
// partir de la que le surplus n'a plus de place.
const seuilAvaleKw = Number(env.get('ABSORPTION_NEGLIGEABLE_KW'));
let borneArret = null;
if (Number.isFinite(seuilAvaleKw)) {
    for (let i = 0; i < paliers.length; i++) {
        const kwPalier = Number(paliers[i].kw);
        if (Number.isFinite(kwPalier) && kwPalier < seuilAvaleKw) {
            borneArret = i > 0 ? Number(paliers[i - 1].jusquA) : 0;
            break;
        }
    }
}
msg.fillBorneArret = borneArret;

// On avance par quarts d'heure : le profil est horaire, la decision est au quart.
// ⚠️ PAS DE CINQ MINUTES, PAS D'UN QUART D'HEURE. Le SOC franchit une borne de palier
// en cours de route : un pas trop large sauterait le changement et annoncerait le plein
// trop tot. Verifie par essai sur le 13 et le 15 octobre.
// ⚠️ UNE MINUTE, PAS CINQ. Defaut trouve par Olivier le 2026-10-15 : a 2,74 kW un pas
// de cinq minutes fait 2,25 points de SOC, donc on passait de 98 a 100,3 % sans ENTRER
// dans le palier a 0,24 kW. L'heure d'arret n'etait jamais projetee et le planning
// s'arretait au deuxieme palier. Une minute donne 0,45 point : aucune borne n'est
// sautee, et 120 tours couvrent les deux heures.
const PAS_H = 1 / 60;
let cumulKwh = 0;
let fullAt = null;
let incomplet = false;
let socCourant = soc;
let borneAt = (borneArret !== null && soc >= borneArret) ? depart : null;

for (let t = depart; t < windowEnd; t += PAS_H) {
    const h = Math.floor(t) % 24;
    const base = consoDe(h);
    if (base === null) { incomplet = true; continue; }
    // ⚠️ LE PLEIN N'EST PAS UNE DIVISION PAR LE PALIER. Correction d'Olivier le
    // 2026-10-15 : la maison et la batterie partagent les memes amperes. Imposer 5 kW
    // ne les donne pas si la maison en prend 3 :
    //
    //     maison a 415 W    5 922 + 471 - 415  = 5 978 W  ->  le palier de 5 kW passe
    //     maison a 3 kW     5 922 + 471 - 3000 = 3 393 W  ->  on n'obtient que 3,4 kW
    //
    // C'est pour cela que l'integration garde le profil horaire de consommation, comme
    // le nocturne, au lieu de diviser la place par une puissance.
    const resteKw = Math.max(0, (acLimitA * gridVoltage - base * 1000 + prodDe(h) * 1000) / 1000);
    const entreeKw = Math.min(palierDe(socCourant), packKw, resteKw);
    if (entreeKw <= 0) { continue; }
    cumulKwh += entreeKw * PAS_H;
    socCourant = soc + cumulKwh / usableKwh * 100;
    if (borneAt === null && borneArret !== null && socCourant >= borneArret) borneAt = t + PAS_H;
    if (cumulKwh >= placeKwh) { fullAt = t + PAS_H; break; }
}

// ⚠️ LE PALIER COURANT EST LA VRAIE SORTIE UTILE. Il dit ce que la batterie peut encore
// avaler a cet instant ; compare au surplus, il dit si le surplus a une place.
msg.fillPalierKw = palierDe(soc);
msg.fillPlaceKwh = Math.round(placeKwh * 1000) / 1000;
msg.fillCumulKwh = Math.round(cumulKwh * 1000) / 1000;
// ⚠️ L'HEURE QUI DECIDE. `null` = la batterie avalera encore jusqu'a la fin de la
// periode, donc le surplus aura toujours une place et il n'y a rien a vendre.
msg.fillStopAtHour = borneAt === null ? null : Math.round(borneAt * 100) / 100;

if (fullAt === null) {
    // ⚠️ PLEINE APRES LA FENETRE : la vente ne s'ouvrira pas pendant celle-ci, et c'est
    // le bon defaut. Rater le remplissage se paie la nuit en heures pleines a 0,2448 ;
    // rater la vente coute quelques centimes.
    msg.fillFullAtHour = null;
    msg.fillReason = incomplet
        ? 'profil horaire incomplet, pas d estimation sure'
        : 'pleine apres ' + windowEnd + 'h : ' + msg.fillCumulKwh + ' kWh pour '
          + msg.fillPlaceKwh + ' kWh de place';
} else {
    msg.fillFullAtHour = Math.round(fullAt * 100) / 100;
    const hh = Math.floor(fullAt);
    const mm = Math.round((fullAt - hh) * 60);
    msg.fillReason = 'pleine vers ' + hh + 'h' + String(mm).padStart(2, '0');
}

node.status({ fill: fullAt === null ? 'yellow' : 'green', shape: 'dot',
              text: msg.fillReason });
return msg;
