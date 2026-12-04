// The application's logic the charts call, given to the host as its
// modules: `car` for charts/car.scxml and `dispatch` for
// charts/dispatcher.scxml. Each function runs inside the host's run with
// `this` the calling actor's session: it reads the actor's <data> (each a
// copy) and writes back the names it changes. The actors' state stays in
// their <data>, so they hibernate, migrate and are snapshotted as any
// other; these functions hold none.

/** Whether any of `calls` lies beyond `floor` in direction `dir`. */
function beyond(calls, floor, dir) {
  return calls.some((f) => (dir > 0 ? f > floor : f < floor));
}

/** A car's calls: the floors pressed in it and the hall calls it was given. */
export const car = {
  /** Adds `floor` to the car's `carCalls` or `hallCalls` (`list`), once. */
  call(list, floor) {
    const calls = this[list];
    if (!calls.includes(floor)) this[list] = [...calls, floor];
  },

  /** The car serves its floor: that floor leaves both lists. */
  serve() {
    this.carCalls = this.carCalls.filter((f) => f !== this.floor);
    this.hallCalls = this.hallCalls.filter((f) => f !== this.floor);
  },

  /** Whether a call lies ahead of the car in its direction. */
  ahead() {
    return beyond(this.carCalls.concat(this.hallCalls), this.floor, this.dir);
  },

  /** The direction a trip departs in: on, while a call lies ahead, else back. */
  departure() {
    return car.ahead.call(this) ? this.dir : -this.dir;
  },
};

/** The dispatcher's assignment of hall calls to cars. */
export const dispatch = {
  /**
   * Gives each floor of `floors` to the cheapest car in service (its
   * distance, plus two floors for each call it holds), writing the
   * dispatcher's `calls`; returns the orders, and the floors no car could
   * take.
   */
  plan(floors) {
    const status = this.status;
    const calls = this.calls;
    const orders = [];
    const left = [];
    for (const floor of floors) {
      let best = null;
      let bestCost = Infinity;
      for (const name of Object.keys(status).sort()) {
        const s = status[name];
        if (!s.inService) continue;
        const held = Object.values(calls).filter((c) => c === name).length;
        const cost = Math.abs(s.floor - floor) + 2 * held;
        if (cost < bestCost) { best = name; bestCost = cost; }
      }
      const from = calls[floor] ?? null;
      calls[floor] = best;
      if (best === null) left.push(floor);
      else orders.push({ floor, car: best, from });
    }
    this.calls = calls;
    return { orders, left };
  },
};
