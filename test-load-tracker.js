const fs=require('fs'), vm=require('vm');
const ENV={CONSO_FENETRE_MIN:30};
const run=(serie, envOver={})=>{
    const g={};
    const E=Object.assign({},ENV,envOver);
    let out=null; const st=[];
    for (const [t,w] of serie) {
        const ctx={msg:{payload:w, now:t}, env:{get:k=>E[k]},
            flow:{get:k=>g[k], set:(k,v)=>{g[k]=v;}},
            global:{get:k=>g[k], set:(k,v)=>{g[k]=v;}},
            node:{status:s=>st.push(s), warn(){}}, Date,Number,String,Math,Object,JSON};
        vm.createContext(ctx);
        out=vm.runInContext('(function(){'+fs.readFileSync('load_tracker.js','utf8')+'})()',ctx);
    }
    return {out, g, st};
};
let n=0,ko=0;
const check=(l,got,want)=>{n++;const ok=JSON.stringify(got)===JSON.stringify(want);
  if(!ok){ko++;console.log(`  ECHEC ${l}  attendu ${JSON.stringify(want)}, obtenu ${JSON.stringify(got)}`);}
  else console.log(`  ok    ${l}`);};

// une consommation stable : la moyenne vaut la mesure
const stable = [];
for (let i=0;i<10;i++) stable.push([`2026-10-12T06:${String(i*3).padStart(2,'0')}:00+02:00`, 400]);
let r = run(stable);
check('conso stable a 400 W -> moyenne 400', r.out.loadMeanW, 400);
check('  la fenetre couvre 27 min', r.out.loadCoverageMin, 27);
check('  et c est publie pour HA', r.out.valeurs.conso_moyenne_w, 400);

// ⚠️ LE CAS QUI A PRODUIT LA REGLE : la conso monte, la moyenne doit SUIVRE.
// Le profil horaire, lui, aurait continue d'annoncer sa moyenne des jours passes.
const monte = [];
for (let i=0;i<10;i++) monte.push([`2026-10-12T05:${String(i*3).padStart(2,'0')}:00+02:00`, 300]);
for (let i=0;i<10;i++) monte.push([`2026-10-12T05:${String(30+i*3).padStart(2,'0')}:00+02:00`, 900]);
r = run(monte);
check('une machine se lance -> la moyenne monte', r.out.loadMeanW > 600, true);
check('  sans atteindre le pic tout de suite', r.out.loadMeanW < 900, true);

// la fenetre glisse : les points trop vieux sortent
const vieux = [['2026-10-12T04:00:00+02:00', 2000]];
for (let i=0;i<10;i++) vieux.push([`2026-10-12T06:${String(i*3).padStart(2,'0')}:00+02:00`, 400]);
r = run(vieux);
check('un point de 2 h -> ecarte de la fenetre', r.out.loadMeanW, 400);
check('  il ne reste que les points recents', r.g.loadSamples.length, 10);

// ⚠️ Number(null) vaut 0 : le piege rencontre quatre fois. Une mesure absente se refuse.
check('payload null -> refuse', run([['2026-10-12T06:00:00+02:00', null]]).out, null);
check('payload vide -> refuse', run([['2026-10-12T06:00:00+02:00', '']]).out, null);
check('texte -> refuse', run([['2026-10-12T06:00:00+02:00', 'abc']]).out, null);
check('negatif -> refuse', run([['2026-10-12T06:00:00+02:00', -50]]).out, null);
check('zero est une mesure VALIDE', run([['2026-10-12T06:00:00+02:00', 0]]).out.loadMeanW, 0);

// avec un seul point, on rend la mesure plutot que rien
r = run([['2026-10-12T06:00:00+02:00', 520]]);
check('un seul point -> on rend la mesure', r.out.loadMeanW, 520);
check('  mais la couverture est nulle', r.out.loadCoverageMin, 0);
check('  et le temoin le dit', r.st[r.st.length-1].fill, 'yellow');

// la fenetre est DECLAREE, pas ecrite dans le code
const court = [];
for (let i=0;i<20;i++) court.push([`2026-10-12T06:${String(i).padStart(2,'0')}:00+02:00`, 400]);
check('fenetre a 5 min -> 5 min couvertes',
      run(court, {CONSO_FENETRE_MIN:5}).out.loadCoverageMin, 5);
check('fenetre a 30 min -> 19 min couvertes',
      run(court, {CONSO_FENETRE_MIN:30}).out.loadCoverageMin, 19);

// ⚠️ LE CONTEXTE NE GROSSIT PAS SANS FIN, et c'est maintenant l'ECHANTILLONNAGE qui
// l'assure, pas la borne de 600. Cet essai attendait 600 points avant que le pas
// n'existe ; depuis, 900 mesures a 2 s tiennent en 90 points, et la borne n'est plus
// qu'un garde-fou de derniere ligne.
const beaucoup = [];
for (let i=0;i<900;i++) beaucoup.push([new Date(Date.parse('2026-10-12T06:00:00+02:00')+i*2000).toISOString(), 400]);
r = run(beaucoup, {CONSO_PAS_S: 20});
check('900 mesures a 2 s -> 90 points, l echantillonnage suffit', r.g.loadSamples.length, 90);
check('  bien en dessous de la borne', r.g.loadSamples.length < 600, true);
// et la borne protege quand meme si le pas est absurde
r = run(beaucoup, {CONSO_PAS_S: 0.001});
check('un pas quasi nul -> la borne de 600 tient', r.g.loadSamples.length, 600);

// --- L'ECHANTILLONNAGE -----------------------------------------------------
// Defaut mesure le 2026-10-12 a 9h : le noeud victron publie a 1 Hz, donc 600 points ne
// couvraient que 10 min quand CONSO_FENETRE_MIN en demandait 30.
console.log('\n  l echantillonnage :');
const aCadence = (secondes, minutes, envOver={}) => {
    const serie = []; const t0 = Date.parse('2026-10-12T06:00:00+02:00');
    for (let i = 0; i * secondes < minutes * 60; i++)
        serie.push([new Date(t0 + i * secondes * 1000).toISOString(), 400]);
    return run(serie, Object.assign({CONSO_PAS_S: 20}, envOver));
};
let a = aCadence(1, 30);
check('source a 1 Hz sur 30 min -> la fenetre couvre bien 30 min',
      a.out.loadCoverageMin >= 29, true);
check('  sans saturer la borne de points', a.g.loadSamples.length <= 600, true);
check('  soit environ un point par pas', a.g.loadSamples.length, 90);
// ⚠️ LE DEFAUT, tel qu'il etait : sans pas, 600 points a 1 Hz = 10 min
a = aCadence(1, 30, {CONSO_PAS_S: 0.001});
check('sans echantillonnage, la couverture retombe a ~10 min',
      a.out.loadCoverageMin < 11, true);
// le pas est DECLARE
check('pas de 60 s -> 30 points sur 30 min',
      aCadence(1, 30, {CONSO_PAS_S: 60}).g.loadSamples.length, 30);
// une source lente n est pas penalisee
a = aCadence(60, 30);
check('source a 1 point par minute -> 30 points', a.g.loadSamples.length, 30);
check('  et la couverture est juste', a.out.loadCoverageMin, 29);
// ⚠️ entre deux pas, c est la mesure la PLUS FRAICHE qui compte
const t0 = Date.parse('2026-10-12T06:00:00+02:00');
a = run([[new Date(t0).toISOString(), 400],
         [new Date(t0+5000).toISOString(), 900]], {CONSO_PAS_S: 20});
check('deux mesures dans le meme pas -> un seul point', a.g.loadSamples.length, 1);
check('  et c est la derniere', a.g.loadSamples[0][1], 900);

console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
