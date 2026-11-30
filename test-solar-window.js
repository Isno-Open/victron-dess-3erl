const fs=require('fs'), vm=require('vm');
const run=(msg, use)=>{ const saved={};
  // ⚠️ meme objet pour flow et global : le code lit l'un ou l'autre selon la cle.
  const partage = {get:k=>k==='dailyUseKwh'?use:undefined, set:(k,v)=>{saved[k]=v;}};
  const ctx={msg, env:{get(){}},
    flow: partage, global: partage,
    node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  const o=vm.runInContext('(function(){'+fs.readFileSync('solar_window.js','utf8')+'})()',ctx);
  return {out: o===null?null:o[0].payload, saved};
};
let n=0,ko=0;
// ⚠️ NaN N'EST PAS null, ET LE COMPARATEUR LES CONFONDAIT. `JSON.stringify(NaN)` rend la
// chaine 'null' : un essai qui attendait `null` passait donc au VERT sur un NaN. Dans ce
// projet les deux disent des choses opposees, `null` veut dire « on ne conclut pas » et
// NaN veut dire « un calcul est casse », donc c'etait precisement le faux vert qui cachait
// les pannes muettes. Releve le 2026-10-16 sur une mutation du plancher de SOC.
const siNaN = (v) => JSON.stringify(v, (k, x) =>
    (typeof x === 'number' && Number.isNaN(x)) ? '«NaN»' : x);
const check=(l,g,w)=>{n++;const ok=siNaN(g)===siNaN(w);
  if(!ok){ko++;console.log(`  ECHEC ${l}  attendu ${siNaN(w)}, obtenu ${siNaN(g)}`);}
  else console.log(`  ok    ${l}`);};
// LE PROFIL REEL du 6 et du 7 octobre, releve sur Forecast.Solar
const P={result:{
 "2026-10-06 07:56":0,"2026-10-06 08:00":196,"2026-10-06 09:00":522,"2026-10-06 10:00":721,
 "2026-10-06 11:00":756,"2026-10-06 12:00":787,"2026-10-06 13:00":1006,"2026-10-06 14:00":1762,
 "2026-10-06 15:00":2383,"2026-10-06 16:00":1850,"2026-10-06 17:00":1065,"2026-10-06 18:00":624,
 "2026-10-06 19:00":196,"2026-10-06 19:18":0,
 "2026-10-07 07:58":0,"2026-10-07 08:00":97,"2026-10-07 09:00":289,"2026-10-07 10:00":481,
 "2026-10-07 11:00":639,"2026-10-07 12:00":759,"2026-10-07 13:00":806,"2026-10-07 14:00":789,
 "2026-10-07 15:00":725,"2026-10-07 16:00":600,"2026-10-07 17:00":431,"2026-10-07 18:00":232,
 "2026-10-07 19:00":111,"2026-10-07 19:16":0}};
const USE=12.36;   // 515 W de moyenne

// LE CAS QUI A PRODUIT LA REGLE : deux heures d ecart entre un beau jour et la pluie
let r=run({payload:P, forDay:'2026-10-06'}, USE);
check('6 octobre, beau : utile des 9h', r.out.start, 9);
check('  jusqu a 18h', r.out.end, 18);
r=run({payload:P, forDay:'2026-10-07'}, USE);
check('7 octobre, pluie : utile des 11h', r.out.start, 11);
check('  jusqu a 16h', r.out.end, 16);
check('  soit 2 h de retard de plus', 11-9, 2);
check('la consommation sert de seuil', r.out.loadW, 515);
check('les valeurs sont posees dans le contexte', r.saved.solarUsefulStart, 11);

// une maison qui consomme peu voit le solaire utile plus tot
r=run({payload:P, forDay:'2026-10-07'}, 5.0);   // 208 W
check('maison sobre -> utile des 9h meme sous la pluie', r.out.start, 9);
// une maison gourmande, plus tard
r=run({payload:P, forDay:'2026-10-07'}, 18.0);  // 750 W
check('maison gourmande -> utile seulement a 12h', r.out.start, 12);

// ⚠️ un jour entierement couvert : la production ne depasse JAMAIS la consommation
const COUVERT={result:{"2026-12-21 09:00":120,"2026-12-21 12:00":260,"2026-12-21 15:00":90}};
r=run({payload:COUVERT, forDay:'2026-12-21'}, USE);
check('jour sans apport utile -> start null', r.out.start, null);
check('  et c est signale, pas masque', r.out.noUsefulDay, true);
check('  pose dans le contexte', r.saved.solarNoUsefulDay, true);

// ⚠️ sans consommation mesuree, on REFUSE : un seuil invente ferait sortir une heure
// de reprise fausse, et personne ne le verrait. Le repli a 500 W a ete supprime.
check('sans mesure -> on ne conclut pas', run({payload:P, forDay:'2026-10-07'}, null).out, null);
// profil absent : on refuse plutot que de rendre n importe quoi
check('profil absent -> rien', run({payload:{}}, USE).out, null);
check('profil illisible -> rien', run({payload:'pluie'}, USE).out, null);
// --- L ECART METEO entre aujourd hui et demain ---
// 6 octobre : utile des 9h. 7 octobre, pluie : des 11h. Ecart +2 h.
r=run({payload:P, forDay:'2026-10-06'}, USE);
check('ecart meteo de +2 h vers demain', r.out.weatherShiftHours, 2);
check('  le jour suivant est nomme', r.out.nextDay, '2026-10-07');
check('  et son debut donne', r.out.nextStart, 11);
check('  pose dans le contexte', r.saved.solarWeatherShift, 2);
// le dernier jour du profil n a pas de lendemain : pas d ecart plutot qu un faux
r=run({payload:P, forDay:'2026-10-07'}, USE);
check('dernier jour -> aucun ecart', r.out.weatherShiftHours, null);
check('  et le contexte est vide', r.saved.solarWeatherShift, null);
// un jour sans apport ne fabrique pas d ecart
const C2={result:{"2026-12-21 12:00":100,"2026-12-22 09:00":700,"2026-12-22 12:00":900}};
r=run({payload:C2, forDay:'2026-12-21'}, USE);
check('jour sans apport -> aucun ecart', r.out.weatherShiftHours, null);

// le profil horaire previsionnel, pour l integration du besoin
r=run({payload:P, forDay:'2026-10-07'}, USE);
check('profil horaire pose dans le contexte', r.saved.hourlyForecastW['11'], 639);
check('  une heure sans point reste absente', r.saved.hourlyForecastW['3'], undefined);
check('  le plus fort est garde dans l heure', r.saved.hourlyForecastW['19'], 111);


// --- ON N'ECRASE PAS UNE PREVISION CONNUE PAR DU VIDE -----------------------
// Defaut du 2026-10-11 a 1h : la source ne rendait plus le jour en cours, et
// `hourlyForecastW` passait a null. Le besoin nocturne etait alors calcule comme si le
// soleil ne se levait pas : 4,52 kWh au lieu de 0,98, gel a 64,6 % sur 56 % reels.
console.log('\n  la source qui se tait la nuit :');
const runG = (payload, now, deja) => {
    const g = Object.assign({ dailyUseKwh: 11.6 }, deja || {});
    const ecrits = {};
    const ctx = { msg: { payload, now },
        env: { get: k => ({ FENETRE_DEBUT_H: 15 })[k] },
        flow: { get: k => g[k], set(){} },
        global: { get: k => g[k], set: (k, v) => { ecrits[k] = v; g[k] = v; } },
        node: { status(){}, warn(){} }, Date, Number, String, Math, Object, JSON };
    vm.createContext(ctx);
    vm.runInContext('(function(){' + fs.readFileSync('solar_window.js','utf8') + '})()', ctx);
    return ecrits;
};
const POINTS = { '2026-10-11 09:00:00': 900, '2026-10-11 12:00:00': 2400,
                 '2026-10-11 16:00:00': 700 };
let e = runG({ result: POINTS }, '2026-10-11T01:00:00+02:00');
check('une source saine pose le profil', Object.keys(e.hourlyForecastW || {}).length > 0, true);
check('  et le jour qu il couvre', e.hourlyForecastDay, '2026-10-11');
// la source se tait, mais on a deja la prevision de CE jour, posee a 23h
e = runG({ result: { '2026-10-09 10:00:00': 500 } }, '2026-10-11T01:00:00+02:00',
         { hourlyForecastW: { '9': 900 }, hourlyForecastDay: '2026-10-11' });
check('source muette + prevision du jour deja connue -> on la GARDE',
      e.hourlyForecastW, undefined);
check('  et le jour reste intact', e.hourlyForecastDay, undefined);
// la source se tait et on n a que la veille : on refuse, plutot que de mentir
e = runG({ result: { '2026-10-09 10:00:00': 500 } }, '2026-10-11T01:00:00+02:00',
         { hourlyForecastW: { '9': 900 }, hourlyForecastDay: '2026-10-10' });
check('source muette + prevision de la VEILLE -> on effface', e.hourlyForecastW, null);
check('  et le jour aussi', e.hourlyForecastDay, null);
e = runG({ result: { '2026-10-09 10:00:00': 500 } }, '2026-10-11T01:00:00+02:00');
check('source muette et rien en reserve -> null', e.hourlyForecastW, null);


// --- LA TABLE PAR JOUR ------------------------------------------------------
// ⚠️ La pointe vise le MATIN SUIVANT depuis le 2026-10-13, qui est DEMAIN des qu'on
// calcule l'apres-midi. Avec un seul jour pose, ce calcul etait impossible et un tick de
// 16h rendait zero.
console.log('\n  la table par jour :');
const DEUX = { '2026-10-13 09:00:00': 900, '2026-10-13 12:00:00': 2400,
               '2026-10-14 09:00:00': 500, '2026-10-14 12:00:00': 1800 };
let g2 = runG({ result: DEUX }, '2026-10-13T16:00:00+02:00');
check('les deux jours sont poses', Object.keys(g2.hourlyForecastByDay || {}).sort(),
      ['2026-10-13','2026-10-14']);
check('  le jour vise garde son profil', !!g2.hourlyForecastByDay['2026-10-13']['9'], true);
check('  et le lendemain aussi', g2.hourlyForecastByDay['2026-10-14']['9'], 500);
// ⚠️ les jours PASSES sont elagues : une prevision d'hier ferait croire a du frais
const AVEC_HIER = Object.assign({ '2026-10-12 09:00:00': 700 }, DEUX);
g2 = runG({ result: AVEC_HIER }, '2026-10-13T16:00:00+02:00');
check('un jour passe est elague', Object.keys(g2.hourlyForecastByDay).includes('2026-10-12'), false);
// la table survit quand la source se tait, comme hourlyForecastW
g2 = runG({ result: { '2026-10-09 10:00:00': 500 } }, '2026-10-13T16:00:00+02:00',
          { hourlyForecastByDay: {'2026-10-13': {'9': 900}} });
check('source muette -> la table deja connue est gardee',
      g2.hourlyForecastByDay === undefined || !!g2.hourlyForecastByDay['2026-10-13'], true);

console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
