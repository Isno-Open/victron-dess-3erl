// Tient le profil HORAIRE de consommation de la maison, mesure heure par heure.
//
// POURQUOI UN PROFIL ET PAS UNE MOYENNE. Une consommation moyenne ne decrit aucune heure
// reelle. Mesure du 2026-10-06 sur 335 heures :
//
//     minuit  533 W      cinq heures  362 W      vingt heures  773 W
//
// Du simple au double dans la meme journee. Le parametre `CONSO_NUIT_KW`, declare a
// 620 W, surestimait la nuit de 43 % : tous les seuils de reserve etaient trop hauts,
// et on gelait la batterie des nuits ou ce n'etait pas necessaire.
//
// COMMENT. Chaque heure, on releve le compteur de consommation et on garde l'ecart avec
// le releve precedent. La moyenne glissante par heure du jour sort toute seule.
//
// ⚠️ Tant qu'une heure n'a pas assez de releves, elle ne rend RIEN. Le calcul qui s'en
// sert refuse alors de conclure, plutot que de combler le trou avec une valeur inventee.
//
// ⚠️ CONTEXTE GLOBAL, ET NON `flow`. Le contexte de flux est CLOISONNE PAR ONGLET dans
// Node-RED : une valeur posee dans « Mesures et historiques » n'arrive jamais aux regles,
// qui vivent dans les onglets DESS. Releve le 2026-10-07 : les quatre regles tournaient
// depuis la veille sur leurs valeurs de repli, sans que rien ne le signale, parce que
// chaque lecture rendait `undefined` et que le code a justement prevu ce cas.
//
// C'est le prix de la separation en quatre onglets : ce qui les traverse doit etre global.

// ⚠️ CONSTANTES DE METHODE, et non valeurs du produit. Elles ne decrivent ni le
// materiel ni un contrat : ce sont des choix d'algorithme, au meme titre que le fait de
// prendre une moyenne plutot qu'une mediane. Les declarer dans l'onglet laisserait croire
// qu'on les regle comme un tarif, alors que les changer change la METHODE.
const DAYS_KEPT = 14;
const DAYS_MINIMUM = 5;
// ⚠️ La borne de plausibilite se DERIVE de l'installation : en une heure, la maison ne
// peut pas consommer plus que ce que le compteur laisse entrer plus ce que les panneaux
// produisent. Ce n'est donc pas un reglage, c'est une consequence. La declarer laisserait
// croire qu'on peut la choisir, et elle derivverait sur une autre installation.
const PLAUSIBLE_MAX_KWH = Number(env.get('P_RESEAU_MAX_KW')) + Number(env.get('P_PV_CRETE_KW'));

const toHouse = Number(msg.inverterToAcOut);
const fromGrid = Number(msg.acIn1ToAcOut);
if (!Number.isFinite(toHouse) || !Number.isFinite(fromGrid)) {
    node.warn('hourly_use : compteurs absents');
    return null;
}
const total = toHouse + fromGrid;

const now = msg.now ? new Date(msg.now) : new Date();
// L'heure qui VIENT DE S'ECOULER : on releve a l'heure pile, l'ecart porte sur la
// precedente. La ranger sous l'heure courante decalerait tout le profil d'une heure.
const heureEcoulee = (now.getHours() + 23) % 24;

// ⚠️ AMORCAGE. Le flux met cinq jours a constituer son profil, pendant lesquels il ne
// peut rien conclure et la reserve nocturne ne se calcule pas. Or Home Assistant a deja
// l'historique : 335 heures mesurees au 2026-10-06. On accepte donc un profil d'amorcage,
// publie une fois sur MQTT et relu au demarrage.
//
// Ce n'est PAS une valeur en dur : ce sont des mesures, simplement faites ailleurs. Les
// releves du flux viennent ensuite s'y ajouter et prennent le dessus a mesure que la
// fenetre glissante se remplit.
// ⚠️ GLOBAL : l'amorcage est pose par le noeud qui relit MQTT, et une clef posee en
// global ne se lit pas en flow. Constate le 2026-10-08 : l'amorcage n'arrivait jamais,
// le profil n'etait donc jamais complet, night_need.js rendait null, et la batterie
// n'a pas ete gelee de la nuit. Elle est descendue de 95 % a 20 %.
const amorce = global.get('hourlyUseSeed');
const etat = flow.get('hourlyUseState') || (function () {
    const init = { last: null, parHeure: {} };
    if (amorce && typeof amorce === 'object') {
        for (const h in amorce) {
            const v = Number(amorce[h]);
            if (Number.isFinite(v) && v > 0) init.parHeure[String(h)] = [v];
        }
    }
    return init;
})();
let ajoute = null;
if (typeof etat.last === 'number') {
    const delta = total - etat.last;
    // Un compteur qui recule ou saute a ete remis a zero : on repart, on ne devine pas.
    if (delta > 0 && Number.isFinite(PLAUSIBLE_MAX_KWH) && delta < PLAUSIBLE_MAX_KWH) {
        const cle = String(heureEcoulee);
        const l = etat.parHeure[cle] || [];
        l.push(Math.round(delta * 1000) / 1000);
        if (Number.isFinite(DAYS_KEPT)) { while (l.length > DAYS_KEPT) l.shift(); }
        etat.parHeure[cle] = l;
        ajoute = { heure: heureEcoulee, kwh: delta };
    }
}
etat.last = total;
flow.set('hourlyUseState', etat);

// Le profil rendu : seulement les heures qui ont assez de releves.
const profil = {};
let completes = 0;
for (let h = 0; h < 24; h++) {
    const l = etat.parHeure[String(h)] || [];
    // Une heure amorcee compte des le premier element : la valeur vient d'une moyenne
    // sur plusieurs semaines, elle vaut mieux qu'un seul releve du flux.
    const seuil = (amorce && amorce[String(h)] !== undefined) ? 1 : DAYS_MINIMUM;
    if (Number.isFinite(seuil) && l.length >= seuil) {
        profil[String(h)] = Math.round(l.reduce((a, b) => a + b, 0) / l.length * 1000) / 1000;
        completes++;
    }
}
global.set('hourlyUseKwh', completes === 24 ? profil : null);

// La moyenne du jour en decoule, elle ne se mesure plus a part.
const jourKwh = completes === 24
    ? Object.keys(profil).reduce((a, k) => a + profil[k], 0)
    : null;
if (jourKwh !== null) global.set('dailyUseKwh', Math.round(jourKwh * 1000) / 1000);

node.status({ fill: completes === 24 ? 'green' : 'yellow', shape: 'dot',
    text: completes + '/24 heures mesurees'
        + (jourKwh === null ? '' : ', ' + jourKwh.toFixed(2) + ' kWh/jour') });

return [{ payload: {
    at: new Date().toISOString(),
    hoursComplete: completes,
    dailyKwh: jourKwh,
    added: ajoute,
    profile: profil,
} }];
