const fs=require('fs'), vm=require('vm');
const run=(msg)=>{const ctx={msg, env:{get(k){return k==='GX_NAME'?'EasySolar-II GX':undefined;}}, flow:{get(){},set(){}},
  node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  return vm.runInContext('(function(){'+fs.readFileSync('ha_publish.js','utf8')+'})()',ctx)[0];};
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

// la declaration cree les entites dans HA
let r=run({declare:true});
check('36 entites declarees', r.length, 36);
// ⚠️ LE MODELE DU GX VIENT DE LA DECLARATION : en dur, il affichait « Cerbo GX » sur un EasySolar.
check('modele du GX lu dans la declaration', JSON.parse(r[0].payload).device.model, 'Node-RED sur EasySolar-II GX');
// ⚠️ LA DECISION DU GEL DOIT ETRE DECLAREE, sinon Home Assistant ne cree pas l entite et
// l alerte de veille compare une chaine vide a une autre : elle se tait pour toujours, en
// ayant l air de marcher. Ajoutee le 2026-10-21 ; c est elle qui remplace les deux nombres
// ecrits a la main dans l automation, 32 % et « attendu 45 % ».
const declares = r.map(m => JSON.parse(m.payload).unique_id);
check('  dont la decision du gel', declares.includes('isno_gel_actif'), true);
check('  publiee sur son propre sujet',
      JSON.parse(r[declares.indexOf('isno_gel_actif')].payload).state_topic,
      'isno/energie/gel_actif');
check('sur le sujet de decouverte', /^homeassistant\/sensor\/isno_/.test(r[0].topic), true);
check('la declaration est RETENUE', r.every(m=>m.retain===true), true);
const c=JSON.parse(r[0].payload);
check('un identifiant unique', c.unique_id, 'isno_conso_jour_moyenne');
check('rattachee a un appareil', c.device.identifiers, ['isno_pilotage_energie']);
check('une energie porte un state_class', c.state_class, 'measurement');

// les valeurs sont publiees et RETENUES : c est ce qui fait la persistance
r=run({valeurs:{conso_jour_moyenne:12.36, facteur_prevision:0.9}});
check('2 valeurs publiees', r.length, 2);
check('sur le bon sujet', r[0].topic, 'isno/energie/conso_jour_moyenne');
check('la valeur est retenue', r[0].retain, true);
check('arrondie a 3 decimales', r[0].payload, '12.36');

// ⚠️ une valeur absente n est PAS publiee : « unknown » dans HA se confondrait
// avec une panne du GX, alors que c est simplement un calcul pas encore possible
check('null -> rien publie', run({valeurs:{conso_jour_moyenne:null}}).length, 0);
check('undefined -> rien publie', run({valeurs:{facteur_prevision:undefined}}).length, 0);
check('texte -> rien publie', run({valeurs:{facteur_prevision:'beau'}}).length, 0);
// une cle inconnue est signalee, pas publiee en silence
check('cle inconnue -> rien publie', run({valeurs:{truc:1}}).length, 0);
// zero est une valeur legitime, elle doit passer
check('zero est publie', run({valeurs:{solaire_utile_debut:0}})[0].payload, '0');
// declaration et valeurs ensemble
check('declaration + valeurs', run({declare:true, valeurs:{facteur_prevision:0.9}}).length, 37);
// rien a faire
check('message vide -> rien', run({}).length, 0);
console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
