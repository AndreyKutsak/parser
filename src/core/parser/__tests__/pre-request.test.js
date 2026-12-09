'use strict';

const {
  isPreRequestActive, runPreRequest, extractPreVars, applyPreVars, mergeCookieStrings, setCookieToHeader,
} = require('../pre-request');

// Фрагмент сторінки на Laravel Livewire (як service-market.com.ua/ua/tracking)
const SNAPSHOT = '{"data":{"orderId":"","recaptcha":false},"memo":{"name":"orderstatus.form","path":"ua\\/tracking"},"checksum":"abc"}';
const PAGE = `<html><head><meta name="csrf-token" content="META-TOKEN"></head><body>
  <div wire:snapshot='${SNAPSHOT}' wire:id="x1" class="status-page__wrap"><form id="form_component"></form></div>
  <script src="/livewire/livewire.min.js" data-csrf="CSRF-123" data-update-uri="/ua/livewire/update"></script>
</body></html>`;

describe('extractPreVars', () => {
  test('атрибут (у тому числі з двокрапкою) і текст за CSS-селектором', () => {
    const vars = extractPreVars(PAGE, [
      { name: 'token', selector: 'script[data-csrf]', attr: 'data-csrf' },
      { name: 'snapshot', selector: 'div.status-page__wrap', attr: 'wire:snapshot' },
    ]);
    expect(vars.token).toBe('CSRF-123');
    expect(vars.snapshot).toBe(SNAPSHOT);
  });

  test('regex по сирому HTML — перша група', () => {
    const vars = extractPreVars(PAGE, [{ name: 'csrf', regex: 'name="csrf-token" content="([^"]+)"' }]);
    expect(vars.csrf).toBe('META-TOKEN');
  });

  test('кирилична назва змінної', () => {
    const vars = extractPreVars(PAGE, [{ name: 'токен', selector: 'script[data-csrf]', attr: 'data-csrf' }]);
    expect(vars['токен']).toBe('CSRF-123');
  });

  test('змінну не знайдено — зрозуміла помилка', () => {
    expect(() => extractPreVars(PAGE, [{ name: 'snapshot', selector: '.nope', attr: 'wire:snapshot' }]))
      .toThrow(/змінну "snapshot" не знайдено/);
  });
});

describe('applyPreVars', () => {
  const vars = { token: 'CSRF-123', snapshot: SNAPSHOT, q: 'a b&c' };

  test('тіло-об\'єкт: підстановка в листки, після JSON.stringify — валідний JSON', () => {
    const req = {
      url: 'https://shop.test/ua/livewire/update',
      headers: { 'X-CSRF-TOKEN': '{{pre.token}}' },
      body: {
        format: 'json',
        data: {
          _token: '{{pre.token}}',
          components: [{ snapshot: '{{pre.snapshot}}', updates: { orderId: '618083101' }, calls: [] }],
        },
      },
    };
    const out = applyPreVars(req, vars);
    const parsed = JSON.parse(JSON.stringify(out.body.data));
    expect(parsed._token).toBe('CSRF-123');
    expect(parsed.components[0].snapshot).toBe(SNAPSHOT);
    expect(out.headers['X-CSRF-TOKEN']).toBe('CSRF-123');
    expect(req.body.data._token).toBe('{{pre.token}}'); // оригінал не змінено
  });

  test('тіло-рядок JSON: значення з лапками екрануються', () => {
    const out = applyPreVars({ url: 'u', body: { format: 'json', data: '{"s":"{{pre.snapshot}}"}' } }, vars);
    expect(JSON.parse(out.body.data).s).toBe(SNAPSHOT);
  });

  test('URL і form-тіло — кодуються; {{поле}} записів не чіпаємо', () => {
    const out = applyPreVars({
      url: 'https://shop.test/s?q={{pre.q}}&id={{Артикул}}',
      body: { format: 'form', data: 'q={{pre.q}}&t={{pre.token}}' },
    }, vars);
    expect(out.url).toBe('https://shop.test/s?q=a%20b%26c&id={{Артикул}}');
    expect(new URLSearchParams(out.body.data).get('q')).toBe('a b&c');
  });

  test('невідома змінна лишається як є', () => {
    expect(applyPreVars({ url: '/x/{{pre.unknown}}' }, vars).url).toBe('/x/{{pre.unknown}}');
  });
});

describe('cookies', () => {
  test('Set-Cookie → рядок Cookie; новіші значення перекривають старі', () => {
    const fromSet = setCookieToHeader([
      'XSRF-TOKEN=eyJ1; expires=Mon; path=/; samesite=lax',
      'servicemarket_session=eyJ2; path=/; httponly',
    ]);
    expect(fromSet).toBe('XSRF-TOKEN=eyJ1; servicemarket_session=eyJ2');
    expect(mergeCookieStrings('a=1; servicemarket_session=old', fromSet))
      .toBe('a=1; servicemarket_session=eyJ2; XSRF-TOKEN=eyJ1');
  });
});

describe('runPreRequest', () => {
  test('GET без тіла, cookies сесії + змінні', async () => {
    const calls = [];
    const engine = {
      fetchPage: async (url, opts) => {
        calls.push({ url, opts });
        const cheerio = require('cheerio');
        return { $: cheerio.load(PAGE), rawBody: PAGE, status: 200, setCookie: ['sess=S1; path=/'] };
      },
    };
    const pre = await runPreRequest(
      { url: 'https://shop.test/ua/tracking', vars: [{ name: 'token', selector: 'script[data-csrf]', attr: 'data-csrf' }] },
      engine,
      { cookies: 'auth=A', method: 'POST', body: { format: 'json', data: { x: 1 } }, jsonHtmlField: 'html' },
    );
    expect(calls[0].opts).toMatchObject({ method: 'GET', body: null, jsonHtmlField: null, cookies: 'auth=A' });
    expect(pre).toEqual({ status: 200, vars: { token: 'CSRF-123' }, cookies: 'auth=A; sess=S1' });
  });

  test('HTTP-помилка сторінки — помилка з прапорцем isPreRequest', async () => {
    const engine = { fetchPage: async () => ({ $: require('cheerio').load(''), status: 403, setCookie: [] }) };
    await expect(runPreRequest({ url: 'https://shop.test/p', vars: [] }, engine))
      .rejects.toMatchObject({ isPreRequest: true, message: expect.stringMatching(/HTTP 403/) });
  });

  test('503 / обрив — повторює і зрештою отримує сторінку', async () => {
    const cheerio = require('cheerio');
    let calls = 0;
    const engine = {
      fetchPage: async () => {
        calls++;
        if (calls === 1) throw Object.assign(new Error('Request failed with status code 503'), { response: { status: 503 } });
        if (calls === 2) return { $: cheerio.load(''), status: 502, setCookie: [] };
        return { $: cheerio.load('<i data-t="ok"></i>'), rawBody: '<i data-t="ok"></i>', status: 200, setCookie: [] };
      },
    };
    const pre = await runPreRequest({ url: 'https://shop.test/p', vars: [{ name: 't', selector: 'i', attr: 'data-t' }] }, engine, {}, { retryDelayMs: 1 });
    expect(calls).toBe(3);
    expect(pre.vars.t).toBe('ok');
  });

  test('503 після всіх спроб — помилка; 4xx не повторюється', async () => {
    let calls = 0;
    const engine = { fetchPage: async () => { calls++; return { $: require('cheerio').load(''), status: 503, setCookie: [] }; } };
    await expect(runPreRequest({ url: 'https://shop.test/p', vars: [] }, engine, {}, { retries: 2, retryDelayMs: 1 }))
      .rejects.toMatchObject({ isPreRequest: true, message: expect.stringMatching(/HTTP 503/) });
    expect(calls).toBe(3);
  });

  test('активність: потрібен url, enabled:false вимикає', () => {
    expect(isPreRequestActive({ url: 'https://x' })).toBe(true);
    expect(isPreRequestActive({ url: 'https://x', enabled: false })).toBe(false);
    expect(isPreRequestActive({ enabled: true, url: null })).toBe(false);
    expect(isPreRequestActive(undefined)).toBe(false);
  });
});
