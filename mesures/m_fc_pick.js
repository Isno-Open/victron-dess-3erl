// watt_hours_day porte une entree par jour. On garde celle d'aujourd'hui, pour la
// comparer demain au produit, et celle de demain, pour la regle de charge nocturne.
const w = msg.payload && msg.payload.result ? msg.payload.result.watt_hours_day : null;
if (!w) { node.warn('prevision quotidienne absente'); return null; }
const jours = Object.keys(w).sort();
const auj = jours[0], dem = jours[1];
const kwh = (j) => j && w[j] !== undefined ? w[j] / 1000 : null;
global.set('solarTomorrowKwh', kwh(dem));
msg.valeurs = { prevision_du_jour: kwh(auj) };
node.status({ fill:'green', shape:'dot',
  text: 'auj ' + (kwh(auj)||0).toFixed(1) + ', dem ' + (kwh(dem)||0).toFixed(1) + ' kWh' });
return msg;
