# Scoring rubric (TypeSafe Jev)

`jev-score.mjs` sends one request to `POST https://api.typesafe.ai/v1/systemone` with
`model: "jev-latest"` and `state: {concept, brief}`. The exact question and level wording lives in
the script; this is what it means.

## How to read a score

Each dimension is a Score question with five ordered levels, 0 (worst) to 4 (best). Jev returns a
probability for each level; `score` is the probability-weighted mean, so 2.6 means "between 2 and 3,
leaning 3". `normalized` = score / 4. `confidence` (0–1) is high when the probability sits on one
level and low when it is spread; treat a low-confidence score as "the concept is ambiguous on this
point", which is itself worth fixing.

The concept **passes** when every dimension is ≥ 0.7 of range (score ≥ 2.8 of 4) and the Noul is
below 0.5. Brand safety is scored as safety (the inverse of risk) so that higher is better
everywhere.

## Dimensions

| id | Dimension | 0 means | 4 means | To raise it |
|---|---|---|---|---|
| `clarity` | Clarity of the single idea | several competing ideas, or none | anyone could restate it in one sentence after one read | cut every secondary message; state the idea in one line at the top |
| `audience` | Audience specificity | "everyone" | who they are, where, what they believe, why this reaches them | name one segment and its situation; drop the others |
| `distinctiveness` | Distinctiveness from category convention | category cliché | unlike the category, unmistakably this brand | name the convention the category follows and break one on purpose |
| `credibility` | Proposition credibility | claims with no support | every claim supported by the brief or cited evidence | tie each claim to the brief; cut or soften the rest |
| `shareability` | Shareability | no reason to share | a hook, a format and a reason to pass it on | give the audience something that makes *them* look good, funny or in-the-know |
| `brand_safety` | Brand safety (inverse of risk) | likely backlash, legal trouble or harm | no foreseeable risk | remove the risky element or add the guardrail the safety stage would ask for |
| `feasibility` | Feasibility on the stated budget | impossible, or no budget stated | comfortably feasible | fit the format to the brief's budget and schedule; if the brief has none, mark it TBD for the producer |

## The Noul

`unsupported_claim`: "Does the concept rest on a claim that the brief does not support?" Jev
returns `noul`, the probability of yes. At 0.5 or more it is **flagged**: find the claim, then cut
it, soften it, or mark it "needs evidence from the client". Never invent a source.

## After a pass

The scores judge the concept; MiroFish judges the reaction, and it can only simulate the people the
seed names. Write `seed.md` and `requirement.txt` as in `seed-guide.md`, and run at least 14 rounds
(the simulated day starts at midnight).

## Files

`scores.vN.json` pairs with `concept.vN.md` and holds the provenance fields (`tool`, `model`,
`inputs`, `created`, `source_ids`, `cost_if_known`, `engine_record`) plus `usage`, `threshold`,
`pass`, `weakest` (lowest first), `unsupported_claim {noul, flagged}` and, per dimension,
`label, score, max, normalized, confidence, probabilities`.
