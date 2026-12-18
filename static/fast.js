import {lookup, canLookup, emptyContacts} from "./contacts.js?v=4";

const endpoint = "https://relay-company-contacts.narendrathanda.workers.dev/contacts?domain=";
const fields = ["emails", "phones", "links"];
const hasData = data => data && fields.some(k => data[k].length);

function combine(edge, reader, saved, finished, timedOut, limited) {
  const out = emptyContacts();
  const pages = new Set();
  out.providers = [];
  for (const [name,data] of [["Website", edge], ["Reader", reader], ["Saved", saved]]) {
    if (!data) continue;
    let added = false;
    for (const key of fields) {
      for (const entry of data[key]) {
        if (out[key].some(other => other.value === entry.value ||
          (key === "links" && other.label === entry.label))) continue;
        out[key].push({...entry, saved:name === "Saved"});
        added = true;
      }
    }
    if (added || (name !== "Saved" && data.pages.length)) {
      out.providers.push(name);
      for (const url of data.pages) pages.add(url);
    }
  }
  out.pages = [...pages];
  const suggestion = edge?.recommended;
  if (suggestion && fields.some(k => out[k].some(i => i.value === suggestion.value)))
    out.recommended = suggestion;
  if (finished) out.state = hasData(edge) || hasData(reader) ? "found" :
    hasData(saved) ? "saved" : limited ? "rate_limited" :
    out.pages.length ? "no_contacts" : timedOut ? "timeout" : "unavailable";
  return out;
}

// A hard deadline covers both providers, including response body reads.
// Keep the browser reader independent of Workers and avoid it on fast, complete responses.
export async function fastLookup(domain, notify, saved, retry = false, budget = 9500) {
  if (!canLookup(domain)) return {...emptyContacts(), state:"unavailable"};
  let edge, reader, limited = false, timedOut = false;
  const current = (done = false) => combine(edge,reader,saved,done,timedOut,limited);
  notify(current());
  const abort = new AbortController();
  const deadline = setTimeout(() => { timedOut = true; abort.abort(); }, budget);
  const worker = (async () => {
    try {
      const res = await fetch(endpoint + encodeURIComponent(domain), {
        credentials:"omit", referrerPolicy:"no-referrer", signal:abort.signal,
        cache:retry ? "reload" : "default"
      });
      if (res.status === 429) limited = true;
      if (!res.ok) return;
      const data = await res.json();
      if (![...fields,"pages"].every(k => Array.isArray(data?.[k]))) return;
      edge = data;
      notify(current());
    } catch { /* Network errors and offline clients fall back to saved listings. */ }
  })();
  let start;
  try {
    await Promise.race([worker,new Promise(resolve => {start = setTimeout(resolve,1500);})]);
    if (!abort.signal.aborted && !edge?.emails.length && !(hasData(edge) && saved?.emails.length && !retry)) {
      reader = await lookup(domain, data => {
        reader = data;
        notify(current());
      },abort.signal);
      limited ||= reader.state === "rate_limited";
    }
    await worker;
    return current(true);
  } finally {
    clearTimeout(start);
    clearTimeout(deadline);
  }
}
