const fs=require('fs'), vm=require('vm');
const ENV={FENETRE_DEBUT_H:15, FIN_HEURES_CREUSES_H:6};
// ⚠️ par defaut PAS de mesure : ces essais portent sur le profil, qui reste le repli.
let mesure, couv;
const U={}; const p=[0.533,0.474,0.416,0.404,0.401,0.362,0.385,0.410,0.456,0.485,
 0.421,0.466,0.612,0.692,0.504,0.435,0.560,0.605,0.627,0.630,0.773,0.702,0.670,0.613];
for (let h=0;h<24;h++) U[String(h)]=p[h];
const run=(now, forecast, envOver={}, jour)=>{
  const E=Object.assign({},ENV,envOver);
  // ⚠️ par defaut la prevision porte le jour vise : c'est le cas sain.
  const j = jour === undefined ? String(now).slice(0,10) : jour;
  // ⚠️ LA TABLE PAR JOUR. La pointe vise le MATIN SUIVANT depuis le 2026-10-13, donc elle
  // a besoin de la prevision de ce matin-la. Le harnais pose la meme table pour le jour
  // vise et le lendemain : les essais historiques portent sur la forme du calcul, pas sur
  // l'ecart entre deux journees.
  const lendemain = (function () {
    const d = new Date(Date.parse(String(now)) + 86400000);
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0')
         + '-' + String(d.getDate()).padStart(2,'0');
  })();
  const tables = {}; tables[j] = forecast; tables[lendemain] = forecast;
  const partage={get:k=>k==='hourlyUseKwh'?U:(k==='hourlyForecastW'?forecast
                   :(k==='hourlyForecastDay'?j:(k==='hourlyForecastByDay'?tables
                   :(k==='loadMeanW'?mesure:(k==='loadCoverageMin'?couv:undefined))))), set(){}};
  const ctx={msg:{now}, env:{get:k=>E[k]}, flow:partage, global:partage,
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
// decembre : reprise tardive, beaucoup d heures pleines a couvrir
const HIVER={'10':120,'11':300,'12':700,'13':800};
let r=run('2026-12-21T00:00:00+01:00', HIVER);
check('hiver, besoin total', r.nightNeedKwh, 4.793);
check('  dont en heures pleines', r.peakNeedKwh, 2.203);
check('  le reste tombe en heures creuses', Math.round((r.nightNeedKwh-r.peakNeedKwh)*100)/100, 2.59);
// ete : le solaire revient tot, presque rien en heures pleines
const ETE={'6':200,'7':900,'8':1800};
r=run('2026-06-21T00:00:00+02:00', ETE);
check('ete, besoin de pointe faible', r.peakNeedKwh, 0.185);
check('  bien moins qu en hiver', r.peakNeedKwh < 2.203, true);
// ⚠️ c est la POINTE qui decide du gel, pas le total
r=run('2026-10-10T00:00:00+02:00', {'9':300,'10':600,'11':900});
check('octobre, pointe', r.peakNeedKwh, 1.436);
check('  total plus grand', r.nightNeedKwh > r.peakNeedKwh, true);
// a 3h du matin, les heures creuses restantes ne comptent plus dans la pointe
const a0=run('2026-10-10T00:00:00+02:00', {'9':300,'10':600,'11':900});
const a3=run('2026-10-10T03:00:00+02:00', {'9':300,'10':600,'11':900});
check('la pointe ne bouge pas entre 0h et 3h', a0.peakNeedKwh, a3.peakNeedKwh);
check('  mais le total baisse', a3.nightNeedKwh < a0.nightNeedKwh, true);

// --- UNE PREVISION ABSENTE N'EST PAS UNE PREVISION DE ZERO -------------------
// Defaut du 2026-10-11 a 1h : `hourlyForecastW` undefined, besoin a 4,52 kWh au lieu
// de 0,98, seuil de gel a 64,6 % quand la batterie etait a 56 %. Le gel a tout fige.
console.log('\n  la prevision absente :');
let a = run('2026-10-11T01:00:00+02:00', undefined);
check('sans prevision -> besoin total NUL, pas maximal', a.nightNeedKwh, null);
check('  et pas de besoin de pointe', a.peakNeedKwh, null);
check('  donc pas de gel', a.nightNeed.reliable, false);
check('  la raison est nommee', a.nightNeed.raison, 'prevision horaire absente');
a = run('2026-10-11T01:00:00+02:00', {});
check('une prevision VIDE est traitee pareil', a.peakNeedKwh, null);
a = run('2026-10-11T01:00:00+02:00', null);
check('  un null aussi', a.peakNeedKwh, null);
// ⚠️ et une prevision presente doit toujours marcher
a = run('2026-10-11T01:00:00+02:00', {'9':300,'10':600,'11':900});
check('avec prevision -> le calcul reprend', a.peakNeedKwh !== null, true);
check('  et reste bien inferieur a la conso brute', a.peakNeedKwh < 4.5, true);


// --- LA PREVISION DOIT PORTER LE BON JOUR -----------------------------------
// solar_window.js garde la derniere prevision connue quand la source se tait la nuit.
// Celle du 11 avait ete posee a 23h, quand le 11 etait encore « demain » : elle est
// bonne. Celle du 10 pour le 11 serait fausse, et un gel calcule dessus couterait.
console.log('\n  le jour de la prevision :');
const FC = {'9':300,'10':600,'11':900};
let b = run('2026-10-11T01:00:00+02:00', FC, {}, '2026-10-11');
check('prevision du jour vise -> on calcule', b.peakNeedKwh !== null, true);
b = run('2026-10-11T01:00:00+02:00', FC, {}, '2026-10-10');
check('prevision de la VEILLE -> on refuse', b.peakNeedKwh, null);
check('  et la raison nomme les deux jours',
      b.nightNeed.raison, 'prevision pour 2026-10-10, pas pour 2026-10-11');
b = run('2026-10-11T01:00:00+02:00', FC, {}, undefined === undefined ? null : null);
check('sans jour du tout -> on refuse', b.peakNeedKwh, null);
// ⚠️ a 23h, la regle nuit vise DEJA le lendemain... non : elle vise le jour courant.
// Le creneau 0 appartient a demain, mais le besoin se compte depuis maintenant.
b = run('2026-10-10T23:30:00+02:00', FC, {}, '2026-10-10');
check('a 23h30, le jour vise est encore le 10', b.peakNeedKwh !== null, true);


// --- LA MESURE L'EMPORTE SUR LE PROFIL -------------------------------------
// Pose par Olivier le 2026-10-12 : « il faut pas faire selon un profil mais selon une
// conso plutot algorithmes que deterministe ». Le profil sous-estimait de 23 % les
// heures du matin, et le gel a reserve 1,10 kWh pour un besoin reel de 1,70.
console.log('\n  la mesure contre le profil :');
const FCJ = {'9':300,'10':600,'11':900};
const avecMesure = (w, c) => { mesure = w; couv = c;
    const r = run('2026-10-12T01:00:00+02:00', FCJ, {CONSO_COUVERTURE_MIN_MIN:10}, '2026-10-12');
    mesure = undefined; couv = undefined; return r; };
const sansMesure = () => run('2026-10-12T01:00:00+02:00', FCJ, {CONSO_COUVERTURE_MIN_MIN:10}, '2026-10-12');

let m = avecMesure(410, 30);
check('410 W mesures sur 30 min -> la mesure sert', m.needDetail.consoSource, 'mesure');
// ⚠️ la mesure ne remplace plus le profil, elle le CORRIGE : on lit le facteur.
// 410 W a 1h contre 0,474 kWh au profil de cette heure, donc 0,865 : SOUS 1.
check('  et le facteur vaut 0,865', m.needDetail.facteurConso, 0.865);
let p0 = sansMesure();
check('sans mesure -> le profil seul', p0.needDetail.consoSource, 'profil seul');
// ⚠️ LE BIAIS MESURE : 410 W reels contre ~330 W au profil, donc un besoin PLUS GRAND
// ⚠️ le profil de ce harnais est le SEED, plus haut que 410 W : a 410 la mesure donne
// moins, a 500 elle donne plus. Ce qui compte est qu'elle COMMANDE, dans les deux sens.
check('410 W mesures donnent MOINS que ce seed', m.peakNeedKwh < p0.peakNeedKwh, true);
check('500 W mesures donnent PLUS', avecMesure(500, 30).peakNeedKwh > p0.peakNeedKwh, true);
// une couverture trop courte ne suffit pas : on ne se fie pas a trois minutes
check('3 min de mesure -> on garde le profil seul',
      avecMesure(410, 3).needDetail.consoSource, 'profil seul');
check('10 min suffisent', avecMesure(410, 10).needDetail.consoSource, 'mesure');
// ⚠️ Number(null) vaut 0 : une mesure absente ne doit pas valoir zero watt
check('mesure null -> profil seul, pas zero', avecMesure(null, 30).needDetail.consoSource, 'profil seul');
check('couverture null -> profil seul', avecMesure(410, null).needDetail.consoSource, 'profil seul');
// ⚠️ ZERO WATT EST UNE MESURE VALIDE, mais elle ne peut plus annuler le besoin : la
// borne basse du facteur l'en empeche, et c'est voulu. Une maison qui ne tire rien a
// 1h du matin en tirera quand meme a 7h.
m = avecMesure(0, 30);
check('0 W est une mesure, mais bornee', m.needDetail.consoSource, 'mesure bornee');
check('  et le besoin ne tombe PAS a zero', m.peakNeedKwh > 0, true);
// la machine qui se lance : la reserve suit
const basse = avecMesure(300, 30).peakNeedKwh;
const haute = avecMesure(900, 30).peakNeedKwh;
check('900 W demandent plus de reserve que 300 W', haute > basse, true);
// ⚠️ PAS proportionnel, et c'est juste : a 300 W la production couvre des 9h, a 900 W
// il faut attendre 11h. Le rapport des reserves (4) depasse donc celui des puissances (3).
check('  et plus que proportionnel, la couverture arrivant plus tard',
      Math.round(haute/basse*10)/10, 4);


// --- LE FACTEUR, ET SES BORNES ---------------------------------------------
// ⚠️ Mesure le 2026-10-12 a 23h : remplacer le profil par la mesure donnait 6,02 kWh de
// besoin de pointe pour un reel de 1,1, parce que la consommation du SOIR (1 058 W) etait
// extrapolee sur les heures creuses du matin. Et le profil est deja au bon niveau :
// 11,77 kWh sommes contre 11,75 mesures. La mesure ne corrige donc qu'un ecart modeste.
console.log('\n  le facteur de niveau :');
const BORNES = {CONSO_COUVERTURE_MIN_MIN:10, CONSO_FACTEUR_MIN:0.8, CONSO_FACTEUR_MAX:1.25};
const fact = (w, heure) => { mesure = w; couv = 30;
    const r = run(`2026-10-12T${heure}:00:00+02:00`, FCJ, BORNES, '2026-10-12');
    mesure = undefined; couv = undefined; return r; };
let f = fact(1058, '23');
check('1058 W a 23h -> facteur borne a 1,25', f.needDetail.facteurConso, 1.25);
check('  la source dit qu il est borne', f.needDetail.consoSource, 'mesure bornee');
check('  et le besoin reste raisonnable', f.peakNeedKwh, 1.87);
// une mesure proche du profil passe sans bornage
f = fact(550, '23');
check('550 W a 23h -> facteur dans les bornes', f.needDetail.consoSource, 'mesure');
check('  soit moins de 1', f.needDetail.facteurConso < 1, true);
// ⚠️ LA BORNE BASSE protege aussi : une maison vide ne doit pas annuler le besoin
f = fact(10, '23');
check('10 W -> facteur borne a 0,8', f.needDetail.facteurConso, 0.8);
// sans mesure, le facteur vaut exactement 1 : le profil seul
check('sans mesure -> facteur 1', run('2026-10-12T23:00:00+02:00', FCJ, BORNES, '2026-10-12').needDetail.facteurConso, 1);
check('  et la source le dit', run('2026-10-12T23:00:00+02:00', FCJ, BORNES, '2026-10-12').needDetail.consoSource, 'profil seul');
// ⚠️ le facteur ne peut JAMAIS quadrupler le besoin, quelle que soit la mesure
const sansM = run('2026-10-12T23:00:00+02:00', FCJ, BORNES, '2026-10-12').peakNeedKwh;
check('sans mesure, la pointe vaut les heures 6 a 9', sansM, 1.436);
// ⚠️ Le rapport depasse legerement 1,25 : la production prevue, elle, ne grandit pas
// avec la consommation, donc l'heure ou elle couvre se decale. 1,30 borne le reel.
for (const w of [3000, 5000, 50000]) {
    const got = fact(w, '23').peakNeedKwh;
    check(`${w} W -> au plus 1,31 fois le profil`, got <= sansM * 1.31, true);
}
check('et toutes donnent la MEME valeur, le facteur etant borne',
      new Set([fact(3000,'23').peakNeedKwh, fact(5000,'23').peakNeedKwh,
               fact(50000,'23').peakNeedKwh]).size, 1);
// ⚠️ LA POINTE EST BORNEE AU MATIN. `h >= 6` seul etait vrai pour 21h, 22h, 23h : le
// besoin incluait les heures du SOIR, que la plage « soir » traite deja. A 23h cela
// donnait 2,049 au lieu de 1,436, soit 43 % de reserve en trop, a chaque tick de 23h.
console.log('\n  la pointe est bornee au matin :');
const aHeure = (h) => run(`2026-10-1${h === '23' ? '2' : '3'}T${h}:00:00+02:00`, FCJ, BORNES,
                          `2026-10-1${h === '23' ? '2' : '3'}`).peakNeedKwh;
check('a 23h, la pointe ne compte que le matin', aHeure('23'), 1.436);
check('a 1h, la meme valeur', aHeure('01'), 1.436);
check('a 4h, la meme valeur', aHeure('04'), 1.436);
check('  elle ne depend donc plus de l heure du calcul',
      new Set([aHeure('23'), aHeure('01'), aHeure('04')]).size, 1);


// --- LA POINTE VISE LE MATIN, PAS « DEPUIS MAINTENANT » ---------------------
// ⚠️ Pose par Olivier le 2026-10-13, apres avoir vu un seuil de 20 % en plein apres-midi :
// « si fais-le, sinon on le fera jamais ». Calculee depuis 16h, la pointe valait ZERO, la
// production de 16h depassant deja la consommation des la premiere heure. Le seuil
// tombait au plancher et ecrasait la valeur juste du matin.
console.log('\n  la pointe vise le matin suivant :');
const J13 = {'8':0,'9':534,'10':939,'11':876,'12':834,'13':824,'14':790,'15':697,'16':565};
const J14 = {'8':0,'9':200,'10':400,'11':560,'12':620,'13':600,'14':540,'15':420};
const matin = (h, jours) => {
    const E = {FENETRE_DEBUT_H:15, FIN_HEURES_CREUSES_H:6, CONSO_COUVERTURE_MIN_MIN:10,
               CONSO_FACTEUR_MIN:0.8, CONSO_FACTEUR_MAX:1.25};
    const g = {hourlyUseKwh:U, hourlyForecastW:J13, hourlyForecastDay:'2026-10-13',
               hourlyForecastByDay: jours === undefined ? {'2026-10-13':J13,'2026-10-14':J14} : jours,
               loadMeanW:324, loadCoverageMin:30};
    const ctx = {msg:{now:`2026-10-13T${h}:01:00+02:00`}, env:{get:k=>E[k]},
        flow:{get:k=>g[k],set(){}}, global:{get:k=>g[k],set(){}},
        node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
    vm.createContext(ctx);
    return vm.runInContext('(function(){'+fs.readFileSync('night_need.js','utf8')+'})()',ctx);
};
// ⚠️ LE CAS QUI A PRODUIT LA REGLE : a 16h, la pointe ne vaut plus zero.
check('a 16h, la pointe n est plus nulle', matin('16').peakNeedKwh > 0, true);
check('  et elle compte de vraies heures', matin('16').needDetail.heuresPointe, 4);
// avant la fenetre, le matin vise est AUJOURD HUI ; apres, DEMAIN
check('a 2h, le matin vise est aujourd hui', matin('02').needDetail.matinVise, '2026-10-13');
check('a 7h, aussi', matin('07').needDetail.matinVise, '2026-10-13');
check('a 16h, c est DEMAIN', matin('16').needDetail.matinVise, '2026-10-14');
check('a 23h, demain aussi', matin('23').needDetail.matinVise, '2026-10-14');
// ⚠️ ET LA REPONSE NE DEPEND PLUS DE L HEURE, a matin vise egal
check('2h et 7h donnent la MEME pointe', matin('02').peakNeedKwh, matin('07').peakNeedKwh);
check('16h, 20h et 23h aussi',
      new Set([matin('16').peakNeedKwh, matin('20').peakNeedKwh, matin('23').peakNeedKwh]).size, 1);
// sans la table du jour vise, on refuse plutot que d inventer
check('sans prevision pour demain -> refus',
      matin('16', {'2026-10-13':J13}).peakNeedKwh, null);
check('  mais le besoin total reste calcule',
      matin('16', {'2026-10-13':J13}).nightNeedKwh !== null, true);
// la reprise retenue est celle du matin vise, pas une heure de l apres-midi
check('la reprise est une heure du matin', matin('16').needDetail.reprisePrevue, 10);
check('  et a 2h, celle d aujourd hui', matin('02').needDetail.reprisePrevue, 9);


// --- LA TABLE PRIME SUR hourlyForecastDay -----------------------------------
// ⚠️ Defaut mesure le 2026-10-14 a 2h, premiere nuit apres l'ajout de la table par jour :
//
//     hourlyForecastByDay   ['2026-10-13', '2026-10-14', '2026-10-15']
//     hourlyForecastDay     2026-10-13          <<< en retard
//     jourVise              2026-10-14
//
// Le controle `forecastDay === jourVise`, ajoute le 11, refusait tout alors que la table
// AVAIT le bon jour. Le gel ne s'est pas enclenche a 35 % pour un seuil de 36.
//
// La cause du retard : solar_window.js nomme le jour en UTC, et son tick de 01h12 locale
// tombe a 23h12 UTC la veille. Entre minuit et 2h, le jour affiche est donc celui d'hier.
console.log('\n  la table prime sur hourlyForecastDay :');
const J15 = {'8':0,'9':180,'10':320,'11':480,'12':600,'13':650,'14':600};
const retard = (fDay, tables) => {
    const E = {FENETRE_DEBUT_H:15, FIN_HEURES_CREUSES_H:6, CONSO_COUVERTURE_MIN_MIN:10,
               CONSO_FACTEUR_MIN:0.8, CONSO_FACTEUR_MAX:1.25};
    const g = {hourlyUseKwh:U, hourlyForecastW:J13, hourlyForecastDay:fDay,
               hourlyForecastByDay:tables, loadMeanW:400, loadCoverageMin:30};
    const ctx = {msg:{now:'2026-10-14T02:01:00+02:00'}, env:{get:k=>E[k]},
        flow:{get:k=>g[k],set(){}}, global:{get:k=>g[k],set(){}},
        node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
    vm.createContext(ctx);
    return vm.runInContext('(function(){'+fs.readFileSync('night_need.js','utf8')+'})()',ctx);
};
check('jour en retard mais table a jour -> on calcule',
      retard('2026-10-13', {'2026-10-13':J13,'2026-10-14':J15}).peakNeedKwh !== null, true);
check('  et la table du BON jour est utilisee',
      retard('2026-10-13', {'2026-10-13':J13,'2026-10-14':J15}).peakNeedKwh
      !== retard('2026-10-14', {'2026-10-14':J13}).peakNeedKwh, true);
// ⚠️ sans le jour vise dans la table, on refuse toujours : le controle n'a pas disparu
check('table sans le jour vise -> refus', retard('2026-10-13', {'2026-10-13':J13}).peakNeedKwh, null);
check('table vide -> refus', retard('2026-10-13', {}).peakNeedKwh, null);
// et quand les deux concordent, rien ne change
check('les deux a jour -> on calcule',
      retard('2026-10-14', {'2026-10-14':J15}).peakNeedKwh !== null, true);

console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
