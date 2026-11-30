// La consommation reelle, suivie en continu, pour remplacer le profil horaire dans le
// calcul du besoin de pointe.
//
// ⚠️ POURQUOI PAS UN PROFIL. Pose par Olivier le 2026-10-12 : « il faut pas faire selon
// un profil mais selon une conso plutot algorithmes que deterministe ».
//
// Le profil horaire predit l'heure 7 par la moyenne des heures 7 passees. Il porte donc
// un biais permanent, et il ne voit jamais ce qui se passe maintenant. Mesure le matin
// du 2026-10-12 :
//
//     mesure de 6h a 8h     0,41 kWh/h
//     profil annonce        0,33 kWh/h     ->  il SOUS-ESTIME de 23 %
//
// Le gel avait donc reserve 1,10 kWh pour un besoin reel de 1,70. La batterie a touche
// son plancher a 8h, et le reseau a pris le relais en heures PLEINES a 0,2448 pendant
// deux heures, apres qu'on l'ait videe quand il coutait 0,1998. C'est exactement
// l'arbitrage que le gel devait eviter.
//
// Une boucle de retroaction n'a pas ce biais : elle mesure, extrapole le temps restant,
// et recalcule a chaque tick. Si une machine se lance a 5h, la reserve suit dans le
// quart d'heure.
//
// ⚠️ ON MESURE LA CONSOMMATION, PAS LA DECHARGE. La puissance batterie varie avec la
// source : solaire, reseau, ou melange. La maison, elle, tire ce qu'elle tire. C'est
// `/Ac/Consumption/L1/Power` du GX, en watts, et c'est la seule grandeur qui dit ce
// qu'il faudra fournir.

// La fenetre glissante : assez longue pour lisser un demarrage de pompe, assez courte
// pour voir un changement reel. ⚠️ DECLAREE, pas ecrite ici.
const fenetreMin = Number(env.get('CONSO_FENETRE_MIN'));
// ⚠️ L'intervalle d'echantillonnage, en SECONDES. Sans lui, la source a 1 Hz remplit la
// borne de 600 points en 10 minutes et la fenetre declaree ne sert a rien.
const pasMin = Number(env.get('CONSO_PAS_S'));

const nombre = function (x) {
    if (x === null || x === undefined || x === '') return NaN;
    const v = Number(x);
    return Number.isFinite(v) ? v : NaN;
};

const w = nombre(msg.payload);
const maintenant = msg.now ? new Date(msg.now).getTime() : Date.now();

if (!Number.isFinite(w) || w < 0) {
    node.status({ fill: 'red', shape: 'ring', text: 'mesure invalide' });
    return null;
}

// ⚠️ GLOBAL, et non `flow` : le contexte de flux est cloisonne par onglet, et les
// quatre regles vivent dans des onglets separes.
const points = global.get('loadSamples') || [];

// ⚠️ ON ECHANTILLONNE, SINON LA BORNE DE POINTS MANGE LA FENETRE. Defaut mesure le
// 2026-10-12 a 9h : le noeud victron publie UNE FOIS PAR SECONDE, donc 600 points ne
// couvraient que **10 minutes** alors que `CONSO_FENETRE_MIN` en demandait 30. Le
// parametre etait inoperant, et la couverture restait collee au seuil de bascule de
// 10 min : la mesure ne servait que par intermittence.
//
//     600 points x 1,0 s  =  10,0 min
//     CONSO_FENETRE_MIN   =  30
//
// On ne retient donc qu'un point par intervalle. A 20 s, 600 points couvrent plus de
// trois heures, et la fenetre declaree redevient la seule limite.
//
// ⚠️ La valeur retenue est la DERNIERE de l'intervalle, pas une moyenne : la moyenne
// ponderee plus bas s'en charge, et un double lissage ecraserait les pointes reelles.
const pasMs = Number.isFinite(pasMin) ? pasMin * 1000 : 20000;
const dernier = points.length ? points[points.length - 1] : null;
if (dernier && maintenant - dernier[0] < pasMs) {
    // Trop tot pour un nouveau point : on rafraichit la VALEUR du dernier, en gardant
    // son horodatage.
    //
    // ⚠️ GARDER L'HORODATAGE EST ESSENTIEL, et mon premier jet le rafraichissait aussi.
    // L'ecart « maintenant - dernier[0] » valait alors toujours une seconde, jamais
    // vingt : aucun nouveau point n'etait jamais pousse, et la fenetre se reduisait a UN
    // point. Attrape par l'essai « source a 1 Hz sur 30 min ».
    points[points.length - 1] = [dernier[0], w];
} else {
    points.push([maintenant, w]);
}

// On ne garde que la fenetre. La borne de points reste, mais elle ne limite plus la
// duree : a 20 s, 600 points valent 200 minutes.
const limiteMs = Number.isFinite(fenetreMin) ? fenetreMin * 60 * 1000 : 30 * 60 * 1000;
const gardes = points.filter(function (p) { return maintenant - p[0] <= limiteMs; })
                     .slice(-600);
global.set('loadSamples', gardes);

// La moyenne, ponderee par le temps entre deux points : un point isole ne doit pas
// peser autant qu'une minute de mesure stable.
let somme = 0, duree = 0;
for (let i = 1; i < gardes.length; i++) {
    const dt = gardes[i][0] - gardes[i - 1][0];
    if (dt <= 0 || dt > limiteMs) continue;
    somme += gardes[i - 1][1] * dt;
    duree += dt;
}
// ⚠️ Avec un seul point, ou des points trop espaces, il n'y a pas de duree : on rend
// la derniere mesure plutot que rien. C'est moins juste qu'une moyenne, mais c'est une
// mesure, et le refus porterait sur la seule chose qu'on sache.
const moyenneW = duree > 0 ? somme / duree : w;

// Combien de temps cette moyenne couvre-t-elle ? Une reserve calculee sur trois minutes
// de mesure ne vaut pas celle calculee sur trente. night_need.js s'en sert pour dire
// si sa reponse est fiable.
const couvertureMin = duree / 60000;

global.set('loadMeanW', Math.round(moyenneW));
global.set('loadCoverageMin', Math.round(couvertureMin * 10) / 10);
global.set('loadLastW', Math.round(w));

msg.loadMeanW = Math.round(moyenneW);
msg.loadCoverageMin = Math.round(couvertureMin * 10) / 10;
msg.valeurs = {
    conso_moyenne_w: Math.round(moyenneW),
    conso_fenetre_min: Math.round(couvertureMin * 10) / 10,
};

node.status({ fill: couvertureMin >= 5 ? 'green' : 'yellow', shape: 'dot',
    text: Math.round(moyenneW) + ' W sur ' + couvertureMin.toFixed(0) + ' min ('
        + gardes.length + ' points)' });
return msg;
