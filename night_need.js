// Combien la batterie devra-t-elle fournir d'ici a ce que le solaire prenne le relais ?
//
// POURQUOI CE CALCUL REMPLACE « heures x consommation ». L'ancien modele cherchait une
// heure pivot et multipliait : comme si la batterie fournissait tout jusque-la, puis plus
// rien. Deux defauts, releves par Olivier le 2026-10-06 :
//
//  1. Le solaire REDUIT la decharge bien avant de la couvrir. A 8h du matin il donne
//     97 W pour 456 consommes : la batterie n'en fournit que 359, pas 456. Compter
//     l'heure pleine surestime le besoin et gele des nuits qui n'en avaient pas besoin.
//
//  2. La consommation n'est pas une constante. Mesure sur 335 heures : 533 W a minuit,
//     362 W a cinq heures, 773 W a vingt heures. La valeur declaree, 620 W, etait fausse
//     de 43 % sur la nuit.
//
// On integre donc, heure par heure, ce que la batterie devra reellement donner :
//
//     besoin = somme sur chaque heure de max(0, consommation mesuree - production prevue)
//
// Plus d'heure pivot a chercher, plus de seuil a choisir, plus de « retard de production »
// a declarer. Les deux profils sont des mesures ou des previsions, rien n'est pose.
//
// ⚠️ CONTEXTE GLOBAL, ET NON `flow`. Le contexte de flux est CLOISONNE PAR ONGLET dans
// Node-RED : une valeur posee dans « Mesures et historiques » n'arrive jamais aux regles,
// qui vivent dans les onglets DESS. Releve le 2026-10-07 : les quatre regles tournaient
// depuis la veille sur leurs valeurs de repli, sans que rien ne le signale, parce que
// chaque lecture rendait `undefined` et que le code a justement prevu ce cas.
//
// C'est le prix de la separation en quatre onglets : ce qui les traverse doit etre global.

// Le profil horaire de consommation, mesure : { "0": kWh, "1": kWh, ... }
const usage = global.get('hourlyUseKwh');
// Le profil horaire de production prevue, en watts : { heure decimale: watts }
const forecast = global.get('hourlyForecastW');

// ⚠️ L'heure des Happy Heures est DECLAREE dans l'onglet, elle ne s'ecrit pas ici.
// Si le contrat change, un seul endroit bouge.
const finParDefaut = Number(env.get('FENETRE_DEBUT_H'));

const now = msg.now ? new Date(msg.now) : new Date();
const heure = now.getHours() + now.getMinutes() / 60;

if (!usage || typeof usage !== 'object') {
    node.warn('night_need : profil de consommation absent');
    return null;
}

// ⚠️ UNE PREVISION ABSENTE N'EST PAS UNE PREVISION DE ZERO. Defaut mesure le
// 2026-10-11 a 1h du matin : `hourlyForecastW` etait `undefined` dans le contexte
// global, et rien ne le verifiait. `prodDe()` rendait donc 0 pour chaque heure, le
// besoin etait calcule comme si le soleil ne se levait pas, et il a bondi de 0,98 a
// **4,52 kWh**. Le seuil de gel a suivi : 29,7 % a minuit, **64,6 %** une heure plus
// tard, au-dessus de la charge reelle de 56 %. La batterie s'est figee et le reseau a
// pris toute la nuit, pour environ 0,35 EUR.
//
// Le profil de consommation, lui, etait bien verifie juste au-dessus. L'asymetrie
// venait de la : une hypothese implicite d'un cote, un refus de l'autre.
//
// On refuse donc, et le gel ne s'enclenche pas : laisser la batterie servir coute
// moins cher que la geler sur une hypothese fausse.
// ⚠️ ET ELLE DOIT PORTER LE BON JOUR. solar_window.js garde la derniere prevision
// connue quand la source se tait la nuit, mais une prevision d'hier pour aujourd'hui
// serait fausse. Le jour voyage donc avec elle, et on le verifie ici.
const forecastDay = global.get('hourlyForecastDay');
const jourVise = (msg.now ? String(msg.now) : new Date().toISOString()).slice(0, 10);

// ⚠️ LA TABLE PAR JOUR SUFFIT, et elle prime sur `hourlyForecastDay`. Defaut mesure le
// 2026-10-14 a 2h du matin, premiere nuit apres l'ajout de la table :
//
//     hourlyForecastByDay   ['2026-10-13', '2026-10-14', '2026-10-15']
//     hourlyForecastDay     2026-10-13          <<< en retard
//     jourVise              2026-10-14
//
// Le controle `forecastDay === jourVise` refusait donc tout, alors que la table AVAIT le
// bon jour. Le gel ne s'est pas enclenche a 35 % pour un seuil de 36, et la batterie
// serait descendue a son plancher.
//
// La cause du retard est connue : `solar_window.js` nomme le jour en UTC, et son tick de
// 01h12 locale tombe a 23h12 UTC la veille. Entre minuit et 2h, `hourlyForecastDay` porte
// donc encore la date d'hier. C'est le defaut de fuseau releve le 12 et laisse en suspens.
//
// Le controle porte desormais sur ce qui sert vraiment : avoir une prevision POUR LE JOUR
// VISE, d'ou qu'elle vienne.
const tablesJours = global.get('hourlyForecastByDay') || {};
const dansLaTable = !!(tablesJours[jourVise] && Object.keys(tablesJours[jourVise]).length);
const bonJour = dansLaTable || forecastDay === jourVise;

if (!forecast || typeof forecast !== 'object' || Object.keys(forecast).length === 0
    || !bonJour) {
    const raison = (forecast && bonJour === false)
        ? 'prevision pour ' + String(forecastDay) + ', pas pour ' + jourVise
        : 'prevision horaire absente';
    node.warn('night_need : ' + raison + ', on ne gele pas');
    node.status({ fill: 'red', shape: 'ring', text: raison + ' : pas de gel' });
    msg.nightNeedKwh = null;
    msg.peakNeedKwh = null;
    msg.nightNeed = { reliable: false, raison: raison };
    return msg;
}

// ⚠️ LA CONSOMMATION VIENT DE LA MESURE EN CONTINU, PAS DU PROFIL. Pose par Olivier le
// 2026-10-12 : « il faut pas faire selon un profil mais selon une conso plutot
// algorithmes que deterministe ».
//
// Le profil predit l'heure 7 par la moyenne des heures 7 passees : il porte un biais
// permanent et ne voit pas ce qui se passe maintenant. Mesure le matin meme :
//
//     reel de 6h a 8h      0,41 kWh/h
//     profil annonce       0,33 kWh/h      ->  -23 %
//
// Le gel avait reserve 1,10 kWh pour un besoin reel de 1,70 : la batterie a touche son
// plancher a 8h et le reseau a pris le relais en heures PLEINES, apres qu'on l'ait videe
// quand il coutait moins cher. Voir load_tracker.js.
//
// ⚠️ ET LE PROFIL EST DEJA AU BON NIVEAU. Verifie le 2026-10-12 a 23h :
//
//     somme du profil     11,77 kWh/jour
//     conso mesuree       11,75 kWh/jour
//     facteur de niveau    0,998
//
// `hourly_use.js` construit le profil DEPUIS les relevés : il n'y a pas de biais de
// niveau a corriger. Le « -23 % » releve le matin du 12 n'etait pas un biais
// systematique, c'etait la variation normale d'un jour a l'autre.
//
// Remplacer la moyenne par la mesure instantanee a donc AMPLIFIE le bruit au lieu de le
// reduire. La mesure ne sert plus qu'a corriger un ecart MODESTE, dans des bornes
// etroites et declarees : elle rattrape une journee franchement plus chargee, et elle ne
// peut plus multiplier le besoin par quatre.
//
// Defaut mesure le 2026-10-12 a 23h, quelques heures apres avoir mis la mesure a la
// place du profil :
//
//     conso mesuree      1 058 W   (le SOIR : cuisine, television)
//     besoin de pointe   6,02 kWh  annonce pour le MATIN
//     seuil de gel       79,4 %    au-dessus des 45 % reels
//
// Le besoin reel du matin, mesure la veille, valait 1,1 a 1,7 kWh. Un facteur QUATRE.
// La mesure est juste pour l'instant present, et fausse des qu'on l'extrapole sur des
// heures ou la maison ne vit pas de la meme facon.
//
// La consommation a un CYCLE journalier marque : 300 W a 4h, 1 000 W a 22h. Le profil
// connait cette forme, et c'est sa seule vertu. Ce qu'il ignore, c'est le NIVEAU du
// jour, et c'est precisement ce que la mesure sait.
//
// On garde donc la forme et on corrige le niveau, exactement comme forecast_bias.js le
// fait pour le solaire :
//
//     facteur = mesure actuelle / profil de l'heure actuelle
//     conso(h) = profil(h) x facteur
//
// La boucle reste algorithmique, elle reagit dans le quart d'heure, mais elle respecte
// le cycle au lieu de l'ecraser.
// ⚠️ Number(null) VAUT 0, PAS NaN. Piege rencontre pour la CINQUIEME fois, et attrape
// ici par l'essai « mesure null -> profil, pas zero » : une mesure absente passait pour
// une maison qui ne consomme rien, le besoin tombait a zero et le gel ne gelait plus.
const nombreOuNaN = function (x) {
    if (x === null || x === undefined || x === '') return NaN;
    const v = Number(x);
    return Number.isFinite(v) ? v : NaN;
};
const mesureW = nombreOuNaN(global.get('loadMeanW'));
const couvertureMin = nombreOuNaN(global.get('loadCoverageMin'));
// ⚠️ DECLAREE : combien de minutes de mesure il faut pour s'y fier plutot qu'au profil.
const couvertureMini = nombreOuNaN(env.get('CONSO_COUVERTURE_MIN_MIN'));
const mesureUtilisable = Number.isFinite(mesureW) && mesureW >= 0
    && Number.isFinite(couvertureMin) && Number.isFinite(couvertureMini)
    && couvertureMin >= couvertureMini;

/** La consommation mesuree pour une heure donnee, en kWh. */
const consoDe = function (h) {
    const v = Number(usage[String(h % 24)]);
    return Number.isFinite(v) ? v : null;
};
/** La production prevue pour une heure donnee, en kWh (les watts tenus une heure). */
// ⚠️ APRES consoDe, dont il se sert : un `const` n'est pas remonte en tete de
// portee, et le facteur plantait en le lisant trop tot.
// Le facteur de niveau : ce que la maison tire MAINTENANT, rapporte a ce que le profil
// annoncait pour cette heure-ci.
//
// ⚠️ BORNE, parce qu'un facteur issu d'une heure creuse du profil part a l'infini. A 4h
// du matin le profil vaut 0,31 kWh : une pointe de 3 kW donnerait un facteur 10, et le
// besoin de pointe deviendrait absurde. Les bornes sont DECLAREES.
const facteurMin = nombreOuNaN(env.get('CONSO_FACTEUR_MIN'));
const facteurMax = nombreOuNaN(env.get('CONSO_FACTEUR_MAX'));
const heureCourante = Math.floor(heure);
let facteurConso = 1;
let facteurSource = 'profil seul';
if (mesureUtilisable) {
    const attendu = consoDe(heureCourante);
    if (attendu !== null && attendu > 0) {
        const brut = (mesureW / 1000) / attendu;
        facteurConso = Math.min(Math.max(brut, Number.isFinite(facteurMin) ? facteurMin : 0.5),
                                Number.isFinite(facteurMax) ? facteurMax : 2);
        facteurSource = (brut === facteurConso) ? 'mesure' : 'mesure bornee';
    }
}

// ⚠️ LE PROFIL DU JOUR VISE, de la table si elle l'a, de `hourlyForecastW` sinon. Entre
// minuit et 2h, `hourlyForecastW` porte encore la veille a cause du fuseau : la table est
// alors la seule source juste.
const profilDuJour = (tablesJours[jourVise] && Object.keys(tablesJours[jourVise]).length)
    ? tablesJours[jourVise] : forecast;

const prodDe = function (h) {
    if (!profilDuJour || typeof profilDuJour !== 'object') return 0;
    const v = Number(profilDuJour[String(h % 24)]);
    return Number.isFinite(v) ? v / 1000 : 0;
};

// ⚠️ DEUX BESOINS DIFFERENTS, et c'est la distinction qui fait le gel juste.
//
//  `nightNeedKwh`   tout ce que la batterie devra fournir jusqu'a la reprise solaire.
//                   Il dit si elle TIENT.
//
//  `peakNeedKwh`    seulement ce qui tombe en HEURES PLEINES, de la fin des heures
//                   creuses a la reprise solaire. Il dit ce qu'il faut GARDER.
//
// Le calcul marginal, avec les tarifs du contrat et une usure de 0,068 EUR/kWh :
//
//     garder un kWh de plus coute  0,1998 (achat en creuses) - 0,068 (usure evitee)
//                                  = 0,1314 EUR
//     il rapporte  0,2448 s'il evite une heure PLEINE   ->  +0,113  GARDER
//                  0,035  s'il evite la fenetre         ->  -0,096  NE PAS GARDER
//
// Il faut donc garder EXACTEMENT ce qui sera consomme en heures pleines. Un kWh de plus
// serait rachete a 0,035 pendant la fenetre : on aurait paye 0,1998 pour economiser
// 0,035. Mesure de la nuit du 9 au 10 : gel a 40 % quand 32 % suffisaient, soit 0,8 kWh
// achetes pour rien, environ 0,08 EUR perdus.
//
// On avance heure par heure depuis maintenant, et on arrete des que la production
// couvre la consommation : a partir de la, la batterie ne donne plus rien.
const finHeuresCreuses = Number(env.get('FIN_HEURES_CREUSES_H'));

let besoin = 0;
let besoinPointe = 0;     // la part qui tombe en heures PLEINES
let heuresPointe = 0;     // combien d'heures pleines le calcul a retenues
let couvertA = null;
let manquant = 0;
const depart = Math.floor(heure);
const fraction = 1 - (heure - depart);     // la part restante de l'heure en cours

for (let i = 0; i < 24; i++) {
    const h = (depart + i) % 24;
    // ⚠️ LA FORME VIENT DU PROFIL, LE NIVEAU DE LA MESURE. Remplacer le profil par la
    // mesure donnait un besoin quatre fois trop grand : voir l'en-tete.
    const base = consoDe(h);
    if (base === null) { manquant++; continue; }
    const c = base * facteurConso;
    const p = prodDe(h);
    const aFournir = Math.max(0, c - p);
    if (aFournir <= 0) { couvertA = h; break; }
    const part = aFournir * (i === 0 ? fraction : 1);
    besoin += part;
    // ⚠️ Seules les heures PLEINES DU MATIN comptent pour ce qu'il faut garder. Avant la
    // fin des heures creuses, la batterie peut descendre : le reseau y coute presque le
    // meme prix, et on aura use le pack pour rien.
    //
    // ⚠️ ET IL FAUT BORNER PAR LE HAUT. `h >= 6` seul etait vrai pour 21h, 22h, 23h : le
    // besoin de pointe incluait les heures du SOIR, qui ne concernent pas le gel nocturne
    // et que la plage « soir » traite avec ses propres regles. Mesure le 2026-10-12 a 23h :
    //
    //     heures 6 a 9 seules        1,436 kWh
    //     avec le soir compte aussi  2,049 kWh     ->  +43 %
    //
    // Le gel reservait donc 43 % de trop des qu'il etait calcule depuis le soir, et c'est
    // le cas a chaque tick de 23h. Le defaut existait depuis l'introduction de
    // `peakNeedKwh` le 2026-10-10.
    const enPointeDuMatin = Number.isFinite(finHeuresCreuses)
        && Number.isFinite(finParDefaut)
        && h >= finHeuresCreuses && h < finParDefaut;
    if (enPointeDuMatin) { besoinPointe += part; heuresPointe++; }
    // Au-dela de l'heure des Happy Heures, le reseau remplira de toute facon : inutile
    // de reserver pour la soiree, une autre regle s'en charge.
    if (Number.isFinite(finParDefaut) && h === finParDefaut) { couvertA = h; break; }
}

// ⚠️ LA POINTE VISE LE MATIN SUIVANT, PAS « DEPUIS MAINTENANT ». Pose par Olivier le
// 2026-10-13, apres avoir vu un seuil de 20 % en plein apres-midi.
//
// La boucle ci-dessus part de l'heure courante : elle convient au besoin TOTAL, qui dit
// si la batterie tient d'ici a la reprise. Mais le besoin de POINTE est une autre
// question : « combien la maison tirera-t-elle en heures pleines demain matin ». Sa
// reponse ne depend pas de l'heure a laquelle on la pose.
//
// Calculee depuis 16h, elle valait zero : la production de 16h depasse deja la
// consommation, le calcul s'arretait a la premiere heure. Le seuil tombait au plancher et
// ecrasait la valeur juste du matin.
//
// On la calcule donc SEPAREMENT, toujours de la fin des heures creuses a la reprise, sur
// le jour du matin vise : aujourd'hui si on est encore avant la fenetre, demain sinon.
const matinVise = (heure < finParDefaut) ? jourVise : (function () {
    const d = new Date(now.getTime() + 86400000);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
         + '-' + String(d.getDate()).padStart(2, '0');
})();
const prevMatin = tablesJours[matinVise] || (matinVise === forecastDay ? forecast : null);

let pointeMatin = 0;
let heuresMatin = 0;
let repriseMatin = null;
let matinFiable = !!(prevMatin && Object.keys(prevMatin).length);
if (matinFiable) {
    for (let h = finHeuresCreuses; h < finParDefaut; h++) {
        const base = consoDe(h);
        if (base === null) { matinFiable = false; break; }
        const c = base * facteurConso;
        const p = (function () {
            const v = Number(prevMatin[String(h)]);
            return Number.isFinite(v) ? v / 1000 : 0;
        })();
        const aFournir = Math.max(0, c - p);
        if (aFournir <= 0) { repriseMatin = h; break; }
        pointeMatin += aFournir;
        heuresMatin++;
    }
    if (repriseMatin === null) repriseMatin = finParDefaut;
}

const fiable = manquant === 0;
node.status({ fill: fiable ? 'green' : 'yellow', shape: 'dot',
    text: besoin.toFixed(2) + ' kWh a fournir, ' + besoinPointe.toFixed(2) + ' en pointe'
        + ' | matin ' + (matinFiable ? pointeMatin.toFixed(2) + ' kWh sur ' + heuresMatin + ' h' : 'inconnu')
        + ' [profil x' + facteurConso.toFixed(2) + ']'
        + (couvertA === null ? '' : ', couvert a ' + couvertA + 'h')
        + (manquant ? ' (' + manquant + ' heures sans mesure)' : '') });

msg.nightNeedKwh = fiable ? Math.round(besoin * 1000) / 1000 : null;
// ⚠️ c'est la pointe DU MATIN qui sort, pas celle de la boucle depuis maintenant.
msg.peakNeedKwh = matinFiable ? Math.round(pointeMatin * 1000) / 1000 : null;
msg.coveredAtHour = couvertA;
msg.needDetail = {
    at: new Date().toISOString(),
    fromHour: Math.round(heure * 100) / 100,
    needKwh: Math.round(besoin * 1000) / 1000,
    peakNeedKwh: Math.round(besoinPointe * 1000) / 1000,
    coveredAtHour: couvertA,
    hoursMissing: manquant,
    reliable: fiable,
    consoSource: facteurSource,
    facteurConso: Math.round(facteurConso * 1000) / 1000,
    // ⚠️ DE QUOI DIAGNOSTIQUER UNE OSCILLATION. Releve par Olivier le 2026-10-13 : le
    // seuil est passe de 41 % a 3h, 32,5 % a 4h, 40 % a 5h. J'avais attribue l'ecart a la
    // consommation, et c'etait FAUX : le facteur est borne a 1,25, il ne peut pas produire
    // un rapport de 1,7 entre deux mesures.
    //
    // L'explication necessaire est que la REPRISE SOLAIRE se decale quand la prevision se
    // reactualise, ce qui ajoute ou retire des heures entieres au calcul. Mais je ne
    // pouvais pas le prouver : rien ne publiait ni la reprise retenue, ni le nombre
    // d'heures comptees. On les publie donc.
    heuresPointe: heuresMatin,
    reprisePrevue: repriseMatin,
    matinVise: matinVise,
    // la pointe calculee depuis maintenant, gardee pour comparaison
    pointeDepuisMaintenant: Math.round(besoinPointe * 1000) / 1000,
    couvertureMin: Number.isFinite(couvertureMin) ? couvertureMin : null,
};
return msg;
