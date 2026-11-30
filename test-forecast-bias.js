const fs=require('fs'), vm=require('vm');
const run=(msg, hist)=>{ const saved={};
  // ⚠️ meme objet pour flow et global : le code lit l'un ou l'autre selon la cle.
  const partage = {get:k=>k==='forecastBiasHistory'?hist:undefined, set:(k,v)=>{saved[k]=v;}};
  const ctx={msg, env:{get(){}},
    flow: partage, global: partage,
    node:{status(){}, warn(){}}, Date,Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  const o = vm.runInContext('(function(){'+fs.readFileSync('forecast_bias.js','utf8')+'})()', ctx);
  return {out: o[0].payload, saved};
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
const H=(a)=>({ratios:a});

// sans historique, aucune correction
check('aucun historique -> facteur 1', run({forecastedKwh:10, producedKwh:9}, null).out.factor, 1);
check('  et non applique', run({forecastedKwh:10, producedKwh:9}, null).out.applied, false);
// avec assez de jours, le biais mesure sort
let r=run({forecastedKwh:10, producedKwh:9}, H([0.9,0.88,0.92,0.9,0.89]));
check('6e jour -> facteur applique', r.out.applied, true);
check('  facteur 0,898', r.out.factor, 0.898);
check('  pose dans le contexte', Math.round(r.saved.forecastFactor*1000)/1000, 0.898);
// LE CAS MESURE : forecast_solar optimiste de 11 %
r=run({forecastedKwh:5.84, producedKwh:5.25}, H([0.9,0.89,0.91,0.88,0.9]));
check('biais mesure autour de 0,9', Math.abs(r.out.factor-0.9)<0.02, true);
// ⚠️ un jour ou l onduleur a ete coupe ne doit pas tirer le facteur
r=run({forecastedKwh:12, producedKwh:0.3}, H([0.9,0.9,0.9,0.9,0.9,0.9]));
check('rapport 0,025 -> ECARTE', r.out.added, null);
check('  le facteur reste sain', r.out.factor, 0.9);
// et un jour exceptionnellement bon non plus
check('rapport 4 -> ecarte', run({forecastedKwh:2, producedKwh:8}, H([0.9,0.9,0.9,0.9,0.9,0.9])).out.added, null);
// ⚠️ une prevision minuscule ne compte pas : la division explose
check('prevision 0,2 kWh -> ignoree', run({forecastedKwh:0.2, producedKwh:1.2}, H([0.9,0.9,0.9,0.9,0.9,0.9])).out.added, null);
// le facteur est borne, meme avec des donnees qui le pousseraient trop loin
check('facteur borne en bas', run({forecastedKwh:10, producedKwh:3}, H([0.3,0.3,0.3,0.3,0.3,0.3])).out.factor, 0.5);
check('facteur borne en haut', run({forecastedKwh:10, producedKwh:25}, H([2.5,2.5,2.5,2.5,2.5,2.5])).out.factor, 1.5);
// la fenetre glisse
const q=Array.from({length:14},()=>0.9);
check('fenetre a 14 jours', run({forecastedKwh:10, producedKwh:10}, H(q)).out.days, 14);
// donnees absentes : rien n est ajoute, le facteur tient
check('production absente -> rien ajoute', run({forecastedKwh:10}, H([0.9,0.9,0.9,0.9,0.9,0.9])).out.added, null);
check('  mais le facteur reste rendu', run({forecastedKwh:10}, H([0.9,0.9,0.9,0.9,0.9,0.9])).out.factor, 0.9);
console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
