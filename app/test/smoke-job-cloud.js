// Run in the app window by smoke mode: opens a draft of the local campaign spring, sends it to the
// cloud from its panel, and sees the panel say it runs in the cloud now.
(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 100; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${document.getElementById("sheet").innerText.slice(0, 300)}`);
  };
  const alerts = [];
  window.alert = (m) => alerts.push(m);
  (await until("the org", () => document.querySelector('[data-org-name="acme"]'))).click();
  (await until("the campaign", () => [...document.querySelectorAll("tr.click")].find((r) => r.textContent.includes("acme/spring")))).click();
  (await until("the draft", () => document.getElementById("card-job-0000000a"))).click();
  const row = await until("the cloud action", () => document.querySelector("#sheet [data-cloud]"));
  if (!row.textContent.includes("$0.08/h") || !row.textContent.includes("holds the project's budget"))
    throw new Error(`cost note: ${row.textContent}`);
  const button = [...row.querySelectorAll("button")].find((b) => b.textContent === "Run in the cloud");
  button.click();
  if (!button.disabled) throw new Error("the button stays live while the cloud side is made");
  await until("the job in the cloud", () => document.querySelector("#sheet [data-cloud]")?.textContent.includes("Runs in the cloud"));
  if (alerts.length) throw new Error(`alerts: ${alerts}`);
  return "OK job cloud";
})();
