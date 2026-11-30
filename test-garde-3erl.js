// Le garde decide s'il faut appeler 3ERL. Il doit tenir les trois regles posees par
// Olivier, qui reprennent ce que 3ERL documente dans api_lisezmoi.json :
//
//   1. interroger a partir de la minute 5
//   2. si Heure_Update n'a pas change, reessayer chaque minute
//   3. puis se taire pendant 13 minutes
//
// ⚠️ La regle 3 n'est pas une duree, c'est une CONSEQUENCE : des qu'on a le prix du
// creneau courant, on se tait. Les 13 minutes en decoulent, elles ne se comptent pas.
// Compter une duree aurait rate le cas ou 3ERL publie en retard, mesure le 2026-10-14 :
// le creneau de 14h15 n'est apparu qu'a 14h20:14.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync('garde_3erl.js', 'utf8');

/** Joue le garde a une heure donnee, avec un etat de contexte donne. */
const jouer = (quand, etat) => {
    const msg = { now: quand };
    const ctx = {
        msg,
        global: { get: (k) => (k === 'prep3erl' ? etat : undefined), set() {} },
        env: { get() {} }, flow: { get() {}, set() {} },
        node: { status() {}, warn() {} },
        Date, Number, String, Math, Object, JSON,
    };
    vm.createContext(ctx);
    return vm.runInContext(`(function(){${code}})()`, ctx);
};

const T = (h, m) => new Date(`2026-10-14T${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:00+02:00`).toISOString();

test('sans aucun prix connu, on appelle', () => {
    assert.ok(jouer(T(15, 5), null), 'le garde doit laisser passer');
    assert.ok(jouer(T(15, 5), {}), 'un etat vide doit aussi laisser passer');
});

test('tant que Heure_Update est celui du creneau PRECEDENT, on reessaie chaque minute', () => {
    const vieux = { heureUpdate: '14/10/2026 14:45' };
    // le creneau courant est 15:00 des 15h00, donc toutes ces minutes doivent appeler
    for (const m of [5, 6, 9, 12, 17]) {
        assert.ok(jouer(T(15, m), vieux),
            `a 15h${m}, il manque le prix de 15:00 : il faut appeler`);
    }
});

test('des qu on a le prix du creneau courant, on se tait', () => {
    const bon = { heureUpdate: '14/10/2026 15:00' };
    for (const m of [5, 8, 14]) {
        assert.equal(jouer(T(15, m), bon), null,
            `a 15h${m}, le prix de 15:00 est connu : il ne faut PAS appeler`);
    }
});

test('au creneau suivant, le meme prix devient perime et on rappelle', () => {
    // a 15h20, le creneau courant est 15:15 : le prix de 15:00 ne suffit plus
    const r = jouer(T(15, 20), { heureUpdate: '14/10/2026 15:00' });
    assert.ok(r, 'il faut rappeler au creneau suivant');
    assert.equal(r.creneauVise, '14/10/2026 15:15');
});

test('le creneau vise est bien le quart d heure en cours', () => {
    const cas = [[15, 2, '15:00'], [15, 14, '15:00'], [15, 16, '15:15'],
                 [15, 44, '15:30'], [15, 59, '15:45'], [0, 3, '00:00']];
    for (const [h, m, attendu] of cas) {
        const r = jouer(T(h, m), null);
        assert.equal(r.creneauVise, `14/10/2026 ${attendu}`,
            `a ${h}h${m}, le creneau vise doit etre ${attendu}`);
    }
});

test('un retard de 3ERL est rattrape, cas mesure du 14/10 a 14h20', () => {
    // ⚠️ CAS REEL. A 14h15 le creneau a change, mais l'API n'a bascule qu'a 14h20:14.
    // Entre les deux, le garde doit laisser passer a CHAQUE minute.
    const avantBascule = { heureUpdate: '14/10/2026 14:00' };
    for (const m of [20, 21, 22, 23]) {
        assert.ok(jouer(T(14, m), avantBascule),
            `a 14h${m}, le prix de 14:15 manque encore : il faut reessayer`);
    }
    // et des que l'API a bascule, on se tait
    assert.equal(jouer(T(14, 24), { heureUpdate: '14/10/2026 14:15' }), null);
});
