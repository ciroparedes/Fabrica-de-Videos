'use strict';

// Analytic flight between contacts. Positions in world units, y positive down.
// Random access lets a partial render start on any frame without warming a solver.
function flight({startMs, height, gravity = 9.81, restitution = .45, vx = 0, friction = .18}) {
  if (![startMs,height,gravity,restitution,vx,friction].every(Number.isFinite) ||
      startMs < 0 || height <= 0 || gravity <= 0 || restitution < 0 || restitution >= 1 || friction < 0)
    throw new RangeError('Parámetros de vuelo inválidos');
  const fall = Math.sqrt(2*height/gravity);
  const contacts = [];
  let t = fall, speed = gravity*fall;
  while (true) {
    contacts.push({atMs: Math.round(startMs + t*1000), t, speed});
    speed *= restitution;
    // Resolve sub-frame bounces into resting contact.
    if (2*speed/gravity < 1/30 || contacts.length === 256) break;
    t += 2*speed/gravity;
  }
  const stop = contacts.at(-1).t;
  function at(ms) {
    const elapsed = Math.max(0,(ms-startMs)/1000);
    const dt = Math.min(Math.max(0,elapsed-stop), friction ? Math.abs(vx)/(friction*gravity) : Infinity);
    const x = vx*(Math.min(elapsed,stop)+dt) - Math.sign(vx)*friction*gravity*dt*dt/2;
    if (elapsed >= stop) return {x, y:height, vy:0};
    const impact = contacts.findLast(c => c.t <= elapsed);
    const u = elapsed-(impact?.t ?? 0);
    const v = impact ? -restitution*impact.speed : 0;
    return {x, y:(impact ? height : 0) + u*(v+.5*gravity*u), vy:v+gravity*u};
  }
  return {at,contacts};
}

// Seconds relative to the same absolute contact for image, light and sound.
function response(ms, atMs, hz = 4, decay = 6) {
  const t = (ms-atMs)/1000;
  return t < 0 ? 0 : Math.exp(-decay*t)*Math.sin(2*Math.PI*hz*t);
}
function impact(id, atMs, file) {
  if (!id || !Number.isInteger(atMs) || atMs < 0) throw new RangeError('Contacto inválido');
  return {event:{id, atMs, kind:'impact', silent:!file},
          tracks:file ? [{id:id+'-sfx',role:'sfx',file,startMs:{$event:id}}] : []};
}
function lens({focal, focus, aperture = 0, panX = 0, panY = 0}) {
  if (!(focal > 0 && focus > 0 && aperture >= 0)) throw new RangeError('Óptica inválida');
  return (x,y,z) => {
    if (z <= 0) return null;
    const scale = focal/z;
    return {x:(x-panX)*scale, y:(y-panY)*scale, scale, blur:aperture*Math.abs(scale-focal/focus)};
  };
}
function light(normal, direction, roughness = .5) {
  const a = Math.hypot(...normal)*Math.hypot(...direction);
  if (!a || !(roughness >= 0 && roughness <= 1)) throw new RangeError('Luz inválida');
  const diffuse = Math.max(0,Math.min(1,normal.reduce((s,n,i)=>s+n*direction[i],0)/a));
  return {diffuse, sheen:Math.pow(diffuse,2+96*(1-roughness)**2)};
}
function burst(ms, atMs, {count=12, speed=1, lifetime=500, gravity=9.81}={}) {
  const t = (ms-atMs)/1000;
  if (t < 0 || t*1000 >= lifetime) return [];
  return Array.from({length:count},(_,i)=>{
    const theta = i*2.39996323, r = speed*(.55+.45*Math.sin(i*12.123)**2);
    return {x:r*t*Math.cos(theta),y:r*t*Math.sin(theta)+gravity*t*t/2,alpha:(1-t*1000/lifetime)**2};
  });
}
module.exports = {flight, response, impact, lens, light, burst};
