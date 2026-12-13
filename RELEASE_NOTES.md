# @tinyactors/node and @tinyactors/wasm 0.6.1

### Summary

An ask can now continue a trace. `ask` takes a `traceparent` option beside `signal`, with the meaning a send's has: W3C text whose trace the asked actor's step joins, text that does not parse starting a new one (`ef13044`). A server that answers HTTP requests by asking actors can pass each request's `traceparent` header on, so a trace runs from the client through the actors that answered it; an ask without the option starts its own trace, as before. `@tinyactors/wasm` shares the same layer and takes the option too.

The release repository's snapshot now keeps its Markdown links working outside the monorepo and its README names the monorepo directory, tag and commit it mirrors (`3676fd2`).

### Upgrading

- `Actor`: `ask` gains an optional `traceparent` in its options. Existing calls are unchanged; nothing to do.

### API changes

**Changed**

- export `Actor`

### Changes

**Added**

- an ask continues a trace (ef13044)
- release repositories stand alone, with a mirror notice (3676fd2)
