// Un prix perime ne vaut pas un prix.
//
// ⚠️ LE CAS QUI A PRODUIT CETTE REGLE, le 2026-10-15. L'API 3ERL est restee figee sur
// « 254,27 @ 10h30 » pendant quatre heures et demie. Son fichier n'a pas ete reecrit
// depuis 10h33, verifie par l'en-tete `last-modified`. Nos appels, eux, passaient : la
// Source avait lu une minute avant, et le garde reessayait chaque minute comme 3ERL le
// demande.
//
// Pendant ce temps RTE publiait normalement, verifie : les prix spot etaient
// disponibles jusqu'a 13h45 et s'etaient effondres de 230 a 68 EUR/MWh entre 9h et 14h.
// Nous avons donc vendu 1,387 kWh en croyant toucher 254.
//
// ⚠️ Et leur propre garde-fou ne s'est pas declenche : `rte_indispo_depuis` valait
// `null` et `Bridage` valait 0, alors que leur documentation promet un bridage apres
// une heure d'indisponibilite. Leur detection surveille RTE, pas leur publication.
//
// Un prix de quatre heures n'est pas une information, c'est un souvenir. Le code sait
// deja refuser un prix absent, « prix inconnu », et c'est le refus sur. Il doit traiter
// un prix perime de la meme facon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// ⚠️ LA MEME CONCATENATION QUE LE BUILD. `tariff_grid.js` est colle devant la regle,
// parce que Node-RED n'offre aucun `import` dans un noeud function : voir build_dess.py.
const code = readFileSync('tariff_grid.js', 'utf8') + '\n'
           + readFileSync('dess_consignes.js', 'utf8');
// ⚠️ LA GRILLE REELLE, et non un tarif recopie ici. Ce harnais portait TARIF_HH a 0,035
// quand le flux deploye porte 0,03674 : il eprouvait un seuil de vente que la production
// n'applique plus.
const CLEFS_TARIFS = ['TARIF_HP', 'TARIF_HC', 'TARIF_HH'];
const GRILLES = JSON.stringify(
    JSON.parse(readFileSync('tarifs.json', 'utf8')).grilles
        .map(g => Object.assign({ effet: g.effet },
             ...CLEFS_TARIFS.map(c => ({ [c]: g[c] })))));
const ENV = {
    CAPA_UTILE_KWH: 10.13, P_CHARGE_MAX_KW: 5.0, RENDEMENT_FENETRE: 0.75,
    FENETRE_DEBUT_H: 15, FENETRE_FIN_H: 17, FIN_HEURES_CREUSES_H: 6,
    TARIFS_GRILLES: GRILLES, PART_PRODUCTEUR: 0.70, SOC_PLEINE_PCT: 100,
    PORTAL_ID: 'x', PREP_PEREMPTION_MIN: 45,
};

/** Joue la consigne avec un prix d'un age donne. */
const jouer = (ageMin, extra = {}) => {
    const msg = Object.assign({
        prep: 254.27, bridage: 0, degrade: null, rteDown: null, bridageLongTerme: 0,
        soc: 36, plageNom: 'matin', prepAgeCreneauMin: ageMin,
        prepHeureUpdate: '15/10/2026 10:30',
        // ⚠️ LA DATE EST EXPLICITE, elle ne se lit plus a l'horloge. La regle choisit sa
        // grille de tarifs sur la date du tick : sans `now`, ce harnais eprouverait la
        // grille du jour ou on le lance, donc une autre a partir du 1er decembre 2026.
        // C'est le defaut corrige le 2026-10-18 dans test-decide.js, ou un essai lisait
        // l'heure courante et etait rouge trois heures sur vingt-quatre.
        now: '2026-10-15T10:30:00+02:00',
    }, extra);
    const G = { minimumSocFromGx: 20 };
    const ctx = { msg, env: { get: (k) => ENV[k] },
        global: { get: (k) => G[k], set: (k, v) => { G[k] = v; } },
        flow: { get() {}, set() {} }, node: { warn() {}, status() {} },
        Date, Number, String, Math, Object, JSON, RegExp };
    vm.createContext(ctx);
    vm.runInContext(`(function(){${code}})()`, ctx);
    return msg;
};

test('un prix frais ouvre la vente', () => {
    const m = jouer(8);
    assert.equal(m.filet.curtail, false, `le filet bride a tort : ${m.filet.raison}`);
});

test('un prix d un creneau ou deux passe encore', () => {
    for (const age of [16, 31, 44]) {
        const m = jouer(age);
        assert.equal(m.filet.curtail, false,
            `a ${age} min le prix est encore bon : ${m.filet.raison}`);
    }
});

test('LE CAS DU JOUR : un prix de quatre heures BRIDE', () => {
    const m = jouer(264);
    assert.equal(m.filet.curtail, true,
        'un prix de 264 minutes doit brider, meme a 254 EUR/MWh');
    assert.match(String(m.filet.raison), /perim/i,
        `la raison doit nommer la peremption, et non « ${m.filet.raison} »`);
});

test('le seuil de peremption est DECLARE, pas ecrit dans le code', () => {
    // ⚠️ Avec une peremption a 500 min, le meme prix de 264 min doit passer.
    const ENV2 = Object.assign({}, ENV, { PREP_PEREMPTION_MIN: 500 });
    const msg = { prep: 254.27, bridage: 0, degrade: null, rteDown: null,
                  bridageLongTerme: 0, soc: 36, plageNom: 'matin',
                  prepAgeCreneauMin: 264, prepHeureUpdate: '15/10/2026 10:30' };
    const G = { minimumSocFromGx: 20 };
    const ctx = { msg, env: { get: (k) => ENV2[k] },
        global: { get: (k) => G[k], set: (k, v) => { G[k] = v; } },
        flow: { get() {}, set() {} }, node: { warn() {}, status() {} },
        Date, Number, String, Math, Object, JSON, RegExp };
    vm.createContext(ctx);
    vm.runInContext(`(function(){${code}})()`, ctx);
    assert.equal(msg.filet.curtail, false,
        'le seuil doit venir de l onglet, pas d une valeur ecrite dans le code');
});

test('un age inconnu ne bride PAS tout seul', () => {
    // ⚠️ Sans age calculable, on ne doit pas inventer une peremption : les autres
    // garde-fous suffisent, et brider sur une absence d'information qu'on vient
    // d'ajouter casserait le fonctionnement pour rien.
    const m = jouer(null);
    assert.equal(m.filet.curtail, false, `${m.filet.raison}`);
});

test('la peremption ne masque pas une interdiction plus grave', () => {
    // ⚠️ Un PREP negatif reste une interdiction, et c'est ELLE qu'il faut nommer :
    // la raison publiee sert a comprendre apres coup.
    const m = jouer(264, { prep: -12 });
    assert.equal(m.filet.curtail, true);
    assert.match(String(m.filet.raison), /negatif|COUTE/i,
        `le prix negatif doit primer sur la peremption, et non « ${m.filet.raison} »`);
});
