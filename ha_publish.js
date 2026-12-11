// Publie les valeurs calculees vers Home Assistant, et les rend PERSISTANTES.
//
// POURQUOI MQTT PLUTOT QU'UN FICHIER. Les trois historiques, consommation moyenne,
// biais de prevision et fenetre solaire utile, vivaient dans le contexte memoire de
// Node-RED : un redemarrage du GX et tout repartait de zero, donc plus de decision
// pendant une a deux semaines.
//
// Le drapeau « retain » de MQTT regle cela sans rien ajouter : le courtier garde la
// derniere valeur publiee, et la renvoie a qui s'abonne. Node-RED se reabonne a ses
// propres sujets au demarrage et retrouve son etat. Home Assistant s'y abonne aussi,
// les affiche et les historise.
//
// ⚠️ LA DECOUVERTE AUTOMATIQUE. On publie d'abord une description de chaque valeur sur
// homeassistant/<type>/<id>/config, et HA cree l'entite tout seul. Rien a declarer a la
// main, donc rien qui diverge entre ce que le code publie et ce que HA attend.
//
// Le patron suit celui des tarifs Engie deja en place : des valeurs nommees, visibles
// dans l'interface, et historisees par le recorder.

const BASE = 'isno/energie';
const DISCOVERY = 'homeassistant';
const DEVICE = {
    identifiers: ['isno_pilotage_energie'],
    name: 'Pilotage energie ISNO',
    manufacturer: 'ISNO',
    // Le modele du GX se DECLARE (installation.json, gx.gx_name) : ecrit ici en dur, il
    // affichait un autre modele que celui de l'installation. Releve le 2026-12-11.
    model: `Node-RED sur ${env.get('GX_NAME')}`,
};

// Ce qu'on publie, et comment HA doit le comprendre. Une valeur par ligne, decrite une
// seule fois : le sujet, l'unite et le libelle vivent ici, pas eparpilles.
const VALEURS = {
    conso_jour_moyenne: { nom: 'Consommation moyenne par jour', unite: 'kWh',
        classe: 'energy', icone: 'mdi:home-lightning-bolt' },
    facteur_prevision: { nom: 'Facteur de correction solaire', unite: null,
        classe: null, icone: 'mdi:sun-clock' },
    solaire_utile_debut: { nom: 'Debut de production utile', unite: 'h',
        classe: null, icone: 'mdi:weather-sunset-up' },
    solaire_utile_fin: { nom: 'Fin de production utile', unite: 'h',
        classe: null, icone: 'mdi:weather-sunset-down' },
    soc_a_tenir_nuit: { nom: 'SOC a tenir cette nuit', unite: '%',
        classe: 'battery', icone: 'mdi:battery-clock' },
    cible_soc_15h: { nom: 'Cible de charge a 15h', unite: '%',
        classe: 'battery', icone: 'mdi:battery-charging-80' },
    // ⚠️ L'ETAT DU FILET, ajoute le 2026-10-10 apres un angle mort constate.
    //
    // A 14h01, le planning autorisait la vente alors que le PREP etait a 48,05, sous le
    // seuil de 50. Un recalcul l'a refermee aussitot, donc la regle est juste : le PREP
    // avait du depasser 50 a un tick precedent, puis redescendre. Mais RIEN ne permettait
    //  de le verifier apres coup, et c'est cela le defaut.
    //
    // La batterie s'etait videe de 1 055 W pour vendre a 0,0336 le kWh, qu'on rachetera
    // ce soir a 0,2448 : environ 0,09 EUR perdus, usure comprise. Petit, mais invisible.
    //
    // Un filet qu'on ne peut pas relire est un filet qu'on ne peut pas mettre en defaut.
    prep_releve: { nom: 'PREP releve', unite: 'EUR/MWh',
        classe: 'monetary', icone: 'mdi:cash-clock' },
    prep_seuil: { nom: 'Seuil de vente', unite: 'EUR/MWh',
        classe: 'monetary', icone: 'mdi:cash-check' },
    filet_bride: { nom: 'Le filet bride la vente', unite: null,
        classe: null, icone: 'mdi:hand-back-left' },
    filet_raison: { nom: 'Pourquoi le filet bride', unite: null,
        classe: null, icone: 'mdi:comment-question' },
    // ⚠️ L'onglet qui a decide EN DERNIER, pas la plage en cours : au deploiement les
    // quatre tournent d'affilee et le dernier ecrase.
    filet_plage: { nom: 'Plage qui a decide', unite: null,
        classe: null, icone: 'mdi:tab' },
    // ⚠️ L'exception d'Olivier : batterie pleine, on a le droit de vendre. C'est elle qui
    // ouvre la vente sous le seuil, et sans ce drapeau on ne pouvait pas la distinguer
    // d'un prix simplement eleve.
    filet_batterie_pleine: { nom: 'Exception batterie pleine', unite: null,
        classe: null, icone: 'mdi:battery-check' },
    // ⚠️ Le besoin de POINTE, la part du besoin nocturne qui tombe en heures pleines :
    // c'est lui, et lui seul, qui dit ce que le gel doit garder. Voir night_need.js.
    besoin_pointe_kwh: { nom: 'Besoin en heures pleines', unite: 'kWh',
        classe: 'energy', icone: 'mdi:clock-alert' },
    // ⚠️ LA CONSOMMATION MESUREE EN CONTINU, qui remplace le profil horaire dans le
    // calcul du besoin de pointe. Le profil sous-estimait de 23 % les heures du matin :
    // le gel avait reserve 1,10 kWh pour un besoin reel de 1,70, et la batterie a touche
    // son plancher a 8h. Voir load_tracker.js.
    conso_moyenne_w: { nom: 'Consommation moyenne mesuree', unite: 'W',
        classe: 'power', icone: 'mdi:gauge' },
    conso_fenetre_min: { nom: 'Minutes de mesure', unite: 'min',
        classe: null, icone: 'mdi:timer-sand' },
    // ⚠️ POUR DIAGNOSTIQUER UNE OSCILLATION DU SEUIL. Le 2026-10-13 il est passe de 41 %
    // a 3h a 32,5 % a 4h puis 40 % a 5h, et rien ne permettait de dire pourquoi. La cause
    // est la reprise solaire qui se decale d'une mise a jour de prevision a l'autre.
    reprise_prevue_h: { nom: 'Heure de reprise retenue', unite: 'h',
        classe: null, icone: 'mdi:weather-sunset-up' },
    heures_pointe: { nom: 'Heures pleines comptees', unite: 'h',
        classe: null, icone: 'mdi:counter' },
    conso_facteur: { nom: 'Facteur de consommation', unite: null,
        classe: null, icone: 'mdi:tune-variant' },
    // ⚠️ les jours que la prevision couvre : la pointe vise le MATIN SUIVANT, donc elle a
    // besoin du lendemain des qu'on calcule l'apres-midi.
    forecast_jours: { nom: 'Jours de prevision', unite: null,
        classe: null, icone: 'mdi:calendar-range' },
    // ⚠️ CE QUE LA VENTE RAPPORTE, integre en continu. Demande par Olivier le 2026-10-13.
    // Multiplier les kWh du jour par le PREP courant donnerait un chiffre faux : le 12,
    // le PREP est passe de -177 a +275 dans la meme journee. Voir sell_tracker.js.
    vente_jour_kwh: { nom: 'Vendu aujourd hui', unite: 'kWh',
        classe: 'energy', icone: 'mdi:transmission-tower-export' },
    vente_jour_eur: { nom: 'Gain de vente aujourd hui', unite: 'EUR',
        classe: 'monetary', icone: 'mdi:cash-plus' },
    vente_total_kwh: { nom: 'Vendu depuis le debut', unite: 'kWh',
        classe: 'energy', icone: 'mdi:counter' },
    vente_total_eur: { nom: 'Gain de vente total', unite: 'EUR',
        classe: 'monetary', icone: 'mdi:cash-multiple' },
    // le prix REELLEMENT obtenu, qui n'est pas le PREP moyen de la journee
    vente_prix_moyen: { nom: 'Prix moyen obtenu', unite: 'EUR/kWh',
        classe: null, icone: 'mdi:tag-text' },
    // ⚠️ l'energie du creneau EN COURS : elle ne sera facturee qu'a sa cloture, quand
    // on connaitra a la fois son energie et son prix.
    vente_creneau_kwh: { nom: 'Creneau en cours', unite: 'kWh',
        classe: null, icone: 'mdi:timer-sand' },
    seuil_nuit_brut: { nom: 'Seuil nocturne avant maximum', unite: '%',
        classe: 'battery', icone: 'mdi:battery-arrow-down' },
    // La prevision du jour, gardee pour etre comparee demain a ce qui aura ete produit.
    // C'est elle qui permet de mesurer le biais, donc elle doit survivre a la nuit.
    prevision_du_jour: { nom: 'Prevision solaire du jour', unite: 'kWh',
        classe: 'energy', icone: 'mdi:solar-power-variant' },
    // ⚠️ Le lever ne se calcule PAS ici : il vient de l'entite sun.sun de Home
    // Assistant, la meme que les automations du CPI utilisent. Une seule definition
    // de cette verite. On le republie seulement pour que le GX le retrouve au
    // demarrage, par le drapeau « retain ».
    lever_du_soleil: { nom: 'Lever du soleil', unite: 'h',
        classe: null, icone: 'mdi:weather-sunny' },
    // ⚠️ L'heure ou le MPPT a demarre hier, donc ou les panneaux ont franchi 10 V et ou
    // le CPI l'a reautorise. C'est une MESURE : elle porte la meteo reelle du matin,
    // l'ombrage et l'orientation, que ni l'astronomie ni un modele ne voient.
    mppt_demarrage_hier: { nom: 'Demarrage du MPPT hier', unite: 'h',
        classe: null, icone: 'mdi:solar-panel' },
    // Le lever du jour OU la mesure a ete faite. Sans lui, impossible de corriger la
    // derive : on ne saurait pas de combien le soleil a bouge depuis.
    lever_de_reference: { nom: 'Lever au jour de la mesure', unite: 'h',
        classe: null, icone: 'mdi:calendar-clock' },
    // La mesure du JOUR, publiee des qu'elle est faite pour survivre a un redeploiement.
    mppt_demarrage_jour: { nom: 'Demarrage du MPPT aujourd hui', unite: 'h',
        classe: null, icone: 'mdi:solar-power' },
    // Combien de points la fenetre Happy Heures fait REELLEMENT gagner : mesure, et non
    // produit puissance x duree, que le ralentissement lithium rend trop optimiste.
    gain_fenetre: { nom: 'Gain de la fenetre', unite: '%',
        classe: null, icone: 'mdi:battery-charging-high' },
    // Ce que le BMS accepte A L'INSTANT, et non notre parametre declare.
    bms_charge_acceptee: { nom: 'Charge acceptee par le BMS', unite: 'kW',
        classe: 'power', icone: 'mdi:battery-heart-variant' },
    bms_ecart_cellules: { nom: 'Ecart entre cellules', unite: 'mV',
        classe: null, icone: 'mdi:scale-balance' },
    charge_nocturne: { nom: 'Charge nocturne demandee', unite: '%',
        classe: 'battery', icone: 'mdi:battery-charging-low' },
    // ⚠️ LA DECISION DU GEL, declaree ici et publiee par le noeud du filet, comme
    // `filet_bride`. Elle vient de la regle qui gele, et non d'une relecture des heures
    // et de la strategie Victron par Home Assistant. L'alerte de veille comparait le SOC
    // a 32 % et annoncait « attendu 45 % », deux nombres ecrits a la main, parce que rien
    // ne lui disait ce que le gel visait.
    gel_actif: { nom: 'Le gel nocturne est actif', unite: null,
        classe: null, icone: 'mdi:snowflake' },
};

const out = [];

// La description, publiee une fois par demarrage. Elle est retenue elle aussi, sinon
// HA perdrait les entites a son propre redemarrage.
if (msg.declare === true) {
    for (const cle in VALEURS) {
        const v = VALEURS[cle];
        const config = {
            name: v.nom,
            unique_id: 'isno_' + cle,
            state_topic: BASE + '/' + cle,
            device: DEVICE,
            icon: v.icone,
        };
        if (v.unite) config.unit_of_measurement = v.unite;
        if (v.classe) config.device_class = v.classe;
        // ⚠️ une energie en device_class exige un state_class, sinon HA refuse d'en
        // faire une statistique et le capteur reste muet dans l'historique.
        if (v.classe) config.state_class = 'measurement';
        out.push({ topic: DISCOVERY + '/sensor/isno_' + cle + '/config',
                   payload: JSON.stringify(config), retain: true, qos: 1 });
    }
}

// Les valeurs elles-memes. On ne publie que ce qui est un nombre : publier « null »
// ferait apparaitre « unknown » dans HA, ce qui se confond avec une panne.
const aPublier = msg.valeurs || {};
for (const cle in aPublier) {
    if (!(cle in VALEURS)) { node.warn('valeur inconnue : ' + cle); continue; }
    const brut = aPublier[cle];
    // ⚠️ Number(null) vaut ZERO, pas NaN. Sans ce test, une valeur absente serait
    // publiee comme « 0 » : une consommation nulle, un facteur nul, une fenetre
    // solaire a minuit. C'est le meme piege que dans night_charge.js, rencontre deux
    // fois le 2026-10-06. Il se teste AVANT la conversion, jamais apres.
    if (brut === null || brut === undefined || brut === '') continue;
    const v = Number(brut);
    if (!Number.isFinite(v)) continue;
    out.push({ topic: BASE + '/' + cle,
               payload: String(Math.round(v * 1000) / 1000), retain: true, qos: 1 });
}

node.status({ fill: 'green', shape: 'dot',
    text: out.length + ' message(s)' + (msg.declare ? ', dont la declaration' : '') });
return [out];
