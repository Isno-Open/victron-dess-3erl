// L'entite rend un horodatage ISO en UTC. On le ramene en heures locales.
const s = msg.payload && msg.payload.state;
if (!s || s === 'unknown' || s === 'unavailable') { node.warn('lever indisponible'); return null; }
const d = new Date(s);
if (isNaN(d.getTime())) { node.warn('lever illisible : ' + s); return null; }
const h = d.getHours() + d.getMinutes() / 60;
node.status({ fill: 'green', shape: 'dot', text: h.toFixed(2) + ' h' });
return { valeurs: { lever_du_soleil: Math.round(h * 100) / 100 } };
