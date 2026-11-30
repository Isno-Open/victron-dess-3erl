// Les deux compteurs sont alimentes en continu par les noeuds victron ci-dessous.
msg.inverterToAcOut = flow.get('cntInverterToAcOut');
msg.acIn1ToAcOut = flow.get('cntAcIn1ToAcOut');
return msg;
