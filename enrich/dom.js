() => {
  // Discover links and contact details before dropping navigation and footers.
  const links = [...document.querySelectorAll('a[href]')].slice(0, 2000);
  const profiles = {};
  for (const a of links) {
    if (!/^https:\/\/(?:www\.)?linkedin\.com\/in\/[\w%-]+\/?$/i.test(a.href.split(/[?#]/)[0])) continue;
    let card = a;
    while (card.parentElement && card.innerText.trim().length < 12 &&
           card.parentElement.innerText.length < 350) card = card.parentElement;
    profiles[a.href.split(/[?#]/)[0]] = card.innerText || a.ariaLabel || '';
  }
  const mail = links.filter(a => a.protocol === 'mailto:').map(a => a.pathname);
  const visible = document.body.innerText;
  const textEmails = visible.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/ig) || [];
  const urls = links.map(a => a.href);
  const description = document.querySelector('meta[name="description"]')?.content || '';
  document.querySelectorAll('script,style,svg,noscript,iframe,nav,footer,aside,form,pre,code,dialog,[role="navigation"],[role="banner"],[hidden],[aria-hidden="true"],[id*="cookie" i]').forEach(n => n.remove());
  const body = (document.querySelector('main') || document.body).innerText;
  return {title: document.title, description, body: body.slice(0, 60000),
          urls, emails: mail.concat(textEmails), profiles};
}
