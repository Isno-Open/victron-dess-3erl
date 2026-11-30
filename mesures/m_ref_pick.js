const v = Number(msg.payload && msg.payload.state);
if (!Number.isFinite(v) || v <= 0) return null;
global.set('mpptStartSunriseRef', v);
node.status({ fill:'green', shape:'dot', text: 'reference ' + v.toFixed(2) + ' h' });
return { valeurs: { lever_de_reference: v } };
