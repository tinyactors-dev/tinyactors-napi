// The module and its loaders in node and bun (docs/plan.xml, p5-build):
// both entries load it; a host is made, runs a null-datamodel chart and is
// freed; a throwing import leaves no stack behind, while the same throws
// without the guard do; a trap poisons the instance; the native
// datamodel's entries, txml's tree record, a resolver and the CBOR tokens
// cross. The Chromium page and Worker run the same scenarios
// (browser.test.mjs).
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { run, test } from '../../test/harness.mjs';
import { load } from '../lib/module.mjs';
import * as scenario from './scenario.mjs';

const WASM = new URL('../tinyactors.wasm', import.meta.url);

// What the datamodel import answers the module, for every instance this
// file makes: the close test reads it. The wrapper keeps the constructor's
// prototype, so an instance is still a WebAssembly.Instance.
const datamodelAnswers = [];
const Instance = WebAssembly.Instance;
function RecordingInstance(module, imports) {
  const answer = imports?.ta_web?.datamodel;
  if (answer === undefined) return new Instance(module, imports);
  const recording = (...args) => {
    const status = answer(...args);
    datamodelAnswers.push(status);
    return status;
  };
  return new Instance(module, { ...imports, ta_web: { ...imports.ta_web, datamodel: recording } });
}
RecordingInstance.prototype = Instance.prototype;
WebAssembly.Instance = RecordingInstance;

test('before init() the instance is refused with TA_ERROR_STATE; init.mjs loads it, from a URL too', async () => {
  const state = await import('../lib/state.mjs?before');
  assert.throws(() => state.instance(), { name: 'StateError', status: 'TA_ERROR_STATE' });
  const entry = await import('../init.mjs');
  assert.equal(typeof entry.init, 'function');
  await entry.init(WASM);
  const own = await import('../lib/state.mjs');
  assert.equal(own.instance().poisoned, false);
  await entry.init(); // a second call answers the same instance
});

test('index.mjs loads the module with top-level await', async () => {
  const entry = await import('../index.mjs');
  assert.equal(typeof entry.TinyactorsError, 'function');
  const { instance } = await import('../lib/state.mjs');
  assert.ok(instance().call('ta_web_version') > 0);
});

test('a host is made, runs a null-datamodel chart and is freed', async () => {
  const result = scenario.nullChart(await load());
  assert.deepEqual(result.sends, [{ event: 'hello', target: 'world', processor: 1, session: 1n }]);
  assert.deepEqual(result.turns, ['idle']);
  assert.equal(result.ticksPerSecond, 1e9);
  assert.equal(result.freed, 0);
  assert.equal(result.envDepth, 0);
});

test('a throwing import leaves no stack behind: each one caught, kept, and the depths back at 0', async () => {
  const result = scenario.throwingImports(await load(), 200);
  assert.equal(result.raised, 200);
  assert.equal(result.after, result.before);
  assert.deepEqual([result.hostDepth, result.envDepth, result.last], [0, 0, 'idle']);
});

test('without the guard, a throw through wasm frames leaves stack and a depth behind', async () => {
  const result = scenario.unguardedImports(new WebAssembly.Module(await readFile(WASM)), 10);
  assert.ok(result.thrown >= 1);
  assert.ok(result.after < result.before, `the stack pointer moved: ${result.before} to ${result.after}`);
  assert.ok(result.envDepth > 0);
});

test('a trap poisons the instance: that call and every later one refuse, naming the cause', async () => {
  const result = scenario.trap(await load());
  assert.equal(result.poisoned, true);
  for (const seen of result.seen) {
    assert.equal(seen.status, 'TA_ERROR_STATE');
    assert.equal(seen.cause, 'RuntimeError');
    assert.match(seen.message, /load it again/);
  }
});

test('another instance is not poisoned by one that is', async () => {
  const poisoned = await load();
  scenario.trap(poisoned);
  assert.equal(scenario.nullChart(await load()).sends.length, 1);
});

test('the native datamodel\'s entries reach JavaScript, and its output room comes back as the log\'s text', async () => {
  const result = scenario.forwarding(await load());
  assert.deepEqual(result.logs, [{ label: 'it', text: 'greeting says hello' }]);
  assert.deepEqual(result.entries.slice(0, 3), [1, 3, 'session 1']);
});

test('XML content is a tree record of txml\'s, read in document order', async () => {
  const { status, top } = scenario.xmlTree(await load());
  assert.equal(status, 0);
  assert.equal(top[0].name, 'a');
  assert.deepEqual(top[0].attributes, [['xmlns:x', 'urn:x'], ['x:k', 'v']]);
  assert.deepEqual(top[0].children.map((c) => [c.kind, c.name, c.text]), [[3, '', 'hi'], [8, '', 'c'], [1, 'b', '']]);
});

test('a resolver gives a static src at compile time', async () => {
  const result = scenario.resolving(await load());
  assert.deepEqual(result, { status: 0, asked: [['r.scxml', 'lib.js']], compiled: true });
});

test('values cross as CBOR tokens, both ways', async () => {
  const module = await load();
  const value = { a: [1, -2, 2n ** 60n, -(2n ** 63n), 1.5, 'é ✓', null, true, false], b: { c: '' } };
  assert.deepEqual(scenario.roundTrip(module, value), value);
  assert.deepEqual(scenario.roundTrip(module, new Uint8Array([1, 2, 3])), new Uint8Array([1, 2, 3]));
  assert.throws(() => scenario.roundTrip(module, '\ud800'), { status: 'TA_ERROR_INVALID' });
});

test('an arena gives its chunks back past its cap when the outermost call leaves', async () => {
  const module = await load();
  const scratch = module.scratch;
  module.scoped(scratch, () => module.room(scratch, 2 * 1024 * 1024));
  assert.equal(module.call('ta_web_scratch_reserved', scratch), 0);
  module.scoped(scratch, () => module.room(scratch, 1000));
  assert.ok(module.call('ta_web_scratch_reserved', scratch) > 0, 'under the cap, the chunk stays');
});

test('a closed host answers the destroy of every session: no datamodel call fails while it is freed', async () => {
  // Freeing a host destroys every session, and each destroy calls the
  // native datamodel's import. The host stays registered until the module
  // has freed it, so the import finds its owner and answers TA_OK; an owner
  // gone first made every call throw (and swallow) an error and answer
  // TA_ERROR_EXECUTION: a million of them for a million actors.
  const { compileCharts, Host } = await import('../index.mjs');
  const compiled = compileCharts([{ name: 'idle.scxml', text: `
<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="node" name="idle" initial="s">
  <datamodel><data id="n" expr="0"/></datamodel>
  <state id="s"/>
</scxml>` }]);
  const host = new Host(compiled, { system: 'close', datamodels: { node: {} } });
  compiled.close();
  for (let i = 0; i < 1000; i++) host.spawn('idle');
  await host.idle();
  datamodelAnswers.length = 0;
  host.close();
  assert.ok(datamodelAnswers.length >= 1000, `freeing 1000 actors calls the datamodel for each (${datamodelAnswers.length} calls)`);
  assert.deepEqual([...new Set(datamodelAnswers)], [0], 'every call answers TA_OK');
});

test('datamodels.browser registers the runtime datamodel as "browser" and "node": both charts run, share values and snapshot under "browser"', async () => {
  const { compileCharts, Host, SimulatedClock } = await import('../index.mjs');
  const chart = (datamodel, name, body) => `<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="${datamodel}" name="${name}" initial="s">${body}</scxml>`;
  const compiled = compileCharts([
    { name: 'page.scxml', text: chart('browser', 'page', '<datamodel><data id="seen" expr="[]"/></datamodel><state id="s"><transition event="item"><script>seen.push(_event.data.item.sku)</script><log label="page" expr="JSON.stringify(seen)"/></transition></state>') },
    { name: 'cart.scxml', text: chart('node', 'cart', '<datamodel><data id="item" expr="({sku: \'a1\', price: 3})"/></datamodel><state id="s"><transition event="go"><send targetexpr="_event.data" event="item" namelist="item"/></transition></state>') },
  ]);
  const lines = [];
  const options = { system: 'both', datamodels: { browser: {} }, clock: new SimulatedClock(), log: (entry) => lines.push(entry.text) };
  const host = new Host(compiled, options);
  compiled.close();
  try {
    const page = host.spawn('page');
    host.spawn('cart').send('go', page.address.text);
    await host.idle();
    assert.deepEqual(lines, ['["a1"]'], 'a "node" chart\'s value read by a "browser" chart');
    const restored = Host.restore(host.snapshot(), [], { ...options, clock: new SimulatedClock() });
    try {
      restored.actor(page.id).send('item', { item: { sku: 'b2' } });
      await restored.idle();
      assert.deepEqual(lines, ['["a1"]', '["a1","b2"]'], 'restored with datamodels.browser');
    } finally {
      restored.close();
    }
    assert.throws(() => Host.restore(host.snapshot(), [], { ...options, datamodels: { node: {} } }),
      (error) => error.status === 'TA_ERROR_INVALID', 'a snapshot of "browser" needs datamodels.browser');
  } finally {
    host.close();
  }
  assert.throws(() => new Host([], { system: 'x', datamodels: { browser: {}, node: {} } }), TypeError, 'browser names node too');
});

test('a bundle that leaves import.meta.url undefined imports the module and inits it with a given module', async () => {
  // As wrangler's bundle for a Cloudflare Worker: copies of state.mjs and
  // module.mjs with import.meta.url undefined and errors.mjs by its path.
  const directory = await mkdtemp(join(tmpdir(), 'ta-wasm-bundle-'));
  try {
    const errors = new URL('../lib/errors.mjs', import.meta.url).href;
    for (const name of ['state.mjs', 'module.mjs']) {
      const text = await readFile(new URL(`../lib/${name}`, import.meta.url), 'utf8');
      const bundled = text.replaceAll('import.meta.url', 'undefined').replaceAll("'./errors.mjs'", JSON.stringify(errors));
      assert.notEqual(bundled, text);
      await writeFile(join(directory, name), bundled);
    }
    const state = await import(pathToFileURL(join(directory, 'state.mjs')).href);
    await state.init(await WebAssembly.compile(await readFile(WASM)));
    const result = scenario.nullChart(state.instance());
    assert.deepEqual(result.sends, [{ event: 'hello', target: 'world', processor: 1, session: 1n }]);
    const { load: loadBundled } = await import(pathToFileURL(join(directory, 'module.mjs')).href);
    await assert.rejects(loadBundled(), TypeError, 'without a module, the bundled URL cannot be made');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

await run();
