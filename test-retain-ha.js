// Tout ce qui part vers Home Assistant doit etre RETENU.
//
// ⚠️ POURQUOI. Le « retain » de MQTT est la persistance de ce flux : le courtier garde
// la derniere valeur et la renvoie a qui s'abonne. Node-RED se reabonne a ses propres
// sujets au demarrage et retrouve son etat ; sans cela, un redemarrage du GX efface
// l'historique de consommation, le biais de prevision et la fenetre solaire, et plus
// aucune decision ne se prend pendant une a deux semaines.
//
// ⚠️ LE DEFAUT QUI A PRODUIT CET ESSAI, le 2026-10-14. Le noeud « vers HA » de l'onglet
// Source 3ERL portait `retain: "false"`, alors que celui des plages portait
// `retain: "true"`. HA affichait donc la bonne valeur en direct, mais le message retenu
// sur le courtier restait fige sur une valeur ancienne : au redemarrage, on aurait relu
// un PREP de 119,47 alors qu'il valait 207,77.
//
// Le piege est qu'on ne le voit PAS en regardant HA : il faut lire le courtier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const flow = () => JSON.parse(readFileSync('flow-dess.json', 'utf8'));

test('chaque sortie vers HA est retenue', () => {
    const f = flow();
    const brokers = Object.fromEntries(
        f.filter((n) => n.type === 'mqtt-broker').map((n) => [n.id, n.name]));
    let vus = 0;
    for (const n of f) {
        if (n.type !== 'mqtt out') continue;
        if (!/HA|Mosquitto/i.test(String(n.name) + String(brokers[n.broker] || ''))) continue;
        vus += 1;
        assert.equal(String(n.retain), 'true',
            `le noeud « ${n.name} » publie vers HA sans retain : l'etat serait perdu au redemarrage`);
    }
    assert.ok(vus > 0, 'aucune sortie vers HA trouvee : l essai ne verifie rien');
});

test('la sortie vers le GX n est PAS retenue', () => {
    // ⚠️ L'INVERSE POUR LE GX : une ecriture de creneau est un ORDRE, pas un etat. La
    // retenir ferait rejouer un vieux planning a chaque reconnexion du courtier.
    const f = flow();
    const brokers = Object.fromEntries(
        f.filter((n) => n.type === 'mqtt-broker').map((n) => [n.id, n.name]));
    for (const n of f) {
        if (n.type !== 'mqtt out') continue;
        if (!/GX/i.test(String(n.name) + String(brokers[n.broker] || ''))) continue;
        assert.equal(String(n.retain), 'false',
            `le noeud « ${n.name} » retient ses ecritures vers le GX`);
    }
});
