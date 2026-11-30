/**
 * Releve le prix du carburant a la station declaree, et le pose dans le contexte.
 *
 * ⚠️ POURQUOI UNE MESURE ET NON UN PARAMETRE. Le prix du carburant decide de ce que vaut
 * un kWh mis dans la voiture, et c'est de loin la destination la plus rentable : entre
 * 0,64 et 0,96 EUR/kWh d'essence evitee, contre 0,175 vendu a 3ERL au bon prix.
 * L'ecrire en dur le figerait, alors qu'il bouge chaque semaine.
 *
 * ⚠️ SOURCE OFFICIELLE : data.economie.gouv.fr, Ministeres economiques et financiers,
 * Licence Ouverte v2. C'est le flux qui alimente prix-carburants.gouv.fr.
 *
 * ⚠️ ET UNE STATION PRECISE. Relevé le 2026-10-15, les cinq stations d'une meme commune allaient
 * de 1,990 a 2,279 EUR le litre d'E10, soit 15 % d'ecart. Prendre une moyenne nationale
 * se tromperait de plus que la marge qu'on cherche a mesurer.
 */
const recu = msg.payload;

// ⚠️ UNE REPONSE INUTILISABLE NE REMPLACE PAS CE QU'ON SAIT. On garde la derniere
// valeur connue plutot que d'ecraser par du vide : un prix de la veille vaut mieux
// qu'aucun prix, et son age dira s'il est encore bon.
const lignes = recu && Array.isArray(recu.results) ? recu.results : null;
if (!lignes || lignes.length === 0) {
    node.status({ fill: 'yellow', shape: 'ring', text: 'reponse vide, rien pose' });
    return null;
}

const station = lignes[0];

const nombreOuNaN = function (x) {
    if (x === null || x === undefined || x === '') return NaN;
    const v = Number(x);
    return Number.isFinite(v) ? v : NaN;
};

/** L'age d'un releve, en heures, depuis l'horodatage que l'API donne. */
const ageHeures = function (iso) {
    if (!iso) return null;
    const t = Date.parse(String(iso));
    if (!Number.isFinite(t)) return null;
    return Math.round((Date.now() - t) / 3600000 * 10) / 10;
};

// ⚠️ LE CARBURANT UTILE EST DECLARE, il ne se devine pas : une Sealion 5 DM-i roule a
// l'E10, une autre voiture roulerait au gazole. Le changer ne doit pas demander de
// toucher au code.
const carburant = String(env.get('CARBURANT_VOITURE') || 'e10').toLowerCase();
const prix = nombreOuNaN(station[carburant + '_prix']);
const maj = station[carburant + '_maj'] || null;

if (!Number.isFinite(prix)) {
    node.status({ fill: 'yellow', shape: 'ring',
        text: 'pas de prix pour « ' + carburant +' » a cette station' });
    return null;
}

const etat = {
    carburant: carburant,
    prix: prix,
    maj: maj,
    ageHeures: ageHeures(maj),
    station: station.id || null,
    adresse: station.adresse || null,
    ville: station.ville || null,
    luA: Date.now(),
};
global.set('carburant', etat);

node.status({ fill: 'green', shape: 'dot',
    text: carburant.toUpperCase() + ' ' + prix.toFixed(3) + ' EUR/L, releve il y a '
        + etat.ageHeures + ' h' });

msg.carburant = etat;
return msg;
