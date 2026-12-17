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
  `<svg aria-hidden="true" class="${cls}"><use href="/static/icons.svg#${name}"/></svg>`;
const sampleNames = { "postman.com": "Postman", "supabase.com": "Supabase", "vapi.ai": "Vapi" };
const company = (host) =>
  sampleNames[host] || host.charAt(0).toUpperCase() + host.split(".")[0].slice(1);
const active = (job) => job && ["running", "stopping"].includes(job.status);
const status = {
  ok: "Complete",
  partial: "Partial",
  failed: "Failed",
  running: "Running",
  stopping: "Stopping",
  complete: "Complete",
  stopped: "Stopped",
  interrupted: "Interrupted",
};
const badge = (value) => `<span class="badge ${value}">${status[value]}</span>`;
const number = (n) => n.toLocaleString("en-US");
let domains = Object.keys(sampleNames),
  profiles = [],
  sample = [],
  jobs = [],
  current = null,
  runningId = null;
let sortKey = null,
  direction = 1,
  poll = null,
  submitting = false,
  modelReady = false;
const selected = new Set();

async function request(path, body) {
  const options = body
    ? {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Relay-Client": "dashboard" },
        body: JSON.stringify(body),
      }
    : {};
  const response = await fetch("/api/" + path, options);
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))).detail;
    throw Error(typeof detail === "string" ? detail : "Check your domain names and try again.");
  }
  return response.json();
}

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
function updateForm() {
  $("#tags").innerHTML = domains
    .map(
      (d, i) => `<span class="chip">${icon("globe")}<span class="truncate">${escape(d)}</span>
    <button type="button" aria-label="Remove ${escape(d)}" data-remove="${i}">${icon("x")}</button></span>`,
    )
    .join("");
  $("#count").textContent = domains.length + " / 10";
  $("#domain").placeholder = domains.length ? "Add domain..." : "Enter a domain, e.g. example.com";
  $("#clear").disabled = !domains.length && !$("#domain").value;
  controls();
}
function add(raw) {
  const items = raw
    .toLowerCase()
    .split(/[,;\s]+/)
    .filter(Boolean)
    .map((s) =>
      s
        .replace(/^https?:\/\//, "")
        .replace(/^www\./, "")
        .replace(/\/$/, ""),
    );
  const invalid = items.some(
    (host) =>
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      host.length > 253 ||
      /\.(internal|localhost|local)$/.test(host),
  );
  const next = [...new Set([...domains, ...items])];
  if (invalid || next.length > 10) {
    message(
      "#error",
      invalid
        ? "Enter public domains without paths or ports, such as example.com."
        : "A run can contain up to 10 domains.",
    );
    return false;
  }
  message("#error");
  domains = next;
  $("#domain").value = "";
  updateForm();
  return true;
}
$("#entry").onclick = (e) => {
  const button = e.target.closest("[data-remove]");
  if (button) {
    domains.splice(Number(button.dataset.remove), 1);
    updateForm();
    message("#error");
  }
  $("#domain").focus();
};
$("#domain").oninput = () => {
  message("#error");
  $("#clear").disabled = false;
};
$("#domain").onkeydown = (e) => {
  if (e.isComposing) return;
  if (["Enter", ",", ";"].includes(e.key)) {
    e.preventDefault();
    add(e.target.value);
  } else if (e.key === "Backspace" && !e.target.value) {
    domains.pop();
    updateForm();
  }
};
$("#domain").onpaste = (e) => {
  const text = e.clipboardData.getData("text");
  if (!/[,;\s]/.test(text.trim())) return;
  e.preventDefault();
  const input = e.target;
  input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
  add(input.value);
};
$("#clear").onclick = () => {
  domains = [];
  add("");
  $("#domain").focus();
};
for (let i = 1; i <= 15; i++)
  $("#limit").add(
    new Option(i + " page" + (i === 1 ? "" : "s") + " per domain", i, i === 7, i === 7),
  );
$("#limit").onchange = () => ($("#limit-label").textContent = $("#limit").selectedOptions[0].text);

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
    all.checked = selected.size === profiles.length;
    all.indeterminate = selected.size > 0 && !all.checked;
  }
}
function renderResults() {
  const list = sorted();
  $("#results-title").textContent = "Results" + (list.length ? " (" + list.length + ")" : "");
  $("#label").textContent = current
    ? active(current)
      ? "Live run"
      : status[current.status]
    : "Sample data";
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
    : `<p class="empty">${active(current) ? "Profiles will appear here as each company finishes." : current ? "No profiles were saved for this run." : "Sample unavailable. Start a run to generate profiles."}</p>`;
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
  } else if (row) openProfile(profiles.find((r) => r.domain === row.dataset.host));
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
  download(data, format, current?.id.slice(0, 8) || "sample");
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

let searchTask = null,
  searchTimer = null,
  startingSearch = false;
const chosen = new Set();
const searching = () => startingSearch || searchTask?.status === "running";
function setSource() {
  const web = $("#source").value === "web";
  $("#place-field").hidden = web;
  $("#hiring-field").hidden = web;
  $("#web-note").hidden = !web;
}
$("#source").onchange = setSource;
$("#examples").onclick = (e) => {
  const example = e.target.closest("button");
  if (example) {
    $("#query").value = example.textContent.trim();
    $("#query").focus();
  }
};
function controls() {
  const busy = searching() || !!runningId || submitting || !modelReady;
  $("#discover").disabled = busy;
  $("#enrich-leads").disabled = busy || !chosen.size;
  $("#enrich-leads").textContent = chosen.size
    ? "Enrich selected (" + chosen.size + ")"
    : "Enrich selected";
  $("#download-leads").disabled = !chosen.size;
  $("#submit").disabled = busy;
  $("#search-progress").hidden = !searching();
  if (!modelReady)
    message(
      "#search-error",
      "Run python download_model.py on the server to enable local AI search.",
    );
  else if (runningId)
    message("#search-error", "A batch is running. You can start a search after it finishes.");
  else if (!$("#search-error").hidden && $("#search-error").textContent.startsWith("A batch"))
    message("#search-error");
}
function renderLeads(task) {
  $("#examples").hidden = true;
  const list = task.matches;
  $("#matches").hidden = false;
  $("#lead-actions").hidden = !list.length;
  $("#match-title").textContent = list.length
    ? "Matched companies (" + list.length + ")"
    : "No matching companies";
  const details = [
    task.request.query,
    task.request.location,
    task.request.hiring ? "Hiring now" : "",
  ].filter(Boolean);
  $("#match-note").textContent = details.join(" · ");
  $("#candidates").innerHTML = list.length
    ? `<label class="flex items-center gap-3 px-4 sm:px-6 py-3 text-sm font-medium text-muted bg-stone-50"><input type="checkbox" id="choose-all" checked/>Select all<span class="ml-auto">Ranked by Qwen</span></label>` +
      list
        .map((lead, index) => {
          const info = [
            lead.location,
            lead.team ? lead.team + (lead.team === 1 ? " person" : " people") : "",
            lead.hiring ? "Hiring" : "",
          ].filter(Boolean);
          return `<article class="candidate">
   <input type="checkbox" id="lead-${index}" data-lead="${index}" checked aria-label="Select ${escape(lead.domain)}">
   <div class="min-w-0 flex-1 break-words">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1"><label class="font-semibold cursor-pointer" for="lead-${index}">${escape(lead.name)}</label>
    <span class="text-muted text-sm">${escape(lead.domain)}</span></div>
    <p class="summary">${escape(lead.evidence)}</p>
    <div class="flex flex-wrap items-center mt-2 gap-x-3 gap-y-1 text-[13px] text-muted">
     ${info.map((s) => `<span>${escape(s)}</span>`).join("")}
     ${link(lead.url, task.request.source === "web" ? "Web source" : "YC profile")}</div>
   </div></article>`;
        })
        .join("")
    : `<p class="empty">Try a broader product category or remove a filter.</p>`;
  chosen.clear();
  list.forEach((lead) => chosen.add(lead.domain));
  const u = task.usage;
  $("#match-info").textContent = task.reviewed
    ? `Qwen reviewed ${task.reviewed} candidates · ${number(u.input_tokens + u.output_tokens)} tokens · Check sources before outreach.`
    : `No candidates found in this source · ${number(u.input_tokens + u.output_tokens)} tokens`;
}
$("#candidates").onchange = (e) => {
  const all = $("#choose-all");
  if (e.target === all)
    document.querySelectorAll("[data-lead]").forEach((input) => (input.checked = all.checked));
  chosen.clear();
  document
    .querySelectorAll("[data-lead]:checked")
    .forEach((input) => chosen.add(searchTask.matches[input.dataset.lead].domain));
  all.checked = chosen.size === searchTask.matches.length;
  all.indeterminate = chosen.size > 0 && !all.checked;
  controls();
};
$("#download-leads").onclick = () =>
  download(
    searchTask.matches.filter((lead) => chosen.has(lead.domain)),
    "csv",
    "lead-search",
  );
$("#enrich-leads").onclick = async () => {
  if (!chosen.size || searching() || runningId || submitting) return;
  domains = [...chosen];
  $("#domain").value = "";
  message("#error");
  await startBatch("#search-error", 7);
};
async function watchSearch(id, restore = false) {
  clearTimeout(searchTimer);
  try {
    const task = await request("searches/" + id);
    if (searchTask && searchTask.id !== id && !restore) return;
    searchTask = task;
    $("#search-terms").hidden = !task.queries;
    if (task.queries) {
      $("#main-query").textContent = task.queries.search;
      $("#related-query").textContent = task.queries.related;
    }
    if (restore) {
      $("#query").value = task.request.query;
      $("#source").value = task.request.source;
      setSource();
      $("#place").value = task.request.location;
      $("#hiring").checked = task.request.hiring;
      $("#maximum").value = task.request.limit;
    }
    message("#search-error");
    $("#examples").hidden = task.status !== "failed";
    if (task.status !== "complete") $("#matches").hidden = true;
    if (task.status === "running") {
      $("#search-stage").textContent = task.stage + "…";
      searchTimer = setTimeout(() => watchSearch(id), 2200);
    } else if (task.status === "failed") message("#search-error", task.stage);
    else renderLeads(task);
  } catch (error) {
    searchTask = null;
    message("#search-error", error.message + " Refresh to reconnect.");
  }
  controls();
  renderProgress();
}
$("#discovery").onsubmit = async (e) => {
  e.preventDefault();
  if (searching() || runningId || submitting) return;
  const query = $("#query").value.trim();
  if (query.length < 3) {
    message("#search-error", "Describe a product, industry or target customer.");
    return;
  }
  const source = $("#source").value;
  startingSearch = true;
  message("#search-error");
  $("#matches").hidden = true;
  $("#examples").hidden = true;
  $("#search-terms").hidden = true;
  $("#search-stage").textContent = "Qwen is planning the search…";
  controls();
  try {
    searchTask = await request("searches", {
      query,
      source,
      limit: Number($("#maximum").value),
      location: source === "web" ? "" : $("#place").value.trim(),
      hiring: source === "directory" && $("#hiring").checked,
    });
    await watchSearch(searchTask.id);
  } catch (error) {
    message("#search-error", error.message);
  } finally {
    startingSearch = false;
    controls();
    renderProgress();
  }
};

function renderProgress() {
  const box = $("#progress");
  box.hidden = !searching() && !runningId && current?.status !== "interrupted" && modelReady;
  if (!modelReady) {
    box.innerHTML =
      "Sample mode · Run <code>python download_model.py</code> on the server to enable live enrichment.";
  } else if (searching()) {
    box.innerHTML = '<a class="text-accent" href="#find">Lead search in progress →</a>';
  } else if (active(current)) {
    const done = current.results.length,
      total = current.domains.length;
    box.innerHTML = `<div class="flex gap-3 items-center justify-between">
      <div class="min-w-0"><b class="font-semibold block truncate">${escape(current.stage)} · ${escape(current.domains[done] || "Finishing")}</b>
      <small class="block mt-1 text-muted">${done} of ${total} completed. Local processing can take several minutes.</small></div>
      <button class="outline-btn shrink-0" id="stop" ${current.status === "stopping" ? "disabled" : ""}>${current.status === "stopping" ? "Stopping…" : "Stop after current"}</button></div>
      <progress max="${total}" value="${done}" aria-label="Companies complete"></progress>`;
  } else if (runningId) {
    box.innerHTML =
      '<a class="text-accent font-medium" href="#run/' +
      escape(runningId) +
      '">View the active run →</a>';
  } else if (current?.status === "interrupted") {
    box.textContent = "This run was interrupted. Completed profiles are still available.";
  }
}
async function refresh() {
  const data = await request("runs");
  jobs = data.runs;
  runningId = jobs.find(active)?.id || null;
  modelReady = data.model_ready;
  const web = $("#source option[value=web]");
  web.disabled = !data.web_search;
  web.textContent = data.web_search ? "Web via Tavily" : "Web via Tavily · key required";
  if (data.search_id && data.search_id !== searchTask?.id && !startingSearch)
    await watchSearch(data.search_id, true);
  $("#model").innerHTML =
    `<i class="dot ${modelReady ? "" : "off"}"></i>${modelReady ? "Local model ready" : "Sample mode"}`;
  $("#model").title = data.model;
  updateForm();
}
function renderHistory() {
  const rows = jobs.map((j) => {
    const when = new Date(j.created).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    return `<a class="history-row" href="#run/${escape(j.id)}">
      <span class="logo">${icon("history")}</span>
      <div class="min-w-0"><b>${escape(j.domains.join(", "))}</b><small>${escape(when)} · ${j.count} of ${j.domains.length} profiles</small></div>
      ${badge(j.status)}${icon("chevron-right", "end")}</a>`;
  });
  $("#past").innerHTML =
    rows.join("") +
    `<a class="history-row" href="#sample">
    <span class="logo">${icon("layers-3")}</span><div class="min-w-0"><b>Sample data</b><small>Postman, Supabase, and Vapi</small></div>
    <span class="ml-auto"></span>${icon("chevron-right", "end")}</a>`;
}
function display(job) {
  if (job?.id !== current?.id) {
    selected.clear();
    sortKey = null;
    formats(false);
  }
  current = job;
  profiles = current ? current.results : sample;
  renderProgress();
  renderResults();
}
let viewVersion = 0;
async function navigate() {
  clearTimeout(poll);
  const version = ++viewVersion;
  const hash = location.hash;
  const history = hash === "#history";
  $("#history").hidden = !history;
  const find = hash === "#find";
  $("#workspace").hidden = history || find;
  $("#find").hidden = !find;
  document.querySelectorAll("nav a").forEach((a) => a.removeAttribute("aria-current"));
  $(history ? "#history-tab" : find ? "#find-tab" : "#home-tab").setAttribute(
    "aria-current",
    "page",
  );
  try {
    await refresh();
    if (version !== viewVersion) return;
    const key = hash.startsWith("#run/") ? hash.slice(5) : hash === "#sample" ? null : runningId;
    if (history) renderHistory();
    else if (!find) {
      const job = key ? await request("runs/" + encodeURIComponent(key)) : null;
      if (version !== viewVersion) return;
      if (job || hash === "#sample") {
        domains = job ? [...job.domains] : Object.keys(sampleNames);
        $("#domain").value = "";
        message("#error");
        $("#limit").value = job?.max_pages ?? 7;
        $("#limit").onchange();
        updateForm();
      }
      display(job);
    }
    message("#connection");
    if (runningId) poll = setTimeout(checkRun, 2500);
  } catch (error) {
    message("#connection", error.message);
  }
}
async function checkRun() {
  const version = viewVersion;
  const key = runningId;
  if (!key) return;
  try {
    const job = await request("runs/" + key);
    if (version !== viewVersion) return;
    message("#connection");
    if (!active(job)) {
      runningId = null;
      updateForm();
      if (location.hash === "#history") {
        await navigate();
        return;
      }
    }
    if (location.hash === "#history") {
      const item = jobs.find((j) => j.id === key);
      if (item) {
        item.count = job.results.length;
        item.status = job.status;
      }
      renderHistory();
    } else if (current?.id === key) {
      if (job.results.length !== profiles.length || !active(job)) display(job);
      else if (current.stage !== job.stage || job.status !== current.status) {
        current = job;
        renderProgress();
      }
    } else renderProgress();
  } catch {
    message("#connection", "Connection interrupted. Retrying…");
  }
  if (version === viewVersion && runningId) poll = setTimeout(checkRun, 2500);
}
$("#new-run").onsubmit = async (e) => {
  e.preventDefault();
  if (submitting || runningId || !add($("#domain").value)) return;
  if (!domains.length) {
    message("#error", "Enter at least one company domain.");
    $("#domain").focus();
    return;
  }
  await startBatch("#error", Number($("#limit").value));
};
async function startBatch(errorTarget, pages) {
  submitting = true;
  updateForm();
  try {
    const job = await request("runs", { domains, max_pages: pages });
    runningId = job.id;
    location.hash = "#run/" + job.id;
  } catch (error) {
    message(errorTarget, error.message);
    await refresh().catch(() => {});
    renderProgress();
  } finally {
    submitting = false;
    updateForm();
  }
}
$("#progress").onclick = async (e) => {
  if (!e.target.closest("#stop")) return;
  try {
    const job = await request("runs/" + current.id + "/stop", {});
    if (current?.id === job.id) display(job);
  } catch (error) {
    message("#error", error.message);
  }
};
window.addEventListener("hashchange", navigate);
updateForm();
try {
  sample = await request("sample").catch(() => []);
  await navigate();
} catch (error) {
  message("#connection", "Unable to load the dashboard. " + error.message);
}
