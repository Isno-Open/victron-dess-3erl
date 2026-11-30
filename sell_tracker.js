// Ce que la vente RAPPORTE, integre en continu.
//
// ⚠️ ON COMPTE PAR CRENEAU DE 15 MINUTES, pas en continu. Pose par Olivier le
// 2026-10-13 : « tu prends le prix calcule sur 15 mn + les kW sur cette periode et tu
// fais un calcul de montant ».
//
// C'est la methode du reglement reel : RTE publie UN PREP par periode, et la
// remuneration se calcule periode par periode. Mon premier jet integrait au fil de l'eau
// avec le PREP de l'instant, ce qui attribue a une periode le prix d'une autre des que
// la publication arrive en retard. L'API 3ERL se met d'ailleurs a jour aux minutes 3, 18,
// 33 et 48, donc le prix d'un creneau n'est connu qu'apres son debut.
//
//     pour chaque creneau de 15 min :
//         kWh du creneau  =  somme ( puissance x duree )
//         gain            =  kWh x PART_PRODUCTEUR x PREP DU CRENEAU
//
// Le creneau se CLOT quand on en change : a ce moment-la, et seulement a ce moment-la,
// on connait a la fois son energie et son prix.
//
// ⚠️ UN PREP NEGATIF COMPTE EN NEGATIF. Si une injection passait malgre le filet, elle
// couterait, et le cumul doit le dire. On ne borne donc pas a zero.

const PART = Number(env.get('PART_PRODUCTEUR'));

const nombre = function (x) {
    if (x === null || x === undefined || x === '') return NaN;
    const v = Number(x);
    return Number.isFinite(v) ? v : NaN;
};

const w = nombre(msg.payload);
const maintenant = msg.now ? new Date(msg.now).getTime() : Date.now();
// Le PREP vient du contexte global : les onglets DESS l'y posent a chaque tick.
const prep = nombre(global.get('prepCourant'));

if (!Number.isFinite(w) || !Number.isFinite(PART)) {
    node.status({ fill: 'red', shape: 'ring', text: 'mesure ou part invalide' });
    return null;
}

// ⚠️ SANS PREP, ON N'INVENTE PAS DE PRIX. On accumule quand meme les kWh, et le gain
// reste en attente : un prix suppose ferait un chiffre d'apparence juste.
const precedent = global.get('sellLastAt');
const dt = (Number.isFinite(Number(precedent)) && maintenant > precedent)
    ? (maintenant - precedent) / 3600000 : 0;
global.set('sellLastAt', maintenant);

// ⚠️ Un ecart trop long veut dire que Node-RED a redemarre ou que la source s'est tue :
// integrer sur cette duree inventerait de l'energie. DECLARE, pas ecrit ici.
const ecartMax = nombre(env.get('VENTE_ECART_MAX_H'));
const valide = dt > 0 && dt <= (Number.isFinite(ecartMax) ? ecartMax : 0.25);

const kwh = valide ? (w / 1000) * dt : 0;

// Le creneau de 15 minutes auquel cette mesure appartient.
const CRENEAU_MIN = 15;
const dm = new Date(maintenant);
const creneau = Math.floor(maintenant / (CRENEAU_MIN * 60000));

// On accumule l'energie DANS le creneau courant, et on retient le dernier PREP vu
// pendant ce creneau : c'est le prix qui s'y applique.
const creneauPrec = Number(global.get('sellSlot'));
let creneauKwh = nombre(global.get('sellSlotKwh'));
let eur = 0;
if (Number.isFinite(creneauPrec) && creneauPrec !== creneau) {
    // ⚠️ LE CRENEAU SE CLOT : on connait enfin son energie ET son prix, on facture.
    const prixDuCreneau = nombre(global.get('sellSlotPrep'));
    const e = Number.isFinite(creneauKwh) ? creneauKwh : 0;
    if (e !== 0 && Number.isFinite(prixDuCreneau)) eur = e * PART * prixDuCreneau / 1000;
    creneauKwh = 0;
}
creneauKwh = (Number.isFinite(creneauKwh) ? creneauKwh : 0) + kwh;
global.set('sellSlot', creneau);
global.set('sellSlotKwh', creneauKwh);
if (Number.isFinite(prep)) global.set('sellSlotPrep', prep);

// Le jour courant, en heure LOCALE : l'UTC changerait de date a 2h du matin.
const d = new Date(maintenant);
const jour = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
           + '-' + String(d.getDate()).padStart(2, '0');

// ⚠️ LA REMISE A ZERO SE FAIT SUR LE CHANGEMENT DE JOUR, pas sur un horaire : un cron
// manque si Node-RED redemarre a minuit, le changement de date se constate toujours.
const jourPrec = global.get('sellDay');
let jourKwh = nombre(global.get('sellDayKwh'));
let jourEur = nombre(global.get('sellDayEur'));
if (jourPrec !== jour) {
    // on archive la veille avant d'effacer, pour que HA garde l'historique
    if (jourPrec) {
        global.set('sellPrevDay', jourPrec);
        global.set('sellPrevKwh', Number.isFinite(jourKwh) ? jourKwh : 0);
        global.set('sellPrevEur', Number.isFinite(jourEur) ? jourEur : 0);
    }
    jourKwh = 0; jourEur = 0;
    global.set('sellDay', jour);
}
jourKwh = (Number.isFinite(jourKwh) ? jourKwh : 0) + kwh;
jourEur = (Number.isFinite(jourEur) ? jourEur : 0) + eur;
global.set('sellDayKwh', jourKwh);
global.set('sellDayEur', jourEur);

let totKwh = nombre(global.get('sellTotalKwh'));
let totEur = nombre(global.get('sellTotalEur'));
totKwh = (Number.isFinite(totKwh) ? totKwh : 0) + kwh;
totEur = (Number.isFinite(totEur) ? totEur : 0) + eur;
global.set('sellTotalKwh', totKwh);
global.set('sellTotalEur', totEur);

msg.valeurs = {
    vente_jour_kwh: Math.round(jourKwh * 1000) / 1000,
    vente_jour_eur: Math.round(jourEur * 10000) / 10000,
    vente_total_kwh: Math.round(totKwh * 1000) / 1000,
    vente_total_eur: Math.round(totEur * 10000) / 10000,
    // le prix moyen REELLEMENT obtenu, qui n'est pas le PREP moyen de la journee
    vente_prix_moyen: totKwh > 0 ? Math.round(totEur / totKwh * 10000) / 10000 : 0,
    // ⚠️ l'energie du creneau EN COURS, pas encore facturee : elle le sera a sa cloture.
    vente_creneau_kwh: Math.round(creneauKwh * 1000) / 1000,
};

node.status({ fill: w > 0 ? 'green' : 'grey', shape: 'dot',
    text: jourEur.toFixed(3) + ' EUR ce jour, ' + totEur.toFixed(2) + ' au total'
        + ' | creneau ' + creneauKwh.toFixed(3) + ' kWh'
        + (Number.isFinite(prep) ? ' a ' + prep.toFixed(0) : ' (PREP inconnu)') });
return msg;
