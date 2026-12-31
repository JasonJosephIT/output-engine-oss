// Run in the app window by smoke mode: opens Live, reads the running job's tail, tells it
// something, waits for the echo, then stops it and waits for its card to go.
(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 100; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${document.getElementById("main").innerText.slice(0, 300)}`);
  };
  [...document.querySelectorAll("#rail button")].find((b) => b.textContent.includes("Live")).click();
  const card = await until("the live card", () => [...document.querySelectorAll(".live")]
    .find((c) => c.textContent.includes("Live smoke")));
  const tail = card.querySelector(".stream");
  await until("the tail", () => tail.textContent.includes("reading <b>the brief</b>") && tail.textContent.includes("→ Read"));
  if (tail.querySelector("b")) throw new Error("the tail parsed HTML");
  const form = card.querySelector("form");
  form.elements.message.value = "make it bluer";
  form.requestSubmit();
  await until("the tell echo", () => tail.textContent.includes("heard: make it bluer"));
  [...card.querySelectorAll("button")].find((b) => b.textContent.includes("Stop")).click();
  await until("the card to go", () => !card.isConnected);
  return "OK live";
})();
