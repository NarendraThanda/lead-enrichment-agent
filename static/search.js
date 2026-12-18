import { canLookup } from "./contacts.js?v=4";
const ycURL = "https://yc-oss.github.io/api/companies/all.json";
const suggestURL = "https://autocomplete.clearbit.com/v1/companies/suggest?query=";
const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const norm = (s) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").trim();

function domain(value) {
  if (typeof value !== "string" || !value || /\s/.test(value)) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : "https://" + value);
    const host = url.hostname.replace(/^www\./, "");
    if (url.username || url.password || !domainPattern.test(host) || host.length > 253) return "";
    return host;
  } catch {
    return "";
  }
}

export function queryText(raw) {
  const input = raw.trim().replace(/\s+/g, " ");
  if (input.includes("@")) return "";
  const host = domain(input);
  if (host) return host;
  return /[:/?#]/.test(input) ? "" : input;
}

async function getList(url, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let records;
  try {
    const response = await fetch(url, {
      signal: controller.signal, referrerPolicy: "no-referrer", credentials: "omit"
    });
    if (!response.ok) throw Error("Directory unavailable");
    records = await response.json();
  } finally {clearTimeout(timer);}
  if (!Array.isArray(records)) throw Error("Unexpected directory response");
  return records;
}

function listing(row, source) {
  const yc = source === "YC";
  const host = domain(yc ? row?.website : row?.domain);
  if (!host || typeof row.name !== "string" || !row.name.trim()) return null;
  const field = (key) => yc && typeof row[key] === "string" ? row[key].trim() : "";
  return {
    name: row.name.trim(), domain: host, website: "https://" + host,
    description: field("one_liner"), industry: field("industry"), location: field("all_locations"),
    batch: field("batch"), status: field("status"), source,
    source_url: yc && field("url").startsWith("https://www.ycombinator.com/companies/") ? row.url : ""
  };
}

let directory;
export async function findStartups(query) {
  // Share the download across searches, but allow retries after an outage.
  directory ??= getList(ycURL, 20000).then((rows) => rows.flatMap((row) => {
    const company = listing(row, "YC");
    if (!company) return [];
    const text = norm([company.name, company.domain, company.description, company.industry,
      company.location, row.tags, row.regions, row.subindustry].join(" "));
    return [{company, text}];
  })).catch((error) => { directory = null; throw error; });
  const terms = norm(query).split(" ");
  return (await directory).filter(({text}) => terms.every((term) => text.includes(term)))
    .map(({company}) => company);
}

export async function findNames(query) {
  const rows = await getList(suggestURL + encodeURIComponent(query), 9000);
  return rows.map((row) => listing(row, "Clearbit")).filter(Boolean);
}

export function ranked(query, suggestions, startups) {
  const key = norm(query);
  const score = (r) => {
    const name = norm(r.name);
    const matches = r.domain === key ? 150 : name === key || r.domain.split(".")[0] === key ? 100
      : name.startsWith(key) || r.domain.startsWith(key) ? 60
      : name.includes(key) || r.domain.includes(key) ? 40 : 0;
    return matches + (r.source === "YC" ? 4 : 0) - (r.status === "Inactive" ? 10 : 0);
  };
  const byDomain = new Map();
  for (const item of [...startups, ...suggestions]) {
    if (!byDomain.has(item.domain)) byDomain.set(item.domain, item);
  }
  // A pasted website can be researched even when both directories miss it.
  if (canLookup(key) && !byDomain.has(key)) {
    const direct = listing({ name: key.split(".")[0], domain: key }, "Domain");
    if (direct) byDomain.set(key, direct);
  }
  return [...byDomain.values()].map((item) => ({item, weight: score(item)}))
    .sort((a,b) => b.weight - a.weight).map(({item}) => item);
}
