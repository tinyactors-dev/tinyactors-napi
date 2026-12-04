// The "node" datamodel through the package's API, runtime-neutral, for a
// page and a Worker (browser.mjs): a chart with data only and one whose
// scripts declare (each run's own), their logs, where the charts ran, and,
// on a page, the host's realm (a hidden iframe) made at its first chart
// and removed at close().
import { Host, compileCharts } from '../index.mjs';

const SHARED = `<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="node" name="shared" initial="a">
  <datamodel><data id="count" expr="0"/><data id="doc"><item n="1">x</item></data></datamodel>
  <state id="a">
    <transition event="inc"><assign location="count" expr="count + 1"/><log label="count" expr="count + ':' + doc.documentElement.getAttribute('n')"/></transition>
    <transition event="where"><log label="realm" expr="typeof window === 'undefined' ? 'no window' : window === window.top ? 'top' : 'iframe'"/></transition>
  </state>
</scxml>`;

const HELPERS = `<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="node" name="helpers" initial="a">
  <datamodel><data id="total" expr="5"/></datamodel>
  <script>var scratch = 1; function twice(t) { return t * 2; }</script>
  <state id="a">
    <transition event="go"><script>function twice(t) { return t * 2; } total = twice(total) - 4;</script><log label="t" expr="total + ':' + typeof twice + ':' + typeof scratch"/></transition>
  </state>
</scxml>`;

const frames = () => (typeof document === 'undefined' ? null : document.querySelectorAll('iframe[data-tinyactors]').length);

export async function nativeScenario() {
  const logs = [];
  const before = frames();
  const host = new Host([], { system: 'web', datamodels: { node: {} }, log: (entry) => logs.push(`${entry.label}=${entry.text}`) });
  const compiled = compileCharts([{ name: 'shared', text: SHARED }, { name: 'helpers', text: HELPERS }]);
  host.addImage(compiled.image);
  compiled.close();
  const during = frames();
  const shared = host.spawn(host.chart('shared'));
  const helpers = host.spawn(host.chart('helpers'));
  host.send(shared, 'inc');
  host.send(shared, 'inc');
  host.send(shared, 'where');
  host.send(helpers, 'go');
  host.send(helpers, 'go');
  await host.idle();
  host.close();
  return { logs, frames: [before, during, frames()] };
}

// A host nobody closed, on a page: its iframe goes when the collector
// finds the host (the FinalizationRegistry), since the realm holds the
// host only weakly. `gc` is Chromium's (--expose-gc). Answers the iframes
// before, while the host lived, and after.
export async function droppedHost(gc) {
  const before = frames();
  let during;
  await (async () => {
    const host = new Host([], { system: 'web', datamodels: { node: {} } });
    const compiled = compileCharts([{ name: 'shared', text: SHARED }]);
    host.addImage(compiled.image);
    compiled.close();
    host.spawn(host.chart('shared'));
    await host.idle();
    during = frames();
  })();
  for (let i = 0; i < 200 && frames() !== before; i++) {
    gc();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return [before, during, frames()];
}

// What a page under a policy gets: the node datamodel's refusal at the
// host's creation, and a quickjs host that runs, its chart's text
// evaluated by quickjs.
export async function underPolicy() {
  const out = {};
  // a runtime chart ("browser"; "node" the same datamodel) compiles its
  // text with the page's engine: refused at its attach, naming why
  const runtime = compileCharts([{ name: 'b', text: '<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="browser" name="b" initial="s"><state id="s"/></scxml>' }]);
  try {
    const host = new Host([], { system: 'web', datamodels: { browser: {} } });
    try {
      host.addImage(runtime.image);
      out.host = 'attached';
    } catch (error) {
      out.host = [error.status, error.message];
    } finally {
      host.close();
    }
  } finally {
    runtime.close();
  }
  // a portable chart ("ecmascript") runs on QuickJS, inside the module,
  // its modules from the image: nothing evaluated by the page, nothing
  // fetched
  const modules = {
    'lib/pricing.mjs': "import { rate } from './tax.mjs';\nexport function due(net) { return net * (1 + rate); }\n",
    'lib/tax.mjs': 'export const rate = 0.25;\n',
  };
  const lines = [];
  try {
    const host = new Host([], { system: 'web', datamodels: { browser: {}, ecmascript: {} }, log: (entry) => lines.push(entry.text) });
    const portable = compileCharts([{ name: 'q.scxml', text: '<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" name="q" initial="s"><script src="lib/pricing.mjs"/><script src="lib/tax.mjs"/><datamodel><data id="n" expr="[1, 2, 3].map((x) => x * 2)"/></datamodel><state id="s"><onentry><log expr="JSON.stringify(n)"/><log expr="pricing.due(100)"/></onentry></state></scxml>' }],
      { resolver: (base, source) => modules[new URL(source, `https://charts.invalid/${base}`).pathname.slice(1)] });
    host.addImage(portable.image);
    portable.close();
    host.spawn(host.chart('q'));
    await host.idle();
    host.close();
    out.quickjs = lines;
  } catch (error) {
    out.quickjs = [String(error?.stack ?? error)];
  }
  return out;
}

// A snapshot of @tinyactors/node (made by the test's process with the
// addon) restored here: refused by its label, naming the package; and a
// snapshot of this package's own, for the test to restore with the addon.
export async function crossing(addonSnapshot) {
  let refused = null;
  try {
    Host.restore(new Uint8Array(addonSnapshot), [], { system: 't' }).close();
  } catch (error) {
    refused = [error.status, error.message];
  }
  const host = new Host([], { system: 't' });
  const compiled = compileCharts([{ name: 'c.scxml', text: '<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" name="c" initial="s"><state id="s"/></scxml>' }]);
  host.addImage(compiled.image);
  compiled.close();
  host.spawn(host.chart('c'));
  await host.idle();
  const own = Array.from(host.snapshot());
  host.close();
  return { refused, own };
}
