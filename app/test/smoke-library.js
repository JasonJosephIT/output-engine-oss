// Run in the app window by smoke mode: waits for the Library to list orgs and returns their names.
(async () => {
  for (let i = 0; i < 200; i++) {
    const names = [...document.querySelectorAll("[data-org-name]")].map((e) => e.dataset.orgName);
    if (names.length) return `OK ${names.join(" ")}`;
    await new Promise((r) => setTimeout(r, 100));
  }
  return "FAIL no orgs listed";
})()
