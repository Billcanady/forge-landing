/**
 * Circle → Meta Conversions API relay
 * ------------------------------------
 * Receives Circle webhooks (member joined space / paywall purchase / trial started)
 * and posts Purchase / StartTrial events to the Meta Conversions API so the
 * FORGE campaign can optimize on real conversions.
 *
 * Setup:
 * 1. In Vercel project settings, add environment variables:
 *    - META_CAPI_TOKEN   (Events Manager → 8020 Pixel → Settings → Conversions API → Generate access token)
 *    - CIRCLE_WEBHOOK_SECRET (optional shared secret; append ?secret=... to the webhook URL in Circle)
 * 2. In Circle: Settings → Developers → Webhooks → New webhook
 *    URL: https://forge.the8020institute.com/api/circle-webhook?secret=YOUR_SECRET
 *    Events: member.joined_community / paywall_purchase.created / paywall_subscription.created (select all paywall events available)
 * 3. Redeploy. Test with Events Manager → Test Events (add &test_code=TESTXXXX to the URL while testing).
 */

import { createHash, timingSafeEqual } from 'node:crypto';

const PIXEL_ID = '1806244316714896';

const TIER_VALUES = {
  'forge-essentials': 97,
  'forge-guided': 497,
  'forge-advisory': 4997,
};

function sha256(value) {
  return createHash('sha256').update(String(value).trim().toLowerCase()).digest('hex');
}

function secretsMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'POST only' });
  }

  // Optional shared-secret check (constant-time comparison)
  const secret = process.env.CIRCLE_WEBHOOK_SECRET;
  const providedSecret = req.headers?.['x-webhook-secret'] || req.query?.secret || '';
  if (secret && !secretsMatch(String(providedSecret), String(secret))) {
    return res.status(401).json({ error: 'bad secret' });
  }

  const token = process.env.META_CAPI_TOKEN;
  if (!token) {
    return res.status(500).json({ error: 'META_CAPI_TOKEN not configured' });
  }

  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'invalid JSON body' });
    }
  } catch {
    return res.status(400).json({ error: 'invalid JSON body' });
  }

  try {
    // Circle Workflow webhooks don't carry a named event field — we encode it in the URL
    // (?event=trial_started). Fall back to body fields for other webhook sources.
    const eventType = String(req.query?.event || body.event || body.type || 'unknown').slice(0, 80);
    const data = body.data || body.payload || body;

    // Extract member/purchase details defensively across Circle webhook shapes
    const member = data.community_member || data.member || data.user || {};
    const email = typeof (member.email || data.email) === 'string'
      ? (member.email || data.email).trim()
      : null;
    const name = typeof member.name === 'string' ? member.name.trim() : '';
    const paywall = data.paywall || data.subscription || data.purchase || {};
    const slugSource = JSON.stringify(data).toLowerCase();

    let tier = null;
    const queryTier = String(req.query?.tier || '').toLowerCase();
    if (TIER_VALUES[queryTier]) tier = queryTier;
    if (!tier) {
      for (const key of Object.keys(TIER_VALUES)) {
        if (slugSource.includes(key)) { tier = key; break; }
      }
    }
    if (!tier) {
      // Circle payload uses display names like "FORGE™ Guided"
      if (slugSource.includes('guided')) tier = 'forge-guided';
      else if (slugSource.includes('advisory')) tier = 'forge-advisory';
      else tier = 'forge-essentials';
    }
    const rawValue = Number(paywall.amount ?? paywall.price ?? TIER_VALUES[tier] ?? 0);
    const value = Number.isFinite(rawValue) && rawValue >= 0 ? rawValue : (TIER_VALUES[tier] || 0);

    // Map Circle events to Meta events
    let metaEvent = null;
    const et = eventType.toLowerCase();
    if (et.includes('trial')) metaEvent = 'StartTrial';
    else if (et.includes('purchase') || et.includes('subscription') || et.includes('paywall')) metaEvent = 'Purchase';
    else if (et.includes('member') && et.includes('join')) metaEvent = 'CompleteRegistration';

    if (!metaEvent) {
      return res.status(200).json({ skipped: true, event: eventType });
    }

    const userData = {};
    const emailHash = email ? sha256(email) : null;
    if (emailHash) userData.em = [emailHash];
    if (name) {
      const parts = name.split(/\s+/);
      if (parts[0]) userData.fn = [sha256(parts[0])];
      if (parts.length > 1) userData.ln = [sha256(parts[parts.length - 1])];
    }
    const forwardedIp = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim();
    if (forwardedIp) userData.client_ip_address = forwardedIp;

    const safeEventSlug = eventType.replace(/[^a-zA-Z0-9_-]/g, '_');
    const payload = {
      access_token: token,
      data: [{
        event_name: metaEvent,
        event_time: Math.floor(Date.now() / 1000),
        action_source: 'website',
        event_source_url: 'https://community.the8020institute.com/checkout/' + tier,
        event_id: `circle-${safeEventSlug}-${emailHash ? emailHash.slice(0, 16) : 'anon'}-${Date.now()}`,
        user_data: userData,
        custom_data: {
          content_name: tier,
          content_category: 'FORGE',
          value,
          currency: 'USD',
        },
      }],
    };

    const testCode = req.query?.test_code;
    if (typeof testCode === 'string' && testCode.trim()) {
      payload.test_event_code = testCode.trim();
    }

    const fbRes = await fetch(
      `https://graph.facebook.com/v21.0/${PIXEL_ID}/events`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      }
    );
    const fbJson = await fbRes.json().catch(() => ({}));

    if (!fbRes.ok) {
      console.error('CAPI relay upstream failure:', fbRes.status, eventType, metaEvent, tier);
      return res.status(502).json({ ok: false, error: 'Meta CAPI upstream error', upstream_status: fbRes.status });
    }

    console.log('CAPI relay:', eventType, '->', metaEvent, tier, value);
    return res.status(200).json({ ok: true, meta_event: metaEvent, meta_response: fbJson });
  } catch (err) {
    console.error('circle-webhook error:', err?.name || 'Error');
    return res.status(500).json({ error: 'Webhook processing failed' });
  }
}
