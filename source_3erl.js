/**
 * La source 3ERL : elle appelle l'API et POSE le resultat dans le contexte global.
 * Elle ne decide rien, et personne d'autre n'appelle cette API.
 *
 * ⚠️ POURQUOI ELLE EXISTE. Le 2026-10-14, cinq onglets appelaient 3erl.fr a cinq
 * instants differents. Rien ne garantissait qu'ils voient le meme prix, et douze sujets
 * MQTT etaient publies par les quatre onglets DESS, le dernier ecrivant gagnant.
 * `prepCourant`, qui sert a valoriser la vente en euros, etait ecrit par les quatre
 * sans aucun garde.
 *
 * ⚠️ LA CADENCE SUIT CELLE DE 3ERL, qui la documente dans api_lisezmoi.json :
 *
 *     « L'API est mise a jour aux minutes 3, 18, 33, 48 et quelques secondes. Si nous
 *     n'avons pas pu obtenir les donnees de RTE, nous relancons un appel chaque minute.
 *     Inutile d'appeler notre API dans les 18 minutes qui suivent Heure_Update. »
 *
 * On interroge donc a partir de la minute 5, et on REESSAIE chaque minute tant que
 * `Heure_Update` n'a pas change. Mesure ce jour-la : pour le creneau de 14h15, l'API
 * n'a bascule qu'a 14h20:14, soit cinq minutes apres. Sans reessai, on aurait attendu
 * le quart d'heure suivant.
 */
const recu = msg.payload;

// ⚠️ UN REFUS N'EST PAS UNE VALEUR. Si l'appel a echoue, ou si la reponse n'a pas la
// forme attendue, on ne pose RIEN : la derniere valeur connue reste, avec son age, et
// c'est le consommateur qui decidera si elle est encore bonne. Ecraser par du vide
// ferait croire a une panne de 3ERL alors que c'est notre appel qui a rate.
if (!recu || typeof recu !== 'object' || recu.Dernier_PREP === undefined) {
    node.status({ fill: 'yellow', shape: 'ring', text: 'reponse inutilisable, rien pose' });
    return null;
}

const nombreOuNaN = function (x) {
    if (x === null || x === undefined || x === '') return NaN;
    const v = Number(x);
    return Number.isFinite(v) ? v : NaN;
};

const maintenant = Date.now();
const precedent = global.get('prep3erl') || {};
const heureUpdate = recu.Heure_Update || null;

// ⚠️ `Heure_Update` DIT A QUEL CRENEAU LE PRIX APPARTIENT, pas quand on l'a lu. C'est
// lui qui permet de savoir si 3ERL a publie le creneau courant, donc s'il faut
// reessayer. L'instant de notre lecture, lui, sert a mesurer l'age de la valeur.
const nouveau = heureUpdate !== precedent.heureUpdate;

const etat = {
    prep: nombreOuNaN(recu.Dernier_PREP),
    bridage: nombreOuNaN(recu.Bridage),
    bridageLongTerme: nombreOuNaN(recu.Bridage_Long_Terme),
    degrade: recu.mode_degrade === undefined ? null : recu.mode_degrade,
    degradeAujourdhui: nombreOuNaN(recu.mode_degrade_aujd),
    rteDown: recu.rte_indispo_depuis === undefined ? null : recu.rte_indispo_depuis,
    prd4: nombreOuNaN(recu.PRD4),
    profil: recu.PREP_Profile === undefined ? null : recu.PREP_Profile,
    heureUpdate: heureUpdate,
    luA: maintenant,
};
global.set('prep3erl', etat);

// ⚠️ LE PRIX PART AUSSI SEUL, car sell_tracker.js en a besoin pour integrer le gain en
// continu et ne lit pas la structure entiere. Un seul ecrivain, ici, au lieu de quatre.
if (Number.isFinite(etat.prep)) global.set('prepCourant', etat.prep);

node.status({
    fill: nouveau ? 'green' : 'grey', shape: 'dot',
    text: (nouveau ? 'nouveau ' : 'inchange ') + 'PREP ' + etat.prep + ' @ ' + heureUpdate,
});

msg.prep3erl = etat;
msg.prepNouveau = nouveau;
return msg;
