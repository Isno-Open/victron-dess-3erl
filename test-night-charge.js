const fs=require('fs'), vm=require('vm');
// ⚠️ PLUS DE `PLANCHER_SOC` ICI, ET C'EST LE POINT. Cette clef n'est declaree sur AUCUN
// onglet DESS depuis que le plancher est lu sur le GX. Le harnais la fournissait quand
// meme, donc il eprouvait un monde plus riche que le reel, et la regle passait au vert
// alors qu'elle ne pouvait plus jamais charger en production. Releve le 2026-10-16.
//
// ⚠️ REGLE GENERALE : un harnais ne doit rien offrir que la production n'offre. Le
// plancher arrive maintenant par le contexte, comme sur le GX.
const ENV={CAPA_UTILE_KWH:10.13,P_CHARGE_MAX_KW:5.0,P_CHARGEUR_RESEAU_KW:3.55,
  FENETRE_DEBUT_H:15,FENETRE_FIN_H:17};
const PLANCHER=20;   // ce que `minimumSocFromGx` vaut sur l'installation
const USE=12.36;   // moyenne mesuree, posee dans le contexte par daily_use.js
const run=(msg, forecast, envOver={}, use=USE, plancher=PLANCHER)=>{
  const E=Object.assign({},ENV,envOver);
  // ⚠️ meme objet pour flow et global : le code lit l'un ou l'autre selon la cle.
  // ⚠️ `null` DIT « ABSENT », pas « zero ». Passer `undefined` a `run` declenche la
  // valeur par defaut du parametre, donc le plancher revenait a 20 et les trois essais
  // du plancher manquant etaient rouges pour la mauvaise raison.
  const CTX={solarTomorrowKwh:forecast, dailyUseKwh:use,
             minimumSocFromGx: plancher === null ? undefined : plancher};
  const partage = {get:k=>CTX[k], set(){}};
  const ctx={msg, env:{get:k=>E[k]},
    flow: partage, global: partage,
    node:{status(){},warn(){}}, Date,Number,String,Math,Object,JSON};
  vm.createContext(ctx);
  return vm.runInContext('(function(){'+fs.readFileSync('night_charge.js','utf8')+'})()',ctx);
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

// LE CAS REEL DE DEMAIN : 5,84 kWh prevus, batterie a 100 %
check('demain, batterie pleine -> on ne charge pas', run({soc:100}, 5.84).charge, false);
// batterie basse et journee grise
check('batterie a 20 %, 5,84 kWh prevus -> toujours pas',  run({soc:20}, 5.84).charge, false);
check('  (deficit 6,5 kWh < les 7,1 de la fenetre)', run({soc:20}, 5.84).chargeDetail.deficitKwh, 6.5);
// plein hiver : tres peu de solaire
//
// ⚠️ CES ATTENTES ONT CHANGE DEUX FOIS, ET LA PREMIERE FOIS C'ETAIT POUR UNE FAUSSE
// RAISON. Le 15/10 elles ont ete recalculees sur une fenetre de 10,0 kWh, parce que
// `P_CHARGE_MAX_KW` venait de passer a 5,0. Mais ce parametre dit ce que la BATTERIE
// accepte, toutes sources confondues, et l'apport du RESEAU pendant la fenetre est celui
// du chargeur : 3,55 kW. Les essais ont donc suivi le code dans son erreur, ce qui est
// exactement ce qu'un essai ne doit pas faire.
//
// Le calcul, a la main, avec USE = 12,36 et CAPA_UTILE_KWH = 10,13 :
//   deficit    = 12,36 - 1,0             = 11,36
//   fenetre    = 3,55 x (17 - 15)        =  7,10   <- le chargeur, pas le pack
//   batterie   = (20 - 20) / 100 x 10,13 =  0
//   il manque  = 11,36 - 7,10 - 0        =  4,26  -> 4,3
//   cible      = 20 + 100 x 4,26 / 10,13 = 62,0   -> 62
check('hiver, 1 kWh prevu, batterie a 20 % -> ON CHARGE', run({soc:20}, 1.0).charge, true);
check('  il manque 4,3 kWh', run({soc:20}, 1.0).chargeDetail.shortfallKwh, 4.3);
check('  cible 62 %, pas 100', Math.round(run({soc:20}, 1.0).chargeTargetSoc), 62);
// aucun solaire du tout : deficit 12,36, il manque 5,26 -> cible 20 + 51,9 = 72
check('aucun solaire, batterie vide -> on charge', run({soc:20}, 0).charge, true);
check('  et plus haut', Math.round(run({soc:20}, 0).chargeTargetSoc), 72);
// la batterie deja chargee compte
check('hiver mais batterie a 70 % -> rien a faire', run({soc:70}, 1.0).charge, false);
// ⚠️ sans prevision, on ne charge pas : acheter sur une supposition est pire que rien
check('prevision absente -> on ne charge pas', run({soc:20}, undefined).charge, false);
check('prevision illisible -> on ne charge pas', run({soc:20}, 'nuageux').charge, false);
check('la raison le dit', /prevision absente/.test(run({soc:20}, null).chargeWhy), true);
// ⚠️ sans historique de consommation, on ne charge pas non plus
check('consommation pas mesuree -> on ne charge pas', run({soc:20}, 1.0, {}, null).charge, false);
check('  et la raison le dit', /pas encore mesuree/.test(run({soc:20}, 1.0, {}, null).chargeWhy), true);
check('consommation a zero -> on ne charge pas', run({soc:20}, 1.0, {}, 0).charge, false);
// la fenetre compte toujours pour ce qu'elle peut apporter
check('une fenetre plus longue evite de charger',
      run({soc:20}, 1.0, {FENETRE_FIN_H:19}).charge, false);
// ⚠️ LES DEUX ESSAIS QUI TIENNENT LA CORRECTION EN PLACE.
//
// Le premier est celui qui aurait du exister des le 14/10 : le plafond du PACK n'a plus
// rien a voir avec l'apport de la fenetre, donc le changer, meme absurdement, ne doit
// RIEN changer au resultat. Avec l'ancien code, ces deux lignes rougissent.
const pack_absurde = run({soc:20}, 1.0, {P_CHARGE_MAX_KW:1000});
check('le plafond du pack ne touche plus l apport de la fenetre',
      pack_absurde.chargeDetail.shortfallKwh, 4.3);
check('  ni la cible', Math.round(pack_absurde.chargeTargetSoc), 62);
// Le second dit l'inverse : le chargeur, lui, decide. A 5,0 kW on retrouve exactement le
// chiffre de l'ancien code, ce qui nomme l'erreur : il supposait un chargeur de 5 kW.
check('un chargeur de 5 kW rendrait l ancien chiffre',
      run({soc:20}, 1.0, {P_CHARGEUR_RESEAU_KW:5.0}).chargeDetail.shortfallKwh, 1.4);
// ⚠️ ET LA CLEF ABSENTE REFUSE, au lieu de ne jamais charger en silence.
const sans = run({soc:20}, 1.0, {P_CHARGEUR_RESEAU_KW:undefined});
check('chargeur non declare -> on ne charge pas', sans.charge, false);
check('  et la raison le nomme', /P_CHARGEUR_RESEAU_KW absent/.test(sans.chargeWhy), true);
check('  et l apport publie est vide, pas un nombre faux', sans.chargeDetail.windowKwh, null);
// ⚠️ ET LE PLANCHER ABSENT REFUSE AUSSI. C'est le defaut qui dormait : le plancher vient
// du GX, et sans lui la part deja en batterie ne se calcule pas. Avant correction, la
// regle rendait `charge` faux sans un mot, et plus jamais ne chargeait.
const sansPlancher = run({soc:20}, 1.0, {}, USE, null);
check('plancher du GX inconnu -> on ne charge pas', sansPlancher.charge, false);
check('  et la raison le nomme', /plancher du GX inconnu/.test(sansPlancher.chargeWhy), true);
check('  et le manque publie est vide', sansPlancher.chargeDetail.shortfallKwh, null);
// ⚠️ CE QUE CES ESSAIS NE DISENT TOUJOURS PAS. Les 7,1 kWh sont une borne HAUTE : le
// taper du BQ34Z100 fait tomber l'absorption a 2,74 kW passe 89 % et a 0,24 kW a 99 %,
// donc une fenetre qui part d'un pack deja haut apporte moins. La regle ne se declenche
// que sur un pack bas, cas ou le taper ne mord pas, et surestimer l'apport fait charger
// MOINS souvent la nuit : l'erreur restante penche du bon cote. A revoir avec la premiere
// charge nocturne reellement mesuree, pas avant.

// et on ne charge jamais plus que le manque
const r=run({soc:20}, 1.0);
check('on ne charge pas a 100 %', r.chargeTargetSoc < 100, true);
console.log(ko?`\n  ${ko} ECHEC(S) sur ${n}`:`\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
