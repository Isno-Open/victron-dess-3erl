// Ce que le BMS dit de lui-meme, et ce que les regles doivent en faire.
//
// POURQUOI. Trois informations du BMS changent les decisions, et aucune n'etait lue :
//
//  1. FullChargeRequest : le BMS RECLAME une charge complete, pour equilibrer ses
//     cellules. Quand il le demande, la fenetre doit viser 100 % sans discuter, meme
//     si le calcul economique dirait de s'arreter plus tot.
//
//  2. MaxChargeCurrent : ce que la batterie accepte A L'INSTANT. Notre parametre
//     P_CHARGE_MAX_KW vaut 3,55 kW en dur, alors que cette valeur varie avec le SOC et
//     la temperature. Mesure du 2026-10-08 : 39 A a 95 %, 5,3 A a 99 %, 0 A a 100 %.
//
//  3. L'ecart entre cellules. Au-dela de 30 mV, et si une cellule depasse 3,450 V, le
//     BMS equilibre et la fin de charge ralentit encore.
//
// ⚠️ Ces valeurs ne REMPLACENT pas les regles : elles les informent. Une batterie qui
// refuse la charge n'est pas une erreur, c'est un fait a respecter.

// ⚠️ `Number(null)` vaut ZERO, pas NaN. Rencontre TROIS FOIS le 2026-10-07 et 08 :
// une prevision absente devenait « zero kWh », une valeur absente devenait « 0 » dans
// HA, et ici un courant absent serait devenu « la batterie refuse la charge ». Ce
// n'est pas la meme chose qu'une donnee manquante, et la difference change la decision.
//
// Ce helper existe pour qu'on cesse de l'oublier : il rend NaN sur tout ce qui n'est
// pas un nombre lisible, y compris null, undefined et la chaine vide.
const nombre = function (x) {
    if (x === null || x === undefined || x === '') return NaN;
    const v = Number(x);
    return Number.isFinite(v) ? v : NaN;
};

const nominalV = nombre(env.get('TENSION_NOMINALE_V'));

const maxChargeA = nombre(msg.maxChargeCurrent);
const fullRequest = nombre(msg.fullChargeRequest) === 1;
const cellMax = nombre(msg.maxCellVoltage);
const cellMin = nombre(msg.minCellVoltage);
const blocking = nombre(msg.modulesBlockingCharge);

// Ce que la batterie accepte, en kW, pour comparer a notre parametre declare.
const acceptedKw = (Number.isFinite(maxChargeA) && Number.isFinite(nominalV))
    ? maxChargeA * nominalV / 1000
    : null;

// ⚠️ Le seuil d'equilibrage vient de la documentation Pylontech : une cellule au-dessus
// de 3,450 V ET un ecart superieur a 30 mV. Les deux, pas l'une ou l'autre.
const SEUIL_CELL_V = nombre(env.get('EQUILIBRAGE_CELL_V'));
const SEUIL_ECART_V = nombre(env.get('EQUILIBRAGE_ECART_V'));
const ecartV = (Number.isFinite(cellMax) && Number.isFinite(cellMin)) ? cellMax - cellMin : null;
const equilibre = ecartV !== null && Number.isFinite(SEUIL_CELL_V) && Number.isFinite(SEUIL_ECART_V)
    && cellMax > SEUIL_CELL_V && ecartV > SEUIL_ECART_V;

global.set('bmsFullChargeRequest', fullRequest);
global.set('bmsAcceptedKw', acceptedKw);
global.set('bmsBalancing', equilibre);
global.set('bmsBlockingCharge', Number.isFinite(blocking) && blocking > 0);

const etat = fullRequest ? 'charge complete DEMANDEE'
    : equilibre ? 'equilibrage en cours'
    : acceptedKw === null ? 'limite inconnue'
    : acceptedKw < 0.1 ? 'la batterie refuse la charge'
    : acceptedKw.toFixed(2) + ' kW acceptes';
node.status({ fill: fullRequest ? 'yellow' : 'green', shape: 'dot', text: etat });

return [{ valeurs: {
    bms_charge_acceptee: acceptedKw === null ? null : Math.round(acceptedKw * 100) / 100,
    bms_ecart_cellules: ecartV === null ? null : Math.round(ecartV * 1000),
} }, { payload: {
    at: new Date().toISOString(),
    fullChargeRequest: fullRequest,
    acceptedKw: acceptedKw,
    maxChargeA: Number.isFinite(maxChargeA) ? maxChargeA : null,
    ecartMv: ecartV === null ? null : Math.round(ecartV * 1000),
    balancing: equilibre,
    blockingCharge: Number.isFinite(blocking) && blocking > 0,
} }];
