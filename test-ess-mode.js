// La bascule entre « batteries chargees » et DESS.
//
// ⚠️ LE PIRE CAS EST L'OUBLI DE REVENIR. « Keep batteries charged » achete au reseau
// sans regarder le prix. Oublie apres 17h, il acheterait a 0,1998 puis 0,2448, contre
// 0,035 dans la fenetre. Ces essais verifient donc surtout le RETOUR, pas l'aller.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync('ess_mode.js', 'utf8');
const ENV = { SOC_PLEINE_PCT: 95, FENETRE_DEBUT_H: 15, FENETRE_FIN_H: 17,
              PORTAL_ID: '0123456789ab' };

/** Joue la brique a une heure et un SOC donnes, avec le pilote precedent connu. */
const jouer = (h, min, soc, precedent = null, envOver = {}) => {
    const e = Object.assign({}, ENV, envOver);
    const G = { essPiloteCourant: precedent };
    const msg = { soc, now: new Date(`2026-10-14T${String(h).padStart(2,'0')}:${String(min).padStart(2,'0')}:00+02:00`).toISOString() };
    const ctx = { msg, env: { get: (k) => e[k] },
        global: { get: (k) => G[k], set: (k, v) => { G[k] = v; } },
        flow: { get() {}, set() {} }, node: { status() {}, warn() {} },
        Date, Number, String, Math, Object, JSON };
    vm.createContext(ctx);
    const out = vm.runInContext(`(function(){${code}})()`, ctx);
    return { msg, ecritures: out[0], journal: out[1][0].payload };
};

/** Rend la valeur ecrite pour un chemin donne, ou undefined. */
const valeurEcrite = (ecritures, fragment) => {
    if (!ecritures) return undefined;
    const e = ecritures.find((x) => x.topic.includes(fragment));
    return e ? JSON.parse(e.payload).value : undefined;
};

test('dans la fenetre, batterie non pleine : on force la charge au reseau', () => {
    const r = jouer(15, 30, 79, 'dess');
    assert.equal(r.msg.essPilote, 'ess_charge');
    assert.equal(valeurEcrite(r.ecritures, 'DynamicEss/Mode'), 0, 'DESS doit etre arrete');
    assert.equal(valeurEcrite(r.ecritures, 'BatteryLife/State'), 9, 'batteries chargees');
});

test('LE RETOUR : des que la batterie est pleine, DESS reprend', () => {
    const r = jouer(16, 0, 95, 'ess_charge');
    assert.equal(r.msg.essPilote, 'dess');
    assert.equal(valeurEcrite(r.ecritures, 'DynamicEss/Mode'), 4, 'DESS doit reprendre');
    assert.equal(valeurEcrite(r.ecritures, 'BatteryLife/State'), 2);
});

test('LE RETOUR : des la fin de la fenetre, DESS reprend meme batterie vide', () => {
    const r = jouer(17, 0, 40, 'ess_charge');
    assert.equal(r.msg.essPilote, 'dess',
        'a 17h00 pile la fenetre est finie : on ne doit plus acheter au reseau');
    assert.equal(valeurEcrite(r.ecritures, 'DynamicEss/Mode'), 4);
});

test('hors fenetre, on ne force JAMAIS la charge', () => {
    for (const [h, m] of [[0, 0], [6, 30], [14, 59], [17, 1], [20, 0], [23, 30]]) {
        const r = jouer(h, m, 30, 'dess');
        assert.equal(r.msg.essPilote, 'dess',
            `a ${h}h${m}, batterie a 30 %, il ne faut pas acheter au reseau`);
    }
});

test('un parametre manquant rend la main a DESS, pas l inverse', () => {
    for (const manquant of ['SOC_PLEINE_PCT', 'FENETRE_DEBUT_H', 'FENETRE_FIN_H']) {
        const r = jouer(15, 30, 50, 'ess_charge', { [manquant]: undefined });
        assert.equal(r.msg.essPilote, 'dess',
            `sans ${manquant}, le refus sur est de rendre la main a DESS`);
    }
});

test('un SOC inconnu ne force pas la charge', () => {
    for (const soc of [null, undefined, '', 'abc', NaN]) {
        const r = jouer(15, 30, soc, 'dess');
        assert.equal(r.msg.essPilote, 'dess', `SOC ${JSON.stringify(soc)} : on ne force pas`);
    }
});

test('sans changement de pilote, on n ecrit RIEN', () => {
    // ⚠️ Reecrire le meme mode a chaque tick relancerait la planification de DESS,
    // qui est justement ce qui a ecrase nos creneaux le 2026-10-14.
    const r = jouer(15, 30, 79, 'ess_charge');
    assert.equal(r.ecritures, null, 'aucune ecriture si le pilote ne change pas');
    assert.equal(r.journal.change, false);
});

test('les ecritures partent dans le bon ordre au retour', () => {
    // ⚠️ On remet BatteryLife AVANT de rendre la main a DESS : l'inverse laisserait
    // une fenetre ou DESS pilote pendant que « batteries chargees » achete encore.
    const r = jouer(17, 0, 60, 'ess_charge');
    assert.ok(r.ecritures[0].topic.includes('BatteryLife/State'));
    assert.ok(r.ecritures[1].topic.includes('DynamicEss/Mode'));
});
