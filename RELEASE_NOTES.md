# @tinyactors/node and @tinyactors/wasm 0.5.0

### Summary

This release splits charts into two kinds, and it breaks every host (da5b000): one that names a datamodel throws, and one that names none now runs its "ecmascript" charts on QuickJS, no longer in the application's engine. A portable chart declares `datamodel="ecmascript"` and always runs on QuickJS: sandboxed, with limits, and with `.mjs` modules the compiler stores in the image. A runtime chart declares "node" (or "browser" in `@tinyactors/wasm`) and runs in the application's own engine, its logic in synchronous functions the host is given as `modules`, called with the session as `this`. A host registers the datamodels it needs with `datamodels`; one that names none registers QuickJS alone. A script in a "node" chart is now a function body: its names are its own run's (6b947f3). The compile call no longer parses JavaScript (4054b15).

QuickJS got cheaper: its sessions share one context, so a script that declares a name no longer costs a context per actor, and its engine starts at the host's first chart. Its default fuel stops a runaway evaluation after about 10^8 operations instead of holding the thread for minutes (a180547).

Services no longer pin an actor: a migration moves an actor whose service is running, and the service goes on (ff43f15); an actor hibernates with its services running. `readSnapshot` reads a snapshot without a host, in both packages, and `@tinyactors/mcp`, an opt-in MCP server over running hosts, is new. A chart that cannot attach is refused by addImage with core's text saying why (317a5b9). Most examples now run portable charts on QuickJS; elevator-control's car and dispatcher charts are "node" charts with host modules.

### Upgrading

The upgrader in the tinyactors repository, run as mise run upgrade -- PATH (tools/upgrade/README.md), rewrites the host options below and reports each chart that needs a hand.

- `HostOptions`: `datamodel` and `quickjs` are removed; both throw a TypeError naming `datamodels` (da5b000). `new Host(charts, {datamodel: 'native'})` becomes `new Host(charts, {datamodels: {node: {}}})`, and each chart declares `datamodel="node"` instead of "ecmascript". `{datamodel: 'quickjs', quickjs: {...}}` becomes `{datamodels: {ecmascript: {...}}}`. A host that names no datamodel used to run its "ecmascript" charts in the application's engine; it now runs them on QuickJS. A host with both kinds: `{datamodels: {node: {}, ecmascript: {...}}}`. A chart whose datamodel the host does not register is refused by addImage.
- `HostOptions` gains `modules`. In a "node" chart a `<script>` is a function body (6b947f3): a chart-level script's function is no longer callable from expressions (move it to a module and call `name.f(...)`, with the session as `this`); a top-level `var` is no longer a session variable (declare it with `<data>`); top-level `let`, `const` and `class` are allowed, the run's own. A "node" chart that declares a `.mjs` module is refused.
- `QuickJSOptions`: `realm: 'auto'` is now `realm: 'shared'` (or leave it out) (94d29f0).
- `compileCharts` and `compileSystem` no longer warn about JavaScript syntax or a script's top-level declarations (4054b15); a bad expression is its evaluation's error.execution, and `{warningsAsErrors: true}` refuses only core's own warnings. An application that relied on the warning to refuse untrusted JavaScript leaves it to the sandbox.
- `@tinyactors/wasm`: `datamodels: {browser: {}}` registers the runtime datamodel as "browser" and "node"; `{node: {}}` registers "node" alone (207ef82). Under a policy without 'unsafe-eval' the host is made, and addImage refuses each runtime chart; `modules` is then refused at `new Host`. Naming both `browser` and `node` is a TypeError.
- `Host` gains `quickjsHeapBlocks`; it and quickjsHeapBytes read 0 before the first chart and on a host without ecmascript. `HostStatsResult` gains `allocatedBytes`, `allocatedPeak` and `allocations`.
- QuickJS's default `maxOps` stops one evaluation after about 10^8 operations, with error.execution and reason "fuel" (a180547); raise `quickjs.maxOps`, now the ecmascript entry's `maxOps`, if a chart needs more.
- Migrations move actors with running services (ff43f15): nothing to change in an application. The conformance driver's datamodels are "quickjs", "node" and "browser"; "native" is refused (8a8495d).
- Host.restore takes the `datamodels` of the host that took the snapshot, in the same order; a snapshot's datamodel state is keyed "quickjs" and "node", no longer "native" (da5b000).
- Stored data: every hibernation blob and snapshot of 0.4.0 is refused, on any datamodel: blobs are format 5 and the region's layout changed (52f7f6b). So are snapshots with the old native state, QuickJS blobs and snapshot state of earlier releases, and blobs or snapshots holding a "node" script's `var` are refused (`TA_ERROR_INVALID`); wake them on the old release and move the values into `<data>`, or terminate or migrate first. Snapshots of 0.4.0's region layout are refused too (ff43f15). Images still work, version 1 included.

### Breaking changes

- @tinyactors/wasm registers its runtime datamodel as "browser" and "node" (207ef82)
- a script in a "node" chart is a function body (6b947f3)
- the compile call's syntax check goes (4054b15)
- datamodels registers "node" and "ecmascript" (QuickJS) (da5b000)
- the driver's datamodels are quickjs and the runtime's (8a8495d)
- ta_host_add_image says why a chart cannot attach (317a5b9)
- the realm REALM_AUTO is REALM_SHARED, an enum; --realm shared (94d29f0)
- a migration carries an actor's services along, each under an id of its own (ff43f15)
- quickjs stops a busy evaluation after 10,000 checks, not 1,000,000 (a180547)

### API changes

**Added**

- export `Datamodels`
- export `Module`
- export `ModuleSession`
- export `Snapshot`
- export `SnapshotActor`
- export `SnapshotChart`
- export `SnapshotStats`
- export `readSnapshot`

**Changed**

- export `Host`
- export `HostOptions`
- export `HostStatsResult`
- export `QuickJSOptions`

### Changes

**Added**

- a "node" chart that declares a .mjs module is refused at attach (d5977b1)
- host modules in the "node" datamodel (92afc3b)
- @tinyactors/mcp runs the MCP suite, and its results are every server's (18ccf6b)
- one MCP tool catalog in core; the Node server lists and forwards it (9637eb1)
- readSnapshot's stats carry wallNanoseconds; its spans are on the wall clock (cf5eafe)
- readSnapshot in @tinyactors/wasm; snapshot spans named as the Inspector names them (6527765)
- readSnapshot, a snapshot read with core's readers; the MCP server reads through it (3d028ff)
- @tinyactors/mcp, an opt-in MCP server over running hosts (cbd3bb8)
- an actor hibernates with its services running (52f7f6b)
- the memory example accounts each part (4ee281f)
- clicking a person in the live chat opens your direct message with them (02e4dc1)
- the chat tutorial's step 8, a room's history for late joiners (e8cf6db)
- the chat tutorial's steps 6 (who is typing) and 7 (a lost connection) (8d2a8fe)

**Fixed**

- the release's container smoke test skips the wasm package (ff0a571)
- allow strspn and strcspn in the packages' symbol checks (fc13558)
- wasm:test's conform runs name the driver's "node" (58f97f8)
- quickjs's heap reads 0 before the first chart; iot-rules' fuel budget (d6395d5)
- @tinyactors/wasm imports where import.meta.url is undefined (3c77d5f)
- the memory examples' hibernated row holds hibernated actors only (120604b)
- the memory example counts the process's own pages, not mapped files (a6f5399)
- after a post, the poster's next key shows "is typing" to the others at once (d7cb521)
- a chat user whose connection is lost shows as away to everyone at once (afe9849)
- back from a lost connection, a chat user's screen shows the current roster and the DMs made meanwhile (b4fa004)
- the live chat creates channels as Slack does, and the creator is in the channel (179bc55)
- a chat post shows the time it was posted, however late it reaches a screen (d2b19a8)
- a chat screen shows the posts it missed while signed out or offline (411cf55)
- "X is typing…" clears when your own connection goes (1fbc098)
- chat posts keep their numbers across chart versions (63fd874)
- @tinyactors/wasm closes a host without an error per actor (4b15195)
- a migration of a hibernated population loads its actors in linear time (564e185)

**Changed**

- memory: one run reports both datamodels (bfc56c5)
- document-approval: the chart's comment names no datamodel pair (7f7c5a7)
- iot-rules: the chart comments name the kind of chart (7d126e8)
- iot-rules: the rules' hosts register ecmascript alone, the sandbox (1769c60)
- chat-tutorial: portable charts on the host's default datamodel (feb7bad)
- chat-rooms: portable charts on the host's default datamodel (b78db53)
- inventory-sync: portable charts on the host's default datamodel (607cc90)
- document-approval: a portable chart on the host's default datamodel (77f7b38)
- subscription-billing: portable charts on the host's default datamodel (130ca64)
- turn-game: portable charts on the host's default datamodel (141c66c)
- remote-python: the Node side's chart is portable, on the host's default datamodel (c33c394)
- job-scheduler: a portable chart on the host's default datamodel (40c7e3e)
- http-gateway: a portable chart on the host's default datamodel (ee7dcd2)
- order-fulfillment: a portable chart on the host's default datamodel (e19fd46)
- elevator-control: the car and the dispatcher are "node" charts with host modules (bfa06c5)
- readSnapshot over core's snapshot reader, with request(method, params) (a420c78)
- a channel's history is data the application stores (cb6c033)

<details>
<summary>Internal (26)</summary>

- run the --full gates at 200,000 actors (70fcfa4)
- portable and runtime charts in the README, the guides and AGENTS.md (276ef71)
- conform runs M6 on "node" and "ecmascript"; confNode.xsl (ed5990c)
- scenarios for portable modules (a088837)
- the W3C suite runs on QuickJS only (cc1abea)
- memory tables from the accounted examples, 2026-11-25 (8879af6)
- examples model entities people build, never doors (28a26fb)
- the chat tutorial's step 9 states the problem a direct message solves in one plain sentence (d7b800b)
- the chat tutorial says the store numbers step 8's posts, and lists every way a typing indicator ends (e10e511)
- size the pools that fill at once, workspaces included (40e5e48)
- chat examples build payloads with <param>; a spawn reserves its name (fac24b7)
- the snapshot tables from runs alone, 2026-11-20 (088e99f)
- the scale tables from a run alone at 2,000,000 and 4,000,000, and the runs' files (becba96)
- the services guide's table from a run alone, 2026-11-20 (3a87079)
- the migration guide's 2,000,000-actor table from a run alone, 2026-11-20 (e946908)
- the hibernation guide's 2,000,000-actor table from a run alone, 2026-11-20 (76559c1)
- the memory programs keep a started row when the event after it fails (73b0507)
- the capacity guide's actor costs come from the memory program's run to 4,000,000 (a22dd64)
- the memory sweep's data, complete: bun on quickjs to 4,000,000 (5c98558)
- the memory sweep's data: bun on quickjs, as far as it has run (3800328)
- the memory sweep's data so far: node and bun, native and quickjs, 10,000 to 4,000,000 (2654870)
- the memory programs record a failed row, and Node's takes a quickjs heap limit (6c0eff4)
- the memory programs measure a hibernated actor and sweep populations (a8708e6)
- examples/memory measures an actor, a message and a delayed send (17d769b)
- a chat tutorial in five steps (437af36)
- the READMEs no longer say no release of this API is out (4138b7a)

</details>
