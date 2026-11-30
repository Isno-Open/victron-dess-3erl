// Mesure de combien la prevision solaire se trompe, et corrige la suivante.
//
// POURQUOI. forecast_solar annonce des kWh pour une installation theorique : il ignore
// l'ombrage, l'encrassement, le vieillissement des panneaux et l'orientation reelle.
// Mesure du 2026-10-06 sur douze jours : il annonce 5,84 kWh la ou le rendement observe
// donne 5,25, soit 11 % d'optimisme. Une regle qui ACHETE de l'electricite sur cette
// prevision doit connaitre ce biais.
//
// COMMENT. Chaque jour on garde le couple (ce qui etait prevu, ce qui a ete produit).
// Le facteur est la moyenne des rapports. Il se recalcule tout seul : si les panneaux
// s'encrassent, il baisse ; apres un nettoyage, il remonte. Rien n'est declare.
//
// ⚠️ TROIS GARDE-FOUS, chacun pour une facon de se tromper :
//  - moins de jours que le minimum : on rend 1, donc aucune correction ;
//  - un rapport aberrant est ecarte, pas moyenne : un jour ou l'onduleur a ete coupe
//    rendrait un rapport proche de zero et tirerait le facteur vers le bas pendant
//    deux semaines ;
//  - le facteur est BORNE : meme avec de mauvaises donnees, il ne peut pas rendre une
//    prevision absurde, dans un sens ou dans l'autre.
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
const DAYS_MINIMUM = 6;
const RATIO_MIN = 0.2;         // en dessous, ce n'est pas une erreur de prevision
const RATIO_MAX = 3.0;
const FACTOR_MIN = 0.5;        // au-dela, ce n'est plus une correction
const FACTOR_MAX = 1.5;
const NEUTRAL = 1.0;           // l'absence de correction, ce n'est pas un reglage

const forecasted = Number(msg.forecastedKwh);   // ce qui etait prevu pour ce jour
const produced = Number(msg.producedKwh);       // ce qui a ete produit

const history = flow.get('forecastBiasHistory') || { ratios: [] };
let added = null;
const previsionMinimale = 0.5;   // constante de methode : sous ce seuil, le rapport explose
if (Number.isFinite(forecasted) && Number.isFinite(produced)
    && Number.isFinite(previsionMinimale) && forecasted > previsionMinimale) {
    // ⚠️ Sous ce seuil, le rapport explose : diviser 1,2 par 0,1 donne 12, et ce
    // n'est pas un biais de 1200 %, c'est une division par presque rien.
    const ratio = produced / forecasted;
    if (ratio >= RATIO_MIN && ratio <= RATIO_MAX) {
        history.ratios.push(Math.round(ratio * 1000) / 1000);
        if (history.ratios.length > DAYS_KEPT) history.ratios.shift();
        added = ratio;
    } else {
        node.warn('prevision ' + forecasted.toFixed(2) + ' kWh, produit '
                  + produced.toFixed(2) + ' : rapport ' + ratio.toFixed(2) + ' ecarte');
    }
}
flow.set('forecastBiasHistory', history);

const enough = history.ratios.length >= DAYS_MINIMUM;
let factor = NEUTRAL;
if (enough) {
    const mean = history.ratios.reduce((a, b) => a + b, 0) / history.ratios.length;
    factor = Math.min(FACTOR_MAX, Math.max(FACTOR_MIN, mean));
}
global.set('forecastFactor', factor);

node.status({ fill: enough ? 'green' : 'yellow', shape: 'dot',
    text: enough ? 'facteur ' + factor.toFixed(3) + ' sur ' + history.ratios.length + ' jours'
                 : history.ratios.length + ' jour(s), il en faut ' + DAYS_MINIMUM });

return [{ payload: {
    at: new Date().toISOString(),
    factor: Math.round(factor * 1000) / 1000,
    applied: enough,
    days: history.ratios.length,
    added: added === null ? null : Math.round(added * 1000) / 1000,
    ratios: history.ratios,
} }];
