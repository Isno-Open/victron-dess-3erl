const fs=require('fs'), vm=require('vm');
const run=(topic, payload)=>{ const g={};
  const ctx={msg:{topic, payload}, env:{get(){}},
    flow:{get(){}, set:(k,v)=>{g['FLOW:'+k]=v;}},
    global:{get(){}, set:(k,v)=>{g[k]=v;}},
    node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  const o=vm.runInContext('(function(){'+fs.readFileSync('restore_ctx.js','utf8')+'})()',ctx);
  return {out:o, pose:g};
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
const B='isno/energie/';

// ⚠️ TOUT en global : pose en flow, rien n arrive aux onglets DESS
let r=run(B+'lever_du_soleil','7.98');
check('le lever est pose en GLOBAL', r.pose.sunriseHoursFromHa, 7.98);
check('  et RIEN en flow', Object.keys(r.pose).filter(k=>k.startsWith('FLOW:')).length, 0);
check('gain de la fenetre', run(B+'gain_fenetre','63').pose.windowGainPoints, 63);
check('demarrage du MPPT', run(B+'mppt_demarrage_hier','7.733').pose.mpptStartHoursYesterday, 7.733);
check('lever de reference', run(B+'lever_de_reference','7.983').pose.mpptStartSunriseRef, 7.983);
check('facteur de prevision', run(B+'facteur_prevision','0.9').pose.forecastFactor, 0.9);

// ⚠️ LE PROFIL, que l ancien code n atteignait JAMAIS : il tombait sur le return null
// des clefs inconnues avant d arriver a son bloc.
r=run(B+'profil_horaire','{"0":0.533,"1":0.474,"20":0.773}');
check('le profil est restaure', Object.keys(r.pose.hourlyUseSeed).length, 3);
check('  en global', r.pose.hourlyUseSeed['20'], 0.773);
check('  et le journal le dit', r.out[0].payload.hours, 3);
// un profil deja decode passe aussi
check('profil en objet', Object.keys(run(B+'profil_horaire',{a:1}).pose.hourlyUseSeed).length, 1);
check('profil illisible -> rien', run(B+'profil_horaire','pas du json').out, null);

// une clef inconnue ne pose rien
check('clef inconnue -> rien', run(B+'autre_chose','5').out, null);
check('valeur illisible -> rien', run(B+'lever_du_soleil','beau').out, null);
check('zero est une valeur valide', run(B+'facteur_prevision','0').pose.forecastFactor, 0);
console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
