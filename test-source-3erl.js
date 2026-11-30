// L'appel a 3ERL doit vivre a UN SEUL endroit.
//
// ⚠️ Le 2026-10-14, cinq onglets appelaient https://3erl.fr/api.json a cinq instants
// differents : les quatre DESS et le Comptage. Rien ne garantissait qu'ils voient le
// meme prix, et douze sujets MQTT etaient publies par les quatre, le dernier ecrivant
// gagnant. `prepCourant`, qui sert a valoriser la vente en euros, etait ecrit par les
// quatre sans aucun garde.
//
// Un seul onglet appelle donc l'API et POSE le resultat dans le contexte. Les autres
// le lisent. C'est la regle « une configuration, un seul fichier » appliquee a une
// source : un proprietaire, des consommateurs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const flow = () => JSON.parse(readFileSync('flow-dess.json', 'utf8'));
const onglets = () => {
    const f = flow();
    const tabs = Object.fromEntries(
        f.filter((n) => n.type === 'tab').map((n) => [n.id, n.label]));
    return { f, tabs };
};

test('un seul noeud appelle 3erl.fr dans le flux engendre', () => {
    const { f, tabs } = onglets();
    const appels = f.filter(
        (n) => n.type === 'http request' && String(n.url || '').includes('3erl.fr'));
    const ou = appels.map((n) => tabs[n.z] || n.z);
    assert.equal(
        appels.length, 1,
        `${appels.length} appels a 3erl.fr, dans : ${ou.join(', ')}. Il en faut UN.`);
});

test('aucun onglet DESS de plage n appelle 3erl.fr', () => {
    const { f, tabs } = onglets();
    for (const n of f) {
        if (n.type !== 'http request') continue;
        if (!String(n.url || '').includes('3erl.fr')) continue;
        const lab = tabs[n.z] || '';
        assert.ok(
            !/^DESS (nuit|matin|fenetre|soir)$/.test(lab),
            `l'onglet « ${lab} » appelle encore 3erl.fr`);
    }
});

test('la source pose le prix dans le contexte global', () => {
    const { f } = flow() && onglets();
    const pose = f.some((n) => {
        const s = JSON.stringify(n);
        return s.includes('prep3erl') && (s.includes('global.set') || s.includes('"pt": "global"'));
    });
    assert.ok(pose, 'aucun noeud ne pose « prep3erl » dans le contexte global');
});

test('les onglets de plage lisent le prix du contexte', () => {
    const { f, tabs } = onglets();
    const plages = ['DESS nuit', 'DESS matin', 'DESS fenetre', 'DESS soir'];
    for (const p of plages) {
        const tid = Object.keys(tabs).find((k) => tabs[k] === p);
        assert.ok(tid, `onglet « ${p} » introuvable`);
        const lit = f.some((n) => n.z === tid && JSON.stringify(n).includes('prep3erl'));
        assert.ok(lit, `l'onglet « ${p} » ne lit pas « prep3erl » dans le contexte`);
    }
});
