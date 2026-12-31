// Run in the app window by smoke mode: opens Spend, finds the waiting job with its amount, sees the
// view redraw on a job event, approves $60 instead and waits for the row to go.
(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 100; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${document.getElementById("main").innerText.slice(0, 300)}`);
  };
  [...document.querySelectorAll("#rail button")].find((b) => b.textContent.includes("Spend")).click();
  const row = await until("the waiting job", () => document.querySelector('[data-waiting="job-0000000e"]'));
  const camp = row.closest("[data-ref]");
  if (camp.dataset.ref !== "acme/spring") throw new Error(`waiting under ${camp.dataset.ref}`);
  if (!camp.textContent.includes("$0.00 / $10.00")) throw new Error(`spend line: ${camp.textContent}`);
  if (!row.textContent.includes("Kling cut") || !row.textContent.includes("$50.00")) throw new Error(row.textContent);
  // any job change redraws Spend (here: an edit of a draft)
  camp.dataset.old = "1";
  await window.engine.patch("/api/jobs/job-0000000f", { title: "Renamed" });
  await until("the redraw", () => document.querySelector('[data-ref="acme/spring"]:not([data-old])'));
  const usd = document.querySelector('[data-waiting="job-0000000e"] input');
  if (usd.value !== "50") throw new Error(`amount defaults to ${usd.value}`);
  usd.value = "60";
  [...usd.closest("tr").querySelectorAll("button")].find((b) => b.textContent.includes("Approve")).click();
  await until("the row to go", () => !document.querySelector('[data-waiting="job-0000000e"]') &&
    document.querySelector('[data-ref="acme/spring"]'));
  return "OK spend";
})();
