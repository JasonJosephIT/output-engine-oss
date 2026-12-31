// Run in the app window by smoke mode: opens campaign acme/spring, its Assets tab, and re-exports
// the Open Design card with a new headline on the Ink swatch at 1080x1080, then finds the source
// in the job panel too.
(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 100; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${document.getElementById("main").innerText.slice(0, 300)}`);
  };
  (await until("the org", () => document.querySelector('[data-org-name="acme"]'))).click();
  (await until("the campaign", () => [...document.querySelectorAll("tr.click")].find((r) => r.textContent.includes("acme/spring")))).click();
  (await until("the Assets tab", () => [...document.querySelectorAll(".tabs button")].find((b) => b.textContent === "Assets"))).click();
  const card = await until("the card asset", () => document.querySelector('[data-source="runs/1/sources/card"]'));
  card.querySelector('input[name="headline"]').value = "Oats, finally";
  card.querySelector('input[name="background"][value="#1a1a2e"]').click();
  for (const box of card.querySelectorAll('input[name="size"]')) box.checked = box.value === "1080x1080";
  [...card.querySelectorAll("button")].find((b) => b.textContent === "Re-export").click();
  await until("the re-export to start", () => card.querySelector(".note")?.textContent.includes("Re-export started"));
  // the card hears how it ended
  await until("the re-export to end", () => card.querySelector(".note")?.textContent.includes("Done: the new versions"));
  // the job panel lists the same source in its Assets section
  [...document.querySelectorAll(".tabs button")].find((b) => b.textContent === "Board").click();
  (await until("the job card", () => document.getElementById("card-job-0000000d"))).click();
  await until("the panel's assets", () => document.querySelector('#p-assets [data-source="runs/1/sources/card"]'));
  return "OK assets";
})()
