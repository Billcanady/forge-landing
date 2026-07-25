# FORGE Conversion Tracking — Setup & Runbook

Updated: 2026-07-25

## What is wired

| Event | Where it fires | Platform | Status |
|---|---|---|---|
| PageView | index.html, intake.html load | Meta + LinkedIn | Live (pre-existing) |
| ViewContent | index.html load | Meta | Live (this update) |
| PricingView (custom) | #pricing section enters viewport | Meta | Live (this update) |
| InitiateCheckout | Click on any Join Essentials/Guided/Advisory button (value = tier price) | Meta | Live (this update) |
| LeadIntent (custom) | Click on assessment or book-a-call CTA | Meta | Live (this update) |
| Lead | Successful HubSpot intake submission (intake.html) | Meta (+ existing Google Ads gtag) | Live (this update) |
| Purchase / StartTrial / CompleteRegistration | Circle workflows → /api/circle-webhook → Meta Conversions API | Meta CAPI | LIVE — verified 2026-07-25 (events_received=1 for StartTrial and Purchase) |

## Configuration completed 2026-07-25 (no manual steps remain)

### Vercel environment variables (set + redeployed)
- `META_CAPI_TOKEN` — set (Marketing API token; verified working with events_received=1). Optional hardening: replace with a pixel-scoped CAPI token from Events Manager → 8020 Pixel (1806244316714896) → Conversions API → Generate token.
- `CIRCLE_WEBHOOK_SECRET` — set. The webhook rejects wrong secrets with 401 (verified).

### Circle workflows (Settings → Workflows, all ACTIVE, all test-fired successfully)
Circle's Admin API does not expose webhook management, so these are workflow automations with "Send to webhook" actions. The handler reads `event` and `tier` from the URL query because Circle workflow payloads carry no event-type field.

| # | Trigger | Paywall | Webhook URL params | Meta event |
|---|---|---|---|---|
| 1 | Trial started | FORGE™ Essentials | `event=trial_started` | StartTrial ($97 value) |
| 2 | Charged for a paywall | FORGE™ Essentials | `event=purchase&tier=forge-essentials` | Purchase ($97) |
| 3 | Charged for a paywall | FORGE™ Guided | `event=purchase&tier=forge-guided` | Purchase ($497) |
| 4 | Charged for a paywall | FORGE™ Advisory | `event=purchase&tier=forge-advisory` | Purchase ($4,997) |

Base URL: `https://forge.the8020institute.com/api/circle-webhook?secret=<CIRCLE_WEBHOOK_SECRET>`

### Verification results (2026-07-25 ~16:40 UTC)
- All four Circle workflow "Test webhook" calls returned success.
- Direct POST tests: StartTrial → `events_received: 1` (fbtrace AixjicJrvYNmSmbpso...), Purchase → `events_received: 1`.
- Pixel stats (hourly, ~1h lag): ViewContent and StartTrial visible in the 15:00 UTC bucket alongside PageView.
- Wrong secret → 401.

Note: test events used email capi-verify-test@the8020institute.com; ignore in Events Manager.

## LinkedIn (next step, not yet live)
The Insight Tag (partner 9445433) fires page views. To count conversions:
1. LinkedIn Campaign Manager → Analyze → Conversion tracking → Create conversion → "Event-specific" → get a `conversion_id`.
2. In index.html, uncomment the `lintrk('track',{conversion_id: ...})` line inside the InitiateCheckout click handler and insert the ID.
3. For purchases, add a LinkedIn CAPI call in /api/circle-webhook.js (LinkedIn Conversions API requires an OAuth token from a LinkedIn Developer app).

## Microsoft Clarity (recommended, not yet added)
Create a project at clarity.microsoft.com for forge.the8020institute.com, then add the snippet before `</body>` in index.html. Gives heatmaps, scroll depth, and session recordings free.

## Meta campaign changes made 2026-07-25 (via Marketing API)
1. Created audiences: "Site Visitors - 180 Days (8020 Pixel)" (120249120560820175) and "Site Visitors - 180 Days (SET Pixel)" (120249120560980175) — the SET pixel is the book-funnel pixel, so this pulls RO3 book-funnel visitors into FORGE retargeting.
2. Old retargeting ad set (Purchase optimization, 20-person audience, paused) deleted — Meta locks pixel/event edits post-publish.
3. New ad set "FORGE - Retargeting - Site Visitors 180d - InitiateCheckout" (120249120566950175) — ACTIVE, optimizes for InitiateCheckout (which now actually fires), targets all three audiences, US 25–65, under campaign CBO ($250/day shared).
4. Copied the three best ads into it: FB-6_real-plan, FB-2_3B-proof, FB-4_one-goal (suffix " - RT").
5. Paused weak prospecting ads: FB-3_bottleneck (0% CTR), FB-5_step-away (1.59% CTR).

## Event flow map
```
Ad click → forge.the8020institute.com
  PageView + ViewContent (Meta browser pixel)
  scroll → PricingView
  tier click → InitiateCheckout (browser) → Circle checkout
    Circle trial starts → webhook → /api/circle-webhook → StartTrial (CAPI)
    Circle payment      → webhook → /api/circle-webhook → Purchase (CAPI)
  assessment → intake.html → submit → Lead (browser) + HubSpot contact
```
Once ~50 InitiateCheckout events/week accumulate, keep optimization on InitiateCheckout; when Purchases flow, create a new ad set optimizing for Purchase (Meta does not allow changing the event on a live ad set).
