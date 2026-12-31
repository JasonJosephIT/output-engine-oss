# Writing seed.md and requirement.txt

MiroFish reads `seed.md` into a graph and casts one agent per named entity. Brands, platforms and
products become agents too, so a seed that names TikTok, Reels, Yeti and Stanley gets those as its
cast and no people to react. Give it the audience by name.

`seed.md` is a realistic launch document with:

- the ad itself (script or copy, what is on screen), where and when it runs, the brand's framing;
- 6–12 named people: age, city, job, daily habits, the platforms they use, and their stance on
  the category (fan, sceptic, indifferent, critic);
- 2–4 named groups: a subreddit, a local club, a group chat, a newsletter's readers;
- at most the brand and one or two competitors. No platform or product lists.

`requirement.txt` asks how those people and groups react and talk to each other.

## Worked example

`seed.md`:

```markdown
# Tidewell Commuter Bottle: launch brief, week 1

Tidewell launches a 600 ml steel bottle that fits every bike cage, at $28. The 15-second ad shows a
rider in rain at 7 a.m., bottle rattling free in a cage, cut to the Tidewell bottle held fast.
Line: "Stays put. Stays hot." It runs on Instagram and Reddit in Portland and Seattle from Monday.
Tidewell calls itself the bottle for people who ride to work. Its rival is Stanley.

## Who will see it

- Maya Chen, 29, Portland, nurse on early shifts; rides 8 km each way; posts ride photos on
  Instagram; loves her Stanley and distrusts new brands.
- Dev Patel, 34, Seattle, software tester; reads r/bikecommuting daily; buys gear after long
  reviews; thinks $28 is steep for a bottle.
- Rosa Alvarez, 41, Portland, primary teacher; rides with her kids; in the Portland Bike Moms
  Facebook group; cares about leaks in a school bag.
- Sam Okafor, 23, Seattle, courier; rides all day; posts short videos; mocks ads that look staged.
- Priya Nair, 37, Portland, shop owner at Spoke & Mug café; stocks local gear; hopes for a
  wholesale deal.
- Tom Becker, 52, Seattle, retired engineer; long Reddit comments; tests claims like "stays hot".

## Where they talk

- r/bikecommuting (Dev, Tom, Sam post there)
- Portland Bike Moms (Facebook group; Rosa, Maya)
- Seattle Couriers group chat (Sam and friends)
```

`requirement.txt`:

```text
Forecast how Maya, Dev, Rosa, Sam, Priya and Tom and the groups r/bikecommuting, Portland Bike Moms
and Seattle Couriers react to the Tidewell ad over its first week, and how they talk to each other
about it. Watch for pushback on the $28 price and the "stays hot" claim, comparisons with Stanley,
and whether anyone shares it.
```
