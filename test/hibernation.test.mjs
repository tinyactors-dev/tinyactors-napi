// Hibernation (docs/plan.xml, p2-hibernate; translated from
// tinyactors-cpython/tests/test_hibernation.py): sweep, hibernate, the
// store a WAKE loads from and wake, on the datamodel under test. A blob is a Uint8Array
// copied once; a hibernated "node" session leaves nothing in the engine;
// its events and its delayed sends wait in the host until the application
// wakes it; a value outside the value table keeps it resident.
import { Host, SimulatedClock } from '@tinyactors/node';
import { CONFIG, DATAMODEL, ENGINE, equal, hostWith, indexOfBytes, scxml, status, throws, typeError } from './charts.mjs';
import { collect, run, test } from './harness.mjs';

/** The counter: `inc` counts and keeps its data, `report` logs both and
 * the event's name, `wait` sends `later` to itself after a second. */
const counter = ({ exit = '', more = '' } = {}) => scxml('counter', `
  <datamodel>
    <data id="n" expr="0"/>
    <data id="items" expr="[]"/>
  </datamodel>
  <state id="s">
    ${exit}
    <transition event="inc">
      <assign location="n" expr="n + 1"/>
      <assign location="items" expr="items.concat([_event.data])"/>
    </transition>
    <transition event="report">
      <log label="n" expr="n + ' ' + JSON.stringify(items) + ' ' + _event.name"/>
    </transition>
    <transition event="wait">
      <send event="later" delay="1s"/>
    </transition>
    ${more}
  </state>`);

/** A store over a Map, recording the sessions it loads (`wakes`). */
class Store {
  constructor() {
    this.blobs = new Map();
    this.wakes = [];
  }
  /** A blob the test hibernated itself, for an Actor or a session. */
  put(session, blob) { this.blobs.set(typeof session === 'object' ? session.id : session, blob); }
  save(session, blob) { this.blobs.set(session, blob); }
  load(session) {
    this.wakes.push([session]);
    return this.blobs.get(session);
  }
  delete(session) { this.blobs.delete(session); }
}

/** A log handler keeping the lines of each label. */
class Logs {
  constructor() {
    this.lines = [];
    this.handler = (entry) => this.lines.push([entry.label, entry.text]);
  }
  labelled(label) {
    return this.lines.filter(([l]) => l === label).map(([, text]) => text);
  }
}

test('an actor wakes with its variables: the blob is a Uint8Array, one WAKE brings it back', async () => {
  const logs = new Logs();
  const store = new Store();
  const host = hostWith({ counter: counter() }, { log: logs.handler, store });
  const session = host.spawn(host.chart('counter'));
  host.send(session, 'inc', { k: 1 });
  host.send(session, 'inc', 'two');
  await host.idle();
  const blob = host.hibernate(session);
  if (!(blob instanceof Uint8Array) || blob.length === 0) throw new Error('the blob is not a non-empty Uint8Array');
  store.put(session, blob);
  host.send(session, 'report');
  await host.idle();
  equal(store.wakes.length, 1, 'one WAKE');
  equal(store.wakes[0][0], session.id, 'for the session');
  equal(store.blobs.size, 0, 'the blob deleted once it was woken');
  equal(logs.labelled('n').join('|'), '2 [{"k":1},"two"] report', 'its variables survived');
  host.close();
});

test('an actor wakes with its last event: an <onexit> at terminate reads it', async () => {
  const logs = new Logs();
  const exit = '<onexit><log label="exit" expr="_event.name + \' \' + JSON.stringify(_event.data)"/></onexit>';
  const host = hostWith({ counter: counter({ exit }) }, { log: logs.handler });
  const session = host.spawn(host.chart('counter'));
  host.send(session, 'inc', { k: 7 });
  await host.idle();
  const blob = host.hibernate(session);
  host.wake(session, blob);
  host.terminate(session);
  await host.idle();
  equal(logs.labelled('exit').join('|'), 'inc {"k":7}', '_event is the last event');
  host.close();
});

test('events wait until the wake: one WAKE however many come, then they run in order', async () => {
  const logs = new Logs();
  const wakes = [];
  const store = { save() {}, load: (session) => { wakes.push(session); throw new Error('not yet'); }, delete() {} };
  const host = hostWith({ counter: counter() }, { log: logs.handler, store, onHandlerError: () => {} });
  const session = host.spawn(host.chart('counter'));
  await host.idle();
  const blob = host.hibernate(session);
  for (let i = 0; i < 3; i++) host.send(session, 'inc', i);
  host.send(session, 'report');
  await host.idle();
  equal(wakes.length, 1, 'one WAKE');
  equal(logs.labelled('n').length, 0, 'nothing ran');
  host.wake(session, blob);
  await host.idle();
  equal(logs.labelled('n').join('|'), '3 [0,1,2] report', 'they ran in order');
  host.close();
});

test('an actor running a service hibernates, and what the service sends wakes it', async () => {
  const logs = new Logs();
  const store = new Store();
  const invocations = [];
  const services = { svc: (invocation) => { invocations.push(invocation); return {}; } };
  const waiter = scxml('waiter', `
    <state id="s">
      <invoke type="svc" id="call" src="svc:x"/>
      <transition event="answer"><log label="w" expr="'answer ' + _event.data.v"/></transition>
      <transition event="done.invoke.call" target="done"/>
    </state>
    <final id="done"/>`);
  const host = hostWith({ waiter }, { log: logs.handler, store, services });
  const session = host.spawn(host.chart('waiter'));
  await host.idle();
  equal(invocations.length, 1, 'its service started');
  store.put(session, host.hibernate(session)); // the service does not hold it
  invocations[0].sendBack('answer', { v: 7 });
  await host.idle();
  equal(store.wakes.length, 1, 'the service\'s event woke it, from the store');
  equal(logs.labelled('w').join('|'), 'answer 7', 'and it took the event');
  store.put(session, host.hibernate(session));
  invocations[0].done();
  await host.idle();
  equal(store.wakes.length, 2, 'its done woke it again');
  throws(() => host.actor(session.id), status('TA_ERROR_STALE'), 'and it ended');
  host.close();
});

test('without a store the effect is dropped: the actor stays hibernated until wake', async () => {
  const logs = new Logs();
  const host = hostWith({ counter: counter() }, { log: logs.handler });
  const session = host.spawn(host.chart('counter'));
  await host.idle();
  const blob = host.hibernate(session);
  host.send(session, 'report');
  await host.idle();
  equal(logs.labelled('n').length, 0, 'it waits');
  host.wake(session, new Uint8Array(blob).buffer); // an ArrayBuffer is a blob too
  await host.idle();
  equal(logs.labelled('n').join('|'), '0 [] report', 'woken by the application');
  host.close();
});

test('the sweep returns the actors that did not run since the last one', async () => {
  const host = hostWith({ counter: counter() });
  const ref = host.chart('counter');
  const sessions = [0, 1, 2, 3].map(() => host.spawn(ref));
  await host.idle();
  host.sweep(1024, 16); // clears every actor's bit
  host.send(sessions[1], 'inc', 0);
  await host.idle();
  const cold = host.sweep(1024, 16);
  for (const session of cold) if (typeof session !== 'bigint') throw new Error('a session is not a bigint');
  const sorted = (list) => list.map(String).sort().join();
  equal(sorted(cold), sorted([sessions[0].id, sessions[2].id, sessions[3].id]), 'the cold ones');
  equal(host.sweep(1024, 2).length, 2, 'at most limit');
  equal(host.sweep(0, 16).length, 0, 'nothing scanned');
  host.close();
});

test('a delayed send wakes the actor it was sent to when it falls due', async () => {
  const logs = new Logs();
  const store = new Store();
  const clock = new SimulatedClock();
  const more = '<transition event="later"><log label="later" expr="String(n)"/></transition>';
  const host = hostWith({ counter: counter({ more }) }, { log: logs.handler, store, clock });
  const session = host.spawn(host.chart('counter'));
  host.send(session, 'inc', 0);
  host.send(session, 'wait');
  await host.idle();
  store.put(session, host.hibernate(session));
  clock.increment(999);
  await host.idle();
  equal(store.wakes.length, 0, 'not yet due');
  clock.increment(1);
  await host.idle();
  equal(store.wakes.length, 1, 'due: a WAKE');
  equal(logs.labelled('later').join('|'), '1', 'delivered after the wake');
  host.close();
});

test('hibernate refuses an actor with events waiting, and one hibernated already', async () => {
  const host = hostWith({ counter: counter() });
  const session = host.spawn(host.chart('counter'));
  await host.idle();
  host.send(session, 'inc', 1);
  throws(() => host.hibernate(session), status('TA_ERROR_STATE'), 'events waiting');
  await host.idle();
  host.hibernate(session);
  throws(() => host.hibernate(session), status('TA_ERROR_STATE'), 'hibernated already');
  host.close();
});

test('a value outside the table keeps the actor resident, and the error names the variable', async () => {
  const logs = new Logs();
  const chart = scxml('odd', `
    <datamodel><data id="v" expr="0"/></datamodel>
    <state id="s">
      <transition event="odd"><assign location="v" expr="(function () { return [1, 2]; })"/></transition>
      <transition event="report"><log label="v" expr="JSON.stringify(v())"/></transition>
    </state>`);
  const host = hostWith({ odd: chart }, { log: logs.handler });
  const session = host.spawn(host.chart('odd'));
  host.send(session, 'odd');
  await host.idle();
  throws(() => host.hibernate(session), (error) => {
    status('TA_ERROR_UNSUPPORTED')(error);
    if (!/'v'/.test(error.message)) throw new Error(`the message names no variable: ${error.message}`);
  }, 'a function');
  host.send(session, 'report');
  await host.idle();
  equal(logs.labelled('v').join('|'), '[1,2]', 'still resident');
  host.close();
});

test('node: a Map, a class instance, a Date or an XML document in a variable keeps the actor resident', async () => {
  if (DATAMODEL !== 'node') return; // quickjs stores what its engine can
  const odd = (data, assign) => scxml('odd', `
    <datamodel>${data}</datamodel>
    <state id="s"><transition event="odd">${assign}</transition></state>`);
  const charts = ['new Map()', 'new (class Point {})()', 'new Date(0)']
    .map((expr) => odd('<data id="v" expr="0"/>', `<assign location="v" expr="${expr}"/>`));
  charts.push(odd('<data id="v"><doc><item/></doc></data>', '')); // XML content: a DOM
  for (const chart of charts) {
    const host = hostWith({ odd: chart });
    const session = host.spawn(host.chart('odd'));
    host.send(session, 'odd');
    await host.idle();
    throws(() => host.hibernate(session), status('TA_ERROR_UNSUPPORTED'), chart);
    host.close();
  }
});

test('node: a hibernated actor holds nothing in the engine; its values come back with the blob', async () => {
  if (DATAMODEL !== 'node') return; // quickjs's heap is its own malloc
  const chart = scxml('big', `
    <datamodel><data id="big" expr="[]"/></datamodel>
    <state id="s">
      <transition event="fill"><assign location="big" expr="Array.from({length: 4000}, (_, i) => i * 1.5)"/></transition>
      <transition event="report"><log label="sum" expr="String(big.reduce((a, b) => a + b, 0))"/></transition>
    </state>`);
  const logs = new Logs();
  const store = new Store();
  const host = hostWith({ big: chart }, { log: logs.handler, store });
  const ref = host.chart('big');
  const sessions = Array.from({ length: 200 }, () => host.spawn(ref));
  await host.idle();
  await collect();
  const empty = process.memoryUsage().heapUsed;
  for (const session of sessions) host.send(session, 'fill');
  await host.idle();
  await collect();
  const full = process.memoryUsage().heapUsed;
  for (const session of sessions) store.put(session, host.hibernate(session));
  await collect();
  // Bun counts a Buffer's bytes in heapUsed, node does not: the blobs the
  // store keeps are not the actors' (bun:jsc's heapStats, 2026-10-16)
  let blobs = 0;
  for (const blob of store.blobs.values()) blobs += blob.length;
  const after = process.memoryUsage().heapUsed - (globalThis.Bun ? blobs : 0);
  // the arrays (200 of 4000 numbers) leave the engine's heap with their actors
  if (full - empty < 1_000_000) throw new Error(`the arrays took ${full - empty} B of heap only`);
  if (full - after < 0.8 * (full - empty)) throw new Error(`the heap went from ${full} to ${after}, the arrays took ${full - empty}`);
  host.send(sessions[7], 'report');
  await host.idle();
  equal(logs.labelled('sum').join('|'), String(1.5 * (3999 * 4000) / 2), 'woken with its array');
  host.close();
});

test('a chart\'s scripts: an ecmascript blob keeps their globals, a "node" blob holds its <data> only', async () => {
  const chart = DATAMODEL === 'ecmascript'
    ? scxml('scripts', `
    <script>var count = 10; function next(n) { return n + 1; }</script>
    <state id="s">
      <transition event="tick"><script>count = next(count);</script></transition>
      <transition event="report"><log label="count" expr="String(next(count))"/></transition>
    </state>`)
    : scxml('scripts', `
    <datamodel><data id="count" expr="10"/></datamodel>
    <script>var scratch = 1; function next(n) { return n + 1; }</script>
    <state id="s">
      <transition event="tick"><script>function next(n) { return n + 1; } count = next(count);</script></transition>
      <transition event="report"><log label="count" expr="String(count + 1)"/></transition>
    </state>`);
  const logs = new Logs();
  const store = new Store();
  const host = hostWith({ scripts: chart }, { log: logs.handler, store });
  const session = host.spawn(host.chart('scripts'));
  host.send(session, 'tick');
  host.send(session, 'tick');
  await host.idle();
  const blob = host.hibernate(session);
  store.put(session, blob);
  host.send(session, 'report');
  await host.idle();
  equal(logs.labelled('count').join('|'), '13', 'the state kept');
  host.close();
  if (DATAMODEL === 'node') {
    const text = new TextDecoder().decode(blob);
    if (text.includes('scratch') || text.includes('next')) throw new Error('the blob holds a script\'s name');
  }
});

test('node: a blob that holds a name its chart does not declare is refused, naming it', async () => {
  if (DATAMODEL !== 'node') return; // the node datamodel's own, run on its pass
  const chart = scxml('kept', `
    <datamodel><data id="zqvarA" expr="1"/></datamodel>
    <state id="s"><transition event="report"><log label="v" expr="String(zqvarA)"/></transition></state>`);
  const logs = new Logs();
  const host = hostWith({ kept: chart }, { log: logs.handler });
  const session = host.spawn(host.chart('kept'));
  await host.idle();
  const blob = host.hibernate(session);
  // the same chart's blob, its variable renamed: as a blob written before a
  // script's names were its own holds a name the chart does not declare
  const renamed = new Uint8Array(blob);
  const at = indexOfBytes(renamed, new TextEncoder().encode('zqvarA'));
  if (at < 0) throw new Error('the blob does not hold its variable');
  renamed[at + 5] = 'B'.charCodeAt(0);
  throws(() => host.wake(session, renamed), (error) => {
    status('TA_ERROR_INVALID')(error);
    if (!error.message.includes('`zqvarB`') || !error.message.includes('does not declare')) throw new Error(`the message: ${error.message}`);
  }, 'refused, naming it');
  // without the chart that wrote it (a blob from before blobs named theirs), refused too
  const unnamed = new Uint8Array(renamed);
  const chartAt = indexOfBytes(unnamed, new TextEncoder().encode('chart'));
  if (chartAt < 0) throw new Error('the blob does not name its chart');
  unnamed[chartAt + 4] = 's'.charCodeAt(0);
  throws(() => host.wake(session, unnamed), status('TA_ERROR_INVALID'), 'a blob that names no chart');
  host.wake(session, blob);
  host.send(session, 'report');
  await host.idle();
  equal(logs.labelled('v').join('|'), '1', 'its own blob wakes');
  host.close();
});

test('wake refuses an older blob of the session: a store that fell behind loses no state', async () => {
  const logs = new Logs();
  const host = hostWith({ counter: counter() }, { log: logs.handler });
  const session = host.spawn(host.chart('counter'));
  await host.idle();
  const older = host.hibernate(session);
  host.wake(session, older);
  host.send(session, 'inc', 1);
  await host.idle();
  const latest = host.hibernate(session);
  throws(() => host.wake(session, older), status('TA_ERROR_STALE'), 'an earlier blob');
  host.wake(session, latest);
  host.send(session, 'report');
  await host.idle();
  equal(logs.labelled('n').join('|'), '1 [1] report', 'woken from the latest');
  host.close();
});

test('wake refuses another host\'s blob for a session of the same number; a restored host wakes its own', async () => {
  const logs = new Logs();
  const one = hostWith({ counter: counter() }, { log: logs.handler });
  const two = hostWith({ counter: counter() }); // the same config, system id and image
  const session = one.spawn(one.chart('counter'));
  equal(two.spawn(two.chart('counter')).id, session.id, 'the same session number');
  one.send(session, 'inc', 1);
  await one.idle();
  await two.idle();
  const blobOne = one.hibernate(session);
  const blobTwo = two.hibernate(session);
  throws(() => two.wake(session, blobOne), status('TA_ERROR_INVALID'), 'the first host\'s blob in the second');
  throws(() => one.wake(session, blobTwo), status('TA_ERROR_INVALID'), 'and the reverse');
  two.wake(session, blobTwo);
  two.close();
  const snapshot = one.snapshot();
  one.close();
  const restored = Host.restore(snapshot, [], { ...CONFIG, ...ENGINE, log: logs.handler });
  throws(() => restored.wake(session, blobTwo), status('TA_ERROR_INVALID'), 'the second host\'s blob after the restore');
  restored.wake(session, blobOne);
  restored.send(session, 'report');
  await restored.idle();
  restored.close();
  equal(logs.labelled('n').join('|'), '1 [1] report', 'woken in the restored host, with its state');
});

test('wake refuses a blob it cannot read, and a session that is not hibernated', async () => {
  const host = hostWith({ counter: counter() });
  const session = host.spawn(host.chart('counter'));
  await host.idle();
  const blob = host.hibernate(session);
  throws(() => host.wake(session, new TextEncoder().encode('\u0000not a blob')), (error) => {
    if (error.status === undefined) throw error;
  }, 'not a blob');
  host.wake(session, blob);
  throws(() => host.wake(session, blob), (error) => {
    if (error.status === undefined) throw error;
  }, 'awake already');
  throws(() => host.wake(session, 'a string'), typeError, 'not bytes');
  host.close();
});

test('a store whose load throws: its error rejects idle(), and the actor stays hibernated', async () => {
  const host = hostWith({ counter: counter() }, {
    store: { save() {}, load() { throw new Error('store down'); }, delete() {} },
  });
  const session = host.spawn(host.chart('counter'));
  await host.idle();
  host.hibernate(session);
  host.send(session, 'inc', 1);
  let caught;
  await host.idle().catch((error) => (caught = error));
  equal(caught?.message, 'store down', 'the handler\'s error');
  host.close();
});

test('a store whose load returns a promise wakes the actor later, from it', async () => {
  const logs = new Logs();
  const blobs = new Map();
  const host = hostWith({ counter: counter() }, {
    log: logs.handler,
    store: {
      save(session, blob) { blobs.set(session, blob); },
      load: async (session) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return blobs.get(session);
      },
      delete: async (session) => { blobs.delete(session); },
    },
  });
  const session = host.spawn(host.chart('counter'));
  await host.idle();
  blobs.set(session.id, host.hibernate(session));
  host.send(session, 'inc', 5);
  host.send(session, 'report');
  await host.idle();
  for (let i = 0; i < 50 && logs.labelled('n').length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    await host.idle();
  }
  equal(logs.labelled('n').join('|'), '1 [5] report', 'woken from the promise');
  host.close();
});

test('hibernate from a call inside a call outside a turn leaves no batch open', async () => {
  const logs = new Logs();
  const store = new Store();
  const host = hostWith({ counter: counter() }, { log: logs.handler, store });
  const ref = host.chart('counter');
  const a = host.spawn(ref);
  const b = host.spawn(ref);
  await host.idle();
  const item = {
    target: b,
    get event() {
      store.put(a, host.hibernate(a)); // a getter sendMany reads: a call inside a call
      return 'inc';
    },
    data: 1,
  };
  equal(host.sendMany([item]), 1, 'sent');
  await host.idle();
  host.send(a, 'report');
  await host.idle();
  equal(logs.labelled('n').join('|'), '0 [] report', 'the next runs were not refused');
  host.close();
});

test('hibernate from a handler joins the open batch', async () => {
  const store = new Store();
  const logs = new Logs();
  let taken = 0;
  const host = hostWith({ counter: counter() }, {
    store,
    log: (entry) => {
      logs.handler(entry);
      if (taken++ === 0) store.put(entry.session, entry.host.hibernate(entry.session));
      equal(entry.label, 'n', 'the view is still valid after the take');
    },
  });
  const session = host.spawn(host.chart('counter'));
  host.send(session, 'report');
  await host.idle();
  equal(store.blobs.size, 1, 'hibernated from the handler');
  host.send(session, 'report');
  await host.idle();
  equal(logs.labelled('n').length, 2, 'woken and reported again');
  host.close();
});

test('hibernate between turns ends no effect undispatched', async () => {
  let replies = 0;
  const again = () => {
    replies++;
    if (replies < 200) host.hostStats(undefined, again);
  };
  const host = hostWith({ counter: counter() });
  const session = host.spawn(host.chart('counter'));
  await host.idle();
  host.hostStats(undefined, () => {
    throw new Error('stop the turn');
  });
  host.hostStats(undefined, again);
  await host.idle().catch(() => {});
  host.hibernate(session);
  await host.idle();
  equal(replies, 200, 'every reply dispatched');
  host.close();
});

test('sweep, hibernate and wake refuse numbers out of range', async () => {
  const host = hostWith({ counter: counter() });
  for (const [scan, limit] of [[10, -1], [10, 2 ** 32 + 3], [-1, 1], [1.5, 1], [10n, 1], [10, undefined]])
    throws(() => host.sweep(scan, limit), typeError, `sweep(${scan}, ${limit})`);
  for (const session of [-1n, 0n, 0, 1.5, 2 ** 53, 2n ** 64n])
    throws(() => host.wake(session, new Uint8Array(1)), typeError, `wake(${session})`);
  throws(() => host.hibernate(1.5), typeError, 'hibernate(1.5)');
  host.close();
  throws(() => host.sweep(1, 1), status('TA_ERROR_STATE'), 'a closed host');
});

test('a function declared in a transition\'s script, and a \'use strict\' that starts one, hibernate and wake', async () => {
  // node: f is the script's at each run. quickjs: a script is global code, so f is
  // the session's, a function, which no blob holds: hibernate refuses, naming it,
  // and the actor stays resident
  const chart = scxml('blocks', `
    <datamodel><data id="n" expr="0"/></datamodel>
    <state id="s">
      <transition event="go"><script>function f() { return n + 1; } n = f();</script><log label="n" expr="String(n)"/></transition>
      <transition event="strict"><script>'use strict'; try { undeclared = 1; n = -1; } catch (e) { n = 100; }</script>
        <log label="n" expr="String(n)"/></transition>
    </state>`);
  const logs = new Logs();
  const store = new Store();
  const host = hostWith({ blocks: chart }, { log: logs.handler, store });
  const session = host.spawn(host.chart('blocks'));
  host.send(session, 'go');
  await host.idle();
  const hibernate = () => {
    if (DATAMODEL !== 'ecmascript') return store.put(session, host.hibernate(session));
    throws(() => host.hibernate(session), (error) => /'f'.*function/.test(error.message), 'f is not stored');
  };
  hibernate();
  host.send(session, 'go');
  await host.idle();
  host.send(session, 'strict');
  await host.idle();
  hibernate();
  host.send(session, 'go');
  await host.idle();
  host.close();
  equal(logs.labelled('n').join(), '1,2,100,101', 'n across the wakes; the directive applied');
});

await run();
