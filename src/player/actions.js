// What `E` does while sitting in a car.
//
// Pulled out as a pure function so the ordering rules can be tested without a
// renderer. The bug this pins down: with the tank already full, the pill stayed
// on "用油桶加油" and there was no way to step out.

/**
 * Rules, in order:
 *   1. a moving car has no prompt at all;
 *   2. a low tank: pump first, then a full drum;
 *   3. an empty drum and a pump: fill it;
 *   4. otherwise: get out. Always reachable, whatever is in your hands.
 *
 * @param {{speed:number, fuelLevel:number, full:number, empty:number, atPump:boolean}} s
 * @returns {{kind:string}|null}
 */
export function carAction({ speed, fuelLevel, full, empty, atPump }) {
  if (speed >= 1.5) return null;
  if (fuelLevel < 0.999) {
    if (atPump) return { kind: 'pump' };
    if (full > 0) return { kind: 'drum' };
  }
  if (empty > 0 && atPump) return { kind: 'fill' };
  return { kind: 'exit' };
}
