import { fastLookup } from "./fast.js";
import { emptyContacts, canLookup } from "./contacts.js?v=4";
import { queryText, findNames, findStartups, ranked } from "./search.js?v=4";
const $ = (selector) => document.querySelector(selector);
const escape = (text) =>
  String(text ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
const icon = (name, cls = "") =>
  `<svg aria-hidden="true" class="${cls}"><use href="./static/icons.svg#${name}"/></svg>`;
const sampleNames = { "postman.com": "Postman", "supabase.com": "Supabase", "vapi.ai": "Vapi" };
const company = (host) =>
  sampleNames[host] || host.charAt(0).toUpperCase() + host.split(".")[0].slice(1);
const status = { ok: "Complete", partial: "Partial", failed: "Failed" };
const badge = (value) => `<span class="badge ${value}">${status[value]}</span>`;
const number = (n) => n.toLocaleString("en-US");
let profiles = [], sample = [], sortKey = null, direction = 1;
const selected = new Set();

function message(selector, text = "") {
  $(selector).textContent = text;
  $(selector).hidden = !text;
}
function logo(host) {
  const name = sampleNames[host]?.toLowerCase();
  return `<span class="logo ${name || ""}">${name ? icon(name) : escape(host.charAt(0).toUpperCase())}</span>`;
}
function identity(host) {
  return `${logo(host)}<span class="min-w-0"><strong>${escape(company(host))}</strong><small>${escape(host)}</small></span>`;
}
function avatar(person) {
  const initials = person.name
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0])
    .join("");
  return `<span class="avatar" title="${escape(person.name)}">${escape(initials)}</span>`;
}
function score(result) {
  return `<span class="score"><meter min="0" max="1" value="${result.confidence}" aria-label="Confidence"></meter>${Math.round(result.confidence * 100)}%</span>`;
}
function sorted() {
  if (!sortKey) return profiles;
  if (sortKey === "confidence")
    return [...profiles].sort((a, b) => direction * (a.confidence - b.confidence));
  return [...profiles].sort(
    (a, b) =>
      direction * String(a[sortKey]).localeCompare(String(b[sortKey]), "en", { numeric: true }),
  );
}
function sortButton(key, text) {
  return `<button data-sort="${key}" aria-label="Sort by ${text}">${text}${icon(key === sortKey ? (direction === 1 ? "arrow-up" : "arrow-down") : "chevrons-up-down")}</button>`;
}
function selection() {
  $("#export span").textContent = selected.size ? `Export (${selected.size})` : "Export";
  $("#export").disabled = !profiles.length;
  const all = $("#select-all");
  if (all) {
    all.checked = selected.size > 0 && selected.size === profiles.length;
    all.indeterminate = selected.size > 0 && !all.checked;
  }
}
function renderResults() {
  if (directoryMode) return renderDirectory();
  const list = sorted();
  $("#results-title").textContent = "Results (" + list.length + ")";
  const head = `<div class="gridrow gridhead">
    <input type="checkbox" id="select-all" aria-label="Select all companies">
    ${sortButton("domain", "Company")}${sortButton("status", "Status")}
    <span class="email-label">Contact emails</span><span class="leader-label">Leadership</span>
    ${sortButton("confidence", "Confidence")}</div>`;
  $("#records").innerHTML = list.length
    ? head +
      list
        .map((r) => {
          const emails = r.contact_points,
            people = r.leadership;
          return `<div class="gridrow company" data-host="${escape(r.domain)}">
      <input type="checkbox" aria-label="Select ${escape(r.domain)}" ${selected.has(r.domain) ? "checked" : ""}>
      <button class="identity" aria-label="View ${escape(r.domain)} profile">${identity(r.domain)}</button>
      ${badge(r.status)}
      <div class="emails" title="${escape(emails.join(", "))}"><span class="truncate">${escape(emails[0] || "—")}</span>
       ${emails.length > 1 ? `<span class="extra">+${emails.length - 1}</span>` : ""}</div>
      <div class="leaders">${people.length ? '<div class="flex">' + people.slice(0, 3).map(avatar).join("") + "</div>" : "—"}
      ${people.length > 3 ? "+" + (people.length - 3) : ""}</div>
      ${score(r)}${icon("chevron-right", "end")}
    </div>`;
        })
        .join("")
    : '<p class="empty">No matching profiles. Reset the filters to see all companies.</p>';
  const total = (fn) => list.reduce((n, r) => n + fn(r), 0);
  const count = (value, unit) => number(value) + " " + unit + (value === 1 ? "" : "s");
  $("#metrics").innerHTML = list.length
    ? [
        [
          "layers-3",
          count(
            total((r) => r.sources.length),
            "page",
          ),
        ],
        [
          "mail",
          count(
            total((r) => r.contact_points.length),
            "email",
          ),
        ],
        [
          "users",
          count(
            total((r) => r.leadership.length),
            "leader",
          ),
        ],
        ["cpu", number(total((r) => r.usage.input_tokens + r.usage.output_tokens)) + " tokens"],
        ["database", "$" + total((r) => r.usage.estimated_api_cost_usd).toFixed(2) + " API cost"],
      ]
        .map(([i, v]) => `<span>${icon(i)}${v}</span>`)
        .join("")
    : "";
  selection();
}

$("#records").onclick = (e) => {
  const button = e.target.closest("[data-sort]");
  if (button) {
    const key = button.dataset.sort;
    direction = key === sortKey ? -direction : 1;
    sortKey = key;
    renderResults();
    $(`[data-sort="${key}"]`).focus();
    return;
  }
  const row = e.target.closest("[data-host]");
  if (e.target.id === "select-all") {
    selected.clear();
    if (e.target.checked) profiles.forEach((r) => selected.add(r.domain));
    renderResults();
    $("#select-all").focus();
  } else if (row && e.target.matches("input")) {
    const host = row.dataset.host;
    if (e.target.checked) selected.add(host);
    else selected.delete(host);
    selection();
  } else if (row) {
    const company = profiles.find((r) => r.domain === row.dataset.host);
    if (directoryMode) openListing(company);
    else openProfile(company);
  }
};
function link(url, label) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return "";
    return `<a target="_blank" rel="noopener noreferrer" href="${escape(u.href)}">${escape(label)}${icon("arrow-up-right", "small-icon")}</a>`;
  } catch {
    return "";
  }
}
function openProfile(r) {
  const warnings = [...r.warnings];
  if (r.domain === "vapi.ai" && /self.improvement/i.test(r.company_overview))
    warnings.push(
      "Self-improvement was advertised for early access. Verify availability before relying on this claim.",
    );
  $("#profile").innerHTML = `<div class="profile-head">
    <div id="profile-title" class="identity">${identity(r.domain)}</div>
    <button class="icon-button" aria-label="Close profile" data-close>${icon("x")}</button></div>
    <div class="px-6 pt-5 pb-10">
    <div class="flex gap-4 items-center">${badge(r.status)}${score(r)}<span class="text-muted text-xs">Confidence</span></div>
    ${warnings.length ? '<div class="notes">' + warnings.map(escape).join("<br>") + "</div>" : ""}
    <h3>Company overview</h3><p>${escape(r.company_overview || "No summary available.")}</p>
    <h3>Target audience</h3><p>${escape(r.target_audience || "No audience identified.")}</p>
    <h3>Contact emails (${r.contact_points.length})</h3>
    ${
      r.contact_points
        .map(
          (email) => `<div class="detail-row justify-between">
      <button data-copy="${escape(email)}" title="Copy email"><span class="truncate">${escape(email)}</span>${icon("copy")}</button>
      ${link(r.contact_sources[email], "Source")}</div>`,
        )
        .join("") || "<p>No public email found.</p>"
    }
    <h3>Leadership (${r.leadership.length})</h3>
    ${
      r.leadership
        .map(
          (
            p,
          ) => `<div class="detail-row">${avatar(p)}<div class="flex-1"><b class="font-semibold">${escape(p.name)}</b><small>${escape(p.role)}</small></div>
    <div class="flex flex-wrap gap-2">${link(p.linkedin_url, "LinkedIn")}${link(p.source_url, "Source")}</div></div>`,
        )
        .join("") || "<p>No leadership title verified on the pages visited.</p>"
    }
    <details class="mt-6"><summary class="font-semibold cursor-pointer">Sources (${r.sources.length})</summary>
    ${r.sources.map((s) => `<div class="detail-row">${link(s, s.replace(/^https:\/\//, ""))}</div>`).join("")}</details>
    <p class="mt-6 text-xs">${r.usage.input_tokens} input tokens · ${r.usage.output_tokens} output tokens · $${r.usage.estimated_api_cost_usd.toFixed(2)} API cost</p></div>`;
  $("#drawer").showModal();
  $("#drawer").scrollTop = 0;
}
$("#profile").onclick = async (e) => {
  const button = e.target.closest("[data-copy]");
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copy);
    button.innerHTML = icon("check") + "Copied";
    setTimeout(() => {
      button.innerHTML =
        '<span class="truncate">' + escape(button.dataset.copy) + "</span>" + icon("copy");
    }, 1300);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(button);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  }
};
$("#help").onclick = () => $("#guide").showModal();
document.querySelectorAll("dialog").forEach((d) =>
  d.addEventListener("click", (e) => {
    if (
      e.target.closest("[data-close]") ||
      (e.target === d &&
        (e.clientX < d.getBoundingClientRect().left ||
          e.clientX > d.getBoundingClientRect().right ||
          e.clientY < d.getBoundingClientRect().top ||
          e.clientY > d.getBoundingClientRect().bottom))
    )
      d.close();
  }),
);

function csv(list) {
  const quote = (value) => {
    let s = String(value ?? "");
    if (/^\s*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const fields = Object.keys(list[0]);
  return [
    fields.join(","),
    ...list.map((r) =>
      fields
        .map((k) => quote(typeof r[k] === "object" && r[k] !== null ? JSON.stringify(r[k]) : r[k]))
        .join(","),
    ),
  ].join("\r\n");
}
function formats(open) {
  $("#formats").hidden = !open;
  $("#export").setAttribute("aria-expanded", String(open));
}
$("#export").onclick = () => formats($("#formats").hidden);
document.addEventListener("click", (e) => {
  if (!e.target.closest("#export")) formats(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") formats(false);
});
$("#formats").onclick = (e) => {
  const format = e.target.closest("button")?.dataset.format;
  if (!format) return;
  const data = sorted().filter((r) => !selected.size || selected.has(r.domain));
  download(directoryMode ? data.map(contactColumns) : data, format, directoryMode ? "companies" : "sample");
};
function download(data, format, name) {
  const json = format === "json";
  const blob = new Blob([json ? JSON.stringify(data, null, 2) : csv(data)], {
    type: json ? "application/json" : "text/csv;charset=utf-8",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "relay-" + name + "." + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}


function filterProfiles() {
  if (directoryMode) return;
  const terms = $("#filter").value.trim().toLowerCase().split(/\s+/);
  const state = $("#status").value;
  profiles = sample.filter((r) => {
    if (state && r.status !== state) return false;
    const text = [r.domain, r.company_overview, r.target_audience, ...r.contact_points,
      ...r.leadership.map((person) => person.name + " " + person.role)].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  selected.clear();
  renderResults();
}
$("#filter").oninput = filterProfiles;
$("#status").onchange = filterProfiles;
$("#clear").onclick = () => {
  $("#filter").value = $("#status").value = "";
  sortKey = null;
  filterProfiles();
  $("#filter").focus();
};

let directoryMode = false;
let version = 0;
let visible = 10;
let pending = 0;

const contacts = new Map();
let snapshots = {};
fetch("./static/saved.json").then(r => r.json()).then(data => {snapshots = data;}).catch(() => {});
function leadSummary(host) {
  const result = contacts.get(host);
  if (!result) return icon("mail") + "Find contacts";
  const first = result.emails[0]?.value || result.phones[0]?.value;
  if (first) return icon(result.emails.length ? "mail" : "globe") + escape(first);
  if (result.state === "searching") return "Finding contacts…";
  if (result.links.length) return "View contact links";
  return result.state === "no_contacts" ? "No contacts found" : "Check availability";
}

function contactColumns(row) {
  const data = contacts.get(row.domain) || emptyContacts();
  return {
    ...row,
    lookup_status: contacts.get(row.domain)?.state || "not_checked",
    recommended_contact: data.recommended?.value || "",
    ranking_model: data.recommended?.model || "",
    saved_contacts: [...data.emails,...data.phones,...data.links].filter(e => e.saved).map(e => e.value),
    emails: data.emails.map(e => e.value).join("; "),
    phones: data.phones.map(p => p.value).join("; "),
    contact_links: data.links.map(l => l.value),
    contact_sources: Object.fromEntries([...data.emails,...data.phones,...data.links].map(c => [c.value,c.source])),
    pages_reviewed: data.pages
  };
}

function renderContacts(host) {
  const result = contacts.get(host);
  const row = $(`[data-host="${host}"] .lookup-status`);
  if (row) row.innerHTML = leadSummary(host);
  const panel = $("#contacts");
  if (!panel || panel.dataset.domain !== host) return;
  const status = {
    searching: "Checking public pages…",
    unavailable: "Both lookups failed. Check the domain or use the website link below.",
    saved: "Showing saved contacts. The latest check found no new details.",
    timeout: "The site took too long to respond. Please retry or open its website.",
    rate_limited: "The reader reached its request limit. Try again in a minute.",
    no_contacts: "No business contacts found on the pages checked.",
    found: result.emails.length || result.phones.length ? "" : "No public email or phone found. Try the links below."
  };
  const flags = (value,saved) => value === result.recommended?.value
    ? '<span class="ranked">AI pick</span>' : saved ? '<span class="saved">Saved</span>' : "";
  const details = [...result.emails, ...result.phones].map(({value,source,saved}) => `
    <div class="detail-row justify-between">
      <button data-copy="${escape(value)}" title="Copy ${escape(value)}">
        <span>${escape(value)}</span>${icon("copy")}
      </button>${flags(value,saved)}${link(source, "Source")}
    </div>`);
  const links = result.links.map(({label,value,source,saved}) =>
    `<div class="detail-row justify-between">${link(value, label)} ${flags(value,saved)}${link(source, "Source")}</div>`);
  panel.innerHTML = `
    <div class="contact-heading"><h3>Public contacts</h3>
    ${result.state !== "searching" ? '<button class="retry" type="button">Check again</button>' : ""}</div>
    ${status[result.state] ? `<p class="hint">${status[result.state]}</p>` : ""}
    ${details.join("")}${links.join("")}
    ${result.recommended ? '<p class="hint">IBM Granite selected a contact from the published options.</p>' : ""}
    ${result.providers?.length ? `<p class="hint">${result.providers.map(escape).join(" · ")} · ${result.pages.length} source page${result.pages.length === 1 ? "" : "s"}</p>` : ""}
    ${["unavailable","timeout","no_contacts","rate_limited"].includes(result.state) ?
      link("https://www.google.com/search?q=" + encodeURIComponent("site:" + host + " contact sales email"), "Search this site for contacts") : ""}`;
  const retry = panel.querySelector(".retry");
  if (retry) retry.onclick = () => startLookup(host, true);
}

function startLookup(host, retry = false) {
  if (!canLookup(host)) {
    if ($("#contacts")) $("#contacts").textContent = "Enter a public company domain to find contacts.";
    return;
  }
  if (contacts.has(host) && (!retry || contacts.get(host).state === "searching")) {
    renderContacts(host);
    return;
  }
  const update = (result) => {
    contacts.set(host, result);
    renderContacts(host);
  };
  const previous = contacts.get(host);
  const saved = previous && (previous.emails.length || previous.phones.length || previous.links.length)
    ? previous : snapshots[host];
  fastLookup(host,update,saved,retry).then(update).catch(() =>
    update(saved ? {...saved,state:"saved"} : {...emptyContacts(), state:"unavailable"}));
}

function listingIdentity(r) {
  return `<span class="logo">${escape(r.name.charAt(0).toUpperCase())}</span>
    <span class="min-w-0"><strong>${escape(r.name)}</strong><small>${escape(r.domain)}</small></span>`;
}

function renderDirectory() {
  $("#results-title").textContent = "Results (" + number(profiles.length) + ")";
  $("#metrics").textContent = "";
  $("#more").hidden = profiles.length <= visible;
  const heading = `<div class="directory-row text-sm text-muted">
    <input id="select-all" type="checkbox" aria-label="Select all matches">
    <label for="select-all">Select all ${number(profiles.length)} matches</label></div>`;
  $("#records").innerHTML = profiles.length
    ? heading + profiles.slice(0, visible).map((r) => `
      <div class="directory-row" data-host="${escape(r.domain)}">
        <input type="checkbox" aria-label="Select ${escape(r.domain)}" ${selected.has(r.domain) ? "checked" : ""}>
        <button aria-label="View ${escape(r.domain)} listing and contacts">
          <span class="identity">${listingIdentity(r)}</span>
          <span class="description"><span class="lookup-status">${leadSummary(r.domain)}</span>${escape(r.description || "")}</span>
          <span class="tag">${escape(r.source)}</span>${icon("chevron-right", "end")}
        </button>
      </div>`).join("")
    : `<p class="empty">${pending ? "Searching company directories…" :
        "No matches. Enter a public company domain to look up its contacts directly."}</p>`;
  selection();
}

function openListing(r) {
  const fields = [["Industry",r.industry], ["Location",r.location], ["YC batch",r.batch], ["Status",r.status]];
  const saved = sample.find((s) => s.domain === r.domain);
  $("#profile").innerHTML = `<div class="profile-head">
    <div id="profile-title" class="identity">${listingIdentity(r)}</div>
    <button class="icon-button" aria-label="Close profile" data-close>${icon("x")}</button></div>
    <div class="px-6 pt-5 pb-10">
      <span class="tag">${escape(r.source)} listing</span>
      <section id="contacts" data-domain="${escape(r.domain)}" aria-live="polite"></section>
      ${saved ? '<button id="saved" class="outline-btn">Open saved profile</button>' : ""}
      ${r.description ? "<h3>Company overview</h3><p>" + escape(r.description) + "</p>" : ""}
      <h3>Website</h3>
      <div class="detail-row justify-between">
        <button data-copy="${escape(r.domain)}" title="Copy domain"><span class="truncate">${escape(r.domain)}</span>${icon("copy")}</button>
        ${link(r.website, "Visit")}
      </div>
      ${fields.filter(([,v]) => v).map(([key,v]) =>
        `<div class="detail-row justify-between"><b>${key}</b><span>${escape(v)}</span></div>`).join("")}
      ${r.source_url ? '<div class="detail-row">' + link(r.source_url, "Y Combinator profile") + "</div>" : ""}
    </div>`;
  startLookup(r.domain);
  if (saved) $("#saved").onclick = () => openProfile(saved);
  $("#drawer").showModal();
  $("#drawer").scrollTop = 0;
}

$("#more").onclick = () => {
  visible += 10;
  renderDirectory();
};

function showMode(samples) {
  version++;
  directoryMode = false;
  $("#lookup").hidden = samples;
  $("#sample-filters").hidden = !samples;
  $("#find-mode").setAttribute("aria-pressed", String(!samples));
  $("#sample-mode").setAttribute("aria-pressed", String(samples));
  $("#filter").value = $("#status").value = $("#query").value = "";
  $("#label").textContent = "Sample data";
  $("#more").hidden = true;
  message("#search-note");
  sortKey = null;
  filterProfiles();
  $(samples ? "#filter" : "#query").focus();
}
$("#find-mode").onclick = () => showMode(false);
$("#sample-mode").onclick = () => showMode(true);
$("#query").oninput = () => {
  $("#query").setCustomValidity("");
  if (!$("#query").value && directoryMode) showMode(false);
};
document.querySelectorAll(".examples button").forEach((btn) => {
  btn.onclick = () => {
    $("#query").value = btn.textContent;
    $("#query").setCustomValidity("");
    $("#lookup").requestSubmit();
  };
});

$("#lookup").onsubmit = (event) => {
  event.preventDefault();
  const query = queryText($("#query").value);
  if (query.length < 2) {
    $("#query").setCustomValidity("Enter a public company name, domain or keyword with at least two characters.");
    $("#query").reportValidity();
    return;
  }
  const request = ++version;
  directoryMode = true;
  sortKey = null;
  visible = 10;
  profiles = [];
  selected.clear();
  pending = 2;
  $("#label").textContent = "Directory";
  const results = { Clearbit: [], YC: [] };
  const failures = [];
  let checked = false;
  function update() {
    profiles = ranked(query, results.Clearbit, results.YC);
    const state = pending ? " · Searching…" : "";
    const warning = failures.length ? " · Unavailable sources — " + failures.join(", ") : "";
    message("#search-note", "Matches for “" + query + "”" + state + warning);
    renderDirectory();
    const first = profiles[0];
    const key = query.toLowerCase();
    if (!checked && first && (first.domain === key || first.name.toLowerCase() === key ||
        first.domain.split(".")[0] === key)) {
      checked = true;
      startLookup(first.domain);
    }
  }
  update();
  // Render partial results as soon as a provider responds. Ignore superseded searches.
  for (const [name, lookup] of [["Clearbit", findNames], ["YC", findStartups]]) {
    lookup(query).then((rows) => { results[name] = rows; })
      .catch(() => failures.push(name))
      .finally(() => {
        if (request !== version) return;
        pending--;
        update();
      });
  }
};

try {
  const response = await fetch("./output.json");
  if (!response.ok) throw Error("Missing sample");
  sample = await response.json();
  filterProfiles();
} catch {
  message("#connection", "Sample profiles unavailable. You can still search for companies.");
}
