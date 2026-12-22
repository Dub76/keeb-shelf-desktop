// Prices on Windows, then the Excel report and a restart.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { check, click, finish, manifest, ps, seed, shot, start, stored, wait } from "./lib.mjs";
import { priceSteps, seedLists } from "./prices-steps.mjs";
try {
  execFileSync(process.argv[2], ["/S"]);
  seed({ ...manifest([{ id: "b1", name: "Alpha" }]), ...seedLists });
  let app = await start(); await app.until(`document.body.textContent.includes("Alpha")`);
  await priceSteps({ app, check, stored, wait, shot,
    confirmDialog: async () => { const said = ps("Dialog-Text"); check("message names the kit", said.includes("Novelty"), said); click("OK", 20); await wait(500); },
    pickFile: async (f) => { check("open dialog", ps(`Save-As '${f}'`) === "saved"); await wait(1500); } });
  await app.close(); await wait(1500);
  app = await start();
  await app.until(`document.body.textContent.includes("Alpha")`);
  await app.js(`document.querySelector('[data-kind="switchSets"]').click()`); await wait(400);
  check("switch price shown after restart", (await app.js(`document.querySelector('#items [data-id="s1"]').textContent`)).includes("4,20"));
  const xlsx = resolve("preise.xlsx");
  await app.js(`document.querySelector('[data-action="report-xlsx"]').click()`); await wait(300);
  await app.js(`document.querySelector('#report-scope button[value="ok"]').click()`);
  check("save dialog", ps(`Save-As '${xlsx}'`) === "saved"); await wait(1500); click("OK", 20);
  const out = resolve("x"); mkdirSync(out, { recursive: true }); ps(`Copy-Item '${xlsx}' '${out}\\b.zip'; Expand-Archive -Force '${out}\\b.zip' '${out}'`);
  const sheet = (n) => readFileSync(join(out, "xl", "worksheets", `sheet${n}.xml`), "utf8");
  check("Excel report has the prices", ["Kit-Preise", "120,50", "45,50"].every((x) => sheet(3).includes(x)) && ["Preis je 10", "4,20"].every((x) => sheet(5).includes(x)));
  await app.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
