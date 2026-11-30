// Rejoue l'onglet « DESS fenetre » du flux DEPLOYE, avec les donnees reelles de
// l'apres-midi, et CAPTURE ce qui serait ecrit.
//
// ⚠️ AUCUN BROKER DANS CE MONTAGE. Les noeuds `mqtt out` ne sont pas instancies : on
// collecte les messages qui leur seraient envoyes. Rien ne peut partir vers le GX.
//
// ⚠️ ET ON LIT LE FLUX DEPLOYE, pas les fichiers sources. C'est le seul moyen de voir
// une divergence entre ce qui est versionne et ce qui tourne. Le 2026-10-14, un
// deploiement avait efface l'environnement des quatre onglets sans que rien ne le dise.
const fs = require('fs'), vm = require('vm');
const S = '/tmp/claude-1000/-home-olivier/8551bd81-1757-4703-b83f-2d287e4fe27e/scratchpad/';
const F = JSON.parse(fs.readFileSync(S + 'flows-plat.json', 'utf8'));
const BOUCHON = JSON.parse(fs.readFileSync(S + 'bouchon.json', 'utf8'));

const tab = F.find(n => n.type === 'tab' && /fenetre/.test(n.label || ''));
const noeuds = F.filter(n => n.z === tab.id);
const parId = {}; noeuds.forEach(n => { parId[n.id] = n; });
const fn = nom => noeuds.find(n => n.type === 'function' && (n.name || '') === nom);
// --local : on substitue le code LOCAL a celui du flux deploye, pour comparer.
const LOCAL = process.argv.includes('--local');
const code = (noeud, fichier) => LOCAL && fichier && fs.existsSync(fichier)
    ? fs.readFileSync(fichier, 'utf8') : noeud.func;

// L'environnement declare sur l'onglet, tel qu'il est deploye.
const ENV = {};
(tab.env || []).forEach(e => {
    ENV[e.name] = e.type === 'num' ? Number(e.value)
        : e.type === 'json' ? JSON.parse(e.value) : e.value;
});
if (LOCAL && !ENV.PALIERS_CHARGE) {
    // ⚠️ PAS ENCORE DECLARE DANS L'ONGLET : on le fournit ici, et le cablage devra
    // l'ajouter. Valeurs validees par Olivier le 2026-10-15.
    ENV.PALIERS_CHARGE = process.env.PALIERS === 'mesures'
        ? [{ jusquA: 89, kw: 4.59 }, { jusquA: 99, kw: 2.74 }, { jusquA: 100, kw: 0.24 }]
        : [{ jusquA: 85, kw: 5.0 }, { jusquA: 95, kw: 3.5 }, { jusquA: 100, kw: 1.0 }];
}
if (LOCAL && ENV.ABSORPTION_NEGLIGEABLE_KW === undefined) ENV.ABSORPTION_NEGLIGEABLE_KW = 0.5;
console.log(`  environnement de l'onglet : ${Object.keys(ENV).length} parametres`);

// Le contexte global, bouchonne avec les valeurs du jour.
const CTX = {
    minimumSocFromGx: 20,
    hourlyUseKwh: {}, hourlyForecastByDay: {}, hourlyForecastDay: '2026-10-15',
    windowGainPoints: 65, bmsAcceptedKw: 5.12, bmsFullChargeRequest: false,
    bmsBalancing: false, sunriseHoursFromHa: 8.17,
    prep3erl: null, prepCourant: null,
};
[0.533,0.474,0.416,0.404,0.401,0.362,0.385,0.410,0.456,0.485,0.421,0.466,0.612,
 0.692,0.504,0.435,0.560,0.605,0.627,0.630,0.773,0.702,0.670,0.613]
    .forEach((v, h) => { CTX.hourlyUseKwh[String(h)] = v; });

let INSTANT = null;
class DateFigee extends Date {
    constructor(...a) { if (a.length === 0) super(INSTANT); else super(...a); }
    static now() { return new Date(INSTANT).getTime(); }
}
const executer = (noeud, msg) => {
    const sorties = [];
    const partage = { get: k => CTX[k], set: (k, v) => { CTX[k] = v; } };
    const ctx = {
        msg: msg, env: { get: k => ENV[k] },
        flow: partage, global: partage,
        node: { status() {}, warn(m) { sorties.push({ _warn: m }); },
                error(m) { sorties.push({ _error: m }); }, send() {} },
        Date: INSTANT ? DateFigee : Date,
        Number, String, Math, Object, JSON, Array, Boolean, isNaN, parseFloat, parseInt,
    };
    vm.createContext(ctx);
    return vm.runInContext('(function(){' + (noeud._code || noeud.func) + '})()', ctx);
};

// Le `change` du milieu : il pose simplement plageNom.
const poserPlage = msg => { msg.plageNom = 'fenetre'; return msg; };

console.log('  ');
console.log(`  source du code : ${LOCAL ? 'LOCAL (trajectoire)' : 'DEPLOYE (100 % strict)'}`);
console.log('  heure   soc   prep    vente   cible  raison');
console.log('  ' + '-'.repeat(86));
for (const pt of BOUCHON) {
    const [hh, mm] = pt.heure.split(':').map(Number);
    const now = `2026-10-15T${pt.heure}:00+02:00`;
    // ⚠️ LE PRIX ARRIVE PAR LE CONTEXTE, pose par l'onglet « Source 3ERL ». On le
    // bouchonne comme la source l'aurait fait, avec le PREP releve a cette minute.
    CTX.prep3erl = { prep: Number(pt.prep), bridage: 0, rteDown: null,
                     degrade: 'Non', bridageLongTerme: 0,
                     heureUpdate: '15/10/2026 ' + pt.heure };
    CTX.prepCourant = CTX.prep3erl;

    INSTANT = now;
    // Le solaire et la maison du moment : c'est leur difference que la regle compare au
    // palier d'absorption.
    let msg = { now: now, soc: Number(pt.soc), payload: {},
                solarW: Number(pt.pv), houseW: Number(pt.maison) };
    try {
        msg = executer(fn("lire le prix pose par la source"), msg) || msg;
        if (Array.isArray(msg)) msg = msg[0];
        if (!msg) { console.log(`  ${pt.heure}   (le noeud de prix a arrete le message)`); continue; }
        msg.now = now; msg.soc = Number(pt.soc);
        msg.solarW = Number(pt.pv); msg.houseW = Number(pt.maison);
        msg = poserPlage(msg);
        // ⚠️ L'ESTIMATION TOURNE AVANT LA CONSIGNE, comme elle le fera dans le flux.
        if (LOCAL) {
            const wf = { _code: fs.readFileSync('window_fill.js', 'utf8') };
            // bmsAcceptedKw : lu en global par window_fill.js, CTX le porte deja.
            CTX.acLimitAFromGx = 25;
            CTX.gridVoltageFromGx = Number(pt.tension) || 237;
            CTX.chargeLimitAFromGx = 100;
            CTX.batteryVoltageFromGx = 52.24;
            msg = executer(wf, msg) || msg;
            if (Array.isArray(msg)) msg = msg[0];
        }
        const nConsigne = fn("calculer la consigne");
        msg = executer(LOCAL ? { _code: fs.readFileSync('dess_consignes.js', 'utf8') } : nConsigne, msg) || msg;
        if (Array.isArray(msg)) msg = msg[0];
        if (!msg) { console.log(`  ${pt.heure}   (la consigne a arrete le message)`); continue; }
        const c = msg.consigne || {};
        const vente = c.feedIn === 1 ? 'OUI' : 'non';
        console.log(`  ${pt.heure}  ${String(pt.soc).padStart(5)}  ${String(pt.prep).padStart(6)}`
            + `   ${vente.padEnd(5)}  ${String(c.soc).padStart(5)}  ${(msg.pourquoi || '').slice(0, 30)}  | ${((msg.filet||{}).raison || '').slice(0, 34)}`);
    } catch (e) {
        console.log(`  ${pt.heure}   ERREUR ${e.message.slice(0, 60)}`);
    }
}
