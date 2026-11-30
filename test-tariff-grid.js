// Eprouve tariff_grid.js : le choix de la grille, et son INJECTION dans le flux.
//
// ⚠️ LES DATES SONT CONSTRUITES EN HEURE LOCALE, par `new Date(2026, 11, 1, 0, 30)` et
// non par une chaine ISO. Un tarif change a minuit CHEZ NOUS, et c'est precisement ce que
// la mutation 2 verifie : si le code lisait la date d'effet en UTC, la bascule du
// 1er decembre arriverait a 01h00 locale, donc un creneau de nuit entier decidrait encore
// avec les prix de novembre. Une chaine ISO sans fuseau explicite rendrait cet essai
// dependant du reglage de la machine, ce qui est exactement ce qu'on cherche a eprouver.
const fs = require('fs');
const vm = require('vm');

const SOURCE = fs.readFileSync('tariff_grid.js', 'utf8');

// La grille reelle, celle que le build injecte, lue dans tarifs.json.
const CLEFS = ['TARIF_HP', 'TARIF_HC', 'TARIF_HH'];
const declarees = JSON.parse(fs.readFileSync('tarifs.json', 'utf8')).grilles;
const grille = (quoi) => JSON.stringify(declarees
    .map(g => Object.assign({ effet: g.effet }, ...CLEFS.map(c => ({ [c]: g[c] }))))
    .map(g => (quoi ? quoi(g) : g)));

/** Joue `tariffsInForce` avec une grille donnee et une date donnee. */
const choisir = (grilles, quand) => {
    const ctx = { env: { get: k => (k === 'TARIFS_GRILLES' ? grilles : undefined) },
        Date, Number, String, Array, JSON, Object };
    vm.createContext(ctx);
    ctx.quand = quand;
    return vm.runInContext('(function(){' + SOURCE
        + '\nreturn tariffsInForce(env, quand);})()', ctx);
};

let n = 0, ko = 0;
const check = (l, g, w) => {
    n++;
    const egal = JSON.stringify(g) === JSON.stringify(w);
    if (!egal) { ko++; console.log(`  ECHEC ${l}  attendu ${JSON.stringify(w)}, obtenu ${JSON.stringify(g)}`); }
    else console.log(`  ok    ${l}`);
};

const LE = (a, m, j, h, mi) => new Date(a, m - 1, j, h, mi === undefined ? 0 : mi);

console.log('\n  la grille retenue est la plus recente deja en vigueur :');
check('le 20 octobre 2026 -> celle d aout',
      choisir(grille(), LE(2026, 10, 20, 12)).effet, '2026-08-01');
check('  et ses trois tarifs',
      CLEFS.map(c => choisir(grille(), LE(2026, 10, 20, 12))[c]),
      [0.24547, 0.19147, 0.03674]);
check('le 15 mars 2026 -> celle de fevrier',
      choisir(grille(), LE(2026, 3, 15, 9)).effet, '2026-02-01');
check('le 1er fevrier a 00h00 -> celle de fevrier, des la premiere seconde',
      choisir(grille(), LE(2026, 2, 1, 0, 0)).effet, '2026-02-01');

console.log('\n  la bascule tombe a minuit local, pas a 01h00 :');
check('le 30 novembre a 23h59 -> encore aout',
      choisir(grille(), LE(2026, 11, 30, 23, 59)).effet, '2026-08-01');
check('le 1er decembre a 00h00 -> decembre',
      choisir(grille(), LE(2026, 12, 1, 0, 0)).effet, '2026-12-01');
check('le 1er decembre a 00h30 -> decembre',
      choisir(grille(), LE(2026, 12, 1, 0, 30)).effet, '2026-12-01');
check('  heures pleines en hausse de 19,2 %',
      choisir(grille(), LE(2026, 12, 1, 0, 30)).TARIF_HP, 0.29252);
check('  heures creuses aussi',
      choisir(grille(), LE(2026, 12, 1, 0, 30)).TARIF_HC, 0.22819);
check('  Happy Heures inchangees',
      choisir(grille(), LE(2026, 12, 1, 0, 30)).TARIF_HH, 0.03674);

console.log('\n  l ordre du fichier ne decide rien :');
const AOUT = { effet: '2026-08-01', TARIF_HP: 0.24547, TARIF_HC: 0.19147, TARIF_HH: 0.03674 };
const DEC = { effet: '2026-12-01', TARIF_HP: 0.29252, TARIF_HC: 0.22819, TARIF_HH: 0.03674 };
const FEV = { effet: '2026-02-01', TARIF_HP: 0.24575, TARIF_HC: 0.19175, TARIF_HH: 0.03702 };
check('a l envers', choisir(JSON.stringify([DEC, AOUT, FEV]), LE(2026, 10, 20, 12)).effet,
      '2026-08-01');
check('melangees', choisir(JSON.stringify([AOUT, DEC, FEV]), LE(2026, 10, 20, 12)).effet,
      '2026-08-01');
check('une seule', choisir(JSON.stringify([AOUT]), LE(2026, 10, 20, 12)).effet, '2026-08-01');

// ⚠️ TOUS CES CAS RENDENT `null`, ET NON UN TARIF DEVINE. Les regles savent quoi faire
// d'un tarif absent : elles gelent, et elles le DISENT. Deviner un prix ferait acheter
// de l'electricite en silence, qui est le defaut le plus cher de ce projet.
console.log('\n  ce qui doit rendre null plutot que deviner :');
check('grille absente', choisir(undefined, LE(2026, 10, 20, 12)), null);
check('grille illisible', choisir('{pas du json', LE(2026, 10, 20, 12)), null);
check('grille vide', choisir('[]', LE(2026, 10, 20, 12)), null);
check('grille qui n est pas un tableau', choisir('{"effet":"2026-08-01"}',
      LE(2026, 10, 20, 12)), null);
check('un element qui n est pas un objet', choisir('[null]', LE(2026, 10, 20, 12)), null);
check('une date d effet absente',
      choisir(grille(g => { const c = Object.assign({}, g); delete c.effet; return c; }),
              LE(2026, 10, 20, 12)), null);
check('une date d effet illisible',
      choisir(grille(g => Object.assign({}, g, { effet: 'aout 2026' })),
              LE(2026, 10, 20, 12)), null);
// ⚠️ DEUX GRILLES LE MEME JOUR : le build les interdit, mais une grille collee a la main
// dans l'editeur Node-RED ne passe pas par lui. Choisir l'une des deux serait un prix
// tire au sort.
check('deux grilles le meme jour', choisir(JSON.stringify([AOUT, AOUT]),
      LE(2026, 10, 20, 12)), null);
check('  meme si le doublon est dans le FUTUR', choisir(JSON.stringify([AOUT, DEC, DEC]),
      LE(2026, 10, 20, 12)), null);
check('avant toute grille connue', choisir(grille(), LE(2026, 1, 15, 12)), null);
check('un tarif absent',
      choisir(grille(g => { const c = Object.assign({}, g); delete c.TARIF_HC; return c; }),
              LE(2026, 10, 20, 12)), null);
check('un tarif illisible',
      choisir(grille(g => Object.assign({}, g, { TARIF_HP: 'a revoir' })),
              LE(2026, 10, 20, 12)), null);
// ⚠️ `Number('')` VAUT 0, PAS NaN, et `Number(null)` vaut 0 aussi. C'est le piege releve
// le 2026-10-18 sur le cout d'usure : une propriete vide rendait « completer » gagnant a
// coup sur. Le test porte donc sur `> 0`, pas sur `Number.isFinite` seul.
check('un tarif a zero',
      choisir(grille(g => Object.assign({}, g, { TARIF_HC: 0 })), LE(2026, 10, 20, 12)), null);
check('un tarif en chaine vide',
      choisir(grille(g => Object.assign({}, g, { TARIF_HC: '' })), LE(2026, 10, 20, 12)), null);
check('un tarif a null',
      choisir(grille(g => Object.assign({}, g, { TARIF_HP: null })), LE(2026, 10, 20, 12)), null);
check('un tarif negatif',
      choisir(grille(g => Object.assign({}, g, { TARIF_HP: -0.2 })), LE(2026, 10, 20, 12)), null);
check('une date qui n est pas une Date', choisir(grille(), '2026-10-20'), null);
check('une Date invalide', choisir(grille(), new Date('n importe quoi')), null);

console.log('\n  L APPEL : le flux construit porte-t-il la grille et le choix ?');
const flux = JSON.parse(fs.readFileSync('flow-dess.json', 'utf8'));
const avecEnv = flux.filter(x => x.env);
check('des onglets portent des proprietes', avecEnv.length >= 4, true);
const lues = avecEnv.map(x => (x.env.find(e => e.name === 'TARIFS_GRILLES') || {}).value);
check('tous portent la grille, et la meme', new Set(lues).size === 1 && lues[0], grille());
// ⚠️ LES ANCIENNES CLEFS NE DOIVENT PLUS Y ETRE : deux sources pour un tarif, c'est la
// divergence qui attend. TARIF_HH est reste a 0,035 sur deux onglets quand six portaient
// 0,03674, et chaque onglet decidait sur SA copie.
const enDur = avecEnv.flatMap(x => x.env.map(e => e.name)).filter(nom => CLEFS.includes(nom));
check('aucun tarif n est encore injecte en dur', enDur, []);
// La regle doit porter la fonction de choix, sinon elle appellerait un nom inconnu.
const regles = flux.filter(x => String(x.func || '').includes("tariffsInForce(env,"));
check('des regles appellent le choix', regles.length >= 4, true);
check('et chacune en porte la definition',
      regles.every(x => x.func.includes('const tariffsInForce =')), true);

// ⚠️ MUTATIONS. Un essai qui ne peut pas rougir ne prouve rien. Les deux dernieres
// portent sur l'APPEL et non sur la regle : CLAUDE.md, « un controle que personne
// n'appelle ne protege rien, la mutation doit porter sur l'appel ».
const { execFileSync } = require('child_process');
const MUTATIONS = [
    ['tariff_grid.js', '1. une grille future s applique tout de suite',
     'if (effetAt <= when && effetAt > retenueAt) {', 'if (effetAt > retenueAt) {'],
    // ⚠️ CELLE-CI EST LA RAISON DU `T00:00:00`. Sans l'heure explicite, la date d'effet
    // est lue en UTC : la bascule du 1er decembre tomberait a 01h00 locale.
    ['tariff_grid.js', '2. la date d effet est lue en UTC et non en local',
     "Date.parse(String(g.effet) + 'T00:00:00')", 'Date.parse(String(g.effet))'],
    ['tariff_grid.js', '3. un tarif nul ou negatif passe',
     'if (!Number.isFinite(v) || v <= 0) return null;',
     'if (!Number.isFinite(v)) return null;'],
    ['tariff_grid.js', '4. on retombe sur la plus ancienne grille',
     'if (retenue === null) return null;', 'if (retenue === null) { retenue = grilles[0]; }'],
    ['tariff_grid.js', '5. deux grilles le meme jour ne genent plus',
     'if (vues[effetAt]) return null;', ''],
    // ⚠️ LA MUTATION QUI ETAIT A CETTE PLACE ETAIT EQUIVALENTE, et c'est pourquoi elle
    // n'y est plus : remplacer le `return null` du catch par `grilles = []` repasse par
    // le refus du tableau vide, donc le comportement ne change pas d'un iota. Une
    // mutation equivalente n'est pas un trou de couverture, elle ne prouve rien, et la
    // garder au vert donnerait une assurance fausse.
    ['tariff_grid.js', '6. une date approximative passe pour une vraie Date',
     'const when = (quand instanceof Date) ? quand.getTime() : NaN;',
     'const when = new Date(quand).getTime();'],
    ['build_dess.py', '7. L APPEL : la definition n est plus collee devant la regle',
     'read_tarifs("dess_consignes.js")', 'read("dess_consignes.js")'],
    ['build_dess.py', '8. L APPEL : la grille n est plus injectee dans les onglets',
     '    ("TARIFS_GRILLES", TARIFS_GRILLES, "str"),\n', ''],
];

if (!process.argv.includes('--sans-mutations')) {
    console.log('\n  mutations : le harnais sait-il echouer ?');
    // ⚠️ LE BUILD ECRIT LE FLUX. Les mutations 7 et 8 le rejouent : on met les deux
    // fichiers produits de cote et on les remet, quoi qu'il arrive.
    const garde = {};
    for (const f of ['flow-dess.json']) garde[f] = fs.readFileSync(f, 'utf8');
    try {
        for (const [fichier, label, avant, apres] of MUTATIONS) {
            const original = fs.readFileSync(fichier, 'utf8');
            const parts = original.split(avant);
            n++;
            if (parts.length !== 2) {
                ko++;
                console.log(`  ECHEC ${label} : motif absent ou multiple (${parts.length - 1})`);
                continue;
            }
            fs.writeFileSync(fichier, parts.join(apres));
            let rouge = false;
            try {
                if (fichier === 'build_dess.py') {
                    try {
                        execFileSync('python3', ['build_dess.py'], { stdio: 'pipe' });
                    } catch (e) { rouge = true; }
                }
                if (!rouge) {
                    try {
                        execFileSync('node', [__filename, '--sans-mutations'], { stdio: 'pipe' });
                    } catch (e) { rouge = true; }
                }
            } finally {
                fs.writeFileSync(fichier, original);
            }
            if (rouge) console.log(`  ok    ${label} -> le harnais rougit`);
            else { ko++; console.log(`  ECHEC ${label} -> LE HARNAIS RESTE VERT, la mutation n est pas couverte`); }
        }
    } finally {
        execFileSync('python3', ['build_dess.py'], { stdio: 'pipe' });
        for (const [f, contenu] of Object.entries(garde)) {
            if (fs.readFileSync(f, 'utf8') !== contenu) {
                fs.writeFileSync(f, contenu);
                console.log(`  (flux remis en etat : ${f})`);
            }
        }
    }
}

console.log(ko ? `\n  ${ko} ECHEC(S) sur ${n}` : `\n  TOUS LES TESTS PASSENT (${n})`);
process.exit(ko ? 1 : 0);
