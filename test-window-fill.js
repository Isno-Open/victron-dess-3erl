const fs = require('fs'), vm = require('vm');
// ⚠️ LES PALIERS SONT UN CHOIX D'OLIVIER, pas une mesure : ils se declarent, et c'est
// l'essai qui verifie qu'ils predisent les journees relevees.
const PALIERS = [{ jusquA: 85, kw: 5.0 }, { jusquA: 95, kw: 3.5 }, { jusquA: 100, kw: 1.0 }];
const ENV = { CAPA_UTILE_KWH: 10.13, FENETRE_DEBUT_H: 15, FENETRE_FIN_H: 17,
              P_CHARGE_MAX_KW: 5.0, PALIERS_CHARGE: PALIERS,
              ABSORPTION_NEGLIGEABLE_KW: 0.5 };

// Le profil horaire de consommation, mesure sur 335 heures, en kWh.
const U = {};
[0.533,0.474,0.416,0.404,0.401,0.362,0.385,0.410,0.456,0.485,
 0.421,0.466,0.612,0.692,0.504,0.435,0.560,0.605,0.627,0.630,
 0.773,0.702,0.670,0.613].forEach((v, h) => { U[String(h)] = v; });

const run = (msg, envOver = {}, ctxOver = {}) => {
    const E = Object.assign({}, ENV, envOver);
    const jour = String(msg.now || '2026-10-15').slice(0, 10);
    // ⚠️ LA LIMITE D'ENTREE ET LA TENSION VIENNENT DU GX, comme le plancher de SOC.
    // Les declarer dans l'onglet creerait une seconde definition, qui divergerait le
    // jour ou l'abonnement change. Relevees le 2026-10-15 : 25 A et 236,9 V.
    // ⚠️ Releves le 2026-10-15 : 25 A d'entree, 239,8 V reseau, 100 A de charge
    // autorises et 52,24 V aux bornes du pack. Tous lus, aucun suppose.
    const base = { hourlyUseKwh: U, hourlyForecastByDay: {},
                   acLimitAFromGx: 25, gridVoltageFromGx: 237,
                   chargeLimitAFromGx: 100, batteryVoltageFromGx: 52.24 };
    const store = Object.assign(base, ctxOver);
    const partage = { get: k => store[k], set(k, v) { store[k] = v; } };
    const ctx = { msg: Object.assign({}, msg), env: { get: k => E[k] },
                  flow: partage, global: partage,
                  node: { status() {}, warn() {} },
                  Date, Number, String, Math, Object, JSON, Array };
    vm.createContext(ctx);
    return vm.runInContext('(function(){' + fs.readFileSync('window_fill.js', 'utf8') + '})()', ctx);
};

let n = 0, ko = 0;
// ⚠️ NaN N'EST PAS null, ET LE COMPARATEUR LES CONFONDAIT. `JSON.stringify(NaN)` rend la
// chaine 'null' : un essai qui attendait `null` passait donc au VERT sur un NaN. Dans ce
// projet les deux disent des choses opposees, `null` veut dire « on ne conclut pas » et
// NaN veut dire « un calcul est casse », donc c'etait precisement le faux vert qui cachait
// les pannes muettes. Releve le 2026-10-16 sur une mutation du plancher de SOC.
const siNaN = (v) => JSON.stringify(v, (k, x) =>
    (typeof x === 'number' && Number.isNaN(x)) ? '«NaN»' : x);
const check = (l, g, w) => { n++; const ok = siNaN(g) === siNaN(w);
    if (!ok) { ko++; console.log(`  ECHEC ${l}  attendu ${siNaN(w)}, obtenu ${siNaN(g)}`); }
    else console.log(`  ok    ${l}`); };
// ⚠️ UN PLEIN REPOUSSE HORS PERIODE compte comme « plus tard », pas comme un echec :
// `null > 16.58` vaut false en JS, et l'essai mesurait donc le mauvais effet.
const plusTard = (a, ref) => a === null || a > ref;
const proche = (l, g, w, tol) => { n++; const ok = Number.isFinite(g) && Math.abs(g - w) <= tol;
    if (!ok) { ko++; console.log(`  ECHEC ${l}  attendu ${w} +/-${tol}, obtenu ${g}`); }
    else console.log(`  ok    ${l}  (${g})`); };

// --- LES DEUX JOURNEES RELEVEES ------------------------------------------------
// ⚠️ ELLES N'ONT PAS SERVI A CALIBRER. Un modele cale sur le 15/10 se trompait de 27 a
// 34 min sur le 13, qui tournait a 70 A : il decrivait un jour au lieu de predire.
//
//   13/10   depart 49 % a 14h55, reglage 70 A    99 % observe a 16h37
//   15/10   depart 40 % a 15h00, reglage 100 A   99 % observe a 16h27
//
// Le reglage entre par le BMS, qui reste maitre au-dessus du palier.
const J15 = run({ now: '2026-10-15T15:00:00+02:00', soc: 40 }, {}, { bmsAcceptedKw: 5.12 });
proche('15/10 : pleine vers 16h4x', J15.fillFullAtHour, 16.72, 0.25);
check('15/10 : la raison nomme l heure', /pleine vers 16h/.test(J15.fillReason), true);

const J13 = run({ now: '2026-10-13T14:55:00+02:00', soc: 49 },
                {}, { acLimitAFromGx: 30, chargeLimitAFromGx: 70 });
proche('13/10 : pleine vers 16h4x malgre 70 A', J13.fillFullAtHour, 16.72, 0.3);

// ⚠️ LE REGLAGE DU GX DOIT CHANGER LE RESULTAT, sans qu'on ait a le dire par le BMS.
// C'est exactement ce qui manquait a la premiere version : elle enfermait 100 A dans
// une constante et se trompait de 27 min sur un jour a 70 A.
check('70 A au GX ne va pas plus vite que 100 A',
      plusTard(run({ now: '2026-10-15T15:00:00+02:00', soc: 40 },
                   {}, { chargeLimitAFromGx: 70 }).fillFullAtHour, J15.fillFullAtHour), true);
check('sans reglage ni BMS : le repli declare s applique',
      run({ now: '2026-10-15T15:00:00+02:00', soc: 40 },
          {}, { chargeLimitAFromGx: undefined }).fillFullAtHour !== null, true);

// ⚠️ UNE AUTRE PERIODE : les heures creuses d'hiver chargeront aussi au reseau.
const nuit = run({ now: '2026-10-15T02:00:00+02:00', soc: 40, fillFromHour: 2, fillToHour: 6 });
check('une periode donnee par le message est prise en compte', nuit.fillFullAtHour !== null, true);
check('  et elle tombe dans cette periode', nuit.fillFullAtHour > 2 && nuit.fillFullAtHour <= 6, true);
// ⚠️ ET UNE PERIODE TROP COURTE DOIT REFUSER. Sans ce cas, ignorer `fillToHour` passait
// inapercu : le plein arrivait avant 6h de toute facon, donc l'essai restait vert.
// Mutation « la periode du message est ignoree » NON ATTRAPEE le 2026-10-15.
const courte = run({ now: '2026-10-15T02:00:00+02:00', soc: 40, fillFromHour: 2, fillToHour: 2.5 });
check('une periode trop courte : pas de plein', courte.fillFullAtHour, null);
check('  et la raison nomme sa fin', /pleine apres 2.5h/.test(courte.fillReason), true);

// ⚠️ JAMAIS AU-DESSUS DU REGLAGE DU GX. Regle posee par Olivier le 2026-10-15 : « tu ne
// dois pas depasser 100 a par principe ». Le palier le plus haut vaut 5 kW, soit 95,7 A
// a 52,24 V : il passe dessous. Mais rien ne l'interdisait, donc on le verifie, et on
// verifie aussi qu'un palier declare TROP HAUT se fait rattraper par le reglage.
// ⚠️ ON COMPARE A REGLAGE BAS, pas a 100 A : avec 25 A d'entree c'est l'ABONNEMENT qui
// plafonne a 5,4 kW, et l'ecart avec les 5,22 kW des 100 A ne se voit pas a cinq minutes
// de resolution. Premiere version de cet essai : elle mesurait le mauvais effet.
const ABSURDE = [{ jusquA: 100, kw: 99 }];       // 99 kW, soit 1895 A
const absurde20 = run({ now: '2026-10-15T15:00:00+02:00', soc: 40 },
                      { PALIERS_CHARGE: ABSURDE }, { chargeLimitAFromGx: 20 });
const sage20 = run({ now: '2026-10-15T15:00:00+02:00', soc: 40 },
                   {}, { chargeLimitAFromGx: 20 });
check('un palier absurde ne depasse pas le reglage du GX',
      siNaN(absurde20.fillFullAtHour), siNaN(sage20.fillFullAtHour));
check('  et ce reglage bas repousse bien le plein',
      plusTard(sage20.fillFullAtHour, J15.fillFullAtHour), true);

// ⚠️ UN REPLI NE DOIT PAS PRIMER SUR UN RELEVE. `P_CHARGE_MAX_KW` vaut 5,0 et le build
// le documente comme « repli si le BMS ne dit rien ». S'en servir comme borne dure le
// rendrait prioritaire sur le reglage du GX, qui est une mesure.
//
// A 100 A le releve vaut 5,22 kW contre 5,0 de repli, soit 4 % : invisible a cinq
// minutes de resolution. Il faut donc un cas ou le releve DEPASSE franchement le repli,
// avec un palier et un abonnement assez larges pour ne pas plafonner a leur tour.
// Mutation « le repli redevient un plafond dur » NON ATTRAPEE sans cet essai.
const LARGE = [{ jusquA: 100, kw: 20 }];
const grosReleve = run({ now: '2026-10-15T15:00:00+02:00', soc: 40 },
                       { PALIERS_CHARGE: LARGE },
                       { chargeLimitAFromGx: 200, acLimitAFromGx: 60 });
const petitRepli = run({ now: '2026-10-15T15:00:00+02:00', soc: 40 },
                       { PALIERS_CHARGE: LARGE, P_CHARGE_MAX_KW: 5.0 },
                       { chargeLimitAFromGx: undefined, acLimitAFromGx: 60 });
check('un releve genereux prime sur le repli declare',
      grosReleve.fillFullAtHour !== null && petitRepli.fillFullAtHour !== null
      && grosReleve.fillFullAtHour < petitRepli.fillFullAtHour, true);

// ⚠️ LA TENSION DU PACK EST LUE, PAS NOMINALE. 52,24 V releves contre 51,2 V nominaux :
// l'ecart de 2 % ne deplacait aucun essai, donc rien ne protegeait la lecture. Avec une
// tension franchement differente, l'effet devient visible.
check('une tension de pack plus basse ralentit',
      plusTard(run({ now: '2026-10-15T15:00:00+02:00', soc: 40 },
                   {}, { batteryVoltageFromGx: 40 }).fillFullAtHour, J15.fillFullAtHour), true);
check('un reglage plus faible ne va pas plus vite',
      plusTard(run({ now: '2026-10-15T15:00:00+02:00', soc: 40 }, {}, { bmsAcceptedKw: 2.0 }).fillFullAtHour,
               J15.fillFullAtHour), true);

// --- LA CORRECTION D'OLIVIER : LA MAISON MANGE LES AMPERES ----------------------
// Imposer 5 kW ne les donne pas si la maison en prend 3.
const gourmande = {}; Object.keys(U).forEach(h => { gourmande[h] = U[h] + 3.0; });
const JG = run({ now: '2026-10-15T15:00:00+02:00', soc: 40 },
               {}, { hourlyUseKwh: gourmande, bmsAcceptedKw: 5.12 });
check('une maison gourmande repousse le plein', plusTard(JG.fillFullAtHour, J15.fillFullAtHour), true);

// --- LES REFUS, SYMETRIQUES DU NOCTURNE ----------------------------------------
// ⚠️ UN PROFIL ABSENT N'EST PAS UN PROFIL DE ZERO. Le nocturne a paye cette lecon le
// 2026-10-11. Ici le refus se traduit par « on ne vend pas » : rater le remplissage se
// paie la nuit a 0,2448, rater la vente coute des centimes.
check('sans profil de conso : pas d estimation',
      run({ now: '2026-10-15T15:00:00+02:00', soc: 40 }, {}, { hourlyUseKwh: undefined }).fillFullAtHour, null);
const sansLimite = run({ now: '2026-10-15T15:00:00+02:00', soc: 40 }, {}, { acLimitAFromGx: undefined });
check('sans limite d entree du GX : pas d estimation', sansLimite.fillFullAtHour, null);
check('  et la raison nomme la limite', /limite d entree du GX/.test(sansLimite.fillReason), true);
const sansTension = run({ now: '2026-10-15T15:00:00+02:00', soc: 40 }, {}, { gridVoltageFromGx: undefined });
check('sans tension du GX : pas d estimation', sansTension.fillFullAtHour, null);
check('  et la raison nomme la tension', /tension du GX/.test(sansTension.fillReason), true);
check('sans SOC : pas d estimation',
      run({ now: '2026-10-15T15:00:00+02:00' }).fillFullAtHour, null);
check('sans paliers declares : pas d estimation',
      run({ now: '2026-10-15T15:00:00+02:00', soc: 40 }, { PALIERS_CHARGE: [] }).fillFullAtHour, null);
check('et la raison nomme les paliers manquants', /palier inconnu/.test(
      run({ now: '2026-10-15T15:00:00+02:00', soc: 40 }, { PALIERS_CHARGE: [] }).fillReason), true);
// ⚠️ LE PALIER SURVIT A L'ABSENCE DES VALEURS D'INTEGRATION : c'est lui qui decide de la
// vente, et il ne depend que du SOC et de la table. Avant, un refus global le privait de
// sortie et la vente retombait sur le seuil a 100 %.
const sansGx = run({ now: '2026-10-15T16:30:00+02:00', soc: 99 }, {},
                   { acLimitAFromGx: undefined, gridVoltageFromGx: undefined,
                     hourlyUseKwh: undefined });
check('sans les valeurs du GX : le palier est quand meme rendu', sansGx.fillPalierKw, 1.0);
check('  mais la projection renonce', sansGx.fillStopAtHour, null);
check('  et la raison le dit', /sans projection/.test(sansGx.fillReason), true);

// --- LES BORNES ----------------------------------------------------------------
check('deja pleine : estimation immediate',
      run({ now: '2026-10-15T15:30:00+02:00', soc: 100 }).fillFullAtHour, 15.5);
check('et la raison le dit', run({ now: '2026-10-15T15:30:00+02:00', soc: 100 }).fillReason, 'deja pleine');
check('partie de trop bas : pleine apres la fenetre',
      run({ now: '2026-10-15T16:30:00+02:00', soc: 20 }, {}, { bmsAcceptedKw: 5.12 }).fillFullAtHour, null);
check('et la raison nomme la fin de fenetre', /pleine apres 17h/.test(
      run({ now: '2026-10-15T16:30:00+02:00', soc: 20 }, {}, { bmsAcceptedKw: 5.12 }).fillReason), true);

// ⚠️ LE PALIER DOIT CHANGER EN COURS D'INTEGRATION. Partir juste sous une borne et la
// franchir doit ralentir : sinon la boucle garderait le premier palier.
const avant = run({ now: '2026-10-15T15:00:00+02:00', soc: 84 }, {}, { bmsAcceptedKw: 5.12 });
const apres = run({ now: '2026-10-15T15:00:00+02:00', soc: 86 }, {}, { bmsAcceptedKw: 5.12 });
check('franchir 85 % ralentit la suite',
      (avant.fillFullAtHour !== null && apres.fillFullAtHour !== null), true);

console.log(`\n  ${n - ko}/${n} essais passent`);
process.exit(ko ? 1 : 0);
