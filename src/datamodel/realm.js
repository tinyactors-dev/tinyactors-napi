// The realm's script of the "node" datamodel (AGENTS.md, "The "node"
// datamodel"; src/datamodel/realms.c): run once in every
// node:vm context the datamodel makes (the host's one shared context), with
// In() as its argument. It returns the context's kit, the functions that
// make what must be made with that context's constructors: copies of values
// crossing between actors, the scopes of a chart (one constructor per
// chart, over a frozen prototype of null prototype holding the system
// variables), the system variables of a session, _event, and XML
// documents. It runs in the
// application's realm too, once, for the copies the application reads.
// The build embeds it in the addon (mise/napi.rb); it is not shipped as a
// file.
(function tinyactorsRealm(In, Address) {
  'use strict';
  const LINK = Symbol('tinyactors.session');
  const XML = Symbol.for('tinyactors.xml');
  const SOURCE = Symbol.for('tinyactors.xml.source');
  const { create, defineProperty, freeze, getPrototypeOf, hasOwn, keys } = Object;
  const tag = Object.prototype.toString;
  const source = Function.prototype.toString;
  const isArray = Array.isArray;
  const isView = ArrayBuffer.isView;

  // The errors copy throws for a value that cannot cross, by status: an
  // input refused with them throws a TinyactorsError of that status.
  const refusals = new WeakMap();
  function refuse(status, error) {
    refusals.set(error, status);
    return error;
  }

  function own(object, key, value) {
    defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
  }

  function plain(prototype) {
    if (prototype === null) return true;
    if (getPrototypeOf(prototype) !== null || !hasOwn(prototype, 'constructor')) return false;
    const made = prototype.constructor;
    return typeof made === 'function' && made.prototype === prototype && made.name === 'Object' &&
      source.call(made).includes('[native code]');
  }

  class XMLNode {
    constructor(nodeType, nodeName) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.childNodes = [];
      defineProperty(this, 'parentNode', { value: null, writable: true, configurable: true });
    }
    get firstChild() { return this.childNodes.length ? this.childNodes[0] : null; }
    get lastChild() { return this.childNodes.length ? this.childNodes[this.childNodes.length - 1] : null; }
    get documentElement() {
      if (this.nodeType !== 9) return undefined;
      for (const child of this.childNodes) if (child.nodeType === 1) return child;
      return null;
    }
    get textContent() {
      if (this.nodeType === 3 || this.nodeType === 4) return this.nodeValue;
      let text = '';
      for (const child of this.childNodes) if (child.nodeType !== 8 && child.nodeType !== 7) text += child.textContent;
      return text;
    }
    appendChild(child) {
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    getElementsByTagName(name) {
      const found = [];
      const pending = this.childNodes.slice().reverse();
      while (pending.length) {
        const node = pending.pop();
        if (node.nodeType !== 1) continue;
        if (name === '*' || node.nodeName === name || node.localName === name) found.push(node);
        for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
      }
      return found;
    }
    getAttribute(name) {
      return this.attributes !== undefined && hasOwn(this.attributes, name) ? this.attributes[name] : null;
    }
    hasAttribute(name) { return this.getAttribute(name) !== null; }
    // A document's text is the XML it was read from: what an <invoke>'s
    // content expression gives the system as the document to run.
    toString() { return this[SOURCE] !== undefined ? this[SOURCE] : Object.prototype.toString.call(this); }
    // As a neutral value (to_wire, JSON.stringify), a node is its XML text.
    toJSON() { return xmlText(this); }
  }
  defineProperty(XMLNode.prototype, XML, { value: true });

  // A node's XML: a document's the text it was read from, any other node's
  // written out.
  const escaped = (text, quote) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll(quote ? '"' : '\0', quote ? '&quot;' : '\0');
  function xmlText(node) {
    if (node[SOURCE] !== undefined) return node[SOURCE];
    const inner = () => node.childNodes.map(xmlText).join('');
    switch (node.nodeType) {
      case 1: {
        let text = '<' + node.nodeName;
        for (const key of keys(node.attributes ?? {})) text += ' ' + key + '="' + escaped(node.attributes[key], true) + '"';
        return node.childNodes.length ? text + '>' + inner() + '</' + node.nodeName + '>' : text + '/>';
      }
      case 3: return escaped(node.nodeValue ?? '', false);
      case 4: return '<![CDATA[' + node.nodeValue + ']]>';
      case 7: return '<?' + node.nodeName + ' ' + (node.nodeValue ?? '') + '?>';
      case 8: return '<!--' + (node.nodeValue ?? '') + '-->';
      default: return inner();
    }
  }

  // A node of the tree C read with txml: [nodeType, nodeName, text, attributes, children].
  function node(entry) {
    const [type, name, text, attributes, children] = entry;
    const made = new XMLNode(type, name);
    if (type === 1) {
      made.tagName = name;
      const colon = name.indexOf(':');
      made.localName = colon < 0 ? name : name.slice(colon + 1);
      made.attributes = {};
      for (const key of keys(attributes)) own(made.attributes, key, attributes[key]);
    } else if (text !== undefined) made.nodeValue = text;
    for (const child of children) made.appendChild(node(child));
    return made;
  }

  function dom(children, text) {
    const document = new XMLNode(9, '#document');
    defineProperty(document, SOURCE, { value: text });
    for (const child of children) document.appendChild(node(child));
    return document;
  }

  function copy(value, depth) {
    if (typeof value === 'symbol')
      throw refuse('unsupported', new TypeError('a value crossing between actors is a primitive, a plain object, ' +
        'an array, a Uint8Array or an XML node, not a symbol'));
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (depth >= 64) throw refuse('invalid', new RangeError('a value nested deeper than 64 (or a cycle) does not cross between actors'));
    if (isArray(value)) {
      const made = [];
      for (let i = 0; i < value.length; i++) made.push(copy(value[i], depth + 1));
      return made;
    }
    if (typeof value === 'object') {
      if (isView(value) && tag.call(value) === '[object Uint8Array]') return new Uint8Array(value);
      // an application's Address (decode gives them): a chart has no reference type, so its text
      if (Address !== undefined && value instanceof Address) return value.text;
      if (value[XML] === true) {
        const made = new XMLNode(value.nodeType, value.nodeName);
        if (value[SOURCE] !== undefined) defineProperty(made, SOURCE, { value: value[SOURCE] });
        for (const key of keys(value)) if (key !== 'childNodes') own(made, key, copy(value[key], depth + 1));
        for (const child of value.childNodes) made.appendChild(copy(child, depth + 1));
        return made;
      }
      if (plain(getPrototypeOf(value))) {
        const made = {};
        for (const key of keys(value)) own(made, key, copy(value[key], depth + 1));
        return made;
      }
    }
    throw refuse('unsupported', new TypeError('a value crossing between actors is a primitive, a plain object, ' +
      'an array, a Uint8Array or an XML node, not ' + tag.call(value)));
  }

  // A payload's value copied out to the application, in the realm this
  // script runs in (the application's own, for this): as copy, but an XML
  // node is its XML text.
  function exported(value, depth) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (depth >= 64) throw new RangeError('a value nested deeper than 64 (or a cycle)');
    if (isArray(value)) {
      const made = [];
      for (let i = 0; i < value.length; i++) made.push(exported(value[i], depth + 1));
      return made;
    }
    if (typeof value === 'object') {
      if (isView(value) && tag.call(value) === '[object Uint8Array]') return new Uint8Array(value);
      if (value[XML] === true) return xmlText(value);
      const made = {};
      for (const key of keys(value)) own(made, key, exported(value[key], depth + 1));
      return made;
    }
    return value; // a function: kept as it is, as the payload held it
  }

  // _ioprocessors, made at its first read and kept in the link: {type:
  // {location}}, with the short names the W3C tests use. The link holds
  // the processors core gave ([type, location] pairs), or undefined when
  // they are the context's template with this session's id (system below).
  let template; // [prefix of the first location, the processors of the session that made it]
  function ioprocessors(link) {
    if (link.io !== undefined && !isArray(link.io)) return link.io;
    let processors = link.io;
    if (processors === undefined) {
      processors = template[1].slice();
      processors[0] = [processors[0][0], template[0] + link.sessionid];
    }
    const io = {};
    for (const [type, location] of processors) {
      const entry = freeze({ location });
      own(io, type, entry);
      if (type.endsWith('#SCXMLEventProcessor')) own(io, 'scxml', entry);
      if (type.endsWith('#BasicHTTPEventProcessor')) own(io, 'basichttp', entry);
    }
    link.io = freeze(io);
    return link.io;
  }

  // The system variables of the scopes, read through the session's link.
  const variables = freeze(create(null, {
    _sessionid: { get() { return this[LINK].sessionid; }, enumerable: true },
    _name: { get() { return this[LINK].name; }, enumerable: true },
    _ioprocessors: { get() { return ioprocessors(this[LINK]); }, enumerable: true },
    In: { value: In, enumerable: true },
  }));

  // ---- the host's modules -------------------------------------------------

  // The application's modules checked, in the application's realm, at the
  // host's creation: {name: {function name: function}}, frozen, of each
  // module its own enumerable properties whose values are functions. A
  // function whose tag says async or generator is refused: a module's
  // function runs inside a run, and asynchronous work belongs to services
  // and I/O processors.
  const SYNCHRONOUS = '[object Function]';
  function checked(given) {
    if (given === null || typeof given !== 'object' || isArray(given))
      throw new TypeError('modules is an object of a name -> its module, an object of functions');
    const made = create(null);
    for (const name of keys(given)) {
      const module = given[name];
      if (module === null || (typeof module !== 'object' && typeof module !== 'function'))
        throw new TypeError('modules.' + name + ' is an object of functions');
      const functions = create(null);
      for (const key of keys(module)) {
        const value = module[key];
        if (typeof value !== 'function') continue;
        const kind = tag.call(value);
        if (kind !== SYNCHRONOUS)
          throw new TypeError('modules.' + name + '.' + key + ' is ' + (kind === '[object AsyncFunction]' ? 'an async function'
            : kind === '[object GeneratorFunction]' ? 'a generator function'
              : kind === '[object AsyncGeneratorFunction]' ? 'an async generator function' : 'not a plain function (' + kind + ')') +
            ': a module\'s function runs inside a run and returns its result; asynchronous work belongs to services and I/O processors');
        functions[key] = value;
      }
      made[name] = freeze(functions);
    }
    return freeze(made);
  }

  // The prototype of every chart's scopes: the system variables, or, once
  // the host's modules are installed, a frozen object over them holding
  // each module as a frozen object of wrappers made in this context (so
  // `pricing.constructor` is this context's Object, never the
  // application's). The modules themselves are held weakly: the host's
  // wrapper keeps them (AGENTS.md, "Handler closures make cycles").
  let base = variables;
  let moduleNames = [];
  let modules; // a WeakRef of the checked modules
  let scopeNow; // the evaluating session's scope (the addon's), or undefined
  let outward; // the application realm's copy
  let Refusal = TypeError; // the application realm's TypeError, which the view throws

  // A module's function called by a chart: `this` a revocable view of the
  // evaluating session, the arguments copied into the application's realm
  // and the result into this context; a thenable result refused.
  function invoke(name, key, args) {
    const label = name + '.' + key;
    const scope = scopeNow();
    if (scope === undefined) throw new TypeError(label + ' runs only in an evaluation of its host\'s charts');
    const table = modules.deref();
    const fn = table !== undefined ? table[name][key] : undefined;
    if (fn === undefined) throw new TypeError(label + ': the host\'s modules are gone');
    const given = [];
    for (let i = 0; i < args.length; i++) given.push(outward(args[i]));
    const { proxy, revoke } = Proxy.revocable(scope, view);
    let result;
    try {
      result = Reflect.apply(fn, proxy, given);
    } finally {
      revoke();
    }
    if (result !== null && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function')
      throw new TypeError(label + ' returned a thenable: a module\'s function runs inside a run and returns its result; ' +
        'asynchronous work belongs to services and I/O processors');
    return copy(result, 0);
  }

  const refused = (what) => { throw new Refusal('a module\'s view of the session ' + what); };
  // The view a module's function gets as `this`: it reads every name of
  // the scope (copied into the application's realm; In as it is), writes
  // the chart's declared names only (copied into this context), and does
  // nothing else; revoked when the call returns.
  const view = freeze({
    get(target, key) {
      if (typeof key !== 'string') return undefined;
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value : outward(value);
    },
    set(target, key, value) {
      if (typeof key !== 'string' || key === '_event' || !hasOwn(target, key))
        refused('writes only the names its chart declares (<data>, a <foreach>\'s item and index), not ' + String(key));
      target[key] = copy(value, 0);
      return true;
    },
    getOwnPropertyDescriptor(target, key) {
      if (typeof key !== 'string' || !hasOwn(target, key)) return undefined;
      return { value: outward(target[key]), writable: key !== '_event', enumerable: true, configurable: true };
    },
    ownKeys(target) { return Reflect.ownKeys(target).filter((key) => typeof key === 'string'); },
    defineProperty() { return refused('defines no property: assign a declared name'); },
    deleteProperty() { return refused('deletes no name'); },
    setPrototypeOf() { return refused('keeps its prototype'); },
    preventExtensions() { return refused('stays as it is'); },
  });

  // The host's modules installed in this context, once, before its first
  // chart: `table` the checked modules (held weakly), `scope` the addon's
  // function answering the evaluating session's scope, `application` the
  // application realm's kit (its copy, and its TypeError for the view's
  // refusals, which the module's own code catches).
  function install(table, scope, application) {
    const properties = {};
    moduleNames = keys(table);
    for (const name of moduleNames) {
      const wrappers = {};
      for (const key of keys(table[name])) {
        // a method, so no constructor and no prototype of its own
        own(wrappers, key, { [key](...args) { return invoke(name, key, args); } }[key]);
      }
      properties[name] = { value: freeze(wrappers), enumerable: true };
    }
    base = freeze(create(variables, properties));
    modules = new WeakRef(table);
    scopeNow = scope;
    outward = application.copy;
    Refusal = application.TypeError;
  }

  const SYSTEM = ['_sessionid', '_name', '_ioprocessors', '_event', 'In'];

  // A chart's constructor of scopes: the session's link, then every name the
  // chart declares (its <data> ids and the names its <foreach>es bind), then
  // _event, so every scope of the chart has one shape. Its prototype holds
  // the host's modules and the system variables. A module named like a
  // declared name, a system variable, In or a global of this context
  // refuses the chart, naming both.
  function shape(names) {
    const declared = [...new Set(names)];
    for (const name of moduleNames) {
      if (declared.includes(name))
        throw new Error('the chart declares ' + name + ' (a <data> or a <foreach>\'s item or index), and the host has a module ' +
          name + ': rename one');
      if (SYSTEM.includes(name)) throw new Error('the host\'s module ' + name + ' has the name of the system variable ' + name + ': rename the module');
      if (name in globalThis) throw new Error('the host\'s module ' + name + ' has the name of the global ' + name + ' of the charts\' context: rename the module');
    }
    function Scope(link) {
      this[LINK] = link;
      for (let i = 0; i < declared.length; i++) own(this, declared[i], undefined);
      defineProperty(this, '_event', { value: undefined, enumerable: true, configurable: true });
    }
    Scope.prototype = base;
    return Scope;
  }

  // A session's link: its system variables and its params until its first
  // event. What sessions of a context have in common is kept once: the name
  // of the session made before (a chart's sessions mostly share one), and
  // the processors as a template whose first location ends with the
  // session's id, so a session whose processors match it, text for text,
  // keeps nothing of them until it reads _ioprocessors.
  let lastName;
  function same(processors, sessionid) {
    if (template === undefined) {
      const first = processors.length ? processors[0][1] : undefined;
      if (typeof first !== 'string' || !first.endsWith(sessionid)) return false;
      template = [first.slice(0, first.length - sessionid.length), processors];
      return true;
    }
    const kept = template[1];
    if (kept.length !== processors.length || processors[0][1] !== template[0] + sessionid) return false;
    for (let i = 0; i < kept.length; i++)
      if (kept[i][0] !== processors[i][0] || (i > 0 && kept[i][1] !== processors[i][1])) return false;
    return true;
  }
  function system(sessionid, name, processors) {
    if (name === lastName) name = lastName;
    else lastName = name;
    return { sessionid, name, io: same(processors, sessionid) ? undefined : processors, init: undefined };
  }

  function event(fields) {
    const [name, type, sendid, origin, origintype, invokeid, data, raw] = fields;
    const made = { name, type, sendid, origin, origintype, invokeid, data };
    if (raw !== undefined) made.raw = raw;
    return freeze(made);
  }

  // A session's variables, what hibernation writes: [names, values], its
  // scope's own names but _event.
  function stored(target) {
    const found = [];
    const values = [];
    for (const name of keys(target)) {
      if (name === '_event') continue;
      found.push(name);
      values.push(target[name]);
    }
    return [found, values];
  }

  // A woken session's variables, `vars` of a hibernation blob or a
  // snapshot (made in another realm), copied into this context: the scope
  // keeps the names its chart declares. It answers why the state is not its
  // chart's when it holds a name the chart does not declare (a script's
  // variable, written before a script's names were its own), else
  // undefined; the caller refuses it when the state was written by this
  // chart, and a migration's old bindings keep it.
  function restore(target, vars) {
    let undeclared;
    for (const name of keys(vars)) {
      if (hasOwn(target, name) && name !== '_event') target[name] = copy(vars[name], 0);
      else if (undeclared === undefined) undeclared = name;
    }
    if (undeclared === undefined) return undefined;
    return 'the state holds the variable `' + undeclared + '`, which its chart does not declare: ' +
      'state written before a "node" script\'s names were its own (declare it with <data id="' + undeclared + '"/>)';
  }

  // A woken session migrated to a new version of its chart: the old
  // bindings, the blob's variables its link kept since the wake, taken
  // from it.
  function upgrade(target) {
    const link = target[LINK];
    const old = link.init;
    link.init = undefined;
    return old;
  }

  // A session's link as a host snapshot holds it: [sessionid, name, its I/O
  // processors as [type, location] pairs, init]. The processors are the
  // template's with this session's id, the pairs the link kept, or, once
  // _ioprocessors was read, its entries (an alias, `scxml` or `basichttp`,
  // is the same frozen entry as the type before it).
  function linked(target) {
    const link = target[LINK];
    let processors = link.io;
    if (processors === undefined) {
      processors = template[1].slice();
      processors[0] = [processors[0][0], template[0] + link.sessionid];
    } else if (!isArray(processors)) {
      const seen = new Set();
      const pairs = [];
      for (const type of keys(processors)) {
        const entry = processors[type];
        if (seen.has(entry)) continue;
        seen.add(entry);
        pairs.push([type, entry.location]);
      }
      processors = pairs;
    }
    return [link.sessionid, link.name, processors, link.init];
  }

  function record(names, values) {
    const made = {};
    for (let i = 0; i < names.length; i++) own(made, names[i], copy(values[i], 1));
    return made;
  }

  return freeze({
    LINK,
    objectPrototype: Object.prototype,
    TypeError,
    copy: (value) => copy(value, 0),
    exported: (value) => exported(value, 0),
    refusal: (error) => refusals.get(error),
    shape,
    checked,
    install,
    system,
    event,
    record,
    stored,
    restore,
    upgrade,
    linked,
    dom,
    parse: (text) => JSON.parse(text),
  });
})
