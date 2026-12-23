'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {flight, response, impact, lens, light, burst} = require('../library/techniques/dinamica-y-luz/1/dinamica.cjs');

test('La trayectoria es reproducible y cada contacto pierde energía', () => {
  const f = flight({startMs:1000, height:5, gravity:10, restitution:.5, vx:1});
  assert.equal(f.contacts[0].atMs, 2000);
  assert.equal(f.at(2000).y, 5);
  assert.equal(f.at(2000).vy, -5);
  assert.deepEqual(f.at(2500), {x:1.5, y:3.75, vy:0});
  assert.deepEqual(f.at(10000), f.at(9000));
  assert.equal(f.at(999).y, 0);
  assert.throws(() => flight({startMs:0,height:1,restitution:1}));
  const hit = impact('b', f.contacts[0].atMs, 'assets/b.wav');
  assert.deepEqual(hit.tracks[0].startMs, {$event:hit.event.id});
  assert.equal(impact('silencio',100).tracks.length,0);
  assert.equal(response(1999, 2000), 0);
  assert.ok(response(2050, 2000) > 0);
});

test('La lente conserva la profundidad y las partículas dependen solo del reloj', () => {
  const project = lens({focal:10,focus:5,aperture:1,panX:1});
  assert.equal(project(4,0,-1), null);
  assert.deepEqual(project(4,0,5), {x:6,y:0,scale:2,blur:0});
  assert.equal(project(4,0,10).x,3);
  assert.deepEqual(light([0,0,1],[0,0,-1]), {diffuse:0, sheen:0});
  assert.deepEqual(burst(10,11), []);
  assert.deepEqual(burst(12,11), burst(12,11));
  assert.deepEqual(burst(511,11), []);
});
