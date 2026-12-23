import { DOCK_PORTS } from './catalog.js';

export const INPUT_OPEN_SEC = .09;
export const INPUT_PROJECTION_SEC = .29;
const INPUT_VISIBLE_SEC = .48;

export class AssemblyInputs {
  constructor(onSignal) {
    this.onSignal = onSignal;
    this.reset();
  }

  reset() {
    this.slots = new Map(DOCK_PORTS.map(({ officeId }) => [officeId, []]));
  }

  receive(material) {
    this.slots.get(material.officeId)?.push({ material, age: 0 });
  }

  get hasTransfers() {
    for (const transfers of this.slots.values()) {
      if (transfers.length) return true;
    }
    return false;
  }

  step(dt) {
    if (dt <= 0) return;
    for (const [officeId, transfers] of this.slots) {
      if (!transfers.length) continue;
      for (const transfer of transfers) {
        const previous = transfer.age;
        transfer.age += dt;
        if (previous < INPUT_PROJECTION_SEC && transfer.age >= INPUT_PROJECTION_SEC) {
          this.onSignal?.(transfer.material);
        }
      }
      this.slots.set(officeId, transfers.filter(transfer => transfer.age < INPUT_VISIBLE_SEC));
    }
  }
}
