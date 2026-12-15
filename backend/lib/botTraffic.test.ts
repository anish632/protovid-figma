import assert from 'node:assert/strict';
import test from 'node:test';
import { isAutomatedUserAgent, isAutomatedWebRequest, isPrefetchRequest } from './botTraffic.js';

const headers = (values: Record<string, string>) => new Headers(values);

test('real browsers count as people', () => {
  for (const ua of [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  ]) assert.equal(isAutomatedUserAgent(ua), false, ua);
});

test('crawlers, headless browsers, AI fetchers and scripts are excluded', () => {
  for (const ua of [
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
    'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
    'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
    'facebookexternalhit/1.1',
    'curl/8.7.1',
    'python-requests/2.32.3',
    'node-fetch/1.0 (+https://github.com/bitinn/node-fetch)',
  ]) assert.equal(isAutomatedUserAgent(ua), true, ua);
});

test('a missing user agent is treated as automated', () => {
  assert.equal(isAutomatedUserAgent(null), true);
  assert.equal(isAutomatedUserAgent('   '), true);
});

test('speculative prefetches are not clicks', () => {
  assert.equal(isPrefetchRequest(headers({ 'sec-purpose': 'prefetch;prerender' })), true);
  assert.equal(isPrefetchRequest(headers({ purpose: 'prefetch' })), true);
  assert.equal(isPrefetchRequest(headers({ 'next-router-prefetch': '1' })), true);
  assert.equal(isPrefetchRequest(headers({})), false);
});

test('a real browser navigation is counted', () => {
  assert.equal(isAutomatedWebRequest(headers({
    'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  })), false);
});
