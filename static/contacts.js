// Extract only contacts published on the company's own public pages.
const role = /(?:^|[._+-])(?:sales|team|contact(?:us)?|info|support|help(?:desk)?|hello|hi|office|admin|inquir(?:y|ies)|enquir(?:y|ies)|business|partnerships?|partners?|bizdev|marketing|media|press|communications|pr|careers?|hr|jobs|recruiting|customerservice|care|customer|service|feedback|success|connect|general|investors?|ir|welcome|talk|growth|solutions|demo|outreach|events|community)(?:$|[._+-])/i;
const sameSite = (host, domain) => host === domain || host.endsWith("." + domain);
const publicHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function canLookup(host) {
  return host.length <= 253 && publicHost.test(host) &&
    !/\.(?:internal|localhost|local|test|onion|arpa|invalid|example|lan|home)$/i.test(host);
}

function safeURL(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
    u.hash = "";
    u.search = "";
    return u;
  } catch { return null; }
}

function channel(url) {
  const path = url.pathname.toLowerCase().replace(/\.(?:html?|php|aspx?)$/, "").replace(/\/$/, "");
  if (/\/(?:contact[-_]?sales|sales|request[-_](?:a[-_])?demo|request-for-services|talk-to-sales|book-a-demo)$/.test(path)) return "Sales";
  if (/\/(?:contact(?:[-_]?us)?|get-in-touch|contacts)$/.test(path)) return "Contact";
  if (/\/(?:support|help|help-center|customer-care|contact-support)$/.test(path) ||
      (!path && /^(?:support|help)\./.test(url.hostname))) return "Support";
  if (/\/(?:offices|locations|global-locations|worldwide|contact\/country)$/.test(path)) return "Offices";
  return "";
}

export function emptyContacts() {
  return { emails: [], phones: [], links: [], pages: [], state: "searching" };
}

function add(list, item, max) {
  if (list.length < max && !list.some((r) => r.value === item.value)) list.push(item);
}

export function extract(result, domain, requested, text) {
  const separator = "Markdown Content:";
  const pos = text.indexOf(separator);
  if (pos < 0) return false;
  const header = text.slice(0, pos);
  const body = text.slice(pos + separator.length);
  const page = safeURL(header.match(/^Final URL: (\S+)/m)?.[1] || requested);
  if (!page || !sameSite(page.hostname, domain) || body.trim().length < 12 ||
      /returned error|^Title:.*(?:404|not found|access denied|just a moment|captcha|forbidden)/im.test(header))
    return false;
  const source = page.href;

  const rememberLink = (label, url) => {
    if (label && !result.links.some((l) => l.label === label))
      add(result.links, { label, value: url.href, source }, 5);
  };
  // A fallback path may resolve to a branded error page with HTTP 200.
  if (/^\s*(?:#*\s*)?(?:404|page not found|access denied|verify you are human)\b/i.test(body)) {
    return false;
  }
  result.pages.push(source);
  rememberLink(channel(page), page);
  for (const match of body.matchAll(/\]\((https:\/\/[^\s)"<>]+)/gi)) {
    const u = safeURL(match[1]);
    if (!u) continue;
    if (sameSite(u.hostname, domain)) rememberLink(channel(u), u);
    else if (/^(?:www\.)?linkedin\.com$/.test(u.hostname) && /^\/company\/[\w-]+\/?$/.test(u.pathname))
      rememberLink("LinkedIn", u);
  }
  for (const m of body.matchAll(/\b([a-z\d._+-]{1,64})@([a-z\d.-]+\.[a-z]{2,63})\b/gi)) {
    const local = m[1].toLowerCase();
    const host = m[2].toLowerCase();
    if (!role.test(local) || !sameSite(host, domain) || !publicHost.test(host) ||
        /no[-_.]?reply|example|sample|test|placeholder|\.\./i.test(local)) continue;
    add(result.emails, {value: local + "@" + host, source}, 12);
  }
  // Prefer telephone links and labeled business numbers. Also accept standalone international numbers.
  for (const m of body.matchAll(/(?:\btel:|\b(?:phone|call us|telephone|tel|toll[- ]free)\s*[:.]?\s*|^[ \t]*(?=\+))([+\d(][\d ().-]{6,26}\d)/gim)) {
    const digits = m[1].replace(/\D/g,"");
    if (digits.length < 8 || digits.length > 15 || /^(\d)\1+$/.test(digits)) continue;
    add(result.phones, {value: (m[1].startsWith("+") ? "+" : "") + digits, source}, 6);
  }
  return true;
}

export async function lookup(domain, notify, signal) {
  const result = emptyContacts();
  if (!canLookup(domain)) return {...result, state: "unavailable"};
  const home = "https://" + domain;
  const attempted = new Set();
  let limited = false;
  async function visit(url) {
    attempted.add(url);
    try {
      const response = await fetch("https://r.jina.ai/" + url, {
        credentials: "omit", referrerPolicy: "no-referrer", signal: signal || AbortSignal.timeout(7500)
      });
      if (response.status === 429) limited = true;
      if (!response.ok || Number(response.headers.get("content-length")) > 1600000) return;
      const text = (await response.text()).slice(0, 900000);
      if (extract(result, domain, url, text)) notify(result);
    } catch { /* An unavailable page must not discard other results. */ }
  }
  await visit(home);
  // Follow official contact routes first. Fallback paths are never shown unless successfully read.
  while (!signal?.aborted && !limited && attempted.size < 3 && !result.emails.length) {
    const choices = ["Contact","Sales","Support","Offices"]
      .map((label) => result.links.find((l) => l.label === label)?.value)
      .filter(Boolean);
    if (!result.links.some((l) => l.label === "Contact")) choices.push(home + "/contact", home + "/contact-us");
    const next = choices.find((url) => !attempted.has(url) && !result.pages.includes(url));
    if (!next) break;
    await visit(next);
  }
  result.state = limited ? "rate_limited" : !result.pages.length ? "unavailable" :
    result.emails.length || result.phones.length || result.links.length ? "found" : "no_contacts";
  return result;
}
