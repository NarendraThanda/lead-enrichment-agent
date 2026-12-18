// Run with node --test tests/contacts.test.mjs (Node 22+)
import test from "node:test";
import assert from "node:assert/strict";
import { emptyContacts, extract, lookup, canLookup } from "../static/contacts.js";
import { queryText, ranked } from "../static/search.js";

const page = (body) => "Title: Sample\n\nMarkdown Content:\n" + body;
const host = "acme.com";
const home = "https://acme.com";

test("a pasted public domain works independently of the directories", () => {
  const query = queryText("https://www.acme.com/landing?campaign=demo");
  assert.equal(query, host);
  assert.equal(ranked(query, [], [])[0].domain, host);
  for (const bad of ["127.0.0.1", "localhost", "a.internal", "a.local", "acme.com:8080", "a.com/path"])
    assert.equal(canLookup(bad), false);
});

test("keep sources and exclude outside contacts, lookalike domains and unlabelled numbers", () => {
  const result = emptyContacts();
  extract(result, host, home, page(`[Sales@acme.com](mailto:sales@acme.com)
    hello@notacme.com team@acme.com.invalid other@acme.com info@sub.acme.com 123456789
    [Contact](https://acme.com/contact?tracking=123)
    [Sales](https://malicious.example/sales)
    [LinkedIn](https://www.linkedin.com/company/acme/)
    Tel: +1 (202) 555-0134`));
  assert.deepEqual(result.emails.map(e => e.value), ["sales@acme.com","info@sub.acme.com"]);
  assert.equal(result.emails[0].source, home + "/");
  assert.deepEqual(result.phones.map(p => p.value), ["+12025550134"]);
  assert.deepEqual(result.links.map(l => l.value), [home + "/contact", "https://www.linkedin.com/company/acme/"]);
});

test("reject challenge pages and off-site redirects", () => {
  for (const text of ["Title: Access denied\n"+page("info@acme.com"),
      "Final URL: https://notacme.com/\n" + page("info@acme.com"),
      page("## Page not found\ninfo@acme.com")]) {
    const result = emptyContacts();
    assert.equal(extract(result, host, home, text), false);
    assert.deepEqual(result, emptyContacts());
  }
});

test("follow discovered links, retain source URL, stop after email", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    return new Response(page(url.endsWith("/contact-us") ? "hello@acme.com" : "[Contact](https://acme.com/contact-us)"));
  });
  const result = await lookup(host, () => {});
  assert.equal(result.state, "found");
  assert.equal(result.emails[0].source, home + "/contact-us");
  assert.equal(calls.length, 2);
});

test("stop at rate limit and preserve prior contacts", async (t) => {
  const calls = t.mock.method(globalThis, "fetch", async url => url.endsWith(host)
    ? new Response(page("Tel: +1 (202) 555-0134")) : new Response(null, {status:429}));
  const result = await lookup(host, () => {});
  assert.equal(result.state, "rate_limited");
  assert.equal(result.phones.length, 1);
  assert.equal(calls.mock.callCount(), 2);
});

test("failed requests never fabricate a contact page or email", async (t) => {
  const calls = t.mock.method(globalThis, "fetch", async () => { throw Error("offline"); });
  const result = await lookup(host, () => {});
  assert.equal(calls.mock.callCount(), 3);
  assert.deepEqual(result, {...emptyContacts(),state:"unavailable"});
});

import {fastLookup} from "../static/fast.js";

test("a complete worker answer skips the browser reader", async t=>{
  const edge = {...emptyContacts(),emails:[{value:"sales@acme.com",source:home}],
    state:"found", pages:[home], recommended:{value:"sales@acme.com",model:"Granite"}};
  const calls = t.mock.method(globalThis,"fetch",async()=>Response.json(edge));
  const result = await fastLookup(host,()=>{});
  assert.equal(calls.mock.callCount(),1);
  assert.deepEqual(result.recommended,edge.recommended);
  assert.equal(result.emails[0].saved,false);
});

test("reader can recover when the worker fails",async t=>{
  t.mock.method(globalThis,"fetch",async url => url.includes("workers.dev") ?
    new Response(null,{status:503}) : new Response(page("hello@acme.com")));
  const result = await fastLookup(host,()=>{});
  assert.equal(result.state,"found");
  assert.equal(result.emails[0].value,"hello@acme.com");
  assert.deepEqual(result.providers,["Reader"]);
});

test("two failed providers retain previously sourced contacts",async t=>{
  const saved = {...emptyContacts(),emails:[{value:"hello@acme.com",source:home}],pages:[home]};
  t.mock.method(globalThis,"fetch",async()=>{throw Error("blocked")});
  const result = await fastLookup(host,()=>{},saved);
  assert.equal(result.state,"saved");
  assert.equal(result.emails[0].saved,true);
  assert.equal(result.emails[0].source,home);
});

test("deadline ends stalled lookups and invalid model recommendations are discarded", async t=>{
  t.mock.method(globalThis,"fetch",async (url,{signal})=>{
    if(url.includes("workers.dev"))return Response.json({...emptyContacts(),recommended:{value:"invented@acme.com"}});
    return new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(Error("timeout"))));
  });
  const result=await fastLookup(host,()=>{},null,false,50);
  assert.equal(result.state,"timeout");
  assert.equal(result.recommended,undefined);
});
