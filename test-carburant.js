// Le prix du carburant a la station, releve sur le flux officiel.
//
// ⚠️ CE QUE CE PRIX DECIDE. Un kWh mis dans la voiture vaut l'essence qu'il evite :
// entre 0,64 et 0,96 EUR selon l'autonomie reelle, contre 0,175 vendu a 3ERL au bon
// prix. C'est la destination la plus rentable de toutes, et de loin. Se tromper de
// prix, c'est se tromper sur tout l'arbitrage.
//
// ⚠️ ET POURQUOI LA STATION, PAS LA MOYENNE. Releve le 2026-10-15, les cinq stations de
// la commune de l auteur allaient de 1,990 a 2,279 EUR le litre d'E10 : 15 % d'ecart, soit davantage
// que la marge qu'on cherche a mesurer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync('carburant.js', 'utf8');

const jouer = (payload, envOver = {}) => {
    const ENV = Object.assign({ CARBURANT_VOITURE: 'e10' }, envOver);
    const G = {};
    const msg = { payload };
    const ctx = { msg, env: { get: (k) => ENV[k] },
        global: { get: (k) => G[k], set: (k, v) => { G[k] = v; } },
        flow: { get() {}, set() {} }, node: { status() {}, warn() {} },
        Date, Number, String, Math, Object, JSON, Array };
    vm.createContext(ctx);
    const out = vm.runInContext(`(function(){${code}})()`, ctx);
    return { out, pose: G.carburant };
};

/** La reponse telle que l'API officielle la rend, relevee le 2026-10-15. */
const REPONSE = { results: [{
    id: '00000001', adresse: '1 avenue de la Gare', cp: '00000',
    ville: 'Ville-Exemple', e10_prix: 2.184, e10_maj: '2026-10-14T08:18:01',
    gazole_prix: 2.406, gazole_maj: '2026-10-14T08:18:01',
    sp98_prix: 2.298, sp98_maj: '2026-10-14T08:18:01',
}] };

test('le prix de la station est pose', () => {
    const { out, pose } = jouer(REPONSE);
    assert.ok(out, 'le message doit passer');
    assert.equal(pose.prix, 2.184);
    assert.equal(pose.carburant, 'e10');
    assert.equal(pose.station, '00000001');
    assert.equal(pose.ville, 'Ville-Exemple');
});

test('le carburant est DECLARE, pas devine', () => {
    // ⚠️ Une autre voiture roulerait au gazole : le changer ne doit pas toucher au code.
    const { pose } = jouer(REPONSE, { CARBURANT_VOITURE: 'gazole' });
    assert.equal(pose.prix, 2.406);
    assert.equal(pose.carburant, 'gazole');
});

test('l age du releve est calcule, pour savoir s il est frais', () => {
    const { pose } = jouer(REPONSE);
    assert.equal(typeof pose.ageHeures, 'number');
    assert.ok(pose.ageHeures > 0, 'un releve passe doit avoir un age positif');
});

test('une reponse vide ne remplace PAS ce qu on sait', () => {
    // ⚠️ Un prix de la veille vaut mieux qu'aucun prix : on rend null plutot que
    // d'ecraser le contexte par du vide.
    for (const vide of [null, undefined, {}, { results: [] }, 'oups']) {
        const { out, pose } = jouer(vide);
        assert.equal(out, null, `la reponse ${JSON.stringify(vide)} doit etre refusee`);
        assert.equal(pose, undefined, 'rien ne doit etre pose');
    }
});

test('un carburant absent de la station ne pose rien', () => {
    // ⚠️ La station de l exemple ne vend pas de SP95 : demander un carburant qu'elle
    // n'a pas ne doit pas poser un prix invente.
    const { out, pose } = jouer(REPONSE, { CARBURANT_VOITURE: 'sp95' });
    assert.equal(out, null);
    assert.equal(pose, undefined);
});
