import test from "node:test";
import assert from "node:assert/strict";
import worker, {recommend} from "./worker.mjs";
import {emptyContacts} from "./contacts.mjs";

const out = {...emptyContacts(), emails:[{value:"sales@acme.com",source:"https://acme.com/"}],
  links:[{value:"https://acme.com/contact",label:"Contact"}]};
const env = response => ({
  INFERENCE:{limit:async()=>({success:true})}, AI:{run:async()=>({response})}
});
test("model can only select an observed option", async()=>{
  assert.equal((await recommend(out,env("1"))).value,out.emails[0].value);
  assert.equal((await recommend(out,env("2"))).value,out.links[0].value);
  for (const invalid of ["-1","0","5","2.5","makeup@acme.com"]) {
    assert.equal(await recommend(out,env(invalid)),undefined);
  }
});
test("untrusted requests and nonpublic hostnames are rejected before lookup",async()=>{
  const req = (name,origin) => new Request("https://relay.invalid/contacts?domain="+encodeURIComponent(name), {headers:{Origin:origin}});
  assert.equal((await worker.fetch(req("stripe.com","https://other.example"))).status,403);
  for (const invalid of ["localhost","192.168.1.1","test.local","example.com/path","app.workers.dev","test.com:65"]) {
    assert.equal((await worker.fetch(req(invalid,"https://narendrathanda.github.io"))).status,400);
  }
});
test("inference budget exhausted still permits extraction",async()=>{
  assert.equal(await recommend(out,{INFERENCE:{limit:async()=>({success:false})}}),undefined);
});
