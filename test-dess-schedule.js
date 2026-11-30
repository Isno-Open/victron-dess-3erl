const fs = require('fs'); const vm = require('vm');
const run = (msg, envOver = {}) => {
    const envVars = Object.assign({ PORTAL_ID: '0123456789ab' }, envOver);
    const st = [];
    const ctx = { msg, env: { get: k => envVars[k] }, flow: { get(){}, set(){} },
        node: { status: s => st.push(s), warn: m => st.push({ _warn: String(m) }),
                error(){} },
        Date, Number, String, Math, Object, JSON };
    vm.createContext(ctx);
    const out = vm.runInContext('(function(){' + fs.readFileSync('dess_schedule.js','utf8') + '})()', ctx);
    return { out, st };
};
let n = 0, ko = 0;
// ⚠️ NaN N'EST PAS null, ET LE COMPARATEUR LES CONFONDAIT. `JSON.stringify(NaN)` rend la
// chaine 'null' : un essai qui attendait `null` passait donc au VERT sur un NaN. Dans ce
// projet les deux disent des choses opposees, `null` veut dire « on ne conclut pas » et
// NaN veut dire « un calcul est casse », donc c'etait precisement le faux vert qui cachait
// les pannes muettes. Releve le 2026-10-16 sur une mutation du plancher de SOC.
const siNaN = (v) => JSON.stringify(v, (k, x) =>
    (typeof x === 'number' && Number.isNaN(x)) ? '«NaN»' : x);
const check = (l, g, w) => { n++; const ok = siNaN(g)===siNaN(w);
    if (!ok) { ko++; console.log(`  ECHEC ${l}  attendu ${siNaN(w)}, obtenu ${siNaN(g)}`); }
    else console.log(`  ok    ${l}`); };

const NUIT = { first: 0, last: 11 };
const C = { soc: 55, strategy: 0, restrictions: 1, feedIn: 0 };
let r = run({ plage: NUIT, consigne: C, now: '2026-10-06T14:00:00+02:00' });

check('12 creneaux x 8 champs = 96 ecritures', r.out[0].length, 96);
check('le journal compte les ecritures', r.out[1][0].payload.ecritures, 96);

// ⚠️ UN CRENEAU VISE SA PROCHAINE OCCURRENCE, jamais une heure passee.
// Ecrit a 14h, le creneau 0 (minuit) appartient donc a DEMAIN.
const start0 = JSON.parse(r.out[0].find(m => /Schedule\/0\/Start$/.test(m.topic)).payload).value;
const minuitDemain = Math.floor(new Date('2026-10-07T00:00:00+02:00').getTime()/1000);
check('a 14h, le creneau 0 vise minuit DEMAIN', start0, minuitDemain);
// le creneau 11 commence 5h30 plus tard
const start11 = JSON.parse(r.out[0].find(m => /Schedule\/11\/Start$/.test(m.topic)).payload).value;
check('creneau 11 reste 5h30 apres le 0', start11 - start0, 11*1800);
check('duree de 1800 s', JSON.parse(r.out[0].find(m => /Schedule\/0\/Duration$/.test(m.topic)).payload).value, 1800);
// ⚠️ les deux champs portent la MEME valeur : la doc dit Soc, la mesure dit TargetSoc
check('le SOC vise part dans TargetSoc',
      JSON.parse(r.out[0].find(m => /Schedule\/0\/TargetSoc$/.test(m.topic)).payload).value, 55);
check('et aussi dans Soc, que la doc designe',
      JSON.parse(r.out[0].find(m => /Schedule\/0\/Soc$/.test(m.topic)).payload).value, 55);
// ils ne peuvent pas diverger : ils sortent du meme calcul
const paires = r.out[0].filter(m => /\/(Soc|TargetSoc)$/.test(m.topic))
                   .map(m => JSON.parse(m.payload).value);
check('aucune divergence possible entre les deux', new Set(paires).size, 1);
check('Restrictions 1 : batterie vers reseau interdit',
      JSON.parse(r.out[0].find(m => /Schedule\/0\/Restrictions$/.test(m.topic)).payload).value, 1);
check('le topic porte le portal', /^W\/0123456789ab\/settings\/0\/Settings\/DynamicEss\//.test(r.out[0][0].topic), true);

// les plages ne debordent pas des 48 creneaux
r = run({ plage: { first: 44, last: 60 }, consigne: C, now: '2026-10-06T14:00:00+02:00' });
check('une plage qui deborde est bornee a 47', r.out[0].length, 4*8);
// sans consigne, on refuse plutot que d ecrire n importe quoi
r = run({ plage: NUIT, now: '2026-10-06T14:00:00+02:00' });
check('sans consigne -> rien ecrit', r.out, null);
r = run({ consigne: C, now: '2026-10-06T14:00:00+02:00' });
check('sans plage -> rien ecrit', r.out, null);
// --- LE DEFAUT DU 2026-10-07 : des creneaux dates d'une nuit deja ecoulee ---
const aMinuit = run({ plage: {first:0,last:11}, consigne: C, now: '2026-10-07T00:05:00+02:00' });
const s0 = JSON.parse(aMinuit.out[0].find(m => /Schedule\/0\/Start$/.test(m.topic)).payload).value;
check('a 00h05, le creneau 0 est CELUI EN COURS',
      s0, Math.floor(new Date('2026-10-07T00:00:00+02:00').getTime()/1000));
// a 23h, l onglet nuit ecrit les creneaux de la nuit QUI VIENT, pas de celle passee
const a23h = run({ plage: {first:0,last:11}, consigne: C, now: '2026-10-06T23:00:00+02:00' });
const n0 = JSON.parse(a23h.out[0].find(m => /Schedule\/0\/Start$/.test(m.topic)).payload).value;
check('a 23h, le creneau 0 vise la nuit QUI VIENT',
      n0, Math.floor(new Date('2026-10-07T00:00:00+02:00').getTime()/1000));
check('  et pas celle qui est passee',
      n0 > Math.floor(new Date('2026-10-06T23:00:00+02:00').getTime()/1000), true);
// un creneau de l apres-midi, ecrit le matin, reste aujourd hui
const matin = run({ plage: {first:30,last:33}, consigne: C, now: '2026-10-07T10:00:00+02:00' });
const m30 = JSON.parse(matin.out[0].find(m => /Schedule\/30\/Start$/.test(m.topic)).payload).value;
check('a 10h, le creneau de 15h reste aujourd hui',
      m30, Math.floor(new Date('2026-10-07T15:00:00+02:00').getTime()/1000));
// AUCUN creneau ecrit ne doit etre entierement dans le passe
const tous = run({ plage: {first:0,last:47}, consigne: C, now: '2026-10-07T10:24:00+02:00' });
const now = Math.floor(new Date('2026-10-07T10:24:00+02:00').getTime()/1000);
const passes = tous.out[0].filter(m => /\/Start$/.test(m.topic))
                   .map(m => JSON.parse(m.payload).value)
                   .filter(t => t + 1800 <= now);
check('aucun creneau entierement passe', passes.length, 0);

// ⚠️ FASTCHARGE sur la fenetre : la jauge exige un courant stable pour qualifier
const sansFlag = run({ plage: NUIT, consigne: C, now: '2026-10-06T14:00:00+02:00' });
check('sans drapeau -> Flags a 0',
      JSON.parse(sansFlag.out[0].find(m => /Schedule\/0\/Flags$/.test(m.topic)).payload).value, 0);
const ff = run({ plage: {first:30,last:33},
                 consigne: {soc:100, strategy:0, restrictions:1, feedIn:0, flags:1},
                 now: '2026-10-07T14:00:00+02:00' });
check('FASTCHARGE transmis', JSON.parse(ff.out[0].find(m => /Schedule\/30\/Flags$/.test(m.topic)).payload).value, 1);
check('  sur tous les creneaux de la plage',
      ff.out[0].filter(m => /\/Flags$/.test(m.topic)).length, 4);


// --- LE CHANGEMENT D'HEURE --------------------------------------------------
// ⚠️ Question d'Olivier le 2026-10-14, onze jours avant : « comment tu vas gerer le
// decalage horaire des vacances d'automne ? »
//
// Le 2026-10-25, 3h00 locale redevient 2h00 : la journee fait VINGT-CINQ heures. Calculer
// un creneau par `minuit + i x 1800` le fait tomber une heure trop tot pour tout ce qui
// suit le changement. La fenetre Happy Heures aurait tourne de 14h a 16h : une heure
// d'achat au tarif plein et la vraie fenetre manquee, environ 1,38 EUR sur la journee.
//
// ⚠️ Ces essais n'ont de sens qu'en Europe/Paris : ils sont ignores ailleurs plutot que
// d'echouer pour une mauvaise raison.
const fuseau = Intl.DateTimeFormat().resolvedOptions().timeZone;
if (fuseau !== 'Europe/Paris') {
    console.log(`\n  (changement d'heure : essais ignores, fuseau ${fuseau})`);
} else {
    console.log('\n  le changement d heure :');
    const heureLocale = (ts) => new Date(ts * 1000).toLocaleTimeString('fr-FR',
        { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
    const startDe = (now, i) => {
        const o = run({ plage: {first:0,last:47}, consigne: C, now });
        const m = o.out[0].find(x => new RegExp(`Schedule/${i}/Start$`).test(x.topic));
        return JSON.parse(m.payload).value;
    };
    // le 25 octobre, apres le recul d'une heure
    check('25/10 : le creneau 30 tombe bien a 15h00', heureLocale(startDe('2026-10-25T12:00:00+01:00', 30)), '15:00');
    check('  et le 34 a 17h00', heureLocale(startDe('2026-10-25T12:00:00+01:00', 34)), '17:00');
    check('  et le 47 a 23h30', heureLocale(startDe('2026-10-25T12:00:00+01:00', 47)), '23:30');
    // la nuit qui suit, deja passee au nouveau fuseau
    check('  le creneau 12 a 06h00', heureLocale(startDe('2026-10-25T12:00:00+01:00', 12)), '06:00');
    // ⚠️ LE PASSAGE A L'HEURE D'ETE : 2h30 n'existe pas le 29 mars 2026
    check('29/03 : le creneau 30 reste a 15h00', heureLocale(startDe('2026-03-29T12:00:00+02:00', 30)), '15:00');
    check('  et le creneau 12 a 06h00', heureLocale(startDe('2026-03-29T12:00:00+02:00', 12)), '06:00');
    // un jour ordinaire ne change pas
    check('jour ordinaire : creneau 30 a 15h00', heureLocale(startDe('2026-10-14T12:00:00+02:00', 30)), '15:00');
    check('  creneau 0 a 00h00', heureLocale(startDe('2026-10-14T12:00:00+02:00', 0)), '00:00');
    // ⚠️ ET LA DUREE RESTE 1800 s : DESS l'impose, meme le jour ou l'horloge recule.
    const o = run({ plage: {first:0,last:47}, consigne: C, now: '2026-10-25T12:00:00+01:00' });
    const durees = new Set(o.out[0].filter(x => /\/Duration$/.test(x.topic))
                                   .map(x => JSON.parse(x.payload).value));
    check('toutes les durees valent 1800 s', [...durees], [1800]);
    // et aucun creneau ne se dedouble ni ne disparait
    const starts = o.out[0].filter(x => /\/Start$/.test(x.topic)).map(x => JSON.parse(x.payload).value);
    check('48 creneaux, tous distincts', new Set(starts).size, 48);
}

// --- INTERDIT A VIE : LA BATTERIE NE PART JAMAIS VERS LE RESEAU ---------------
//
// ⚠️ On n'eprouve pas la regle, on eprouve CE FICHIER : quelle que soit la consigne
// qu'on lui donne, y compris une consigne fautive, le bit batterie->reseau doit sortir
// pose sur les 48 creneaux. C'est la seule facon de rendre l'interdit permanent :
// ailleurs, c'est une discipline, ici c'est une garantie.
console.log('\n  interdit a vie : la batterie ne part jamais vers le reseau :');
const bitBatterie = (sortie) => sortie[0]
    .filter(m => /\/Restrictions$/.test(m.topic))
    .map(m => JSON.parse(m.payload).value);
const TOUT = { first: 0, last: 47 };
for (const [nom, demandees] of [['aucune restriction (0)', 0], ['reseau->batterie seul (2)', 2],
                                ['batterie->reseau (1)', 1], ['les deux (3)', 3],
                                ['absente', undefined], ['nulle', null],
                                ['illisible', 'oui'], ['negative', -1]]) {
    const o = run({ plage: TOUT, consigne: { soc: 50, strategy: 0, feedIn: 1,
                    restrictions: demandees }, now: '2026-10-15T20:00:00+02:00' });
    const vals = bitBatterie(o.out);
    check(`  consigne « ${nom} » -> les 48 creneaux interdisent la batterie`,
          vals.length === 48 && vals.every(v => (Number(v) & 1) === 1), true);
}
// ⚠️ ET LE VERROU DOIT PARLER quand il corrige : un verrou muet cache la regle fautive.
const corrige = run({ plage: TOUT, consigne: { soc: 50, strategy: 0, feedIn: 1,
                      restrictions: 0 }, now: '2026-10-15T20:00:00+02:00' });
check('  il previent quand il a du forcer',
      corrige.st.some(x => x._warn && /batterie vers le reseau/.test(x._warn)), true);
const dejaBon = run({ plage: TOUT, consigne: { soc: 50, strategy: 0, feedIn: 1,
                      restrictions: 1 }, now: '2026-10-15T20:00:00+02:00' });
check('  et il se tait quand la consigne etait deja juste',
      dejaBon.st.some(x => x._warn), false);
// ⚠️ le bit RESEAU->BATTERIE, lui, reste ce que la regle a decide : le verrou ne doit
// pas tout fermer, sinon il casserait la charge du matin.
const consigneMatin = run({ plage: TOUT, consigne: { soc: 50, strategy: 0, feedIn: 0,
                            restrictions: 3 }, now: '2026-10-15T20:00:00+02:00' });
check('  une consigne a 3 reste a 3', [...new Set(bitBatterie(consigneMatin.out))], [3]);
const fenetre = run({ plage: TOUT, consigne: { soc: 100, strategy: 0, feedIn: 1,
                      restrictions: 1 }, now: '2026-10-15T20:00:00+02:00' });
check('  une consigne a 1 reste a 1, le reseau peut charger',
      [...new Set(bitBatterie(fenetre.out))], [1]);

console.log(ko ? `\n  ${ko} ECHEC(S) sur ${n}` : `\n  TOUS LES TESTS PASSENT (${n})`);
// ⚠️ LE CODE DE SORTIE DOIT DIRE L'ECHEC, sinon un lanceur croit l'essai vert.
process.exit(ko ? 1 : 0);
