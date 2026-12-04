// The ECMAScript datamodels (docs/plan.xml, p1-datamodel; AGENTS.md, "The
// "node" datamodel" and "Rules the suite cannot see"): what a chart sees,
// on the datamodel the test task names (both pass the same cases), and
// what only the "node" one has (its contexts, its realm, its copies, its
// scripts as function bodies). A chart reports through <log>, which the log handler collects.
import { Host, TinyactorsError } from '@tinyactors/node';
import { DATAMODEL, equal, hostWith, image, processor, scxml, status, throws } from './charts.mjs';
import { run, test } from './harness.mjs';

const NATIVE = { datamodels: { node: {} } };

/** A host on the datamodel under test running `charts`, its <log> lines
 * as `label: text`. */
function logging(charts, options = {}) {
  const lines = [];
  const host = hostWith(charts, { ...options, log: (entry) => lines.push(`${entry.label}: ${entry.text}`) });
  return { host, lines };
}

/** The lines of one actor of `chart` (named `c`), after `events`. */
async function lines(chart, events = [], { params, ...options } = {}) {
  const { host, lines: logged } = logging({ c: chart }, options);
  try {
    const session = host.spawn(host.chart('c'), params !== undefined ? { params } : undefined);
    await host.idle();
    for (const [event, data] of events) {
      host.send(session, event, data);
      await host.idle();
    }
    return logged;
  } finally {
    host.close();
  }
}

function same(actual, expected, what) {
  equal(JSON.stringify(actual), JSON.stringify(expected), what);
}

test('the scope refuses an undeclared assignment, a system variable and _event', async () => {
  const chart = scxml('c', `
    <datamodel><data id="v" expr="1"/></datamodel>
    <state id="s">
      <onentry>
        <raise event="bound"/>
      </onentry>
      <transition event="bound" target="t"/>
    </state>
    <state id="t">
      <onentry>
        <assign location="undeclared" expr="1"/>
        <log label="not here" expr="1"/>
      </onentry>
      <transition event="error.execution" target="u"><log label="undeclared" expr="typeof undeclared"/></transition>
    </state>
    <state id="u">
      <onentry><assign location="_sessionid" expr="'x'"/></onentry>
      <transition event="error.execution" target="w"><log label="sessionid" expr="_sessionid !== 'x'"/></transition>
    </state>
    <state id="w">
      <onentry><assign location="_event" expr="1"/></onentry>
      <transition event="error.execution" target="x"><log label="event" expr="_event.name"/></transition>
    </state>
    <state id="x">
      <onentry><script>'use strict'; undeclaredToo = 2</script></onentry>
      <transition event="error.execution" target="y"><log label="script" expr="typeof undeclaredToo"/></transition>
    </state>
    <state id="y">
      <onentry><script>'use strict'; _name = 'y'</script><assign location="v" expr="v + 1"/></onentry>
      <transition event="error.execution" target="z"><log label="name" expr="v"/></transition>
    </state>
    <final id="z"/>`);
  same(await lines(chart), ['undeclared: undefined', 'sessionid: true', 'event: error.execution', 'script: undefined', 'name: 1'],
    'each refusal an error.execution, the rest of its block skipped');
});

test('a syntax error is its own evaluation\'s error.execution: the chart\'s other expressions run', async () => {
  const chart = scxml('c', `
    <datamodel><data id="v" expr="2"/></datamodel>
    <state id="s">
      <transition cond="v ===" target="bad"/>
      <transition cond="v === 2" target="t"/>
    </state>
    <state id="t"><onentry><log label="v" expr="v * 21"/></onentry></state>
    <state id="bad"/>`);
  same(await lines(chart), ['v: 42'], 'the malformed condition false, the next one taken');
});

test('In() reads the session\'s configuration', async () => {
  const chart = scxml('c', `
    <parallel id="p">
      <state id="a"><state id="a1"><onentry><log label="in" expr="[In('a1'), In('b1'), In('nowhere'), In('p')].join()"/></onentry></state></state>
      <state id="b"><state id="b1"/></state>
    </parallel>`, { initial: 'p' });
  same(await lines(chart), ['in: true,false,false,true'], 'In()');
});

test('<foreach> declares its item and index, and walks the items it began with', async () => {
  const chart = scxml('c', `
    <datamodel><data id="list" expr="[1, 2, 3]"/><data id="sum" expr="0"/></datamodel>
    <state id="s">
      <onentry>
        <foreach array="list" item="item" index="index">
          <assign location="sum" expr="sum + item * 10 + index"/>
          <script>list.push(0)</script>
        </foreach>
        <log label="sum" expr="sum"/>
        <log label="declared" expr="[item, index, list.length].join()"/>
      </onentry>
    </state>`);
  same(await lines(chart), ['sum: 63', 'declared: 3,2,6'], 'three items, the pushed ones not walked');
});

test('ecmascript: a script is global code: a chart-level script\'s functions and vars are the session\'s (W3C 452, 303)', async () => {
  if (DATAMODEL !== 'ecmascript') return; // a "node" script is a function body: the next tests
  const chart = scxml('c', `
    <datamodel><data id="foo" expr="0"/></datamodel>
    <script>
      var count = 0;
      count = count + 5;
      function Thing() { this.bar = 0; }
      function twice(x) { return 2 * x; }
    </script>
    <state id="s">
      <onentry>
        <assign location="foo" expr="new Thing()"/>
        <assign location="foo.bar" expr="twice(3)"/>
        <script>count = twice(count + 1)</script>
        <log label="globals" expr="[count, foo.bar, typeof Thing].join()"/>
      </onentry>
      <transition event="again"><script>var seen = (typeof seen === 'number' ? seen : 0) + 1; count = twice(count)</script><log label="again" expr="count + ' ' + seen"/></transition>
    </state>`);
  same(await lines(chart, [['again'], ['again']]), ['globals: 12,6,function', 'again: 24 1', 'again: 48 2'], 'one session');
});

test('the node datamodel: a script is a function body: its var, let, const, class and function are its run\'s own', async () => {
  if (DATAMODEL !== 'node') return; // the node datamodel's own, run on its pass
  const chart = scxml('c', `
    <datamodel><data id="n" expr="0"/></datamodel>
    <script>var count = 5; function helper() { return 1; } const LIMIT = 2;</script>
    <state id="s">
      <onentry><log label="chart" expr="[typeof count, typeof helper, typeof LIMIT].join()"/></onentry>
      <transition event="go"><script>
        var k = n + 1; let j = k; const one = 1; class K { get v() { return j; } }
        function f() { return new K().v * one; }
        n = f();
      </script><log label="n" expr="[n, typeof k, typeof j, typeof one, typeof K, typeof f].join()"/></transition>
    </state>`);
  same(await lines(chart, [['go'], ['go']], NATIVE),
    ['chart: undefined,undefined,undefined', 'n: 1,undefined,undefined,undefined,undefined,undefined',
      'n: 2,undefined,undefined,undefined,undefined,undefined'],
    'each run declares its own; the session keeps its <data>');
});

test('the node datamodel: an assignment to a name the session does not declare is error.execution', async () => {
  if (DATAMODEL !== 'node') return; // the node datamodel's own, run on its pass
  const chart = scxml('c', `
    <datamodel><data id="n" expr="0"/></datamodel>
    <state id="s">
      <transition event="go"><script>count = n + 1;</script></transition>
      <transition event="declared"><script>n = n + 1;</script><log label="n" expr="n + ' ' + typeof count"/></transition>
      <transition event="error.execution"><log label="error" expr="/^ReferenceError: .*count/.test(_event.data.message)"/></transition>
    </state>`);
  same(await lines(chart, [['go'], ['declared']], NATIVE), ['error: true', 'n: 1 undefined'],
    'a ReferenceError naming it, the declared name assigned');
});

test('error.execution says why: the exception\'s text, or no data for a failure the host decides', async () => {
  const chart = scxml('c', `
    <state id="s">
      <transition event="go"><script>throw new Error('boom')</script></transition>
      <transition event="type"><send event="x" type="urn:nosuch"/></transition>
      <transition event="error.execution"><log label="why" expr="_event.data === undefined ? 'none' : _event.data.reason + ': ' + _event.data.message"/></transition>
    </state>`);
  same(await lines(chart, [['go'], ['type']]), ['why: exception: Error: boom', 'why: none'], 'a throw, an unknown type');
});

test('a chart that declares nothing: its sessions\' variables are their own', async () => {
  const chart = scxml('c', `
    <datamodel><data id="n" expr="0"/></datamodel>
    <state id="s"><transition event="inc"><assign location="n" expr="n + 1"/><log label="n" expr="_sessionid + ':' + n"/></transition></state>`);
  const { host, lines: logged } = logging({ c: chart });
  const a = host.spawn(host.chart('c'));
  const b = host.spawn(host.chart('c'));
  for (const session of [a, a, b]) host.send(session, 'inc');
  await host.idle();
  host.close();
  same(logged.sort(), [`n: ${a.id}:1`, `n: ${a.id}:2`, `n: ${b.id}:1`].sort(), 'counts per session');
});

test('the system variables are each session\'s own, _ioprocessors one object per session', async () => {
  const chart = scxml('c', `
    <state id="s"><onentry>
      <log label="sv" expr="JSON.stringify([_sessionid, _name, _ioprocessors, _ioprocessors === _ioprocessors, Object.isFrozen(_ioprocessors)])"/>
    </onentry></state>`);
  const { host, lines: logged } = logging({ c: chart }, { ioProcessors: { 'urn:out': processor(() => {}) } });
  const a = host.spawn(host.chart('c'));
  const b = host.spawn(host.chart('c'), { name: 'named' });
  const c = host.spawn(host.chart('c'));
  await host.idle();
  host.close();
  const seen = logged.map((line) => JSON.parse(line.slice('sv: '.length)));
  equal(seen.length, 3, 'three sessions');
  for (const [i, session] of [a, b, c].entries()) {
    const [sessionid, , processors, same, frozen] = seen.find(([id]) => id === String(session.id));
    equal(sessionid, String(session.id), `session ${i}: _sessionid`);
    const scxmlType = Object.keys(processors).find((type) => type.endsWith('#SCXMLEventProcessor'));
    equal(processors[scxmlType].location.endsWith(`#_scxml_${session.id}`), true, `session ${i}: its own location`);
    equal(processors.scxml.location, processors[scxmlType].location, `session ${i}: the short name`);
    equal('urn:out' in processors, true, `session ${i}: the config's processor`);
    equal(same, true, `session ${i}: one object`);
    if (DATAMODEL === 'node') equal(frozen, true, `session ${i}: frozen`); // quickjs's is not
  }
  equal(seen.find(([id]) => id === String(b.id))[1], 'named', 'the spawn\'s name');
});

test('XML content is a document: elements, attributes, text, and a copy of it in a send', async () => {
  const chart = scxml('c', `
    <datamodel>
      <data id="books"><books xmlns=""><book title="one"/><book title="two">Two &amp; more</book></books></data>
      <data id="json">{"a": [1, 2]}</data>
      <data id="text">  some   spaced
        text  </data>
    </datamodel>
    <state id="s">
      <onentry>
        <log label="titles" expr="books.getElementsByTagName('book').map(function (b) { return b.getAttribute('title'); }).join()"/>
        <log label="root" expr="books.documentElement.nodeName + ' ' + books.documentElement.childNodes.length"/>
        <log label="text" expr="books.getElementsByTagName('book')[1].textContent"/>
        <log label="missing" expr="books.getElementsByTagName('book')[0].getAttribute('nope')"/>
        <log label="json" expr="json.a[1]"/>
        <log label="string" expr="'[' + text + ']'"/>
        <send event="echo"><content expr="books"/></send>
      </onentry>
      <transition event="echo">
        <log label="copied" expr="_event.data !== books"/>
        <log label="received" expr="_event.data.getElementsByTagName('book')[1].getAttribute('title')"/>
      </transition>
    </state>`);
  same(await lines(chart), [
    'titles: one,two',
    'root: books 2',
    'text: Two & more',
    'missing: null',
    'json: 2',
    'string: [some spaced text]',
    `copied: ${DATAMODEL === 'node'}`, // quickjs shares values within its runtime; the native one copies
    'received: two',
  ], 'the document');
});

test('XML content larger than the parser\'s 4 KB input window is read whole', async () => {
  // txml reads a document through an input window (src/datamodel/dom.c:
  // 4096 B) that a larger one streams through
  const items = Array.from({ length: 600 }, (_, i) => `<b i="${i}">item ${i}</b>`).join('');
  const chart = scxml('c', `
    <datamodel><data id="big"><a xmlns="">${items}</a></data></datamodel>
    <state id="s">
      <onentry>
        <log label="count" expr="big.getElementsByTagName('b').length"/>
        <log label="last" expr="big.getElementsByTagName('b')[599].getAttribute('i') + ' ' + big.getElementsByTagName('b')[599].textContent"/>
      </onentry>
    </state>`);
  if (items.length < 3 * 4096) throw new Error(`the content is ${items.length} B`);
  same(await lines(chart), ['count: 600', 'last: 599 item 599'], 'the document');
});

test('the node datamodel: data from the application is the chart\'s own, of its realm, and a copy', async () => {
  if (DATAMODEL !== 'node') return; // the node datamodel's own, run on its pass
  const chart = scxml('c', `
    <state id="s">
      <transition event="go">
        <log label="realm" expr="[_event.data.list instanceof Array, _event.data instanceof Object, _event.data.bytes instanceof Uint8Array].join()"/>
        <script>_event.data.list.push(4)</script>
        <log label="pushed" expr="_event.data.list.length"/>
      </transition>
      <transition event="params"><log label="params" expr="[p instanceof Array, p.length].join()"/></transition>
    </state>`);
  const data = { list: [1, 2, 3], bytes: new Uint8Array([1]) };
  same(await lines(chart, [['go', data]], NATIVE), ['realm: true,true,true', 'pushed: 4'], 'arrays and objects of the chart\'s realm');
  equal(data.list.length, 3, 'the application\'s array untouched');
  const withParams = scxml('c', `
    <datamodel><data id="p" expr="null"/></datamodel>
    <state id="s"><onentry><log label="params" expr="[p instanceof Array, p.length].join()"/></onentry></state>`);
  same(await lines(withParams, [], { ...NATIVE, params: { p: [1, 2] } }), ['params: true,2'], 'spawn params override <data>');
});

test('the node datamodel: _event is frozen, kept until the next event, its data the payload\'s value', async () => {
  if (DATAMODEL !== 'node') return; // the node datamodel's own, run on its pass
  const chart = scxml('c', `
    <datamodel><data id="first" expr="null"/></datamodel>
    <state id="s">
      <transition event="one">
        <assign location="first" expr="_event"/>
        <script>_event.data.k = 2</script>
        <log label="frozen" expr="Object.isFrozen(_event) + ' ' + _event.data.k"/>
      </transition>
      <transition event="two"><log label="kept" expr="[first.name, _event.name, first === _event, _event.type, _event.sendid].join()"/></transition>
    </state>`);
  same(await lines(chart, [['one', { k: 1 }], ['two']], NATIVE), ['frozen: true 2', 'kept: one,two,false,external,'], '_event');
});

test('<log> of an object is its JSON; eval_string of a symbol is error.execution', async () => {
  const chart = scxml('c', `
    <datamodel><data id="o" expr="({a: 1, b: [true, null]})"/></datamodel>
    <state id="s">
      <onentry>
        <log label="json" expr="o"/>
        <log label="function" expr="(function named() {}).name"/>
        <send eventexpr="Symbol('x')" target="#_internal"/>
      </onentry>
      <transition event="error.execution"><log label="error" expr="_event.name"/></transition>
    </state>`);
  same(await lines(chart), ['json: {"a":1,"b":[true,null]}', 'function: named', 'error: error.execution'], 'log');
});

test('actor.context: each variable as a neutral value (to_wire)', async () => {
  const chart = scxml('c', `
    <datamodel>
      <data id="n" expr="2"/>
      <data id="nothing"/>
      <data id="mixed" expr="({a: undefined, b: [undefined, 1], f: function () {}, d: new Date(0)})"/>
    </datamodel>
    <state id="s"/>`);
  const host = hostWith({ c: chart });
  const session = host.spawn(host.chart('c'), { params: { n: 7 } });
  // asked before the first turn: no <data> is initialized, the params neither
  const before = await host.actorContext({ session });
  same(Object.keys(before.variables), ['n', 'nothing', 'mixed'], 'keys');
  equal(Object.values(before.variables).every((v) => v === undefined), true, 'every variable undefined before the first turn');
  let result;
  host.actorContext({ session }, (answer) => { result = answer; });
  await host.idle();
  host.close();
  same(result, { variables: { n: 7, mixed: { b: [null, 1], d: '1970-01-01T00:00:00.000Z' } } }, 'variables');
  equal('nothing' in result.variables && result.variables.nothing === undefined, true, 'undefined stays undefined, apart from null');
});

test('the node datamodel: a value that cannot cross is refused at the input, the Host included', async () => {
  if (DATAMODEL !== 'node') return; // the node datamodel's own, run on its pass
  const host = hostWith({ c: scxml('c', '<state id="s"/>') }, NATIVE);
  const session = host.spawn(host.chart('c'));
  for (const [value, name] of [[() => 1, 'a function'], [new Map(), 'a Map'], [new Date(0), 'a Date'], [host, 'the Host'],
    [{ deep: { f: Symbol.iterator, g: () => 1 } }, 'a function inside']]) {
    throws(() => host.send(session, 'go', value), status('TA_ERROR_UNSUPPORTED'), name);
  }
  let deep = 0;
  for (let i = 0; i < 70; i++) deep = [deep];
  throws(() => host.send(session, 'go', deep), status('TA_ERROR_INVALID'), 'nested deeper than 64');
  const cycle = {};
  cycle.self = cycle;
  throws(() => host.send(session, 'go', cycle), status('TA_ERROR_INVALID'), 'a cycle');
  const getter = { get x() { throw new RangeError('from a getter'); } };
  throws(() => host.send(session, 'go', getter), (error) => {
    if (!(error instanceof RangeError) || error instanceof TinyactorsError) throw error;
  }, 'a getter\'s own error');
  host.send(session, 'go', { fine: [1, 'two', null, undefined, 3n, new Uint8Array([4])] });
  await host.idle();
  host.close();
});

test('the node datamodel: charts run in a context of their own, never the application\'s realm', async () => {
  if (DATAMODEL !== 'node') return; // the node datamodel's own, run on its pass
  globalThis.tinyactorsProbe = 'the application\'s';
  try {
    const chart = scxml('c', `
      <state id="s">
        <onentry>
          <log label="global" expr="typeof tinyactorsProbe + ' ' + typeof process + ' ' + typeof require"/>
          <script>Array.prototype.chartOwn = 1</script>
        </onentry>
      </state>`);
    same(await lines(chart, [], NATIVE), ['global: undefined undefined undefined'], 'no application globals');
    equal([].chartOwn, undefined, 'the application\'s builtins untouched');
  } finally {
    delete globalThis.tinyactorsProbe;
  }
});

test('the node datamodel: a send\'s data is the payload\'s value copied into the application\'s realm, once', async () => {
  if (DATAMODEL !== 'node') return; // the node datamodel's own, run on its pass
  const chart = scxml('c', `
    <datamodel><data id="o" expr="({list: [1, 2]})"/></datamodel>
    <state id="s"><onentry><send event="out" type="urn:out" target="x" namelist="o"/></onentry></state>`);
  let seen;
  const host = new Host([], {
    system: 't',
    ...NATIVE,
    ioProcessors: { 'urn:out': processor((send) => { seen = [send.data === send.data, Array.isArray(send.data.o.list), send.data.o.list instanceof Array]; }) },
  });
  host.addImage(image({ c: chart }));
  host.spawn(host.chart('c'));
  await host.idle();
  host.close();
  same(seen, [true, true, true], 'the same object each read; an array of the application\'s realm');
});

test('the node datamodel: a typed method is never called from a chart, which cannot reach the Host', () => {
  if (DATAMODEL !== 'node') return; // the node datamodel's own, run on its pass
  // A run is the only place core refuses ta_host_post with TA_ERROR_STATE,
  // and on the native datamodel no application code runs inside one: the
  // Host, like every function and class instance, does not cross into a
  // chart (above), and copies made at the inputs run getters there, not in
  // the run. So that refusal stays core's, unreachable from JavaScript.
  const host = hostWith({ c: scxml('c', '<state id="s"/>') }, NATIVE);
  const session = host.spawn(host.chart('c'));
  throws(() => host.send(session, 'go', { host }), status('TA_ERROR_UNSUPPORTED'), 'the Host as data');
  throws(() => host.send(session, 'go', { call: () => host.hostStats(undefined, () => {}) }), status('TA_ERROR_UNSUPPORTED'),
    'a function that would call it');
  host.close();
});

await run();
