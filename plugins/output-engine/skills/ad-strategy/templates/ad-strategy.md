---
campaign: {{campaign}}
status: draft
guide: campaign-guide.md
plan: strategy/plan.json
updated: {{date}}
---

# Ad strategy: {{campaign}}

Every id named here (audience, angle, hook, offer, claim, ad, post) is also in `strategy/plan.json`, which the
scripts read. Each section ends with a `Source:` line. Cite research evidence as `[E#]`.

## 1. Objective and funnel

- **Business goal:**
- **What one ad must get someone to do:**
- **Campaign window:** (when ads run; for a seasonal or trigger campaign, when it opens, peaks and closes, each with its source)

Source:

## 2. Channels and roles

| Channel | Role | Placements | Optimize for | KPI |
|---|---|---|---|---|
| | create demand / capture demand / start a conversation / proof and reach | | | |

- Search before Performance Max when there is no conversion history.
- Every paid concept gets one or two organic companion posts.

Source:

## 3. Audiences and languages

A segment is a need or an occasion, never a personal attribute. Ad copy never says who the reader is.

| Audience id | Who and what they need | Languages | Stage | Channels | Message |
|---|---|---|---|---|---|
| | | | | | |

Languages after the first need a named native reviewer (`locale_review` in plan.json) before anything ships.

Source:

## 4. Creative angles

### Angles

| Angle id | Name | Promise (word for word, per language) | Evidence | Claims |
|---|---|---|---|---|
| | | | [E#] or campaign-guide.md section | |

The landing page's h1 repeats the angle's promise word for word, in the ad's language.

### Hooks

| Hook id | Angle | Type | Text per language |
|---|---|---|---|
| | | | |

### Offers

| Offer id | Offer | Terms | Claims |
|---|---|---|---|
| | | | |

### Rejected routes

- (route): (why not)

Source:

## 5. Ads and posts

One ad is one concept. Its rows are channel × placement × language; one 9:16 cut serves Meta, TikTok and
Shorts when the copy and cut match. Make a second ad only when the concept or copy differs. A cell exists
because someone chose it: never the full cross-product.

| Ad id | Angle | Hook | Offer | Audience | Rows (channel:placement) | Wave |
|---|---|---|---|---|---|---|
| | | | | | | |

| Post id | Channel | Placement | Language | Companion of |
|---|---|---|---|---|
| | | | | |

Source:

## 6. Budget and testing

- **Media budget cap:** (declared only; the engine never spends it)
- **Wave 1:** different concepts, not variants of one. Defaults to edit: 3 to 5 creatives per ad set, at least 7 days, 15 to 20% of the budget on testing.
- **Judge on:** (hook rate and CTR early, then cost per lead)
- **Stop rule:**

Source:

## 7. Claims and compliance

| Claim id | Type | Text | Evidence and source | Checked on | Expires | Reviewer | Status |
|---|---|---|---|---|---|---|---|
| | | | | | | | not-reviewed |

- **Banned phrases** (from DESIGN.md's Never list):
- **Required disclosures and where they go:**
- **Open legal questions** (name the jurisdiction and who clears it; this is a record, never legal advice):

Source:

## 8. Measurement

- **Conversion event:**
- **Attribution:** UTMs on every link (`utm_content` is the link id); the `ref` code in WhatsApp texts, logged by hand (see the skill's WhatsApp SOP).

Source:
