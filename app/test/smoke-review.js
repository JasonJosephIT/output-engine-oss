// Run in the app window by smoke mode: reviews job-0000000a (P, R with a note, then P again) and
// finalizes it with one item unreviewed, sends job-0000000b back with a redo note, and frame-steps
// the 24 fps clip of job-0000000c.
(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 100; i++) {
      const v = await f();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}: ${document.getElementById("main").innerText.slice(0, 300)}`);
  };
  const key = (k, target = document) => {
    const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  };
  const end = () => document.getElementById("rv-end");
  const expect = (what, got, want) => { if (got !== want) throw new Error(`${what}: got ${got}, want ${want}`); };
  // the item loads through oe:// (protocol, token and CSP all in play)
  const review = async (id, loaded = () => document.querySelector("#review:not([hidden]) .stage img")?.naturalWidth > 0) => {
    [...document.querySelectorAll("#rail button")].find((b) => b.textContent.includes("Inbox")).click();
    (await until(`inbox row ${id}`, () => document.querySelector(`[data-review="${id}"]`))).click();
    await until("the item", loaded);
  };
  const note = async (text) => {
    key("r");
    const box = await until("the note box", () => document.querySelector("#rv-note:not([hidden]) textarea"));
    box.value = text;
    key("Enter", box);
  };

  await review("job-0000000a");
  const range = await fetch("oe://item/job-0000000a/a.png", { headers: { range: "bytes=0-3" } });
  if (range.status !== 206 || (await range.arrayBuffer()).byteLength !== 4) throw new Error(`range: ${range.status}`);
  await until("the report", () => document.getElementById("rv-report").textContent.includes("Report for job-0000000a"));
  expect("end before any verdict disabled", end().disabled, true);
  key("p");
  await note("too dark");
  expect("end", end().textContent, "Send 1 back for a new run");
  key("ArrowLeft");
  key("p");
  expect("end", end().textContent, "Finalize with 2 passed, drop 1");
  // Enter never re-activates a focused review button
  expect("Enter swallowed", key("Enter", document.querySelector(".thumb")).defaultPrevented, true);
  // a second click while the first is in flight sends nothing (it would alert on a finalized job)
  end().click();
  end().click();
  await until("review to close", () => document.getElementById("review").hidden);

  await review("job-0000000b");
  await note("too dark");
  end().click();
  await until("review to close", () => document.getElementById("review").hidden);

  await review("job-0000000c", () => document.querySelector("#review:not([hidden]) video")?.readyState >= 1);
  const v = document.querySelector("#review video"), at = (frame) => Math.abs(v.currentTime - (frame + 0.5) / 24) < 1e-3;
  key(",");
  expect("step before the first frame clamps", v.currentTime, 0);
  key(".");
  await until("frame 1", () => at(1));
  key(".");
  await until("frame 2", () => at(2));
  key(",");
  await until("back to frame 1", () => at(1));
  key("Escape");
  await until("review to close", () => document.getElementById("review").hidden);
  return "OK review";
})()
