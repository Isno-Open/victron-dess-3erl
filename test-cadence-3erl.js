// Les onglets interrogent 3ERL. Cet essai verifie qu'ils le font APRES la mise a jour
// de l'API, et non avant ni pendant.
//
// ⚠️ 3ERL documente sa propre cadence dans api_lisezmoi.json :
//
//     « L'API est mise a jour aux minutes 3, 18, 33, 48 et quelques secondes. »
//
// Le 2026-10-14, deux onglets sur quatre interrogeaient trop tot : « nuit » a la minute
// 1, donc deux minutes AVANT, et « matin » a la minute 3, donc PILE pendant. Les deux
// lisaient le prix du quart d'heure precedent. Mesure ce jour-la : le PREP est tombe de
// 273,83 a 15,63 a 14h00, et la vente n'a ete fermee qu'a 14h18:56, soit 18 minutes
// plus tard, pendant lesquelles on a vendu a 0,0109 EUR/kWh ce qui valait 0,1764
// stocke.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** Les minutes auxquelles 3ERL met son API a jour, d'apres api_lisezmoi.json. */
const MAJ_MINUTES = [3, 18, 33, 48];
/** La marge qu'on se donne apres la mise a jour, « et quelques secondes » etant vague. */
const MARGE_MIN = 2;

/** Rend les minutes d'un crontab, qu'il ait cinq champs ou six. */
const minutesDuCron = (crontab) => {
    const champs = crontab.trim().split(/\s+/);
    // six champs = les secondes sont en tete, les minutes viennent ensuite
    const champMinutes = champs.length >= 6 ? champs[1] : champs[0];
    return champMinutes.split(',').map(Number).filter(Number.isFinite);
};

const source = readFileSync('build_dess.py', 'utf8');
/** Les crontab des injects de plage, lus de la table PLAGES de build_dess.py. */
const plagesDeclarees = () => {
    const bloc = source.match(/^PLAGES = \[([\s\S]*?)^\]/m);
    assert.ok(bloc, 'la table PLAGES est introuvable dans build_dess.py');
    const out = [];
    for (const m of bloc[1].matchAll(/\("(\w+)",\s*\d+,\s*\d+,\s*"([^"]+)"/g)) {
        out.push({ nom: m[1], minutes: m[2] });
    }
    return out;
};

test('la table des plages est bien lue', () => {
    const p = plagesDeclarees();
    assert.equal(p.length, 4, 'quatre plages attendues');
});

test('chaque onglet interroge APRES la mise a jour de 3ERL', () => {
    for (const { nom, minutes } of plagesDeclarees()) {
        for (const m of minutesDuCron(minutes)) {
            // la mise a jour la plus proche AVANT cette minute
            const precedente = Math.max(...MAJ_MINUTES.filter((x) => x <= m), -60);
            const ecart = m - precedente;
            assert.ok(
                ecart >= MARGE_MIN,
                `plage « ${nom} » interroge a la minute ${m}, soit ${ecart} min apres la ` +
                `mise a jour de ${precedente}. Il en faut au moins ${MARGE_MIN}.`,
            );
        }
    }
});

test('deux onglets n ecrivent jamais a la meme seconde', () => {
    const vus = new Map();
    for (const { nom, minutes } of plagesDeclarees()) {
        const champs = minutes.trim().split(/\s+/);
        const sec = champs.length >= 6 ? champs[0] : '0';
        const cle = `${sec}:${minutesDuCron(minutes).join(',')}`;
        assert.ok(!vus.has(cle), `« ${nom} » et « ${vus.get(cle)} » partent ensemble (${cle})`);
        vus.set(cle, nom);
    }
});
