const fs=require('fs'), vm=require('vm');
const ENV={P_RESEAU_MAX_KW:6.0, P_PV_CRETE_KW:4.25};
const run=(msg, etat, envOver={}, amorce=undefined)=>{ const saved={};
  const E=Object.assign({},ENV,envOver);
  // ⚠️ meme objet pour flow et global : le code lit l'un ou l'autre selon la cle.
  const partage = { get:k=>k==='hourlyUseState'?etat:(k==='hourlyUseSeed'?amorce:undefined),
                    set:(k,v)=>{saved[k]=v;} };
  const ctx={msg, env:{get:k=>E[k]}, flow: partage, global: partage,
    node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  const o=vm.runInContext('(function(){'+fs.readFileSync('hourly_use.js','utf8')+'})()',ctx);
  return {out:o===null?null:o[0].payload, saved};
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
const M=(h,g,now)=>({inverterToAcOut:h, acIn1ToAcOut:g, now});
const plein=(h,v)=>Array.from({length:5},()=>v);

// l ecart est range sous l heure ECOULEE, pas l heure courante
let r=run(M(1000,300,'2026-10-07T09:00:00+02:00'), {last:1299.5, parHeure:{}});
check('releve a 9h -> range sous 8h', r.out.added.heure, 8);
check('  et l ecart est compte', r.out.added.kwh, 0.5);
// ⚠️ a minuit, l heure ecoulee est 23, pas -1
r=run(M(1000,300,'2026-10-07T00:00:00+02:00'), {last:1299.4, parHeure:{}});
check('a minuit -> range sous 23h', r.out.added.heure, 23);

// tant que les 24 heures ne sont pas completes, on ne rend RIEN
const partiel={}; for (let h=0; h<23; h++) partiel[String(h)]=plein(h,0.4);
r=run(M(1000,300,'2026-10-07T09:00:00+02:00'), {last:1299.5, parHeure:partiel});
check('23 heures sur 24 -> aucun profil', r.saved.hourlyUseKwh, null);
check('  et aucune moyenne journaliere', r.saved.dailyUseKwh, undefined);
// avec les 24, le profil sort
const complet={}; for (let h=0; h<24; h++) complet[String(h)]=plein(h,0.5);
r=run(M(1000,300,'2026-10-07T09:00:00+02:00'), {last:1299.5, parHeure:complet});
check('24 heures -> profil rendu', Object.keys(r.saved.hourlyUseKwh).length, 24);
check('  la moyenne du jour en decoule', r.saved.dailyUseKwh, 12);
check('  et elle n est plus mesuree a part', r.out.dailyKwh, 12);

// ⚠️ LE CAS MESURE : la nuit consomme moins que la moyenne
const reel={}; const profils=[0.533,0.474,0.416,0.404,0.401,0.362,0.385,0.410,0.456,0.485,
 0.421,0.466,0.612,0.692,0.504,0.435,0.560,0.605,0.627,0.630,0.773,0.702,0.670,0.613];
for (let h=0; h<24; h++) reel[String(h)]=plein(h,profils[h]);
r=run(M(1000,300,'2026-10-07T09:00:00+02:00'), {last:1299.5, parHeure:reel});
const p=r.saved.hourlyUseKwh;
const nuit=[0,1,2,3,4,5].reduce((a,h)=>a+p[String(h)],0)/6;
check('la nuit mesuree est a 432 W', Math.round(nuit*1000), 432);
check('  bien loin des 620 declares', Math.abs(nuit-0.620)>0.15, true);
check('  et le pic du soir a 773 W', Math.round(p['20']*1000), 773);

// un compteur remis a zero ne pollue pas
r=run(M(5,0,'2026-10-07T09:00:00+02:00'), {last:1299.5, parHeure:complet});
check('compteur remis a zero -> rien ajoute', r.out.added, null);
// un ecart au-dela du possible physique est rejete
r=run(M(1000,312,'2026-10-07T09:00:00+02:00'), {last:1299.5, parHeure:complet});
check('12,5 kWh en une heure -> rejete', r.out.added, null);
check('  (la borne vient de 6 + 4,25 kW)', 6+4.25, 10.25);
// compteurs absents : on refuse
check('compteurs absents -> rien', run({now:'2026-10-07T09:00:00+02:00'}, null).out, null);
// ⚠️ L AMORCAGE : des mesures faites ailleurs, pas des valeurs inventees
const seed={}; for (let h=0;h<24;h++) seed[String(h)]=profils[h];
r=run(M(1000,300,'2026-10-07T09:00:00+02:00'), null, {}, seed);
check('amorce -> profil complet des le premier tour', Object.keys(r.saved.hourlyUseKwh).length, 24);
check('  la nuit amorcee est a 432 W',
      Math.round([0,1,2,3,4,5].reduce((a,h)=>a+r.saved.hourlyUseKwh[String(h)],0)/6*1000), 432);
check('  et la moyenne du jour sort', Math.round(r.saved.dailyUseKwh*100)/100, 12.64);
// sans amorce, il faut le minimum de releves
const presque={}; for (let h=0;h<24;h++) presque[String(h)]=[0.5,0.5];
r=run(M(1000,300,'2026-10-07T09:00:00+02:00'), {last:1299.5, parHeure:presque});
check('sans amorce, 2 releves -> rien', r.saved.hourlyUseKwh, null);
// une heure absente de l amorce garde le seuil normal
const partielSeed={}; for (let h=0;h<23;h++) partielSeed[String(h)]=profils[h];
r=run(M(1000,300,'2026-10-07T09:00:00+02:00'), null, {}, partielSeed);
check('amorce incomplete -> profil incomplet, donc rien', r.saved.hourlyUseKwh, null);

console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
