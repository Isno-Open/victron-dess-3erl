// La prevision d'hier a ete publiee avec « retain », donc relue au demarrage.
// La production reelle vient du MPPT : Daily/1 est la journee d'hier.
msg.forecastedKwh = global.get('forecastYesterdayKwh');
msg.producedKwh = flow.get('yieldYesterday');
return msg;
