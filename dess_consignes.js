// Calcule la CONSIGNE d'une plage du planning Dynamic ESS. Un seul fichier, quatre
// plages : chaque onglet lui dit laquelle il gere, par msg.plageNom.
//
// Les quatre plages ne se chevauchent pas, donc les quatre onglets peuvent tourner
// cote a cote sans se coordonner. C'est ce qui permet de les separer.
//
//   nuit    creneaux  0..11   00h-06h   heures creuses a 0,1998
//   matin   creneaux 12..29   06h-15h   heures pleines a 0,2448
//   fenetre creneaux 30..33   15h-17h   Happy Heures a 0,035
//   soir    creneaux 34..47   17h-00h   heures pleines a 0,2448
//
// ⚠️ CONTEXTE GLOBAL, ET NON `flow`. Le contexte de flux est CLOISONNE PAR ONGLET dans
// Node-RED : une valeur posee dans « Mesures et historiques » n'arrive jamais aux regles,
// qui vivent dans les onglets DESS. Releve le 2026-10-07 : les quatre regles tournaient
// depuis la veille sur leurs valeurs de repli, sans que rien ne le signale, parce que
// chaque lecture rendait `undefined` et que le code a justement prevu ce cas.
//
// C'est le prix de la separation en quatre onglets : ce qui les traverse doit etre global.

const PLAGES = {
    nuit:    { first: 0,  last: 11 },
    matin:   { first: 12, last: 29 },
    fenetre: { first: 30, last: 33 },
    soir:    { first: 34, last: 47 },
};
const STRATEGY = { targetSoc: 0, selfConsumption: 1, proBattery: 2, proGrid: 3 };
// 1 = batterie vers reseau interdit. C'est l'« indispensable » : DESS ne doit jamais
// vider le pack pour vendre, ce serait un cycle d'usure paye pour quelques centimes.
// Les restrictions que DESS accepte, nommees une fois. Une valeur du domaine ne se
// compare pas a un nombre ecrit a la main.
const RESTRICTION = { none: 0, batteryToGrid: 1, gridToBattery: 2, both: 3 };

// 1 = batterie vers reseau interdit. C'est l'« indispensable » : DESS ne doit jamais
// vider le pack pour vendre, ce serait un cycle d'usure paye pour quelques centimes.
const RESTRICTIONS = RESTRICTION.batteryToGrid;

// ⚠️ LE MATIN, ON INTERDIT AUSSI LE RESEAU VERS LA BATTERIE. Releve le 2026-10-06 sur
// une question d'Olivier : la nuit passee sur batterie, on arrive au matin SOUS la
// cible de 30 %. Avec une strategie « cible SOC », DESS remontait au reseau, en heures
// pleines a 0,2448, pour faire une place DEJA faite. Sept fois le prix des Happy Heures,
// ou la meme energie entrera a 0,035 quelques heures plus tard.
//
// L'interdiction vaut mieux qu'une comparaison : elle ne depend d'aucun seuil et elle
// tient meme si la cible est mal calculee. Le solaire, lui, continue de charger : il
// arrive en DC, il ne passe pas par le reseau.
const RESTRICTIONS_MORNING = RESTRICTION.both;
const FEED_IN = { obeyEss: 0, allowed: 1 };

const usableKwh = Number(env.get('CAPA_UTILE_KWH'));
const chargeKw = Number(env.get('P_CHARGE_MAX_KW'));
// ⚠️ LE PLANCHER VIENT DU GX, il ne se redeclare pas. Il existe deja dans
// /Settings/CGwacs/BatteryLife/MinimumSocLimit, et DESS en derive son propre
// MinimumSoc. Le declarer une troisieme fois dans l'onglet creait une divergence qui
// attend : changer le plancher dans la Remote Console laisserait nos regles calculer
// avec l'ancienne valeur, et la cible du matin comme le seuil nocturne seraient faux
// sans que rien ne le signale. Releve par Olivier le 2026-10-07.
const floorSoc = Number(global.get('minimumSocFromGx'));

// ⚠️ `MIDI_SOLAIRE_H` A ETE RETIREE D'ICI le 2026-10-16. Elle etait lue et JAMAIS
// utilisee : un residu de `battery_night.js`, retire du flux depuis. Elle n'etait
// declaree que sur l'onglet « Comptage 3ERL », donc les quatre onglets DESS lisaient
// `undefined`. Sans effet puisque la variable ne servait a rien, mais c'est le controle
// des clefs non declarees qui l'a trouvee, et une lecture morte se supprime.
const windowStart = Number(env.get('FENETRE_DEBUT_H'));
const windowEnd = Number(env.get('FENETRE_FIN_H'));

const nom = msg.plageNom;
const plage = PLAGES[nom];
if (!plage) {
    node.warn('dess_consignes : plage inconnue « ' + nom + ' »');
    return null;
}

const soc = Number(msg.soc);
// --- Le filet de securite 3ERL, et le prix -----------------------------------
// ⚠️ SANS CE BLOC, DESS autoriserait l'injection meme quand 3ERL demande de brider.
// Or injecter a prix negatif n'est pas qu'un manque a gagner : 3ERL DEDUIT cette
// energie de la valeur injectee en periode de prix positifs. Le bridage protege donc
// un revenu, et il est reglementaire quand RTE est indisponible ou en mode degrade.
const prep = Number(msg.prep);
const asked = Number(msg.bridage) === 1;
const degraded = msg.degrade === true || String(msg.degrade).toLowerCase() === 'oui';
const rteDown = msg.rteDown !== null && msg.rteDown !== undefined && msg.rteDown !== 'None';
const holdUntil = Number(msg.bridageLongTerme);

// Le seuil au-dessus duquel vendre bat le stockage : on rachetera l'equivalent
// pendant les Happy Heures, donc la vente doit depasser ce prix.
// ⚠️ Le PREP est MINORE par rapport au PREN, par le coefficient k que RTE fixe trois
// mois a l'avance et qui change chaque mois. C'est le prix REEL de la vente, pas le
// spot : on l'utilise tel que 3ERL le publie, sans le reconstruire.
// ⚠️ L'INSTANT DE CE TICK, declare UNE fois. Il servait a trois endroits, recalcule a
// chaque fois par `msg.now ? new Date(msg.now) : new Date()`, et il decide maintenant
// aussi de la grille de tarifs : trois copies d'une meme verite finissent par se croiser.
// `msg.now` existe pour que les essais placent le tick a une heure et a une date choisies.
const tickDate = msg.now ? new Date(msg.now) : new Date();

// ⚠️ LES TARIFS SE CHOISISSENT A CHAQUE TICK, ils ne sont plus injectes figes. Le flux
// porte la grille entiere, par date d'effet, et `tariffsInForce` retient celle qui
// s'applique aujourd'hui. Voir tariff_grid.js : le renouvellement du 1er decembre 2026
// passera donc tout seul, a minuit, sans redeploiement et sans que personne y pense.
const tarifs = tariffsInForce(env, tickDate);

const priceHh = tarifs ? tarifs.TARIF_HH : NaN;
const prepThreshold = priceHh / Number(env.get('PART_PRODUCTEUR')) * 1000;

// ⚠️ Si le seuil n'est pas calculable, par exemple un parametre absent de l'onglet,
// on BRIDE. Un filet qui s'ouvre parce qu'il lui manque une information n'est pas un
// filet. Constate en ecrivant les essais : TARIF_HH absent rendait le seuil NaN, et
// la comparaison avec NaN etant toujours fausse, l'injection restait autorisee.
const thresholdOk = Number.isFinite(prepThreshold) && prepThreshold > 0;
// ⚠️ TROIS NIVEAUX, et il ne faut pas les confondre.
//
// 1. Un prix NEGATIF : injecter nous COUTE. 3ERL deduit cette energie de la valeur
//    injectee en periode de prix positifs. Jeter le surplus coute zero, l'injecter
//    coute de l'argent. C'est donc une interdiction, pas un arbitrage, et la batterie
//    pleine n'y change rien.
// 2. Un prix POSITIF mais sous le seuil : la vente rapporte moins que le rachat ne
//    coutera. C'est un arbitrage, et il ne tient plus si la batterie est pleine,
//    puisque l'alternative n'est plus de stocker mais de jeter.
// 3. Un prix inconnu : on ne vend pas a l'aveugle, sauf si la batterie est pleine.
// ⚠️ UN PRIX PERIME N'EST PAS UN PRIX. Ajoute le 2026-10-15.
//
// Ce jour-la, l'API 3ERL est restee figee sur « 254,27 @ 10h30 » pendant quatre heures
// et demie : son fichier n'a pas ete reecrit depuis 10h33, verifie par l'en-tete
// `last-modified`. Nos appels passaient pourtant, la Source avait lu une minute avant,
// et le garde reessayait chaque minute comme 3ERL le demande.
//
// Pendant ce temps RTE publiait normalement : les prix spot etaient disponibles jusqu'a
// 13h45 et s'etaient effondres de 230 a 68 EUR/MWh entre 9h et 14h. Nous avons vendu
// 1,387 kWh en croyant toucher 254.
//
// ⚠️ Et leur propre garde-fou n'a pas joue : `rte_indispo_depuis` valait `null` et
// `Bridage` valait 0, alors que leur documentation promet un bridage apres une heure
// d'indisponibilite. Leur detection surveille RTE, pas leur publication. On ne peut
// donc pas s'y fier : il faut notre propre mesure de fraicheur.
//
// Releve par Olivier, qui a demande la bonne question : « tu es sur qu'on l'a appele
// depuis 10h15 ? » Oui, et c'est bien la reponse qui etait figee.
const peremptionMin = Number(env.get('PREP_PEREMPTION_MIN'));
const ageCreneauMin = Number(msg.prepAgeCreneauMin);
// ⚠️ Sans age calculable, on NE BRIDE PAS : les autres garde-fous suffisent, et refuser
// sur une information qu'on vient d'ajouter casserait le reste pour rien.
const priceStale = Number.isFinite(peremptionMin) && Number.isFinite(ageCreneauMin)
    && ageCreneauMin > peremptionMin;

const priceNegative = Number.isFinite(prep) && prep <= 0;
const priceTooLow = thresholdOk && Number.isFinite(prep) && prep > 0 && prep < prepThreshold;
// ⚠️ Le prix perime rejoint le prix inconnu : meme traitement, meme exception quand la
// batterie est pleine, puisque l'alternative n'est plus de stocker mais de jeter.
const priceUnknown = !Number.isFinite(prep) || !thresholdOk || priceStale;

// ⚠️ EXCEPTION POSEE PAR OLIVIER, le 2026-10-06 : « batterie pleine, on a le droit de
// vendre ». Elle a ete perdue DEUX FOIS dans la meme journee, en reconstruisant la
// logique pour DESS. Elle ne se deduit d'aucune autre regle : il faut la nommer.
//
// GARDE-FOU : la batterie pleine, le surplus n'a plus nulle part ou aller. Refuser
// la vente le JETTE. C'est ce que faisait l'installation avant le 2026-10-06 : 630 kWh
// par an perdus faute de debouche. On ne garde donc pour la batterie que si elle peut
// encore absorber.
//
// Ce garde-fou ne vaut PAS contre le bridage 3ERL : quand 3ERL demande de brider, ou
// que RTE est indisponible, on ne vend pas, pleine ou non. Perdre du surplus est
// regrettable ; injecter quand c'est interdit ne l'est pas.
const fullSoc = Number(env.get('SOC_PLEINE_PCT'));
const batteryFull = Number.isFinite(soc) && Number.isFinite(fullSoc) && soc >= fullSoc;
// Sans prix, on ne vend pas : mieux vaut stocker que vendre a l'aveugle.
const forbidden = asked || degraded || rteDown || priceNegative;   // interdit, quoi qu'il arrive
const economic = priceTooLow || priceUnknown;         // choix economique, pas une interdiction
const curtail = forbidden || (economic && !batteryFull);
const curtailReason = asked ? '3ERL demande de brider'
    : degraded ? '3ERL en mode degrade'
    : rteDown ? 'RTE indisponible'
    : priceNegative ? 'PREP negatif (' + prep.toFixed(0) + ') : injecter COUTE'
    : (economic && !batteryFull)
        ? (priceStale ? 'prix perime : ' + Math.round(ageCreneauMin) + ' min, publie a '
             + (msg.prepHeureUpdate || '?')
           : priceUnknown ? 'prix inconnu'
           : 'PREP ' + prep.toFixed(0) + ' sous ' + prepThreshold.toFixed(0) + ' EUR/MWh')
    : null;

// ⚠️ POURQUOI ON NE BRIDE PAS, ajoute le 2026-10-10 sur une question d'Olivier.
//
// A 15h51, la batterie etait a 100 %, le BMS acceptait 0 A, et le filet publiait
// « rien ne bride » avec un PREP a 11,01. C'etait FAUX : a ce prix, le filet aurait
// bride. Ce qui ouvrait la vente, c'est l'exception batterie pleine, et la raison
// publiee ne le disait pas.
//
// Un etat qui ne distingue pas « le prix est bon » de « la batterie ne peut plus rien
// prendre » ne permet pas de verifier l'exception quand elle agit.
const openReason = curtail ? null
    : (economic && batteryFull)
        ? 'batterie pleine : on vend malgre un PREP de ' + (Number.isFinite(prep) ? prep.toFixed(0) : '?')
        : (Number.isFinite(prep)
            ? 'PREP ' + prep.toFixed(0) + ' au-dessus de ' + prepThreshold.toFixed(0)
            : 'rien ne bride');

// --- Les deux cibles, calculees, jamais ecrites -----------------------------
// Ce que la fenetre peut faire entrer, donc la place qu'il faut lui laisser a 15h.
//
// ⚠️ ON UTILISE LE GAIN MESURE, pas un produit puissance x duree. Releve par Olivier le
// 2026-10-07 : la charge lithium RALENTIT au-dela de 90 %, quand le chargeur passe en
// tension constante. Mesure de ce jour :
//
//     15h04  32 %  a 3 440 W        16h40  89 %  a 3 535 W
//     16h50  94 %  a 3 275 W        17h00  95 %  fin de fenetre
//
//     63 points gagnes, la ou 3,55 kW x 2 h en annoncaient 70.
//
// Viser 30 % au lieu de 37 faisait descendre la batterie sept points plus bas que ce
// que la fenetre pouvait combler, soit 0,7 kWh a racheter le soir en heures pleines
// plutot qu'a 0,035. Environ 55 EUR par an, l'inverse de ce que la regle cherche.
//
// Le gain mesure s'adapte en plus tout seul : une batterie qui vieillit en gagne moins,
// la cible monte en consequence, sans qu'on touche a rien.
// ⚠️ CE QUE LE BMS DIT. Trois faits qui priment sur le calcul economique :
//  - il reclame une charge complete pour equilibrer : on vise 100 %, point ;
//  - il refuse la charge : aucune cible n'y changera rien ;
//  - il equilibre : la fin de charge sera plus lente que d'habitude.
// Voir BATTERIE.md.
const bmsFullCharge = global.get('bmsFullChargeRequest') === true;
const bmsBalancing = global.get('bmsBalancing') === true;

const measuredGain = Number(global.get('windowGainPoints'));
// ⚠️ LE REPLI THEORIQUE, utilise tant qu'aucune mesure n'existe. Il part de ce que le
// BMS accepte REELLEMENT, et non du parametre declare : mesure du 2026-10-09, la
// batterie a pris 4 409 W quand `P_CHARGE_MAX_KW` en annonce 3 550, et le BMS en
// autorisait 5 330.
//
// ⚠️ Et il applique un rendement de fenetre, parce que la puissance de pointe n'est pas
// tenue jusqu'au bout : le taper du BQ34Z100 la fait decroitre des que la tension
// approche la consigne. Mesures : 26 % a 91 % en deux heures, soit 65 points, quand la
// puissance de pointe en promettait 87. Voir BATTERIE.md.
const bmsKw = Number(global.get('bmsAcceptedKw'));
const puissanceFenetre = (Number.isFinite(bmsKw) && bmsKw > 0) ? bmsKw : chargeKw;
const rendementFenetre = Number(env.get('RENDEMENT_FENETRE'));
const theoreticalGain = 100 * puissanceFenetre * (windowEnd - windowStart)
    * (Number.isFinite(rendementFenetre) ? rendementFenetre : 1) / usableKwh;
const windowGain = (Number.isFinite(measuredGain) && measuredGain > 0)
    ? measuredGain
    : theoreticalGain;
// ⚠️ Quand le BMS reclame une charge complete, on ne garde PAS de place : il a besoin
// d'atteindre 100 % pour equilibrer, et lui refuser cela abime le pack a terme. Le
// manque a gagner d'une fenetre est sans commune mesure.
const targetAtWindow = bmsFullCharge
    ? floorSoc
    : Math.max(floorSoc, 100 - windowGain);

// Ce qu'il faut garder a minuit pour tenir jusqu'au lever. Le lever est CALCULE pour
// la position de l'installation, donc il se met a jour tout seul chaque jour, et il ne
// depend pas de la meteo de la veille.
//
// Le solaire ne produit pas des le lever : le soleil doit monter assez haut pour que
// les panneaux donnent plus que la maison ne consomme. Ce retard est un parametre, pas
// une constante : il depend de l'orientation, de l'ombrage et de la saison.
// ⚠️ L'heure ou le solaire PREND LE RELAIS, pas celle du lever. Voir solar_window.js :
// le 6 octobre, beau, la production couvre la maison des 9h, soit une heure apres le
// lever ; le 7, sous la pluie, seulement a 11h, soit trois heures apres. Une constante
// se trompait de deux heures d'un jour a l'autre, et davantage en hiver ou le soleil
// reste bas. Ce calcul prend donc la SAISON, la METEO et l'ORIENTATION ensemble.
//
// Si la fenetre n'est pas connue, on retombe sur le lever plus le retard declare, qui
// reste une approximation honnete plutot qu'une absence de decision.
const measuredStart = Number(global.get('solarUsefulStart'));
const noUsefulDay = global.get('solarNoUsefulDay') === true;
// ⚠️ Plus de « retard de production » declare : l'integration heure par heure le rend
// inutile, puisqu'elle compte ce que la batterie fournit reellement a chaque heure, y
// compris quand le solaire couvre une partie sans la couvrir toute.
const fallbackDelay = 0;

// ⚠️ TROIS SOURCES, DANS CET ORDRE, et l'ordre a ete corrige par Olivier le 2026-10-06.
//
//  1. Le profil horaire previsionnel : il repond a la bonne question, « a quelle heure
//     DEMAIN la production depassera-t-elle la maison », et il porte la meteo annoncee.
//
//  2. La MESURE du CPI, c'est-a-dire l'heure ou le MPPT a demarre hier. Le CPI s'alimente
//     des que les panneaux franchissent 10 V et commande la borne H du MPPT : cette heure
//     est un releve, pas un modele, et elle porte la meteo REELLE du matin, l'ombrage et
//     l'orientation. Mesure sur cinq jours : 7h39 un matin degage, 8h07 sous les nuages,
//     soit 28 minutes d'amplitude que l'astronomie ne voit pas.
//
//  3. Le lever de Home Assistant, en dernier recours seulement. Il ignore le ciel : juste
//     a 3 minutes en moyenne, mais aveugle a ce qui fait justement varier le demarrage.
//
// ⚠️ Le lever ne se RECALCULE PAS ici. `sun.sun` le connait, et les automations du CPI
// s'en servent deja. En refaire le calcul creait une deuxieme definition de la meme
// verite, ce que CLAUDE.md interdit.
const mpptStartYesterday = Number(global.get('mpptStartHoursYesterday'));
const haSunrise = Number(global.get('sunriseHoursFromHa'));

// ⚠️ LA MESURE CORRIGEE DE LA DERIVE. La mesure du CPI date d'un jour donne ; le lever
// a bouge depuis. On ajoute donc la difference entre le lever d'aujourd'hui et celui du
// jour de la mesure, tous deux lus chez Home Assistant.
//
// Idee d'Olivier, le 2026-10-06 : « tu peux combiner l'heure cpi lever/coucher avec le
// nombre de minutes en plus moins par jour ». Elle fait passer la mesure du rang 2 au
// rang 1 : elle portait la meteo mais pas la date, elle porte desormais les deux.
//
// Ordre de grandeur : +1,5 min/jour en octobre, -2,1 a l'equinoxe de mars, donc dix
// minutes en une semaine. Sans correction, une mesure vieille de quelques jours derive.
const sunriseRef = Number(global.get('mpptStartSunriseRef'));
const drift = (Number.isFinite(sunriseRef) && Number.isFinite(haSunrise))
    ? haSunrise - sunriseRef
    : 0;
// ⚠️ ET L'ECART METEO, troisieme terme. Le profil previsionnel sait de combien le temps
// de DEMAIN differe de celui d'AUJOURD'HUI ; cet ecart s'applique a la mesure, alors que
// la valeur absolue du profil porterait son propre biais.
const weatherShift = Number(global.get('solarWeatherShift'));
const shift = Number.isFinite(weatherShift) ? weatherShift : 0;

const mpptStartCorrected = Number.isFinite(mpptStartYesterday)
    ? mpptStartYesterday + drift + shift
    : NaN;

const sunriseHours = noUsefulDay
    // Journee sans aucun apport utile : rien ne prendra le relais. On compte jusqu'au
    // soir, ou la fenetre Happy Heures viendra de toute facon remplir.
    ? Number(env.get('FENETRE_DEBUT_H'))
    : Number.isFinite(measuredStart)
        ? measuredStart
        : Number.isFinite(mpptStartCorrected) && Number.isFinite(fallbackDelay)
            ? mpptStartCorrected + fallbackDelay
            : (Number.isFinite(haSunrise) && Number.isFinite(fallbackDelay))
                ? haSunrise + fallbackDelay
                : null;
// ⚠️ Le besoin se compte depuis MAINTENANT, pas depuis minuit. Releve le 2026-10-06
// sur une question d'Olivier : compte depuis minuit, le seuil reste a 74,7 % a cinq
// heures du matin alors qu'il ne reste que 3,93 heures a tenir, soit 44 %. Une batterie
// a 60 % se faisait geler sans raison, et on achetait au reseau pour rien.
const nowHours = tickDate.getHours() + tickDate.getMinutes() / 60;
// Avant le lever, ce qui reste a tenir. Apres, la nuit est finie : il n'y a plus rien
// a reserver, et c'est de toute facon la plage « matin » qui decide a cette heure-la.
const hoursToSunrise = sunriseHours === null ? null
    : (sunriseHours > nowHours ? sunriseHours - nowHours : 0);
// ⚠️ LE BESOIN EST INTEGRE, il ne se multiplie pas. Voir night_need.js : le solaire
// reduit la decharge bien avant de la couvrir, et la consommation varie du simple au
// double selon l'heure. Un produit « heures x constante » surestimait les deux fois.
//
// La valeur arrive calculee : si elle manque, on ne conclut pas plutot que de retomber
// sur un modele faux.
const integratedNeed = Number(msg.nightNeedKwh);
const nightNeedKwh = Number.isFinite(integratedNeed) ? integratedNeed : null;
// ⚠️ ON NE GARDE QUE CE QUI TOMBE EN HEURES PLEINES. Garder plus coute 0,1998 le kWh
// en heures creuses pour economiser 0,035 pendant la fenetre : on perd 0,096 par kWh.
// Garder moins fait acheter a 0,2448 le matin. Voir le calcul dans night_need.js.
//
// Mesure de la nuit du 9 au 10 : gel a 40 % quand 32 % suffisaient, 0,08 EUR perdus.
// ⚠️ Number(null) VAUT 0, PAS NaN. SIXIEME occurrence de ce piege, et la plus couteuse :
// elle ANNULAIT le refus pose la veille dans night_need.js.
//
// Mesure le 2026-10-13 a 2h : la prevision portait le 12, night_need a donc refuse et
// rendu `peakNeedKwh = null`, comme prevu. Mais `Number(null)` rend 0, qui est fini,
// donc le seuil se calculait a `20 + 0` = **20 %**, le plancher. Un refus explicite
// transforme en « besoin nul » par une conversion.
//
// Et comme `gelNocturneDecide` etait deja leve, le gel a tenu sur ce seuil faux : la
// batterie figee a 31 % et environ 500 W pris au reseau pendant quatre heures, soit
// 2 kWh a 0,1998 = **0,40 EUR** pour rien.
const nombreOuNaN = function (x) {
    if (x === null || x === undefined || x === '') return NaN;
    const v = Number(x);
    return Number.isFinite(v) ? v : NaN;
};
const peakNeedKwh = nombreOuNaN(msg.peakNeedKwh);
const socToHoldNightBrut = !Number.isFinite(peakNeedKwh)
    ? null
    : Math.min(100, floorSoc + 100 * peakNeedKwh / usableKwh);

// ⚠️ LE SEUIL NE SE REDUIT PAS PENDANT LA NUIT. Releve par Olivier le 2026-10-13 : il
// est passe de 41 % a 3h, 32,5 % a 4h, puis 40 % a 5h, parce que la prevision solaire se
// reactualise et decale l'heure de reprise, ce qui ajoute ou retire des heures entieres
// au calcul.
//
// Un seuil qui oscille de huit points en une heure DECIDE D'UN GEL : a 35 % de charge, le
// gel se serait enclenche et relache au rythme de la meteo, chaque bascule coutant un
// aller-retour entre la batterie et le reseau.
//
// Une reserve decidee se garde donc jusqu'au matin. On retient le MAXIMUM vu pendant la
// nuit, et la plage matin remet le compteur a zero.
const plancherNuitVu = Number(global.get('socToHoldNightMax'));
let socToHoldNight = socToHoldNightBrut;
if (socToHoldNightBrut !== null) {
    socToHoldNight = Number.isFinite(plancherNuitVu)
        ? Math.max(socToHoldNightBrut, plancherNuitVu) : socToHoldNightBrut;
    if (nom === 'nuit') global.set('socToHoldNightMax', socToHoldNight);
}
// ⚠️ ET IL SE REMET A ZERO QUAND LA NUIT EST FINIE, PAS QUAND L'ONGLET MATIN TOURNE.
//
// Defaut mesure le 2026-10-14, releve par Olivier sur la courbe de SOC : le gel a lache a
// 5h16 au lieu de 6h. L'onglet « matin » demarre a 5h, alors que la plage nuit court
// jusqu'a 6h. Il effacait donc le maximum une heure trop tot :
//
//     05:02:59  plage matin -> maximum efface
//     05:15:59  plage nuit recalcule : seuil brut 33,1 %, SOC 34 %
//               34 > 33,1, donc PAS de gel, et DESS passe en selfconsume
//     05:16:03  DESS : idle_maintain_targetsoc -> scheduled_selfconsume, cible 0
//
// La batterie a repris le relais 45 minutes trop tot, soit 0,25 kWh pris sur le pack au
// lieu du reseau en heures creuses. Peu en soi, mais le mecanisme anti-oscillation etait
// casse CHAQUE MATIN des 5h.
//
// On efface donc sur l'HEURE, pas sur la plage : apres la fin des heures creuses, la nuit
// est finie pour de bon et la reserve n'a plus d'objet.
const heureCourante = tickDate.getHours();
const finDesCreuses = Number(env.get('FIN_HEURES_CREUSES_H'));
if (Number.isFinite(finDesCreuses) && heureCourante >= finDesCreuses && heureCourante < 23) {
    global.set('socToHoldNightMax', null);
}

// ⚠️ UN GEL NE SE RELACHE PAS. Le seuil decroit a mesure que la nuit avance, donc un
// gel decide a minuit cesse d'etre justifie a deux heures : la regle le levait, et la
// batterie repartait vers le bas.
//
// Mesure de la nuit du 8 au 9 octobre : gel a 58 % vers minuit, releve vers deux
// heures, et la batterie a fini a 21 %, un point au-dessus du plancher, alors que le
// solaire n'a repris qu'a onze heures.
//
// Si on a gele, c'est que la batterie ne tenait pas. Ca ne devient pas faux trois
// heures plus tard : la decision tient jusqu'au matin, et le drapeau se remet a zero
// quand la plage nuit cesse d'etre la plage courante.
const gelDejaDecide = global.get('gelNocturneDecide') === true;

// ⚠️ GELER OU COMPLETER : LA REGLE CALCULE, ELLE N'APPLIQUE PLUS UNE CONCLUSION ECRITE.
//
// Quand la batterie ne tient pas jusqu'au lever, deux reponses existent :
//
//   GELER       on arrete la batterie a son niveau et le reseau alimente la maison.
//               Elle arrive au matin avec ce qu'elle avait, et il manquera.
//   COMPLETER   on la remonte au seuil au reseau, en heures creuses, pour qu'elle
//               couvre les heures pleines du matin.
//
// Completer est gagnant si et seulement si le kWh achete en creuses, usure comprise,
// coute moins que le kWh evite en heures pleines :
//
//     TARIF_HC + COUT_USURE_EUR_KWH  <  TARIF_HP
//
// ⚠️ CETTE COMPARAISON VIVAIT DANS UN COMMENTAIRE, PAS DANS LE CODE. Jusqu'au
// 2026-10-18 les trois tarifs etaient cites 39 fois dans 9 fichiers, declares nulle
// part, et le code appliquait le resultat du calcul sans pouvoir le refaire. Deux
// defauts en decoulaient :
//
//   1. Les valeurs citees, 0,2448 et 0,1998, ne correspondaient a aucune grille Engie.
//      Les vraies sont 0,24547 et 0,19147, relevees sur l'espace client le 2026-10-15.
//   2. La marge de la decision etait donc annoncee a 28 % et vaut 13 %.
//
// Avec les tarifs d'aout 2026, 0,19147 + 0,0608 = 0,25227 contre 0,24547 : completer
// perd 0,0068 EUR par kWh, donc on gele. Mais le jour ou Engie creusera l'ecart, ou le
// jour ou l'usure sera revisee a la baisse, la regle basculera SEULE.
const priceHc = tarifs ? tarifs.TARIF_HC : NaN;
const pricePeak = tarifs ? tarifs.TARIF_HP : NaN;
const wearEurKwh = Number(env.get('COUT_USURE_EUR_KWH'));
// ⚠️ SANS LES TARIFS, ON GELE, et on le DIT. Le repli silencieux est le defaut qui a
// coute le plus cher a ce projet : `PLANCHER_SOC` a disparu des onglets le 2026-10-07 et
// deux regles ont tourne neuf jours sur des NaN sans un mot. Ici le repli est le choix
// prudent, puisque geler n'achete rien de plus, mais il doit rester VISIBLE : il part
// dans `pourquoi`, dans le statut du noeud et dans `msg.cibles`.
//
// ⚠️ ET L'USURE DOIT ETRE STRICTEMENT POSITIVE, SEPTIEME OCCURRENCE DU PIEGE `Number`.
// `Number('')` vaut 0, pas NaN. Une propriete d'onglet laissee vide donnait donc une
// usure NULLE, et une usure nulle rend « completer » gagnant a coup sur : le pilotage
// se serait mis a acheter chaque nuit sur une valeur absente. Trouve le 2026-10-18 par
// une mutation qui ne rougissait pas, ce qui est exactement ce a quoi sert une mutation.
//
// Un zero n'est pas non plus une valeur physique : un pack se degrade meme amorti.
const arbitrageOk = Number.isFinite(priceHc) && Number.isFinite(pricePeak)
    && Number.isFinite(wearEurKwh) && priceHc > 0 && pricePeak > 0 && wearEurKwh > 0;
const completerGagnant = arbitrageOk && (priceHc + wearEurKwh < pricePeak);

let consigne;
let pourquoi;

if (nom === 'fenetre') {
    // Le reseau y coute 0,035, six fois moins que les heures creuses : on remplit a
    // fond et la batterie ne sert a rien d'autre.
    // Pleine, il n'y a plus rien a remplir : le surplus solaire part au reseau plutot
    // que d'etre jete. Sinon on remplit, et on ne vend pas.
    //
    // ⚠️ FASTCHARGE (1) : la fenetre dure deux heures comptees, et la jauge BQ34Z100
    // exige un courant STABLE pour qualifier sa fin de charge. Demander la puissance
    // maximale donne ce courant constant ; laisser DESS doser le rend variable, et la
    // qualification redemarre a chaque changement. Voir BATTERIE.md.
    // ⚠️ LA PLACE EST FAITE, OU ELLE NE L'EST PAS, et c'est une trajectoire qui le dit.
    //
    // `fillFullAtHour` vient de window_fill.js : l'heure a laquelle la batterie cessera
    // d'avoir besoin du reseau, calculee en integrant la consommation de la maison heure
    // par heure. `null` signifie « pas avant la fin de la periode ».
    //
    // ⚠️ SANS ESTIMATION, ON RETOMBE SUR L'ANCIENNE REGLE. Un module absent ou qui
    // refuse de repondre ne doit pas ouvrir la vente par defaut : rater le remplissage
    // se paie la nuit au tarif plein, rater la vente coute des centimes.
    // ⚠️ CE QUI DECIDE : LE SURPLUS A-T-IL UNE PLACE ? Regle d'Olivier du 2026-10-15,
    // « estimation du 100 % avec les 5 kW, puis bride par les trois etapes ».
    //
    // On compare deux puissances du MEME instant :
    //   - `fillPalierKw`  ce que la batterie peut encore avaler a ce niveau de charge ;
    //   - le surplus      ce que le solaire donne au-dela de la maison.
    //
    // ⚠️ ET SURTOUT PAS « maintenant >= heure du plein ». Essaye d'abord, puis rejoue sur
    // les donnees du 15/10 : l'heure estimee RECULE a mesure qu'on avance, puisqu'il
    // reste toujours un peu de place. La regle ne declenchait jamais avant 100 %, donc
    // elle ne corrigeait rien. Les essais unitaires ne pouvaient pas le voir : ils
    // fournissaient cette heure en dur au lieu de la laisser se recalculer.
    // ⚠️ ON NE COMPARE PAS AU SOLAIRE MESURE. Premiere version, rejouee sur le 15/10 :
    //
    //     16h30   pv 1022 W, maison 513 W   surplus 509 > 240 avalables  ->  VEND
    //     16h40   pv  540 W, maison 416 W   surplus 124 < 240 avalables  ->  ne vend plus
    //
    // Le solaire etait tombe a 540 W PARCE QU'IL ETAIT BRIDE : comparer au solaire, c'est
    // comparer a l'effet de sa propre decision, et la vente se refermait aussitot. Un
    // pompage, pas une regle.
    //
    // On decide donc sur le SEUL etat de la batterie, qui ne depend pas de ce qu'on fait
    // du surplus : des que son palier d'absorption tombe sous le seuil declare, elle ne
    // peut plus rien avaler d'utile et le surplus doit partir.
    const palierKw = Number(msg.fillPalierKw);
    const seuilAvaleKw = Number(env.get('ABSORPTION_NEGLIGEABLE_KW'));
    // L'heure a laquelle la batterie cessera d'avaler, projetee par window_fill.js.
    const stopAt = (msg.fillStopAtHour === null || msg.fillStopAtHour === undefined)
        ? NaN : Number(msg.fillStopAtHour);
    const placeFaite = (Number.isFinite(palierKw) && Number.isFinite(seuilAvaleKw))
        ? palierKw < seuilAvaleKw
        : batteryFull;

    // ⚠️ LA VENTE NE S'ANTICIPE PAS. Regle posee par Olivier le 2026-10-15 :
    //
    //   « j'ai du mal a comprendre pourquoi tu anticipe la vente, ca ne sert a rien
    //     puisque c'est une prediction, et tu pourrais vendre avec prep negatif. Le prep
    //     doit rester temps reel. Par contre le soc est predictif et c'est le seul que
    //     je veux voir se faire reestimer. »
    //
    // J'avais ecrit l'autorisation de vente sur les creneaux A VENIR, des le premier
    // tick. Cela contournait le garde-fou le plus important du filet : un PREP devenu
    // negatif aurait trouve une consigne « vendre » ecrite une heure plus tot, et
    // injecter a prix negatif COUTE, 3ERL deduisant cette energie de la valeur injectee
    // en periode de prix positifs.
    //
    // Le prix se lit donc au tick et s'applique au tick. Seule la trajectoire du SOC se
    // projette, parce qu'elle ne depend que de la physique et des mesures.
    consigne = { soc: 100, strategy: STRATEGY.targetSoc, restrictions: RESTRICTIONS,
                 flags: 1,
                 feedIn: (placeFaite && !forbidden) ? FEED_IN.allowed : FEED_IN.obeyEss };
    pourquoi = placeFaite
        ? (forbidden ? 'la batterie n avale plus, mais ' + curtailReason
                     : 'la batterie n avale plus que ' + Math.round(palierKw * 1000)
                       + ' W : le surplus part au reseau')
        : 'Happy Heures : on remplit a 100 %'
          + (Number.isFinite(palierKw) ? ', ' + Math.round(palierKw * 1000) + ' W avalables' : '')
          + (Number.isFinite(stopAt)
              ? ', elle cessera vers ' + Math.floor(stopAt) + 'h'
                + String(Math.round((stopAt % 1) * 60)).padStart(2, '0') : '');
} else if (nom === 'matin') {
    // On vise la place que la fenetre comblera, et on laisse partir le surplus.
    // Deja sous la cible : la place est faite. On ne demande donc PAS de remonter,
    // on laisse la batterie servir et le solaire la recharger s'il peut.
    const alreadyLow = Number.isFinite(soc) && soc <= targetAtWindow;
    consigne = {
        soc: alreadyLow ? floorSoc : targetAtWindow,
        strategy: alreadyLow ? STRATEGY.selfConsumption : STRATEGY.targetSoc,
        restrictions: RESTRICTIONS_MORNING,
        feedIn: curtail ? FEED_IN.obeyEss : FEED_IN.allowed };
    pourquoi = alreadyLow
        ? 'deja sous ' + targetAtWindow.toFixed(0) + ' % : la place est faite, on ne rachete pas'
        : curtail
            ? 'viser ' + targetAtWindow.toFixed(0) + ' %, mais SANS vendre : ' + curtailReason
            : 'viser ' + targetAtWindow.toFixed(0) + ' % a l ouverture, le surplus se vend';
} else if (nom === 'soir') {
    // La tranche la plus chere : la batterie sert, et le surplus residuel peut partir.
    consigne = { soc: floorSoc, strategy: STRATEGY.selfConsumption,
                 restrictions: RESTRICTIONS,
                 feedIn: curtail ? FEED_IN.obeyEss : FEED_IN.allowed };
    pourquoi = 'heures pleines : la batterie sert'
             + (curtail ? ', sans vendre (' + curtailReason + ')' : ', le surplus se vend');
} else {
    // La nuit : si elle ne tient pas jusqu'au lever, on gele ce qu'elle a et le reseau
    // prend le relais a 0,1998 au lieu de 0,2448 le matin. Sinon elle sert.
    if (socToHoldNight === null) {
        consigne = { soc: floorSoc, strategy: STRATEGY.selfConsumption,
                     restrictions: RESTRICTIONS, feedIn: FEED_IN.obeyEss };
        pourquoi = 'lever inconnu : on ne gele rien';
    // ⚠️ LE DRAPEAU NE CREE PAS UN GEL, IL EMPECHE DE LE RELACHER. Si le besoin n'est
    // plus connu, `socToHoldNight` est null et la branche du dessus a deja repris la
    // main : le drapeau ne peut donc plus maintenir un gel que rien ne justifie.
    } else if (gelDejaDecide || (Number.isFinite(soc) && soc < socToHoldNight)) {
        // GELER pose le SOC courant, donc la batterie s'arrete ou elle est et le reseau
        // alimente la maison. COMPLETER pose le seuil, donc DESS achete en creuses de
        // quoi couvrir les heures pleines du matin. `RESTRICTIONS` interdit la batterie
        // vers le reseau et laisse le reseau vers la batterie, donc les deux sont
        // possibles sans toucher a l'interdiction a vie.
        const cibleNuit = completerGagnant ? socToHoldNight : soc;
        consigne = { soc: cibleNuit, strategy: STRATEGY.targetSoc,
                     restrictions: RESTRICTIONS, feedIn: FEED_IN.obeyEss };
        pourquoi = 'ne tient pas jusqu au lever (' + socToHoldNight.toFixed(0)
                 + ' % requis) : '
                 + (completerGagnant
                     ? 'on complete a ' + socToHoldNight.toFixed(0) + ' % en creuses'
                     : 'on gele a ' + soc + ' %, le reseau prend le relais')
                 + (arbitrageOk ? '' : ' [tarifs absents, gel par defaut]');
    } else {
        consigne = { soc: floorSoc, strategy: STRATEGY.selfConsumption,
                     restrictions: RESTRICTIONS, feedIn: FEED_IN.obeyEss };
        pourquoi = 'tient jusqu au lever : la batterie sert';
    }
}

node.status({ fill: 'green', shape: 'dot',
    text: nom + ' : SOC ' + Math.round(consigne.soc) + ' %, ' + pourquoi.slice(0, 40) });

// ⚠️ En autoconsommation, DESS IGNORE la cible : il laisse la batterie descendre
// jusqu'au plancher. Ecrire une valeur la laisserait croire qu'elle agit, alors qu'elle
// ne fait que recopier le plancher. On marque donc explicitement l'absence de cible.
if (consigne.strategy === STRATEGY.selfConsumption) consigne.soc = null;

// Le drapeau du gel : pose quand on gele, efface des qu'on quitte la nuit.
if (nom === 'nuit') {
    if (consigne.strategy === STRATEGY.targetSoc) global.set('gelNocturneDecide', true);
} else {
    global.set('gelNocturneDecide', false);
}

msg.plage = plage;
msg.consigne = consigne;
// La cible de l'ouverture, pour que la trajectoire du matin sache ou arriver.
msg.cibleFinale = targetAtWindow;
msg.pourquoi = pourquoi;
msg.filet = { curtail: curtail, raison: curtailReason || openReason, batteryFull: batteryFull,
              negative: priceNegative,
              prep: Number.isFinite(prep) ? prep : null,
              seuil: Math.round(prepThreshold) };
msg.cibles = {
    // ⚠️ LA DECISION SORT, PAS SES INGREDIENTS. Home Assistant n'a pas a rededuire le gel
    // depuis une heure et une strategie Victron : la regle qui le decide le dit. Avant
    // cela, la veille de nuit ne pouvait tourner qu'a 03h00, une fois par nuit, faute de
    // savoir si le gel etait CENSE tenir a cet instant. La panne du 8 au 9 octobre, un
    // gel decide a minuit puis relache a deux heures, n'etait donc vue qu'au reveil.
    //
    // Le garde sur la plage est indispensable : la fenetre vise elle aussi un SOC, et
    // sans lui le gel se serait annonce actif tous les apres-midis a 15h.
    nightHoldActive: nom === 'nuit' && consigne.strategy === STRATEGY.targetSoc,
    usefulStart: Number.isFinite(measuredStart) ? measuredStart : null,
    noUsefulDay: noUsefulDay,
    hoursToSunrise: hoursToSunrise === null ? null : Math.round(hoursToSunrise * 100) / 100,
    sunriseRaw: Number.isFinite(haSunrise) ? Math.round(haSunrise * 100) / 100 : null,
    mpptStartYesterday: Number.isFinite(mpptStartYesterday)
        ? Math.round(mpptStartYesterday * 100) / 100 : null,
    driftMinutes: Math.round(drift * 60 * 10) / 10,
    weatherShiftMinutes: Math.round(shift * 60 * 10) / 10,
    mpptStartCorrected: Number.isFinite(mpptStartCorrected)
        ? Math.round(mpptStartCorrected * 100) / 100 : null,
    source: noUsefulDay ? 'aucun apport'
        : Number.isFinite(measuredStart) ? 'profil previsionnel'
        : Number.isFinite(mpptStartCorrected) ? 'mesure du CPI, derive et meteo'
        : Number.isFinite(haSunrise) ? 'lever de HA' : 'inconnue',
    targetAtWindow: Math.round(targetAtWindow * 10) / 10,
    windowGain: Math.round(windowGain * 10) / 10,
    windowGainSource: bmsFullCharge ? 'le BMS reclame une charge complete'
        : (Number.isFinite(measuredGain) && measuredGain > 0) ? 'mesure' : 'theorique',
    bmsFullCharge: bmsFullCharge,
    bmsBalancing: bmsBalancing,
    socToHoldNight: socToHoldNight === null ? null : Math.round(socToHoldNight * 10) / 10,
    // ⚠️ LA DECISION SORT, pour qu'un gel ne puisse plus etre confondu avec un
    // complement en lisant une courbe de SOC. C'est exactement ce qui m'est arrive le
    // 2026-10-17 : j'ai lu une descente de cible et j'y ai vu la trajectoire du matin,
    // alors que la moitie etait le gel qui suivait le SOC.
    arbitrageTarifsOk: arbitrageOk,
    completerGagnant: completerGagnant,
    ecartHpHc: arbitrageOk ? Math.round((pricePeak - priceHc) * 10000) / 10000 : null,
    coutUsureEurKwh: Number.isFinite(wearEurKwh) ? wearEurKwh : null,
    socToHoldNightBrut: socToHoldNightBrut === null ? null : Math.round(socToHoldNightBrut * 10) / 10,
    peakNeedKwh: Number.isFinite(peakNeedKwh) ? Math.round(peakNeedKwh * 100) / 100 : null,
    nightNeedKwh: Number.isFinite(integratedNeed) ? Math.round(integratedNeed * 100) / 100 : null,
    sunriseHours: sunriseHours === null ? null : Math.round(sunriseHours * 100) / 100,
};
return msg;
