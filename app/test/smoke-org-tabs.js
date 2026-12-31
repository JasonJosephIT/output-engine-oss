// Run in the app window by smoke mode: picks the registered org from the rail's org switcher, opens
// each of the six tabs and returns the tabs seen plus the cast member's name from the Cast tab.
(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 100; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${document.getElementById("main").innerText.slice(0, 300)}`);
  };
  (await until("the rail's org", () => document.querySelector('[data-rail-org="example-brand"]'))).click();
  const seen = [];
  for (const k of ["research", "brand", "cast", "generate", "design", "ship"]) {
    (await until(`the ${k} tab`, () => document.querySelector(`[data-otab="${k}"]`))).click();
    const panel = await until(`the ${k} panel`, () => document.querySelector(`[data-otab-panel="${k}"]`));
    seen.push(k);
    if (k === "cast") await until("captain-lou", () => panel.textContent.includes("captain-lou") && panel.textContent.includes("locked"));
  }
  return `OK ${seen.join(" ")} captain-lou`;
})().catch((e) => `FAIL ${e.message}`)
