// Run in the app window by smoke mode: opens the registered org's Generate tab, reads the readiness strip,
// checks the engine picker of Quick still (four engines) and Flow still (gflow only, in manual mode while
// signed out), then makes a Flow still job with the locked cast through New from template.
(async () => {
  const main = () => document.getElementById("main");
  const until = async (what, f) => {
    for (let i = 0; i < 150; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${(document.getElementById("tpl-modal") || main()).innerText.slice(0, 300)}`);
  };
  (await until("the rail's org", () => document.querySelector('[data-rail-org="example-brand"]'))).click();
  (await until("the generate tab", () => document.querySelector('[data-otab="generate"]'))).click();
  const strip = await until("the readiness strip", () => document.querySelector('[data-readiness="done"]'));
  const dots = [...strip.querySelectorAll("[data-engine]")].map((e) => `${e.dataset.engine}=${e.dataset.status}`);
  const flowLabel = strip.querySelector('[data-engine="gflow"]').textContent;

  (await until("the quick still card", () => document.querySelector('[data-template="generate/quick-still"]'))).click();
  let modal = await until("the quick still modal", () => document.querySelector('[data-tpl-modal="generate/quick-still"]'));
  const quick = [...modal.querySelectorAll("[data-engine-option]")].map((e) => e.dataset.engineOption);
  modal.querySelector("button.ghost").click();
  await until("the modal to close", () => !document.getElementById("tpl-modal"));

  document.querySelector('[data-template="generate/flow-still"]').click();
  modal = await until("the flow still modal", () => document.querySelector('[data-tpl-modal="generate/flow-still"]'));
  const flow = [...modal.querySelectorAll("[data-engine-option]")];
  if (flow.length !== 1 || flow[0].dataset.engineOption !== "gflow" || !flow[0].textContent.includes("manual mode"))
    throw new Error(`flow picker: ${flow.map((e) => e.textContent).join(" | ")}`);
  if (!modal.querySelector("[data-est]").textContent.includes("$0.00")) throw new Error("no cost estimate shown");
  const form = modal.querySelector("form");
  form.elements["in:prompt"].value = "Captain Lou at the bow at dawn";
  form.elements.project.value = "spring-ads";
  form.elements.project.dispatchEvent(new Event("change"));
  const lou = await until("captain-lou in the cast list", () => modal.querySelector('input[name="cast"][value="cast/characters/captain-lou"]'));
  if (lou.disabled) throw new Error("captain-lou is locked but cannot be picked");
  lou.checked = true;
  form.querySelector("[type=submit]").click();
  const made = await until("the job to be made", () => modal.querySelector("[data-tpl-created]")
    || (modal.querySelector(".note.bad") && Promise.reject(new Error(modal.querySelector(".note.bad").textContent))));
  return `OK ${dots.join(" ")} | ${flowLabel} | ${quick.join(",")} | ${made.dataset.tplCreated}`;
})().catch((e) => `FAIL ${e.message}`)
