// ===================== HORLOGE DU BANC =====================
// ⚠️ N'EXISTE QUE SUR LE BANC. Le flux lit l'heure avec `new Date()` : pour rejouer
// l'apres-midi du 15 octobre, il faut donc pouvoir deplacer l'heure du processus.
// L'instant se lit dans /data/banc-heure.txt ; fichier absent ou vide = heure reelle.
const fs = require('fs');
const VraiDate = Date;
const FICHIER_HEURE = '/data/banc-heure.txt';
class DateDuBanc extends VraiDate {
    constructor(...a) {
        if (a.length === 0) super(DateDuBanc.now()); else super(...a);
    }
    static now() {
        try {
            const t = fs.readFileSync(FICHIER_HEURE, 'utf8').trim();
            return t ? VraiDate.parse(t) : VraiDate.now();
        } catch (e) { return VraiDate.now(); }
    }
}
global.Date = DateDuBanc;
// ===========================================================
