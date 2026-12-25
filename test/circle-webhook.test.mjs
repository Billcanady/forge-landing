import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/circle-webhook.js';

function makeRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

test('rejects non-POST methods with 405', async () => {
  const res = makeRes();
  await handler({ method: 'GET', query: {}, headers: {} }, res);
  assert.equal(res.statusCode, 405);
});

test('rejects wrong secret with 401 when CIRCLE_WEBHOOK_SECRET is configured', async () => {
  process.env.CIRCLE_WEBHOOK_SECRET = 'super-secret-value';
  process.env.META_CAPI_TOKEN = 'test-capi-token';
  const res = makeRes();
  await handler({ method: 'POST', query: { secret: 'wrong' }, headers: {}, body: {} }, res);
  assert.equal(res.statusCode, 401);
});

test('rejects malformed JSON body with 400', async () => {
  delete process.env.CIRCLE_WEBHOOK_SECRET;
  process.env.META_CAPI_TOKEN = 'test-capi-token';
  const res = makeRes();
  await handler({ method: 'POST', query: {}, headers: {}, body: '{not-json' }, res);
  assert.equal(res.statusCode, 400);
});

test('relays purchase without leaking token in URL or raw email in event_id', async () => {
  process.env.CIRCLE_WEBHOOK_SECRET = 'shared-sec';
  process.env.META_CAPI_TOKEN = 'secret-meta-token-123';
  let capturedUrl = null;
  let capturedBody = null;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      async json() {
        return { events_received: 1 };
      },
    };
  };
  try {
    const res = makeRes();
    await handler(
      {
        method: 'POST',
        query: { secret: 'shared-sec', event: 'paywall_purchase.created' },
        headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' },
        body: {
          data: {
            community_member: { email: 'ceo@example.com', name: 'Jane Doe' },
            paywall: { name: 'FORGE Guided', amount: '497' },
          },
        },
      },
      res,
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.meta_event, 'Purchase');
    assert.ok(!capturedUrl.includes('secret-meta-token-123'), 'access token must not appear in URL');
    assert.equal(capturedBody.access_token, 'secret-meta-token-123');
    const event = capturedBody.data[0];
    assert.ok(!event.event_id.includes('ceo@example.com'), 'raw email must not appear in event_id');
    assert.equal(event.custom_data.content_name, 'forge-guided');
    assert.equal(event.custom_data.value, 497);
    assert.equal(event.user_data.client_ip_address, '203.0.113.10');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('returns 502 on Meta CAPI upstream error and never leaks raw internal errors on 500', async () => {
  delete process.env.CIRCLE_WEBHOOK_SECRET;
  process.env.META_CAPI_TOKEN = 'secret-meta-token-123';
  const origFetch = globalThis.fetch;

  globalThis.fetch = async () => ({
    ok: false,
    status: 400,
    async json() {
      return { error: { message: 'Invalid OAuth access token' } };
    },
  });
  try {
    const res = makeRes();
    await handler(
      {
        method: 'POST',
        query: { event: 'trial_started' },
        headers: {},
        body: { data: { email: 'owner@example.com' } },
      },
      res,
    );
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.ok, false);
  } finally {
    globalThis.fetch = origFetch;
  }

  globalThis.fetch = async () => {
    throw new Error('connect ECONNREFUSED secret-meta-token-123');
  };
  try {
    const res = makeRes();
    await handler(
      {
        method: 'POST',
        query: { event: 'trial_started' },
        headers: {},
        body: { data: { email: 'owner@example.com' } },
      },
      res,
    );
    assert.equal(res.statusCode, 500);
    assert.ok(!JSON.stringify(res.body).includes('secret-meta-token-123'));
  } finally {
    globalThis.fetch = origFetch;
  }
});
