// Ecrit une PLAGE de creneaux du planning Dynamic ESS, en mode 4 (Node-RED).
//
// POURQUOI CE FICHIER EXISTE. Les quatre regles couvrent chacune une plage horaire
// differente, donc elles ecrivent des creneaux DIFFERENTS du meme planning et ne se
// marchent jamais dessus. Ce code est la brique commune : chaque onglet lui donne sa
// plage et ses consignes, il fabrique les ecritures.
//
// LE PLANNING. 48 creneaux de 30 minutes, indices 0 a 47, couvrant 24 heures a partir
// de minuit local. Chaque creneau porte huit champs ; on en ecrit six, les deux autres
// (Flags, TargetSoc) etant renseignes par DESS lui-meme.
//
// CE QUE DESS ATTEND (documentation Victron) :
//   Start            horodatage Unix UTC du debut du creneau
//   Duration         duree en secondes, donc 1800 pour une demi-heure
//   Soc / TargetSoc  l'etat de charge vise A LA FIN du creneau, en %
//
// ⚠️ ON ECRIT LES DEUX, ET VOICI POURQUOI. La documentation Victron decrit `Soc` comme
// « SOC at end of block; will charge/discharge to get there ». Mais sur cette version de
// Venus OS, c'est `TargetSoc` qui commande. Prouve par mutation le 2026-10-07, sans
// biais :
//
//     Soc = 51, TargetSoc = 51  ->  DESS vise 51
//     Soc = 78, TargetSoc = 51  ->  DESS vise 51   (il ignore Soc)
//
// J'ecrivais `Soc` seul depuis la veille : AUCUNE consigne de SOC n'etait donc appliquee,
// seules les restrictions et l'autorisation d'injection l'etaient.
//
// Ecrire les deux ne cree pas de divergence : ils sortent du MEME calcul, au meme
// instant. C'est la documentation d'un cote, le comportement mesure de l'autre, et on
// n'a pas a choisir entre les deux.
//   AllowGridFeedIn  0 pour suivre la consigne ESS, 1 pour injecter
//   Strategy         0 cible SOC, 1 autoconsommation, 2 Pro battery, 3 Pro grid
//   Restrictions     0 aucune, 1 batterie->reseau interdit, 2 l'inverse, 3 les deux
//
// ⚠️ Le mode 4 et le mode 1 ne doivent JAMAIS tourner ensemble : la documentation
// Victron previent qu'ils se contredisent. Le mode est ce qui les separe.

// ⚠️ CORRIGE LE 2026-10-15 : J'AVAIS ECRIT « impose par DESS » SUR LES DEUX. C'etait vrai
// pour une seule des deux, et Olivier a eu raison de me demander de le verifier.
//
// `SLOTS_PER_DAY` est bien impose : le GX publie `number_of_schedules` et il valait 48 le
// 2026-10-06. Au-dela de l'indice 47, il n'y a pas de case ou ecrire.
//
// `SLOT_SECONDS`, NON. La documentation de Dynamic ESS dit que le systeme « essaie
// d'amener le SOC de la batterie au SOC cible EN `duration` SECONDES, a partir de
// l'horodatage Unix `start` ». Une case porte donc son debut et sa duree, et DESS regarde
// si l'instant present tombe dedans : rien n'oblige a 1800 s, ni a un decoupage aligne
// sur les demi-heures.
//
// CE QUE CELA VEUT DIRE, ET QUI RESTE A TRANCHER. Une case devrait couvrir une periode
// TARIFAIRE homogene. La fenetre Happy Heures va de 15h00 a 17h00 d'un bloc : elle
// devrait donc etre UNE case de 7 200 s, et non quatre coupees a 15h30, 16h00 et 16h30.
// Le decoupage actuel n'est pas faux, il est seulement arbitraire.
//
// Non fait, et voici le travail que cela demande : si la plage n'ecrit plus qu'une case,
// les trois suivantes gardent les valeurs du tick precedent, dont un `AllowGridFeedIn`
// qui recouvrirait la meme periode. Il faudrait donc aussi les neutraliser, et savoir
// comment DESS traite deux cases qui se chevauchent. A decider avec Olivier.
const SLOT_SECONDS = 1800;      // notre decoupage, PAS une contrainte de DESS
const SLOTS_PER_DAY = 48;       // impose : `number_of_schedules` publie par le GX

const STRATEGY = { targetSoc: 0, selfConsumption: 1, proBattery: 2, proGrid: 3 };

// ⚠️ Les drapeaux d'un creneau, trouves dans le code de Venus OS (dynamicess.py) :
//   FASTCHARGE  demande la puissance de charge maximale
//   DISABLEPV   coupe le PV pendant le creneau  (a ne PAS utiliser : on jetterait
//               du solaire gratuit)
//
// FASTCHARGE sert pendant la fenetre Happy Heures, et pour une raison precise. La
// jauge BQ34Z100 ne termine une charge qu'apres avoir QUALIFIE trois conditions sur
// deux fenetres consecutives de 40 secondes, et « false primary terminations happen
// with pulse charging and with random starting and stopping of the charge current ».
//
// Un courant instable fait donc redemarrer la qualification. Mesure du 2026-10-08 :
// charge au solaire par ciel variable, cinq points de SOC ont pris CINQUANTE MINUTES.
// Au reseau, a courant constant, la meme qualification aboutit en 80 secondes.
//
// Voir BATTERIE.md.
const FLAGS = { aucun: 0, fastCharge: 1, disablePv: 2 };
const RESTRICTION = { none: 0, batteryToGrid: 1, gridToBattery: 2, both: 3 };
const FEED_IN = { obeyEss: 0, allowed: 1 };

// ⚠️⚠️ INTERDIT A VIE : LA BATTERIE NE PART JAMAIS VERS LE RESEAU.
//
// Ce n'est pas un reglage, ni un etat qui pourrait changer selon le prix ou la saison.
// C'est une regle posee par Olivier le 2026-10-13 et confirmee le 2026-10-15 : « la
// batterie c'est definitif, c'est interdit a vie ».
//
// LE POURQUOI, CHIFFRE. Vendre un kWh de batterie rapporte 0,0336 et coute 1,47 d'usure
// amortie, contre 0,64 pour le meme kWh pris au reseau. Chaque cycle vendu est perdu
// deux fois : a l'achat et a la revente.
//
// POURQUOI UN VERROU ICI, ET PAS SEULEMENT DANS LES REGLES. Les regles mettent bien
// `RESTRICTION.batteryToGrid` partout aujourd'hui, verifie le 2026-10-15 sur les six
// consignes. Mais c'est une discipline, pas une garantie : ce fichier ecrivait
// `consigne.restrictions` tel quel, donc une consigne future qui oublierait le bit, ou
// qui le laisserait `undefined`, ouvrait la batterie sans que rien ne le dise.
//
// Le bit est donc FORCE au seul endroit qui ecrit, par un OU binaire : 0 devient 1,
// 2 devient 3, et 1 et 3 ne bougent pas. Aucune consigne ne peut desserrer cela.
const restrictionsSures = function (demandees) {
    const n = Number(demandees);
    const base = Number.isFinite(n) ? n : RESTRICTION.none;
    const sures = base | RESTRICTION.batteryToGrid;
    if (sures !== base) {
        // ⚠️ ON LE DIT FORT. Un verrou qui corrige en silence cache le defaut qu'il
        // vient d'attraper, et la regle fautive reste dans le code.
        node.warn('dess_schedule : restrictions ' + demandees
            + ' laissait partir la batterie vers le reseau, forcees a ' + sures);
    }
    return sures;
};

const portal = env.get('PORTAL_ID');

/** Minuit local d'aujourd'hui, en secondes Unix. */
const midnightUnix = (function () {
    const d = msg.now ? new Date(msg.now) : new Date();
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
})();
const nowUnix = Math.floor((msg.now ? new Date(msg.now) : new Date()).getTime() / 1000);

/**
 * L'horodatage d'un creneau : sa PROCHAINE occurrence, jamais une passee.
 *
 * ⚠️ DEFAUT CORRIGE LE 2026-10-07. Chaque onglet ecrivait ses creneaux par rapport a son
 * propre minuit. L'onglet nuit tourne de 23h a 7h : a 23h, il datait les creneaux 0 a 11
 * du jour courant, donc d'une nuit DEJA ECOULEE. Le planning melangeait alors deux jours,
 * et DESS, cherchant le creneau du moment, en executait un autre.
 *
 * Constate le 07/10 a 10h24 : les creneaux 0 a 2 portaient le 06/10, DESS annoncait
 * executer un creneau de 14h30 et visait 96 % quand la consigne du moment disait 30 %.
 *
 * Un creneau represente une heure de la journee, pas une date. Sa place est donc la
 * prochaine fois que cette heure arrive : si elle est passee aujourd'hui, c'est demain.
 */
// ⚠️ ET ON POSE L'HEURE LOCALE, PAS MINUIT PLUS DES SECONDES. Question d'Olivier le
// 2026-10-14, onze jours avant le changement d'heure : « comment tu vas gerer le decalage
// horaire des vacances d'automne ? »
//
// Le 2026-10-25, 3h00 locale redevient 2h00 : la journee fait VINGT-CINQ heures. Un
// creneau calcule par `minuit + i x 1800` tombe alors une heure trop tot pour tout ce qui
// suit le changement :
//
//     creneau 30, vise 15h00  ->  tombe a 14h00 locale
//     creneau 12, vise 06h00  ->  tombe a 05h00 locale
//
// La fenetre Happy Heures serait donc programmee de 14h a 16h : une heure d'achat au
// tarif PLEIN, et la vraie fenetre de 16h a 17h manquee. Environ 1,38 EUR sur la journee,
// plus un gel nocturne decale de 23h a 5h.
//
// `setHours` connait le fuseau et ses sauts : il rend l'instant ou l'horloge LOCALE
// affiche cette heure-la, quel que soit le nombre d'heures dans la journee.
//
// ⚠️ Au passage a l'heure d'ete, 2h30 n'existe pas et `setHours` rend 3h30 ; au passage a
// l'heure d'hiver, 2h30 existe deux fois et il rend la premiere. Dans les deux cas c'est
// le comportement souhaitable : aucun creneau ne disparait ni ne se dedouble.
const startDuCreneau = function (i) {
    const d = msg.now ? new Date(msg.now) : new Date();
    d.setHours(Math.floor(i / 2), (i % 2) * 30, 0, 0);
    const t = Math.floor(d.getTime() / 1000);
    // Le creneau EN COURS compte comme present, pas comme passe : on ne le repousse pas
    // au lendemain alors que DESS est justement en train de l'executer.
    if ((t + SLOT_SECONDS) > nowUnix) return t;
    // ⚠️ DEMAIN SE CALCULE AUSSI EN LOCAL : ajouter 86 400 s a la veille d'un changement
    // d'heure retomberait une heure a cote.
    const dd = msg.now ? new Date(msg.now) : new Date();
    dd.setDate(dd.getDate() + 1);
    dd.setHours(Math.floor(i / 2), (i % 2) * 30, 0, 0);
    return Math.floor(dd.getTime() / 1000);
};

/** Fabrique les ecritures d'une plage de creneaux. */
const writeRange = function (firstSlot, lastSlot, consigne) {
    const out = [];
    // ⚠️ Une cible PAR CRENEAU quand la regle en fournit une. Le matin, la cible doit
    // decroitre : une cible unique faisait atteindre 30 % des treize heures, puis
    // acheter en heures pleines jusqu'a l'ouverture des Happy Heures.
    const parCreneau = msg.parCreneau && typeof msg.parCreneau === 'object' ? msg.parCreneau : null;
    for (let i = firstSlot; i <= lastSlot; i++) {
        if (i < 0 || i >= SLOTS_PER_DAY) continue;
        const socVise = (parCreneau && parCreneau[String(i)] !== undefined)
            ? Number(parCreneau[String(i)]) : consigne.soc;
        // ⚠️ Pas de cible en autoconsommation : DESS l'ignore, et le plancher du GX fait
        // le travail. Ecrire une valeur sans effet laisserait croire qu'elle en a un.
        const avecCible = socVise !== null && socVise !== undefined && Number.isFinite(Number(socVise));
        const base = 'W/' + portal + '/settings/0/Settings/DynamicEss/Schedule/' + i + '/';
        const champs = {
            Start: startDuCreneau(i),
            Duration: SLOT_SECONDS,

            Strategy: consigne.strategy,
            Flags: Number.isFinite(Number(consigne.flags)) ? Number(consigne.flags) : FLAGS.aucun,
            // ⚠️ JAMAIS `consigne.restrictions` tel quel : voir `restrictionsSures`.
            Restrictions: restrictionsSures(consigne.restrictions),
            AllowGridFeedIn: consigne.feedIn,
        };
        if (avecCible) {
            champs.Soc = Math.round(socVise);
            champs.TargetSoc = Math.round(socVise);
        }
        for (const nom in champs) {
            out.push({ topic: base + nom, payload: JSON.stringify({ value: champs[nom] }) });
        }
    }
    return out;
};

// msg.plage = { first, last }, msg.consigne = { soc, strategy, restrictions, feedIn }
if (!msg.plage || !msg.consigne) {
    node.warn('dess_schedule : il manque msg.plage ou msg.consigne');
    return null;
}
const messages = writeRange(msg.plage.first, msg.plage.last, msg.consigne);
node.status({ fill: 'green', shape: 'dot',
    text: 'creneaux ' + msg.plage.first + '..' + msg.plage.last
        + ' SOC ' + Math.round(msg.consigne.soc) + ' %' });
return [messages, [{ payload: {
    at: new Date().toISOString(),
    plage: msg.plage, consigne: msg.consigne, ecritures: messages.length,
} }]];
