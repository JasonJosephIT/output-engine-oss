// Run in the app window by smoke mode: the Inbox lists the waiting input stage under Stages with Open
// and Approve; Approve finalizes it and the row goes.
(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 100; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${document.getElementById("main").innerText.slice(0, 300)}`);
  };
  [...document.querySelectorAll("#rail button")].find((b) => b.textContent.includes("Inbox")).click();
  const row = await until("the stage row", () => document.querySelector('[data-stage="job-00000044"]'));
  const heads = [...document.querySelectorAll("#main h4")].map((h) => h.textContent);
  if (heads.indexOf("Stages") !== heads.indexOf("Spend approval") + 1) throw new Error(`sections: ${heads}`);
  if (document.querySelector('[data-review="job-00000044"]:not([data-stage])')) throw new Error("also under review");
  const buttons = [...row.querySelectorAll("button")].map((b) => b.textContent);
  if (!buttons.includes("Open")) throw new Error(`buttons: ${buttons}`);
  [...row.querySelectorAll("button")].find((b) => b.textContent === "Approve").click();
  await until("the row to go", () => !document.querySelector('[data-stage="job-00000044"]') &&
    document.querySelector("#main h4"));
  return "OK stages";
})();
