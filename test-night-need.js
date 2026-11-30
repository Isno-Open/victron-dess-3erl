const fs=require('fs'), vm=require('vm');
// ⚠️ par defaut PAS de mesure : les essais historiques portent sur le profil.
let mesure, couv;
const ENV={FENETRE_DEBUT_H:15};
const run=(now, usage, forecast, envOver={})=>{
  const E=Object.assign({},ENV,envOver);
  // ⚠️ meme objet pour flow et global : le code lit l'un ou l'autre selon la cle.
  // ⚠️ la prevision porte le jour qu'elle couvre : night_need.js le verifie depuis le
  // defaut du 2026-10-11, ou une prevision nulle valait « zero soleil ».
  const jour = String(now).slice(0, 10);
  const partage = {get:k=>k==='hourlyUseKwh'?usage:(k==='hourlyForecastW'?forecast
                     :(k==='hourlyForecastDay'?jour:(k==='loadMeanW'?mesure:(k==='loadCoverageMin'?couv:undefined)))), set(){}};
  const ctx={msg:{now}, env:{get:k=>E[k]},
    flow: partage, global: partage,
    node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  return vm.runInContext('(function(){'+fs.readFileSync('night_need.js','utf8')+'})()',ctx);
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
// LE PROFIL REEL, mesure sur 335 heures
const U={}; const p=[0.533,0.474,0.416,0.404,0.401,0.362,0.385,0.410,0.456,0.485,
 0.421,0.466,0.612,0.692,0.504,0.435,0.560,0.605,0.627,0.630,0.773,0.702,0.670,0.613];
for (let h=0;h<24;h++) U[String(h)]=p[h];
// la prevision du 7 octobre, pluie
const F7={'7':0,'8':97,'9':289,'10':481,'11':639,'12':759,'13':806,'14':789,'15':725};
// une belle journee
const F6={'7':0,'8':196,'9':522,'10':721,'11':756,'12':787,'13':1006,'14':1762,'15':2383};

// ⚠️ LE DEFAUT CORRIGE : le solaire REDUIT la decharge avant de la couvrir
let r=run('2026-10-07T00:00:00+02:00', U, F7);
check('nuit de pluie : besoin integre', r.nightNeedKwh, 3.94);
check('  couvert a 10h', r.coveredAtHour, 10);
let r2=run('2026-10-07T00:00:00+02:00', U, F6);
check('nuit avant beau temps : besoin moindre', r2.nightNeedKwh < r.nightNeedKwh, true);
check('  et couvert plus tot', r2.coveredAtHour, 9);
check('  l ecart entre les deux', Math.round((r.nightNeedKwh-r2.nightNeedKwh)*1000)/1000, 0.295);

// ⚠️ CES DEUX ESSAIS AFFIRMAIENT LE DEFAUT. Ils disaient qu'une prevision absente
// devait donner le besoin MAXIMAL, 7,456 kWh, « la batterie fournit tout ». C'est
// exactement ce qui s'est produit le 2026-10-11 a 1h du matin, et ce fut un defaut :
// la prevision du jour existait, posee a 23h, mais la source Forecast.Solar s'etait
// taue et `hourlyForecastW` avait ete ecrase par null. Le besoin a bondi de 0,98 a
// 4,52 kWh, le seuil de gel de 29,7 a 64,6 %, au-dessus des 56 % reels, et la batterie
// s'est figee pour la nuit : environ 0,35 EUR pris au reseau sans raison.
//
// Une absence n'est pas une mesure de zero. On refuse, et le gel ne s'enclenche pas.
r=run('2026-10-07T00:00:00+02:00', U, null);
check('sans prevision -> on REFUSE, pas de besoin maximal', r.nightNeedKwh, null);
check('  ni de besoin de pointe', r.peakNeedKwh, null);
check('  et la raison est nommee', r.nightNeed.raison, 'prevision horaire absente');

// le besoin decroit a mesure que la nuit avance
const a=run('2026-10-07T00:00:00+02:00', U, F7).nightNeedKwh;
const b=run('2026-10-07T03:00:00+02:00', U, F7).nightNeedKwh;
const c=run('2026-10-07T05:00:00+02:00', U, F7).nightNeedKwh;
check('le besoin decroit avec la nuit', [a>b, b>c], [true,true]);
check('  a 3h il reste', b, 2.517);
check('  a 5h il reste', c, 1.712);
// l heure en cours ne compte que pour sa part restante
check('a 0h30, la premiere heure compte a moitie',
      run('2026-10-07T00:30:00+02:00', U, F7).nightNeedKwh, 3.674);

// ⚠️ profil incomplet -> on ne conclut pas
// on retire la 8e heure, que le calcul traverse : c'est elle qui doit manquer
const partiel={}; for (let h=0;h<24;h++) if (h!==8) partiel[String(h)]=p[h];
r=run('2026-10-07T00:00:00+02:00', partiel, F7);
check('profil incomplet -> aucun besoin rendu', r.nightNeedKwh, null);
check('  et les heures manquantes sont comptees', r.needDetail.hoursMissing > 0, true);
check('profil absent -> rien', run('2026-10-07T00:00:00+02:00', null, F7), null);
// ⚠️ une heure manquante APRES le moment couvert ne gene pas : on ne la traverse pas
const tardif={}; for (let h=0;h<24;h++) if (h!==20) tardif[String(h)]=p[h];
check('heure manquante apres la couverture -> sans effet',
      run('2026-10-07T00:00:00+02:00', tardif, F7).nightNeedKwh, 3.94);

console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
