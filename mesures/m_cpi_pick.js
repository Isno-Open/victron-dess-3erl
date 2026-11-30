// ⚠️ La mesure vit dans Home Assistant, qui l'enregistre : Node-RED la LIT, il ne
// la mesure plus. Un redeploiement ne peut donc plus la perdre.
const v = Number(msg.payload && msg.payload.state);
if (!Number.isFinite(v) || v <= 0) { node.status({fill:'yellow',shape:'ring',text:'pas encore mesure'}); return null; }
global.set('mpptStartHoursYesterday', v);
node.status({ fill:'green', shape:'dot', text: 'demarrage ' + v.toFixed(2) + ' h' });
return { valeurs: { mppt_demarrage_hier: v } };
