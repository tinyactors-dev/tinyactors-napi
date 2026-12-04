// The host's modules (options.modules): the application's synchronous
// functions a "node" chart calls by the module's name, with `this` a
// revocable view of the session, values copied both ways. On the
// "ecmascript" datamodel the option is refused: QuickJS charts get their
// modules from the image (portable .mjs files).
import { compileCharts, Host, SimulatedClock } from '@tinyactors/node';
import { CONFIG, DATAMODEL, ENGINE, equal, hostWith, image, scxml, status, throws, typeError } from './charts.mjs';
import { run, test } from './harness.mjs';

const node = DATAMODEL === 'node';

/** A cart that prices its items with the host's `pricing` module, and
 * logs what it saw; `poke` runs `script` in a transition. */
const cart = (script = '') => scxml('cart', `
  <datamodel>
    <data id="items" expr="[{sku: 'a', price: 100}, {sku: 'b', price: 25}]"/>
    <data id="due" expr="0"/>
    <data id="note"/>
  </datamodel>
  <state id="s">
    <transition event="price">
      <assign location="due" expr="pricing.total(items, _event.data)"/>
      <log label="due" expr="due"/>
    </transition>
    <transition event="poke"><script>${script}</script></transition>
    <transition event="report"><log label="report" expr="JSON.stringify({due, note, items})"/></transition>
    <transition event="error.execution"><log label="error" expr="_event.data.message"/></transition>
  </state>`);

const pricing = {
  total(items, discount) {
    return items.reduce((sum, item) => sum + item.price, 0) - (discount ?? 0);
  },
};

/** A host of `charts` with `modules`, its log lines kept as "label: text". */
function withModules(charts, modules, options = {}) {
  const lines = [];
  const host = hostWith(charts, { modules, log: (entry) => lines.push(`${entry.label}: ${entry.text}`), ...options });
  return { host, lines };
}

test('modules: a chart calls a module\'s function by its name; its arguments and result are copies', async () => {
  if (!node) {
    throws(() => hostWith({ cart: cart() }, { modules: { pricing } }), typeError, 'modules on ecmascript');
    return;
  }
  const seen = [];
  const { host, lines } = withModules({ cart: cart('note = pricing.keep(items); items[0].price = 1') }, {
    pricing: {
      ...pricing,
      keep(items) {
        seen.push(items);
        items.push({ sku: 'z', price: 0 }); // the chart's items are not the module's
        return seen[0];
      },
    },
  });
  try {
    const actor = host.spawn('cart');
    actor.send('price', 5);
    actor.send('poke');
    actor.send('report');
    await host.idle();
    equal(lines[0], 'due: 120', 'the result');
    equal(lines[1], 'report: {"due":120,"note":[{"sku":"a","price":100},{"sku":"b","price":25},{"sku":"z","price":0}],' +
      '"items":[{"sku":"a","price":1},{"sku":"b","price":25}]}', 'copied both ways');
    equal(seen[0][0].price, 100, 'the module\'s copy is its own');
    equal(Array.isArray(seen[0]), true, 'made with the application\'s constructors');
  } finally {
    host.close();
  }
});

test('modules: `this` reads the session and writes its declared names only, and is revoked after the call', async () => {
  if (!node) return;
  let kept;
  const { host, lines } = withModules({ cart: cart('pricing.mark("vip")') }, {
    pricing: {
      mark(note) {
        kept = this;
        const read = [this.due, this.items.length, typeof this.In, this._sessionid !== undefined].join(',');
        this.note = `${note} ${read}`;
        for (const write of [() => { this.undeclared = 1; }, () => { this._event = 1; }, () => { delete this.due; },
          () => Object.defineProperty(this, 'due', { value: 1 }), () => Object.setPrototypeOf(this, null)]) {
          try {
            write();
            this.note += ' wrote';
          } catch (error) {
            if (!(error instanceof TypeError)) throw error;
          }
        }
        this.items.push({ sku: 'x', price: 9 }); // a copy: the session's list is not changed
      },
    },
  });
  try {
    const actor = host.spawn('cart');
    actor.send('poke');
    actor.send('report');
    await host.idle();
    equal(lines[0], 'report: {"due":0,"note":"vip 0,2,function,true","items":[{"sku":"a","price":100},{"sku":"b","price":25}]}', 'the view');
    throws(() => kept.due, (error) => error instanceof TypeError, 'revoked');
  } finally {
    host.close();
  }
});

test('modules: a thenable result, a throw and a missing module are the call\'s error.execution', async () => {
  if (!node) return;
  const { host, lines } = withModules({ cart: cart('pricing[_event.data]()') }, {
    pricing: {
      later() { return Promise.resolve(1); },
      thenable() { return { then() {} }; },
      fails() { throw new RangeError('no price'); },
    },
  });
  const missing = withModules({ cart: cart('discounts.apply(1)') }, { pricing });
  try {
    const actor = host.spawn('cart');
    for (const name of ['later', 'thenable', 'fails']) actor.send('poke', name);
    await host.idle();
    equal(lines.length, 3, 'three errors');
    equal(/^TypeError: pricing\.later returned a thenable/.test(lines[0].slice('error: '.length)), true, lines[0]);
    equal(/^TypeError: pricing\.thenable returned a thenable/.test(lines[1].slice('error: '.length)), true, lines[1]);
    equal(lines[2], 'error: RangeError: no price', 'a throw');
    missing.host.spawn('cart').send('poke');
    await missing.host.idle();
    equal(/discounts/.test(missing.lines[0]) && /ReferenceError/.test(missing.lines[0]), true, missing.lines[0]);
  } finally {
    host.close();
    missing.host.close();
  }
});

test('modules: an async or generator function is refused at the host\'s creation, naming it', () => {
  const engine = node ? ENGINE : { datamodels: { node: {} } };
  for (const [fn, kind] of [[async () => 1, 'an async function'], [function* g() {}, 'a generator function'],
    [async function* g() {}, 'an async generator function']]) {
    throws(() => new Host(image({ cart: cart() }), { ...CONFIG, ...engine, modules: { pricing: { ...pricing, fn } } }),
      (error) => error instanceof TypeError && error.message.startsWith(`modules.pricing.fn is ${kind}`), kind);
  }
  throws(() => new Host(image({ cart: cart() }), { ...CONFIG, ...engine, modules: [] }), typeError, 'an array');
});

test('modules: a module named like a declared name, a system variable, In or a global refuses the chart, naming both', () => {
  if (!node) return;
  for (const [name, said] of [['items', 'the chart declares items'], ['_sessionid', 'system variable _sessionid'],
    ['In', 'system variable In'], ['JSON', 'the global JSON']]) {
    throws(() => hostWith({ cart: cart() }, { modules: { [name]: pricing } }),
      (error) => status('TA_ERROR_UNSUPPORTED')(error) && error.message.includes('chart `cart`') && error.message.includes(said), name);
  }
});

test('modules: a module\'s call into its own host is refused with TA_ERROR_STATE; another host is called', async () => {
  if (!node) return;
  const other = hostWith({ cart: cart() });
  const refusals = [];
  let host;
  const made = withModules({ cart: cart('note = pricing.call()') }, {
    pricing: {
      call() {
        try {
          host.spawn('cart');
        } catch (error) {
          refusals.push(error.status);
        }
        return other.spawn('cart').id > 0n;
      },
    },
  });
  host = made.host;
  try {
    const actor = host.spawn('cart');
    actor.send('poke');
    actor.send('report');
    await host.idle();
    equal(refusals.join(), 'TA_ERROR_STATE', 'its own host');
    equal(made.lines[0].includes('"note":true'), true, made.lines[0]);
  } finally {
    host.close();
    other.close();
  }
});

test('modules: a session that calls them hibernates, migrates and is snapshotted as any other', async () => {
  if (!node) return;
  const clock = new SimulatedClock();
  const { host, lines } = withModules({ cart: cart('note = pricing.total(items, 0)') }, { pricing }, { clock });
  try {
    const actor = host.spawn('cart');
    actor.send('poke');
    await host.idle();
    const blob = host.hibernate(actor);
    host.wake(actor, blob);
    actor.send('price', 25);
    await host.idle();
    const snapshot = host.snapshot();
    const restored = Host.restore(snapshot, [], { ...CONFIG, ...ENGINE, modules: { pricing }, clock: new SimulatedClock(),
      log: (entry) => lines.push(`restored ${entry.label}: ${entry.text}`) });
    try {
      restored.actor(actor.id).send('price', 0);
      await restored.idle();
    } finally {
      restored.close();
    }
    host.addImage(image({ cart: cart('note = pricing.total(items, 1)') }));
    await host.migrate({ chart: 'cart' });
    await host.idle();
    actor.send('poke');
    actor.send('report');
    await host.idle();
    equal(lines.join('|'), 'due: 100|restored due: 125|report: {"due":100,"note":124,' +
      '"items":[{"sku":"a","price":100},{"sku":"b","price":25}]}', 'hibernated, restored, migrated');
  } finally {
    host.close();
  }
});

// core's fixture of a portable chart with modules (tinyactors-core/tests/run/portable-modules)
const FIXTURE = new URL('../../tinyactors-core/tests/run/portable-modules/', import.meta.url);

/** The fixture's cart compiled with its modules, declaring `datamodel`
 * (its own, "ecmascript", or another). */
function fixture(datamodel) {
  const { readFileSync } = process.getBuiltinModule('node:fs');
  const read = (path) => readFileSync(new URL(path, FIXTURE), 'utf8');
  const text = read('cart.scxml').replace('datamodel="ecmascript"', `datamodel="${datamodel}"`);
  // a src relative to the document that names it
  const resolver = (base, source) => read(new URL(source, new URL(base, FIXTURE)).pathname.slice(FIXTURE.pathname.length));
  const compiled = compileCharts([{ name: 'cart.scxml', text }], { resolver });
  try {
    return compiled.image;
  } finally {
    compiled.close();
  }
}

test('portable modules: core\'s fixture runs an ecmascript cart\'s .mjs modules from the image', async () => {
  const done = [];
  const host = new Host(fixture('ecmascript'), { ...CONFIG, datamodels: { ecmascript: {} }, onDone: (actor, data) => done.push(data) });
  try {
    const first = host.spawn('cart', { name: 'cart-1' });
    for (const price of [40, 'free', 60]) first.send('item.added', { price });
    first.send('checkout');
    await host.idle();
    const second = host.spawn('cart', { name: 'cart-2' });
    second.send('item.added', { price: 10 });
    second.send('checkout');
    await host.idle();
    equal(JSON.stringify(done), '[{"due":125,"receipt":1},{"due":12.5,"receipt":2}]', 'the done data');
  } finally {
    host.close();
  }
});

test('portable modules: a "node" chart that declares a .mjs is refused at addImage, naming the file', () => {
  throws(() => new Host(fixture('node'), { ...CONFIG, datamodels: { node: {} } }), (error) => status('TA_ERROR_UNSUPPORTED')(error) &&
    error.message.includes('chart `cart`: `lib/pricing.mjs` (line 3): a `.mjs` file is a portable module of an `"ecmascript"` chart; ' +
      'a `"node"` chart gets its modules from the host\'s `modules`'), 'the refusal');
});

await run();
