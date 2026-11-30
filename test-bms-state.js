const fs=require('fs'), vm=require('vm');
const ENV={TENSION_NOMINALE_V:48, EQUILIBRAGE_CELL_V:3.450, EQUILIBRAGE_ECART_V:0.030};
const run=(msg, envOver={})=>{ const g={};
  const E=Object.assign({},ENV,envOver);
  const partage={get:k=>g[k], set:(k,v)=>{g[k]=v;}};
  const ctx={msg, env:{get:k=>E[k]}, flow:partage, global:partage,
    node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  const o=vm.runInContext('(function(){'+fs.readFileSync('bms_state.js','utf8')+'})()',ctx);
  return {pub:o[0].valeurs, det:o[1].payload, ctx:g};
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
const M=(o)=>Object.assign({maxChargeCurrent:74, fullChargeRequest:0,
  maxCellVoltage:3.405, minCellVoltage:3.379, modulesBlockingCharge:0}, o);

// LA MESURE DU 2026-10-08 : ce que la batterie acceptait a chaque SOC
check('74 A a 48 V -> 3,55 kW', run(M({})).det.acceptedKw, 3.552);
check('39 A a 95 % -> 1,87 kW', Math.round(run(M({maxChargeCurrent:39})).det.acceptedKw*100)/100, 1.87);
check('0 A a 100 % -> la batterie refuse', run(M({maxChargeCurrent:0})).det.acceptedKw, 0);

// ⚠️ la demande de charge complete prime : elle est posee dans le contexte
check('sans demande -> false', run(M({})).ctx.bmsFullChargeRequest, false);
check('FullChargeRequest=1 -> true', run(M({fullChargeRequest:1})).ctx.bmsFullChargeRequest, true);

// ⚠️ l equilibrage demande LES DEUX conditions, pas l une ou l autre
check('ecart 26 mV, cellule 3,405 V -> pas d equilibrage', run(M({})).ctx.bmsBalancing, false);
check('ecart 40 mV mais cellule basse -> non',
      run(M({maxCellVoltage:3.400, minCellVoltage:3.360})).ctx.bmsBalancing, false);
check('cellule haute mais ecart faible -> non',
      run(M({maxCellVoltage:3.500, minCellVoltage:3.490})).ctx.bmsBalancing, false);
check('LES DEUX reunies -> equilibrage',
      run(M({maxCellVoltage:3.500, minCellVoltage:3.460})).ctx.bmsBalancing, true);

// l ecart est publie en millivolts, lisible
check('ecart publie en mV', run(M({})).pub.bms_ecart_cellules, 26);
check('charge acceptee publiee en kW', run(M({})).pub.bms_charge_acceptee, 3.55);
// un module qui bloque est signale
check('module bloquant -> signale', run(M({modulesBlockingCharge:1})).ctx.bmsBlockingCharge, true);
// donnees absentes : on ne conclut pas
check('sans courant -> limite inconnue', run(M({maxChargeCurrent:null})).det.acceptedKw, null);
check('sans cellules -> aucun ecart', run(M({maxCellVoltage:null})).det.ecartMv, null);
console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
