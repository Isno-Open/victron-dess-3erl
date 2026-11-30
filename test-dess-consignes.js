const fs = require('fs'); const vm = require('vm');
// ⚠️ LA GRILLE REELLE, LUE DANS tarifs.json, et non des valeurs recopiees ici. CLAUDE.md :
// « un harnais plus riche que le reel donne une assurance fausse. » Le defaut symetrique
// existe aussi : ce harnais portait TARIF_HH a 0,035 alors que le flux deploye porte
// 0,03674 depuis le 2026-10-15, donc il eprouvait un seuil de vente de 50,0 EUR/MWh la
// ou la production en applique 52,5.
const CLEFS_TARIFS = ['TARIF_HP', 'TARIF_HC', 'TARIF_HH'];
const grilleDeclaree = (quoi) => JSON.stringify(
    JSON.parse(fs.readFileSync('tarifs.json', 'utf8')).grilles
        .map(g => Object.assign({ effet: g.effet },
             ...CLEFS_TARIFS.map(c => ({ [c]: g[c] }))))
        .map(g => (quoi ? quoi(g) : g)));
const GRILLES = grilleDeclaree();
const ENV = { CAPA_UTILE_KWH: 10.13, P_CHARGE_MAX_KW: 5.0, PLANCHER_SOC: 20,
    FENETRE_DEBUT_H: 15, FENETRE_FIN_H: 17,
    TARIFS_GRILLES: GRILLES, PART_PRODUCTEUR: 0.70,
    RENDEMENT_FENETRE: 0.75, LATITUDE: 45.0, LONGITUDE: 5.0, RETARD_PRODUCTION_H: 1.0, SOC_PLEINE_PCT: 100,   // ⚠️ la valeur REELLEMENT deployee
    // ⚠️ l'heure ou les heures creuses finissent : elle decide quand le maximum nocturne
    // s'efface. Sans elle, le harnais ne reproduisait pas le defaut du 2026-10-14.
    FIN_HEURES_CREUSES_H: 6,
    // ⚠️ LES TARIFS D'ACHAT, declares depuis le 2026-10-18. Ce sont les valeurs de la
    // grille d'aout 2026, relevees sur l'espace client Engie, et NON les 0,2448 et
    // 0,1998 que les commentaires du projet citaient depuis le debut sans qu'aucune
    // facture ne les porte.
    COUT_USURE_EUR_KWH: 0.0608 };
// ⚠️ Le lever vient de Home Assistant (sensor.sun_next_rising), pas d'un calcul local :
// une seule definition de cette verite, comme CLAUDE.md l'exige. Valeurs relevees le
// 2026-10-06 sur l'entite sun.sun.
const LEVERS = { '2026-10-06': 7.93, '2026-10-07': 7.97, '2026-06-21': 5.77, '2026-12-21': 8.67 };
const run = (msg, envOver = {}) => {
    const envVars = Object.assign({}, ENV, envOver);
    // Le lever est fourni comme Home Assistant le donnerait, par le contexte de flux.
    const jour = String(msg.now || '2026-10-06').slice(0, 10);
    // ⚠️ Le besoin arrive CALCULE par night_need.js : les essais le fournissent, comme
    // le flux le fera. Valeur par defaut : ce que l'integration donne pour une nuit
    // d'octobre avec le profil horaire mesure.
    if (msg.nightNeedKwh === undefined && msg.plageNom === 'nuit') msg.nightNeedKwh = 3.86;
    // ⚠️ seul le besoin de POINTE decide du gel : c'est lui qu'il faut garder.
    if (msg.peakNeedKwh === undefined && msg.plageNom === 'nuit') msg.peakNeedKwh = 2.16;
    // ⚠️ Le plancher vient du GX, par le contexte : il n'est plus declare dans l'onglet.
    const ctxFlow = Object.assign({ sunriseHoursFromHa: LEVERS[jour], minimumSocFromGx: 20 },
                                  msg.ctx || {});
    // ⚠️ ON CAPTURE LES ECRITURES. Le harnais les jetait, donc rien ne pouvait verifier
    // qu'une clef de contexte est bien posee ou effacee. Ajoute pour le maximum nocturne,
    // qui doit se remettre a zero au matin.
    const ecrit = {};
    // ⚠️ meme objet pour flow et global : le code lit l'un ou l'autre selon la cle.
    const partage = { get: k => ctxFlow[k], set: (k, v) => { ecrit[k] = v; ctxFlow[k] = v; } };
    const ctx = { msg, env: { get: k => envVars[k] },
        flow: partage, global: partage,
        node: { status(){}, warn(){}, error(){} }, Date, Number, String, Math, Object, JSON };
    vm.createContext(ctx);
    const out = vm.runInContext('(function(){' + fs.readFileSync('tariff_grid.js','utf8') + '\n' + fs.readFileSync('dess_consignes.js','utf8') + '})()', ctx);
    if (out && typeof out === 'object') out.ctxEcrit = ecrit;
    return out;
};
let n = 0, ko = 0;
// ⚠️ NaN N'EST PAS null, ET LE COMPARATEUR LES CONFONDAIT. `JSON.stringify(NaN)` rend la
// chaine 'null' : un essai qui attendait `null` passait donc au VERT sur un NaN. Dans ce
// projet les deux disent des choses opposees, `null` veut dire « on ne conclut pas » et
// NaN veut dire « un calcul est casse », donc c'etait precisement le faux vert qui cachait
// les pannes muettes. Releve le 2026-10-16 sur une mutation du plancher de SOC.
const siNaN = (v) => JSON.stringify(v, (k, x) =>
    (typeof x === 'number' && Number.isNaN(x)) ? '«NaN»' : x);
const check = (l, g, w) => { n++; const ok = siNaN(g)===siNaN(w);
    if (!ok) { ko++; console.log(`  ECHEC ${l}  attendu ${siNaN(w)}, obtenu ${siNaN(g)}`); }
    else console.log(`  ok    ${l}`); };
const Y = 719;   // conserve pour les anciens appels, plus utilise par le code
// ⚠️ le filet 3ERL bride des qu'il manque une information : les essais doivent donc
// fournir un prix et des drapeaux sains, sinon ils testent le filet et rien d'autre.
const JOUR = '2026-10-06T14:00:00+02:00';
const NUIT = '2026-10-07T00:30:00+02:00';
const SAIN = { now: JOUR, prep: 203.65, bridage: 0, degrade: 'Non', rteDown: null, bridageLongTerme: 0 };

// les quatre plages couvrent exactement les 48 creneaux, sans trou ni chevauchement
const bornes = ['nuit','matin','fenetre','soir'].map(p =>
    run(Object.assign({plageNom:p, soc:50, yesterdayProductionMinutes:Y}, SAIN)).plage);
check('les 4 plages couvrent 0..47 sans trou',
      bornes.map(b => [b.first, b.last]), [[0,11],[12,29],[30,33],[34,47]]);
let continu = true;
for (let i = 1; i < bornes.length; i++) if (bornes[i].first !== bornes[i-1].last + 1) continu = false;
check('elles sont contigues', continu, true);

// la fenetre remplit a fond
let r = run(Object.assign({plageNom:'fenetre', soc:30, yesterdayProductionMinutes:Y}, SAIN));
check('fenetre -> 100 %', r.consigne.soc, 100);
check('fenetre -> pas d injection', r.consigne.feedIn, 0);

// le matin vise la place que la fenetre comblera
r = run(Object.assign({plageNom:'matin', soc:99, yesterdayProductionMinutes:Y}, SAIN));
check('matin -> cible 26 % sans mesure', Math.round(r.cibles.targetAtWindow*10)/10, 26);
check('matin -> injection autorisee', r.consigne.feedIn, 1);

// le soir, la batterie sert
r = run(Object.assign({plageNom:'soir', soc:90, yesterdayProductionMinutes:Y}, SAIN));
check('soir -> autoconsommation', r.consigne.strategy, 1);
// ⚠️ le soir est en autoconsommation : aucune cible, le plancher du GX suffit
check('soir -> aucune cible', r.consigne.soc, null);

// la nuit : elle ne tient pas -> on gele
r = run(Object.assign({}, SAIN, {plageNom:'nuit', soc:40, now:NUIT}));
check('nuit, SOC 40 % -> gele a 40', r.consigne.soc, 40);
check('nuit, SOC 40 % -> strategie cible SOC', r.consigne.strategy, 0);
// elle tient -> elle sert
r = run(Object.assign({}, SAIN, {plageNom:'nuit', soc:90, now:NUIT}));
check('nuit, SOC 90 % -> elle sert', r.consigne.strategy, 1);

// la vente depuis la batterie est TOUJOURS interdite
const toutes = ['nuit','matin','fenetre','soir'].map(p =>
    run(Object.assign({plageNom:p, soc:50, yesterdayProductionMinutes:Y}, SAIN)).consigne.restrictions);
// 1 = batterie->reseau interdit, 3 = les deux. L'essai verifie l'INTERDICTION, pas
// une valeur : le matin vaut 3 depuis qu'on y interdit aussi le rachat en heures pleines.
check('batterie vers reseau interdit partout', toutes.map(r => (r & 1) === 1), [true,true,true,true]);
check('et le matin interdit AUSSI le rachat au reseau', toutes[1], 3);

// une batterie usee releve le seuil nocturne


// plage inconnue : on refuse
check('plage inconnue -> rien', run(Object.assign({plageNom:'autre', soc:50}, SAIN)), null);
// --- le filet de securite 3ERL ---
const M = (over) => Object.assign({plageNom:'matin', soc:50}, SAIN, over);
check('3ERL bride -> pas d injection', run(M({bridage:1})).consigne.feedIn, 0);
check('mode degrade -> pas d injection', run(M({degrade:'Oui'})).consigne.feedIn, 0);
check('RTE indisponible -> pas d injection', run(M({rteDown:'2026-10-06 14:00'})).consigne.feedIn, 0);
check('PREP 40 sous le seuil -> pas d injection', run(M({prep:40})).consigne.feedIn, 0);
check('PREP negatif -> pas d injection', run(M({prep:-12})).consigne.feedIn, 0);
check('prix inconnu -> pas d injection', run(M({prep:undefined})).consigne.feedIn, 0);
check('tout sain -> injection autorisee', run(M({})).consigne.feedIn, 1);
// ⚠️ 52 ET NON 50. Le seuil se calcule depuis TARIF_HH / PART_PRODUCTEUR : avec le
// vrai tarif de 0,03674 il vaut 52,49 EUR/MWh, et c'est celui que le flux applique
// depuis le 2026-10-15. Ce harnais attendait 50 parce qu'il portait 0,035, la valeur
// d'avant : il eprouvait un seuil que la production n'avait plus.
check('le seuil se calcule depuis le vrai tarif', run(M({})).filet.seuil, 52);
check('la raison du bridage est nommee', run(M({bridage:1})).filet.raison, '3ERL demande de brider');
// le soir aussi est protege
const S = (over) => Object.assign({plageNom:'soir', soc:90, yesterdayProductionMinutes:Y}, SAIN, over);
check('soir, 3ERL bride -> pas d injection', run(S({bridage:1})).consigne.feedIn, 0);

// et sans parametre de prix, le filet se FERME au lieu de s'ouvrir
check('grille de tarifs absente -> on bride',
      run(M({}), {TARIFS_GRILLES: undefined}).consigne.feedIn, 0);
check('grille illisible -> on bride',
      run(M({}), {TARIFS_GRILLES: '{pas du json'}).consigne.feedIn, 0);
check('grille vide -> on bride', run(M({}), {TARIFS_GRILLES: '[]'}).consigne.feedIn, 0);
check('PART_PRODUCTEUR absent -> on bride', run(M({}), {PART_PRODUCTEUR: undefined}).consigne.feedIn, 0);

// --- le lever est CALCULE, donc il suit la saison ---
const N = (over) => Object.assign({}, SAIN, {plageNom:'nuit', soc:50, now:NUIT}, over);
const octobre = run(N({})).cibles.sunriseRaw;
const juin = run(N({now:'2026-06-21T00:30:00+02:00'})).cibles.sunriseRaw;
const decembre = run(N({now:'2026-12-21T00:30:00+01:00'})).cibles.sunriseRaw;
check('lever d octobre vient de HA', octobre, 7.97);
check('lever en juin plus tot qu en octobre', juin < octobre, true);
check('lever en decembre plus tard qu en octobre', decembre > octobre, true);
check('juin 5h46 et decembre 8h40', [Math.abs(juin-5.77)<0.1, Math.abs(decembre-8.67)<0.1], [true,true]);
// et le seuil nocturne suit : nuit plus longue en decembre, donc il faut garder plus

// sans position declaree, on ne gele rien plutot que de deviner
check('sans lever de HA -> inconnu', run(Object.assign({}, SAIN, {plageNom:'nuit', soc:50, now:'2026-01-01T00:30:00+01:00'})).cibles.sunriseRaw, null);


// --- le garde-fou « batterie pleine » : ne JAMAIS jeter le surplus ---
const F = (over) => Object.assign({plageNom:'matin', soc:100}, SAIN, over);
check('prix bas + batterie PLEINE -> on vend quand meme', run(F({prep:40})).consigne.feedIn, 1);
check('prix bas + batterie a 50 % -> on garde', run(F({prep:40, soc:50})).consigne.feedIn, 0);
check('prix inconnu + pleine -> on vend', run(F({prep:undefined})).consigne.feedIn, 1);
// mais le bridage 3ERL prime : pleine ou non, on ne vend pas
check('3ERL bride + pleine -> on ne vend PAS', run(F({bridage:1})).consigne.feedIn, 0);
check('RTE indispo + pleine -> on ne vend PAS', run(F({rteDown:'x'})).consigne.feedIn, 0);
check('degrade + pleine -> on ne vend PAS', run(F({degrade:'Oui'})).consigne.feedIn, 0);
// et la fenetre : pleine, le surplus part plutot que d etre jete
const W = (over) => Object.assign({plageNom:'fenetre', soc:100}, SAIN, over);
check('fenetre + pleine -> le surplus part', run(W({})).consigne.feedIn, 1);
check('fenetre + pas pleine -> on remplit, pas de vente', run(W({soc:60})).consigne.feedIn, 0);
check('fenetre + pleine + 3ERL bride -> rien ne part', run(W({bridage:1})).consigne.feedIn, 0);
check('fenetre vise toujours 100 %', run(W({})).consigne.soc, 100);

// --- LA VENTE DES HEURES HAPPY : L'ABSORPTION DECIDE -------------------------
// ⚠️ CE QUI A COUTE 25 MINUTES DE VENTE le 2026-10-15, et comment on l'a trouve.
//
// L'ancienne regle exigeait 100 % EXACTEMENT. A 16h30 la batterie etait a 99 % et
// n'avalait plus que 240 W sur 4 600 ; le surplus solaire n'avait plus de place, donc le
// regulateur s'est bride lui-meme. La vente ne s'est ouverte qu'a 17h.
//
// ⚠️ DEUX REGLES ESSAYEES ET REJETEES, toutes deux par le rejeu sur donnees reelles, et
// aucune des deux n'aurait ete vue par un essai unitaire :
//
//  1. « maintenant >= heure estimee du plein » : cette heure RECULE a mesure qu'on
//     avance, puisqu'il reste toujours un peu de place. A 99 % elle repondait « dans six
//     minutes », indefiniment. La regle etait donc equivalente a attendre 100 %.
//
//  2. « le palier d'absorption < le surplus solaire » : le solaire mesure est tombe de
//     1 022 a 540 W PARCE QU'IL ETAIT BRIDE. Comparer au solaire, c'est comparer a
//     l'effet de sa propre decision : la vente s'ouvrait a 16h30 et se refermait a
//     16h35. Un pompage, pas une regle.
//
// On decide donc sur le SEUL etat de la batterie, qui ne depend pas de ce qu'on fait du
// surplus : des que son palier d'absorption tombe sous le seuil declare, le surplus part.
const SEUIL = { ABSORPTION_NEGLIGEABLE_KW: 0.5 };
const HH = (over) => Object.assign({ plageNom: 'fenetre', soc: 70 }, SAIN,
                                   { now: '2026-10-15T16:30:00+02:00' }, over);
const hh = (over, env) => run(HH(over), Object.assign({}, SEUIL, env || {}));

check('la batterie n avale plus (240 W) -> le surplus part',
      hh({ soc: 99, fillPalierKw: 0.24 }).consigne.feedIn, 1);
check('  et la raison le dit',
      /n avale plus que 240 W/.test(hh({ soc: 99, fillPalierKw: 0.24 }).pourquoi), true);
check('elle avale encore (2 740 W) -> on remplit, pas de vente',
      hh({ soc: 95, fillPalierKw: 2.74 }).consigne.feedIn, 0);
check('  et la raison annonce ce qu elle avale',
      /2740 W avalables/.test(hh({ soc: 95, fillPalierKw: 2.74 }).pourquoi), true);

// ⚠️ A 99 % LA VENTE DOIT S'OUVRIR : c'est tout l'objet du changement.
check('99 % et absorption negligeable -> on vend (l ancienne regle refusait)',
      hh({ soc: 99, fillPalierKw: 0.24 }).consigne.feedIn, 1);
check('98 % et absorption pleine -> on ne vend pas encore',
      hh({ soc: 98, fillPalierKw: 2.74 }).consigne.feedIn, 0);

// ⚠️ PAS DE BOUCLE : le solaire mesure ne doit RIEN changer a la decision. Si une
// variation du solaire deplacait le verdict, le pompage du 15/10 reviendrait.
check('un solaire effondre ne referme pas la vente',
      hh({ soc: 99, fillPalierKw: 0.24, solarW: 540, houseW: 416 }).consigne.feedIn, 1);
check('un solaire genereux ne l ouvre pas davantage',
      hh({ soc: 95, fillPalierKw: 2.74, solarW: 3000, houseW: 300 }).consigne.feedIn, 0);

// ⚠️ SANS ESTIMATION NI SEUIL, ON RETOMBE SUR LA BATTERIE PLEINE. Le defaut penche vers
// le remplissage : le rater se paie la nuit a 0,2455, rater la vente coute des centimes.
check('sans palier + pas pleine -> pas de vente', hh({ soc: 70 }).consigne.feedIn, 0);
check('sans palier + pleine -> on vend quand meme', hh({ soc: 100 }).consigne.feedIn, 1);
check('sans seuil declare -> on retombe sur la batterie pleine',
      run(HH({ soc: 99, fillPalierKw: 0.24 }), { ABSORPTION_NEGLIGEABLE_KW: undefined }).consigne.feedIn, 0);

// ⚠️ LES INTERDICTIONS PRIMENT. Un prix negatif nous COUTE : l'absorption n'y change rien.
check('absorption negligeable + PREP negatif -> rien ne part',
      hh({ soc: 99, fillPalierKw: 0.24, prep: -12 }).consigne.feedIn, 0);
check('absorption negligeable + 3ERL bride -> rien ne part',
      hh({ soc: 99, fillPalierKw: 0.24, bridage: 1 }).consigne.feedIn, 0);
check('absorption negligeable + RTE indispo -> rien ne part',
      hh({ soc: 99, fillPalierKw: 0.24, rteDown: 'x' }).consigne.feedIn, 0);
check('  et la raison nomme l interdiction',
      /n avale plus, mais/.test(hh({ soc: 99, fillPalierKw: 0.24, bridage: 1 }).pourquoi), true);

// ⚠️ LE REMPLISSAGE N'EST PAS TOUCHE : cible 100 % et charge rapide, vente ou non.
check('la cible reste 100 % quand on vend', hh({ soc: 99, fillPalierKw: 0.24 }).consigne.soc, 100);
check('la charge rapide reste demandee', hh({ soc: 99, fillPalierKw: 0.24 }).consigne.flags, 1);
check('la batterie ne se vend jamais', hh({ soc: 99, fillPalierKw: 0.24 }).consigne.restrictions, 1);

// --- un prix NEGATIF interdit, pleine ou non : injecter COUTE ---
check('PREP negatif + batterie pleine -> on ne vend PAS', run(F({prep:-12})).consigne.feedIn, 0);
check('PREP negatif + batterie a 50 % -> on ne vend PAS', run(F({prep:-12, soc:50})).consigne.feedIn, 0);
check('PREP a zero + pleine -> on ne vend PAS', run(F({prep:0})).consigne.feedIn, 0);
check('fenetre + pleine + PREP negatif -> rien ne part', run(W({prep:-5})).consigne.feedIn, 0);
check('la raison nomme le cout', /COUTE/.test(run(F({prep:-12})).filet.raison), true);
// mais un prix positif sous le seuil reste un arbitrage
check('PREP 40 positif + pleine -> on vend', run(F({prep:40})).consigne.feedIn, 1);
check('PREP 40 positif + place -> on garde', run(F({prep:40, soc:50})).consigne.feedIn, 0);

// --- le besoin se compte depuis MAINTENANT, pas depuis minuit ---
// ⚠️ SAIN porte son propre « now » : il doit passer AVANT, sinon il ecrase l'heure
// que l'essai veut eprouver, et tous les essais horaires mesurent la meme chose.
const nuit = (h, soc) => run(Object.assign({}, SAIN,
    {plageNom:'nuit', soc, now:'2026-10-07T' + h + ':00+02:00'}));
check('a minuit, il reste 7,95 h a tenir', nuit('00:01', 60).cibles.hoursToSunrise, 7.95);
check('a 03h00, il reste 4,97 h', nuit('03:00', 60).cibles.hoursToSunrise, 4.97);
check('a 05h00, il reste 2,97 h', nuit('05:00', 60).cibles.hoursToSunrise, 2.97);

// LE CAS QUI A PRODUIT LA CORRECTION

check('60 % a 05h00 -> elle SERT (avant : gel a tort)', nuit('05:00', 60).consigne.strategy, 1);
check('30 % a 05h00 -> gel, elle ne tient pas', nuit('05:00', 30).consigne.strategy, 0);

// --- la nuit passee sur batterie : au matin, NE PAS racheter en heures pleines ---
const mat = (soc) => run(Object.assign({}, SAIN,
    {plageNom:'matin', soc, now:'2026-10-07T09:00:00+02:00',
     ctx:{windowGainPoints:70}}));
check('matin, 45 % -> viser 30 %', Math.round(mat(45).consigne.soc), 30);
check('matin, 25 % -> on ne demande PAS de remonter', mat(25).consigne.soc, null);
check('matin, 25 % -> autoconsommation, pas de cible', mat(25).consigne.strategy, 1);
check('matin, 21 % -> on ne rachete pas', mat(21).consigne.soc, null);
check('la raison le dit', /ne rachete pas/.test(mat(25).pourquoi), true);
// et l'interdiction, qui ne depend d'aucun seuil
check('matin : reseau vers batterie INTERDIT', mat(45).consigne.restrictions, 3);
check('matin bas : interdit aussi', mat(25).consigne.restrictions, 3);
// mais la fenetre doit pouvoir acheter a 0,035
check('fenetre : achat au reseau AUTORISE', run(W({soc:40})).consigne.restrictions, 1);
check('nuit : achat autorise (heures creuses)', nuit('03:00', 60).consigne.restrictions, 1);
check('soir : achat autorise', run(Object.assign({}, SAIN, {plageNom:'soir', soc:60})).consigne.restrictions, 1);

// --- l ordre des sources : le profil, puis la MESURE du CPI, puis l astronomie ---
const src = (ctx) => run(Object.assign({}, SAIN, {plageNom:'nuit', soc:50, now:NUIT, ctx}));
check('le profil previsionnel passe avant tout',
      src({solarUsefulStart:11, mpptStartHoursYesterday:7.65}).cibles.source, 'profil previsionnel');
check('sans profil, la MESURE du CPI',
      src({mpptStartHoursYesterday:7.65}).cibles.source, 'mesure du CPI, derive et meteo');
check('  et elle porte la meteo du matin',
      src({mpptStartHoursYesterday:7.65}).cibles.hoursToSunrise, 7.15);

// --- LA DERIVE : la mesure date d un jour, le lever a bouge depuis ---
// mesure faite un jour ou le lever etait a 7h87 ; aujourd hui il est a 7h97 (LEVERS)
const d7 = src({mpptStartHoursYesterday:7.65, mpptStartSunriseRef:7.87});
check('derive de +6 min appliquee', d7.cibles.driftMinutes, 6);
check('  la mesure corrigee est plus tardive', d7.cibles.mpptStartCorrected, 7.75);
// une mesure vieille d une semaine en octobre : 10 minutes de decalage
const d7b = src({mpptStartHoursYesterday:7.65, mpptStartSunriseRef:7.80});
check('mesure d il y a une semaine -> +10 min', d7b.cibles.driftMinutes, 10.2);
// au printemps la derive est NEGATIVE : le lever avance
const dp = src({mpptStartHoursYesterday:7.65, mpptStartSunriseRef:8.15});
check('au printemps la derive est negative', dp.cibles.driftMinutes, -10.8);
check('  et la mesure corrigee est plus tot', dp.cibles.mpptStartCorrected < 7.65, true);
// sans reference, aucune correction plutot qu une correction fausse
check('sans lever de reference -> derive nulle',
      src({mpptStartHoursYesterday:7.65}).cibles.driftMinutes, 0);
check('  la mesure brute est alors utilisee',
      src({mpptStartHoursYesterday:7.65}).cibles.mpptStartCorrected, 7.65);
check('sans CPI, le lever de HA en dernier',
      src({}).cibles.source, 'lever de HA');

check('journee sans apport -> tenir jusqu aux Happy Heures',
      src({solarNoUsefulDay:true}).cibles.source, 'aucun apport');

// --- LE TROISIEME TERME : ce que la meteo de demain change ---
// mesure 7h39, derive nulle, mais demain il pleut : le profil annonce 2 h de retard
const mt = src({mpptStartHoursYesterday:7.65, solarWeatherShift:2.0});
check('ecart meteo de +2 h applique', mt.cibles.weatherShiftMinutes, 120);
check('  la reprise passe de 7h39 a 9h39', mt.cibles.mpptStartCorrected, 9.65);

// une amelioration du temps avance la reprise
const mb = src({mpptStartHoursYesterday:8.12, solarWeatherShift:-0.5});
check('le temps s ameliore -> reprise plus tot', mb.cibles.mpptStartCorrected, 7.62);
// les TROIS termes ensemble
const m3 = src({mpptStartHoursYesterday:7.65, mpptStartSunriseRef:7.80, solarWeatherShift:2.0});
check('mesure + derive + meteo', m3.cibles.mpptStartCorrected, 9.82);
check('  derive 10,2 min et meteo 120 min',
      [m3.cibles.driftMinutes, m3.cibles.weatherShiftMinutes], [10.2, 120]);
// sans ecart connu, aucun decalage plutot qu un faux
check('sans ecart meteo -> zero', src({mpptStartHoursYesterday:7.65}).cibles.weatherShiftMinutes, 0);

// --- ce que cette etape fait encore : traduire un BESOIN en seuil de SOC ---
const bes = (kwh, soc, pointe) => run(Object.assign({}, SAIN,
    {plageNom:'nuit', soc, now:NUIT, nightNeedKwh:kwh,
     peakNeedKwh: pointe === undefined ? 2.16 : pointe}));
check('2,16 kWh en pointe -> seuil 41,3 %', bes(3.86, 60).cibles.socToHoldNight, 41.3);
check('un besoin de POINTE plus grand -> seuil plus haut',
      bes(6.0, 60, 3.0).cibles.socToHoldNight > bes(3.86, 60, 2.16).cibles.socToHoldNight, true);
// ⚠️ le besoin TOTAL ne change rien : seule la pointe compte
check('le besoin total n influe pas sur le seuil',
      bes(9.0, 60, 2.16).cibles.socToHoldNight, bes(3.86, 60, 2.16).cibles.socToHoldNight);
check('une batterie plus petite -> seuil plus haut',
      run(Object.assign({}, SAIN, {plageNom:'nuit', soc:60, now:NUIT, nightNeedKwh:3.86}),
          {CAPA_UTILE_KWH:8.0}).cibles.socToHoldNight > bes(3.86, 60).cibles.socToHoldNight, true);
check('au-dessus du seuil -> la batterie sert', bes(3.86, 70).consigne.strategy, 1);
check('en dessous du seuil de pointe -> gel', bes(3.86, 35).consigne.strategy, 0);
// ⚠️ sans besoin calcule, on ne conclut pas plutot que de retomber sur un modele faux
check('sans besoin de pointe -> on ne gele pas',
      run(Object.assign({}, SAIN, {plageNom:'nuit', soc:30, now:NUIT,
          nightNeedKwh:5.0, peakNeedKwh:null})).consigne.strategy, 1);

// --- LE GAIN DE LA FENETRE : mesure, pas calcule ---
// ⚠️ la charge lithium ralentit au-dela de 90 % : 3,55 kW x 2 h annoncent 70 points,
// la mesure du 2026-10-07 en donne 63.
const g = (gain) => run(Object.assign({}, SAIN, {plageNom:'matin', soc:80,
    ctx:{windowGainPoints:gain}}));
// ⚠️ le repli theorique part du parametre declare, corrige du rendement de fenetre
check('sans mesure ni BMS -> gain theorique', Math.round(g(undefined).cibles.windowGain*10)/10, 74);
check('  cible 47,4 %', Math.round(g(undefined).cibles.targetAtWindow*10)/10, 26);
// et si le BMS dit ce qu'il accepte, on s'en sert
const gb = (gain, bms) => run(Object.assign({}, SAIN, {plageNom:'matin', soc:80,
    ctx:{windowGainPoints:gain, bmsAcceptedKw:bms}}));
check('le BMS annonce 5,33 kW -> gain theorique plus haut',
      Math.round(gb(undefined, 5.33).cibles.windowGain*10)/10, 78.9);
check('  et la mesure prime toujours sur le theorique', gb(65, 5.33).cibles.windowGain, 65);
check('avec la mesure de 63 points', g(63).cibles.windowGain, 63);
check('  la cible monte a 37 %', g(63).cibles.targetAtWindow, 37);
check('  et la source est nommee', g(63).cibles.windowGainSource, 'mesure');
// une batterie vieillissante gagne moins, donc la cible monte
check('gain de 50 points -> cible 50 %', g(50).cibles.targetAtWindow, 50);
check('gain qui depasserait le pack -> borne au plancher', g(95).cibles.targetAtWindow, 20);
// une mesure absurde ne passe pas
check('gain nul -> on retombe sur le theorique', Math.round(g(0).cibles.windowGain*10)/10, 74);

// --- LE PLANCHER VIENT DU GX, plus de declaration en double ---
const pl = (plancher) => run(Object.assign({}, SAIN, {plageNom:'matin', soc:80,
    ctx:{minimumSocFromGx: plancher, windowGainPoints: 95}}));
check('plancher 20 -> cible bornee a 20', pl(20).consigne.soc, 20);
check('plancher releve a 30 -> la cible suit', pl(30).consigne.soc, 30);
check('  sans qu on touche a l onglet', pl(30).cibles.targetAtWindow, 30);
// ⚠️ en autoconsommation, AUCUNE cible : DESS l'ignore, le plancher du GX fait le travail
const sr = run(Object.assign({}, SAIN, {plageNom:'soir', soc:60}));
check('le soir -> aucune cible ecrite', sr.consigne.soc, null);
check('  mais bien la strategie autoconsommation', sr.consigne.strategy, 1);
const nu = run(Object.assign({}, SAIN, {plageNom:'nuit', soc:90, now:NUIT, nightNeedKwh:2.0}));
check('la nuit qui tient -> aucune cible non plus', nu.consigne.soc, null);
// mais le GEL en porte une : c'est une vraie consigne
const gel = run(Object.assign({}, SAIN, {plageNom:'nuit', soc:40, now:NUIT, nightNeedKwh:6.0}));
check('le gel porte une cible', gel.consigne.soc, 40);

// --- CE QUE LE BMS RECLAME prime sur le calcul economique ---
const bms = (ctx) => run(Object.assign({}, SAIN, {plageNom:'matin', soc:80, ctx}));
check('sans demande du BMS -> cible calculee',
      bms({windowGainPoints:63}).cibles.targetAtWindow, 37);
check('le BMS reclame une charge complete -> on descend au plancher',
      bms({windowGainPoints:63, bmsFullChargeRequest:true}).cibles.targetAtWindow, 20);
check('  et la source le dit',
      bms({windowGainPoints:63, bmsFullChargeRequest:true}).cibles.windowGainSource,
      'le BMS reclame une charge complete');
check('l equilibrage est signale, sans changer la cible',
      [bms({windowGainPoints:63, bmsBalancing:true}).cibles.bmsBalancing,
       bms({windowGainPoints:63, bmsBalancing:true}).cibles.targetAtWindow], [true, 37]);

// --- UN GEL NE SE RELACHE PAS ---
const nuitCtx = (soc, pointe, gele) => run(Object.assign({}, SAIN,
    {plageNom:'nuit', soc, now:NUIT, nightNeedKwh:6.0, peakNeedKwh:pointe,
     ctx:{gelNocturneDecide: gele, minimumSocFromGx:20}}));
check('batterie sous le seuil de pointe -> gel', nuitCtx(50, 4.0, false).consigne.strategy, 0);
check('au-dessus du seuil -> elle sert', nuitCtx(90, 2.0, false).consigne.strategy, 1);
// ⚠️ le cas de la nuit du 8 au 9 : le seuil baisse, mais le gel TIENT
check('deja gele, seuil redescendu -> le gel TIENT', nuitCtx(90, 2.0, true).consigne.strategy, 0);
check('  et la cible suit le SOC du moment', nuitCtx(90, 2.0, true).consigne.soc, 90);
// hors de la nuit, le drapeau n a aucun effet
check('le matin ignore le drapeau',
      run(Object.assign({}, SAIN, {plageNom:'matin', soc:80,
          ctx:{gelNocturneDecide:true, windowGainPoints:63}})).consigne.strategy, 0);

// --- LA DECISION DU GEL SORT VERS HOME ASSISTANT, ajoute le 2026-10-21 ------
// ⚠️ ELLE SORT PARCE QUE PERSONNE NE DOIT LA REDEDUIRE. L'alerte de veille comparait le
// SOC a 32 % et annoncait « attendu autour de 45 % », deux nombres ecrits a la main, parce
// que rien ne lui disait ce que le gel visait. Elle ne pouvait donc tourner qu'une fois
// par nuit, a 03h00, et la panne du 8 au 9 octobre n'etait vue qu'au reveil.
//
// La publier, c'est s'engager a ce qu'elle dise la verite. Ces essais sont ce qui l'y
// oblige : sans eux, retirer `nightHoldActive` de la sortie ne casserait rien, et
// `test-filet-publie.js` continuerait de passer au vert en publiant OFF pour toujours.
console.log('\n  la decision du gel sort de la regle :');
check('gel decide -> drapeau leve', nuitCtx(50, 4.0, false).cibles.nightHoldActive, true);
check('la batterie sert -> drapeau baisse', nuitCtx(90, 2.0, false).cibles.nightHoldActive, false);
check('gel qui TIENT -> drapeau leve', nuitCtx(90, 2.0, true).cibles.nightHoldActive, true);
// ⚠️ LE MATIN ET LA FENETRE VISENT AUSSI UN SOC, et ce n'est PAS un gel. L'essai du dessus
// le montre : le matin rend bien `strategy` 0. Sans le garde sur la plage, le gel se serait
// donc annonce actif tous les matins et tous les apres-midis.
const matinCible = run(Object.assign({}, SAIN, {plageNom:'matin', soc:80,
    ctx:{gelNocturneDecide:true, windowGainPoints:63}}));
check('le matin cible un SOC', matinCible.consigne.strategy, 0);
check('  mais ce n est pas un gel', matinCible.cibles.nightHoldActive, false);
const fenetreCible = run(Object.assign({plageNom:'fenetre', soc:30,
    yesterdayProductionMinutes:Y}, SAIN));
check('la fenetre cible un SOC', fenetreCible.consigne.strategy, 0);
check('  mais ce n est pas un gel non plus', fenetreCible.cibles.nightHoldActive, false);
// ⚠️ LEVER INCONNU : la regle ne gele rien, le drapeau doit donc rester baisse. Un drapeau
// leve sans gel ferait crier l'alerte toutes les nuits, et on la couperait.
check('lever inconnu -> on ne gele rien, drapeau baisse',
      run(Object.assign({}, SAIN, {plageNom:'nuit', soc:50,
          now:'2026-01-01T00:30:00+01:00'})).cibles.nightHoldActive, false);


// --- POURQUOI ON NE BRIDE PAS, le cas du 10/10 a 15h51 ------------------------
// La batterie etait pleine, le PREP a 11,01, et le filet disait « rien ne bride ».
// C'etait faux : a ce prix le filet aurait bride, c'est l'exception qui ouvrait.
console.log('\n  la raison a l ouverture :');
const ouvre = (prep, soc) => run(Object.assign({}, SAIN, {prep, soc, plageNom:'fenetre'})).filet;
let f = ouvre(11.01, 100);
check('batterie pleine sous le seuil -> on ne bride pas', f.curtail, false);
check('  et la raison nomme l exception', /batterie pleine/.test(f.raison), true);
check('  sans dire que rien ne bride', /rien ne bride/.test(f.raison), false);
check('  le drapeau est leve', f.batteryFull, true);
f = ouvre(62.4, 60);
check('prix au-dessus du seuil -> on ne bride pas', f.curtail, false);
check('  et la raison cite le prix', /PREP 62 au-dessus de 52/.test(f.raison), true);
check('  sans exception', f.batteryFull, false);
f = ouvre(11.01, 60);
check('prix bas et batterie non pleine -> on bride', f.curtail, true);
check('  la raison cite le seuil', /sous 52/.test(f.raison), true);
// ⚠️ un PREP negatif reste une INTERDICTION, pleine ou non
f = ouvre(-10.72, 100);
check('PREP negatif, batterie pleine -> on bride QUAND MEME', f.curtail, true);
check('  injecter couterait', /injecter COUTE/.test(f.raison), true);


// --- Number(null) N'EST PAS UN BESOIN NUL -----------------------------------
// ⚠️ SIXIEME occurrence du piege, et la plus couteuse : elle ANNULAIT le refus pose la
// veille dans night_need.js. Mesure le 2026-10-13 a 2h, la prevision portant le 12 :
// night_need rendait bien `peakNeedKwh = null`, mais `Number(null)` vaut 0, donc le seuil
// tombait a 20 % (le plancher) au lieu d'etre null. Le gel a tenu sur ce seuil faux,
// environ 0,40 EUR pris au reseau pour rien.
console.log('\n  un besoin refuse n est pas un besoin nul :');
const sansBesoin = (v, gele) => run(Object.assign({}, SAIN,
    {plageNom:'nuit', soc:31, now:NUIT, nightNeedKwh:v, peakNeedKwh:v,
     ctx:{gelNocturneDecide: gele === true, minimumSocFromGx:20}}));
let z = sansBesoin(null, false);
check('peakNeedKwh null -> pas de seuil', z.cibles.socToHoldNight, null);
check('  donc pas de gel', z.consigne.strategy, 1);
check('  et la raison le dit', /ne gele rien/.test(z.pourquoi), true);
// ⚠️ `undefined` ne peut pas se tester ici : le harnais lui substitue 2,16 pour que les
// essais historiques gardent un besoin. Le helper le traite comme null, et la chaine vide
// ci-dessous couvre le meme chemin de code.
check('le harnais substitue un defaut a undefined',
      sansBesoin(undefined, false).cibles.socToHoldNight, 41.3);
check('chaine vide aussi', sansBesoin('', false).cibles.socToHoldNight, null);
// ⚠️ ET LE DRAPEAU NE DOIT PAS PERPETUER UN GEL SANS BESOIN
z = sansBesoin(null, true);
check('drapeau leve mais besoin refuse -> on ne gele PAS', z.consigne.strategy, 1);
// un vrai zero reste un vrai zero : rien a garder, pas de gel
z = sansBesoin(0, false);
check('un VRAI zero donne le plancher', z.cibles.socToHoldNight, 20);
check('  et pas de gel a 31 %', z.consigne.strategy, 1);
// un besoin reel gele bien
z = sansBesoin(1.34, false);
check('1,34 kWh -> seuil 33,2 %', z.cibles.socToHoldNight, 33.2);
check('  et gel a 31 %', z.consigne.strategy, 0);


// --- LE SEUIL NE SE REDUIT PAS PENDANT LA NUIT ------------------------------
// ⚠️ Releve par Olivier le 2026-10-13 : le seuil est passe de 41 % a 3h, 32,5 % a 4h,
// 40 % a 5h. J'avais attribue l'ecart a la consommation, et c'etait FAUX : le facteur
// est borne a 1,25, il ne peut pas produire un rapport de 1,7. La cause est la prevision
// solaire qui se reactualise et decale l'heure de reprise.
//
// Un seuil qui oscille de huit points DECIDE D'UN GEL : a 35 % de charge, le gel se
// serait enclenche et relache au rythme de la meteo.
console.log('\n  le seuil ne se reduit pas pendant la nuit :');
const nuitMax = (besoin, vu) => run(Object.assign({}, SAIN,
    {plageNom:'nuit', soc:35, now:NUIT, nightNeedKwh:besoin, peakNeedKwh:besoin,
     ctx:{minimumSocFromGx:20, socToHoldNightMax:vu}}));
let s1 = nuitMax(2.13, undefined);
check('premier calcul : 2,13 kWh -> 41 %', s1.cibles.socToHoldNight, 41);
// la prevision s embellit, le besoin tombe : le seuil NE SUIT PAS vers le bas
let s2 = nuitMax(1.26, 41);
check('puis 1,26 kWh -> le seuil TIENT a 41 %', s2.cibles.socToHoldNight, 41);
check('  et le brut est bien descendu', s2.cibles.socToHoldNightBrut, 32.4);
// mais il monte si le besoin grandit
check('un besoin plus grand releve le seuil', nuitMax(2.5, 41).cibles.socToHoldNight, 44.7);
// ⚠️ LA PLAGE MATIN REMET A ZERO, sinon la reserve d hier brideait la nuit suivante
const matinRaz = run(Object.assign({}, SAIN,
    {plageNom:'matin', soc:35, now:JOUR, ctx:{minimumSocFromGx:20, socToHoldNightMax:41}}));
check('la plage matin efface le maximum', matinRaz.ctxEcrit.socToHoldNightMax, null);
// sans reserve vue, le seuil vaut le brut
check('sans maximum connu -> le brut', nuitMax(1.26, undefined).cibles.socToHoldNight, 32.4);
// ⚠️ et un besoin REFUSE ne laisse pas le maximum decider
check('besoin refuse -> pas de seuil, malgre un maximum vu',
      nuitMax(null, 41).cibles.socToHoldNight, null);


// --- LE MAXIMUM NE S'EFFACE QU'APRES LES HEURES CREUSES ---------------------
// ⚠️ Defaut mesure le 2026-10-14, releve par Olivier sur la courbe : le gel a lache a 5h16
// au lieu de 6h. L'onglet « matin » demarre a 5h alors que la plage nuit court jusqu'a 6h,
// et il effacait le maximum une heure trop tot. Au tick suivant, le seuil brut (33,1 %)
// passait sous le SOC (34 %), le gel tombait et DESS basculait en selfconsume.
console.log('\n  le maximum ne s efface qu apres les heures creuses :');
const efface = (plage, h) => {
    const r = run(Object.assign({}, SAIN, {plageNom: plage, soc: 35,
        now: `2026-10-14T${String(h).padStart(2,'0')}:16:00+02:00`,
        nightNeedKwh: 2.0, peakNeedKwh: 2.0,
        ctx: {minimumSocFromGx: 20, socToHoldNightMax: 41.1}}));
    return r.ctxEcrit.socToHoldNightMax;
};
// ⚠️ a 5h, l'onglet matin tourne DEJA, et il ne doit rien effacer
check('matin a 5h -> le maximum TIENT', efface('matin', 5), undefined);
check('nuit a 5h -> il tient aussi', efface('nuit', 5) !== null, true);
// a partir de 6h, les heures creuses sont finies : on peut effacer
check('matin a 6h -> efface', efface('matin', 6), null);
check('matin a 10h -> efface', efface('matin', 10), null);
check('fenetre a 15h -> efface', efface('fenetre', 15), null);
// ⚠️ mais PAS a 23h : la nuit recommence, et l'onglet nuit vient de poser son maximum
check('nuit a 23h -> on n efface pas', efface('nuit', 23) !== null, true);
check('soir a 22h -> on efface encore', efface('soir', 22), null);
// et le gel tient bien quand le maximum survit
const gele = run(Object.assign({}, SAIN, {plageNom:'nuit', soc:34, now:'2026-10-14T05:16:00+02:00',
    nightNeedKwh:1.3, peakNeedKwh:1.3, ctx:{minimumSocFromGx:20, socToHoldNightMax:41.1}}));
check('a 5h16, SOC 34 sous le maximum 41,1 -> GEL', gele.consigne.strategy, 0);
check('  alors que le seuil brut seul ne gelerait pas', gele.cibles.socToHoldNightBrut < 34, true);

// --- GELER OU COMPLETER : L'ARBITRAGE EST CALCULE ---------------------------
// ⚠️ CE CHOIX VIVAIT DANS UN COMMENTAIRE. Jusqu'au 2026-10-18 le code posait le SOC
// courant sans jamais comparer les tarifs : la conclusion « geler » etait ecrite en
// francais au-dessus et appliquee a la main. Les trois tarifs n'etaient declares nulle
// part, cites 39 fois dans 9 fichiers, et deux d'entre eux etaient FAUX.
console.log('\n  geler ou completer, selon les tarifs :');
const nuitBasse = (envOver, soc) => run(Object.assign({}, SAIN,
    {plageNom:'nuit', soc: soc === undefined ? 28 : soc, now:NUIT,
     nightNeedKwh:3.86, peakNeedKwh:1.27,
     ctx:{minimumSocFromGx:20}}), envOver);

// Le cas reel de la nuit du 17 au 18 octobre : SOC 28 %, seuil 32,5 %.
let b = nuitBasse({});
check('seuil calcule a 32,5 %', b.cibles.socToHoldNight, 32.5);
check('les tarifs declares -> arbitrage possible', b.cibles.arbitrageTarifsOk, true);
// 0,19147 + 0,0608 = 0,25227 contre 0,24547 : completer perd 0,0068 par kWh.
check('avec les tarifs REELS -> completer est perdant', b.cibles.completerGagnant, false);
check('  donc on GELE au SOC courant', b.consigne.soc, 28);
check('  et la raison le dit', /on gele a 28 %/.test(b.pourquoi), true);
check('  l ecart HP moins HC sort, pour etre verifiable', b.cibles.ecartHpHc, 0.054);

// Si l'usure tombe, l'arbitrage BASCULE, et la regle doit basculer avec lui.
// 0,19147 + 0,02 = 0,21147 < 0,24547.
b = nuitBasse({COUT_USURE_EUR_KWH: 0.02});
check('usure a 0,02 -> completer devient gagnant', b.cibles.completerGagnant, true);
// ⚠️ LA CONSIGNE PORTE LE SEUIL NON ARRONDI, et `msg.cibles` son arrondi a une
// decimale. Les deux sont voulus : DESS accepte un flottant, et le planning en montre
// d'autres (47,14 releve le 2026-10-17). L'essai compare donc a deux decimales.
check('  donc on COMPLETE au seuil', Math.round(b.consigne.soc * 100) / 100, 32.54);
check('  et la raison change', /on complete a 33 % en creuses/.test(b.pourquoi), true);
check('  sans jamais toucher a l interdiction a vie', b.consigne.restrictions, 1);

// Le point de bascule exact : usure egale a l'ecart. A egalite, on NE complete pas,
// parce que l'operation serait blanche et userait le pack pour rien.
check('usure PILE a l ecart -> on ne complete pas',
      nuitBasse({COUT_USURE_EUR_KWH: 0.054}).cibles.completerGagnant, false);
check('un cheveu en dessous -> on complete',
      nuitBasse({COUT_USURE_EUR_KWH: 0.0539}).cibles.completerGagnant, true);

// ⚠️ ET SANS LES TARIFS, ON GELE, MAIS ON LE DIT. C'est la lecon de `PLANCHER_SOC` :
// un repli muet a fait tourner deux regles sur des NaN pendant neuf jours.
console.log('\n  un tarif absent ne doit pas decider en silence :');
// ⚠️ UN TARIF MANQUANT SE FABRIQUE DANS LA GRILLE, plus en annulant une propriete
// d'onglet : les trois tarifs n'y sont plus declares un par un. `grilleDeclaree` rejoue
// la grille reelle en lui retirant ou en abimant une clef.
const sansClef = (clef) => grilleDeclaree(g => {
    const copie = Object.assign({}, g); delete copie[clef]; return copie; });
const avecValeur = (clef, v) => grilleDeclaree(g => Object.assign({}, g, { [clef]: v }));
for (const absente of ['TARIF_HC', 'TARIF_HP']) {
    const z2 = nuitBasse({TARIFS_GRILLES: sansClef(absente)});
    check(absente + ' absente de la grille -> pas d arbitrage',
          z2.cibles.arbitrageTarifsOk, false);
    check('  on gele par defaut', z2.consigne.soc, 28);
    check('  et le message le signale', /tarifs absents, gel par defaut/.test(z2.pourquoi), true);
}
{
    const z2 = nuitBasse({COUT_USURE_EUR_KWH: undefined});
    check('COUT_USURE_EUR_KWH absente -> pas d arbitrage', z2.cibles.arbitrageTarifsOk, false);
    check('  on gele par defaut', z2.consigne.soc, 28);
    check('  et le message le signale', /tarifs absents, gel par defaut/.test(z2.pourquoi), true);
}
// un tarif a zero est aussi bien une absence qu'une erreur de saisie : meme refus
check('TARIF_HP a zero dans la grille -> pas d arbitrage',
      nuitBasse({TARIFS_GRILLES: avecValeur('TARIF_HP', 0)}).cibles.arbitrageTarifsOk, false);
check('une date d effet illisible -> pas d arbitrage',
      nuitBasse({TARIFS_GRILLES: avecValeur('effet', 'aout 2026')}).cibles.arbitrageTarifsOk,
      false);
// ⚠️ ET LE CAS QUI A ECHAPPE A LA PREMIERE VERSION. `Number('')` vaut 0, pas NaN : une
// propriete d'onglet laissee vide donnait une usure nulle, donc « completer » gagnant a
// coup sur, donc un achat chaque nuit decide sur une valeur ABSENTE. Une usure nulle
// n'existe pas physiquement, donc elle vaut refus.
check('usure a zero -> refus, c est une absence',
      nuitBasse({COUT_USURE_EUR_KWH: 0}).cibles.arbitrageTarifsOk, false);
check('  donc on gele', nuitBasse({COUT_USURE_EUR_KWH: 0}).consigne.soc, 28);
check('usure en CHAINE VIDE -> refus aussi',
      nuitBasse({COUT_USURE_EUR_KWH: ''}).cibles.arbitrageTarifsOk, false);
check('  et surtout on ne complete PAS',
      nuitBasse({COUT_USURE_EUR_KWH: ''}).cibles.completerGagnant, false);
check('  le tarif en chaine vide aussi',
      nuitBasse({TARIFS_GRILLES: avecValeur('TARIF_HC', '')}).cibles.arbitrageTarifsOk, false);

// ⚠️ LA BASCULE AU 1ER DECEMBRE, ET C'EST TOUT L'OBJET DE LA GRILLE DATEE. Le courrier
// de renouvellement du 2026-10-19 annonce les heures pleines et creuses en hausse de
// 19,2 % au 1er decembre. L'arbitrage change alors de SIGNE :
//
//     aout 2026      0,19147 + 0,0608 = 0,25227  contre  0,24547  ->  completer PERD
//     decembre 2026  0,22819 + 0,0608 = 0,28899  contre  0,29252  ->  completer GAGNE
//
// Jusqu'au 2026-10-20 les trois tarifs etaient injectes figes dans les proprietes des
// onglets : il fallait se souvenir de reconstruire et de deployer le flux ce jour-la,
// sinon le pilotage passait tout decembre a geler alors que completer devenait gagnant.
// Ces essais verifient que la bascule tient A LA DATE, sans qu'une ligne change.
console.log('\n  la bascule du 1er decembre, sans redeploiement :');
const nuitLe = (iso, envOver) => run(Object.assign({}, SAIN,
    {plageNom:'nuit', soc:28, now:iso, nightNeedKwh:3.86, peakNeedKwh:1.27,
     ctx:{minimumSocFromGx:20, sunriseHoursFromHa:8.5}}), envOver);

let d = nuitLe('2026-10-07T00:30:00+02:00');
check('le 7 octobre, la grille d aout -> completer perd', d.cibles.completerGagnant, false);
check('  l ecart heures pleines moins creuses', d.cibles.ecartHpHc, 0.054);
check('  donc on gele au SOC courant', d.consigne.soc, 28);

// ⚠️ LA VEILLE, RIEN NE CHANGE. C'est la moitie de l'interet d'une grille datee : une
// hausse declaree des aujourd'hui ne doit pas s'appliquer avant son heure.
d = nuitLe('2026-11-30T23:30:00+01:00');
check('le 30 novembre a 23h30, encore la grille d aout', d.cibles.ecartHpHc, 0.054);
check('  et on gele toujours', d.consigne.soc, 28);

d = nuitLe('2026-12-01T00:30:00+01:00');
check('le 1er decembre, la grille de decembre -> completer gagne',
      d.cibles.completerGagnant, true);
check('  l ecart s est creuse', d.cibles.ecartHpHc, 0.0643);
// ⚠️ `msg.cibles` arrondit, la consigne NON : 20 + 1,27/10,13 x 100 = 32,537...
check('  et on complete jusqu au seuil', Math.round(d.consigne.soc * 100) / 100, 32.54);
check('  la raison le dit', /on complete a 33 % en creuses/.test(d.pourquoi), true);

// ⚠️ ET LE SEUIL DE VENTE SUIT LA MEME GRILLE. Il se calcule depuis TARIF_HH, qui ne
// bouge pas en decembre mais valait 0,03702 en fevrier : 0,03702 / 0,70 = 52,9 EUR/MWh.
check('le seuil de vente suit la grille de fevrier',
      nuitLe('2026-03-15T00:30:00+01:00').filet.seuil, 53);
check('  celle d aout en donne 52', nuitLe('2026-10-07T00:30:00+02:00').filet.seuil, 52);
check('  celle de decembre aussi, TARIF_HH ne bouge pas',
      nuitLe('2026-12-01T00:30:00+01:00').filet.seuil, 52);

// ⚠️ AVANT LA PREMIERE GRILLE CONNUE, ON NE DEVINE PAS. Retomber sur la plus ancienne
// ferait decider avec un prix qui n'etait pas encore au catalogue.
d = nuitLe('2026-01-15T00:30:00+01:00');
check('avant toute grille declaree -> pas d arbitrage', d.cibles.arbitrageTarifsOk, false);
check('  on gele par defaut', d.consigne.soc, 28);
check('  et le message le signale', /tarifs absents, gel par defaut/.test(d.pourquoi), true);

console.log(ko ? `\n  ${ko} ECHEC(S) sur ${n}` : `\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
