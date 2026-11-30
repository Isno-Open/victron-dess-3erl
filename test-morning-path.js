const fs=require('fs'), vm=require('vm');
// ⚠️ PLUS DE `PLANCHER_SOC` : il n'est declare sur aucun onglet DESS, le plancher est lu
// sur le GX. Le harnais le fournissait, donc il cachait que les dix-huit creneaux du
// matin sortaient a NaN en production. Releve le 2026-10-16.
const ENV={CAPA_UTILE_KWH:10.13};
const PLANCHER=20;   // ce que `minimumSocFromGx` vaut sur l'installation
const U={}; const p=[0.533,0.474,0.416,0.404,0.401,0.362,0.385,0.410,0.456,0.485,
 0.421,0.466,0.612,0.692,0.504,0.435,0.560,0.605,0.627,0.630,0.773,0.702,0.670,0.613];
for (let h=0;h<24;h++) U[String(h)]=p[h];
const F={'8':97,'9':289,'10':481,'11':639,'12':759,'13':806,'14':789};
const run=(msg, usage=U, forecast=F, plancher=PLANCHER)=>{
  // ⚠️ meme objet pour flow et global : le code lit l'un ou l'autre selon la cle.
  const CTX={hourlyUseKwh:usage, hourlyForecastW:forecast,
             minimumSocFromGx: plancher === null ? undefined : plancher};
  const partage = {get:k=>CTX[k], set(){}};
  const ctx={msg, env:{get:k=>ENV[k]},
    flow: partage, global: partage,
    node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  return vm.runInContext('(function(){'+fs.readFileSync('morning_path.js','utf8')+'})()',ctx);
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
const M=(soc, now)=>({soc, cibleFinale:29.9, plage:{first:12,last:29}, now});

// ⚠️ LE DEFAUT CORRIGE : la cible DECROIT, elle ne vaut pas 30 des six heures
let r=run(M(80,'2026-10-07T06:00:00+02:00'));
const c=r.parCreneau;
check('une cible par creneau', Object.keys(c).length, 18);
check('a 06h30 la cible est haute', c['12'] > 70, true);
check('elle decroit', [c['12']>c['16'], c['16']>c['20'], c['20']>=c['24']], [true,true,true]);
check('  06h30 puis 10h puis 13h', [c['12'], c['20'], c['26']], [78, 67, 67]);
// ⚠️ la cible se FIGE de 10h a 14h : le solaire couvre la maison, la batterie ne
// fournit plus rien, donc il n'y a rien a retrancher. La trajectoire suit la physique,
// elle ne trace pas une droite.
check('la cible se fige quand le solaire couvre', [c['20'], c['22'], c['24'], c['26']], [67,67,67,67]);
check('la cible finale est atteinte, pas depassee', c['29'] >= 30, true);

// une batterie basse arrive a la cible et s y tient
r=run(M(35,'2026-10-07T06:00:00+02:00'));
check('batterie a 35 % -> descend jusqu a 30 et s arrete', Math.min(...Object.values(r.parCreneau)), 30);
check('  jamais sous la cible finale',
      Object.values(r.parCreneau).every(v => v >= 30), true);

// ⚠️ un creneau deja passe garde la cible finale : DESS ne le lit pas
r=run(M(60,'2026-10-07T13:00:00+02:00'));
check('a 13h, les creneaux du matin portent la cible finale', r.parCreneau['12'], 30);
check('  et ceux a venir decroissent encore', r.parCreneau['28'] >= 30, true);

// le solaire ralentit la descente
const sansSoleil=run(M(80,'2026-10-07T06:00:00+02:00'), U, null).parCreneau;
const avecSoleil=run(M(80,'2026-10-07T06:00:00+02:00'), U, F).parCreneau;
check('le solaire ralentit la descente', avecSoleil['28'] > sansSoleil['28'], true);

// ⚠️ sans profil, PAS de trajectoire inventee : la cible unique reprend
check('sans profil -> aucune trajectoire', run(M(80,'2026-10-07T06:00:00+02:00'), null).parCreneau, null);
check('sans SOC -> aucune trajectoire', run({cibleFinale:30, plage:{first:12,last:29}}).parCreneau, null);
// ⚠️ SANS PLANCHER, PAS DE TRAJECTOIRE NON PLUS. C'est le defaut qui dormait depuis que
// `PLANCHER_SOC` a quitte les onglets : `Math.max(NaN, x)` rend NaN, et les dix-huit
// creneaux du matin sortaient tous a NaN. Le planning les jetait, le GX recevait la cible
// unique, et rien ne disait que la trajectoire avait disparu. Releve le 2026-10-16.
//
// ⚠️ `null` DIT « ABSENT » : passer `undefined` declencherait la valeur par defaut du
// parametre, et l'essai passerait au vert sans rien eprouver.
const sansPlancher = run(M(80,'2026-10-07T06:00:00+02:00'), U, F, null);
check('sans plancher -> aucune trajectoire', sansPlancher.parCreneau, null);
// et la preuve que l'ancien comportement etait bien dix-huit NaN, pas un renoncement
check('  (et surtout pas des NaN)',
      sansPlancher.parCreneau === null
      || Object.values(sansPlancher.parCreneau).every(v => Number.isFinite(v)), true);
// le journal dit d ou on part et ou on arrive
r=run(M(80,'2026-10-07T06:00:00+02:00'));
check('le journal porte la trajectoire', [r.trajectoire.depuis, r.trajectoire.cibleFinale], [80, 29.9]);
console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
