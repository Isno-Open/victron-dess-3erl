/**
 * Choisit QUI pilote : l'ESS classique en « batteries chargees », ou DESS avec nos
 * creneaux.
 *
 * ⚠️ POURQUOI CETTE BRIQUE EXISTE. Le 2026-10-14 a 15h50, DESS a repris la main sur le
 * planning : il ecrivait 48 creneaux de 900 s avec ses propres cibles, ecrasant les
 * notres en quelques secondes. Ses cibles etaient SOUS le SOC courant (68 % vise pour
 * 79 % reel), donc il a mis `ChargeRate` a 0 et le Multiplus s'est mis a DECHARGER,
 * en pleine fenetre Happy Heures ou le reseau coute 0,035 le kWh.
 *
 * Mesure a cet instant : MPPT 46 A, Multiplus -7,7 A, reseau -9 W. Seul le solaire
 * chargeait, a 1,9 kW au lieu des 5 possibles.
 *
 * ⚠️ ET POURQUOI ELLE EST DANS LE FLUX. Olivier, le jour meme : « c'est pas a toi de le
 * faire a la main c'est a node red ». Une bascule qui depend de quelqu'un qui surveille
 * n'est pas une bascule : elle tient tant qu'on regarde, et elle lache des qu'on
 * regarde ailleurs. Le pire cas est ici une charge au reseau en heures pleines, sept
 * fois le prix de la fenetre.
 */

/** Les deux pilotes possibles, nommes une fois. */
const PILOTE = { essCharge: 'ess_charge', dess: 'dess' };

/** Les valeurs que le GX attend. Elles ne se comparent pas a des nombres ecrits a la main. */
const DESS_MODE = { arrete: 0, auto: 1, achat: 2, vente: 3, externe: 4 };
const BATTERY_LIFE = { auto: 2, batteriesChargees: 9 };

const nombreOuNaN = function (x) {
    if (x === null || x === undefined || x === '') return NaN;
    const v = Number(x);
    return Number.isFinite(v) ? v : NaN;
};

const soc = nombreOuNaN(msg.soc);
const fullSoc = nombreOuNaN(env.get('SOC_PLEINE_PCT'));
const debutFenetre = nombreOuNaN(env.get('FENETRE_DEBUT_H'));
const finFenetre = nombreOuNaN(env.get('FENETRE_FIN_H'));

const d = msg.now ? new Date(msg.now) : new Date();
const heure = d.getHours() + d.getMinutes() / 60;

// ⚠️ SI UN PARAMETRE MANQUE, ON REND LA MAIN A DESS. C'est le refus sur : DESS tient
// compte des prix, « batteries chargees » achete sans rien regarder. Un doute doit
// fermer le robinet du reseau, pas l'ouvrir.
const parametresOk = Number.isFinite(fullSoc)
    && Number.isFinite(debutFenetre) && Number.isFinite(finFenetre);

const dansLaFenetre = parametresOk && heure >= debutFenetre && heure < finFenetre;
// ⚠️ Sans SOC connu, on ne force pas : on ne sait pas si la batterie a de la place.
const peutEncorePrendre = Number.isFinite(soc) && Number.isFinite(fullSoc) && soc < fullSoc;

const pilote = (dansLaFenetre && peutEncorePrendre) ? PILOTE.essCharge : PILOTE.dess;

const pourquoi = !parametresOk
    ? 'parametre manquant : on rend la main a DESS'
    : pilote === PILOTE.essCharge
        ? 'fenetre Happy Heures et batterie a ' + soc.toFixed(0) + ' % : on remplit au reseau'
        : dansLaFenetre
            ? 'batterie pleine (' + soc.toFixed(0) + ' %) : DESS reprend, la vente redevient possible'
            : 'hors fenetre : DESS pilote';

// ⚠️ ON N'ECRIT QUE SI LE PILOTE CHANGE. Reecrire le meme mode a chaque tick ferait
// repartir la planification de DESS a chaque fois, ce qui est exactement le defaut
// qu'on corrige.
const precedent = global.get('essPiloteCourant');
const change = precedent !== pilote;
global.set('essPiloteCourant', pilote);

msg.essPilote = pilote;
msg.essPourquoi = pourquoi;
msg.essChange = change;

node.status({
    fill: pilote === PILOTE.essCharge ? 'blue' : 'green', shape: 'dot',
    text: (change ? 'BASCULE -> ' : '') + pilote + ' : ' + pourquoi.slice(0, 44),
});

if (!change) return [null, [{ payload: { pilote: pilote, pourquoi: pourquoi, change: false } }]];

const portal = env.get('PORTAL_ID');
const ecrire = (chemin, valeur) => ({
    topic: 'W/' + portal + '/settings/0/Settings/' + chemin,
    payload: JSON.stringify({ value: valeur }),
});

const ecritures = pilote === PILOTE.essCharge
    ? [ecrire('DynamicEss/Mode', DESS_MODE.arrete),
       ecrire('CGwacs/BatteryLife/State', BATTERY_LIFE.batteriesChargees)]
    : [ecrire('CGwacs/BatteryLife/State', BATTERY_LIFE.auto),
       ecrire('DynamicEss/Mode', DESS_MODE.externe)];

return [ecritures, [{ payload: { pilote: pilote, pourquoi: pourquoi, change: true } }]];
