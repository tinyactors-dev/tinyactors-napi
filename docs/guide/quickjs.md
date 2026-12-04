# Portable charts are sandboxed: set the limits

A chart says which kind it is with its `datamodel` attribute, and a host
runs the kinds its `datamodels` option registers:

- **A portable chart, `datamodel="ecmascript"`,** runs on QuickJS, a
  separate JavaScript engine compiled into the package, with no I/O at
  all (no timers, no files, no network, nothing of your process) and
  limits on how long an evaluation runs and how much memory the engine
  takes. The same chart runs in every host of every binding: Node.js,
  Bun, a page, Python. Its logic can live in `.mjs` modules the image
  carries ([Modules](#modules)). A host registers it when `datamodels`
  is absent, alone.
- **A runtime chart, `datamodel="node"`,** runs in a `node:vm` context
  of your own engine, V8 under Node.js and JavaScriptCore under Bun: fast,
  its values your engine's, its logic in the host's `modules`
  ([README](../../README.md#modules)). A `vm` context is not a security
  boundary, so its code is trusted code. A host runs it only when
  `datamodels` names `node`.

`datamodels` is the sandbox's boundary: a host for charts you did not
write or do not trust (charts your users upload, charts from another
team's service, charts a program generates) registers `ecmascript` only,
and `addImage` then refuses any chart that declares `"node"`. Set the
limits for it:

```js
import { compileCharts, Host } from '@tinyactors/node';

const compiled = compileCharts([{ name: 'uploaded.scxml', text: `
<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0"
       datamodel="ecmascript" name="uploaded" initial="s">
  <state id="s">
    <transition event="spin"><script>while (true) {}</script></transition>
    <transition event="hog"><script>const hoard = []; for (;;) hoard.push(new Array(1000).fill(1));</script></transition>
    <transition event="peek"><log expr="typeof process + ' ' + typeof require + ' ' + typeof setTimeout"/></transition>
    <transition event="error.execution"><log expr="'stopped: error.execution'"/></transition>
  </state>
</scxml>` }]);

const host = new Host(compiled, {
  system: 'sandbox',
  datamodels: { ecmascript: { maxOps: 1000, memoryLimit: 16 * 1024 * 1024 } },
  log: (entry) => console.log(entry.text),
});
compiled.close();

const actor = host.spawn('uploaded');
actor.send('spin');
actor.send('hog');
actor.send('peek');
await host.idle();
host.close();
```

```output
stopped: error.execution
stopped: error.execution
undefined undefined undefined
```

An evaluation that runs too long or asks for too much memory is stopped,
and the actor gets `error.execution`, as for any expression that throws;
it goes on with its next event.

## The limits

`options.datamodels.ecmascript`:

| Option | Default | What it bounds |
|---|---|---|
| `maxOps` | 10,000 | the engine's interrupt checks one evaluation may make before it is stopped |
| `memoryLimit` | 1 GiB (`2 ** 30`) | bytes for the whole engine, every actor of the host together |
| `stackLimit` | the engine's | bytes of native stack for JavaScript |
| `realm` | `'shared'` | `'isolated'` gives every actor a context of its own (below) |

The default `memoryLimit` keeps a runaway allocation from taking the
process: a loop that allocates ends in `error.execution` once the engine
holds 1 GiB, where without a limit it would grow until the system killed
the process. It is sized for a host of tens of thousands of resident
actors (40,000 take about 112 MB of engine heap); a host meant to keep
more resident sets a larger one, and `Number.MAX_SAFE_INTEGER` is as
good as none. For untrusted charts set both `maxOps` and a
`memoryLimit` of your own, as small as their real work allows. `maxOps` is
not time: it counts the engine's interrupt checks, one for every 10,000
jumps and calls QuickJS counts down, and how long a check takes depends
on the code between them. The time a looping evaluation holds
the host (and every host of the thread, since they share it), measured
on x86_64 Linux, Intel Xeon @ 2.10GHz, node 22 and bun 1.4.1 alike
(2026-10-18):

| Loop | `maxOps: 200` | `1000` | `10_000`, the default | 1,000,000 |
|---|---|---|---|---|
| `while (true) {}` | 6 ms | 27 to 39 ms | 260 ms | 26 s |
| `while (_event.data.value !== null) {}` | 50 ms | 240 to 250 ms | 2.5 to 2.7 s | about 256 s |

So a check costs 26 to 250 microseconds here, and the default lets one
runaway evaluation stop the process's hosts for a quarter of a second to
a few seconds. Choose `maxOps`
by the longest stall your other actors can take: a few hundred (5 to 50
ms) for a service that answers requests, 1000 (about 25 to 250 ms) for
background work, and measure your own charts' real work against it,
since an evaluation that needs more checks than `maxOps` fails every
time. `maxOps` does not bound memory: a loop that allocates can take
gigabytes in fewer checks, which `memoryLimit` stops. An evaluation
stopped by `maxOps` gets `error.execution` with `_event.data.reason`
`'fuel'`, one stopped by `memoryLimit` `'memory'`.

## Realms

By default (`realm: 'shared'`) every actor is a global object of its own
in the host's one context: its variables, and the names its scripts
declare, are its own, and the functions a chart-level `<script>`
declares are made once for the chart and shared by its actors. The
builtins (`Math`, `Array.prototype`, ...) are shared by every actor of
the host: a chart that changes one changes it for the others. With `realm: 'isolated'` every actor gets a context of
its own, at the cost of its memory, so no chart sees another's changes.

## Modules

A portable chart declares its modules with a chart-level
`<script src="...">` ending in `.mjs`: the compile call reads each
through its resolver and stores it in the image, and QuickJS compiles it
when the chart is attached. A module may import another the image's
charts declare (by a path relative to it); nothing is read at run time.
The chart sees each module by its file's name, without the extension:

```js
import { compileCharts, Host } from '@tinyactors/node';

const files = {
  'cart.scxml': `
<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0"
       datamodel="ecmascript" name="cart" initial="open">
  <script src="lib/pricing.mjs"/>
  <script src="lib/tax.mjs"/>
  <datamodel><data id="net" expr="0"/></datamodel>
  <state id="open">
    <transition event="add"><assign location="net" expr="pricing.add(net, _event.data.price)"/></transition>
    <transition event="checkout"><log expr="'due ' + pricing.due(net)"/></transition>
  </state>
</scxml>`,
  'lib/pricing.mjs': `import { rate } from './tax.mjs';
export function add(net, price) { return net + price; }
export function due(net) { return net * (1 + rate); }`,
  'lib/tax.mjs': 'export const rate = 0.25;',
};
// a src relative to the file that names it
const resolver = (base, source) => files[new URL(source, `file:///${base}`).pathname.slice(1)];
const compiled = compileCharts([{ name: 'cart.scxml', text: files['cart.scxml'] }], { resolver });
const host = new Host(compiled, { system: 'shop', log: (entry) => console.log(entry.text) });
compiled.close();

const cart = host.spawn('cart');
cart.send('add', { price: 40 });
cart.send('add', { price: 60 });
cart.send('checkout');
await host.idle();
host.close();
```

```output
due 125
```

An import of a module no chart declares refuses the image at
`addImage`, naming it, and so does a `.mjs` declared by a `"node"`
chart. A module's own state (a `let` at its top) is shared by the
image's actors and never stored: hibernation, migration and a snapshot
keep an actor's `<data>`, and a restored host starts its modules over.
State that must survive belongs in `<data>`.

## What differs from the "node" datamodel

The same SCXML runs on both, and what a chart can observe is the same
SCXML. Around the edges:

- **Hibernation stores more.** QuickJS writes its own values into a blob:
  `Date`, `Map`, `Set`, typed arrays and object graphs with cycles come
  back, and a class's instance comes back as a plain object. A function
  in a variable still keeps the actor in memory
  ([Hibernation](hibernation.md)).
- **Values cross by encoding.** Event data and spawn params are converted
  to the engine's values and back, through the same value table
  ([README](../../README.md#values)). What a chart sends follows
  JavaScript's rules for a value sent elsewhere: a key holding
  `undefined` is dropped and an array's `undefined` is `null`, where the
  `"node"` datamodel keeps both.
- **Scripts declare differently.** On `"ecmascript"` a chart-level
  `<script>` runs as global code in the actor's context, its
  declarations the actor's own; on `"node"` every `<script>` is a
  function body ([Writing charts](charts.md#scripts)).
- **Its costs differ.** In the repository's measurements most operations
  cost less on quickjs, and an idle actor takes less memory
  ([Capacity and memory](capacity.md)).

`host.quickjsHeapBytes` is the engine's heap in bytes, every actor's
together, for an operator watching it against `memoryLimit`; it is
`undefined` on a host that does not register `ecmascript` and once the
host is closed.
`host.quickjsHeapBlocks` is the number of blocks those bytes are in: the
C library keeps a header of two words (16 B on a 64-bit machine) beside
each, so the engine holds `quickjsHeapBytes + 16 × quickjsHeapBlocks` of
the process's memory.
