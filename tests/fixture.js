// Fixed examples keep the checks independent of what a contributor changed on the real map.
'use strict';
const MapData = require('../js/data.js');
const schema = require('../data/schema.json');
const col = MapData.canonical({
  factions: schema.files.factions.protected.map(id => ({ id, name: id, full: id, color: '#ffeedd', desc: 'Fixture' })),
  territories: [{ id: 'core', name: 'Core', faction: 'scg', points: [[50, 50], [250, 50], [250, 250], [50, 250]] }],
  systems: ['a-centauri', 'sol'].map((id, i) => ({
    id, name: id, ru: 'Система ' + i, faction: 'scg', type: 'populated', mult: 1, label: 'a', x: 100 + i * 50, y: 120,
  })),
  gateways: [{ a: 'a-centauri', b: 'sol', kind: 'working' }],
  stubs: [{ a: 'sol', to: [300, 180], kind: 'working' }],
}, schema);
module.exports = { MapData, schema, col, texts: MapData.toFiles(col, schema) };
