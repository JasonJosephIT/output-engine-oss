// Run in the app window by smoke mode: opens acme, archives spring but says no to deleting its volume,
// then deletes it later from the archived row's "Delete cloud volume…". Returns the questions asked.
(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 100; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${document.getElementById("main").innerText.slice(0, 300)}`);
  };
  const asked = [];
  window.confirm = (q) => { asked.push(q); return !q.startsWith("delete volume"); };
  const row = () => document.querySelector('[data-campaign="acme/spring"]');
  const press = (label) => [...row().querySelectorAll("button")].find((b) => b.textContent === label).click();
  (await until("the org", () => document.querySelector('[data-org-name="acme"]'))).click();
  await until("the campaign row", row);
  press("Archive");
  await until("the archived row, its volume kept", () => row()?.textContent.includes("archived") &&
    row().textContent.includes("Delete cloud volume…"));
  press("Delete cloud volume…");
  await until("the volume gone", () => row()?.textContent.includes("archived") &&
    !row().textContent.includes("Delete cloud volume…"));
  return `OK archive ${JSON.stringify(asked.map((q) => q.split("?")[0]))}`;
})();
