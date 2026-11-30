// ⚠️ Le noeud du filet est engendre par build_dess.py : on l'eprouve donc depuis le
// flux reellement construit, pas depuis une copie.
const fs=require('fs'), vm=require('vm');
const flow=JSON.parse(fs.readFileSync('/home/olivier/projects/3erl-injection/flow-dess.json','utf8'));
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
for (const plage of ['nuit','matin','fenetre','soir']) {
  const nd=flow.find(x=>x.id===`${plage}_filet`);
  check(`${plage} : le noeud du filet existe`, !!nd, true);
  const src=flow.find(x=>x.id===`${plage}_consigne`);
  check(`  la consigne l alimente`, src.wires[0].includes(`${plage}_filet`), true);
  check(`  et poursuit son chemin`, src.wires[0].length, 2);
  const out=flow.find(x=>x.id===`${plage}_filet_mqtt`);
  check(`  le mqtt pointe sur HA`, out.broker, 'ha_broker');
  check(`  avec retain`, out.retain, 'true');
}
// le noeud du matin, execute pour de vrai
// ⚠️ LES VALEURS NOCTURNES NE PARTENT QUE DE L'ONGLET NUIT : sans ce garde, un tick du
// matin publiait du vide par-dessus et effacait le diagnostic de la nuit. Constate au
// deploiement du 2026-10-13, six valeurs passees a vide d'un coup.
const nd=flow.find(x=>x.id==='matin_filet');
const ndNuit=flow.find(x=>x.id==='nuit_filet');
// ⚠️ `run` eprouve le noeud de la NUIT, seul a publier les valeurs nocturnes. Le noeud du
// matin est teste a part, pour verifier qu'il ne les ecrase PAS.
const run=(filet, cibles, heure)=>{
  const st=[]; const g={};
  const H = heure === undefined ? 2 : heure;   // par defaut : en pleine nuit
  const Horloge = class extends Date { getHours(){ return H; } };
  const ctx={msg:{filet, cibles}, node:{status:s=>st.push(s)},
    global:{get:k=>g[k], set:(k,v)=>{g[k]=v;}},
    Date: Horloge, Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  return {out: vm.runInContext('(function(){'+ndNuit.func+'})()',ctx), st};
};
// ⚠️ ON LIT PAR SUJET, JAMAIS PAR INDEX, et maintenant PARTOUT. Les lectures par index
// qui restaient ont toutes menti le 2026-10-15, quand `prep_releve` a quitte les plages :
// chaque case s'est decalee d'un cran, et seize essais ont rougi d'un coup pour une seule
// cause. Un index est une position, pas un nom.
const parSujet = (out) => { const o = {};
    for (const m of out) o[m.topic.replace('isno/energie/','')] = m.payload; return o; };

let r=run({curtail:true, raison:'PREP 48 sous 50 EUR/MWh', prep:48.05, seuil:50, batteryFull:false});
check('la nuit publie 13 valeurs', r.out[0].length, 13);
// ⚠️ `prep_releve` N'EST PLUS PUBLIE PAR LES PLAGES, et c'est voulu : l'onglet
// « Source 3ERL » le publie, seul, par son noeud `src_pub`. Deux emetteurs pour une meme
// valeur, c'est une divergence qui attend : le dernier tick ecrase l'autre, et on ne sait
// plus lequel on lit. Cet essai garde donc la porte fermee.
check('  sur les bons sujets',
      r.out[0].map(m=>m.topic.replace('isno/energie/','')),
      ['prep_seuil','filet_bride','filet_raison','filet_plage','filet_batterie_pleine',
       'cible_soc_15h','gel_actif','soc_a_tenir_nuit','besoin_pointe_kwh','reprise_prevue_h',
       'heures_pointe','conso_facteur','seuil_nuit_brut']);
check('  et le PREP n est PAS republie ici', 'prep_releve' in parSujet(r.out[0]), false);
check('  le seuil', parSujet(r.out[0]).prep_seuil, '50');
check('  le bridage en ON', parSujet(r.out[0]).filet_bride, 'ON');
check('  la raison, en clair', parSujet(r.out[0]).filet_raison, 'PREP 48 sous 50 EUR/MWh');
check('  l onglet qui a decide', parSujet(r.out[0]).filet_plage, 'nuit');
check('  tout est retenu', r.out[0].every(m=>m.retain===true), true);
check('  le temoin dit qu on bride', /bride/.test(r.st[0].text), true);
r=run({curtail:false, raison:'PREP 62 au-dessus de 50', prep:62.4, seuil:50, batteryFull:false});
check('vente ouverte -> OFF', parSujet(r.out[0]).filet_bride, 'OFF');
check('  et une raison lisible', parSujet(r.out[0]).filet_raison, 'PREP 62 au-dessus de 50');
check('  temoin vert', r.st[0].fill, 'green');
check('  pas d exception', parSujet(r.out[0]).filet_batterie_pleine, 'OFF');
// --- LES DEUX CIBLES, trouvees vides le 10/10 a 19h -------------------------
r=run({curtail:false, raison:'ok', prep:62, seuil:50, batteryFull:false},
      {socToHoldNight:34.2, targetAtWindow:35, peakNeedKwh:1.44});
let q = parSujet(r.out[0]);
check('le seuil du gel est publie', q.soc_a_tenir_nuit, '34.2');
check('  la cible de 15h aussi', q.cible_soc_15h, '35');
check('  et le besoin de pointe', q.besoin_pointe_kwh, '1.44');
// ⚠️ hors de la plage nuit, le seuil n existe pas : il doit rester VIDE, pas valoir zero
r=run({curtail:false, raison:'ok', prep:62, seuil:50, batteryFull:false},
      {socToHoldNight:null, targetAtWindow:35, peakNeedKwh:null});
q = parSujet(r.out[0]);
check('un seuil absent reste vide', q.soc_a_tenir_nuit, '');
check('  et non pas zero', q.soc_a_tenir_nuit === '0', false);
check('  la cible reste publiee', q.cible_soc_15h, '35');
check('sans cibles du tout, rien ne casse', run({curtail:false, raison:'ok', prep:62, seuil:50,
      batteryFull:false}).out[0].length, 13);
// ⚠️ LE CAS DU 10/10 A 15h51 : batterie pleine, PREP a 11, et on vend quand meme.
r=run({curtail:false, raison:'batterie pleine : on vend malgre un PREP de 11',
       prep:11.01, seuil:50, batteryFull:true});
check('batterie pleine -> l exception est visible', parSujet(r.out[0]).filet_batterie_pleine, 'ON');
check('  et la raison le dit', /batterie pleine/.test(parSujet(r.out[0]).filet_raison), true);
check('  sans pretendre que rien ne bride', /rien ne bride/.test(parSujet(r.out[0]).filet_raison), false);
// ⚠️ Number(null) vaut 0 : le piege rencontre trois fois. Un seuil absent doit rester vide.
r=run({curtail:true, raison:'prix inconnu', prep:undefined, seuil:undefined, batteryFull:false});
check('un seuil absent ne devient pas zero', parSujet(r.out[0]).prep_seuil, '');
check('  et ne vaut pas la chaine zero', parSujet(r.out[0]).prep_seuil === '0', false);
check('sans filet du tout -> rien publie', run(undefined).out, null);

// --- LES VALEURS DE DIAGNOSTIC ---------------------------------------------
// ⚠️ Releve par Olivier le 2026-10-13 : le seuil a oscille de 41 a 32,5 puis 40 % en deux
// heures, et rien ne permettait de dire pourquoi. J'avais invoque la consommation, a tort.
console.log('\n  de quoi diagnostiquer une oscillation :');
const runD = (filet, cibles, detail, heure) => {
    const st=[]; const g={};
    const H = heure === undefined ? 2 : heure;   // par defaut : en pleine nuit
    const Horloge = class extends Date { getHours(){ return H; } };
    const ctx={msg:{filet, cibles, needDetail: detail}, node:{status:s=>st.push(s)},
        global:{get:k=>g[k], set:(k,v)=>{g[k]=v;}},
        Date: Horloge, Number,String,Math,Object,JSON};
    vm.createContext(ctx);
    return vm.runInContext('(function(){'+ndNuit.func+'})()',ctx)[0];
};
let d = runD({curtail:false, raison:'ok', prep:62, seuil:50, batteryFull:false},
             {socToHoldNight:41, socToHoldNightBrut:32.4, targetAtWindow:35, peakNeedKwh:2.13},
             {reprisePrevue:11, heuresPointe:5, facteurConso:1.1});
const par = {}; for (const m of d) par[m.topic.replace('isno/energie/','')] = m.payload;
check('la reprise retenue est publiee', par.reprise_prevue_h, '11');
check('  le nombre d heures comptees aussi', par.heures_pointe, '5');
check('  et le facteur de consommation', par.conso_facteur, '1.1');
check('le seuil BRUT part a cote du seuil tenu', par.seuil_nuit_brut, '32.4');
check('  qui vaut bien le maximum', par.soc_a_tenir_nuit, '41');
// ⚠️ l ecart entre les deux EST le diagnostic : brut < tenu veut dire « la prevision
// s est embellie, mais on garde la reserve ».
check('  et leur ecart se lit directement',
      Number(par.soc_a_tenir_nuit) > Number(par.seuil_nuit_brut), true);
// ⚠️ Number(null) : une reprise inconnue reste vide, elle ne vaut pas minuit
d = runD({curtail:false, raison:'ok', prep:62, seuil:50, batteryFull:false},
         {socToHoldNight:null, targetAtWindow:35, peakNeedKwh:null},
         {reprisePrevue:null, heuresPointe:0, facteurConso:1});
const par2 = {}; for (const m of d) par2[m.topic.replace('isno/energie/','')] = m.payload;
check('une reprise inconnue reste vide', par2.reprise_prevue_h, '');
check('  et ne vaut pas 0 h', par2.reprise_prevue_h === '0', false);
check('zero heure de pointe se publie bien', par2.heures_pointe, '0');
check('sans needDetail du tout, rien ne casse',
      runD({curtail:false, raison:'ok', prep:62, seuil:50, batteryFull:false}, {}, undefined).length, 13);
// --- LA DECISION DU GEL, publiee le 2026-10-21 ------------------------------
// ⚠️ ELLE VIENT DE LA REGLE, pas d'une relecture. Home Assistant ne doit pas rededuire le
// gel depuis une heure et une strategie Victron : sans ce drapeau, la veille de nuit ne
// pouvait tourner qu'a 03h00, et la panne du 8 au 9 octobre, un gel decide a minuit puis
// relache a deux heures, n'etait vue qu'au reveil.
console.log('\n  la decision du gel :');
r = run({curtail:false, raison:'ok', prep:62, seuil:50, batteryFull:false},
        {socToHoldNight:34.2, targetAtWindow:35, nightHoldActive:true});
check('gel decide -> ON', parSujet(r.out[0]).gel_actif, 'ON');
r = run({curtail:false, raison:'ok', prep:62, seuil:50, batteryFull:false},
        {socToHoldNight:34.2, targetAtWindow:35, nightHoldActive:false});
check('la batterie sert -> OFF', parSujet(r.out[0]).gel_actif, 'OFF');
// ⚠️ ABSENT N'EST PAS ACTIF. Un `undefined` doit rendre OFF et jamais ON : annoncer un gel
// qui n'existe pas ferait crier l'alerte toutes les nuits, et on la couperait.
r = run({curtail:false, raison:'ok', prep:62, seuil:50, batteryFull:false},
        {socToHoldNight:34.2, targetAtWindow:35});
check('decision absente -> OFF', parSujet(r.out[0]).gel_actif, 'OFF');
check('  et surtout pas ON', parSujet(r.out[0]).gel_actif === 'ON', false);
// ⚠️ ET IL EST RETENU, comme le reste : sans `retain`, HA afficherait « indisponible »
// apres chaque redemarrage, ce qui empecherait l'alerte de conclure.
const msgGel = r.out[0].find(m=>m.topic.endsWith('gel_actif'));
check('  il est publie', !!msgGel, true);
check('  et il est retenu', msgGel ? msgGel.retain : 'aucun message gel_actif', true);

// ⚠️ et le matin n'ecrase PAS les valeurs nocturnes
const duMatin = (() => {
    const g={};
    const Horloge = class extends Date { getHours(){ return 9; } };
    const ctx={msg:{filet:{curtail:false,raison:'ok',prep:62,seuil:50,batteryFull:false},
        cibles:{socToHoldNight:41,targetAtWindow:35}, needDetail:{reprisePrevue:11}},
        node:{status(){}}, global:{get:k=>g[k], set:(k,v)=>{g[k]=v;}},
        Date: Horloge, Number,String,Math,Object,JSON};
    vm.createContext(ctx);
    return vm.runInContext('(function(){'+nd.func+'})()',ctx)[0];
})().map(m => m.topic.replace('isno/energie/',''));
check('le matin ne touche pas soc_a_tenir_nuit', duMatin.includes('soc_a_tenir_nuit'), false);
check('  ni la reprise prevue', duMatin.includes('reprise_prevue_h'), false);
check('  mais il publie bien le filet', duMatin.includes('filet_bride'), true);
// ⚠️ MAIS IL ETEINT LE GEL, il ne se tait pas. Avec `retain`, une valeur que seule la nuit
// publierait resterait a ON toute la journee : c'est la plage qui prend la main qui doit
// l'eteindre. C'est pour cela que `gel_actif` n'est PAS dans le bloc nocturne.
check('  et il eteint le gel', duMatin.includes('gel_actif'), true);


// --- L'ONGLET NUIT NE PUBLIE QUE DANS SES HEURES ----------------------------
// ⚠️ Releve par Olivier le 2026-10-13 : « le SOC a tenir c'est 20 %, c'est irrealiste ».
// Les injects portent `once`, donc chaque DEPLOIEMENT fait tourner les quatre onglets a
// l'heure du deploiement. Calcule a 16h, le besoin nocturne vaut zero : la production
// prevue depasse deja la consommation des la premiere heure, aucune heure de pointe n'est
// comptee, et le seuil tombe au plancher en ecrasant la valeur juste du matin.
console.log('\n  l onglet nuit ne publie que dans ses heures :');
const aHeureDite = (h) => {
  const st=[]; const g={};
  const Horloge = class extends Date { getHours(){ return h; } };
  const ctx={msg:{filet:{curtail:false,raison:'ok',prep:62,seuil:50,batteryFull:false},
      cibles:{socToHoldNight:27,targetAtWindow:35,peakNeedKwh:0.714},
      needDetail:{reprisePrevue:9,heuresPointe:2,facteurConso:1}},
    node:{status:s=>st.push(s)}, global:{get:k=>g[k], set:(k,v)=>{g[k]=v;}},
    Date: Horloge, Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  return vm.runInContext('(function(){'+ndNuit.func+'})()',ctx)[0]
           .map(m => m.topic.replace('isno/energie/',''));
};
for (const h of [23, 0, 3, 7]) {
  check(`a ${h}h, les valeurs nocturnes partent`, aHeureDite(h).includes('soc_a_tenir_nuit'), true);
}
// ⚠️ ET MAINTENANT ELLES PARTENT A TOUTE HEURE. La restriction horaire masquait le
// defaut ; depuis que la pointe vise le matin suivant, elle donne la meme reponse a 2h,
// 7h ou 16h, et il n'y a plus de raison de se taire.
for (const h of [8, 12, 16, 20]) {
  check(`a ${h}h aussi, la pointe etant juste`, aHeureDite(h).includes('soc_a_tenir_nuit'), true);
}
// ⚠️ mais le filet, lui, se publie a TOUTE heure : il decide en permanence
check('le filet se publie quand meme a 16h', aHeureDite(16).includes('filet_bride'), true);
check('  et la cible de la fenetre aussi', aHeureDite(16).includes('cible_soc_15h'), true);

console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
