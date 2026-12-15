// Website analytics and referral redirects are counted per browser actor, so
// crawlers, link checkers, AI fetchers and speculative prefetches inflate them.
// Plugin events are unaffected: they come from Figma's iframe, never from here.

const AUTOMATED_USER_AGENT = new RegExp([
  'bot\\b', 'bot/', 'crawl', 'spider', 'slurp', 'headless', 'lighthouse', 'pagespeed',
  'preview', 'facebookexternalhit', 'embedly', 'quora link', 'whatsapp', 'skypeuripreview',
  'python-requests', 'python-urllib', 'aiohttp', 'httpx', 'curl/', 'wget', 'go-http-client',
  'axios', 'node-fetch', 'undici', 'okhttp', 'java/', 'libwww', 'scrapy', 'httpclient',
  'phantomjs', 'puppeteer', 'playwright', 'selenium', 'chatgpt-user', 'oai-searchbot',
  'gptbot', 'claude-web', 'claudebot', 'perplexity', 'bytespider', 'amazonbot', 'applebot',
  'ahrefs', 'semrush', 'mj12', 'dotbot', 'petalbot', 'yandex', 'baiduspider', 'duckduckbot',
  'bingpreview', 'google-inspectiontool', 'feedfetcher', 'uptime', 'pingdom', 'statuscake',
].join('|'), 'i');

export function isAutomatedUserAgent(userAgent: string | null | undefined): boolean {
  const value = (userAgent || '').trim();
  return value.length === 0 || AUTOMATED_USER_AGENT.test(value);
}

export function isPrefetchRequest(headers: Pick<Headers, 'get'>): boolean {
  const purpose = `${headers.get('sec-purpose') || ''} ${headers.get('purpose') || ''}`.toLowerCase();
  return purpose.includes('prefetch') || purpose.includes('prerender')
    || headers.get('next-router-prefetch') === '1'
    || headers.get('x-moz') === 'prefetch';
}

export function isAutomatedWebRequest(headers: Pick<Headers, 'get'>): boolean {
  return isAutomatedUserAgent(headers.get('user-agent')) || isPrefetchRequest(headers);
}
