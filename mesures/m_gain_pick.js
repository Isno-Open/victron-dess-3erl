// ⚠️ Combien de points la fenetre fait REELLEMENT gagner. Le produit puissance x
// duree surestime : la charge lithium ralentit au-dela de 90 %.
const v = Number(msg.payload && msg.payload.state);
if (!Number.isFinite(v) || v <= 0) { node.status({fill:'yellow',shape:'ring',text:'pas encore mesure'}); return null; }
global.set('windowGainPoints', v);
node.status({ fill:'green', shape:'dot', text: v.toFixed(1) + ' points' });
return { valeurs: { gain_fenetre: v } };
