// Les tarifs d'achat en vigueur A L'INSTANT OU LA REGLE TOURNE.
//
// ⚠️ CE FICHIER EST CONCATENE EN TETE DES REGLES QUI LISENT UN TARIF, par `build_dess.py`
// et par leurs harnais. Il n'est pas un noeud : c'est la seule facon de partager une
// definition entre deux fonctions Node-RED sans la recopier, et CLAUDE.md est net sur ce
// point, une definition en double est une divergence qui attend.
//
// ⚠️ POURQUOI UNE BASCULE, ET NON TROIS VALEURS. Jusqu'au 2026-10-20 les trois tarifs
// etaient injectes comme trois nombres figes dans les proprietes des onglets. Le courrier
// de renouvellement du 19 octobre annonce les heures pleines et creuses en hausse de
// 19,2 % au 1er decembre : avec trois nombres figes, il fallait se souvenir de
// reconstruire et de redeployer le flux ce jour-la, sinon le pilotage decidait tout
// decembre avec les prix de novembre. Personne ne garantit ce souvenir.
//
// Le flux porte donc la GRILLE ENTIERE, et la regle choisit a chaque tick. La bascule du
// 1er decembre se fera a minuit, sans redeploiement et sans que personne y pense.
//
// ⚠️ ET ELLE REND `null` PLUTOT QUE DE DEVINER. Une grille illisible, une date d'effet
// absente, deux grilles le meme jour, un tarif nul : chacun de ces cas rend `null`, et
// les regles savent deja quoi faire d'un tarif absent, elles retombent sur le gel par
// defaut en le DISANT. Deviner un prix ferait acheter de l'electricite en silence.

const TARIFF_KEYS = ['TARIF_HP', 'TARIF_HC', 'TARIF_HH'];

/**
 * Les trois tarifs applicables a `quand`, ou `null` si on ne peut pas conclure.
 * Rend aussi `effet`, la date de la grille retenue, pour que le message puisse la citer.
 */
const tariffsInForce = (env, quand) => {
    const when = (quand instanceof Date) ? quand.getTime() : NaN;
    if (!Number.isFinite(when)) return null;

    let grilles;
    try {
        grilles = JSON.parse(String(env.get('TARIFS_GRILLES')));
    } catch (e) {
        return null;
    }
    if (!Array.isArray(grilles) || grilles.length === 0) return null;

    let retenue = null;
    let retenueAt = -Infinity;
    const vues = {};
    for (let i = 0; i < grilles.length; i++) {
        const g = grilles[i];
        if (!g || typeof g !== 'object') return null;
        // ⚠️ MINUIT LOCAL, et non UTC : un tarif change a minuit chez nous. Sans l'heure
        // explicite, `Date.parse('2026-12-01')` serait lu en UTC, donc la bascule
        // arriverait a 01h00 locale en hiver.
        const effetAt = Date.parse(String(g.effet) + 'T00:00:00');
        if (!Number.isFinite(effetAt)) return null;
        // ⚠️ DEUX GRILLES LE MEME JOUR : on refuse, et on les compte TOUTES, pas
        // seulement celles qui sont deja en vigueur. Le build les interdit deja, mais une
        // grille collee a la main dans l'editeur Node-RED ne passe pas par lui, et
        // choisir silencieusement l'une des deux serait un prix tire au sort.
        if (vues[effetAt]) return null;
        vues[effetAt] = true;
        if (effetAt <= when && effetAt > retenueAt) {
            retenue = g;
            retenueAt = effetAt;
        }
    }
    // Aucune grille encore en vigueur : on ne retombe PAS sur la plus ancienne.
    if (retenue === null) return null;

    const sortie = { effet: String(retenue.effet) };
    for (let i = 0; i < TARIFF_KEYS.length; i++) {
        const clef = TARIFF_KEYS[i];
        // ⚠️ `Number('')` vaut 0 et non NaN, et `Number(null)` vaut 0 aussi : c'est le
        // piege releve le 2026-10-18 sur le cout d'usure, ou une propriete vide rendait
        // « completer la batterie » gagnant a coup sur. Le test porte donc sur `> 0`.
        const v = Number(retenue[clef]);
        if (!Number.isFinite(v) || v <= 0) return null;
        sortie[clef] = v;
    }
    return sortie;
};
