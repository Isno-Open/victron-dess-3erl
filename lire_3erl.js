/**
 * Lit le prix que la source 3ERL a pose, et le met dans `msg` sous les noms que
 * `dess_consignes.js` attend. Aucun appel reseau ici.
 *
 * ⚠️ ON NE JUGE PAS L'AGE ICI. `dess_consignes.js` sait deja refuser : sans prix
 * utilisable, il rend « prix inconnu » et bride, et trois essais le verifient. Ajouter
 * un second endroit qui decide ferait deux verites.
 *
 * ⚠️ En revanche on POSE l'age, pour que la raison publiee puisse le dire. Une valeur
 * perimee qui bride sans expliquer pourquoi est un diagnostic perdu.
 */
const etat = global.get('prep3erl') || null;

if (!etat || !Number.isFinite(etat.prep)) {
    // Aucun prix connu : on laisse `msg.prep` absent. Le filet bridera, c'est le refus sur.
    msg.prepAgeMin = null;
    msg.prepHeureUpdate = null;
    node.status({ fill: 'yellow', shape: 'ring', text: 'aucun prix connu' });
    return msg;
}

msg.prep = etat.prep;
msg.bridage = etat.bridage;
msg.degrade = etat.degrade;
msg.rteDown = etat.rteDown;
msg.bridageLongTerme = etat.bridageLongTerme;
msg.prepHeureUpdate = etat.heureUpdate;
// ⚠️ DEUX AGES, ET ILS NE DISENT PAS LA MEME CHOSE.
//
// `prepAgeMin` est l'age de NOTRE LECTURE : il dit si la Source tourne. Il valait
// 0,9 minute le 2026-10-15 a 14h54, donc la Source interrogeait bien.
//
// `prepAgeCreneauMin` est l'age du PRIX : il dit si 3ERL publie. Au meme instant il
// valait 264 minutes, parce que `Heure_Update` etait reste bloque a 10h30 depuis
// quatre heures. RTE publiait pourtant normalement, verifie : les prix spot etaient
// disponibles jusqu'a 13h45, et ils etaient tombes de 230 a 68 EUR/MWh entre 9h et 14h.
//
// C'est le SECOND qui doit decider, et c'est lui qui manquait : on a vendu quatre
// heures en croyant toucher 254 alors que le prix reel s'etait effondre.
msg.prepAgeMin = Number.isFinite(etat.luA)
    ? Math.round((Date.now() - etat.luA) / 60000 * 10) / 10
    : null;

/** L'age du PRIX, depuis le creneau que `Heure_Update` designe. */
const ageDuCreneau = function (heureUpdate, maintenant) {
    // « 15/10/2026 10:30 », le format que 3ERL publie. On ne le reinterprete pas.
    const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/.exec(String(heureUpdate || ''));
    if (!m) return null;
    const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]),
                       Number(m[4]), Number(m[5]), 0, 0);
    const minutes = (maintenant - d.getTime()) / 60000;
    return Number.isFinite(minutes) ? Math.round(minutes * 10) / 10 : null;
};
msg.prepAgeCreneauMin = ageDuCreneau(etat.heureUpdate, Date.now());

node.status({
    fill: 'green', shape: 'dot',
    text: 'PREP ' + etat.prep + ' @ ' + etat.heureUpdate
        + ' (prix ' + msg.prepAgeCreneauMin + ' min, lu il y a ' + msg.prepAgeMin + ')',
});
return msg;
