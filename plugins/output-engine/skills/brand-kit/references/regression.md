# Reference brands: known defects

Two invented brands whose guides carry planted defects. Run extract mode on a guide like these and check
that it reports each one, and that it asks the user instead of choosing a value itself.
`test/fixtures/brand-example-community.md` is the Example Community extract used by the QA tests.

## Northwind (regional ferry operator)

- Two swatches are both called Signal Blue, #1D4E89 on the livery page and #20558F on the ticket page. Ask
  which one is current.
- Lantern Red is printed as #B3261E beside RGB 179/38/80. The two disagree, so one is a typing error.
- Pantone numbers are given for coated stock, but tickets are printed on uncoated paper. Ask the printer.
- The guide shows a reversed logo for dark hulls. That file is not in the uploads.
- Timetables use a typeface whose figures vary in width, so columns of times do not line up. Ask for a
  tabular alternative.
- The photo library licence ended last season. Block those photos until it is renewed.

## Example Community (neighbourhood repair club)

- "Secondry" is misspelled in the logo table.
- The type page is titled "Fonts", so the required Typography section is missing.
- The recommended pairing Ember on White is below the body-text minimum, and Marigold on White is below the
  minimum for graphics. Ask which darker tone the club accepts for text.
- Harrowgate Slab is licensed for one desktop seat and has no web licence or fallback.
- The history page says the club opened in 2009; the back cover says 2011. Leave Story as TBD and ask.
- The voice page bans slang, then uses it in both sample headlines.
