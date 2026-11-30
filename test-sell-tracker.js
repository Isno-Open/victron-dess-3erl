const fs=require('fs'), vm=require('vm');
const ENV={PART_PRODUCTEUR:0.70, VENTE_ECART_MAX_H:0.25};
const run=(serie, prep, envOver={})=>{
    const g={}; const E=Object.assign({},ENV,envOver);
    let out=null; const st=[];
    for (const [t,w,p] of serie) {
        g.prepCourant = (p === undefined ? prep : p);
        const ctx={msg:{payload:w, now:t}, env:{get:k=>E[k]},
            flow:{get:k=>g[k], set:(k,v)=>{g[k]=v;}},
            global:{get:k=>g[k], set:(k,v)=>{g[k]=v;}},
            node:{status:s=>st.push(s), warn(){}}, Date,Number,String,Math,Object,JSON};
        vm.createContext(ctx);
        out=vm.runInContext('(function(){'+fs.readFileSync('sell_tracker.js','utf8')+'})()',ctx);
    }
    return {out, g, st};
};
let n=0,ko=0;
const check=(l,got,want)=>{n++;const ok=JSON.stringify(got)===JSON.stringify(want);
  if(!ok){ko++;console.log(`  ECHEC ${l}  attendu ${JSON.stringify(want)}, obtenu ${JSON.stringify(got)}`);}
  else console.log(`  ok    ${l}`);};

// une heure a 1 000 W, PREP a 100 : 1 kWh x 0,70 x 100 / 1000 = 0,07 EUR
const uneHeure = [];
for (let i=0;i<=60;i++) uneHeure.push([`2026-10-13T14:${String(i%60).padStart(2,'0')}:00+02:00`, 1000]);
let r = run(uneHeure.slice(0,60), 100);
check('1 000 W pendant 59 min -> ~0,98 kWh', Math.round(r.out.valeurs.vente_jour_kwh*100)/100, 0.98);
// ⚠️ 59 min couvrent 4 creneaux de 15 min, dont 3 CLOS : seuls ceux-la sont factures.
// Le quatrieme attend sa cloture, et son energie est visible a part.
// 0,733 kWh factures (le premier point ne porte pas de duree) x 0,70 x 0,100 = 0,0513
check('  3 creneaux clos sur 4 -> 0,0513 EUR', r.out.valeurs.vente_jour_eur, 0.0513);
check('  et le gain vaut exactement les kWh factures x la part x le prix',
      Math.round((r.out.valeurs.vente_jour_kwh - r.out.valeurs.vente_creneau_kwh) * 0.7 * 0.1 * 10000)/10000,
      r.out.valeurs.vente_jour_eur);
check('  le creneau en cours reste en attente', r.out.valeurs.vente_creneau_kwh > 0, true);
check('  le prix moyen vaut 0,07 EUR/kWh sur ce qui est facture',
      Math.round(r.out.valeurs.vente_jour_eur / (r.out.valeurs.vente_jour_kwh - r.out.valeurs.vente_creneau_kwh) * 100)/100, 0.07);

// ⚠️ LE PREP CHANGE EN COURS DE ROUTE : c'est le cas qui interdit de multiplier a la fin.
// 30 min a PREP 300, puis 30 min a PREP -100.
const variable = [];
for (let i=0;i<30;i++) variable.push([`2026-10-13T14:${String(i).padStart(2,'0')}:00+02:00`, 2000, 300]);
for (let i=30;i<60;i++) variable.push([`2026-10-13T14:${String(i).padStart(2,'0')}:00+02:00`, 2000, -100]);
r = run(variable, null);
// les creneaux de 14h00 et 14h15 sont a PREP 300, ceux de 14h30 et 14h45 a -100 :
// le gain net reste positif, et une multiplication finale par -100 aurait tout inverse.
check('PREP qui change -> chaque creneau porte SON prix',
      r.out.valeurs.vente_jour_eur > 0, true);
// ⚠️ une multiplication naive donnerait 1,97 kWh x 0,70 x (-100) = -0,138 : signe INVERSE
check('  une multiplication finale aurait donne le signe inverse',
      r.out.valeurs.vente_jour_eur > 0, true);

// ⚠️ UN PREP NEGATIF COMPTE EN NEGATIF, on ne borne pas a zero
r = run(uneHeure.slice(0,60), -50);
check('PREP negatif -> gain negatif', r.out.valeurs.vente_jour_eur < 0, true);

// sans PREP, on accumule les kWh mais pas les euros
r = run(uneHeure.slice(0,60), null);
check('sans PREP -> les kWh comptent', Math.round(r.out.valeurs.vente_jour_kwh*100)/100, 0.98);
check('  mais pas les euros', r.out.valeurs.vente_jour_eur, 0);
// ⚠️ ET LE CRENEAU GARDE SON PRIX : si le PREP arrive en cours de creneau, il s'applique
// a tout le creneau, car c'est le prix de la PERIODE, pas celui de l'instant.
const tardif = [];
for (let i=0;i<10;i++) tardif.push([`2026-10-13T14:${String(i).padStart(2,'0')}:00+02:00`, 2000, null]);
for (let i=10;i<20;i++) tardif.push([`2026-10-13T14:${String(i).padStart(2,'0')}:00+02:00`, 2000, 200]);
const t2 = run(tardif, null);
check('un PREP connu en retard facture quand meme le creneau',
      t2.out.valeurs.vente_jour_eur > 0, true);
check('  et le temoin le dit', /PREP inconnu/.test(r.st[r.st.length-1].text), true);

// ⚠️ UN TROU D'INTEGRATION n'invente pas d'energie
const trou = [['2026-10-13T10:00:00+02:00', 2000], ['2026-10-13T14:00:00+02:00', 2000]];
check('4 h d ecart -> rien integre', run(trou, 100).out.valeurs.vente_jour_kwh, 0);
const court = [['2026-10-13T14:00:00+02:00', 2000], ['2026-10-13T14:10:00+02:00', 2000]];
check('10 min d ecart -> integre', run(court, 100).out.valeurs.vente_jour_kwh > 0, true);

// le changement de JOUR remet le compteur du jour a zero, pas le total
const deuxJours = [['2026-10-13T23:50:00+02:00', 3600], ['2026-10-13T23:59:00+02:00', 3600],
                   ['2026-10-14T00:05:00+02:00', 3600], ['2026-10-14T00:14:00+02:00', 3600]];
r = run(deuxJours, 100);
check('le compteur du jour repart a zero', r.out.valeurs.vente_jour_kwh < r.out.valeurs.vente_total_kwh, true);
check('  et la veille est archivee', r.g.sellPrevDay, '2026-10-13');
check('  avec ses kWh', r.g.sellPrevKwh > 0, true);
// ⚠️ Number(null) : une mesure absente se refuse
check('payload null -> refuse', run([['2026-10-13T14:00:00+02:00', null]], 100).out, null);
check('payload vide -> refuse', run([['2026-10-13T14:00:00+02:00', '']], 100).out, null);
check('zero watt est valide', run([['2026-10-13T14:00:00+02:00', 0]], 100).out.valeurs.vente_jour_eur, 0);
console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
