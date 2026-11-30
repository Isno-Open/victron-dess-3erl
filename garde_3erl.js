/**
 * Faut-il appeler 3ERL maintenant ? Ce garde est AVANT l'appel, pour ne pas interroger
 * une API qui n'a rien de nouveau a dire.
 *
 * ⚠️ 3ERL demande explicitement de se taire : « Inutile d'appeler notre API dans les 18
 * minutes qui suivent Heure_Update. » Un reessai chaque minute sans garde ferait 13
 * appels par quart d'heure au lieu de 1, pour rien.
 *
 * La regle : on appelle tant qu'on n'a pas le prix du creneau COURANT. Des qu'on l'a,
 * on se tait jusqu'au creneau suivant.
 */
const etat = global.get('prep3erl') || {};

// Le creneau de 15 minutes auquel on est, sous la meme forme que `Heure_Update`
// (« 14/10/2026 14:15 »), pour les comparer sans les reinterpreter.
const d = msg.now ? new Date(msg.now) : new Date();
const deuxChiffres = function (n) { return (n < 10 ? '0' : '') + n; };
const quart = Math.floor(d.getMinutes() / 15) * 15;
const creneauCourant = deuxChiffres(d.getDate()) + '/' + deuxChiffres(d.getMonth() + 1)
    + '/' + d.getFullYear() + ' ' + deuxChiffres(d.getHours()) + ':' + deuxChiffres(quart);

// ⚠️ ON COMPARE AU CRENEAU, PAS A L'AGE. Une valeur de 4 minutes peut etre celle du
// creneau precedent, et une de 14 minutes peut etre la bonne : c'est `Heure_Update` qui
// tranche, pas l'horloge.
const dejaVu = etat.heureUpdate === creneauCourant;

if (dejaVu) {
    node.status({ fill: 'grey', shape: 'ring', text: 'deja ' + creneauCourant + ', on se tait' });
    return null;
}
node.status({ fill: 'blue', shape: 'dot', text: 'il manque ' + creneauCourant });
msg.creneauVise = creneauCourant;
return msg;
