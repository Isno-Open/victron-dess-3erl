// La trajectoire de decharge du matin : une cible par creneau, qui DECROIT.
//
// POURQUOI. Tous les creneaux du matin portaient la meme cible, 30 %. DESS cherchait
// donc a l'atteindre des six heures, puis maintenait. Mesure du 2026-10-07 : la batterie
// a touche 30 % vers treize heures, et le reseau a pris le relais pendant deux heures
// EN HEURES PLEINES, 0,578 kWh a 0,2448.
//
// La cible de 30 % n'a de sens qu'a QUINZE HEURES, quand la fenetre s'ouvre. Avant, la
// batterie doit fournir la maison : chaque kWh qu'elle donne a dix heures est un kWh non
// achete a 0,2448, et il sera rachete a 0,035 dans l'apres-midi.
//
// COMMENT. On ne trace pas une droite : la consommation varie du simple au double selon
// l'heure, et le solaire aussi. On integre, creneau par creneau, ce que la batterie
// fournira reellement, et la cible suit cette descente. Le plancher reste la cible
// finale : on ne descend jamais sous ce que la fenetre pourra combler.
//
// ⚠️ CONTEXTE GLOBAL, ET NON `flow`. Le contexte de flux est CLOISONNE PAR ONGLET dans
// Node-RED : une valeur posee dans « Mesures et historiques » n'arrive jamais aux regles,
// qui vivent dans les onglets DESS. Releve le 2026-10-07 : les quatre regles tournaient
// depuis la veille sur leurs valeurs de repli, sans que rien ne le signale, parce que
// chaque lecture rendait `undefined` et que le code a justement prevu ce cas.
//
// C'est le prix de la separation en quatre onglets : ce qui les traverse doit etre global.

const usage = global.get('hourlyUseKwh');
const forecast = global.get('hourlyForecastW');
const usableKwh = Number(env.get('CAPA_UTILE_KWH'));
// ⚠️ LE PLANCHER VIENT DU GX, PAS DE L'ONGLET. Meme defaut que dans `night_charge.js`,
// releve le 2026-10-16 : `PLANCHER_SOC` n'est declare sur AUCUN onglet DESS depuis que le
// plancher est lu sur le GX, et `Math.max(NaN, x)` rend NaN. Mesure : les 18 creneaux du
// matin sortaient tous a NaN, la trajectoire descendante etait donc perdue et le GX
// recevait la cible unique sur toute la matinee.
const floorSoc = Number(global.get('minimumSocFromGx'));

const soc = Number(msg.soc);
const cible = Number(msg.cibleFinale);      // les 30 % calcules pour l'ouverture
const premier = Number(msg.plage.first);
const dernier = Number(msg.plage.last);

// ⚠️ Sans profil de consommation, on ne trace pas de trajectoire : la cible unique
// reprend ses droits. Mieux vaut le comportement d'hier qu'une descente inventee.
// ⚠️ `floorSoc` EST DANS CETTE LISTE, et il y manquait. Sans lui, la trajectoire se
// calculait quand meme et rendait dix-huit NaN, que le planning jetait en silence. Une
// trajectoire absente est un repli honnete ; dix-huit NaN sont une panne muette.
if (!usage || typeof usage !== 'object' || !Number.isFinite(soc)
    || !Number.isFinite(cible) || !Number.isFinite(usableKwh)
    || !Number.isFinite(floorSoc)) {
    msg.parCreneau = null;
    return msg;
}

const now = msg.now ? new Date(msg.now) : new Date();
const heureNow = now.getHours() + now.getMinutes() / 60;

/** Ce que la batterie devra fournir pendant une demi-heure donnee, en kWh. */
const aFournir = function (heureDecimale) {
    const h = Math.floor(heureDecimale) % 24;
    const c = Number(usage[String(h)]);
    if (!Number.isFinite(c)) return null;
    const p = (forecast && typeof forecast === 'object')
        ? (Number(forecast[String(h)]) || 0) / 1000 : 0;
    return Math.max(0, c - p) / 2;          // une demi-heure
};

// On descend creneau par creneau depuis le SOC actuel. La cible d'un creneau est le SOC
// attendu A SA FIN si la batterie fournit la maison jusque-la.
const parCreneau = {};
let socCourant = soc;
let incomplet = false;
for (let i = premier; i <= dernier; i++) {
    const heureCreneau = (i * 30) / 60;
    // Un creneau deja passe ne se planifie pas : on garde la cible finale, DESS ne le
    // regardera pas, et une valeur basse n'y ferait aucun mal.
    if (heureCreneau + 0.5 <= heureNow) { parCreneau[String(i)] = Math.round(cible); continue; }
    const besoin = aFournir(heureCreneau);
    if (besoin === null) { incomplet = true; break; }
    socCourant = socCourant - 100 * besoin / usableKwh;
    // ⚠️ On ne descend jamais sous la cible finale : au-dela, on viderait la batterie
    // sans que la fenetre puisse recharger davantage, donc pour rien.
    parCreneau[String(i)] = Math.round(Math.max(cible, Math.max(floorSoc, socCourant)));
}

msg.parCreneau = incomplet ? null : parCreneau;
msg.trajectoire = {
    depuis: Math.round(soc * 10) / 10,
    cibleFinale: Math.round(cible * 10) / 10,
    arriveePrevue: Math.round(socCourant * 10) / 10,
    creneaux: incomplet ? null : Object.keys(parCreneau).length,
};
node.status({ fill: incomplet ? 'yellow' : 'green', shape: 'dot',
    text: incomplet ? 'profil incomplet, cible unique'
        : soc.toFixed(0) + ' % -> ' + Math.round(cible) + ' % en ' + Object.keys(parCreneau).length + ' creneaux' });
return msg;
