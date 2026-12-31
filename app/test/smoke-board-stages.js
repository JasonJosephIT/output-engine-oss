// Run in the app window by smoke mode: on campaign spring, Run on a draft is refused until the stages
// are approved and the refusal makes the missing strategy draft; the Stages strip then approves input,
// skips strategy, and the draft runs.
(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 100; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${document.getElementById("main").innerText.slice(0, 300)}`);
  };
  const alerts = [];
  window.alert = (m) => alerts.push(m);
  const buttons = (el) => [...el.querySelectorAll("button")].map((b) => b.textContent);
  const press = (el, label) => [...el.querySelectorAll("button")].find((b) => b.textContent === label).click();
  (await until("the org", () => document.querySelector('[data-org-name="acme"]'))).click();
  (await until("the campaign", () => [...document.querySelectorAll("tr.click")].find((r) => r.textContent.includes("acme/spring")))).click();
  const card = await until("the draft", () => document.getElementById("card-job-0000000a"));
  // the input stage is there from the start; strategy is not made yet
  if (document.querySelector('[data-stage-cell="input"]')?.offsetParent == null ||
    document.querySelector('[data-stage-cell="strategy"]')) throw new Error("the strip before the refusal");
  if (document.getElementById("card-job-00000044")) throw new Error("a stage job is on the board");
  press(card, "▶ Run");
  await until("the refusal", () => alerts.length);
  if (alerts[0] !== "campaign stages not approved: input, strategy (their drafts are in the campaign now)") throw new Error(alerts[0]);
  const input = await until("input", () => document.querySelector('[data-stage-cell="input"]'));
  const strategy = await until("strategy", () => document.querySelector('[data-stage-cell="strategy"]'));
  if (input.offsetParent === null || strategy.offsetParent === null) throw new Error("the Stages strip is hidden");
  if (`${buttons(input)}` !== "Approve,Skip" || `${buttons(strategy)}` !== "▶ Run,Skip")
    throw new Error(`buttons: ${buttons(input)} / ${buttons(strategy)}`);
  press(input, "Approve");
  await until("input approved", () => document.querySelector('[data-stage-cell="input"]').textContent.includes("finalized"));
  press(document.querySelector('[data-stage-cell="strategy"]'), "Skip");
  await until("strategy skipped", () => document.querySelector('[data-stage-cell="strategy"]').textContent.includes("skipped"));
  press(document.getElementById("card-job-0000000a"), "▶ Run");
  await until("the draft queued", () => document.querySelector('[data-col="1"] #card-job-0000000a'));
  if (alerts.length !== 1) throw new Error(`alerts: ${alerts}`);
  return "OK board stages";
})();
